import { TRPCError } from '@trpc/server';
import { prisma } from '../_client.js';
import { getDateQuery } from '../../utils/prisma.js';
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

interface ApplicationGeoClusterRow {
  latBucket: number;
  lngBucket: number;
  latitude: number;
  longitude: number;
  country: string | null;
  subdivision1: string | null;
  city: string | null;
  accuracyRadius: number | null;
  ip: string | null;
  os: string | null;
  osVersion: string | null;
  version: string | null;
  sdkVersion: string | null;
  language: string | null;
  screenName: string | null;
  eventName: string | null;
  sessionCount: bigint;
  onlineCount: bigint;
  latestAt: Date;
}

interface ApplicationRecentRow {
  id: string;
  country: string | null;
  subdivision1: string | null;
  city: string | null;
  longitude: number | null;
  latitude: number | null;
  accuracyRadius: number | null;
  ip: string | null;
  os: string | null;
  osVersion: string | null;
  version: string | null;
  sdkVersion: string | null;
  language: string | null;
  screenName: string | null;
  eventName: string | null;
  createdAt: Date;
}

type SessionBreakdownDimension = 'country' | 'version' | 'os';

interface SessionBreakdownRow {
  dimension: SessionBreakdownDimension;
  name: string;
  count: bigint;
}

interface SessionBreakdownItem {
  name: string;
  count: number;
}

function extractSessionBreakdown(
  rows: SessionBreakdownRow[],
  dimension: SessionBreakdownDimension
): SessionBreakdownItem[] {
  return rows
    .filter((row) => row.dimension === dimension)
    .map((row) => ({ name: row.name, count: Number(row.count) }))
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
}

export async function getApplicationGeoStats(params: {
  workspaceId: string;
  applicationId: string;
  startAt: number;
  endAt: number;
}) {
  const { workspaceId, applicationId, startAt, endAt } = params;

  const application = await prisma.application.findUnique({
    where: {
      id: applicationId,
      workspaceId,
      deletedAt: null,
    },
    select: { id: true },
  });

  if (!application) {
    throw new TRPCError({
      code: 'NOT_FOUND',
      message: 'Application not found',
    });
  }

  const startDate = new Date(startAt);
  const endDate = new Date(endAt);

  const rows = await prisma.$queryRaw<
    { longitude: number; latitude: number; count: bigint }[]
  >`
    WITH candidate_session_ids AS (
      SELECT DISTINCT "sessionId" AS "id"
      FROM "ApplicationEvent"
      WHERE "applicationId" = ${applicationId}
        AND "createdAt" >= ${startDate}
        AND "createdAt" <= ${endDate}
      UNION
      SELECT "id"
      FROM "ApplicationSession"
      WHERE "applicationId" = ${applicationId}
        AND "createdAt" >= ${startDate}
        AND "createdAt" <= ${endDate}
        AND "longitude" IS NOT NULL
        AND "latitude" IS NOT NULL
    )
    SELECT
      s."longitude",
      s."latitude",
      COUNT(*) AS count
    FROM candidate_session_ids cs
    JOIN "ApplicationSession" s ON s."id" = cs."id"
    WHERE s."applicationId" = ${applicationId}
      AND s."longitude" IS NOT NULL
      AND s."latitude" IS NOT NULL
    GROUP BY s."longitude", s."latitude"
  `;

  return rows.map((item) => ({
    longitude: Number(item.longitude),
    latitude: Number(item.latitude),
    count: Number(item.count),
  }));
}

