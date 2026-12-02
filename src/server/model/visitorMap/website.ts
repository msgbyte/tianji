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
  getWebsiteSessionMetrics,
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
  sessionCount: bigint;
  onlineCount: bigint;
  latestAt: Date;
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
  y: bigint;
}

function getClickHouseRhythmDateExpr(unit: VisitorMapWindow['unit']): string {
  switch (unit) {
    case 'minute':
      return "formatDateTime(toStartOfMinute(createdAt, {timezone:String}), '%Y-%m-%d %H:%M:00', {timezone:String})";
    case 'hour':
      return "formatDateTime(toStartOfHour(createdAt, {timezone:String}), '%Y-%m-%d %H:00:00', {timezone:String})";
    default:
      return "formatDateTime(toStartOfDay(createdAt, {timezone:String}), '%Y-%m-%d', {timezone:String})";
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
      const chTimezone =
        !timezone.trim() || timezone.trim().toLowerCase() === 'utc'
          ? 'UTC'
          : timezone.trim();
      const dateExpr = getClickHouseRhythmDateExpr(unit);
      const result = await clickhouse.query({
        query: `
          SELECT
            ${dateExpr} AS date,
            count() AS count
          FROM WebsiteEvent
          WHERE websiteId = {websiteId:String}
            AND createdAt >= toDateTime64({start:String}, 3, 'UTC')
            AND createdAt <= toDateTime64({end:String}, 3, 'UTC')
          GROUP BY date
          ORDER BY date
        `,
        query_params: {
          websiteId,
          timezone: chTimezone,
          start: dayjs(startDate).utc().format('YYYY-MM-DD HH:mm:ss.SSS'),
          end: dayjs(endDate).utc().format('YYYY-MM-DD HH:mm:ss.SSS'),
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

async function getWebsiteSessionBreakdowns(params: {
  websiteId: string;
  effectiveStartDate: Date;
  endDate: Date;
  filters: {
    startDate: Date;
    endDate: Date;
    timezone: string;
    unit: VisitorMapWindow['unit'];
  };
}): Promise<{
  countryRows: { x: string; y: number }[];
  browserRows: { x: string; y: number }[];
}> {
  const { websiteId, effectiveStartDate, endDate, filters } = params;

  if (env.clickhouse.enable && clickhouseHealthManager.isClickHouseHealthy()) {
    const [countryRows, browserRows] = await Promise.all([
      getWebsiteSessionMetrics(websiteId, 'country', filters),
      getWebsiteSessionMetrics(websiteId, 'browser', filters),
    ]);
    return { countryRows, browserRows };
  }

  // Deduplicate active (sessionId, visitorId) pairs before joining WebsiteSession
  // so both country and browser breakdowns share a single WebsiteEvent scan.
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
    )
    SELECT
      CASE WHEN GROUPING(s."country") = 0 THEN 'country' ELSE 'browser' END AS "dimension",
      CASE WHEN GROUPING(s."country") = 0 THEN s."country" ELSE s."browser" END AS "x",
      COUNT(DISTINCT v."visitorId") AS "y"
    FROM active_visitors v
    JOIN "WebsiteSession" s ON s."id" = v."sessionId"
    GROUP BY GROUPING SETS ((s."country"), (s."browser"))
  `;

  const countryRows: { x: string; y: number }[] = [];
  const browserRows: { x: string; y: number }[] = [];

  for (const row of rows) {
    if (!row.x) {
      continue;
    }
    const item = { x: row.x, y: Number(row.y) };
    if (row.dimension === 'country') {
      countryRows.push(item);
    } else {
      browserRows.push(item);
    }
  }

  countryRows.sort((a, b) => b.y - a.y);
  browserRows.sort((a, b) => b.y - a.y);

  return { countryRows, browserRows };
}

export async function getWebsiteVisitorMapHud(params: {
  workspaceId: string;
  websiteId: string;
  range: VisitorMapRange;
  timezone?: string;
}): Promise<VisitorMapHudOutput> {
  const { workspaceId, websiteId, range, timezone = 'utc' } = params;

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
  const filters = {
    startDate: window.startDate,
    endDate: window.endDate,
    timezone,
    unit: window.unit,
  };

  const [
    online,
    statsRows,
    rhythmRows,
    geoClusterRows,
    recentRows,
    { countryRows, browserRows },
    pageRows,
  ] = await Promise.all([
    getWebsiteOnlineUserCount(websiteId),
    getWorkspaceWebsiteStats(websiteId, filters),
    getWebsiteRhythmRows({
      websiteId,
      startDate: effectiveStartDate,
      endDate: window.endDate,
      unit: window.unit,
      timezone,
      preferClickHouse: range !== 'live',
    }),
    prisma.$queryRaw<WebsiteGeoClusterRow[]>`
      WITH active_events AS (
        SELECT
          "sessionId",
          MAX("createdAt") AS "lastEventAt"
        FROM "WebsiteEvent"
        WHERE "websiteId" = ${websiteId}
          AND "createdAt" >= ${effectiveStartDate}
          AND "createdAt" <= ${window.endDate}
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
          AND s."createdAt" <= ${window.endDate}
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
          COUNT(*) FILTER (WHERE "activityAt" >= ${window.onlineStartDate}) AS "onlineCount",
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
          AND e."createdAt" <= ${window.endDate}
        ORDER BY e."createdAt" DESC
        LIMIT 1
      ) ev ON TRUE
      ORDER BY c."sessionCount" DESC, c."latestAt" DESC
    `,
    prisma.$queryRaw<WebsiteRecentRow[]>`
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
      FROM "WebsiteEvent" e
      JOIN "WebsiteSession" s ON s."id" = e."sessionId"
      WHERE e."websiteId" = ${websiteId}
        AND e."createdAt" >= ${effectiveStartDate}
        AND e."createdAt" <= ${window.endDate}
      ORDER BY e."createdAt" DESC
      LIMIT ${VISITOR_MAP_MAX_RECENT_SESSIONS}
    `,
    getWebsiteSessionBreakdowns({
      websiteId,
      effectiveStartDate,
      endDate: window.endDate,
      filters,
    }),
    getWebsitePageviewMetrics(websiteId, 'urlPath', filters),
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
