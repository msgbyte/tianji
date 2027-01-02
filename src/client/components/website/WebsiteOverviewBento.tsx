import React, { useId, useMemo } from 'react';
import { Link } from '@tanstack/react-router';
import { useTranslation } from '@i18next-toolkit/react';
import { Area, AreaChart, CartesianGrid, XAxis } from 'recharts';
import type { WebsiteInfo } from '@/api/model/website';
import {
  ChartConfig,
  ChartContainer,
  ChartTooltip,
  ChartTooltipContent,
} from '@/components/ui/chart';
import { formatNumber } from '@/utils/common';
import {
  DateUnit,
  formatDateWithUnit,
  getShortTextByUnit,
} from '@/utils/date';
import { cn } from '@/utils/style';
import {
  computeBounceRate,
  DeltaIndicator,
  DistributionMetric,
  formatPointDelta,
  formatRelativeDelta,
  TOP_SITE_COLORS,
  WorkspaceWebsitesOverviewData,
} from './websiteOverviewUtils';

interface WebsiteOverviewBentoProps {
  websites: WebsiteInfo[];
  data?: WorkspaceWebsitesOverviewData;
  fallbackVisitors?: Record<string, number>;
  unit: DateUnit;
  isLoading?: boolean;
  distributionMetric: DistributionMetric;
  onDistributionMetricChange: (metric: DistributionMetric) => void;
}

function deltaToneClass(tone: DeltaIndicator['tone']): string {
  if (tone === 'positive') {
    return 'text-teal-700 dark:text-teal-400';
  }
  if (tone === 'negative') {
    return 'text-rose-600 dark:text-rose-400';
  }
  return 'text-muted-foreground';
}