export async function getApplicationVisitorMapHud(params: {
  workspaceId: string;
  applicationId: string;
  range: VisitorMapRange;
  timezone?: string;
}): Promise<VisitorMapHudOutput> {
  const { workspaceId, applicationId, range, timezone = 'utc' } = params;

  const application = await prisma.application.findUnique({
    where: {
      id: applicationId,
      workspaceId,
      deletedAt: null,
    },
    select: {
      id: true,
      name: true,
    },
  });

  if (!application) {
    throw new TRPCError({
      code: 'NOT_FOUND',
      message: 'Application not found',
    });
  }

  const window = resolveVisitorMapWindow(range);

  const [
    onlineRows,
    totalsRows,
    rhythmRows,
    geoClusterRows,
    recentRows,
    sessionBreakdownRows,
    screenRows,
  ] = await Promise.all([
    prisma.$queryRaw<{ count: bigint }[]>`
      SELECT COUNT(DISTINCT "sessionId") AS count
      FROM "ApplicationEvent"
      WHERE "applicationId" = ${applicationId}
        AND "createdAt" >= ${window.onlineStartDate}
    `,
    prisma.$queryRaw<{ sessions: bigint; events: bigint }[]>`
      SELECT
        COUNT(DISTINCT "sessionId") AS sessions,
        COUNT(*) AS events
      FROM "ApplicationEvent"
      WHERE "applicationId" = ${applicationId}
        AND "createdAt" >= ${window.startDate}
        AND "createdAt" <= ${window.endDate}
    `,
    prisma.$queryRaw<{ date: string; count: bigint }[]>`
      SELECT
        ${getDateQuery('"ApplicationEvent"."createdAt"', window.unit, timezone)} AS date,
        COUNT(*) AS count
      FROM "ApplicationEvent"
      WHERE "applicationId" = ${applicationId}
        AND "createdAt" >= ${window.startDate}
        AND "createdAt" <= ${window.endDate}
      GROUP BY 1
      ORDER BY 1
    `,
    prisma.$queryRaw<ApplicationGeoClusterRow[]>`
      WITH active_events AS (
        SELECT DISTINCT ON ("sessionId")
          "sessionId",
          "screenName",
          "eventName",
          "createdAt" AS "lastEventAt"
        FROM "ApplicationEvent"
        WHERE "applicationId" = ${applicationId}
          AND "createdAt" >= ${window.startDate}
          AND "createdAt" <= ${window.endDate}
        ORDER BY "sessionId", "createdAt" DESC
      ),
      candidate_session_ids AS (
        SELECT "sessionId" AS "id" FROM active_events
        UNION
        SELECT "id"
        FROM "ApplicationSession"
        WHERE "applicationId" = ${applicationId}
          AND "createdAt" >= ${window.startDate}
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
          s."os",
          s."osVersion",
          s."version",
          s."sdkVersion",
          s."language",
          e."screenName",
          e."eventName",
          COALESCE(e."lastEventAt", s."createdAt") AS "activityAt"
        FROM candidate_session_ids cs
        JOIN "ApplicationSession" s ON s."id" = cs."id"
        LEFT JOIN active_events e ON e."sessionId" = s."id"
        WHERE s."applicationId" = ${applicationId}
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
          "os",
          "osVersion",
          "version",
          "sdkVersion",
          "language",
          "screenName",
          "eventName"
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
        l."os",
        l."osVersion",
        l."version",
        l."sdkVersion",
        l."language",
        l."screenName",
        l."eventName",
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
    prisma.$queryRaw<ApplicationRecentRow[]>`
      SELECT
        e."id",
        s."country",
        s."subdivision1",
        s."city",
        s."longitude",
        s."latitude",
        s."accuracyRadius",
        s."ip",
        s."os",
        s."osVersion",
        s."version",
        s."sdkVersion",
        s."language",
        e."screenName",
        e."eventName",
        e."createdAt"
      FROM "ApplicationEvent" e
      JOIN "ApplicationSession" s ON s."id" = e."sessionId"
      WHERE e."applicationId" = ${applicationId}
        AND e."createdAt" >= ${window.startDate}
        AND e."createdAt" <= ${window.endDate}
      ORDER BY e."createdAt" DESC
      LIMIT ${VISITOR_MAP_MAX_RECENT_SESSIONS}
    `,
    prisma.$queryRaw<SessionBreakdownRow[]>`
      WITH active_session_ids AS (
        SELECT DISTINCT "sessionId" AS "id"
        FROM "ApplicationEvent"
        WHERE "applicationId" = ${applicationId}
          AND "createdAt" >= ${window.startDate}
          AND "createdAt" <= ${window.endDate}
        UNION
        SELECT "id"
        FROM "ApplicationSession"
        WHERE "applicationId" = ${applicationId}
          AND "createdAt" >= ${window.startDate}
          AND "createdAt" <= ${window.endDate}
      ),
      active_sessions AS (
        SELECT
          s."id",
          s."country",
          s."version",
          s."os"
        FROM active_session_ids a
        JOIN "ApplicationSession" s ON s."id" = a."id"
        WHERE s."applicationId" = ${applicationId}
      )
      SELECT 'country' AS dimension, "country" AS name, COUNT(*) AS count
      FROM active_sessions
      WHERE "country" IS NOT NULL AND "country" <> ''
      GROUP BY "country"
      UNION ALL
      SELECT 'version' AS dimension, "version" AS name, COUNT(*) AS count
      FROM active_sessions
      WHERE "version" IS NOT NULL AND "version" <> ''
      GROUP BY "version"
      UNION ALL
      SELECT 'os' AS dimension, "os" AS name, COUNT(*) AS count
      FROM active_sessions
      WHERE "os" IS NOT NULL AND "os" <> ''
      GROUP BY "os"
    `,
    prisma.$queryRaw<{ name: string; count: bigint }[]>`
      SELECT
        COALESCE(NULLIF("screenName", ''), NULLIF("eventName", '')) AS name,
        COUNT(*) AS count
      FROM "ApplicationEvent"
      WHERE "applicationId" = ${applicationId}
        AND "createdAt" >= ${window.startDate}
        AND "createdAt" <= ${window.endDate}
        AND COALESCE(NULLIF("screenName", ''), NULLIF("eventName", '')) IS NOT NULL
      GROUP BY 1
      ORDER BY count DESC
      LIMIT 5
    `,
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
    os: row.os,
    osVersion: row.osVersion,
    version: row.version,
    sdkVersion: row.sdkVersion,
    language: row.language,
    screenName: row.screenName,
    eventName: row.eventName,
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
      os: row.os,
      osVersion: row.osVersion,
      version: row.version,
      sdkVersion: row.sdkVersion,
      language: row.language,
      screenName: row.screenName,
      eventName: row.eventName,
      createdAt: new Date(row.createdAt).toISOString(),
    };
  });

  const countryRows = extractSessionBreakdown(sessionBreakdownRows, 'country');
  const versionRows = extractSessionBreakdown(sessionBreakdownRows, 'version');
  const osRows = extractSessionBreakdown(sessionBreakdownRows, 'os');

  const online = Number(onlineRows[0]?.count ?? 0);
  const eventSessions = Number(totalsRows[0]?.sessions ?? 0);
  const events = Number(totalsRows[0]?.events ?? 0);
  const geoTotalSessions = nodes.reduce((sum, n) => sum + n.count, 0);
  const visitors = Math.max(eventSessions, geoTotalSessions);

  const totalVersionSessions = versionRows.reduce(
    (sum, item) => sum + item.count,
    0
  );
  const topVersionRow = versionRows[0];
  const topVersion = topVersionRow?.name ?? null;
  const topVersionPercent =
    topVersionRow && totalVersionSessions > 0
      ? Math.round((topVersionRow.count / totalVersionSessions) * 100)
      : null;

  const totalOsSessions = osRows.reduce((sum, item) => sum + item.count, 0);
  const topOsShares =
    totalOsSessions > 0
      ? osRows.slice(0, 3).map((item) => ({
          name: item.name,
          percent: Math.round((item.count / totalOsSessions) * 100),
        }))
      : [];

  const countriesBreakdown = countryRows.slice(0, 5).map((item) => ({
    key: item.name,
    label: item.name,
    count: item.count,
    nodeId: countryNodeMap.get(item.name),
  }));

  const screensBreakdown = screenRows.map((item) => ({
    key: item.name,
    label: item.name,
    count: Number(item.count),
  }));

  const versionsBreakdown = versionRows.slice(0, 5).map((item) => ({
    key: item.name,
    label: item.name,
    count: item.count,
  }));

  return {
    kind: 'application',
    id: application.id,
    title: application.name,
    subtitle: topVersion ? `Application · ${topVersion}` : 'Application',
    range,
    startAt: window.startDate.toISOString(),
    endAt: window.endDate.toISOString(),
    summary: {
      online,
      visitors,
      events,
      countries: countryRows.length,
      bounceRate: null,
      avgDurationSec: null,
      topVersion,
      topVersionPercent,
      topOsShares,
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
      secondary: screensBreakdown,
      tertiary: versionsBreakdown,
    },
  };
}
