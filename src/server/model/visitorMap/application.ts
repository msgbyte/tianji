import { TRPCError } from '@trpc/server';
import { prisma } from '../_client.js';
import { getDateQuery } from '../../utils/prisma.js';
import { env } from '../../utils/env.js';
import { logger } from '../../utils/logger.js';
import { clickhouse } from '../../clickhouse/index.js';
import { clickhouseHealthManager } from '../../clickhouse/health.js';
import {
  VisitorMapGeoNode,
  VisitorMapHudOutput,
  VisitorMapRange,
  VisitorMapRecentSession,
} from './schema.js';
import {
  buildGeoNodeId,
  fillRhythmBuckets,
  formatClickHouseUtcTimestamp,
  getClickHouseRhythmBucketConfig,
  normalizeClickHouseAccuracyRadius,
  normalizeClickHouseString,
  pickCountryNodeMap,
  resolveClickHouseTimezone,
  resolveVisitorMapWindow,
  runHudQuery,
  VISITOR_MAP_MAX_GEO_NODES,
  VISITOR_MAP_MAX_RECENT_SESSIONS,
  type VisitorMapWindow,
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
  sessionCount: bigint | number;
  onlineCount: bigint | number;
  latestAt: Date;
}

interface ClickHouseApplicationGeoClusterRow {
  latBucket: number | string;
  lngBucket: number | string;
  latestSessionId: string | null;
  latitude: number | string;
  longitude: number | string;
  country: string | null;
  subdivision1: string | null;
  city: string | null;
  accuracyRadius: number | string | null;
  ip: string | null;
  os: string | null;
  osVersion: string | null;
  language: string | null;
  screenName: string | null;
  eventName: string | null;
  sessionCount: number | string;
  onlineCount: number | string;
  latestAtMs: number | string;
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
  name: string | null;
  count: bigint | number | string;
}

interface SessionBreakdownItem {
  name: string;
  count: number;
}

const CLICKHOUSE_GEO_STATS_MIN_WINDOW_MS = 60 * 60 * 1000;
const CLICKHOUSE_VERSION_COLUMN_RETRY_MS = 5 * 60 * 1000;

let clickHouseVersionColumnUnavailableUntil = 0;

export function resetApplicationVisitorMapStateForTest() {
  clickHouseVersionColumnUnavailableUntil = 0;
}

const inFlightApplicationVisitorMapHud = new Map<
  string,
  Promise<VisitorMapHudOutput>
>();

function isClickHouseMissingVersionColumnError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error ?? '');
  return (
    /\bversion\b/i.test(message) &&
    /(unknown|missing).*(identifier|column)/i.test(message)
  );
}

function splitSessionBreakdownRows(rows: SessionBreakdownRow[]): {
  countryRows: SessionBreakdownItem[];
  versionRows: SessionBreakdownItem[];
  osRows: SessionBreakdownItem[];
} {
  const countryRows: SessionBreakdownItem[] = [];
  const versionRows: SessionBreakdownItem[] = [];
  const osRows: SessionBreakdownItem[] = [];

  for (const row of rows) {
    const cleaned = normalizeClickHouseString(row.name);
    if (!cleaned) {
      continue;
    }
    const item = { name: cleaned, count: Number(row.count) || 0 };
    if (row.dimension === 'country') {
      countryRows.push(item);
    } else if (row.dimension === 'version') {
      versionRows.push(item);
    } else if (row.dimension === 'os') {
      osRows.push(item);
    }
  }

  const sortItems = (a: SessionBreakdownItem, b: SessionBreakdownItem) =>
    b.count - a.count || a.name.localeCompare(b.name);
  countryRows.sort(sortItems);
  versionRows.sort(sortItems);
  osRows.sort(sortItems);

  return { countryRows, versionRows, osRows };
}