export const WebsiteOverviewBento: React.FC<WebsiteOverviewBentoProps> =
  React.memo((props) => {
    const {
      websites,
      data,
      fallbackVisitors,
      unit,
      isLoading = false,
      distributionMetric,
      onDistributionMetricChange,
    } = props;
    const { t } = useTranslation();
    const gradientId = `website-bento-pv-${useId().replace(/:/g, '')}`;

    const summary = data?.summary;
    const fallbackTotalVisitors = useMemo(() => {
      if (!fallbackVisitors) {
        return 0;
      }
      return websites.reduce(
        (sum, website) => sum + (fallbackVisitors[website.id] ?? 0),
        0
      );
    }, [fallbackVisitors, websites]);

    const visitorsValue = summary
      ? summary.visitors.value
      : fallbackTotalVisitors;
    const visitorsPrev = summary?.visitors.prev ?? 0;
    const viewsValue = summary?.pageviews.value ?? 0;
    const viewsPrev = summary?.pageviews.prev ?? 0;
    const bounceValue = summary
      ? computeBounceRate(summary.visitors.value, summary.bounces.value)
      : 0;
    const bouncePrev = summary
      ? computeBounceRate(summary.visitors.prev, summary.bounces.prev)
      : 0;
    const activeSites = summary
      ? summary.activeWebsiteCount
      : websites.filter((w) => (fallbackVisitors?.[w.id] ?? 0) > 0).length;

    const visitorsDelta = summary
      ? formatRelativeDelta(visitorsValue, visitorsPrev)
      : null;
    const viewsDelta = summary
      ? formatRelativeDelta(viewsValue, viewsPrev)
      : null;
    const bounceDelta = summary
      ? formatPointDelta(
          bounceValue,
          bouncePrev,
          summary.visitors.value > 0,
          summary.visitors.prev > 0,
          true
        )
      : null;

    const timeline = data?.timeline ?? [];
    const peakViews = useMemo(
      () =>
        timeline.reduce((max, item) => Math.max(max, item.pageviews), 0),
      [timeline]
    );

    const chartConfig = useMemo<ChartConfig>(
      () => ({
        pageviews: {
          label: t('Views'),
          color: '#14b8a6',
        },
        visitors: {
          label: t('Visitors'),
          color: '#38bdf8',
        },
      }),
      [t]
    );

    const distribution = useMemo(() => {
      const entries = websites
        .map((website) => {
          const stats = data?.websites[website.id];
          const value = stats
            ? stats[distributionMetric]
            : distributionMetric === 'visitors'
              ? (fallbackVisitors?.[website.id] ?? 0)
              : 0;
          return {
            id: website.id,
            name: website.name,
            value,
          };
        })
        .filter((item) => item.value > 0)
        .sort((a, b) => b.value - a.value);

      const total = entries.reduce((sum, item) => sum + item.value, 0);
      if (total <= 0) {
        return { total: 0, segments: [] };
      }

      const top3 = entries.slice(0, 3);
      const rest = entries.slice(3);
      const restValue = rest.reduce((sum, item) => sum + item.value, 0);

      const segments: {
        id: string;
        websiteId?: string;
        label: string;
        value: number;
        percent: number;
        color: string;
      }[] = top3.map((item, idx) => ({
        id: item.id,
        websiteId: item.id,
        label: item.name,
        value: item.value,
        percent: Math.round((item.value / total) * 100),
        color: TOP_SITE_COLORS[idx],
      }));

      if (restValue > 0) {
        const top3Pct = segments.reduce((sum, s) => sum + s.percent, 0);
        segments.push({
          id: '__others__',
          label: t('Others ({{num}})', { num: rest.length }),
          value: restValue,
          percent: Math.max(0, 100 - top3Pct),
          color: 'hsl(var(--muted-foreground) / 0.35)',
        });
      }

      return { total, segments };
    }, [data?.websites, distributionMetric, fallbackVisitors, t, websites]);

    const rangeStartLabel =
      timeline.length > 0
        ? formatDateWithUnit(timeline[0].date, unit)
        : '—';
    const rangeEndLabel =
      timeline.length > 0
        ? formatDateWithUnit(timeline[timeline.length - 1].date, unit)
        : '—';

    return (
      <section
        aria-label={t('Workspace summary')}
        className="mb-5 grid grid-cols-1 gap-3.5 lg:grid-cols-12"
      >
        {/* Card 1: Compact 2x2 KPI Matrix */}
        <div className="bg-card grid grid-cols-2 overflow-hidden rounded-lg border lg:col-span-4">
          <div
            className="flex flex-col justify-center gap-1 border-b border-r px-4 py-3"
            title={
              summary
                ? t('Previous period: {{num}}', {
                    num: formatNumber(visitorsPrev),
                  })
                : undefined
            }
          >
            <span className="text-muted-foreground text-[11px]">
              {t('Visitors')}
            </span>
            <div className="flex items-baseline gap-2 tabular-nums">
              <span className="text-[22px] font-semibold leading-tight tracking-tight">
                {summary || fallbackVisitors
                  ? formatNumber(visitorsValue)
                  : '—'}
              </span>
              {visitorsDelta && (
                <span
                  className={cn(
                    'text-[11px] font-medium',
                    deltaToneClass(visitorsDelta.tone)
                  )}
                >
                  {visitorsDelta.text}
                </span>
              )}
            </div>
          </div>

          <div
            className="flex flex-col justify-center gap-1 border-b px-4 py-3"
            title={
              summary
                ? t('Previous period: {{num}}', {
                    num: formatNumber(viewsPrev),
                  })
                : undefined
            }
          >
            <span className="text-muted-foreground text-[11px]">
              {t('Page views')}
            </span>
            <div className="flex items-baseline gap-2 tabular-nums">
              <span className="text-[22px] font-semibold leading-tight tracking-tight">
                {summary ? formatNumber(viewsValue) : '—'}
              </span>
              {viewsDelta && (
                <span
                  className={cn(
                    'text-[11px] font-medium',
                    deltaToneClass(viewsDelta.tone)
                  )}
                >
                  {viewsDelta.text}
                </span>
              )}
            </div>
          </div>

          <div
            className="flex flex-col justify-center gap-1 border-r px-4 py-3"
            title={
              summary && summary.visitors.prev > 0
                ? t('Previous period: {{num}}%', {
                    num: formatNumber(bouncePrev),
                  })
                : undefined
            }
          >
            <span className="text-muted-foreground text-[11px]">
              {t('Avg bounce')}
            </span>
            <div className="flex items-baseline gap-2 tabular-nums">
              <span className="text-[19px] font-semibold leading-tight tracking-tight">
                {summary && summary.visitors.value > 0
                  ? `${formatNumber(bounceValue)}%`
                  : '—'}
              </span>
              {bounceDelta && (
                <span
                  className={cn(
                    'text-[11px] font-medium',
                    deltaToneClass(bounceDelta.tone)
                  )}
                >
                  {bounceDelta.text}
                </span>
              )}
            </div>
          </div>

          <div className="flex flex-col justify-center gap-1 px-4 py-3">
            <span className="text-muted-foreground text-[11px]">
              {t('Active sites')}
            </span>
            <div className="flex items-baseline gap-1.5 tabular-nums">
              <span className="text-[19px] font-semibold leading-tight tracking-tight">
                {formatNumber(activeSites)}
              </span>
              <span className="text-muted-foreground truncate text-xs">
                {t('/ {{num}} total', { num: websites.length })}
              </span>
            </div>
          </div>
        </div>

        {/* Card 2: Compact Workspace Traffic Pulse Chart */}
        <div className="bg-card flex flex-col justify-between gap-2 rounded-lg border px-4 py-3.5 lg:col-span-5">
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-xs font-semibold">{t('Workspace traffic')}</h2>
            <div className="text-muted-foreground flex items-center gap-3 text-[11px]">
              <span className="inline-flex items-center gap-1.5">
                <span
                  className="h-2 w-2 rounded-[2px] bg-[#14b8a6]"
                  aria-hidden="true"
                />
                <span>{t('Views')}</span>
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span
                  className="h-2 w-2 rounded-[2px] bg-[#38bdf8]"
                  aria-hidden="true"
                />
                <span>{t('Visitors')}</span>
              </span>
            </div>
          </div>

          <div className="h-[88px] w-full min-w-0">
            {timeline.length > 0 ? (
              <ChartContainer
                config={chartConfig}
                className="aspect-auto h-full w-full"
              >
                <AreaChart
                  data={timeline}
                  margin={{ top: 6, right: 2, left: 2, bottom: 2 }}
                >
                  <defs>
                    <linearGradient id={gradientId} x1="0" y1="0" x2="0" y2="1">
                      <stop
                        offset="5%"
                        stopColor="#14b8a6"
                        stopOpacity={0.24}
                      />
                      <stop offset="95%" stopColor="#14b8a6" stopOpacity={0} />
                    </linearGradient>
                  </defs>
                  <CartesianGrid
                    vertical={false}
                    strokeDasharray="3 4"
                    className="stroke-border"
                  />
                  <XAxis dataKey="date" hide />
                  <ChartTooltip
                    content={
                      <ChartTooltipContent
                        labelFormatter={(label) =>
                          String(getShortTextByUnit(String(label), unit))
                        }
                        valueFormatter={(val) => formatNumber(val)}
                      />
                    }
                  />
                  <Area
                    type="monotone"
                    dataKey="pageviews"
                    stroke="#14b8a6"
                    strokeWidth={2}
                    fill={`url(#${gradientId})`}
                    fillOpacity={1}
                    isAnimationActive={false}
                  />
                  <Area
                    type="monotone"
                    dataKey="visitors"
                    stroke="#38bdf8"
                    strokeWidth={1.6}
                    fill="transparent"
                    fillOpacity={0}
                    isAnimationActive={false}
                  />
                </AreaChart>
              </ChartContainer>
            ) : (
              <div className="text-muted-foreground flex h-full items-center justify-center text-xs">
                {isLoading ? t('Loading...') : t('No data')}
              </div>
            )}
          </div>

          <div className="text-muted-foreground flex items-center justify-between text-[11px] tabular-nums">
            <span>{rangeStartLabel}</span>
            <span>
              {t('Peak {{num}} views', { num: formatNumber(peakViews) })}
            </span>
            <span>{rangeEndLabel}</span>
          </div>
        </div>

        {/* Card 3: Traffic Distribution Segmented Bar */}
        <div className="bg-card flex flex-col justify-between gap-2.5 rounded-lg border px-4 py-3.5 lg:col-span-3">
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-xs font-semibold">
              {t('Traffic distribution')}
            </h2>
            <div
              role="group"
              aria-label={t('Distribution metric')}
              className="bg-muted/60 inline-flex rounded border p-0.5 text-[11px]"
            >
              <button
                type="button"
                aria-pressed={distributionMetric === 'visitors'}
                onClick={() => onDistributionMetricChange('visitors')}
                className={cn(
                  'rounded-sm px-1.5 py-0.5 transition-colors',
                  distributionMetric === 'visitors'
                    ? 'bg-background text-foreground font-medium'
                    : 'text-muted-foreground hover:text-foreground'
                )}
              >
                {t('Visitors')}
              </button>
              <button
                type="button"
                aria-pressed={distributionMetric === 'pageviews'}
                onClick={() => onDistributionMetricChange('pageviews')}
                className={cn(
                  'rounded-sm px-1.5 py-0.5 transition-colors',
                  distributionMetric === 'pageviews'
                    ? 'bg-background text-foreground font-medium'
                    : 'text-muted-foreground hover:text-foreground'
                )}
              >
                {t('Views')}
              </button>
            </div>
          </div>

          <div
            role="img"
            aria-label={t('Traffic share across websites')}
            className="bg-muted flex h-2.5 w-full gap-0.5 overflow-hidden rounded-full"
          >
            {distribution.segments.map((segment) => (
              <div
                key={segment.id}
                title={`${segment.label}: ${formatNumber(segment.value)} (${segment.percent}%)`}
                className="h-full min-w-[4px] transition-all"
                style={{
                  width: `${(segment.value / distribution.total) * 100}%`,
                  backgroundColor: segment.color,
                }}
              />
            ))}
          </div>

          {distribution.segments.length > 0 ? (
            <div className="grid grid-cols-2 gap-x-3 gap-y-1.5">
              {distribution.segments.map((segment) => {
                const content = (
                  <>
                    <span className="flex min-w-0 items-center gap-1.5">
                      <span
                        className="h-2 w-2 shrink-0 rounded-full"
                        style={{ backgroundColor: segment.color }}
                        aria-hidden="true"
                      />
                      <span className="truncate">{segment.label}</span>
                    </span>
                    <span className="text-muted-foreground shrink-0 tabular-nums">
                      {segment.percent}%
                    </span>
                  </>
                );

                return segment.websiteId ? (
                  <Link
                    key={segment.id}
                    to="/website/$websiteId"
                    params={{ websiteId: segment.websiteId }}
                    className="hover:text-foreground flex min-w-0 items-center justify-between gap-1.5 text-[11px] transition-colors focus-visible:underline"
                  >
                    {content}
                  </Link>
                ) : (
                  <div
                    key={segment.id}
                    className="text-muted-foreground flex min-w-0 items-center justify-between gap-1.5 text-[11px]"
                  >
                    {content}
                  </div>
                );
              })}
            </div>
          ) : (
            <div className="text-muted-foreground text-xs">
              {isLoading ? t('Loading...') : t('No traffic in this period')}
            </div>
          )}
        </div>
      </section>
    );
  });
WebsiteOverviewBento.displayName = 'WebsiteOverviewBento';
