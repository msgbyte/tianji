import { Prisma, Website, WebsiteSession } from '@prisma/client';
import {
  flattenJSON,
  hashUuid,
  isCuid,
  isUuid,
  parseToken,
} from '../../utils/common.js';
import { prisma } from '../_client.js';
import { Request } from 'express';
import { getClientInfo } from '../../utils/detect.js';
import { getOSVersion, formatOSVersion } from '../../utils/os.js';
import {
  DATA_TYPE,
  EVENT_NAME_LENGTH,
  EVENT_TYPE,
  SESSION_COLUMNS,
  URL_LENGTH,
} from '../../utils/const.js';
import type { DynamicData } from '../../utils/types.js';
import dayjs from 'dayjs';
import utc from 'dayjs/plugin/utc.js';
import timezonePlugin from 'dayjs/plugin/timezone.js';
import { DateUnit, formatDate } from '@tianji/shared';

dayjs.extend(utc);
dayjs.extend(timezonePlugin);
import {
  WebsiteQueryFilters,
  getDateQuery,
  getTimestampIntervalQuery,
  parseWebsiteFilters,
} from '../../utils/prisma.js';
import { logger } from '../../utils/logger.js';
import { env } from '../../utils/env.js';
import { clickhouse } from '../../clickhouse/index.js';
import { clickhouseHealthManager } from '../../clickhouse/health.js';
import { buildQueryWithCache } from '../../cache/index.js';
import { createBatchWriter } from '../../utils/batchWriter.js';
import { createId } from '@paralleldrive/cuid2';
import { promWebsiteSessionErrorCounter } from '../../utils/prometheus/client.js';

export interface WebsiteEventBatchItem {
  event: Prisma.WebsiteEventCreateManyInput;
  eventData?: Prisma.WebsiteEventDataCreateManyInput[];
}

export class WebsiteNotFoundError extends Error {
  constructor(public readonly websiteId: string) {
    super(`Website not found: ${websiteId}.`);
    this.name = 'WebsiteNotFoundError';
  }
}

async function filterBatchByExistingSessions(batch: WebsiteEventBatchItem[]) {
  const sessionIds = [...new Set(batch.map((b) => b.event.sessionId))];
  const sessions = await prisma.websiteSession.findMany({
    where: {
      id: {
        in: sessionIds,
      },
    },
    select: {
      id: true,
    },
  });
  const existingSessionIds = new Set(sessions.map((session) => session.id));
  const filteredBatch = batch.filter((b) =>
    existingSessionIds.has(b.event.sessionId)
  );
  const droppedBatch = batch.filter(
    (b) => !existingSessionIds.has(b.event.sessionId)
  );
  const droppedCount = batch.length - filteredBatch.length;

  if (droppedCount > 0) {
    const websiteIds = [...new Set(droppedBatch.map((b) => b.event.websiteId))];
    const droppedSessionIds = [
      ...new Set(droppedBatch.map((b) => b.event.sessionId)),
    ];

    logger.warn(
      `[WebsiteEvent] Dropped ${droppedCount} item(s) because their sessions no longer exist.`,
      {
        websiteIds,
        sessionIds: droppedSessionIds.slice(0, 10),
        sessionIdCount: droppedSessionIds.length,
      }
    );
  }

  return filteredBatch;
}

async function writeWebsiteEventBatch(batch: WebsiteEventBatchItem[]) {
  const events = batch.map((b) => b.event);
  const allEventData = batch.flatMap((b) => b.eventData ?? []);

  if (allEventData.length > 0) {
    await prisma.$transaction([
      prisma.websiteEvent.createMany({ data: events }),
      prisma.websiteEventData.createMany({ data: allEventData }),
    ]);
  } else {
    await prisma.websiteEvent.createMany({ data: events });
  }
}

function isPrismaErrorCode(err: unknown, code: string) {
  return (
    err instanceof Prisma.PrismaClientKnownRequestError && err.code === code
  );
}

export async function persistWebsiteEventBatch(
  batch: WebsiteEventBatchItem[]
) {
  const filteredBatch = await filterBatchByExistingSessions(batch);

  if (filteredBatch.length === 0) {
    return;
  }

  try {
    await writeWebsiteEventBatch(filteredBatch);
  } catch (err) {
    if (!isPrismaErrorCode(err, 'P2003')) {
      throw err;
    }

    const retryBatch = await filterBatchByExistingSessions(filteredBatch);

    if (retryBatch.length === 0) {
      return;
    }

    await writeWebsiteEventBatch(retryBatch);
  }
}

const websiteEventWriter = createBatchWriter<WebsiteEventBatchItem>({
  name: 'WebsiteEvent',
  flush: persistWebsiteEventBatch,
});

export interface WebsiteEventPayload {
  data?: object;
  distinctId?: string;
  hostname: string;
  language?: string;
  osVersion?: string;
  referrer?: string;
  screen?: string;
  title?: string;
  url?: string;
  website: string;
  name?: string;
}

export async function findSession(
  req: Request,
  body: any
): Promise<
  WebsiteSession & {
    workspaceId: string;
  }
