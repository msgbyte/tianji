import { useRememberedResource } from '@/hooks/useRememberedResource';
import { trpc } from '@/api/trpc';
import { CommonHeader } from '@/components/CommonHeader';
import { CommonWrapper } from '@/components/CommonWrapper';
import { AlphaContainer } from '@/components/AlphaContainer';
import { ErrorTip } from '@/components/ErrorTip';
import { Loading } from '@/components/Loading';
import { NotFoundTip } from '@/components/NotFoundTip';
import { Button } from '@/components/ui/button';
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from '@/components/ui/collapsible';
import { ScrollArea } from '@/components/ui/scroll-area';
import { WebsiteActionsMenu } from '@/components/website/WebsiteActionsMenu';
import { WebsiteCodeBtn } from '@/components/website/WebsiteCodeBtn';
import { WebsiteLighthouseBtn } from '@/components/website/WebsiteLighthouseBtn';
import { WebsiteMetricsTable } from '@/components/website/WebsiteMetricsTable';
import { WebsiteOverview } from '@/components/website/WebsiteOverview';
import { WebsiteRetention } from '@/components/website/WebsiteRetention';
import { WebsiteDailyStats } from '@/components/website/WebsiteDailyStats';
import { WebsiteEventAnalysis } from '@/components/website/WebsiteEventAnalysis';
import { WebsiteSimpleMap } from '@/components/website/WebsiteSimpleMap';
import { WebsiteVisitorMapBtn } from '@/components/website/WebsiteVisitorMapBtn';
import { useGlobalRangeDate } from '@/hooks/useGlobalRangeDate';
import { useInsightsStore } from '@/store/insights';
import { useCurrentWorkspaceId, useHasWritePermission } from '@/store/user';
import { routeAuthBeforeLoad } from '@/utils/route';
import { useTranslation } from '@i18next-toolkit/react';
import { createFileRoute, Link, useNavigate } from '@tanstack/react-router';
import { Segmented } from 'antd';
import {
  LuArrowLeft,
  LuChevronDown,
  LuCompass,
  LuSettings,
} from 'react-icons/lu';
import copy from 'copy-to-clipboard';
import { toast } from 'sonner';
import { useMemo, useState } from 'react';

export const Route = createFileRoute('/website/$websiteId/')({
  beforeLoad: routeAuthBeforeLoad,
  component: PageComponent,
});