function buildClickHouseSessionBreakdownQuery(includeVersion: boolean): string {
  const versionSelect = includeVersion
    ? "\n            argMax(coalesce(version, ''), createdAt) AS version,"
    : '';
  const versionTuple = includeVersion
    ? "\n            tuple('version', s.version),"
    : '';

  return `
    SELECT
      tupleElement(pair, 1) AS dimension,
      tupleElement(pair, 2) AS name,
      count() AS count
    FROM (
      SELECT
        arrayJoin([
          tuple('country', s.country),${versionTuple}
          tuple('os', s.os)
        ]) AS pair
      FROM (
        SELECT
          id,
          argMax(replaceAll(toString(country), '\\0', ''), createdAt) AS country,${versionSelect}
          argMax(coalesce(os, ''), createdAt) AS os
        FROM ApplicationSession
        WHERE applicationId = {applicationId:String}
          AND (
            id IN (
              SELECT DISTINCT sessionId
              FROM ApplicationEvent
              WHERE applicationId = {applicationId:String}
                AND createdAt >= toDateTime64({start:String}, 3, 'UTC')
                AND createdAt <= toDateTime64({end:String}, 3, 'UTC')
            )
            OR (
              createdAt >= toDateTime64({start:String}, 3, 'UTC')
              AND createdAt <= toDateTime64({end:String}, 3, 'UTC')
            )
          )
        GROUP BY id
      ) AS s
    )
    WHERE tupleElement(pair, 2) != ''
    GROUP BY tupleElement(pair, 1), tupleElement(pair, 2)
    ORDER BY dimension ASC, count DESC, name ASC
  `;
}

async function getApplicationOnlineCount(params: {
  applicationId: string;
  onlineStartDate: Date;
}): Promise<number> {
  const { applicationId, onlineStartDate } = params;
  const rows = await prisma.$queryRaw<{ count: bigint }[]>`
    SELECT COUNT(DISTINCT "sessionId") AS count
    FROM "ApplicationEvent"
    WHERE "applicationId" = ${applicationId}
      AND "createdAt" >= ${onlineStartDate}
  `;

  return Number(rows[0]?.count ?? 0);
}

async function getApplicationTotals(params: {
  applicationId: string;
  startDate: Date;
  endDate: Date;
  preferClickHouse: boolean;
}): Promise<{ sessions: number; events: number }> {
  const { applicationId, startDate, endDate, preferClickHouse } = params;

  if (
    preferClickHouse &&
    env.clickhouse.enable &&
    clickhouseHealthManager.isClickHouseHealthy()
  ) {
    try {
      const result = await clickhouse.query({
        query: `
          SELECT
            uniqExact(sessionId) AS sessions,
            count() AS events
          FROM ApplicationEvent
          WHERE applicationId = {applicationId:String}
            AND createdAt >= toDateTime64({start:String}, 3, 'UTC')
            AND createdAt <= toDateTime64({end:String}, 3, 'UTC')
        `,
        query_params: {
          applicationId,
          start: formatClickHouseUtcTimestamp(startDate),
          end: formatClickHouseUtcTimestamp(endDate),
        },
      });
      const json = await result.json<{
        sessions: string | number;
        events: string | number;
      }>();
      const row = json?.data?.[0];
      return {
        sessions: Number(row?.sessions ?? 0) || 0,
        events: Number(row?.events ?? 0) || 0,
      };
    } catch (error) {
      logger.warn(
        `ClickHouse getApplicationTotals failed, falling back to PostgreSQL: ${error}`
      );
      clickhouseHealthManager.forceHealthCheck().catch(() => {});
    }
  }

  const rows = await prisma.$queryRaw<{ sessions: bigint; events: bigint }[]>`
    SELECT
      COUNT(DISTINCT "sessionId") AS sessions,
      COUNT(*) AS events
    FROM "ApplicationEvent"
    WHERE "applicationId" = ${applicationId}
      AND "createdAt" >= ${startDate}
      AND "createdAt" <= ${endDate}
  `;

  return {
    sessions: Number(rows[0]?.sessions ?? 0),
    events: Number(rows[0]?.events ?? 0),
  };
}

