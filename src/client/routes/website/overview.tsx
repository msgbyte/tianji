import { routeAuthBeforeLoad } from '@/utils/route';
import { createFileRoute, useNavigate } from '@tanstack/react-router';
import { useTranslation } from '@i18next-toolkit/react';
import { Button } from '@/components/ui/button';
import { useCurrentWorkspaceId, useHasWritePermission } from '@/store/user';
import { trpc } from '@/api/trpc';
import { CommonWrapper } from '@/components/CommonWrapper';
import { Empty } from 'antd';
import { LuPlus, LuRefreshCw } from 'react-icons/lu';
import { ScrollArea } from '@/components/ui/scroll-area';
import { CommonHeader } from '@/components/CommonHeader';
import { Spinner } from '@/components/ui/spinner';
import { DateFilter } from '@/components/DateFilter';
import { useGlobalRangeDate } from '@/hooks/useGlobalRangeDate';
import { getUserTimezone } from '@/api/model/user';
import { useEventWithLoading } from '@/hooks/useEvent';
import { formatNumber } from '@/utils/common';
import { WebsiteOverviewBento } from '@/components/website/WebsiteOverviewBento';
import { WebsiteOverviewList } from '@/components/website/WebsiteOverviewList';
import type { DistributionMetric } from '@/components/website/websiteOverviewUtils';
import { useState } from 'react';
import { flushSync } from 'react-dom';
import { toast } from 'sonner';

export const Route = createFileRoute('/website/overview')({
  beforeLoad: routeAuthBeforeLoad,
  component: WebsiteOverviewComponent,
});

function WebsiteOverviewComponent() {
  const { t } = useTranslation();
  const workspaceId = useCurrentWorkspaceId();
  const hasWritePermission = useHasWritePermission();
  const navigate = useNavigate();
  const trpcUtils = trpc.useUtils();
  const { startDate, endDate, unit, refresh } = useGlobalRangeDate();
  const [distributionMetric, setDistributionMetric] =
    useState<DistributionMetric>('visitors');

  const { data: websites = [], isLoading } = trpc.website.all.useQuery({
    workspaceId,
  });
  const { data: overviewData } = trpc.website.allOverview.useQuery({
    workspaceId,
  });
  const { data: workspaceOverview, isLoading: isLoadingOverview } =
    trpc.website.workspaceOverview.useQuery(
      {
        workspaceId,
        startAt: startDate.valueOf(),
        endAt: endDate.valueOf(),
        unit,
        timezone: getUserTimezone(),
      },
      {
        enabled: websites.length > 0,
      }
    );

  const [handleRefresh, isRefreshing] = useEventWithLoading(async () => {
    flushSync(refresh);
    const options = { throwOnError: true, cancelRefetch: false };

    try {
      await Promise.all([
        trpcUtils.website.all.invalidate({ workspaceId }, undefined, options),
        trpcUtils.website.allOverview.invalidate(
          { workspaceId },
          undefined,
          options
        ),
        trpcUtils.website.workspaceOverview.invalidate(
          { workspaceId },
          undefined,
          options
        ),
      ]);

      toast.success(t('Refreshed'));
    } catch {
      toast.error(t('Failed to refresh'));
    }
  });

  const onlineCount = workspaceOverview?.summary.onlineCount ?? 0;
  const onlineWebsiteCount = workspaceOverview?.summary.onlineWebsiteCount ?? 0;

  return (
    <CommonWrapper
      header={
        <CommonHeader
          title={t('Website')}
          desc={t('Understand traffic across your websites.')}
          meta={
            onlineCount > 0 ? (
              <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2.5 py-0.5 text-[11px] font-medium tabular-nums text-emerald-700 dark:text-emerald-300">
                <span className="relative flex h-2 w-2" aria-hidden="true">
                  <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-emerald-500 opacity-75" />
                  <span className="relative inline-flex h-2 w-2 rounded-full bg-emerald-500" />
                </span>
                <span>
                  {onlineWebsiteCount === 1
                    ? t('{{num}} online across 1 website', {
                        num: formatNumber(onlineCount),
                      })
                    : t('{{num}} online across {{sites}} websites', {
                        num: formatNumber(onlineCount),
                        sites: formatNumber(onlineWebsiteCount),
                      })}
                </span>
              </span>
            ) : undefined
          }
          actions={
            <div className="flex flex-wrap items-center gap-2">
              {websites.length > 0 && (
                <>
                  <DateFilter className="h-8 text-xs" />
                  <Button
                    className="h-8 w-8"
                    size="icon"
                    variant="outline"
                    aria-label={t('Refresh')}
                    disabled={isRefreshing}
                    onClick={handleRefresh}
                  >
                    <LuRefreshCw
                      className={isRefreshing ? 'animate-spin' : ''}
                    />
                  </Button>
                </>
              )}
              {hasWritePermission && (
                <Button
                  size="sm"
                  Icon={LuPlus}
                  onClick={() => navigate({ to: '/website/add' })}
                >
                  {t('Add Website')}
                </Button>
              )}
            </div>
          }
        />
      }
    >
      <ScrollArea className="h-full overflow-hidden p-4">
        {websites.length === 0 && isLoading === false && (
          <Empty
            className="pt-8"
            description={
              <div className="py-2">
                <div className="mb-1">
                  {t('Not any website has been exist')}
                </div>
                {hasWritePermission && (
                  <Button
                    Icon={LuPlus}
                    onClick={() =>
                      navigate({
                        to: '/website/add',
                      })
                    }
                  >
                    {t('Add Website Now')}
                  </Button>
                )}
              </div>
            }
          />
        )}

        {isLoading && (
          <div className="flex justify-center py-12">
            <Spinner size={24} />
          </div>
        )}

        {websites.length > 0 && (
          <div className="website-collection">
            <WebsiteOverviewBento
              websites={websites}
              data={workspaceOverview}
              fallbackVisitors={overviewData}
              unit={unit}
              isLoading={isLoadingOverview}
              distributionMetric={distributionMetric}
              onDistributionMetricChange={setDistributionMetric}
            />
            <WebsiteOverviewList
              websites={websites}
              data={workspaceOverview}
              fallbackVisitors={overviewData}
              distributionMetric={distributionMetric}
            />
          </div>
        )}
      </ScrollArea>
    </CommonWrapper>
  );
}