> {
  // Verify payload
  const { payload } = body;

  const {
    website: websiteId,
    hostname,
    screen,
    language,
  } = payload as WebsiteEventPayload;
  const osVersion =
    payload.osVersion || getOSVersion(req.headers['user-agent'] ?? '');

  // Check the hostname value for legality to eliminate dirty data
  const validHostnameRegex = /^[\w-.]+$/;
  if (typeof hostname === 'string' && !validHostnameRegex.test(hostname)) {
    throw new Error('Invalid hostname.');
  }

  if (!isCuid(websiteId)) {
    throw new Error('Invalid website ID.');
  }

  // Find website
  const website = await loadWebsite(websiteId);

  if (!website) {
    throw new WebsiteNotFoundError(websiteId);
  }

  // Check if cache token is passed. The token only skips client/session
  // detection when it still belongs to this website and the session exists.
  const cacheToken = req.headers['x-tianji-cache'] as string;

  if (cacheToken) {
    const result = parseToken(cacheToken);

    if (
      result &&
      typeof result === 'object' &&
      'id' in result &&
      'websiteId' in result &&
      typeof result.id === 'string' &&
      typeof result.websiteId === 'string' &&
      isUuid(result.id) &&
      result.websiteId === websiteId
    ) {
      let session = await loadLiveSession(result.id);

      if (session && session.websiteId === websiteId) {
        if (
          osVersion &&
          session.osVersion !== osVersion &&
          (payload.osVersion || !session.osVersion)
        ) {
          session = await prisma.websiteSession.update({
            where: { id: session.id },
            data: { osVersion },
          });
        }
        return {
          ...session,
          workspaceId: website.workspaceId,
        };
      }
    }
  }

  const {
    userAgent,
    browser,
    os,
    ip,
    country,
    subdivision1,
    subdivision2,
    city,
    longitude,
    latitude,
    accuracyRadius,
    device,
  } = await getClientInfo(req, payload);

  const sessionId = hashUuid(websiteId, hostname!, ip, userAgent!);

  // Find session
  let session = await loadLiveSession(sessionId);

  // Create a session if not found
  if (!session) {
    try {
      session = await prisma.websiteSession.upsert({
        where: { id: sessionId },
        create: {
          id: sessionId,
          websiteId,
          hostname,
          browser,
          os,
          osVersion,
          device,
          screen,
          language,
          ip,
          country,
          subdivision1,
          subdivision2,
          city,
          longitude,
          latitude,
          accuracyRadius,
        },
        update: {},
      });
    } catch (err) {
      if (
        (err as Prisma.PrismaClientKnownRequestError).code === 'P2002'
      ) {
        promWebsiteSessionErrorCounter.inc({
          type: 'p2002',
          endpoint: 'session_upsert',
        });
        session = await prisma.websiteSession.findUnique({
          where: { id: sessionId },
        });
      }
      if (!session) throw err;
    }
  }

  if (
    osVersion &&
    session.osVersion !== osVersion &&
    (payload.osVersion || !session.osVersion)
  ) {
    session = await prisma.websiteSession.update({
      where: { id: sessionId },
      data: { osVersion },
    });
  }

  const res: WebsiteSession & { workspaceId: string } = {
    id: sessionId,
    websiteId: session?.websiteId ?? websiteId,
    hostname: session?.hostname ?? hostname,
    browser: session?.browser ?? browser,
    os: session?.os ?? os,
    osVersion: session?.osVersion ?? osVersion ?? null,
    device: session?.device ?? device ?? null,
    screen: session?.screen ?? screen ?? null,
    language: session?.language ?? language ?? null,
    ip: session?.ip ?? ip,
    country: session?.country ?? country ?? null,
    subdivision1: session?.subdivision1 ?? subdivision1 ?? null,
    subdivision2: session?.subdivision2 ?? subdivision2 ?? null,
    city: session?.city ?? city ?? null,
    longitude: session?.longitude ?? longitude ?? null,
    latitude: session?.latitude ?? latitude ?? null,
    accuracyRadius: session?.accuracyRadius ?? accuracyRadius ?? null,
    createdAt: session?.createdAt ?? new Date(),
    workspaceId: website.workspaceId,
  };

  return res;
}

const { get: getWebsiteFromCache, del: delWebsiteCache } = buildQueryWithCache(
  'website',
  async (websiteId: string): Promise<Website | null> => {
    const website = await prisma.website.findUnique({
      where: {
        id: websiteId,
      },
    });

    if (!website || website.deletedAt) {
      return null;
    }

    return website;
  }
);

export async function loadWebsite(websiteId: string): Promise<Website | null> {
  return getWebsiteFromCache(websiteId);
}

export { delWebsiteCache };

async function loadLiveSession(
  sessionId: string
): Promise<WebsiteSession | null> {
  return prisma.websiteSession.findUnique({
    where: {
      id: sessionId,
    },
  });
}

const { del: delWebsiteSessionCache } = buildQueryWithCache(
    'websiteSession',
    async (sessionId: string): Promise<WebsiteSession | null> => {
      const session = await loadLiveSession(sessionId);

      if (!session) {
        return null;
      }

      return session;
    }
  );

export { delWebsiteSessionCache };

export function saveWebsiteEvent(data: {
  sessionId: string;
  distinctId?: string;
  websiteId: string;
  urlPath: string;
  urlQuery?: string;
  referrerPath?: string;
  referrerQuery?: string;
  referrerDomain?: string;
  pageTitle?: string;
  eventName?: string;
  eventData?: any;
  utmSource?: string;
  utmMedium?: string;
  utmCampaign?: string;
  utmTerm?: string;
  utmContent?: string;
}) {
  const {
    websiteId,
    sessionId,
    distinctId,
    urlPath,
    urlQuery,
    referrerPath,
    referrerQuery,
    referrerDomain,
    utmSource,
    utmMedium,
    utmCampaign,
    utmTerm,
    utmContent,
    eventName,
    eventData,
    pageTitle,
  } = data;

  const eventId = createId();

  const event: Prisma.WebsiteEventCreateManyInput = {
    id: eventId,
    websiteId,
    sessionId,
    distinctId: distinctId ?? sessionId,
    urlPath: urlPath?.substring(0, URL_LENGTH),
    urlQuery: urlQuery?.substring(0, URL_LENGTH),
    referrerPath: referrerPath?.substring(0, URL_LENGTH),
    referrerQuery: referrerQuery?.substring(0, URL_LENGTH),
    referrerDomain: referrerDomain?.substring(0, URL_LENGTH),
    utmSource: utmSource?.substring(0, 100),
    utmMedium: utmMedium?.substring(0, 100),
    utmCampaign: utmCampaign?.substring(0, 100),
    utmTerm: utmTerm?.substring(0, 100),
    utmContent: utmContent?.substring(0, 100),
    pageTitle,
    eventType: eventName ? EVENT_TYPE.customEvent : EVENT_TYPE.pageView,
    eventName: eventName ? eventName?.substring(0, EVENT_NAME_LENGTH) : null,
  };

  let batchEventData: Prisma.WebsiteEventDataCreateManyInput[] | undefined;

  if (eventData) {
    const jsonKeys = flattenJSON(eventData);

    batchEventData = jsonKeys.map((a) => ({
      websiteEventId: eventId,
      websiteId,
      eventKey: a.key,
      stringValue:
        a.dynamicDataType === DATA_TYPE.number
          ? String(Number(parseFloat(a.value).toFixed(4)))
          : a.dynamicDataType === DATA_TYPE.date
            ? a.value.split('.')[0] + 'Z'
            : a.value.toString(),
      numberValue: a.dynamicDataType === DATA_TYPE.number ? a.value : null,
      dateValue:
        a.dynamicDataType === DATA_TYPE.date ? new Date(a.value) : null,
      dataType: a.dynamicDataType,
    }));
  }

  websiteEventWriter.enqueue({ event, eventData: batchEventData });
}

export async function saveWebsiteSessionData(data: {
  websiteId: string;
  sessionId: string;
  sessionData: DynamicData;
}) {
  const { websiteId, sessionId, sessionData } = data;

  const jsonKeys = flattenJSON(sessionData);

  const flattendData = jsonKeys.map(
    (a) =>
      ({
        websiteId,
        sessionId,
        key: a.key,
        stringValue:
          a.dynamicDataType === DATA_TYPE.number
            ? String(Number(parseFloat(a.value).toFixed(4)))
            : a.dynamicDataType === DATA_TYPE.date
              ? a.value.split('.')[0] + 'Z'
              : a.value.toString(),
        numberValue: a.dynamicDataType === DATA_TYPE.number ? a.value : null,
        dateValue:
          a.dynamicDataType === DATA_TYPE.date ? new Date(a.value) : null,
        dataType: a.dynamicDataType,
      }) satisfies Prisma.WebsiteSessionDataCreateManyInput
  );

  return prisma.$transaction([
    prisma.websiteSessionData.deleteMany({
      where: {
        sessionId,
      },
    }),
    prisma.websiteSessionData.createMany({
      data: flattendData,
    }),
  ]);
}