async function getApplicationRhythmRows(params: {
  applicationId: string;
  startDate: Date;
  endDate: Date;
  unit: VisitorMapWindow['unit'];
  timezone: string;
  preferClickHouse: boolean;
}): Promise<{ date: string; count: number }[]> {
  const {
    applicationId,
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
            FROM ApplicationEvent
            WHERE applicationId = {applicationId:String}
              AND createdAt >= toDateTime64({start:String}, 3, 'UTC')
              AND createdAt <= toDateTime64({end:String}, 3, 'UTC')
          )
          GROUP BY bucket
          ORDER BY bucket
        `,
        query_params: {
          applicationId,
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
        `ClickHouse getApplicationRhythmRows failed, falling back to PostgreSQL: ${error}`
      );
      clickhouseHealthManager.forceHealthCheck().catch(() => {});
    }
  }

  const rows = await prisma.$queryRaw<{ date: string; count: bigint }[]>`
    SELECT
      ${getDateQuery('"ApplicationEvent"."createdAt"', unit, timezone)} AS date,
      COUNT(*) AS count
    FROM "ApplicationEvent"
    WHERE "applicationId" = ${applicationId}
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

async function getApplicationGeoClusterRows(params: {
  applicationId: string;
  startDate: Date;
  endDate: Date;
  onlineStartDate: Date;
  preferClickHouse: boolean;
}): Promise<ApplicationGeoClusterRow[]> {
  const {
    applicationId,
    startDate,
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
            argMax(toString(ws.id), tuple(ws.activityAt, ws.id)) AS latestSessionId,
            argMax(ws.latitude, tuple(ws.activityAt, ws.id)) AS latitude,
            argMax(ws.longitude, tuple(ws.activityAt, ws.id)) AS longitude,
            argMax(ws.subdivision1, tuple(ws.activityAt, ws.id)) AS subdivision1,
            argMax(ws.accuracyRadius, tuple(ws.activityAt, ws.id)) AS accuracyRadius,
            argMax(ws.ip, tuple(ws.activityAt, ws.id)) AS ip,
            argMax(ws.os, tuple(ws.activityAt, ws.id)) AS os,
            argMax(ws.osVersion, tuple(ws.activityAt, ws.id)) AS osVersion,
            argMax(ws.language, tuple(ws.activityAt, ws.id)) AS language,
            argMax(ws.screenName, tuple(ws.activityAt, ws.id)) AS screenName,
            argMax(ws.eventName, tuple(ws.activityAt, ws.id)) AS eventName,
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
              argMax(coalesce(s.os, ''), s.createdAt) AS os,
              argMax(coalesce(s.osVersion, ''), s.createdAt) AS osVersion,
              argMax(s.language, s.createdAt) AS language,
              any(if(coalesce(e.hasEvent, 0) = 1, coalesce(e.screenName, ''), '')) AS screenName,
              any(if(coalesce(e.hasEvent, 0) = 1, coalesce(e.eventName, ''), '')) AS eventName,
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
                os,
                osVersion,
                language,
                createdAt
              FROM ApplicationSession
              WHERE applicationId = {applicationId:String}
                AND isNotNull(latitude)
                AND isNotNull(longitude)
                AND (
                  id IN (
                    SELECT DISTINCT sessionId
                    FROM ApplicationEvent
                    WHERE applicationId = {applicationId:String}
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
                argMax(coalesce(screenName, ''), tuple(createdAt, id)) AS screenName,
                argMax(coalesce(eventName, ''), tuple(createdAt, id)) AS eventName
              FROM ApplicationEvent
              WHERE applicationId = {applicationId:String}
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
          applicationId,
          start: formatClickHouseUtcTimestamp(startDate),
          end: formatClickHouseUtcTimestamp(endDate),
          onlineStart: formatClickHouseUtcTimestamp(onlineStartDate),
          limit: VISITOR_MAP_MAX_GEO_NODES,
        },
      });
      const json = await result.json<ClickHouseApplicationGeoClusterRow>();
      const rows = json?.data ?? [];

      const latestSessionIds = Array.from(
        new Set(
          rows
            .map((row) => normalizeClickHouseString(row.latestSessionId))
            .filter((id): id is string => Boolean(id))
        )
      );

      // Hydrate version/sdkVersion (and any post-create session updates) via a single
      // primary-key lookup on at most VISITOR_MAP_MAX_GEO_NODES winning sessions.
      const sessionMetaById = new Map<
        string,
        {
          version: string | null;
          sdkVersion: string | null;
          os: string | null;
          osVersion: string | null;
          language: string | null;
        }
      >();

      if (latestSessionIds.length > 0) {
        try {
          const metaRows = await prisma.applicationSession.findMany({
            where: {
              applicationId,
              id: { in: latestSessionIds },
            },
            select: {
              id: true,
              version: true,
              sdkVersion: true,
              os: true,
              osVersion: true,
              language: true,
            },
          });
          for (const item of metaRows) {
            sessionMetaById.set(item.id.toLowerCase(), item);
          }
        } catch (error) {
          logger.warn(
            `Failed to hydrate ApplicationSession metadata for ClickHouse geo clusters: ${error}`
          );
        }
      }

      return rows.map((row) => {
        const latestAtMs = Number(row.latestAtMs);
        const latestSessionId = normalizeClickHouseString(row.latestSessionId);
        const meta = latestSessionId
          ? sessionMetaById.get(latestSessionId.toLowerCase())
          : undefined;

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
          os:
            normalizeClickHouseString(meta?.os) ??
            normalizeClickHouseString(row.os),
          osVersion:
            normalizeClickHouseString(meta?.osVersion) ??
            normalizeClickHouseString(row.osVersion),
          version: normalizeClickHouseString(meta?.version),
          sdkVersion: normalizeClickHouseString(meta?.sdkVersion),
          language:
            normalizeClickHouseString(meta?.language) ??
            normalizeClickHouseString(row.language),
          screenName: normalizeClickHouseString(row.screenName),
          eventName: normalizeClickHouseString(row.eventName),
          sessionCount: Number(row.sessionCount) || 0,
          onlineCount: Number(row.onlineCount) || 0,
          latestAt: Number.isFinite(latestAtMs)
            ? new Date(latestAtMs)
            : new Date(0),
        };
      });
    } catch (error) {
      logger.warn(
        `ClickHouse getApplicationGeoClusterRows failed, falling back to PostgreSQL: ${error}`
      );
      clickhouseHealthManager.forceHealthCheck().catch(() => {});
    }
  }

  return prisma.$queryRaw<ApplicationGeoClusterRow[]>`
    WITH active_events AS (
      SELECT
        "sessionId",
        MAX("createdAt") AS "lastEventAt"
      FROM "ApplicationEvent"
      WHERE "applicationId" = ${applicationId}
        AND "createdAt" >= ${startDate}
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
      JOIN "ApplicationSession" s ON s."id" = e."sessionId"
      WHERE s."applicationId" = ${applicationId}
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
      FROM "ApplicationSession" s
      WHERE s."applicationId" = ${applicationId}
        AND s."createdAt" >= ${startDate}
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
      s."os",
      s."osVersion",
      s."version",
      s."sdkVersion",
      s."language",
      ev."screenName",
      ev."eventName",
      c."sessionCount",
      c."onlineCount",
      c."latestAt"
    FROM top_clusters c
    JOIN "ApplicationSession" s ON s."id" = c."latestSessionId"
    LEFT JOIN LATERAL (
      SELECT
        e."screenName",
        e."eventName"
      FROM "ApplicationEvent" e
      WHERE e."applicationId" = ${applicationId}
        AND e."sessionId" = c."latestSessionId"
        AND e."createdAt" >= ${startDate}
        AND e."createdAt" <= ${endDate}
      ORDER BY e."createdAt" DESC
      LIMIT 1
    ) ev ON TRUE
    ORDER BY c."sessionCount" DESC, c."latestAt" DESC
  `;
}

