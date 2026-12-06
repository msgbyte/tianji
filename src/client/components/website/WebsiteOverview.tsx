import { Switch } from 'antd';
import { Button } from '../ui/button';
import React from 'react';
import { flushSync } from 'react-dom';
import { useQueryClient } from '@tanstack/react-query';
import { LuRefreshCw } from 'react-icons/lu';
import { DateFilter } from '../DateFilter';
import { WebsiteInfo } from '../../api/model/website';
import { useEventWithLoading } from '../../hooks/useEvent';
import { MetricCard } from '../MetricCard';
import { formatNumber, formatShortTime } from '../../utils/common';
import { WebsiteOnlineCount } from './WebsiteOnlineCount';
import { useGlobalRangeDate } from '../../hooks/useGlobalRangeDate';
import { MonitorHealthBar } from '../monitor/MonitorHealthBar';
import { AppRouterOutput, trpc } from '../../api/trpc';
import { getUserTimezone } from '../../api/model/user';
import { useGlobalStateStore } from '../../store/global';
import {
  updateOverviewChartType,
  useSettingsStore,
} from '../../store/settings';
import { useTranslation } from '@i18next-toolkit/react';
import { TimeEventChart } from '../chart/TimeEventChart';
import { ChartTypeSelection } from '../insights/ChartTypeSelection';
import { Link } from '@tanstack/react-router';
import { LoadingView } from '../LoadingView';
import { toast } from 'sonner';
import { WebsiteMetricsTable } from './WebsiteMetricsTable';