export async function getWebsiteOnlineUserCount(
  websiteId: string
): Promise<number> {
  const startAt = dayjs().subtract(5, 'minutes').toDate();

  interface Ret {
    x: number;
  }

  const res = await prisma.$queryRaw<
    Ret[]
  >`SELECT count(distinct coalesce("distinctId", "sessionId")) x FROM "WebsiteEvent" where "websiteId" = ${websiteId} AND "createdAt" >= ${startAt}`;

  return Number(res?.[0].x ?? 0);
}

export async function getWorkspaceWebsiteVisitorCounts(
  workspaceId: string,
  startAt: Date
): Promise<Record<string, number>> {
  const websiteIds = (
    await prisma.website.findMany({
      where: {
        workspaceId,
      },
      select: {
        id: true,
      },
    })
  ).map((website) => website.id);

  if (websiteIds.length === 0) {
    return {};
  }

  if (clickhouseHealthManager.isClickHouseHealthy()) {
    try {
      const result = await clickhouse.query({
        query: `
          select
            websiteId,
            uniqExact(coalesce(distinctId, sessionId)) as visitorCount
          from WebsiteEvent
          where websiteId in {websiteIds:Array(String)}
            and eventType = {eventType:UInt64}
            and eventName is null
            and createdAt >= toDateTime({startAt:String}, 'UTC')
          group by websiteId
        `,
        query_params: {
          websiteIds,
          eventType: EVENT_TYPE.pageView,
          startAt: dayjs(startAt).utc().format('YYYY-MM-DD HH:mm:ss'),
        },
      });
      const { data } = await result.json<{
        websiteId: string;
        visitorCount: string;
      }>();

      return data.reduce<Record<string, number>>((prev, item) => {
        prev[item.websiteId] = Number(item.visitorCount);
        return prev;
      }, {});
    } catch (error) {
      logger.warn(
        `ClickHouse getWorkspaceWebsiteVisitorCounts failed, falling back to PostgreSQL: ${error}`
      );
      clickhouseHealthManager.forceHealthCheck().catch(() => {});
    }
  }

  const res = await prisma.$queryRaw<
    { websiteId: string; visitorCount: bigint }[]
  >`
    select
      "WebsiteEvent"."websiteId",
      count(distinct coalesce("WebsiteEvent"."distinctId", "WebsiteEvent"."sessionId")) as "visitorCount"
    from "WebsiteEvent"
    join "Website"
      on "WebsiteEvent"."websiteId" = "Website"."id"
    where "Website"."workspaceId" = ${workspaceId}
      and "WebsiteEvent"."eventType" = ${EVENT_TYPE.pageView}
      and "WebsiteEvent"."eventName" is null
      and "WebsiteEvent"."createdAt" >= ${startAt}
    group by "WebsiteEvent"."websiteId"
  `;

  return res.reduce<Record<string, number>>((prev, item) => {
    if (item.websiteId) {
      prev[item.websiteId] = Number(item.visitorCount);
    }

    return prev;
  }, {});
}

export interface WorkspaceWebsiteOverviewItem {
  pageviews: number;
  prevPageviews: number;
  visitors: number;
  prevVisitors: number;
  bounces: number;
  onlineCount: number;
  series: number[];
}

export interface WorkspaceWebsitesOverviewResult {
  summary: {
    pageviews: { value: number; prev: number };
    visitors: { value: number; prev: number };
    bounces: { value: number; prev: number };
    onlineCount: number;
    onlineWebsiteCount: number;
    activeWebsiteCount: number;
    totalWebsiteCount: number;
  };
  timeline: {
    date: string;
    pageviews: number;
    visitors: number;
  }[];
  websites: Record<string, WorkspaceWebsiteOverviewItem>;
}

const CLICKHOUSE_OVERVIEW_DATE_FORMATS: Record<DateUnit, string> = {
  minute: '%Y-%m-%d %H:%M:00',
  hour: '%Y-%m-%d %H:00:00',
  day: '%Y-%m-%d',
  month: '%Y-%m-01',
  year: '%Y-01-01',
};

const DAYJS_BUCKET_FORMATS: Record<DateUnit, string> = {
  minute: 'YYYY-MM-DD HH:mm:00',
  hour: 'YYYY-MM-DD HH:00:00',
  day: 'YYYY-MM-DD',
  month: 'YYYY-MM-01',
  year: 'YYYY-01-01',
};

function resolveSafeTimezone(timezone?: string): string {
  const candidate = timezone?.trim();
  if (!candidate) {
    return 'UTC';
  }
  if (candidate.toLowerCase() === 'utc') {
    return 'UTC';
  }
  try {
    Intl.DateTimeFormat(undefined, { timeZone: candidate });
    return candidate;
  } catch {
    return 'UTC';
  }
}

function buildDateBuckets(
  startDate: Date,
  endDate: Date,
  unit: DateUnit,
  timezone: string
): { key: string; date: string }[] {
  const startBucket = dayjs(startDate).tz(timezone).startOf(unit);
  const endBucket = dayjs(endDate).tz(timezone).startOf(unit);
  const keyFormat = DAYJS_BUCKET_FORMATS[unit];
  const buckets: { key: string; date: string }[] = [];
  const seen = new Set<string>();
  const MAX_BUCKETS = 400;

  for (let i = 0; i < MAX_BUCKETS; i++) {
    const current = startBucket.add(i, unit).tz(timezone);
    if (i > 0 && current.isAfter(endBucket)) {
      break;
    }
    const key = current.format(keyFormat);
    if (!seen.has(key)) {
      seen.add(key);
      buckets.push({
        key,
        date: formatDate(current, timezone),
      });
    }
    if (!current.isBefore(endBucket)) {
      break;
    }
  }

  return buckets;
}

function buildClickHouseBucketExpr(unit: DateUnit): string {
  const format = CLICKHOUSE_OVERVIEW_DATE_FORMATS[unit];
  switch (unit) {
    case 'minute':
      return `formatDateTime(toStartOfMinute(createdAt, {timezone:String}), '${format}')`;
    case 'hour':
      return `formatDateTime(toStartOfHour(createdAt, {timezone:String}), '${format}')`;
    case 'day':
      return `formatDateTime(toStartOfDay(createdAt, {timezone:String}), '${format}')`;
    case 'month':
      return `formatDateTime(toStartOfMonth(createdAt, {timezone:String}), '${format}')`;
    case 'year':
      return `formatDateTime(toStartOfYear(createdAt, {timezone:String}), '${format}')`;
  }
}