async function getApplicationRecentRows(params: {
  applicationId: string;
  startDate: Date;
  endDate: Date;
}): Promise<ApplicationRecentRow[]> {
  const { applicationId, startDate, endDate } = params;

  // Limit ApplicationEvent rows before joining ApplicationSession so PostgreSQL stays on
  // the (applicationId, createdAt) index instead of evaluating join plans over full windows.
  return prisma.$queryRaw<ApplicationRecentRow[]>`
    WITH recent_events AS (
      SELECT
        "id",
        "sessionId",
        "screenName",
        "eventName",
        "createdAt"
      FROM "ApplicationEvent"
      WHERE "applicationId" = ${applicationId}
        AND "createdAt" >= ${startDate}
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
      s."os",
      s."osVersion",
      s."version",
      s."sdkVersion",
      s."language",
      e."screenName",
      e."eventName",
      e."createdAt"
    FROM recent_events e
    JOIN "ApplicationSession" s ON s."id" = e."sessionId"
    ORDER BY e."createdAt" DESC
  `;
}

async function getApplicationSessionVersionFallbackRows(params: {
  applicationId: string;
  startDate: Date;
  endDate: Date;
}): Promise<SessionBreakdownItem[]> {
  const { applicationId, startDate, endDate } = params;

  // Lightweight ApplicationSession-only index scan used when ClickHouse does not yet
  // store or populate ApplicationSession.version, avoiding full ApplicationEvent scans.
  const rows = await prisma.$queryRaw<{ name: string; count: bigint }[]>`
    SELECT
      "version" AS name,
      COUNT(*) AS count
    FROM "ApplicationSession"
    WHERE "applicationId" = ${applicationId}
      AND "createdAt" >= ${startDate}
      AND "createdAt" <= ${endDate}
      AND "version" IS NOT NULL
      AND "version" <> ''
    GROUP BY "version"
    ORDER BY count DESC, "version" ASC
  `;

  return rows
    .map((row) => ({ name: row.name, count: Number(row.count) }))
    .filter((row) => row.name.trim().length > 0);
}

