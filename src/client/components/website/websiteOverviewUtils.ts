import type { WebsiteInfo } from '@/api/model/website';
import type { AppRouterOutput } from '@/api/trpc';
import { formatNumber } from '@/utils/common';

export type WorkspaceWebsitesOverviewData =
  AppRouterOutput['website']['workspaceOverview'];

export type WorkspaceWebsiteStats =
  WorkspaceWebsitesOverviewData['websites'][string];

export type DistributionMetric = 'visitors' | 'pageviews';

export const TOP_SITE_COLORS = ['#14b8a6', '#38bdf8', '#a78bfa'] as const;
export const ACTIVE_SITE_FALLBACK_COLOR = '#94a3b8';

export function computeBounceRate(visitors: number, bounces: number): number {
  if (visitors <= 0) {
    return 0;
  }

  return (Math.min(visitors, bounces) / visitors) * 100;
}

export interface DeltaIndicator {
  text: string;
  tone: 'positive' | 'negative' | 'neutral';
}

export function formatRelativeDelta(
  current: number,
  prev: number,
  reverseColors = false
): DeltaIndicator | null {
  if (current === 0 && prev === 0) {
    return null;
  }

  if (prev === 0) {
    return {
      text: `+${formatNumber(current)}`,
      tone: reverseColors ? 'negative' : 'positive',
    };
  }

  const diff = current - prev;
  const pct = Math.round((diff / prev) * 100);
  if (pct === 0) {
    return {
      text: '0%',
      tone: 'neutral',
    };
  }

  const isPositive = reverseColors ? pct < 0 : pct > 0;
  return {
    text: `${pct > 0 ? '+' : ''}${pct}%`,
    tone: isPositive ? 'positive' : 'negative',
  };
}

export function formatPointDelta(
  current: number,
  prev: number,
  hasData: boolean,
  hasPrevData: boolean,
  reverseColors = false
): DeltaIndicator | null {
  if (!hasData || !hasPrevData) {
    return null;
  }

  const diff = Math.round(current - prev);
  if (diff === 0) {
    return { text: '0%', tone: 'neutral' };
  }

  const isPositive = reverseColors ? diff < 0 : diff > 0;
  return {
    text: `${diff > 0 ? '+' : ''}${diff}%`,
    tone: isPositive ? 'positive' : 'negative',
  };
}

export function buildWebsiteRankColorMap(
  websites: WebsiteInfo[],
  statsById: Record<string, WorkspaceWebsiteStats> | undefined,
  fallbackVisitors: Record<string, number> | undefined,
  metric: DistributionMetric = 'visitors'
): Record<string, string> {
  const ranked = websites
    .map((website) => {
      const stats = statsById?.[website.id];
      const value = stats
        ? stats[metric]
        : metric === 'visitors'
          ? (fallbackVisitors?.[website.id] ?? 0)
          : 0;
      return { id: website.id, value };
    })
    .filter((item) => item.value > 0)
    .sort((a, b) => b.value - a.value);

  const colorMap: Record<string, string> = {};
  ranked.forEach((item, index) => {
    colorMap[item.id] =
      index < TOP_SITE_COLORS.length
        ? TOP_SITE_COLORS[index]
        : ACTIVE_SITE_FALLBACK_COLOR;
  });

  return colorMap;
}

export function buildSparklinePaths(
  values: number[],
  width: number,
  height: number,
  padY = 3
): { line: string; area: string; hasSignal: boolean } {
  if (values.length === 0) {
    const y = (height - padY).toFixed(1);
    return {
      line: `M 1 ${y} L ${(width - 1).toFixed(1)} ${y}`,
      area: '',
      hasSignal: false,
    };
  }

  const maxVal = Math.max(...values);
  const yTop = padY;
  const yBot = height - padY;

  if (maxVal <= 0) {
    const y = yBot.toFixed(1);
    return {
      line: `M 1 ${y} L ${(width - 1).toFixed(1)} ${y}`,
      area: '',
      hasSignal: false,
    };
  }

  const x0 = 1;
  const x1 = width - 1;
  const count = values.length;
  const pts: [number, number][] = values.map((val, idx) => {
    const x = count === 1 ? x0 : x0 + (idx / (count - 1)) * (x1 - x0);
    const y = yBot - (val / maxVal) * (yBot - yTop);
    return [x, y];
  });

  if (pts.length === 1) {
    const y = pts[0][1].toFixed(1);
    const line = `M ${x0} ${y} L ${x1} ${y}`;
    const area = `${line} L ${x1} ${yBot.toFixed(1)} L ${x0} ${yBot.toFixed(1)} Z`;
    return { line, area, hasSignal: true };
  }

  let line = `M ${pts[0][0].toFixed(1)} ${pts[0][1].toFixed(1)}`;
  for (let i = 0; i < pts.length - 1; i++) {
    const p0 = pts[i];
    const p1 = pts[i + 1];
    const mx = ((p0[0] + p1[0]) / 2).toFixed(1);
    line += ` C ${mx} ${p0[1].toFixed(1)}, ${mx} ${p1[1].toFixed(1)}, ${p1[0].toFixed(1)} ${p1[1].toFixed(1)}`;
  }

  const area = `${line} L ${pts[pts.length - 1][0].toFixed(1)} ${yBot.toFixed(1)} L ${pts[0][0].toFixed(1)} ${yBot.toFixed(1)} Z`;
  return { line, area, hasSignal: true };
}