interface OverviewStatRow {
  websiteId: string;
  pageviews: number | string | bigint;
  visitors: number | string | bigint;
  bounces: number | string | bigint;
}

interface OverviewTimelineRow {
  websiteId: string;
  date: string;
  pageviews: number | string | bigint;
  visitors: number | string | bigint;
}

async function getWorkspaceWebsitesOnlineCounts(
  workspaceId: string
): Promise<Record<string, number>> {
  const onlineStartAt = dayjs().subtract(5, 'minutes').toDate();

  const rows = await prisma.$queryRaw<
    { websiteId: string; onlineCount: bigint }[]
  >`
    select
      "WebsiteEvent"."websiteId",
      count(distinct coalesce("WebsiteEvent"."distinctId", "WebsiteEvent"."sessionId")) as "onlineCount"
    from "WebsiteEvent"
    join "Website"
      on "WebsiteEvent"."websiteId" = "Website"."id"
    where "Website"."workspaceId" = ${workspaceId}
      and "Website"."deletedAt" is null
      and ("Website"."resetAt" is null or "WebsiteEvent"."createdAt" >= "Website"."resetAt")
      and "WebsiteEvent"."createdAt" >= ${onlineStartAt}
    group by "WebsiteEvent"."websiteId"
  `;

  return rows.reduce<Record<string, number>>((acc, row) => {
    if (row.websiteId) {
      acc[row.websiteId] = Number(row.onlineCount) || 0;
    }
    return acc;
  }, {});
}