async function getApplicationSessionBreakdowns(params: {
  applicationId: string;
  startDate: Date;
  endDate: Date;
  preferClickHouse: boolean;
}): Promise<{
  countryRows: SessionBreakdownItem[];
  versionRows: SessionBreakdownItem[];
  osRows: SessionBreakdownItem[];
}> {
  const { applicationId, startDate, endDate, preferClickHouse } = params;

  if (
    preferClickHouse &&
    env.clickhouse.enable &&
    clickhouseHealthManager.isClickHouseHealthy()
  ) {
    try {
      const queryParams = {
        applicationId,
        start: formatClickHouseUtcTimestamp(startDate),
        end: formatClickHouseUtcTimestamp(endDate),
      };
      const tryIncludeVersion =
        Date.now() >= clickHouseVersionColumnUnavailableUntil;

      let rows: SessionBreakdownRow[];
      if (tryIncludeVersion) {
        try {
          const result = await clickhouse.query({
            query: buildClickHouseSessionBreakdownQuery(true),
            query_params: queryParams,
          });
          const json = await result.json<SessionBreakdownRow>();
          rows = json?.data ?? [];
        } catch (error) {
          if (!isClickHouseMissingVersionColumnError(error)) {
            throw error;
          }
          clickHouseVersionColumnUnavailableUntil =
            Date.now() + CLICKHOUSE_VERSION_COLUMN_RETRY_MS;
          logger.warn(
            `ClickHouse ApplicationSession.version column is unavailable; querying country/os from ClickHouse and version from PostgreSQL: ${error}`
          );
          const result = await clickhouse.query({
            query: buildClickHouseSessionBreakdownQuery(false),
            query_params: queryParams,
          });
          const json = await result.json<SessionBreakdownRow>();
          rows = json?.data ?? [];
        }
      } else {
        const result = await clickhouse.query({
          query: buildClickHouseSessionBreakdownQuery(false),
          query_params: queryParams,
        });
        const json = await result.json<SessionBreakdownRow>();
        rows = json?.data ?? [];
      }

      const breakdowns = splitSessionBreakdownRows(rows);
      if (breakdowns.versionRows.length === 0) {
        try {
          breakdowns.versionRows =
            await getApplicationSessionVersionFallbackRows({
              applicationId,
              startDate,
              endDate,
            });
        } catch (error) {
          logger.warn(
            `Failed to load PostgreSQL ApplicationSession version fallback breakdown: ${error}`
          );
        }
      }

      return breakdowns;
    } catch (error) {
      logger.warn(
        `ClickHouse getApplicationSessionBreakdowns failed, falling back to PostgreSQL: ${error}`
      );
      clickhouseHealthManager.forceHealthCheck().catch(() => {});
    }
  }

  const rows = await prisma.$queryRaw<SessionBreakdownRow[]>`
    WITH active_event_sessions AS (
      SELECT DISTINCT "sessionId" AS "id"
      FROM "ApplicationEvent"
      WHERE "applicationId" = ${applicationId}
        AND "createdAt" >= ${startDate}
        AND "createdAt" <= ${endDate}
    ),
    active_sessions AS (
      SELECT
        s."country",
        s."version",
        s."os"
      FROM active_event_sessions a
      JOIN "ApplicationSession" s ON s."id" = a."id"
      WHERE s."applicationId" = ${applicationId}
      UNION ALL
      SELECT
        s."country",
        s."version",
        s."os"
      FROM "ApplicationSession" s
      WHERE s."applicationId" = ${applicationId}
        AND s."createdAt" >= ${startDate}
        AND s."createdAt" <= ${endDate}
        AND NOT EXISTS (
          SELECT 1
          FROM active_event_sessions a
          WHERE a."id" = s."id"
        )
    )
    SELECT 'country'::text AS dimension, "country"::text AS name, COUNT(*)::bigint AS count
    FROM active_sessions
    WHERE "country" IS NOT NULL AND "country" <> ''
    GROUP BY "country"
    UNION ALL
    SELECT 'version'::text AS dimension, "version"::text AS name, COUNT(*)::bigint AS count
    FROM active_sessions
    WHERE "version" IS NOT NULL AND "version" <> ''
    GROUP BY "version"
    UNION ALL
    SELECT 'os'::text AS dimension, "os"::text AS name, COUNT(*)::bigint AS count
    FROM active_sessions
    WHERE "os" IS NOT NULL AND "os" <> ''
    GROUP BY "os"
  `;

  return splitSessionBreakdownRows(rows);
}

