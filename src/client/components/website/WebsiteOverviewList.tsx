import React, { useId, useMemo, useState } from 'react';
import { Link, useNavigate } from '@tanstack/react-router';
import { useTranslation } from '@i18next-toolkit/react';
import { useLocalStorageState } from 'ahooks';
import {
  LuChevronRight,
  LuGlobe,
  LuLayoutGrid,
  LuList,
  LuSearch,
} from 'react-icons/lu';
import type { WebsiteInfo } from '@/api/model/website';
import { MonitorHealthBar } from '@/components/monitor/MonitorHealthBar';
import { WebsiteCodeBtn } from '@/components/website/WebsiteCodeBtn';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { formatNumber } from '@/utils/common';
import { cn } from '@/utils/style';
import {
  buildSparklinePaths,
  buildWebsiteRankColorMap,
  DeltaIndicator,
  DistributionMetric,
  formatRelativeDelta,
  WorkspaceWebsitesOverviewData,
} from './websiteOverviewUtils';

type FilterMode = 'all' | 'active' | 'quiet' | 'monitored';
type SortMode = 'visitors' | 'views' | 'online' | 'name';
type ViewMode = 'table' | 'card';

interface WebsiteOverviewListProps {
  websites: WebsiteInfo[];
  data?: WorkspaceWebsitesOverviewData;
  fallbackVisitors?: Record<string, number>;
  distributionMetric: DistributionMetric;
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

const MiniSparkline: React.FC<{
  series: number[];
  color: string;
  label: string;
  width: number;
  height: number;
  className?: string;
}> = React.memo(({ series, color, label, width, height, className }) => {
  const gradId = `mini-spark-${useId().replace(/:/g, '')}`;
  const { line, area, hasSignal } = useMemo(
    () => buildSparklinePaths(series, width, height),
    [series, width, height]
  );

  return (
    <svg
      viewBox={`0 0 ${width} ${height}`}
      preserveAspectRatio="none"
      role="img"
      aria-label={label}
      className={cn('block', className)}
      style={className ? undefined : { width, height }}
    >
      {hasSignal && area && (
        <defs>
          <linearGradient id={gradId} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor={color} stopOpacity={0.18} />
            <stop offset="100%" stopColor={color} stopOpacity={0} />
          </linearGradient>
        </defs>
      )}
      {hasSignal && area && <path d={area} fill={`url(#${gradId})`} />}
      <path
        d={line}
        fill="none"
        stroke={hasSignal ? color : 'hsl(var(--border))'}
        strokeWidth={1.6}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
});
MiniSparkline.displayName = 'MiniSparkline';

export const WebsiteOverviewList: React.FC<WebsiteOverviewListProps> =
  React.memo((props) => {
    const { websites, data, fallbackVisitors, distributionMetric } = props;
    const { t } = useTranslation();
    const navigate = useNavigate();

    const [search, setSearch] = useState('');
    const [filter, setFilter] = useState<FilterMode>('all');
    const [sortBy, setSortBy] = useState<SortMode>('visitors');
    const [viewMode = 'table', setViewMode] = useLocalStorageState<ViewMode>(
      'website-overview-view-mode',
      {
        defaultValue: 'table',
      }
    );

    const colorMap = useMemo(
      () =>
        buildWebsiteRankColorMap(
          websites,
          data?.websites,
          fallbackVisitors,
          distributionMetric
        ),
      [data?.websites, distributionMetric, fallbackVisitors, websites]
    );

    const enrichedWebsites = useMemo(() => {
      const items = websites.map((website) => {
        const stats = data?.websites[website.id];
        const visitors = stats
          ? stats.visitors
          : (fallbackVisitors?.[website.id] ?? 0);
        const prevVisitors = stats?.prevVisitors ?? 0;
        const pageviews = stats?.pageviews ?? 0;
        const onlineCount = stats?.onlineCount ?? 0;
        const series = stats?.series ?? [];
        const hasTraffic = visitors > 0 || pageviews > 0;
        const hasStatsLoaded = Boolean(stats || fallbackVisitors);

        return {
          website,
          visitors,
          prevVisitors,
          pageviews,
          onlineCount,
          series,
          hasTraffic,
          hasStatsLoaded,
          hasFullStats: Boolean(stats),
          dotColor: colorMap[website.id],
          delta: stats ? formatRelativeDelta(visitors, prevVisitors) : null,
        };
      });

      const totalShareMetric = items.reduce(
        (sum, item) =>
          sum +
          (distributionMetric === 'pageviews' ? item.pageviews : item.visitors),
        0
      );

      return items.map((item) => {
        const metricVal =
          distributionMetric === 'pageviews' ? item.pageviews : item.visitors;
        const sharePercent =
          totalShareMetric > 0
            ? Math.round((metricVal / totalShareMetric) * 100)
            : 0;
        return {
          ...item,
          sharePercent,
        };
      });
    }, [colorMap, data?.websites, distributionMetric, fallbackVisitors, websites]);

    const counts = useMemo(() => {
      let active = 0;
      let monitored = 0;
      for (const item of enrichedWebsites) {
        if (item.hasTraffic) {
          active += 1;
        }
        if (item.website.monitorId) {
          monitored += 1;
        }
      }
      return {
        all: enrichedWebsites.length,
        active,
        quiet: enrichedWebsites.length - active,
        monitored,
      };
    }, [enrichedWebsites]);

    const visibleItems = useMemo(() => {
      const q = search.trim().toLowerCase();
      const filtered = enrichedWebsites.filter((item) => {
        if (filter === 'active' && !item.hasTraffic) {
          return false;
        }
        if (filter === 'quiet' && item.hasTraffic) {
          return false;
        }
        if (filter === 'monitored' && !item.website.monitorId) {
          return false;
        }
        if (
          q &&
          !`${item.website.name} ${item.website.domain ?? ''}`
            .toLowerCase()
            .includes(q)
        ) {
          return false;
        }
        return true;
      });

      return [...filtered].sort((a, b) => {
        if (sortBy === 'views') {
          return (
            b.pageviews - a.pageviews ||
            b.visitors - a.visitors ||
            a.website.name.localeCompare(b.website.name)
          );
        }
        if (sortBy === 'online') {
          return (
            b.onlineCount - a.onlineCount ||
            b.visitors - a.visitors ||
            a.website.name.localeCompare(b.website.name)
          );
        }
        if (sortBy === 'name') {
          return a.website.name.localeCompare(b.website.name);
        }
        return (
          b.visitors - a.visitors ||
          b.pageviews - a.pageviews ||
          a.website.name.localeCompare(b.website.name)
        );
      });
    }, [enrichedWebsites, filter, search, sortBy]);

    const filterOptions: { id: FilterMode; label: string }[] = [
      { id: 'all', label: t('All ({{num}})', { num: counts.all }) },
      { id: 'active', label: t('Active ({{num}})', { num: counts.active }) },
      {
        id: 'quiet',
        label: t('No traffic ({{num}})', { num: counts.quiet }),
      },
      {
        id: 'monitored',
        label: t('Monitored ({{num}})', { num: counts.monitored }),
      },
    ];

    const openWebsite = (websiteId: string) => {
      navigate({
        to: '/website/$websiteId',
        params: { websiteId },
      });
    };

    return (
      <section aria-label={t('All websites')} className="flex flex-col gap-3">
        {/* Toolbar */}
        <div className="flex flex-wrap items-center justify-between gap-2.5">
          <div className="flex flex-wrap items-center gap-2.5">
            <div className="relative flex items-center">
              <LuSearch
                className="text-muted-foreground pointer-events-none absolute left-2.5 h-3.5 w-3.5"
                aria-hidden="true"
              />
              <Input
                aria-label={t('Search websites')}
                placeholder={t('Search websites...')}
                className="h-8 w-56 pl-8 text-xs"
                value={search}
                onChange={(event) => setSearch(event.target.value)}
              />
            </div>

            <div
              role="tablist"
              aria-label={t('Filter websites')}
              className="flex flex-wrap items-center gap-1"
            >
              {filterOptions.map((option) => {
                const active = filter === option.id;
                return (
                  <button
                    key={option.id}
                    type="button"
                    role="tab"
                    aria-selected={active}
                    onClick={() => setFilter(option.id)}
                    className={cn(
                      'h-7 rounded-md border px-2.5 text-xs font-medium transition-colors',
                      active
                        ? 'border-border bg-muted text-foreground'
                        : 'text-muted-foreground hover:text-foreground border-transparent bg-transparent'
                    )}
                  >
                    {option.label}
                  </button>
                );
              })}
            </div>
          </div>

          <div className="flex items-center gap-2">
            <Select
              value={sortBy}
              onValueChange={(value) => setSortBy(value as SortMode)}
            >
              <SelectTrigger
                aria-label={t('Sort websites')}
                className="h-8 w-36 text-xs"
              >
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="visitors">{t('Sort: Visitors')}</SelectItem>
                <SelectItem value="views">{t('Sort: Views')}</SelectItem>
                <SelectItem value="online">{t('Sort: Online')}</SelectItem>
                <SelectItem value="name">{t('Sort: Name')}</SelectItem>
              </SelectContent>
            </Select>

            <div
              role="group"
              aria-label={t('View mode')}
              className="flex items-center overflow-hidden rounded-md border"
            >
              <Button
                type="button"
                variant={viewMode === 'table' ? 'secondary' : 'ghost'}
                size="sm"
                aria-label={t('Table view')}
                aria-pressed={viewMode === 'table'}
                onClick={() => setViewMode('table')}
                className="h-8 rounded-none border-r px-2.5"
              >
                <LuList className="h-3.5 w-3.5" aria-hidden="true" />
              </Button>
              <Button
                type="button"
                variant={viewMode === 'card' ? 'secondary' : 'ghost'}
                size="sm"
                aria-label={t('Card view')}
                aria-pressed={viewMode === 'card'}
                onClick={() => setViewMode('card')}
                className="h-8 rounded-none px-2.5"
              >
                <LuLayoutGrid className="h-3.5 w-3.5" aria-hidden="true" />
              </Button>
            </div>
          </div>
        </div>

        {/* Table View */}
        {viewMode === 'table' && (
          <div className="bg-card overflow-x-auto rounded-lg border">
            <Table className="min-w-[740px]">
              <TableHeader>
                <TableRow>
                  <TableHead>{t('Website')}</TableHead>
                  <TableHead className="w-32 whitespace-nowrap text-right">
                    {t('Visitors')}
                  </TableHead>
                  <TableHead className="w-24 whitespace-nowrap text-right">
                    {t('Views')}
                  </TableHead>
                  <TableHead className="w-28 whitespace-nowrap">
                    {t('Activity')}
                  </TableHead>
                  <TableHead className="w-28 whitespace-nowrap">
                    {t('Share')}
                  </TableHead>
                  <TableHead className="min-w-36">{t('Monitor')}</TableHead>
                  <TableHead className="w-20 text-right">
                    <span className="sr-only">{t('Actions')}</span>
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {visibleItems.map((item) => {
                  const { website } = item;
                  const dotStyle = item.dotColor
                    ? { backgroundColor: item.dotColor }
                    : undefined;

                  return (
                    <TableRow
                      key={website.id}
                      className="cursor-pointer"
                      onClick={() => openWebsite(website.id)}
                    >
                      <TableCell className="py-3">
                        <div className="flex items-center gap-2.5">
                          <span
                            className={cn(
                              'h-2 w-2 shrink-0 rounded-full',
                              !item.dotColor && 'bg-border'
                            )}
                            style={dotStyle}
                            aria-hidden="true"
                          />
                          <div className="min-w-0">
                            <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                              <Link
                                to="/website/$websiteId"
                                params={{ websiteId: website.id }}
                                onClick={(event) => event.stopPropagation()}
                                className="inline-block max-w-60 truncate align-middle text-[13px] font-medium focus-visible:underline"
                              >
                                {website.name}
                              </Link>
                              {item.onlineCount > 0 && (
                                <span
                                  className="inline-flex items-center gap-1 rounded-full bg-emerald-500/15 px-1.5 py-0.5 text-[11px] font-medium leading-none text-emerald-700 dark:text-emerald-300"
                                  title={t('{{num}} online', {
                                    num: item.onlineCount,
                                  })}
                                >
                                  <span
                                    className="h-1.5 w-1.5 rounded-full bg-emerald-500"
                                    aria-hidden="true"
                                  />
                                  <span>{formatNumber(item.onlineCount)}</span>
                                </span>
                              )}
                            </div>
                            {website.domain && (
                              <div className="text-muted-foreground mt-0.5 flex items-center gap-1.5 text-[11px]">
                                <LuGlobe
                                  className="h-3 w-3 shrink-0"
                                  aria-hidden="true"
                                />
                                <span className="max-w-60 truncate">
                                  {website.domain}
                                </span>
                              </div>
                            )}
                          </div>
                        </div>
                      </TableCell>

                      <TableCell className="text-right tabular-nums">
                        <span className="text-[13px] font-semibold">
                          {item.hasStatsLoaded
                            ? formatNumber(item.visitors)
                            : '—'}
                        </span>
                        {item.delta && (
                          <span
                            className={cn(
                              'ml-1.5 text-[11px] font-medium',
                              deltaToneClass(item.delta.tone)
                            )}
                          >
                            {item.delta.text}
                          </span>
                        )}
                      </TableCell>

                      <TableCell className="text-muted-foreground text-right tabular-nums">
                        {item.hasFullStats ? formatNumber(item.pageviews) : '—'}
                      </TableCell>

                      <TableCell>
                        <MiniSparkline
                          series={item.series}
                          color={item.dotColor ?? '#14b8a6'}
                          label={t('{{name}} activity trend', {
                            name: website.name,
                          })}
                          width={92}
                          height={22}
                        />
                      </TableCell>

                      <TableCell>
                        <div className="flex items-center gap-2">
                          <div
                            className="bg-muted h-1 flex-1 overflow-hidden rounded-full"
                            aria-hidden="true"
                          >
                            <div
                              className="h-full rounded-full"
                              style={{
                                width: `${item.sharePercent}%`,
                                backgroundColor:
                                  item.dotColor ?? 'hsl(var(--border))',
                              }}
                            />
                          </div>
                          <span className="text-muted-foreground w-8 text-right text-[11px] tabular-nums">
                            {item.sharePercent}%
                          </span>
                        </div>
                      </TableCell>

                      <TableCell>
                        {website.monitorId ? (
                          <MonitorHealthBar
                            workspaceId={website.workspaceId}
                            monitorId={website.monitorId}
                            size="small"
                          />
                        ) : (
                          <span className="text-muted-foreground">—</span>
                        )}
                      </TableCell>

                      <TableCell
                        className="text-right"
                        onClick={(event) => event.stopPropagation()}
                      >
                        <div className="inline-flex items-center justify-end gap-0.5">
                          <WebsiteCodeBtn
                            websiteId={website.id}
                            iconOnly
                            ariaLabel={t('Tracking script for {{name}}', {
                              name: website.name,
                            })}
                          />
                          <Link
                            to="/website/$websiteId"
                            params={{ websiteId: website.id }}
                            aria-label={t('Open {{name}} analytics', {
                              name: website.name,
                            })}
                            className="text-muted-foreground hover:bg-muted hover:text-foreground inline-flex h-7 w-7 items-center justify-center rounded-md transition-colors"
                          >
                            <LuChevronRight
                              className="h-4 w-4"
                              aria-hidden="true"
                            />
                          </Link>
                        </div>
                      </TableCell>
                    </TableRow>
                  );
                })}
                {visibleItems.length === 0 && (
                  <TableRow>
                    <TableCell
                      colSpan={7}
                      className="text-muted-foreground h-28 text-center"
                    >
                      {t('No results found.')}
                    </TableCell>
                  </TableRow>
                )}
              </TableBody>
            </Table>
          </div>
        )}

        {/* Card Grid View */}
        {viewMode === 'card' && (
          <>
            {visibleItems.length > 0 ? (
              <div className="grid grid-cols-1 gap-3.5 md:grid-cols-2 xl:grid-cols-3">
                {visibleItems.map((item) => {
                  const { website } = item;
                  const dotStyle = item.dotColor
                    ? { backgroundColor: item.dotColor }
                    : undefined;

                  return (
                    <div
                      key={website.id}
                      onClick={() => openWebsite(website.id)}
                      className="bg-card hover:border-foreground/30 flex cursor-pointer flex-col gap-3 rounded-lg border p-4 transition-colors"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-2">
                            <span
                              className={cn(
                                'h-2 w-2 shrink-0 rounded-full',
                                !item.dotColor && 'bg-border'
                              )}
                              style={dotStyle}
                              aria-hidden="true"
                            />
                            <Link
                              to="/website/$websiteId"
                              params={{ websiteId: website.id }}
                              onClick={(event) => event.stopPropagation()}
                              className="truncate text-sm font-semibold focus-visible:underline"
                            >
                              {website.name}
                            </Link>
                          </div>
                          {website.domain && (
                            <div className="text-muted-foreground mt-0.5 flex items-center gap-1.5 text-[11px]">
                              <LuGlobe
                                className="h-3 w-3 shrink-0"
                                aria-hidden="true"
                              />
                              <span className="truncate">{website.domain}</span>
                            </div>
                          )}
                        </div>

                        <div
                          className="flex shrink-0 items-center gap-1"
                          onClick={(event) => event.stopPropagation()}
                        >
                          {item.onlineCount > 0 && (
                            <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/15 px-2 py-0.5 text-[11px] font-medium text-emerald-700 dark:text-emerald-300">
                              <span
                                className="h-1.5 w-1.5 rounded-full bg-emerald-500"
                                aria-hidden="true"
                              />
                              <span>
                                {t('{{num}} live', {
                                  num: formatNumber(item.onlineCount),
                                })}
                              </span>
                            </span>
                          )}
                          <WebsiteCodeBtn
                            websiteId={website.id}
                            iconOnly
                            ariaLabel={t('Tracking script for {{name}}', {
                              name: website.name,
                            })}
                          />
                        </div>
                      </div>

                      <div className="flex items-end justify-between gap-3 tabular-nums">
                        <div className="flex gap-5">
                          <div>
                            <div className="text-muted-foreground text-[10px]">
                              {t('Visitors')}
                            </div>
                            <div className="text-xl font-semibold leading-tight">
                              {item.hasStatsLoaded
                                ? formatNumber(item.visitors)
                                : '—'}
                            </div>
                          </div>
                          <div>
                            <div className="text-muted-foreground text-[10px]">
                              {t('Views')}
                            </div>
                            <div className="text-muted-foreground text-xl font-medium leading-tight">
                              {item.hasFullStats
                                ? formatNumber(item.pageviews)
                                : '—'}
                            </div>
                          </div>
                        </div>

                        {item.delta && (
                          <span
                            className={cn(
                              'text-xs font-medium',
                              deltaToneClass(item.delta.tone)
                            )}
                          >
                            {item.delta.text}
                          </span>
                        )}
                      </div>

                      <MiniSparkline
                        series={item.series}
                        color={item.dotColor ?? '#14b8a6'}
                        label={t('{{name}} activity trend', {
                          name: website.name,
                        })}
                        width={280}
                        height={36}
                        className="h-9 w-full"
                      />

                      <div className="text-muted-foreground flex items-center justify-between gap-2 border-t pt-2.5 text-[11px]">
                        <span className="tabular-nums">
                          {t('Share: {{num}}%', { num: item.sharePercent })}
                        </span>
                        <div className="shrink-0">
                          {website.monitorId ? (
                            <div className="w-28">
                              <MonitorHealthBar
                                workspaceId={website.workspaceId}
                                monitorId={website.monitorId}
                                size="small"
                                count={16}
                              />
                            </div>
                          ) : (
                            <span>{t('No monitor')}</span>
                          )}
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            ) : (
              <div className="text-muted-foreground bg-card flex h-28 items-center justify-center rounded-lg border text-sm">
                {t('No results found.')}
              </div>
            )}
          </>
        )}
      </section>
    );
  });
WebsiteOverviewList.displayName = 'WebsiteOverviewList';
