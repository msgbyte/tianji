import { trpc } from '@/api/trpc';
import { CommonHeader } from '@/components/CommonHeader';
import { CommonList, CommonListItem } from '@/components/CommonList';
import { CommonWrapper } from '@/components/CommonWrapper';
import { Button } from '@/components/ui/button';
import { useEvent } from '@/hooks/useEvent';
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
import { LuEye, LuGitCompareArrows, LuPlus } from 'react-icons/lu';

export const Route = createFileRoute('/application')({
  beforeLoad: routeAuthBeforeLoad,
  component: ApplicationComponent,
});

function ApplicationComponent() {
  const workspaceId = useCurrentWorkspaceId();
  const hasWritePermission = useHasWritePermission();
  const { t } = useTranslation();
  const { data = [], isLoading } = trpc.application.all.useQuery({
    workspaceId,
  });
  const { data: overviewData } = trpc.application.allOverview.useQuery({
    workspaceId,
  });
  const navigate = useNavigate();
  const pathname = useRouterState({
    select: (state) => state.location.pathname,
  });

  const items: CommonListItem[] = data.map((item) => ({
    id: item.id,
    title: item.name,
    content: new Date(item.createdAt).toLocaleString(),
    number: overviewData ? (overviewData[item.id] ?? 0) : undefined,
    href: `/application/${item.id}`,
  }));

  const handleClickAdd = useEvent(() => {
    navigate({
      to: '/application/add',
    });
  });

  const handleClickCompare = useEvent(() => {
    navigate({
      to: '/application/compare',
    });
  });

  return (
    <Layout
      resources={items}
      renderList={(inDrawer) => (
        <CommonWrapper
          headerPosition={inDrawer ? 'bottom' : 'top'}
          header={
            <CommonHeader
              title={t('Application')}
              actions={
                <div className="flex flex-wrap items-center gap-1">
                  <Button
                    variant="outline"
                    size="icon"
                    Icon={LuEye}
                    aria-label={t('Application Overview')}
                    title={t('Application Overview')}
                    onClick={() => navigate({ to: '/application/overview' })}
                  />
                  <Button
                    variant="outline"
                    size="icon"
                    Icon={LuGitCompareArrows}
                    aria-label={t('Compare applications')}
                    title={t('Compare applications')}
                    onClick={handleClickCompare}
                  />

                  {hasWritePermission && (
                    <Button
                      className={cn(
                        pathname === '/application/add' && '!bg-muted'
                      )}
                      variant="outline"
                      size="icon"
                      Icon={LuPlus}
                      aria-label={t('Add Application')}
                      title={t('Add Application')}
                      onClick={handleClickAdd}
                    />
                  )}
                </div>
              }
            />
          }
        >
          <CommonList
            hasSearch={true}
            items={items}
            isLoading={isLoading}
            emptyDescription={t(
              'Not any application has been added, you can add your application and integrate with Tianji to get more information.'
            )}
          />
        </CommonWrapper>
      )}
    />
  );
}
