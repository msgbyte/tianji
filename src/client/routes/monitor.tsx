import { trpc } from '@/api/trpc';
import { CommonHeader } from '@/components/CommonHeader';
import { CommonList } from '@/components/CommonList';
import { CommonWrapper } from '@/components/CommonWrapper';
import { MonitorHealthBar } from '@/components/monitor/MonitorHealthBar';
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
import { compact } from 'lodash-es';
import { LuPlus } from 'react-icons/lu';
import { useState } from 'react';
import { MetricCard } from '@/components/MetricCard';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';

export const Route = createFileRoute('/monitor')({
  beforeLoad: routeAuthBeforeLoad,
  component: MonitorComponent,
});

function MonitorComponent() {
  const workspaceId = useCurrentWorkspaceId();
  const { t } = useTranslation();
  const { data = [], isLoading } = trpc.monitor.all.useQuery({
    workspaceId,
  });
  const navigate = useNavigate();
  const pathname = useRouterState({
    select: (state) => state.location.pathname,
  });
  const isCollection =
    pathname === Route.fullPath || pathname === `${Route.fullPath}/`;
  const hasWritePermission = useHasWritePermission();

  const [filter, setFilter] = useState('all');
  const activeCount = data.filter((item) => item.active).length;
  const items = data.map((item) => ({
    id: item.id,
    active: item.active,
    title: item.name,
    content: (
      <MonitorHealthBar
        workspaceId={workspaceId}
        monitorId={item.id}
        active={item.active}
        showPercent={true}
        showCurrentStatus={true}
      />
    ),
    tags: compact([item.type, item.active ? false : t('Stopped')]),
    href: `/monitor/${item.id}`,
  }));
  const isFiltered = data.length > 0 && filter !== 'all';
  const filteredItems = items.filter(
    (item) =>
      filter === 'all' || (filter === 'active' ? item.active : !item.active)
  );

  const handleClickAdd = useEvent(() => {
    navigate({
      to: '/monitor/add',
    });
  });

  return (
    <Layout
      listAsPage={isCollection}
      resources={items}
      renderList={(inDrawer) => (
        <CommonWrapper
          headerPosition={inDrawer ? 'bottom' : 'top'}
          header={
            <CommonHeader
              desc={
                isCollection && !inDrawer
                  ? t('Check uptime and response times across your services.')
                  : undefined
              }
              title={t('Monitor')}
              actions={
                <>
                  {hasWritePermission && (
                    <Button
                      className={cn(pathname === '/monitor/add' && '!bg-muted')}
                      variant="outline"
                      Icon={LuPlus}
                      onClick={handleClickAdd}
                    >
                      {t('Add')}
                    </Button>
                  )}
                </>
              }
            />
          }
        >
          <div className="flex h-full min-h-0 flex-col">
            {isCollection && !inDrawer && (
              <>
                <div className="dashboard-metrics shrink-0">
                  <MetricCard
                    label={t('Total monitors')}
                    value={data.length}
                    hideComparison
                  />
                  <MetricCard
                    label={t('Active')}
                    value={activeCount}
                    hideComparison
                  />
                  <MetricCard
                    label={t('Paused')}
                    value={data.length - activeCount}
                    hideComparison
                  />
                </div>
                <Tabs
                  value={filter}
                  onValueChange={setFilter}
                  className="mb-4 shrink-0"
                >
                  <TabsList>
                    <TabsTrigger value="all">{t('All monitors')}</TabsTrigger>
                    <TabsTrigger value="active">{t('Active')}</TabsTrigger>
                    <TabsTrigger value="paused">{t('Paused')}</TabsTrigger>
                  </TabsList>
                </Tabs>
              </>
            )}
            <CommonList
              variant={isCollection && !inDrawer ? 'table' : 'list'}
              onCreate={hasWritePermission ? handleClickAdd : undefined}
              contentLabel={t('Recent checks')}
              hasSearch={true}
              items={inDrawer ? items : filteredItems}
              isFiltered={!inDrawer && isFiltered}
              isLoading={isLoading}
              emptyDescription={
                !inDrawer && isFiltered
                  ? t('No monitors match this filter.')
                  : t(
                      'Not have any monitor yet, add one to monitor your server status realtime.'
                    )
              }
            />
          </div>
        </CommonWrapper>
      )}
    />
  );
}
