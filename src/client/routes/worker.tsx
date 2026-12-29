import { trpc } from '@/api/trpc';
import { CommonList, CommonListItem } from '@/components/CommonList';
import { CommonWrapper } from '@/components/CommonWrapper';
import { CommonHeader } from '@/components/CommonHeader';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { SimpleTooltip } from '@/components/ui/tooltip';
import { Layout } from '@/components/layout';
import { useCurrentWorkspaceId, useHasWritePermission } from '@/store/user';
import { routeAuthBeforeLoad } from '@/utils/route';
import { cn } from '@/utils/style';
import { useTranslation } from '@i18next-toolkit/react';
import {
  createFileRoute,
  useNavigate,
  useRouterState,
} from '@tanstack/react-router';
import { LuGlobe, LuLock, LuPlus } from 'react-icons/lu';
import { useEvent } from '@/hooks/useEvent';
import { useMemo } from 'react';
import { WorkerSparkline } from '@/components/worker/WorkerSparkline';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';

export const Route = createFileRoute('/worker')({
  beforeLoad: routeAuthBeforeLoad,
  component: PageComponent,
});

function PageComponent() {
  const workspaceId = useCurrentWorkspaceId();
  const { t } = useTranslation();
  const { data: workersData, isLoading: isWorkersLoading } =
    trpc.worker.all.useQuery({
      workspaceId,
    });
  const { data: sharedModulesData, isLoading: isModulesLoading } =
    trpc.sharedModule.all.useQuery({
      workspaceId,
    });
  const workers = useMemo(() => workersData ?? [], [workersData]);
  const sharedModules = useMemo(
    () => sharedModulesData ?? [],
    [sharedModulesData]
  );
  const navigate = useNavigate();
  const pathname = useRouterState({
    select: (state) => state.location.pathname,
  });
  const isCollection =
    pathname === Route.fullPath ||
    pathname === `${Route.fullPath}/` ||
    pathname === '/worker/modules' ||
    pathname === '/worker/modules/';
  const hasWritePermission = useHasWritePermission();
  const isSharedModules =
    pathname === '/worker/modules' || pathname.startsWith('/worker/modules/');

  const items: CommonListItem[] = useMemo(() => {
    if (isSharedModules) {
      return sharedModules.map((item) => ({
        id: item.id,
        title: item.name,
        href: `/worker/modules/${item.id}`,
        number: item._count.workerBindings,
      }));
    }

    return workers.length > 0
      ? workers.map((item) => {
          const isPublic = item.visibility === 'Public';

          return {
            id: item.id,
            title: item.name,
            href: `/worker/${item.id}`,
            tags: [
              <Badge
                key="active"
                variant="outline"
                className={cn(
                  'inline-flex items-center gap-1.5 whitespace-nowrap font-medium',
                  item.active
                    ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-400'
                    : 'border-border bg-muted/60 text-muted-foreground'
                )}
              >
                <span
                  aria-hidden="true"
                  className={cn(
                    'h-1.5 w-1.5 shrink-0 rounded-full',
                    item.active
                      ? 'bg-emerald-600 dark:bg-emerald-400'
                      : 'bg-muted-foreground/70'
                  )}
                />
                <span>{item.active ? t('Active') : t('Inactive')}</span>
              </Badge>,
              <Badge
                key="visibility"
                variant="outline"
                className={cn(
                  'inline-flex items-center gap-1 whitespace-nowrap font-medium',
                  isPublic
                    ? 'border-sky-500/30 bg-sky-500/10 text-sky-700 dark:text-sky-400'
                    : 'border-border bg-muted/40 text-muted-foreground'
                )}
              >
                {isPublic ? (
                  <LuGlobe className="h-3 w-3 shrink-0" aria-hidden="true" />
                ) : (
                  <LuLock className="h-3 w-3 shrink-0" aria-hidden="true" />
                )}
                <span>{isPublic ? t('Public') : t('Private')}</span>
              </Badge>,
            ],
            content: <WorkerSparkline workerId={item.id} />,
          };
        })
      : [];
  }, [isSharedModules, sharedModules, t, workers]);

  const handleClickAdd = useEvent(() => {
    navigate({
      to: isSharedModules ? '/worker/modules/add' : '/worker/add',
    });
  });

  const handleSectionChange = useEvent((value: string) => {
    navigate({ to: value === 'modules' ? '/worker/modules' : '/worker' });
  });

  return (
    <Layout
      listAsPage={isCollection}
      resources={items}
      renderList={(inDrawer) => {
        const isPage = isCollection && !inDrawer;
        const addLabel = isSharedModules
          ? t('Create Shared Module')
          : t('Add Worker');
        const isAdding =
          pathname === '/worker/add' || pathname === '/worker/modules/add';

        return (
          <CommonWrapper
            headerPosition={inDrawer ? 'bottom' : 'top'}
            header={
              isPage ? (
                <CommonHeader
                  title={t('Function')}
                  desc={t('Run functions and manage shared modules.')}
                  actions={
                    hasWritePermission && (
                      <Button
                        className={cn(isAdding && '!bg-muted')}
                        variant="outline"
                        Icon={LuPlus}
                        onClick={handleClickAdd}
                      >
                        {addLabel}
                      </Button>
                    )
                  }
                />
              ) : (
                <div className="flex w-full min-w-0 items-center gap-2">
                  <Tabs
                    className="min-w-0 flex-1"
                    value={isSharedModules ? 'modules' : 'workers'}
                    onValueChange={handleSectionChange}
                  >
                    <TabsList className="grid w-full grid-cols-2">
                      <TabsTrigger className="min-w-0 px-2" value="workers">
                        <span className="truncate">{t('Workers')}</span>
                      </TabsTrigger>
                      <TabsTrigger className="min-w-0 px-2" value="modules">
                        <span className="truncate">{t('Modules')}</span>
                      </TabsTrigger>
                    </TabsList>
                  </Tabs>

                  {hasWritePermission && (
                    <SimpleTooltip content={addLabel}>
                      <Button
                        aria-label={addLabel}
                        className={cn('shrink-0', isAdding && '!bg-muted')}
                        variant="outline"
                        size="icon"
                        Icon={LuPlus}
                        onClick={handleClickAdd}
                      />
                    </SimpleTooltip>
                  )}
                </div>
              )
            }
          >
            <CommonList
              variant={isPage ? 'table' : 'list'}
              beforeContent={
                isPage ? (
                  <Tabs
                    value={isSharedModules ? 'modules' : 'workers'}
                    onValueChange={handleSectionChange}
                    className="mb-5 w-full"
                  >
                    <TabsList variant="underline">
                      <TabsTrigger value="workers" className="group">
                        <span>{t('Workers')}</span>
                        {workersData && (
                          <span className="bg-muted text-muted-foreground group-data-[state=active]:bg-foreground/10 group-data-[state=active]:text-foreground ml-2 rounded-full px-1.5 py-0.5 text-[11px] font-medium leading-none tabular-nums transition-colors">
                            {workers.length}
                          </span>
                        )}
                      </TabsTrigger>
                      <TabsTrigger value="modules" className="group">
                        <span>{t('Modules')}</span>
                        {sharedModulesData && (
                          <span className="bg-muted text-muted-foreground group-data-[state=active]:bg-foreground/10 group-data-[state=active]:text-foreground ml-2 rounded-full px-1.5 py-0.5 text-[11px] font-medium leading-none tabular-nums transition-colors">
                            {sharedModules.length}
                          </span>
                        )}
                      </TabsTrigger>
                    </TabsList>
                  </Tabs>
                ) : undefined
              }
              onCreate={hasWritePermission ? handleClickAdd : undefined}
              tagsLabel={!isSharedModules ? t('Status') : undefined}
              contentLabel={t('Recent invocations')}
              numberLabel={isSharedModules ? t('Worker bindings') : undefined}
              hasSearch={true}
              items={items}
              direction="horizontal"
              isLoading={isSharedModules ? isModulesLoading : isWorkersLoading}
              emptyDescription={
                isSharedModules
                  ? t('No shared modules yet.')
                  : t(
                      'No function workers yet. Create one to run JavaScript code in an isolated environment.'
                    )
              }
            />
          </CommonWrapper>
        );
      }}
    />
  );
}