export async function getWorkspaceWebsitesOverview(
  workspaceId: string,
  options: {
    startDate: Date;
    endDate: Date;
    unit: DateUnit;
    timezone?: string;
  }
): Promise<WorkspaceWebsitesOverviewResult> {
  const { startDate, endDate, unit } = options;
  const timezone = resolveSafeTimezone(options.timezone);
  const buckets = buildDateBuckets(startDate, endDate, unit, timezone);

  const websites = await prisma.website.findMany({
    where: {
      workspaceId,
      deletedAt: null,
    },
    select: {
      id: true,
      resetAt: true,
    },
  });

  if (websites.length === 0) {
    return {
      summary: {
        pageviews: { value: 0, prev: 0 },
        visitors: { value: 0, prev: 0 },
        bounces: { value: 0, prev: 0 },
        onlineCount: 0,
        onlineWebsiteCount: 0,
        activeWebsiteCount: 0,
        totalWebsiteCount: 0,
      },
      timeline: buckets.map((bucket) => ({
        date: bucket.date,
        pageviews: 0,
        visitors: 0,
      })),
      websites: {},
    };
  }

  const diffMs = Math.max(0, endDate.getTime() - startDate.getTime());
  const prevEndDate =
    diffMs > 0 ? new Date(startDate.getTime() - 1) : new Date(startDate);
  const prevStartDate = new Date(prevEndDate.getTime() - diffMs);
  const websiteIds = websites.map((w) => w.id);

  const onlinePromise = getWorkspaceWebsitesOnlineCounts(workspaceId);
  // Prevent unhandled rejection if stats/timeline queries reject before onlinePromise is awaited.
  onlinePromise.catch(() => {});

  let currentStatsRows: OverviewStatRow[] | null = null;
  let prevStatsRows: OverviewStatRow[] | null = null;
  let timelineRows: OverviewTimelineRow[] | null = null;

  if (clickhouseHealthManager.isClickHouseHealthy()) {
    try {
      const resetParams: Record<string, string> = {};
      const resetPredicates: string[] = [];
      websites.forEach((website, idx) => {
        if (website.resetAt) {
          const idParam = `resetId${idx}`;
          const atParam = `resetAt${idx}`;
          resetParams[idParam] = website.id;
          resetParams[atParam] = dayjs(website.resetAt)
            .utc()
            .format('YYYY-MM-DD HH:mm:ss.SSS');
          resetPredicates.push(
            `(websiteId = {${idParam}:String} and createdAt < toDateTime64({${atParam}:String}, 3, 'UTC'))`
          );
        }
      });
      const resetClause =
        resetPredicates.length > 0
          ? `and not (${resetPredicates.join(' or ')})`
          : '';
      const bucketExpr = buildClickHouseBucketExpr(unit);

      const buildChStatsQuery = (startParam: string, endParam: string) => `
        with filtered_events as (
          select
            websiteId,
            sessionId,
            coalesce(distinctId, sessionId) as distinctId,
            createdAt
          from WebsiteEvent
          where websiteId in {websiteIds:Array(String)}
            and eventType = {eventType:UInt64}
            and eventName is null
            and createdAt between toDateTime64({${startParam}:String}, 3, 'UTC') and toDateTime64({${endParam}:String}, 3, 'UTC')
            ${resetClause}
        ), session_buckets as (
          select
            websiteId,
            sessionId,
            toStartOfHour(createdAt) as bucket,
            count(*) as c
          from filtered_events
          group by websiteId, sessionId, bucket
        ), website_visitors as (
          select
            websiteId,
            uniqExact(distinctId) as visitors
          from filtered_events
          group by websiteId
        )
        select
          sb.websiteId as websiteId,
          sum(sb.c) as pageviews,
          any(wv.visitors) as visitors,
          sum(if(sb.c = 1, 1, 0)) as bounces
        from session_buckets sb
        inner join website_visitors wv
          on sb.websiteId = wv.websiteId
        group by sb.websiteId
      `;

      const chTimelineQuery = `
        select
          websiteId,
          ${bucketExpr} as date,
          count(*) as pageviews,
          uniqExact(coalesce(distinctId, sessionId)) as visitors
        from WebsiteEvent
        where websiteId in {websiteIds:Array(String)}
          and eventType = {eventType:UInt64}
          and eventName is null
          and createdAt between toDateTime64({start:String}, 3, 'UTC') and toDateTime64({end:String}, 3, 'UTC')
          ${resetClause}
        group by websiteId, date
      `;

      const sharedParams = {
        websiteIds,
        eventType: EVENT_TYPE.pageView,
        start: dayjs(startDate).utc().format('YYYY-MM-DD HH:mm:ss.SSS'),
        end: dayjs(endDate).utc().format('YYYY-MM-DD HH:mm:ss.SSS'),
        prevStart: dayjs(prevStartDate).utc().format('YYYY-MM-DD HH:mm:ss.SSS'),
        prevEnd: dayjs(prevEndDate).utc().format('YYYY-MM-DD HH:mm:ss.SSS'),
        timezone,
        ...resetParams,
      };

      const [currRes, prevRes, tlRes] = await Promise.all([
        clickhouse.query({
          query: buildChStatsQuery('start', 'end'),
          query_params: sharedParams,
        }),
        clickhouse.query({
          query: buildChStatsQuery('prevStart', 'prevEnd'),
          query_params: sharedParams,
        }),
        clickhouse.query({
          query: chTimelineQuery,
          query_params: sharedParams,
        }),
      ]);

      const [currJson, prevJson, tlJson] = await Promise.all([
        currRes.json<OverviewStatRow>(),
        prevRes.json<OverviewStatRow>(),
        tlRes.json<OverviewTimelineRow>(),
      ]);

      currentStatsRows = currJson?.data ?? [];
      prevStatsRows = prevJson?.data ?? [];
      timelineRows = tlJson?.data ?? [];
    } catch (error) {
      logger.warn(
        `ClickHouse getWorkspaceWebsitesOverview failed, falling back to PostgreSQL: ${error}`
      );
      clickhouseHealthManager.forceHealthCheck().catch(() => {});
    }
  }

  if (!currentStatsRows || !prevStatsRows || !timelineRows) {
    const queryPgStats = (from: Date, to: Date) =>
      prisma.$queryRaw<OverviewStatRow[]>`
        with filtered_events as (
          select
            "WebsiteEvent"."websiteId",
            "WebsiteEvent"."sessionId",
            coalesce("WebsiteEvent"."distinctId", "WebsiteEvent"."sessionId") as "distinctId",
            "WebsiteEvent"."createdAt"
          from "WebsiteEvent"
          join "Website"
            on "WebsiteEvent"."websiteId" = "Website"."id"
          where "Website"."workspaceId" = ${workspaceId}
            and "Website"."deletedAt" is null
            and ("Website"."resetAt" is null or "WebsiteEvent"."createdAt" >= "Website"."resetAt")
            and "WebsiteEvent"."eventType" = ${EVENT_TYPE.pageView}
            and "WebsiteEvent"."eventName" is null
            and "WebsiteEvent"."createdAt" between ${from}::timestamptz and ${to}::timestamptz
        ), session_buckets as (
          select
            "websiteId",
            "sessionId",
            ${getDateQuery('"createdAt"', 'hour')} as "bucket",
            count(*) as c
          from filtered_events
          group by 1, 2, 3
        ), website_visitors as (
          select
            "websiteId",
            count(distinct "distinctId") as "visitors"
          from filtered_events
          group by 1
        )
        select
          sb."websiteId" as "websiteId",
          sum(sb.c) as "pageviews",
          max(wv."visitors") as "visitors",
          sum(case when sb.c = 1 then 1 else 0 end) as "bounces"
        from session_buckets sb
        join website_visitors wv
          on sb."websiteId" = wv."websiteId"
        group by sb."websiteId"
      `;

    const queryPgTimeline = prisma.$queryRaw<OverviewTimelineRow[]>`
      select
        "WebsiteEvent"."websiteId" as "websiteId",
        ${getDateQuery('"WebsiteEvent"."createdAt"', unit, timezone)} as "date",
        count(*) as "pageviews",
        count(distinct coalesce("WebsiteEvent"."distinctId", "WebsiteEvent"."sessionId")) as "visitors"
      from "WebsiteEvent"
      join "Website"
        on "WebsiteEvent"."websiteId" = "Website"."id"
      where "Website"."workspaceId" = ${workspaceId}
        and "Website"."deletedAt" is null
        and ("Website"."resetAt" is null or "WebsiteEvent"."createdAt" >= "Website"."resetAt")
        and "WebsiteEvent"."eventType" = ${EVENT_TYPE.pageView}
        and "WebsiteEvent"."eventName" is null
        and "WebsiteEvent"."createdAt" between ${startDate}::timestamptz and ${endDate}::timestamptz
      group by 1, 2
    `;

    [currentStatsRows, prevStatsRows, timelineRows] = await Promise.all([
      queryPgStats(startDate, endDate),
      queryPgStats(prevStartDate, prevEndDate),
      queryPgTimeline,
    ]);
  }

  const onlineMap = await onlinePromise;

  const currentMap = new Map<
    string,
    { pageviews: number; visitors: number; bounces: number }
  >();
  for (const row of currentStatsRows) {
    currentMap.set(row.websiteId, {
      pageviews: Number(row.pageviews) || 0,
      visitors: Number(row.visitors) || 0,
      bounces: Number(row.bounces) || 0,
    });
  }

  const prevMap = new Map<
    string,
    { pageviews: number; visitors: number; bounces: number }
  >();
  for (const row of prevStatsRows) {
    prevMap.set(row.websiteId, {
      pageviews: Number(row.pageviews) || 0,
      visitors: Number(row.visitors) || 0,
      bounces: Number(row.bounces) || 0,
    });
  }

  const bucketIndexByKey = new Map<string, number>(
    buckets.map((bucket, idx) => [bucket.key, idx])
  );
  const timeline = buckets.map((bucket) => ({
    date: bucket.date,
    pageviews: 0,
    visitors: 0,
  }));
  const perWebsiteSeries = new Map<string, number[]>();
  for (const id of websiteIds) {
    perWebsiteSeries.set(id, new Array(buckets.length).fill(0));
  }

  for (const row of timelineRows) {
    const idx = bucketIndexByKey.get(String(row.date));
    if (idx === undefined) {
      continue;
    }
    const pv = Number(row.pageviews) || 0;
    const uv = Number(row.visitors) || 0;
    timeline[idx].pageviews += pv;
    timeline[idx].visitors += uv;
    const siteSeries = perWebsiteSeries.get(row.websiteId);
    if (siteSeries) {
      siteSeries[idx] += uv;
    }
  }

  let totalPageviews = 0;
  let totalPrevPageviews = 0;
  let totalVisitors = 0;
  let totalPrevVisitors = 0;
  let totalBounces = 0;
  let totalPrevBounces = 0;
  let totalOnline = 0;
  let onlineWebsiteCount = 0;
  let activeWebsiteCount = 0;

  const websiteSummaryMap: Record<string, WorkspaceWebsiteOverviewItem> = {};

  for (const id of websiteIds) {
    const curr = currentMap.get(id) ?? {
      pageviews: 0,
      visitors: 0,
      bounces: 0,
    };
    const prev = prevMap.get(id) ?? {
      pageviews: 0,
      visitors: 0,
      bounces: 0,
    };
    const onlineCount = onlineMap[id] ?? 0;

    totalPageviews += curr.pageviews;
    totalPrevPageviews += prev.pageviews;
    totalVisitors += curr.visitors;
    totalPrevVisitors += prev.visitors;
    totalBounces += curr.bounces;
    totalPrevBounces += prev.bounces;
    totalOnline += onlineCount;
    if (onlineCount > 0) {
      onlineWebsiteCount += 1;
    }
    if (curr.visitors > 0 || curr.pageviews > 0) {
      activeWebsiteCount += 1;
    }

    websiteSummaryMap[id] = {
      pageviews: curr.pageviews,
      prevPageviews: prev.pageviews,
      visitors: curr.visitors,
      prevVisitors: prev.visitors,
      bounces: curr.bounces,
      onlineCount,
      series: perWebsiteSeries.get(id) ?? [],
    };
  }

  return {
    summary: {
      pageviews: { value: totalPageviews, prev: totalPrevPageviews },
      visitors: { value: totalVisitors, prev: totalPrevVisitors },
      bounces: { value: totalBounces, prev: totalPrevBounces },
      onlineCount: totalOnline,
      onlineWebsiteCount,
      activeWebsiteCount,
      totalWebsiteCount: websiteIds.length,
    },
    timeline,
    websites: websiteSummaryMap,
  };
}