function PageComponent() {
  const { websiteId } = Route.useParams<{ websiteId: string }>();
  const { t } = useTranslation();
  const workspaceId = useCurrentWorkspaceId();
  const resourceQuery = trpc.website.info.useQuery({
    workspaceId,
    websiteId,
  });
  useRememberedResource(`/website/${websiteId}`, resourceQuery);
  const { data: website, isLoading } = resourceQuery;
  const { startDate, endDate } = useGlobalRangeDate();
  const navigate = useNavigate();
  const hasWritePermission = useHasWritePermission();
  const [retentionOpen, setRetentionOpen] = useState(false);
  const [dailyStatsOpen, setDailyStatsOpen] = useState(false);
  const [lighthouseOpen, setLighthouseOpen] = useState(false);
  const [osMetric, setOSMetric] = useState<'os' | 'osVersion'>('os');
  const resetInsightsStore = useInsightsStore((state) => state.reset);
  const setInsightTarget = useInsightsStore((state) => state.setInsightTarget);

  const shareLink = useMemo(() => {
    if (!website?.shareId) {
      return '';
    }

    const origin = typeof window !== 'undefined' ? window.location.origin : '';

    if (origin) {
      return `${origin}/website/public/${website.shareId}`;
    }

    return `/website/public/${website.shareId}`;
  }, [website?.shareId]);

  if (!websiteId) {
    return <ErrorTip />;
  }

  if (isLoading) {
    return <Loading />;
  }

  if (!website) {
    return <NotFoundTip />;
  }

  const startAt = startDate.unix() * 1000;
  const endAt = endDate.unix() * 1000;

  return (
    <CommonWrapper
      header={
        <CommonHeader
          title={website.name}
          desc={website.domain ?? undefined}
          back={
            <Link to="/website/overview">
              <LuArrowLeft />
              {t('All websites')}
            </Link>
          }
          actions={
            <div className="space-x-2">
              {hasWritePermission && (
                <Button
                  size="icon"
                  aria-label={t('Website settings')}
                  variant="outline"
                  onClick={() =>
                    navigate({
                      to: '/website/$websiteId/config',
                      params: {
                        websiteId,
                      },
                    })
                  }
                >
                  <LuSettings />
                </Button>
              )}

              <WebsiteRetention
                workspaceId={workspaceId}
                websiteId={websiteId}
                startAt={startAt}
                endAt={endAt}
                open={retentionOpen}
                onOpenChange={setRetentionOpen}
                showTrigger={false}
              />

              <WebsiteDailyStats
                workspaceId={workspaceId}
                websiteId={websiteId}
                startAt={startAt}
                endAt={endAt}
                open={dailyStatsOpen}
                onOpenChange={setDailyStatsOpen}
              />

              <WebsiteLighthouseBtn
                websiteId={website.id}
                open={lighthouseOpen}
                onOpenChange={setLighthouseOpen}
                showTrigger={false}
              />

              <WebsiteCodeBtn websiteId={website.id} />

              <WebsiteActionsMenu
                onDailyStats={() => setDailyStatsOpen(true)}
                onRetention={() => setRetentionOpen(true)}
                onLighthouse={() => setLighthouseOpen(true)}
                onShare={
                  website.shareId
                    ? () => {
                        copy(shareLink);
                        toast.success(
                          t('Public share link copied to clipboard')
                        );
                      }
                    : undefined
                }
              />
            </div>
          }
        />
      }
    >
      <ScrollArea className="h-full overflow-hidden">
        <WebsiteOverview website={website} showDateFilter={true} />
        <div className="website-breakdowns">
          <section className="dashboard-panel">
            <WebsiteMetricsTable
              websiteId={websiteId}
              type="url"
              title={[t('Pages'), t('Views')]}
              startAt={startAt}
              endAt={endAt}
            />
          </section>
          <section className="dashboard-panel">
            <WebsiteMetricsTable
              websiteId={websiteId}
              type="browser"
              title={[t('Browser'), t('Visitors')]}
              startAt={startAt}
              endAt={endAt}
            />
          </section>
          <section className="dashboard-panel">
            <WebsiteMetricsTable
              websiteId={websiteId}
              type={osMetric}
              title={[
                <Segmented
                  size="small"
                  value={osMetric}
                  onChange={setOSMetric}
                  options={[
                    { label: t('OS'), value: 'os' },
                    { label: t('OS Version'), value: 'osVersion' },
                  ]}
                />,
                t('Visitors'),
              ]}
              startAt={startAt}
              endAt={endAt}
            />
          </section>
          <section className="dashboard-panel">
            <WebsiteMetricsTable
              websiteId={websiteId}
              type="device"
              title={[t('Devices'), t('Visitors')]}
              startAt={startAt}
              endAt={endAt}
            />
          </section>
          <section className="dashboard-panel wide-panel">
            <WebsiteSimpleMap
              websiteId={websiteId}
              startAt={startAt}
              endAt={endAt}
            />
          </section>
          <section className="dashboard-panel">
            <WebsiteMetricsTable
              websiteId={websiteId}
              type="country"
              title={[t('Country or Region'), t('Visitors')]}
              startAt={startAt}
              endAt={endAt}
            />

            <div className="mt-2 text-center">
              <WebsiteVisitorMapBtn websiteId={websiteId} />
            </div>
          </section>

          {/* UTM Analytics Section - Collapsible */}
          <section className="dashboard-panel full-panel">
            <Collapsible defaultOpen={false}>
              <CollapsibleTrigger className="group w-full" asChild>
                <div className="flex cursor-pointer items-center justify-between transition-colors hover:opacity-80">
                  <h3 className="text-sm font-semibold">
                    {t('UTM Analytics')}
                  </h3>
                  <LuChevronDown className="h-4 w-4 transition-transform duration-200 group-data-[state=open]:rotate-180" />
                </div>
              </CollapsibleTrigger>
              <CollapsibleContent>
                <div className="grid grid-cols-1 gap-4 pt-4 md:grid-cols-2 lg:grid-cols-3">
                  <div className="min-w-0">
                    <WebsiteMetricsTable
                      websiteId={websiteId}
                      type="utm_source"
                      title={[t('Source'), t('Views')]}
                      startAt={startAt}
                      endAt={endAt}
                    />
                  </div>

                  <div className="min-w-0">
                    <WebsiteMetricsTable
                      websiteId={websiteId}
                      type="utm_medium"
                      title={[t('Medium'), t('Views')]}
                      startAt={startAt}
                      endAt={endAt}
                    />
                  </div>

                  <div className="min-w-0">
                    <WebsiteMetricsTable
                      websiteId={websiteId}
                      type="utm_campaign"
                      title={[t('Campaign'), t('Views')]}
                      startAt={startAt}
                      endAt={endAt}
                    />
                  </div>
                </div>
              </CollapsibleContent>
            </Collapsible>
          </section>

          <section className="dashboard-panel">
            <WebsiteMetricsTable
              websiteId={websiteId}
              type="event"
              title={[t('Events'), t('Actions')]}
              startAt={startAt}
              endAt={endAt}
            />

            <AlphaContainer>
              <div className="mt-2 text-center">
                <Button
                  variant="outline"
                  Icon={LuCompass}
                  onClick={() => {
                    resetInsightsStore();
                    setInsightTarget(websiteId, 'website');
                    navigate({
                      to: '/insights',
                    });
                  }}
                >
                  {t('Insights')}
                </Button>
              </div>
            </AlphaContainer>
          </section>
          <section className="dashboard-panel wide-panel">
            <WebsiteEventAnalysis websiteId={websiteId} />
          </section>
        </div>
      </ScrollArea>
    </CommonWrapper>
  );
}