async function getApplicationScreenRows(params: {
  applicationId: string;
  startDate: Date;
  endDate: Date;
  preferClickHouse: boolean;
}): Promise<{ name: string; count: number }[]> {
  const { applicationId, startDate, endDate, preferClickHouse } = params;

  if (
    preferClickHouse &&
    env.clickhouse.enable &&
    clickhouseHealthManager.isClickHouseHealthy()
  ) {
    try {
      const result = await clickhouse.query({
        query: `
          SELECT
            if(coalesce(screenName, '') != '', coalesce(screenName, ''), coalesce(eventName, '')) AS name,
            count() AS count
          FROM ApplicationEvent
          WHERE applicationId = {applicationId:String}
            AND createdAt >= toDateTime64({start:String}, 3, 'UTC')
            AND createdAt <= toDateTime64({end:String}, 3, 'UTC')
            AND (coalesce(screenName, '') != '' OR coalesce(eventName, '') != '')
          GROUP BY name
          ORDER BY count DESC, name ASC
          LIMIT 5
        `,
        query_params: {
          applicationId,
          start: formatClickHouseUtcTimestamp(startDate),
          end: formatClickHouseUtcTimestamp(endDate),
        },
      });
      const json = await result.json<{
        name: string | null;
        count: string | number;
      }>();
      return (json?.data ?? [])
        .map((row) => ({
          name: normalizeClickHouseString(row.name),
          count: Number(row.count) || 0,
        }))
        .filter((row): row is { name: string; count: number } =>
          Boolean(row.name)
        );
    } catch (error) {
      logger.warn(
        `ClickHouse getApplicationScreenRows failed, falling back to PostgreSQL: ${error}`
      );
      clickhouseHealthManager.forceHealthCheck().catch(() => {});
    }
  }

  const rows = await prisma.$queryRaw<{ name: string; count: bigint }[]>`
    SELECT
      COALESCE(NULLIF("screenName", ''), NULLIF("eventName", '')) AS name,
      COUNT(*) AS count
    FROM "ApplicationEvent"
    WHERE "applicationId" = ${applicationId}
      AND "createdAt" >= ${startDate}
      AND "createdAt" <= ${endDate}
      AND COALESCE(NULLIF("screenName", ''), NULLIF("eventName", '')) IS NOT NULL
    GROUP BY 1
    ORDER BY count DESC, name ASC
    LIMIT 5
  `;

  return rows.map((row) => ({
    name: row.name,
    count: Number(row.count),
  }));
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
  const preferClickHouse =
    endAt - startAt > CLICKHOUSE_GEO_STATS_MIN_WINDOW_MS;

  if (
    preferClickHouse &&
    env.clickhouse.enable &&
    clickhouseHealthManager.isClickHouseHealthy()
  ) {
    try {
      const result = await clickhouse.query({
        query: `
          SELECT
            s.longitude AS longitude,
            s.latitude AS latitude,
            count() AS count
          FROM (
            SELECT
              id,
              argMax(longitude, createdAt) AS longitude,
              argMax(latitude, createdAt) AS latitude
            FROM ApplicationSession
            WHERE applicationId = {applicationId:String}
              AND isNotNull(latitude)
              AND isNotNull(longitude)
              AND (
                id IN (
                  SELECT DISTINCT sessionId
                  FROM ApplicationEvent
                  WHERE applicationId = {applicationId:String}
                    AND createdAt >= toDateTime64({start:String}, 3, 'UTC')
                    AND createdAt <= toDateTime64({end:String}, 3, 'UTC')
                )
                OR (
                  createdAt >= toDateTime64({start:String}, 3, 'UTC')
                  AND createdAt <= toDateTime64({end:String}, 3, 'UTC')
                )
              )
            GROUP BY id
          ) AS s
          WHERE isNotNull(s.longitude)
            AND isNotNull(s.latitude)
          GROUP BY s.longitude, s.latitude
        `,
        query_params: {
          applicationId,
          start: formatClickHouseUtcTimestamp(startDate),
          end: formatClickHouseUtcTimestamp(endDate),
        },
      });
      const json = await result.json<{
        longitude: number | string;
        latitude: number | string;
        count: number | string;
      }>();
      return (json?.data ?? []).map((item) => ({
        longitude: Number(item.longitude),
        latitude: Number(item.latitude),
        count: Number(item.count) || 0,
      }));
    } catch (error) {
      logger.warn(
        `ClickHouse getApplicationGeoStats failed, falling back to PostgreSQL: ${error}`
      );
      clickhouseHealthManager.forceHealthCheck().catch(() => {});
    }
  }

  const rows = await prisma.$queryRaw<
    { longitude: number; latitude: number; count: bigint }[]
  >`
    WITH active_event_sessions AS (
      SELECT DISTINCT "sessionId" AS "id"
      FROM "ApplicationEvent"
      WHERE "applicationId" = ${applicationId}
        AND "createdAt" >= ${startDate}
        AND "createdAt" <= ${endDate}
    ),
    geo_sessions AS (
      SELECT
        s."longitude",
        s."latitude"
      FROM active_event_sessions a
      JOIN "ApplicationSession" s ON s."id" = a."id"
      WHERE s."applicationId" = ${applicationId}
        AND s."longitude" IS NOT NULL
        AND s."latitude" IS NOT NULL
      UNION ALL
      SELECT
        s."longitude",
        s."latitude"
      FROM "ApplicationSession" s
      WHERE s."applicationId" = ${applicationId}
        AND s."createdAt" >= ${startDate}
        AND s."createdAt" <= ${endDate}
        AND s."longitude" IS NOT NULL
        AND s."latitude" IS NOT NULL
        AND NOT EXISTS (
          SELECT 1
          FROM active_event_sessions a
          WHERE a."id" = s."id"
        )
    )
    SELECT
      "longitude",
      "latitude",
      COUNT(*) AS count
    FROM geo_sessions
    GROUP BY "longitude", "latitude"
  `;

  return rows.map((item) => ({
    longitude: Number(item.longitude),
    latitude: Number(item.latitude),
    count: Number(item.count),
  }));
}