function buildClickHouseWebsiteSessionJoin(includeOsVersion = false): string {
  const osVersionSelect = includeOsVersion
    ? '\n        anyLast(osVersion) AS osVersion,'
    : '';

  return `
    INNER JOIN (
      SELECT
        id,
        anyLast(hostname) AS hostname,
        anyLast(browser) AS browser,
        anyLast(os) AS os,${osVersionSelect}
        anyLast(device) AS device,
        anyLast(screen) AS screen,
        anyLast(language) AS language,
        anyLast(replaceAll(toString(country), '\\0', '')) AS country,
        anyLast(subdivision1) AS subdivision1,
        anyLast(subdivision2) AS subdivision2,
        anyLast(city) AS city
      FROM WebsiteSession
      WHERE websiteId = {websiteId:String}
        AND id IN (
          SELECT DISTINCT sessionId
          FROM WebsiteEvent
          WHERE websiteId = {websiteId:String}
            AND createdAt between toDateTime({start:String}, 'UTC') and toDateTime({end:String}, 'UTC')
            AND eventType = {eventType:UInt64}
        )
      GROUP BY id
    ) AS WebsiteSession ON WebsiteEvent.sessionId = WebsiteSession.id
  `;
}

export async function getWebsiteSessionMetrics(
  websiteId: string,
  column: string,
  filters: WebsiteQueryFilters
): Promise<{ x: string; y: number }[]> {
  const { filterQuery, clickhouseFilter, joinSession, params } =
    await parseWebsiteFilters(
      websiteId,
      {
        ...filters,
      },
      {
        joinSession: SESSION_COLUMNS.includes(column),
      }
    );
  const includeCountry = column === 'city' || column === 'subdivision1';
  const includeOS = column === 'osVersion';

  // shortcut: use PostgreSQL for OS versions until ClickHouse syncs session updates.
  if (
    !includeOS &&
    env.clickhouse.enable &&
    clickhouseHealthManager.isClickHouseHealthy()
  ) {
    try {
      const chFilter = clickhouseFilter.sql;

      const chJoin =
        joinSession === Prisma.empty
          ? ''
          : buildClickHouseWebsiteSessionJoin(chFilter.includes('osVersion'));
      const chCountrySelect = includeCountry ? ', country' : '';
      const chGroupByExtra = includeCountry ? ', country' : '';

      const chQuery = `
        select ${column} as x, uniqExact(coalesce(WebsiteEvent.distinctId, WebsiteEvent.sessionId)) as y${chCountrySelect}
        from WebsiteEvent
        ${chJoin}
        where WebsiteEvent.websiteId = {websiteId:String}
          and WebsiteEvent.createdAt between toDateTime({start:String}, 'UTC') and toDateTime({end:String}, 'UTC')
          and WebsiteEvent.eventType = {eventType:UInt64}
          ${chFilter}
        group by ${column}${chGroupByExtra}
        order by y desc
        limit 100
      `;

      const result = await clickhouse.query({
        query: chQuery,
        query_params: {
          websiteId,
          start: dayjs(params.startDate).utc().format('YYYY-MM-DD HH:mm:ss'),
          end: dayjs(params.endDate).utc().format('YYYY-MM-DD HH:mm:ss'),
          eventType: params.eventType,
          ...clickhouseFilter.params,
        },
      });
      const json = await result.json<any>();
      const rows = (json?.data ?? []) as { x: string; y: number }[];
      return rows.map((r) => ({
        x: String(r.x ?? '').replace(/\0/g, ''),
        y: Number(r.y) || 0,
      }));
    } catch (error) {
      logger.warn(
        `ClickHouse getWebsiteSessionMetrics failed, falling back to PostgreSQL: ${error}`
      );
      clickhouseHealthManager.forceHealthCheck().catch(() => {});
    }
  }

  const rows = await prisma.$queryRaw<
    { x: string; y: number; os: string | null }[]
  >`select
      ${Prisma.sql([`"${column}"`])} x,
      count(distinct coalesce("WebsiteEvent"."distinctId", "WebsiteEvent"."sessionId")) y
      ${includeCountry ? Prisma.sql([', country']) : Prisma.empty}
      ${includeOS ? Prisma.sql([', os']) : Prisma.empty}
    from "WebsiteEvent"
    ${joinSession}
    where "WebsiteEvent"."websiteId" = ${websiteId}
      ${
        joinSession !== Prisma.empty
          ? Prisma.sql`and "WebsiteSession"."websiteId" = ${websiteId}`
          : Prisma.empty
      }
      and "WebsiteEvent"."createdAt"
      between ${params.startDate}::timestamptz and ${
        params.endDate
      }::timestamptz
      and "WebsiteEvent"."eventType" = ${params.eventType}
      ${filterQuery}
    group by 1
    ${includeCountry || includeOS ? Prisma.sql([', 3']) : Prisma.empty}
    order by 2 desc
    limit 100`;
  return includeOS
    ? rows.map((row) => ({ x: formatOSVersion(row.os, row.x), y: row.y }))
    : rows;
}

