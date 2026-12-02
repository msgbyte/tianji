import { TRPCError } from '@trpc/server';
import dayjs from 'dayjs';
import { prisma } from '../_client.js';
import { getDateQuery } from '../../utils/prisma.js';
import { EVENT_TYPE } from '../../utils/const.js';
import { env } from '../../utils/env.js';
import { logger } from '../../utils/logger.js';
import { clickhouse } from '../../clickhouse/index.js';
import { clickhouseHealthManager } from '../../clickhouse/health.js';
import {
  getWebsiteOnlineUserCount,
  getWebsitePageviewMetrics,
  getWorkspaceWebsiteStats,
} from '../website/index.js';
import {
  VisitorMapGeoNode,
  VisitorMapHudOutput,
  VisitorMapRange,
  VisitorMapRecentSession,
} from './schema.js';
import {
  buildGeoNodeId,
  fillRhythmBuckets,
  pickCountryNodeMap,
  resolveVisitorMapWindow,
  VISITOR_MAP_MAX_GEO_NODES,
  VISITOR_MAP_MAX_RECENT_SESSIONS,
  type VisitorMapWindow,
} from './shared.js';

interface WebsiteGeoClusterRow {
  latBucket: number;
  lngBucket: number;
  latitude: number;
  longitude: number;
  country: string | null;
  subdivision1: string | null;
  city: string | null;
  accuracyRadius: number | null;
  ip: string | null;
  browser: string | null;
  os: string | null;
  osVersion: string | null;
  device: string | null;
  screen: string | null;
  language: string | null;
  urlPath: string | null;
  referrerDomain: string | null;
  utmSource: string | null;
  sessionCount: bigint | number;
  onlineCount: bigint | number;
  latestAt: Date;
}

interface ClickHouseWebsiteGeoClusterRow {
  latBucket: number | string;
  lngBucket: number | string;
  latitude: number | string;
  longitude: number | string;
  country: string | null;
  subdivision1: string | null;
  city: string | null;
  accuracyRadius: number | string | null;
  ip: string | null;
  browser: string | null;
  os: string | null;
  osVersion: string | null;
  device: string | null;
  screen: string | null;
  language: string | null;
  urlPath: string | null;
  referrerDomain: string | null;
  utmSource: string | null;
  sessionCount: number | string;
  onlineCount: number | string;
  latestAtMs: number | string;
}

interface WebsiteRecentRow {
  id: string;
  country: string | null;
  subdivision1: string | null;
  city: string | null;
  longitude: number | null;
  latitude: number | null;
  accuracyRadius: number | null;
  ip: string | null;
  browser: string | null;
  os: string | null;
  osVersion: string | null;
  device: string | null;
  screen: string | null;
  language: string | null;
  urlPath: string | null;
  referrerDomain: string | null;
  utmSource: string | null;
  createdAt: Date;
}

interface WebsiteSessionBreakdownRow {
  dimension: 'country' | 'browser';
  x: string | null;
  y: bigint | number | string;
}

const SLOW_HUD_QUERY_MS = 2000;
const inFlightWebsiteVisitorMapHud = new Map<
  string,
  Promise<VisitorMapHudOutput>
>();

function formatClickHouseUtcTimestamp(date: Date): string {
  return dayjs(date).utc().format('YYYY-MM-DD HH:mm:ss.SSS');
}

function normalizeClickHouseString(
  value: string | null | undefined
): string | null {
  if (typeof value !== 'string') {
    return null;
  }
  const cleaned = value.replace(/\0/g, '');
  return cleaned.trim().length > 0 ? cleaned : null;
}

function normalizeClickHouseAccuracyRadius(
  value: number | string | null | undefined
): number | null {
  if (value === null || value === undefined || value === '') {
    return null;
  }
  const num = Number(value);
  return Number.isFinite(num) && num >= 0 ? num : null;
}

