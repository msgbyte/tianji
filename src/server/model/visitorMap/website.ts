import { TRPCError } from '@trpc/server';
import { prisma } from '../_client.js';
import { getDateQuery } from '../../utils/prisma.js';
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
    countryRows,
    pageRows,
    browserRows,
  ] = await Promise.all([
    getWebsiteOnlineUserCount(websiteId),
    getWorkspaceWebsiteStats(websiteId, filters),
    prisma.$queryRaw<{ date: string; count: bigint }[]>`
      SELECT
        ${getDateQuery('"WebsiteEvent"."createdAt"', window.unit, timezone)} AS date,
        COUNT(*) AS count
      FROM "WebsiteEvent"
      WHERE "websiteId" = ${websiteId}
        AND "createdAt" >= ${effectiveStartDate}
        AND "createdAt" <= ${window.endDate}
      GROUP BY 1
      ORDER BY 1
    `,
    prisma.$queryRaw<WebsiteGeoClusterRow[]>`
      WITH active_events AS (
        SELECT DISTINCT ON ("sessionId")
          "sessionId",
          "urlPath",
          "referrerDomain",
          "utmSource",
          "createdAt" AS "lastEventAt"
        FROM "WebsiteEvent"
        WHERE "websiteId" = ${websiteId}
          AND "createdAt" >= ${effectiveStartDate}
          AND "createdAt" <= ${window.endDate}
        ORDER BY "sessionId", "createdAt" DESC
      ),
      candidate_session_ids AS (
        SELECT "sessionId" AS "id" FROM active_events
        UNION
        SELECT "id"
        FROM "WebsiteSession"
        WHERE "websiteId" = ${websiteId}
          AND "createdAt" >= ${effectiveStartDate}
          AND "createdAt" <= ${window.endDate}
          AND "latitude" IS NOT NULL
          AND "longitude" IS NOT NULL
      ),
      geo_sessions AS (
        SELECT
          ROUND(CAST(s."latitude" AS numeric), 2)::double precision AS "latBucket",
          ROUND(CAST(s."longitude" AS numeric), 2)::double precision AS "lngBucket",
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
          e."urlPath",
          e."referrerDomain",
          e."utmSource",
          COALESCE(e."lastEventAt", s."createdAt") AS "activityAt"
        FROM candidate_session_ids cs
        JOIN "WebsiteSession" s ON s."id" = cs."id"
        LEFT JOIN active_events e ON e."sessionId" = s."id"
        WHERE s."websiteId" = ${websiteId}
          AND s."latitude" IS NOT NULL
          AND s."longitude" IS NOT NULL
      ),
      clustered AS (
        SELECT
          "latBucket",
          "lngBucket",
          COALESCE("country", '') AS "countryKey",
          COALESCE("city", '') AS "cityKey",
          COUNT(*) AS "sessionCount",
          COUNT(*) FILTER (WHERE "activityAt" >= ${window.onlineStartDate}) AS "onlineCount",
          MAX("activityAt") AS "latestAt"
        FROM geo_sessions
        GROUP BY 1, 2, 3, 4
      ),
      latest_sample AS (
        SELECT DISTINCT ON ("latBucket", "lngBucket", COALESCE("country", ''), COALESCE("city", ''))
          "latBucket",
          "lngBucket",
          COALESCE("country", '') AS "countryKey",
          COALESCE("city", '') AS "cityKey",
          "latitude",
          "longitude",
          "country",
          "subdivision1",
          "city",
          "accuracyRadius",
          "ip",
          "browser",
          "os",
          "osVersion",
          "device",
          "screen",
          "language",
          "urlPath",
          "referrerDomain",
          "utmSource"
        FROM geo_sessions
        ORDER BY "latBucket", "lngBucket", COALESCE("country", ''), COALESCE("city", ''), "activityAt" DESC
      )
      SELECT
        c."latBucket",
        c."lngBucket",
        l."latitude",
        l."longitude",
        l."country",
        l."subdivision1",
        l."city",
        l."accuracyRadius",
        l."ip",
        l."browser",
        l."os",
        l."osVersion",
        l."device",
        l."screen",
        l."language",
        l."urlPath",
        l."referrerDomain",
        l."utmSource",
        c."sessionCount",
        c."onlineCount",
        c."latestAt"
      FROM clustered c
      JOIN latest_sample l
        ON c."latBucket" = l."latBucket"
        AND c."lngBucket" = l."lngBucket"
        AND c."countryKey" = l."countryKey"
        AND c."cityKey" = l."cityKey"
      ORDER BY c."sessionCount" DESC, c."latestAt" DESC
      LIMIT ${VISITOR_MAP_MAX_GEO_NODES}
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
    getWebsiteSessionMetrics(websiteId, 'country', filters),
    getWebsitePageviewMetrics(websiteId, 'urlPath', filters),
    getWebsiteSessionMetrics(websiteId, 'browser', filters),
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
    rhythm: fillRhythmBuckets(
      rhythmRows.map((row) => ({ date: row.date, count: Number(row.count) })),
      window,
      timezone
    ),
    breakdowns: {
      countries: countriesBreakdown,
      secondary: pagesBreakdown,
      tertiary: clientsBreakdown,
    },
  };
}