export async function getWebsitePageviewMetrics(
  websiteId: string,
  column: string,
  filters: WebsiteQueryFilters
): Promise<{ x: string; y: number }[]> {
  const { filterQuery, clickhouseFilter, joinSession, params } =
    await parseWebsiteFilters(
      websiteId,
      {
        ...filters,
      },
      { joinSession: SESSION_COLUMNS.includes(column) }
    );
  const eventType =
    column === 'eventName' ? EVENT_TYPE.customEvent : params.eventType;

  let excludeDomain = Prisma.empty;
  if (column === 'referrerDomain') {
    excludeDomain = Prisma.sql`and ("WebsiteEvent"."referrerDomain" != ${params.websiteDomain} or "WebsiteEvent"."referrerDomain" is null)`;
  }

  // ClickHouse fast path
  if (env.clickhouse.enable && clickhouseHealthManager.isClickHouseHealthy()) {
    try {
      const chFilter = clickhouseFilter.sql;

      const chExclude =
        column === 'referrerDomain'
          ? `and (WebsiteEvent.referrerDomain != {websiteDomain:String} or WebsiteEvent.referrerDomain is null)`
          : '';

      const chJoin =
        joinSession === Prisma.empty
          ? ''
          : buildClickHouseWebsiteSessionJoin(chFilter.includes('osVersion'));

      const chQuery = `
        select ${column} as x, count(*) as y
        from WebsiteEvent
        ${chJoin}
        where WebsiteEvent.websiteId = {websiteId:String}
          and WebsiteEvent.createdAt between toDateTime({start:String}, 'UTC') and toDateTime({end:String}, 'UTC')
          and WebsiteEvent.eventType = {eventType:UInt64}
          ${chExclude}
          ${chFilter}
        group by ${column}
        order by y desc
        limit 100
      `;

      const result = await clickhouse.query({
        query: chQuery,
        query_params: {
          websiteId,
          websiteDomain: params.websiteDomain,
          start: dayjs(params.startDate).utc().format('YYYY-MM-DD HH:mm:ss'),
          end: dayjs(params.endDate).utc().format('YYYY-MM-DD HH:mm:ss'),
          eventType,
          ...clickhouseFilter.params,
        },
      });
      const json = await result.json<any>();
      const rows = (json?.data ?? []) as { x: string; y: number }[];
      return rows.map((r) => ({ x: String(r.x), y: Number(r.y) || 0 }));
    } catch (error) {
      logger.warn(
        `ClickHouse getWebsitePageviewMetrics failed, falling back to PostgreSQL: ${error}`
      );
      clickhouseHealthManager.forceHealthCheck().catch(() => {});
    }
  }

  return prisma.$queryRaw`
    select ${Prisma.sql([`"${column}"`])} x, count(*) y
    from "WebsiteEvent"
    ${joinSession}
    where "WebsiteEvent"."websiteId" = ${websiteId}
      ${
        joinSession !== Prisma.empty
          ? Prisma.sql`and "WebsiteSession"."websiteId" = ${websiteId}`
          : Prisma.empty
      }
      and "WebsiteEvent"."createdAt"
      between ${params.startDate}::timestamptz and ${
        params.endDate
      }::timestamptz
      and "eventType" = ${eventType}
      ${excludeDomain}
      ${filterQuery}
    group by 1
    order by 2 desc
    limit 100
    `;
}

export async function getWorkspaceWebsitePageview(
  websiteId: string,
  filters: WebsiteQueryFilters
) {
  const { timezone = 'utc', unit = 'day' } = filters;
  const { filterQuery, joinSession, params } = await parseWebsiteFilters(
    websiteId,
    {
      ...filters,
    }
  );

  return prisma.$queryRaw<{ x: string; y: number }[]>`
    select
      ${getDateQuery('"WebsiteEvent"."createdAt"', unit, timezone)} x,
      count(1) y
    from "WebsiteEvent"
      ${joinSession}
    where "WebsiteEvent"."websiteId" = ${params.websiteId}
      and "WebsiteEvent"."createdAt" between ${
        params.startDate
      }::timestamptz and ${params.endDate}::timestamptz
      and "WebsiteEvent"."eventType" = ${params.eventType}
      ${filterQuery}
    group by 1
  `;
}

export async function getWorkspaceWebsiteSession(
  websiteId: string,
  filters: WebsiteQueryFilters
) {
  const { timezone = 'utc', unit = 'day' } = filters;
  const { filterQuery, joinSession, params } = await parseWebsiteFilters(
    websiteId,
    {
      ...filters,
    }
  );

  return prisma.$queryRaw`
    select
      ${getDateQuery('"WebsiteEvent"."createdAt"', unit, timezone)} x,
      count(distinct coalesce("WebsiteEvent"."distinctId", "WebsiteEvent"."sessionId")) y
    from "WebsiteEvent"
      ${joinSession}
    where "WebsiteEvent"."websiteId" = ${params.websiteId}
      and "WebsiteEvent"."createdAt" between ${
        params.startDate
      }::timestamptz and ${params.endDate}::timestamptz
      and "WebsiteEvent"."eventType" = ${params.eventType}
      ${filterQuery}
    group by 1
    `;
}

export async function getWorkspaceWebsiteRetention(
  websiteId: string,
  filters: WebsiteQueryFilters
) {
  const { timezone = 'UTC' } = filters;
  const { params } = await parseWebsiteFilters(websiteId, filters);
  type RetentionQueryRow = {
    date: string;
    cohortSize: number | string;
    [key: string]: number | string | null;
  };
  const normalizeRows = (rows: RetentionQueryRow[]) =>
    rows.map((row) => {
      const cohortSize = Number(row.cohortSize);

      return {
        date: String(row.date),
        cohortSize,
        retention: [
          cohortSize,
          ...Array.from({ length: 30 }, (_, index) => {
            const value = row[`d${index + 1}`];
            return value === null || value === undefined ? null : Number(value);
          }),
        ],
      };
    });
  const retentionColumns = Array.from({ length: 30 }, (_, index) => {
    const day = index + 1;
    return `
      if(
        addDays(cohorts.cohort_date, ${day}) < toDate(now(), {timezone:String}),
        uniqExactIf(activity.session_id, activity.activity_date = addDays(cohorts.cohort_date, ${day})),
        null
      ) d${day}`;
  }).join(',');

  if (clickhouseHealthManager.isClickHouseHealthy()) {
    try {
      const result = await clickhouse.query({
        query: `
          with cohorts as (
            select
              coalesce(distinctId, sessionId) session_id,
              toDate(min(createdAt), {timezone:String}) cohort_date
            from WebsiteEvent
            where websiteId = {websiteId:String}
              ${
                params.resetDate
                  ? `and createdAt >= toDateTime64({resetAt:String}, 3, 'UTC')`
                  : ''
              }
              and createdAt <= toDateTime64({endAt:String}, 3, 'UTC')
              and eventType = {eventType:UInt8}
            group by coalesce(distinctId, sessionId)
            having min(createdAt) between
              toDateTime64({startAt:String}, 3, 'UTC') and
              toDateTime64({endAt:String}, 3, 'UTC')
          ), activity as (
            select distinct
              coalesce(distinctId, sessionId) session_id,
              toDate(createdAt, {timezone:String}) activity_date
            from WebsiteEvent
            where websiteId = {websiteId:String}
              and createdAt >= toDateTime64({startAt:String}, 3, 'UTC')
              and createdAt < least(
                addDays(toDateTime64({endAt:String}, 3, 'UTC'), 32),
                now64(3)
              )
              and eventType = {eventType:UInt8}
          )
          select
            formatDateTime(cohorts.cohort_date, '%F') date,
            uniqExact(cohorts.session_id) cohortSize,
            ${retentionColumns}
          from cohorts
          left join activity on activity.session_id = cohorts.session_id
          group by cohorts.cohort_date
          order by cohorts.cohort_date desc
        `,
        query_params: {
          websiteId: params.websiteId,
          startAt: dayjs(params.startDate)
            .utc()
            .format('YYYY-MM-DD HH:mm:ss.SSS'),
          endAt: dayjs(params.endDate).utc().format('YYYY-MM-DD HH:mm:ss.SSS'),
          ...(params.resetDate
            ? {
                resetAt: dayjs(params.resetDate)
                  .utc()
                  .format('YYYY-MM-DD HH:mm:ss.SSS'),
              }
            : {}),
          eventType: EVENT_TYPE.pageView,
          timezone,
        },
      });
      const { data } = await result.json<RetentionQueryRow>();

      return normalizeRows(data ?? []);
    } catch (error) {
      logger.warn(
        `ClickHouse getWorkspaceWebsiteRetention failed, falling back to PostgreSQL: ${error}`
      );
      clickhouseHealthManager.forceHealthCheck().catch(() => {});
    }
  }

  const postgresRetentionColumns = Prisma.join(
    Array.from({ length: 30 }, (_, index) => {
      const day = index + 1;
      return Prisma.sql`
        case when cohorts.cohort_date + ${day}::integer < (current_timestamp at time zone ${timezone})::date
          then count(distinct activity.session_id) filter (where activity.activity_date = cohorts.cohort_date + ${day}::integer)::integer
        end ${Prisma.raw(`d${day}`)}`;
    })
  );
  const rows = await prisma.$queryRaw<RetentionQueryRow[]>`
    with cohorts as (
      select
        coalesce("distinctId", "sessionId") session_id,
        (min("createdAt") at time zone ${timezone})::date cohort_date
      from "WebsiteEvent"
      where "websiteId" = ${params.websiteId}
        ${
          params.resetDate
            ? Prisma.sql`and "createdAt" >= ${params.resetDate}::timestamptz`
            : Prisma.empty
        }
        and "createdAt" <= ${params.endDate}::timestamptz
        and "eventType" = ${EVENT_TYPE.pageView}
      group by coalesce("distinctId", "sessionId")
      having min("createdAt") between ${params.startDate}::timestamptz and ${params.endDate}::timestamptz
    ), activity as (
      select distinct
        coalesce("distinctId", "sessionId") session_id,
        ("createdAt" at time zone ${timezone})::date activity_date
      from "WebsiteEvent"
      where "websiteId" = ${params.websiteId}
        and "createdAt" >= ${params.startDate}::timestamptz
        and "createdAt" < least(
          ((((${params.endDate}::timestamptz at time zone ${timezone})::date + 31)::timestamp) at time zone ${timezone}),
          current_timestamp
        )
        and "eventType" = ${EVENT_TYPE.pageView}
    )
    select
      to_char(cohorts.cohort_date, 'YYYY-MM-DD') date,
      count(distinct cohorts.session_id)::integer "cohortSize",
      ${postgresRetentionColumns}
    from cohorts
    left join activity on activity.session_id = cohorts.session_id
    group by cohorts.cohort_date
    order by cohorts.cohort_date desc
  `;

  return normalizeRows(rows);
}