export const WebsiteOverview: React.FC<{
  website: WebsiteInfo;
  showDateFilter?: boolean;
  actions?: React.ReactNode;
}> = React.memo((props) => {
  const { t } = useTranslation();
  const { website, showDateFilter = false, actions } = props;
  const { startDate, endDate, unit, refresh } = useGlobalRangeDate();
  const trpcUtils = trpc.useUtils();
  const queryClient = useQueryClient();
  const showPreviousPeriod = useGlobalStateStore(
    (state) => state.showPreviousPeriod
  );
  const overviewChartType = useSettingsStore(
    (state) => state.overviewChartType
  );

  const { data: chartData = [], isLoading: isLoadingPageview } =
    trpc.insights.query.useQuery(
      {
        workspaceId: website.workspaceId,
        insightId: website.id,
        insightType: 'website',
        metrics: [
          { name: '$page_view', math: 'events', alias: 'A' },
          { name: '$page_view', math: 'sessions', alias: 'B' },
        ],
        filters: [],
        groups: [],
        time: {
          startAt: startDate.valueOf(),
          endAt: endDate.valueOf(),
          unit,
          timezone: getUserTimezone(),
        },
      },
      {
        select(data) {
          const pvSeries = data?.[0]?.data ?? [];
          const uvSeries = data?.[1]?.data ?? [];

          const pvMap = new Map<string, number>(
            pvSeries.map((d) => [d.date, Number(d.value) || 0])
          );
          const uvMap = new Map<string, number>(
            uvSeries.map((d) => [d.date, Number(d.value) || 0])
          );

          const dates: string[] = pvSeries.map((d) => d.date);

          return dates.map((date) => ({
            pv: pvMap.get(date) ?? 0,
            uv: uvMap.get(date) ?? 0,
            date,
          }));
        },
        trpc: {
          context: {
            skipBatch: true,
          },
        },
      }
    );

  const { data: stats, isLoading: isLoadingStats } =
    trpc.website.stats.useQuery(
      {
        workspaceId: website.workspaceId,
        websiteId: website.id,
        startAt: startDate.unix() * 1000,
        endAt: endDate.unix() * 1000,
        timezone: getUserTimezone(),
        unit,
      },
      {
        trpc: {
          context: {
            skipBatch: true,
          },
        },
      }
    );

  const [handleRefresh, isRefreshing] = useEventWithLoading(async () => {
    // Commit the new time range before refetching the active queries.
    flushSync(refresh);
    const scope = { workspaceId: website.workspaceId, websiteId: website.id };
    const options = { throwOnError: true, cancelRefetch: false };

    try {
      await Promise.all([
        queryClient.invalidateQueries(
          { queryKey: ['websiteEventAnalysis', scope] },
          options
        ),
        trpcUtils.website.stats.invalidate(scope, undefined, options),
        trpcUtils.website.metrics.invalidate(scope, undefined, options),
        trpcUtils.website.retention.invalidate(scope, undefined, options),
        trpcUtils.website.onlineCount.invalidate(scope, undefined, options),
        trpcUtils.insights.query.invalidate(
          {
            workspaceId: website.workspaceId,
            insightId: website.id,
            insightType: 'website',
          },
          undefined,
          options
        ),
        trpcUtils.website.allOverview.invalidate(
          { workspaceId: website.workspaceId },
          undefined,
          options
        ),
      ]);

      toast.success(t('Refreshed'));
    } catch {
      toast.error(t('Failed to refresh'));
    }
  });

  const loading = isLoadingPageview || isLoadingStats;

  return (
    <LoadingView isLoading={loading}>
      <div className="dashboard-toolbar website-toolbar">
        <div className="flex flex-wrap items-center gap-3">
          <h2 className={actions ? 'sr-only' : 'text-sm font-semibold'}>
            {t('Overview')}
          </h2>
          {actions}
          <WebsiteOnlineCount
            workspaceId={website.workspaceId}
            websiteId={website.id}
          />
          {website.monitorId && (
            <Link
              className="w-20"
              to="/monitor/$monitorId"
              params={{ monitorId: website.monitorId }}
            >
              <MonitorHealthBar
                workspaceId={website.workspaceId}
                monitorId={website.monitorId}
              />
            </Link>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <label className="text-muted-foreground flex items-center gap-2 text-xs">
            <Switch
              size="small"
              checked={showPreviousPeriod}
              onChange={(checked) =>
                useGlobalStateStore.setState({ showPreviousPeriod: checked })
              }
            />
            {t('Previous period')}
          </label>
          {showDateFilter && <DateFilter className="h-8 text-xs" />}
          <Button
            className="h-8 w-8"
            size="icon"
            variant="outline"
            aria-label={t('Refresh')}
            disabled={isRefreshing}
            onClick={handleRefresh}
          >
            <LuRefreshCw className={isRefreshing ? 'animate-spin' : ''} />
          </Button>
        </div>
      </div>
      {stats && <MetricsBar stats={stats} />}
      <div className="dashboard-grid">
        <section className="dashboard-panel dashboard-chart-panel">
          <div className="mb-4 flex items-center justify-between gap-2">
            <h2 className="!mb-0">{t('Traffic over time')}</h2>
            <ChartTypeSelection
              className="h-8 w-[60px]"
              value={overviewChartType}
              options={['area', 'line', 'bar']}
              onChange={updateOverviewChartType}
            />
          </div>
          <div className="dashboard-chart-frame">
            <TimeEventChart
              className="dashboard-chart absolute inset-0 aspect-auto h-full w-full"
              data={chartData}
              unit={unit}
              chartType={overviewChartType}
              barStacked={false}
              chartConfig={{
                pv: { label: t('Page views'), color: '#0d9488' },
                uv: { label: t('Visitors'), color: '#94a3b8' },
              }}
            />
          </div>
        </section>
        <section className="dashboard-panel dashboard-referrers">
          <h2>{t('Top referrers')}</h2>
          <WebsiteMetricsTable
            variant="ranking"
            websiteId={website.id}
            type="referrer"
            title={[t('Source'), t('Views')]}
            startAt={startDate.valueOf()}
            endAt={endDate.valueOf()}
          />
        </section>
      </div>
    </LoadingView>
  );
});
WebsiteOverview.displayName = 'WebsiteOverview';

const MetricsBar: React.FC<{
  stats: AppRouterOutput['website']['stats'];
}> = React.memo((props) => {
  const { t } = useTranslation();
  const { pageviews, uniques, bounces, totaltime } = props.stats || {};
  const bouncesNum = Math.min(uniques.value, bounces.value) / uniques.value;
  const prevBouncesNum = Math.min(uniques.prev, bounces.prev) / uniques.prev;

  return (
    <div className="dashboard-metrics">
      <MetricCard
        label={t('views')}
        value={pageviews.value}
        prev={pageviews.prev}
        change={pageviews.value - pageviews.prev}
      />
      <MetricCard
        label={t('visitors')}
        value={uniques.value}
        prev={uniques.prev}
        change={uniques.value - uniques.prev}
      />
      <MetricCard
        label={t('bounce rate')}
        reverseColors={true}
        value={uniques.value ? bouncesNum * 100 : 0}
        prev={uniques.prev ? prevBouncesNum * 100 : 0}
        change={
          uniques.value && uniques.prev
            ? bouncesNum * 100 - prevBouncesNum * 100 || 0
            : 0
        }
        format={(n) => formatNumber(n) + '%'}
      />
      <MetricCard
        label={t('average visit time')}
        value={
          totaltime.value && pageviews.value
            ? totaltime.value / (pageviews.value - bounces.value)
            : 0
        }
        prev={
          totaltime.prev && pageviews.prev
            ? totaltime.prev / (pageviews.prev - bounces.prev)
            : 0
        }
        change={
          totaltime.value && pageviews.value
            ? totaltime.value / (pageviews.value - bounces.value) -
                totaltime.prev / (pageviews.prev - bounces.prev) || 0
            : 0
        }
        format={(n) =>
          `${n < 0 ? '-' : ''}${formatShortTime(
            Math.abs(~~n),
            ['m', 's'],
            ' '
          )}`
        }
      />
    </div>
  );
});
MetricsBar.displayName = 'MetricsBar';
