import dayjs from 'dayjs';
import utc from 'dayjs/plugin/utc.js';
import tz from 'dayjs/plugin/timezone.js';
import type { DateUnit } from '@tianji/shared';
import { logger } from '../../utils/logger.js';
import type {
  VisitorMapGeoNode,
  VisitorMapRange,
  VisitorMapRhythmPoint,
} from './schema.js';

dayjs.extend(utc);
dayjs.extend(tz);

export const VISITOR_MAP_ONLINE_WINDOW_MINUTES = 5;
export const VISITOR_MAP_MAX_GEO_NODES = 250;
export const VISITOR_MAP_MAX_RECENT_SESSIONS = 15;
export const SLOW_HUD_QUERY_MS = 2000;

export function formatClickHouseUtcTimestamp(date: Date): string {
  return dayjs(date).utc().format('YYYY-MM-DD HH:mm:ss.SSS');
}

export function normalizeClickHouseString(
  value: string | null | undefined
): string | null {
  if (typeof value !== 'string') {
    return null;
  }
  const cleaned = value.replace(/\0/g, '');
  return cleaned.trim().length > 0 ? cleaned : null;
}

export function normalizeClickHouseAccuracyRadius(
  value: number | string | null | undefined
): number | null {
  if (value === null || value === undefined || value === '') {
    return null;
  }
  const num = Number(value);
  return Number.isFinite(num) && num >= 0 ? num : null;
}

export function getClickHouseRhythmBucketConfig(
  unit: VisitorMapWindow['unit']
): {
  bucketExpr: string;
  format: string;
} {
  switch (unit) {
    case 'minute':
      return {
        bucketExpr: 'toStartOfMinute(toTimeZone(createdAt, {timezone:String}))',
        format: '%Y-%m-%d %H:%M:00',
      };
    case 'hour':
      return {
        bucketExpr: 'toStartOfHour(toTimeZone(createdAt, {timezone:String}))',
        format: '%Y-%m-%d %H:00:00',
      };
    default:
      return {
        bucketExpr: 'toStartOfDay(toTimeZone(createdAt, {timezone:String}))',
        format: '%Y-%m-%d',
      };
  }
}

export function resolveClickHouseTimezone(timezone: string): string {
  const trimmed = timezone.trim();
  if (!trimmed || trimmed.toLowerCase() === 'utc') {
    return 'UTC';
  }
  try {
    new Intl.DateTimeFormat(undefined, { timeZone: trimmed });
    return trimmed;
  } catch {
    return 'UTC';
  }
}

export async function runHudQuery<T>(
  label: string,
  context: {
    kind: 'website' | 'application';
    id: string;
    range: VisitorMapRange;
  },
  fn: () => Promise<T>
): Promise<T> {
  const startMs = Date.now();
  try {
    const result = await fn();
    const elapsedMs = Date.now() - startMs;
    if (elapsedMs >= SLOW_HUD_QUERY_MS) {
      logger.warn(
        `[VisitorMapHud] Slow query "${label}" for ${context.kind} ${context.id} (${context.range}): ${elapsedMs}ms`
      );
    }
    return result;
  } catch (error) {
    const elapsedMs = Date.now() - startMs;
    logger.error(
      `[VisitorMapHud] Query "${label}" failed for ${context.kind} ${context.id} (${context.range}) after ${elapsedMs}ms:`,
      error
    );
    throw error;
  }
}

export interface VisitorMapWindow {
  startDate: Date;
  endDate: Date;
  onlineStartDate: Date;
  unit: DateUnit;
  bucketCount: number;
}

export function resolveVisitorMapWindow(
  range: VisitorMapRange,
  now: Date = new Date()
): VisitorMapWindow {
  const endDate = new Date(now.getTime());
  const onlineStartDate = new Date(
    endDate.getTime() - VISITOR_MAP_ONLINE_WINDOW_MINUTES * 60 * 1000
  );

  switch (range) {
    case 'live':
      return {
        startDate: new Date(endDate.getTime() - 30 * 60 * 1000),
        endDate,
        onlineStartDate,
        unit: 'minute',
        bucketCount: 30,
      };
    case '24h':
      return {
        startDate: new Date(endDate.getTime() - 24 * 60 * 60 * 1000),
        endDate,
        onlineStartDate,
        unit: 'hour',
        bucketCount: 24,
      };
    case '7d':
      return {
        startDate: new Date(endDate.getTime() - 7 * 24 * 60 * 60 * 1000),
        endDate,
        onlineStartDate,
        unit: 'day',
        bucketCount: 7,
      };
    case '30d':
      return {
        startDate: new Date(endDate.getTime() - 30 * 24 * 60 * 60 * 1000),
        endDate,
        onlineStartDate,
        unit: 'day',
        bucketCount: 30,
      };
  }
}