export async function getWorkspaceWebsiteStats(
  websiteId: string,
  filters: WebsiteQueryFilters
): Promise<any> {
  const { filterQuery, clickhouseFilter, joinSession, params } =
    await parseWebsiteFilters(websiteId, {
      ...filters,
    });

  // Prefer ClickHouse when enabled and healthy; translate filterQuery for CH; require no session join
  if (
    env.clickhouse.enable &&
    clickhouseHealthManager.isClickHouseHealthy() &&
    joinSession === Prisma.empty
  ) {
    try {
      const chFilter = clickhouseFilter.sql;

      const chQuery = `
        with filtered_events as (
          select
            sessionId,
            coalesce(distinctId, sessionId) as distinctId,
            createdAt
          from WebsiteEvent
          where websiteId = {websiteId:String}
            and createdAt between toDateTime({start:String}, 'UTC') and toDateTime({end:String}, 'UTC')
            and eventType = {eventType:UInt64}
            ${chFilter}
        ), stats as (
          select
            sessionId,
            toStartOfHour(createdAt) as bucket,
            count(*) as c,
            dateDiff('second', min(createdAt), max(createdAt)) as time
          from filtered_events
          group by sessionId, bucket
        )
        select
          sum(stats.c) as pageviews,
          (select uniqExact(distinctId) from filtered_events) as uniques,
          sum(if(stats.c = 1, 1, 0)) as bounces,
          sum(stats.time) as totaltime
        from stats
      `;

      const result = await clickhouse.query({
        query: chQuery,
        query_params: {
          websiteId: params.websiteId,
          start: dayjs(params.startDate).utc().format('YYYY-MM-DD HH:mm:ss'),
          end: dayjs(params.endDate).utc().format('YYYY-MM-DD HH:mm:ss'),
          eventType: params.eventType,
          ...clickhouseFilter.params,
        },
      });
      const json = await result.json<any>();
      const rows = (json?.data ?? []) as {
        pageviews: number;
        uniques: number;
        bounces: number;
        totaltime: number;
      }[];

      const row = rows?.[0] ?? {
        pageviews: 0,
        uniques: 0,
        bounces: 0,
        totaltime: 0,
      };

      // Keep the same shape as PostgreSQL: an array with one row
      return [
        {
          pageviews: Number(row.pageviews) || 0,
          uniques: Number(row.uniques) || 0,
          bounces: Number(row.bounces) || 0,
          totaltime: Number(row.totaltime) || 0,
        },
      ];
    } catch (error) {
      logger.warn(
        `ClickHouse getWorkspaceWebsiteStats failed, falling back to PostgreSQL: ${error}`
      );
      // Force health re-check; ignore error
      clickhouseHealthManager.forceHealthCheck().catch(() => {});
    }
  }

  // PostgreSQL fallback (or when extra filters are present)
  return prisma.$queryRaw`
    with filtered_events as (
      select
        "WebsiteEvent"."sessionId",
        coalesce("WebsiteEvent"."distinctId", "WebsiteEvent"."sessionId") as "distinctId",
        "WebsiteEvent"."createdAt"
      from "WebsiteEvent"
      join "Website"
        on "WebsiteEvent"."websiteId" = "Website"."id"
        ${joinSession}
      where "Website"."id" = ${params.websiteId}
        and "WebsiteEvent"."createdAt" between ${
          params.startDate
        }::timestamptz and ${params.endDate}::timestamptz
        and "eventType" = ${params.eventType}
        ${filterQuery}
    ), stats as (
      select
        "sessionId",
        ${getDateQuery('"createdAt"', 'hour')},
        count(*) as c,
        ${getTimestampIntervalQuery('"createdAt"')} as "time"
      from filtered_events
      group by 1, 2
    )
    select
      sum(stats.c) as "pageviews",
      (select count(distinct "distinctId") from filtered_events) as "uniques",
      sum(case when stats.c = 1 then 1 else 0 end) as "bounces",
      sum(stats.time) as "totaltime"
    from stats
  `;
}