async function runHudQuery<T>(
  label: string,
  context: { websiteId: string; range: VisitorMapRange },
  fn: () => Promise<T>
): Promise<T> {
  const startMs = Date.now();
  try {
    const result = await fn();
    const elapsedMs = Date.now() - startMs;
    if (elapsedMs >= SLOW_HUD_QUERY_MS) {
      logger.warn(
        `[VisitorMapHud] Slow query "${label}" for website ${context.websiteId} (${context.range}): ${elapsedMs}ms`
      );
    }
    return result;
  } catch (error) {
    const elapsedMs = Date.now() - startMs;
    logger.error(
      `[VisitorMapHud] Query "${label}" failed for website ${context.websiteId} (${context.range}) after ${elapsedMs}ms:`,
      error
    );
    throw error;
  }
}

function getClickHouseRhythmBucketConfig(unit: VisitorMapWindow['unit']): {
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

function resolveClickHouseTimezone(timezone: string): string {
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

async function getWebsiteRhythmRows(params: {
  websiteId: string;
  startDate: Date;
  endDate: Date;
  unit: VisitorMapWindow['unit'];
  timezone: string;
  preferClickHouse: boolean;
}): Promise<{ date: string; count: number }[]> {
  const {
    websiteId,
    startDate,
    endDate,
    unit,
    timezone,
    preferClickHouse,
  } = params;

  if (
    preferClickHouse &&
    env.clickhouse.enable &&
    clickhouseHealthManager.isClickHouseHealthy()
  ) {
    try {
      const chTimezone = resolveClickHouseTimezone(timezone);
      const { bucketExpr, format } = getClickHouseRhythmBucketConfig(unit);
      const result = await clickhouse.query({
        query: `
          SELECT
            formatDateTime(bucket, '${format}', {timezone:String}) AS date,
            count() AS count
          FROM (
            SELECT ${bucketExpr} AS bucket
            FROM WebsiteEvent
            WHERE websiteId = {websiteId:String}
              AND createdAt >= toDateTime64({start:String}, 3, 'UTC')
              AND createdAt <= toDateTime64({end:String}, 3, 'UTC')
          )
          GROUP BY bucket
          ORDER BY bucket
        `,
        query_params: {
          websiteId,
          timezone: chTimezone,
          start: formatClickHouseUtcTimestamp(startDate),
          end: formatClickHouseUtcTimestamp(endDate),
        },
      });
      const json = await result.json<{ date: string; count: string | number }>();
      return (json?.data ?? []).map((row) => ({
        date: String(row.date),
        count: Number(row.count) || 0,
      }));
    } catch (error) {
      logger.warn(
        `ClickHouse getWebsiteRhythmRows failed, falling back to PostgreSQL: ${error}`
      );
      clickhouseHealthManager.forceHealthCheck().catch(() => {});
    }
  }

  const rows = await prisma.$queryRaw<{ date: string; count: bigint }[]>`
    SELECT
      ${getDateQuery('"WebsiteEvent"."createdAt"', unit, timezone)} AS date,
      COUNT(*) AS count
    FROM "WebsiteEvent"
    WHERE "websiteId" = ${websiteId}
      AND "createdAt" >= ${startDate}
      AND "createdAt" <= ${endDate}
    GROUP BY 1
    ORDER BY 1
  `;

  return rows.map((row) => ({
    date: row.date,
    count: Number(row.count),
  }));
}

async function getWebsiteGeoClusterRows(params: {
  websiteId: string;
  effectiveStartDate: Date;
  endDate: Date;
  onlineStartDate: Date;
  preferClickHouse: boolean;
}): Promise<WebsiteGeoClusterRow[]> {
  const {
    websiteId,
    effectiveStartDate,
    endDate,
    onlineStartDate,
    preferClickHouse,
  } = params;

  if (
    preferClickHouse &&
    env.clickhouse.enable &&
    clickhouseHealthManager.isClickHouseHealthy()
  ) {
    try {
      const result = await clickhouse.query({
        query: `
          SELECT
            ws.latBucket AS latBucket,
            ws.lngBucket AS lngBucket,
            ws.countryKey AS country,
            ws.cityKey AS city,
            argMax(ws.latitude, tuple(ws.activityAt, ws.id)) AS latitude,
            argMax(ws.longitude, tuple(ws.activityAt, ws.id)) AS longitude,
            argMax(ws.subdivision1, tuple(ws.activityAt, ws.id)) AS subdivision1,
            argMax(ws.accuracyRadius, tuple(ws.activityAt, ws.id)) AS accuracyRadius,
            argMax(ws.ip, tuple(ws.activityAt, ws.id)) AS ip,
            argMax(ws.browser, tuple(ws.activityAt, ws.id)) AS browser,
            argMax(ws.os, tuple(ws.activityAt, ws.id)) AS os,
            argMax(ws.osVersion, tuple(ws.activityAt, ws.id)) AS osVersion,
            argMax(ws.device, tuple(ws.activityAt, ws.id)) AS device,
            argMax(ws.screen, tuple(ws.activityAt, ws.id)) AS screen,
            argMax(ws.language, tuple(ws.activityAt, ws.id)) AS language,
            argMax(ws.urlPath, tuple(ws.activityAt, ws.id)) AS urlPath,
            argMax(ws.referrerDomain, tuple(ws.activityAt, ws.id)) AS referrerDomain,
            argMax(ws.utmSource, tuple(ws.activityAt, ws.id)) AS utmSource,
            count() AS sessionCount,
            countIf(ws.activityAt >= toDateTime64({onlineStart:String}, 3, 'UTC')) AS onlineCount,
            toUnixTimestamp64Milli(max(ws.activityAt)) AS latestAtMs
          FROM (
            SELECT
              s.id AS id,
              round(coalesce(argMax(s.latitude, s.createdAt), 0.0), 2) AS latBucket,
              round(coalesce(argMax(s.longitude, s.createdAt), 0.0), 2) AS lngBucket,
              argMax(replaceAll(toString(s.country), '\\0', ''), s.createdAt) AS countryKey,
              argMax(s.city, s.createdAt) AS cityKey,
              coalesce(argMax(s.latitude, s.createdAt), 0.0) AS latitude,
              coalesce(argMax(s.longitude, s.createdAt), 0.0) AS longitude,
              argMax(s.subdivision1, s.createdAt) AS subdivision1,
              argMax(coalesce(toInt64(s.accuracyRadius), toInt64(-1)), s.createdAt) AS accuracyRadius,
              argMax(s.ip, s.createdAt) AS ip,
              argMax(s.browser, s.createdAt) AS browser,
              argMax(s.os, s.createdAt) AS os,
              argMax(coalesce(s.osVersion, ''), s.createdAt) AS osVersion,
              argMax(s.device, s.createdAt) AS device,
              argMax(s.screen, s.createdAt) AS screen,
              argMax(s.language, s.createdAt) AS language,
              any(if(coalesce(e.hasEvent, 0) = 1, coalesce(e.urlPath, ''), '')) AS urlPath,
              any(if(coalesce(e.hasEvent, 0) = 1, coalesce(e.referrerDomain, ''), '')) AS referrerDomain,
              any(if(coalesce(e.hasEvent, 0) = 1, coalesce(e.utmSource, ''), '')) AS utmSource,
              if(
                any(coalesce(e.hasEvent, 0)) = 1,
                any(coalesce(e.lastEventAt, s.createdAt)),
                max(s.createdAt)
              ) AS activityAt
            FROM (
              SELECT
                id,
                latitude,
                longitude,
                country,
                subdivision1,
                city,
                accuracyRadius,
                ip,
                browser,
                os,
                osVersion,
                device,
                screen,
                language,
                createdAt
              FROM WebsiteSession
              WHERE websiteId = {websiteId:String}
                AND isNotNull(latitude)
                AND isNotNull(longitude)
                AND (
                  id IN (
                    SELECT DISTINCT sessionId
                    FROM WebsiteEvent
                    WHERE websiteId = {websiteId:String}
                      AND createdAt >= toDateTime64({start:String}, 3, 'UTC')
                      AND createdAt <= toDateTime64({end:String}, 3, 'UTC')
                  )
                  OR (
                    createdAt >= toDateTime64({start:String}, 3, 'UTC')
                    AND createdAt <= toDateTime64({end:String}, 3, 'UTC')
                  )
                )
            ) AS s
            LEFT JOIN (
              SELECT
                sessionId,
                toUInt8(1) AS hasEvent,
                max(createdAt) AS lastEventAt,
                argMax(urlPath, tuple(createdAt, id)) AS urlPath,
                argMax(coalesce(referrerDomain, ''), tuple(createdAt, id)) AS referrerDomain,
                argMax(coalesce(utmSource, ''), tuple(createdAt, id)) AS utmSource
              FROM WebsiteEvent
              WHERE websiteId = {websiteId:String}
                AND createdAt >= toDateTime64({start:String}, 3, 'UTC')
                AND createdAt <= toDateTime64({end:String}, 3, 'UTC')
              GROUP BY sessionId
            ) AS e ON e.sessionId = s.id
            GROUP BY s.id
          ) AS ws
          GROUP BY ws.latBucket, ws.lngBucket, ws.countryKey, ws.cityKey
          ORDER BY sessionCount DESC, latestAtMs DESC
          LIMIT {limit:UInt32}
        `,
        query_params: {
          websiteId,
          start: formatClickHouseUtcTimestamp(effectiveStartDate),
          end: formatClickHouseUtcTimestamp(endDate),
          onlineStart: formatClickHouseUtcTimestamp(onlineStartDate),
          limit: VISITOR_MAP_MAX_GEO_NODES,
        },
      });
      const json = await result.json<ClickHouseWebsiteGeoClusterRow>();
      return (json?.data ?? []).map((row) => {
        const latestAtMs = Number(row.latestAtMs);
        return {
          latBucket: Number(row.latBucket),
          lngBucket: Number(row.lngBucket),
          latitude: Number(row.latitude),
          longitude: Number(row.longitude),
          country: normalizeClickHouseString(row.country),
          subdivision1: normalizeClickHouseString(row.subdivision1),
          city: normalizeClickHouseString(row.city),
          accuracyRadius: normalizeClickHouseAccuracyRadius(row.accuracyRadius),
          ip: normalizeClickHouseString(row.ip),
          browser: normalizeClickHouseString(row.browser),
          os: normalizeClickHouseString(row.os),
          osVersion: normalizeClickHouseString(row.osVersion),
          device: normalizeClickHouseString(row.device),
          screen: normalizeClickHouseString(row.screen),
          language: normalizeClickHouseString(row.language),
          urlPath: normalizeClickHouseString(row.urlPath),
          referrerDomain: normalizeClickHouseString(row.referrerDomain),
          utmSource: normalizeClickHouseString(row.utmSource),
          sessionCount: Number(row.sessionCount) || 0,
          onlineCount: Number(row.onlineCount) || 0,
          latestAt: Number.isFinite(latestAtMs)
            ? new Date(latestAtMs)
            : new Date(0),
        };
      });
    } catch (error) {
      logger.warn(
        `ClickHouse getWebsiteGeoClusterRows failed, falling back to PostgreSQL: ${error}`
      );
      clickhouseHealthManager.forceHealthCheck().catch(() => {});
    }
  }

  return prisma.$queryRaw<WebsiteGeoClusterRow[]>`
    WITH active_events AS (
      SELECT
        "sessionId",
        MAX("createdAt") AS "lastEventAt"
      FROM "WebsiteEvent"
      WHERE "websiteId" = ${websiteId}
        AND "createdAt" >= ${effectiveStartDate}
        AND "createdAt" <= ${endDate}
      GROUP BY "sessionId"
    ),
    window_sessions AS (
      SELECT
        s."id",
        ROUND(CAST(s."latitude" AS numeric), 2)::double precision AS "latBucket",
        ROUND(CAST(s."longitude" AS numeric), 2)::double precision AS "lngBucket",
        COALESCE(s."country", '') AS "countryKey",
        COALESCE(s."city", '') AS "cityKey",
        e."lastEventAt" AS "activityAt"
      FROM active_events e
      JOIN "WebsiteSession" s ON s."id" = e."sessionId"
      WHERE s."websiteId" = ${websiteId}
        AND s."latitude" IS NOT NULL
        AND s."longitude" IS NOT NULL
      UNION ALL
      SELECT
        s."id",
        ROUND(CAST(s."latitude" AS numeric), 2)::double precision AS "latBucket",
        ROUND(CAST(s."longitude" AS numeric), 2)::double precision AS "lngBucket",
        COALESCE(s."country", '') AS "countryKey",
        COALESCE(s."city", '') AS "cityKey",
        s."createdAt" AS "activityAt"
      FROM "WebsiteSession" s
      WHERE s."websiteId" = ${websiteId}
        AND s."createdAt" >= ${effectiveStartDate}
        AND s."createdAt" <= ${endDate}
        AND s."latitude" IS NOT NULL
        AND s."longitude" IS NOT NULL
        AND NOT EXISTS (
          SELECT 1
          FROM active_events e
          WHERE e."sessionId" = s."id"
        )
    ),
    top_clusters AS (
      SELECT
        "latBucket",
        "lngBucket",
        "countryKey",
        "cityKey",
        COUNT(*) AS "sessionCount",
        COUNT(*) FILTER (WHERE "activityAt" >= ${onlineStartDate}) AS "onlineCount",
        MAX("activityAt") AS "latestAt",
        split_part(
          MAX(to_char("activityAt" AT TIME ZONE 'UTC', 'YYYYMMDDHH24MISSUS') || '|' || "id"::text),
          '|',
          2
        )::uuid AS "latestSessionId"
      FROM window_sessions
      GROUP BY 1, 2, 3, 4
      ORDER BY "sessionCount" DESC, "latestAt" DESC
      LIMIT ${VISITOR_MAP_MAX_GEO_NODES}
    )
    SELECT
      c."latBucket",
      c."lngBucket",
      s."latitude",
      s."longitude",
      s."country",
      s."subdivision1",
      s."city",
      s."accuracyRadius",
      s."ip",
      s."browser",
      s."os",
      s."osVersion",
      s."device",
      s."screen",
      s."language",
      ev."urlPath",
      ev."referrerDomain",
      ev."utmSource",
      c."sessionCount",
      c."onlineCount",
      c."latestAt"
    FROM top_clusters c
    JOIN "WebsiteSession" s ON s."id" = c."latestSessionId"
    LEFT JOIN LATERAL (
      SELECT
        e."urlPath",
        e."referrerDomain",
        e."utmSource"
      FROM "WebsiteEvent" e
      WHERE e."websiteId" = ${websiteId}
        AND e."sessionId" = c."latestSessionId"
        AND e."createdAt" >= ${effectiveStartDate}
        AND e."createdAt" <= ${endDate}
      ORDER BY e."createdAt" DESC
      LIMIT 1
    ) ev ON TRUE
    ORDER BY c."sessionCount" DESC, c."latestAt" DESC
  `;
}

async function getWebsiteRecentRows(params: {
  websiteId: string;
  effectiveStartDate: Date;
  endDate: Date;
}): Promise<WebsiteRecentRow[]> {
  const { websiteId, effectiveStartDate, endDate } = params;

  // Limit WebsiteEvent rows before joining WebsiteSession so PostgreSQL stays on
  // the (websiteId, createdAt) index instead of evaluating join plans over full windows.
  return prisma.$queryRaw<WebsiteRecentRow[]>`
    WITH recent_events AS (
      SELECT
        "id",
        "sessionId",
        "urlPath",
        "referrerDomain",
        "utmSource",
        "createdAt"
      FROM "WebsiteEvent"
      WHERE "websiteId" = ${websiteId}
        AND "createdAt" >= ${effectiveStartDate}
        AND "createdAt" <= ${endDate}
      ORDER BY "createdAt" DESC
      LIMIT ${VISITOR_MAP_MAX_RECENT_SESSIONS}
    )
    SELECT
      e."id",
      s."country",
      s."subdivision1",
      s."city",
      s."longitude",
      s."latitude",
      s."accuracyRadius",
      s."ip",
      s."browser",
      s."os",
      s."osVersion",
      s."device",
      s."screen",
      s."language",
      e."urlPath",
      e."referrerDomain",
      e."utmSource",
      e."createdAt"
    FROM recent_events e
    JOIN "WebsiteSession" s ON s."id" = e."sessionId"
    ORDER BY e."createdAt" DESC
  `;
}

function splitSessionBreakdownRows(rows: WebsiteSessionBreakdownRow[]): {
  countryRows: { x: string; y: number }[];
  browserRows: { x: string; y: number }[];
} {
  const countryRows: { x: string; y: number }[] = [];
  const browserRows: { x: string; y: number }[] = [];

  for (const row of rows) {
    const cleaned = normalizeClickHouseString(row.x);
    if (!cleaned) {
      continue;
    }
    const item = { x: cleaned, y: Number(row.y) || 0 };
    if (row.dimension === 'country') {
      countryRows.push(item);
    } else if (row.dimension === 'browser') {
      browserRows.push(item);
    }
  }

  countryRows.sort((a, b) => b.y - a.y);
  browserRows.sort((a, b) => b.y - a.y);

  return { countryRows, browserRows };
}

async function getWebsiteSessionBreakdowns(params: {
  websiteId: string;
  effectiveStartDate: Date;
  endDate: Date;
  preferClickHouse: boolean;
}): Promise<{
  countryRows: { x: string; y: number }[];
  browserRows: { x: string; y: number }[];
}> {
  const { websiteId, effectiveStartDate, endDate, preferClickHouse } = params;

  if (
    preferClickHouse &&
    env.clickhouse.enable &&
    clickhouseHealthManager.isClickHouseHealthy()
  ) {
    try {
      const result = await clickhouse.query({
        query: `
          SELECT
            tupleElement(pair, 1) AS dimension,
            tupleElement(pair, 2) AS x,
            uniqExact(visitorId) AS y
          FROM (
            SELECT
              v.visitorId AS visitorId,
              arrayJoin([
                tuple('country', s.country),
                tuple('browser', s.browser)
              ]) AS pair
            FROM (
              SELECT DISTINCT
                sessionId,
                coalesce(distinctId, sessionId) AS visitorId
              FROM WebsiteEvent
              WHERE websiteId = {websiteId:String}
                AND createdAt >= toDateTime64({start:String}, 3, 'UTC')
                AND createdAt <= toDateTime64({end:String}, 3, 'UTC')
                AND eventType = {eventType:UInt8}
            ) AS v
            INNER JOIN (
              SELECT
                id,
                argMax(replaceAll(toString(country), '\\0', ''), createdAt) AS country,
                argMax(browser, createdAt) AS browser
              FROM WebsiteSession
              WHERE websiteId = {websiteId:String}
                AND id IN (
                  SELECT DISTINCT sessionId
                  FROM WebsiteEvent
                  WHERE websiteId = {websiteId:String}
                    AND createdAt >= toDateTime64({start:String}, 3, 'UTC')
                    AND createdAt <= toDateTime64({end:String}, 3, 'UTC')
                    AND eventType = {eventType:UInt8}
                )
              GROUP BY id
            ) AS s ON s.id = v.sessionId
          )
          WHERE tupleElement(pair, 2) != ''
          GROUP BY tupleElement(pair, 1), tupleElement(pair, 2)
          ORDER BY dimension ASC, y DESC
        `,
        query_params: {
          websiteId,
          start: formatClickHouseUtcTimestamp(effectiveStartDate),
          end: formatClickHouseUtcTimestamp(endDate),
          eventType: EVENT_TYPE.pageView,
        },
      });
      const json = await result.json<WebsiteSessionBreakdownRow>();
      return splitSessionBreakdownRows(json?.data ?? []);
    } catch (error) {
      logger.warn(
        `ClickHouse getWebsiteSessionBreakdowns failed, falling back to PostgreSQL: ${error}`
      );
      clickhouseHealthManager.forceHealthCheck().catch(() => {});
    }
  }

  // Deduplicate active (sessionId, visitorId) pairs before joining WebsiteSession
  // scoped to this website, and aggregate country/browser separately via HashAggregate.
  const rows = await prisma.$queryRaw<WebsiteSessionBreakdownRow[]>`
    WITH active_visitors AS (
      SELECT DISTINCT
        "sessionId",
        COALESCE("distinctId", "sessionId") AS "visitorId"
      FROM "WebsiteEvent"
      WHERE "websiteId" = ${websiteId}
        AND "createdAt" >= ${effectiveStartDate}
        AND "createdAt" <= ${endDate}
        AND "eventType" = ${EVENT_TYPE.pageView}
    ),
    session_visitors AS (
      SELECT
        s."country",
        s."browser",
        v."visitorId"
      FROM active_visitors v
      JOIN "WebsiteSession" s ON s."id" = v."sessionId"
      WHERE s."websiteId" = ${websiteId}
    )
    SELECT
      'country'::text AS "dimension",
      "country"::text AS "x",
      COUNT(*)::bigint AS "y"
    FROM (
      SELECT DISTINCT "country", "visitorId"
      FROM session_visitors
      WHERE "country" IS NOT NULL AND "country" <> ''
    ) c
    GROUP BY "country"
    UNION ALL
    SELECT
      'browser'::text AS "dimension",
      "browser"::text AS "x",
      COUNT(*)::bigint AS "y"
    FROM (
      SELECT DISTINCT "browser", "visitorId"
      FROM session_visitors
      WHERE "browser" IS NOT NULL AND "browser" <> ''
    ) b
    GROUP BY "browser"
  `;

  return splitSessionBreakdownRows(rows);
}

async function computeWebsiteVisitorMapHud(params: {
  workspaceId: string;
  websiteId: string;
  range: VisitorMapRange;
  timezone: string;
}): Promise<VisitorMapHudOutput> {
  const { workspaceId, websiteId, range, timezone } = params;

  const website = await prisma.website.findUnique({
    where: {
      id: websiteId,
      workspaceId,
      deletedAt: null,
    },
    select: {
      id: true,
      name: true,
      domain: true,
      resetAt: true,
    },
  });

  if (!website) {
    throw new TRPCError({
      code: 'NOT_FOUND',
      message: 'Website not found',
    });
  }

  const window = resolveVisitorMapWindow(range);
  const effectiveStartDate =
    website.resetAt && website.resetAt > window.startDate
      ? website.resetAt
      : window.startDate;
  const preferClickHouse = range !== 'live';
  const filters = {
    startDate: window.startDate,
    endDate: window.endDate,
    timezone,
    unit: window.unit,
  };
  const queryContext = { websiteId, range };

  const [
    online,
    statsRows,
    rhythmRows,
    geoClusterRows,
    recentRows,
    { countryRows, browserRows },
    pageRows,
  ] = await Promise.all([
    runHudQuery('online', queryContext, () =>
      getWebsiteOnlineUserCount(websiteId)
    ),
    runHudQuery('stats', queryContext, () =>
      getWorkspaceWebsiteStats(websiteId, filters)
    ),
    runHudQuery('rhythm', queryContext, () =>
      getWebsiteRhythmRows({
        websiteId,
        startDate: effectiveStartDate,
        endDate: window.endDate,
        unit: window.unit,
        timezone,
        preferClickHouse,
      })
    ),
    runHudQuery('geoClusters', queryContext, () =>
      getWebsiteGeoClusterRows({
        websiteId,
        effectiveStartDate,
        endDate: window.endDate,
        onlineStartDate: window.onlineStartDate,
        preferClickHouse,
      })
    ),
    runHudQuery('recentSessions', queryContext, () =>
      getWebsiteRecentRows({
        websiteId,
        effectiveStartDate,
        endDate: window.endDate,
      })
    ),
    runHudQuery('sessionBreakdowns', queryContext, () =>
      getWebsiteSessionBreakdowns({
        websiteId,
        effectiveStartDate,
        endDate: window.endDate,
        preferClickHouse,
      })
    ),
    runHudQuery('pages', queryContext, () =>
      getWebsitePageviewMetrics(websiteId, 'urlPath', filters)
    ),
  ]);

  const nodes: VisitorMapGeoNode[] = geoClusterRows.map((row) => ({
    id: buildGeoNodeId(row.country, row.city, row.latBucket, row.lngBucket),
    longitude: Number(row.longitude),
    latitude: Number(row.latitude),
    count: Number(row.sessionCount),
    online: Number(row.onlineCount),
    country: row.country,
    subdivision1: row.subdivision1,
    city: row.city,
    accuracyRadius: row.accuracyRadius,
    ip: row.ip,
    browser: row.browser,
    os: row.os,
    osVersion: row.osVersion,
    device: row.device,
    screen: row.screen,
    language: row.language,
    urlPath: row.urlPath,
    referrerDomain: row.referrerDomain,
    utmSource: row.utmSource,
    latestAt: new Date(row.latestAt).toISOString(),
  }));

  const nodeIdSet = new Set(nodes.map((n) => n.id));
  const countryNodeMap = pickCountryNodeMap(nodes);

  const recentSessions: VisitorMapRecentSession[] = recentRows.map((row) => {
    const candidateNodeId =
      row.latitude !== null && row.longitude !== null
        ? buildGeoNodeId(
            row.country,
            row.city,
            Number(row.latitude.toFixed(2)),
            Number(row.longitude.toFixed(2))
          )
        : null;
    const nodeId =
      candidateNodeId && nodeIdSet.has(candidateNodeId)
        ? candidateNodeId
        : row.country
          ? (countryNodeMap.get(row.country) ?? null)
          : null;

    return {
      id: row.id,
      nodeId,
      country: row.country,
      subdivision1: row.subdivision1,
      city: row.city,
      longitude: row.longitude,
      latitude: row.latitude,
      accuracyRadius: row.accuracyRadius,
      ip: row.ip,
      browser: row.browser,
      os: row.os,
      osVersion: row.osVersion,
      device: row.device,
      screen: row.screen,
      language: row.language,
      urlPath: row.urlPath,
      referrerDomain: row.referrerDomain,
      utmSource: row.utmSource,
      createdAt: new Date(row.createdAt).toISOString(),
    };
  });

  const stats = statsRows[0] ?? {
    pageviews: 0,
    uniques: 0,
    bounces: 0,
    totaltime: 0,
  };
  const visitors = Number(stats.uniques) || 0;
  const events = Number(stats.pageviews) || 0;
  const bounces = Number(stats.bounces) || 0;
  const totalTime = Number(stats.totaltime) || 0;
  const bounceRate =
    visitors > 0 ? Math.min(100, Math.round((bounces / visitors) * 1000) / 10) : null;
  const avgDurationSec =
    visitors > 0 ? Math.max(0, Math.round(totalTime / visitors)) : null;

  const validCountries = countryRows.filter((item) => item.x);
  const countryCount =
    validCountries.length > 0
      ? validCountries.length
      : new Set(nodes.map((n) => n.country).filter(Boolean)).size;

  const countriesBreakdown = validCountries.slice(0, 5).map((item) => {
    const code = String(item.x);
    return {
      key: code,
      label: code,
      count: Number(item.y),
      nodeId: countryNodeMap.get(code),
    };
  });

  const pagesBreakdown = pageRows
    .filter((item) => item.x)
    .slice(0, 5)
    .map((item) => ({
      key: String(item.x),
      label: String(item.x),
      count: Number(item.y),
    }));

  const clientsBreakdown = browserRows
    .filter((item) => item.x)
    .slice(0, 5)
    .map((item) => ({
      key: String(item.x),
      label: String(item.x),
      count: Number(item.y),
    }));

  return {
    kind: 'website',
    id: website.id,
    title: website.domain || website.name,
    subtitle: website.name,
    range,
    startAt: window.startDate.toISOString(),
    endAt: window.endDate.toISOString(),
    summary: {
      online,
      visitors,
      events,
      countries: countryCount,
      bounceRate,
      avgDurationSec,
      topVersion: null,
      topVersionPercent: null,
      topOsShares: [],
    },
    nodes,
    recentSessions,
    rhythm: fillRhythmBuckets(rhythmRows, window, timezone),
    breakdowns: {
      countries: countriesBreakdown,
      secondary: pagesBreakdown,
      tertiary: clientsBreakdown,
    },
  };
}

export async function getWebsiteVisitorMapHud(params: {
  workspaceId: string;
  websiteId: string;
  range: VisitorMapRange;
  timezone?: string;
}): Promise<VisitorMapHudOutput> {
  const { workspaceId, websiteId, range, timezone = 'utc' } = params;
  const inFlightKey = `${workspaceId}:${websiteId}:${range}:${timezone}`;
  const existing = inFlightWebsiteVisitorMapHud.get(inFlightKey);
  if (existing) {
    return existing;
  }

  const request = computeWebsiteVisitorMapHud({
    workspaceId,
    websiteId,
    range,
    timezone,
  }).finally(() => {
    if (inFlightWebsiteVisitorMapHud.get(inFlightKey) === request) {
      inFlightWebsiteVisitorMapHud.delete(inFlightKey);
    }
  });

  inFlightWebsiteVisitorMapHud.set(inFlightKey, request);
  return request;
}