export function buildGeoNodeId(
  country: string | null | undefined,
  city: string | null | undefined,
  latitude: number,
  longitude: number
): string {
  const cc = (country || 'XX').trim().toUpperCase();
  const citySlug = (city || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  const latKey = latitude.toFixed(2);
  const lngKey = longitude.toFixed(2);
  return `${cc}:${citySlug || 'loc'}:${latKey},${lngKey}`;
}

function getBucketKey(date: dayjs.Dayjs, unit: DateUnit): string {
  if (unit === 'minute') {
    return date.format('YYYY-MM-DD HH:mm');
  }
  if (unit === 'hour') {
    return date.format('YYYY-MM-DD HH');
  }
  return date.format('YYYY-MM-DD');
}

function normalizeTimezone(timezone?: string): string {
  const trimmed = timezone?.trim();
  if (!trimmed || trimmed.toLowerCase() === 'utc') {
    return 'UTC';
  }
  return trimmed;
}

function formatInTimezone(input: Date | string, timezone: string): dayjs.Dayjs {
  const safeTz = normalizeTimezone(timezone);
  if (safeTz === 'UTC') {
    return dayjs.utc(input);
  }
  try {
    return dayjs(input).tz(safeTz);
  } catch {
    return dayjs.utc(input);
  }
}

function extractBucketKey(
  rawDate: string,
  unit: DateUnit,
  timezone: string
): string | null {
  const trimmed = rawDate.trim();
  // PostgreSQL getDateQuery() returns timezone-naive strings already in `timezone`
  if (/^\d{4}-\d{2}-\d{2}(?:[ T]\d{2}:\d{2}(?::\d{2})?)?$/.test(trimmed)) {
    const normalized = trimmed.replace('T', ' ');
    if (unit === 'minute') {
      return normalized.length >= 16 ? normalized.slice(0, 16) : null;
    }
    if (unit === 'hour') {
      return normalized.length >= 13 ? normalized.slice(0, 13) : null;
    }
    return normalized.slice(0, 10);
  }

  const parsed = formatInTimezone(trimmed, timezone);
  return parsed.isValid() ? getBucketKey(parsed, unit) : null;
}

function buildBucketAnchor(
  endDate: Date,
  unit: DateUnit,
  timezone: string
): dayjs.Dayjs {
  const safeTz = normalizeTimezone(timezone);
  const zoned = formatInTimezone(endDate, safeTz);

  if (safeTz === 'UTC') {
    return zoned.startOf(unit);
  }

  try {
    if (unit === 'minute') {
      return dayjs.tz(`${zoned.format('YYYY-MM-DD HH:mm')}:00`, safeTz);
    }
    if (unit === 'hour') {
      return dayjs.tz(`${zoned.format('YYYY-MM-DD HH')}:00:00`, safeTz);
    }
    return dayjs.tz(`${zoned.format('YYYY-MM-DD')} 00:00:00`, safeTz);
  } catch {
    return dayjs.utc(endDate).startOf(unit);
  }
}

export function fillRhythmBuckets(
  rows: Array<{ date: string; count: number }>,
  window: VisitorMapWindow,
  timezone = 'UTC'
): VisitorMapRhythmPoint[] {
  const safeTimezone = normalizeTimezone(timezone);
  const countByKey = new Map<string, number>();

  for (const row of rows) {
    const key = extractBucketKey(row.date, window.unit, safeTimezone);
    if (!key) {
      continue;
    }
    countByKey.set(key, (countByKey.get(key) ?? 0) + Number(row.count || 0));
  }

  const end = buildBucketAnchor(window.endDate, window.unit, safeTimezone);
  const points: VisitorMapRhythmPoint[] = [];

  for (let i = window.bucketCount - 1; i >= 0; i--) {
    if (window.unit === 'day' && safeTimezone !== 'UTC') {
      const dayKey = dayjs
        .utc(end.format('YYYY-MM-DD'))
        .subtract(i, 'day')
        .format('YYYY-MM-DD');
      let isoDate: string;
      try {
        isoDate = dayjs.tz(`${dayKey} 00:00:00`, safeTimezone).toISOString();
      } catch {
        isoDate = dayjs.utc(`${dayKey} 00:00:00`).toISOString();
      }
      points.push({
        date: isoDate,
        count: countByKey.get(dayKey) ?? 0,
      });
      continue;
    }

    const bucket = end.subtract(i, window.unit);
    const key = getBucketKey(bucket, window.unit);
    points.push({
      date: bucket.toISOString(),
      count: countByKey.get(key) ?? 0,
    });
  }

  return points;
}

export function pickCountryNodeMap(
  nodes: VisitorMapGeoNode[]
): Map<string, string> {
  const map = new Map<string, { nodeId: string; count: number }>();

  for (const node of nodes) {
    const cc = node.country?.trim();
    if (!cc) {
      continue;
    }
    const existing = map.get(cc);
    if (!existing || node.count > existing.count) {
      map.set(cc, { nodeId: node.id, count: node.count });
    }
  }

  return new Map(
    Array.from(map.entries()).map(([cc, entry]) => [cc, entry.nodeId])
  );
}