async function computeApplicationVisitorMapHud(params: {
  workspaceId: string;
  applicationId: string;
  range: VisitorMapRange;
  timezone: string;
}): Promise<VisitorMapHudOutput> {
  const { workspaceId, applicationId, range, timezone } = params;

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
  const preferClickHouse = range !== 'live';
  const queryContext = {
    kind: 'application' as const,
    id: applicationId,
    range,
  };

  const [
    online,
    totals,
    rhythmRows,
    geoClusterRows,
    recentRows,
    { countryRows, versionRows, osRows },
    screenRows,
  ] = await Promise.all([
    runHudQuery('online', queryContext, () =>
      getApplicationOnlineCount({
        applicationId,
        onlineStartDate: window.onlineStartDate,
      })
    ),
    runHudQuery('totals', queryContext, () =>
      getApplicationTotals({
        applicationId,
        startDate: window.startDate,
        endDate: window.endDate,
        preferClickHouse,
      })
    ),
    runHudQuery('rhythm', queryContext, () =>
      getApplicationRhythmRows({
        applicationId,
        startDate: window.startDate,
        endDate: window.endDate,
        unit: window.unit,
        timezone,
        preferClickHouse,
      })
    ),
    runHudQuery('geoClusters', queryContext, () =>
      getApplicationGeoClusterRows({
        applicationId,
        startDate: window.startDate,
        endDate: window.endDate,
        onlineStartDate: window.onlineStartDate,
        preferClickHouse,
      })
    ),
    runHudQuery('recentSessions', queryContext, () =>
      getApplicationRecentRows({
        applicationId,
        startDate: window.startDate,
        endDate: window.endDate,
      })
    ),
    runHudQuery('sessionBreakdowns', queryContext, () =>
      getApplicationSessionBreakdowns({
        applicationId,
        startDate: window.startDate,
        endDate: window.endDate,
        preferClickHouse,
      })
    ),
    runHudQuery('screens', queryContext, () =>
      getApplicationScreenRows({
        applicationId,
        startDate: window.startDate,
        endDate: window.endDate,
        preferClickHouse,
      })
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

  const eventSessions = totals.sessions;
  const events = totals.events;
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
    count: item.count,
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
    rhythm: fillRhythmBuckets(rhythmRows, window, timezone),
    breakdowns: {
      countries: countriesBreakdown,
      secondary: screensBreakdown,
      tertiary: versionsBreakdown,
    },
  };
}

export async function getApplicationVisitorMapHud(params: {
  workspaceId: string;
  applicationId: string;
  range: VisitorMapRange;
  timezone?: string;
}): Promise<VisitorMapHudOutput> {
  const { workspaceId, applicationId, range, timezone = 'utc' } = params;
  const inFlightKey = `${workspaceId}:${applicationId}:${range}:${timezone}`;
  const existing = inFlightApplicationVisitorMapHud.get(inFlightKey);
  if (existing) {
    return existing;
  }

  const request = computeApplicationVisitorMapHud({
    workspaceId,
    applicationId,
    range,
    timezone,
  }).finally(() => {
    if (inFlightApplicationVisitorMapHud.get(inFlightKey) === request) {
      inFlightApplicationVisitorMapHud.delete(inFlightKey);
    }
  });

  inFlightApplicationVisitorMapHud.set(inFlightKey, request);
  return request;
}
