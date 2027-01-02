import { createId } from '@paralleldrive/cuid2';
import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { prisma } from '../../model/_client.js';
import { EVENT_TYPE } from '../../utils/const.js';

const mocks = vi.hoisted(() => {
  const endRequest = vi.fn();

  return {
    clickhouseQuery: vi.fn(),
    endRequest,
    forceClickhouseHealthCheck: vi.fn(async () => false),
    isClickhouseHealthy: vi.fn(() => false),
    jwtVerify: vi.fn(() => ({
      id: 'user-id',
      username: 'user',
      role: 'user',
    })),
    getWorkspaceUser: vi.fn(async () => ({ role: 'owner' })),
    promStartTimer: vi.fn(() => endRequest),
  };
});

vi.mock('../../middleware/auth.js', () => ({ jwtVerify: mocks.jwtVerify }));
vi.mock('../../model/auth.js', () => ({ authConfig: {} }));
vi.mock('../../model/user.js', () => ({ verifyUserApiKey: vi.fn() }));
vi.mock('../../model/workspace.js', () => ({
  getWorkspaceUser: mocks.getWorkspaceUser,
}));
vi.mock('../../utils/prometheus/client.js', () => ({
  promTrpcRequest: { startTimer: mocks.promStartTimer },
}));
vi.mock('../../clickhouse/index.js', () => ({
  clickhouse: {
    query: mocks.clickhouseQuery,
  },
}));
vi.mock('../../clickhouse/health.js', () => ({
  clickhouseHealthManager: {
    forceHealthCheck: mocks.forceClickhouseHealthCheck,
    isClickHouseHealthy: mocks.isClickhouseHealthy,
  },
}));

async function createCaller() {
  const { websiteRouter } = await import('./website.js');
  return websiteRouter.createCaller({
    token: 'jwt-token',
    timezone: 'utc',
    language: 'en',
    req: {} as any,
    origin: '',
  });
}

let workspaceId: string | undefined;

beforeEach(() => {
  vi.clearAllMocks();
  mocks.isClickhouseHealthy.mockReturnValue(false);
});
afterEach(async () => {
  if (workspaceId) {
    await prisma.workspace.delete({
      where: { id: workspaceId },
    });
    workspaceId = undefined;
  }

  vi.resetModules();
});

describe('websiteRouter.allOverview', () => {
  test('prefers ClickHouse visitor counts when ClickHouse is healthy', async () => {
    const workspace = await prisma.workspace.create({
      data: {
        name: 'ClickHouse Overview Workspace',
      },
    });
    workspaceId = workspace.id;
    const website = await prisma.website.create({
      data: {
        name: 'ClickHouse Overview Website',
        domain: 'clickhouse.example.com',
        workspaceId: workspace.id,
      },
    });

    mocks.isClickhouseHealthy.mockReturnValue(true);
    mocks.clickhouseQuery.mockResolvedValue({
      json: async () => ({
        data: [{ websiteId: website.id, visitorCount: '7' }],
      }),
    });

    const caller = await createCaller();
    const result = await caller.allOverview({ workspaceId: workspace.id });

    expect(result).toEqual({ [website.id]: 7 });
  });

  test('falls back to PostgreSQL when the ClickHouse query fails', async () => {
    const workspace = await prisma.workspace.create({
      data: {
        name: 'ClickHouse Fallback Workspace',
      },
    });
    workspaceId = workspace.id;
    const website = await prisma.website.create({
      data: {
        name: 'ClickHouse Fallback Website',
        domain: 'fallback.example.com',
        workspaceId: workspace.id,
      },
    });
    const session = await prisma.websiteSession.create({
      data: {
        id: randomUUID(),
        websiteId: website.id,
        hostname: 'fallback.example.com',
      },
    });
    await prisma.websiteEvent.create({
      data: {
        id: createId(),
        websiteId: website.id,
        sessionId: session.id,
        urlPath: '/recent-page',
        eventType: EVENT_TYPE.pageView,
        eventName: null,
      },
    });

    mocks.isClickhouseHealthy.mockReturnValue(true);
    mocks.clickhouseQuery.mockRejectedValue(
      new Error('ClickHouse unavailable')
    );

    const caller = await createCaller();
    const result = await caller.allOverview({ workspaceId: workspace.id });

    expect(result).toEqual({ [website.id]: 1 });
  });

  test('counts unique page-view visitors from the previous 24 hours', async () => {
    const workspace = await prisma.workspace.create({
      data: {
        name: 'PV Test Workspace',
      },
    });
    workspaceId = workspace.id;
    const website = await prisma.website.create({
      data: {
        name: 'PV Test Website',
        domain: 'example.com',
        workspaceId: workspace.id,
      },
    });
    const session = await prisma.websiteSession.create({
      data: {
        id: randomUUID(),
        websiteId: website.id,
        hostname: 'example.com',
      },
    });
    const secondSessionId = randomUUID();
    const customEventSessionId = randomUUID();
    const oldSessionId = randomUUID();
    await prisma.websiteSession.createMany({
      data: [secondSessionId, customEventSessionId, oldSessionId].map((id) => ({
        id,
        websiteId: website.id,
        hostname: 'example.com',
      })),
    });
    const now = Date.now();

    await prisma.websiteEvent.createMany({
      data: [
        {
          id: createId(),
          websiteId: website.id,
          sessionId: session.id,
          urlPath: '/recent-page',
          eventType: EVENT_TYPE.pageView,
          eventName: null,
          createdAt: new Date(now - 60 * 60 * 1000),
        },
        {
          id: createId(),
          websiteId: website.id,
          sessionId: session.id,
          urlPath: '/another-recent-page',
          eventType: EVENT_TYPE.pageView,
          eventName: null,
          createdAt: new Date(now - 30 * 60 * 1000),
        },
        {
          id: createId(),
          websiteId: website.id,
          sessionId: secondSessionId,
          urlPath: '/second-visitor-page',
          eventType: EVENT_TYPE.pageView,
          eventName: null,
          createdAt: new Date(now - 60 * 60 * 1000),
        },
        {
          id: createId(),
          websiteId: website.id,
          sessionId: customEventSessionId,
          urlPath: '/recent-custom',
          eventType: EVENT_TYPE.customEvent,
          eventName: 'click',
          createdAt: new Date(now - 60 * 60 * 1000),
        },
        {
          id: createId(),
          websiteId: website.id,
          sessionId: customEventSessionId,
          urlPath: '/recent-unnamed-custom',
          eventType: EVENT_TYPE.customEvent,
          eventName: null,
          createdAt: new Date(now - 60 * 60 * 1000),
        },
        {
          id: createId(),
          websiteId: website.id,
          sessionId: oldSessionId,
          urlPath: '/old-page',
          eventType: EVENT_TYPE.pageView,
          eventName: null,
          createdAt: new Date(now - 25 * 60 * 60 * 1000),
        },
      ],
    });

    const caller = await createCaller();
    const result = await caller.allOverview({ workspaceId: workspace.id });

    expect(result).toEqual({ [website.id]: 2 });
  });
});

describe('website event filters', () => {
  let websiteId: string;
  const range = {
    startAt: new Date('2026-07-01T00:00:00Z').valueOf(),
    endAt: new Date('2026-07-02T23:59:59.999Z').valueOf(),
    timezone: 'UTC',
    unit: 'day',
  };

  beforeEach(async () => {
    const workspace = await prisma.workspace.create({
      data: { name: 'Website Event Filter Workspace' },
    });
    workspaceId = workspace.id;
    const website = await prisma.website.create({
      data: {
        workspaceId,
        name: 'Website Event Filter Test',
        domain: 'events.example.com',
      },
    });
    websiteId = website.id;
    const sessionIds = [randomUUID(), randomUUID()];
    await prisma.websiteSession.createMany({
      data: sessionIds.map((id, index) => ({
        id,
        websiteId,
        browser: index === 0 ? 'Firefox' : 'Chrome',
        language: index === 0 ? 'es-ES' : 'en-US',
      })),
    });
    await prisma.websiteEvent.createMany({
      data: [
        ...[0, 1, 2, 3].map((index) => ({
          websiteId,
          sessionId: sessionIds[0],
          urlPath: '/',
          eventType: EVENT_TYPE.pageView,
          createdAt: new Date(`2026-07-01T08:0${index}:00Z`),
        })),
        ...[
          ['2026-07-01T12:00:00Z', 'signup', sessionIds[0]],
          ['2026-07-01T12:10:00Z', 'signup', sessionIds[0]],
          ['2026-07-02T12:00:00Z', 'signup', sessionIds[1]],
          ['2026-07-01T12:15:00Z', 'purchase', sessionIds[0]],
          ['2026-06-30T12:00:00Z', 'signup', sessionIds[0]],
          ['2026-07-03T12:00:00Z', 'signup', sessionIds[0]],
        ].map(([createdAt, eventName, sessionId]) => ({
          websiteId,
          sessionId,
          urlPath: '/checkout',
          eventType: EVENT_TYPE.customEvent,
          eventName,
          utmSource: 'newsletter',
          createdAt: new Date(createdAt),
        })),
      ],
    });
  });

  test('counts matching custom events and visitors in both comparison periods', async () => {
    const caller = await createCaller();
    const result = await caller.stats({
      workspaceId: workspaceId!,
      websiteId,
      ...range,
      event: 'signup',
    });

    expect(result).toEqual({
      pageviews: { value: 3, prev: 1 },
      uniques: { value: 2, prev: 1 },
      bounces: { value: 1, prev: 1 },
      totaltime: { value: 600, prev: 0 },
    });
  });

  test('returns event and visitor trends while applying language and UTM filters', async () => {
    const caller = await createCaller();
    const input = {
      workspaceId: workspaceId!,
      websiteId,
      ...range,
      event: 'signup',
    };

    const trends = await caller.pageviews(input);
    expect(
      [...trends.pageviews].sort((a, b) => a.x.localeCompare(b.x))
    ).toEqual([
      { x: '2026-07-01', y: BigInt(2) },
      { x: '2026-07-02', y: BigInt(1) },
    ]);
    expect([...trends.sessions].sort((a, b) => a.x.localeCompare(b.x))).toEqual(
      [
        { x: '2026-07-01', y: BigInt(1) },
        { x: '2026-07-02', y: BigInt(1) },
      ]
    );
    expect(
      await caller.pageviews({
        ...input,
        language: 'es-ES',
        utm_source: 'newsletter',
      })
    ).toEqual({
      pageviews: [{ x: '2026-07-01', y: BigInt(2) }],
      sessions: [{ x: '2026-07-01', y: BigInt(1) }],
    });
    expect(await caller.pageviews({ ...input, utm_source: 'other' })).toEqual({
      pageviews: [],
      sessions: [],
    });
  });

  test('reads updated OS versions from PostgreSQL even when ClickHouse is healthy', async () => {
    await prisma.websiteSession.updateMany({
      where: { websiteId, browser: 'Firefox' },
      data: { os: 'Windows 10', osVersion: '11' },
    });
    mocks.isClickhouseHealthy.mockReturnValue(true);
    const caller = await createCaller();
    expect(
      await caller.metrics({
        workspaceId: workspaceId!,
        websiteId,
        ...range,
        type: 'osVersion',
      })
    ).toEqual([{ x: 'Windows 11', y: 1 }]);
    expect(mocks.clickhouseQuery).not.toHaveBeenCalled();
  });

  test('uses matching custom events for page and visitor dimension metrics', async () => {
    const caller = await createCaller();
    const input = {
      workspaceId: workspaceId!,
      websiteId,
      ...range,
      event: 'signup',
    };

    expect(await caller.metrics({ ...input, type: 'url' })).toEqual([
      { x: '/checkout', y: 3 },
    ]);
    expect(
      await caller.metrics({ ...input, type: 'browser', language: 'es-ES' })
    ).toEqual([{ x: 'Firefox', y: 1 }]);
    expect(await caller.metrics({ ...input, type: 'event' })).toEqual([
      { x: 'signup', y: 3 },
    ]);
  });

  test('keeps page-view defaults and the unfiltered custom-event ranking', async () => {
    const caller = await createCaller();
    const input = { workspaceId: workspaceId!, websiteId, ...range };

    expect((await caller.stats(input)).pageviews).toEqual({
      value: 4,
      prev: 0,
    });
    expect(await caller.pageviews(input)).toEqual({
      pageviews: [{ x: '2026-07-01', y: BigInt(4) }],
      sessions: [{ x: '2026-07-01', y: BigInt(1) }],
    });
    expect(await caller.metrics({ ...input, type: 'url' })).toEqual([
      { x: '/', y: 4 },
    ]);
    expect(await caller.metrics({ ...input, type: 'browser' })).toEqual([
      { x: 'Firefox', y: 1 },
    ]);
    expect(await caller.metrics({ ...input, type: 'event' })).toEqual([
      { x: 'signup', y: 3 },
      { x: 'purchase', y: 1 },
    ]);
  });

  test('passes the custom event type and bound name to ClickHouse stats and metrics', async () => {
    const caller = await createCaller();
    const { env } = await import('../../utils/env.js');
    env.clickhouse.enable = true;
    mocks.isClickhouseHealthy.mockReturnValue(true);
    mocks.clickhouseQuery.mockResolvedValue({
      json: async () => ({ data: [] }),
    });
    const input = {
      workspaceId: workspaceId!,
      websiteId,
      ...range,
      event: "sign'up",
    };

    await caller.stats(input);
    await caller.metrics({ ...input, type: 'url' });
    await caller.metrics({ ...input, type: 'browser' });

    expect(mocks.clickhouseQuery).toHaveBeenCalledTimes(4);
    for (const [query] of mocks.clickhouseQuery.mock.calls) {
      expect(query.query_params).toMatchObject({
        eventType: 2,
        filter_0: "sign'up",
      });
      expect(query.query).toContain('eventType = {eventType:UInt64}');
      expect(query.query).toContain('eventName = {filter_0:String}');
      expect(query.query).not.toContain("sign'up");
    }
  });

  test('retains the event filter when ClickHouse falls back to PostgreSQL', async () => {
    const caller = await createCaller();
    const { env } = await import('../../utils/env.js');
    env.clickhouse.enable = true;
    mocks.isClickhouseHealthy.mockReturnValue(true);
    mocks.clickhouseQuery.mockRejectedValue(
      new Error('ClickHouse unavailable')
    );
    const input = {
      workspaceId: workspaceId!,
      websiteId,
      ...range,
      event: 'signup',
    };

    expect((await caller.stats(input)).pageviews).toEqual({
      value: 3,
      prev: 1,
    });
    expect(await caller.metrics({ ...input, type: 'url' })).toEqual([
      { x: '/checkout', y: 3 },
    ]);
    expect(
      await caller.metrics({ ...input, type: 'browser', language: 'es-ES' })
    ).toEqual([{ x: 'Firefox', y: 1 }]);
  });
});

describe('websiteRouter.retention', () => {
  test('rejects a website outside the authorized workspace', async () => {
    const workspace = await prisma.workspace.create({
      data: { name: 'Retention Authorized Workspace' },
    });
    workspaceId = workspace.id;
    const otherWorkspace = await prisma.workspace.create({
      data: { name: 'Retention Other Workspace' },
    });

    try {
      const website = await prisma.website.create({
        data: {
          name: 'Retention Other Website',
          domain: 'retention-other.example.com',
          workspaceId: otherWorkspace.id,
        },
      });
      const caller = await createCaller();

      await expect(
        caller.retention({
          workspaceId: workspace.id,
          websiteId: website.id,
          startAt: new Date('2026-07-01T00:00:00.000Z').valueOf(),
          endAt: new Date('2026-07-02T00:00:00.000Z').valueOf(),
          timezone: 'UTC',
        })
      ).rejects.toMatchObject({ code: 'NOT_FOUND' });
    } finally {
      await prisma.workspace.delete({ where: { id: otherWorkspace.id } });
    }
  });

  test('prefers ClickHouse and returns D0-D30 retention', async () => {
    const workspace = await prisma.workspace.create({
      data: { name: 'ClickHouse Retention Workspace' },
    });
    workspaceId = workspace.id;
    const website = await prisma.website.create({
      data: {
        name: 'ClickHouse Retention Website',
        domain: 'clickhouse-retention.example.com',
        workspaceId: workspace.id,
      },
    });
    const counts = Object.fromEntries(
      Array.from({ length: 30 }, (_, index) => [`d${index + 1}`, '0'])
    );
    counts.d1 = '1';
    counts.d30 = '1';

    mocks.isClickhouseHealthy.mockReturnValue(true);
    mocks.clickhouseQuery.mockResolvedValue({
      json: async () => ({
        data: [
          {
            date: '2026-07-01',
            cohortSize: '2',
            ...counts,
          },
        ],
      }),
    });

    const caller = await createCaller();
    const result = await caller.retention({
      workspaceId: workspace.id,
      websiteId: website.id,
      startAt: new Date('2026-07-01T00:00:00.000Z').valueOf(),
      endAt: new Date('2026-07-02T00:00:00.000Z').valueOf(),
      timezone: 'UTC',
    });

    expect(result).toEqual([
      {
        date: '2026-07-01',
        cohortSize: 2,
        retention: [2, 1, ...Array(28).fill(0), 1],
      },
    ]);
    expect(mocks.clickhouseQuery).toHaveBeenCalledOnce();
    const query = mocks.clickhouseQuery.mock.calls[0]?.[0];
    expect(query.query).toContain('{eventType:UInt8}');
    expect(query.query).toContain('toDateTime64');
    expect(query.query).toContain('d30');
    expect(query.query_params).toMatchObject({
      websiteId: website.id,
      eventType: EVENT_TYPE.pageView,
      timezone: 'UTC',
    });
  });

  test('falls back to PostgreSQL when the ClickHouse retention query fails', async () => {
    const workspace = await prisma.workspace.create({
      data: { name: 'Retention Fallback Workspace' },
    });
    workspaceId = workspace.id;
    const website = await prisma.website.create({
      data: {
        name: 'Retention Fallback Website',
        domain: 'retention-fallback.example.com',
        workspaceId: workspace.id,
      },
    });
    const sessionId = randomUUID();
    const cohortAt = new Date('2026-07-01T08:00:00.000Z');

    await prisma.websiteSession.create({
      data: { id: sessionId, websiteId: website.id },
    });
    await prisma.websiteEvent.create({
      data: {
        id: createId(),
        websiteId: website.id,
        sessionId,
        urlPath: '/',
        eventType: EVENT_TYPE.pageView,
        createdAt: cohortAt,
      },
    });
    mocks.isClickhouseHealthy.mockReturnValue(true);
    mocks.clickhouseQuery.mockRejectedValue(new Error('ClickHouse unavailable'));

    const caller = await createCaller();
    const result = await caller.retention({
      workspaceId: workspace.id,
      websiteId: website.id,
      startAt: new Date('2026-07-01T00:00:00.000Z').valueOf(),
      endAt: new Date('2026-07-02T00:00:00.000Z').valueOf(),
      timezone: 'UTC',
    });

    expect(result[0]).toMatchObject({
      date: '2026-07-01',
      cohortSize: 1,
    });
    expect(result[0]?.retention).toHaveLength(31);
    expect(mocks.forceClickhouseHealthCheck).toHaveBeenCalledOnce();
  });

  test('keeps retention null until the target day is complete', async () => {
    const workspace = await prisma.workspace.create({
      data: { name: 'Retention Maturity Workspace' },
    });
    workspaceId = workspace.id;
    const website = await prisma.website.create({
      data: {
        name: 'Retention Maturity Website',
        domain: 'retention-maturity.example.com',
        workspaceId: workspace.id,
      },
    });
    const now = new Date();
    const cohortStart = new Date(
      Date.UTC(
        now.getUTCFullYear(),
        now.getUTCMonth(),
        now.getUTCDate() - 1
      )
    );
    const cohortAt = new Date(cohortStart.valueOf() + 12 * 60 * 60 * 1000);
    const sessionId = randomUUID();

    await prisma.websiteSession.create({
      data: {
        id: sessionId,
        websiteId: website.id,
        hostname: website.domain,
        createdAt: cohortAt,
      },
    });
    await prisma.websiteEvent.create({
      data: {
        id: createId(),
        websiteId: website.id,
        sessionId,
        urlPath: '/',
        eventType: EVENT_TYPE.pageView,
        createdAt: cohortAt,
      },
    });

    const caller = await createCaller();
    const result = await caller.retention({
      workspaceId: workspace.id,
      websiteId: website.id,
      startAt: cohortStart.valueOf(),
      endAt: now.valueOf(),
      timezone: 'UTC',
    });

    expect(result).toHaveLength(1);
    expect(result[0]).toMatchObject({
      date: cohortStart.toISOString().slice(0, 10),
    });
    expect(result[0]?.retention[1]).toBeNull();
  });

  test('includes the full local day across DST in the D30 activity window', async () => {
    const workspace = await prisma.workspace.create({
      data: { name: 'Retention Window Workspace' },
    });
    workspaceId = workspace.id;
    const website = await prisma.website.create({
      data: {
        name: 'Retention Window Website',
        domain: 'retention-window.example.com',
        workspaceId: workspace.id,
      },
    });
    const cohortStart = new Date('2025-10-25T04:00:00.000Z');
    const cohortAt = new Date('2025-10-25T12:00:00.000Z');
    const queryEnd = new Date('2025-10-26T03:59:00.000Z');
    const day30At = new Date('2025-11-25T04:30:00.000Z');
    const sessionId = randomUUID();

    await prisma.websiteSession.create({
      data: {
        id: sessionId,
        websiteId: website.id,
        hostname: website.domain,
        createdAt: cohortAt,
      },
    });
    await prisma.websiteEvent.createMany({
      data: [cohortAt, day30At].map((createdAt, index) => ({
        id: createId(),
        websiteId: website.id,
        sessionId,
        urlPath: index === 0 ? '/' : '/day-thirty',
        eventType: EVENT_TYPE.pageView,
        createdAt,
      })),
    });

    const caller = await createCaller();
    const result = await caller.retention({
      workspaceId: workspace.id,
      websiteId: website.id,
      startAt: cohortStart.valueOf(),
      endAt: queryEnd.valueOf(),
      timezone: 'America/New_York',
    });

    expect(result).toHaveLength(1);
    expect(result[0]?.retention[30]).toBe(1);
  });

  test('uses the first page view date as the cohort date', async () => {
    const workspace = await prisma.workspace.create({
      data: { name: 'Retention First Page View Workspace' },
    });
    workspaceId = workspace.id;
    const website = await prisma.website.create({
      data: {
        name: 'Retention First Page View Website',
        domain: 'retention-first-page-view.example.com',
        workspaceId: workspace.id,
      },
    });
    const sessionId = randomUUID();

    await prisma.websiteSession.create({
      data: {
        id: sessionId,
        websiteId: website.id,
        hostname: website.domain,
        createdAt: new Date('2026-07-01T08:00:00.000Z'),
      },
    });
    await prisma.websiteEvent.createMany({
      data: [
        {
          id: createId(),
          websiteId: website.id,
          sessionId,
          urlPath: '/',
          eventType: EVENT_TYPE.customEvent,
          eventName: 'signup',
          createdAt: new Date('2026-07-01T08:00:00.000Z'),
        },
        {
          id: createId(),
          websiteId: website.id,
          sessionId,
          urlPath: '/first-page-view',
          eventType: EVENT_TYPE.pageView,
          createdAt: new Date('2026-07-02T08:00:00.000Z'),
        },
        {
          id: createId(),
          websiteId: website.id,
          sessionId,
          urlPath: '/day-one',
          eventType: EVENT_TYPE.pageView,
          createdAt: new Date('2026-07-03T08:00:00.000Z'),
        },
      ],
    });

    const caller = await createCaller();
    const result = await caller.retention({
      workspaceId: workspace.id,
      websiteId: website.id,
      startAt: new Date('2026-07-01T00:00:00.000Z').valueOf(),
      endAt: new Date('2026-07-04T00:00:00.000Z').valueOf(),
      timezone: 'UTC',
    });

    expect(result).toHaveLength(1);
    expect(result[0]).toMatchObject({
      date: '2026-07-02',
      cohortSize: 1,
    });
    expect(result[0]?.retention).toHaveLength(31);
    expect(result[0]?.retention[0]).toBe(1);
    expect(result[0]?.retention[1]).toBe(1);
    expect(result[0]?.retention[2]).toBe(0);
    expect(result[0]?.retention[30]).toBe(0);
  });

  test('starts visitor cohorts after the website reset date', async () => {
    const workspace = await prisma.workspace.create({
      data: { name: 'Retention Reset Workspace' },
    });
    workspaceId = workspace.id;
    const website = await prisma.website.create({
      data: {
        name: 'Retention Reset Website',
        domain: 'retention-reset.example.com',
        workspaceId: workspace.id,
        resetAt: new Date('2026-07-02T00:00:00.000Z'),
      },
    });
    const sessionId = randomUUID();

    await prisma.websiteSession.create({
      data: { id: sessionId, websiteId: website.id },
    });
    await prisma.websiteEvent.createMany({
      data: [
        ['2026-07-01T08:00:00.000Z', '/before-reset'],
        ['2026-07-03T08:00:00.000Z', '/after-reset'],
        ['2026-07-04T08:00:00.000Z', '/day-one'],
      ].map(([createdAt, urlPath]) => ({
        id: createId(),
        websiteId: website.id,
        sessionId,
        urlPath,
        eventType: EVENT_TYPE.pageView,
        createdAt: new Date(createdAt),
      })),
    });

    const caller = await createCaller();
    const result = await caller.retention({
      workspaceId: workspace.id,
      websiteId: website.id,
      startAt: new Date('2026-07-01T00:00:00.000Z').valueOf(),
      endAt: new Date('2026-07-05T00:00:00.000Z').valueOf(),
      timezone: 'UTC',
    });

    expect(result).toHaveLength(1);
    expect(result[0]).toMatchObject({
      date: '2026-07-03',
      cohortSize: 1,
    });
    expect(result[0]?.retention[1]).toBe(1);
  });

  test('returns page-view cohorts, repeat visits, and immature periods', async () => {
    const workspace = await prisma.workspace.create({
      data: { name: 'Retention Test Workspace' },
    });
    workspaceId = workspace.id;
    const website = await prisma.website.create({
      data: {
        name: 'Retention Test Website',
        domain: 'retention.example.com',
        workspaceId: workspace.id,
      },
    });
    const returnedSessionId = randomUUID();
    const newSessionId = randomUUID();
    const customOnlySessionId = randomUUID();
    const currentSessionId = randomUUID();
    const now = new Date();

    await prisma.websiteSession.createMany({
      data: [
        {
          id: returnedSessionId,
          websiteId: website.id,
          hostname: website.domain,
          createdAt: new Date('2026-07-01T08:00:00.000Z'),
        },
        {
          id: newSessionId,
          websiteId: website.id,
          hostname: website.domain,
          createdAt: new Date('2026-07-01T09:00:00.000Z'),
        },
        {
          id: customOnlySessionId,
          websiteId: website.id,
          hostname: website.domain,
          createdAt: new Date('2026-07-01T10:00:00.000Z'),
        },
        {
          id: currentSessionId,
          websiteId: website.id,
          hostname: website.domain,
          createdAt: now,
        },
      ],
    });
    await prisma.websiteEvent.createMany({
      data: [
        {
          id: createId(),
          websiteId: website.id,
          sessionId: returnedSessionId,
          urlPath: '/',
          eventType: EVENT_TYPE.pageView,
          createdAt: new Date('2026-07-01T08:00:00.000Z'),
        },
        {
          id: createId(),
          websiteId: website.id,
          sessionId: newSessionId,
          urlPath: '/',
          eventType: EVENT_TYPE.pageView,
          createdAt: new Date('2026-07-01T09:00:00.000Z'),
        },
        {
          id: createId(),
          websiteId: website.id,
          sessionId: returnedSessionId,
          urlPath: '/day-one',
          eventType: EVENT_TYPE.pageView,
          createdAt: new Date('2026-07-02T08:00:00.000Z'),
        },
        {
          id: createId(),
          websiteId: website.id,
          sessionId: returnedSessionId,
          urlPath: '/day-seven',
          eventType: EVENT_TYPE.pageView,
          createdAt: new Date('2026-07-08T08:00:00.000Z'),
        },
        {
          id: createId(),
          websiteId: website.id,
          sessionId: customOnlySessionId,
          urlPath: '/',
          eventType: EVENT_TYPE.customEvent,
          eventName: 'signup',
          createdAt: new Date('2026-07-01T10:00:00.000Z'),
        },
        {
          id: createId(),
          websiteId: website.id,
          sessionId: currentSessionId,
          urlPath: '/',
          eventType: EVENT_TYPE.pageView,
          createdAt: now,
        },
      ],
    });

    const caller = await createCaller();
    const result = await caller.retention({
      workspaceId: workspace.id,
      websiteId: website.id,
      startAt: new Date('2026-07-01T00:00:00.000Z').valueOf(),
      endAt: now.valueOf(),
      timezone: 'UTC',
    });

    expect(result).toHaveLength(2);
    expect(result[0]).toMatchObject({
      date: now.toISOString().slice(0, 10),
      cohortSize: 1,
    });
    expect(result[0]?.retention.slice(1)).toEqual(Array(30).fill(null));
    expect(result[1]).toMatchObject({ date: '2026-07-01', cohortSize: 2 });
    expect(result[1]?.retention[0]).toBe(2);
    expect(result[1]?.retention[1]).toBe(1);
    expect(result[1]?.retention[7]).toBe(1);
    expect(result[1]?.retention[30]).toBe(0);
  });
});

describe('websiteRouter.visitorMapHud', () => {
  test('syncs geo clusters, recent sessions, stats, and rhythm with the selected time range', async () => {
    const workspace = await prisma.workspace.create({
      data: { name: 'Visitor Map HUD Website Workspace' },
    });
    workspaceId = workspace.id;
    const website = await prisma.website.create({
      data: {
        name: 'Tianji Docs',
        domain: 'docs.example.com',
        workspaceId: workspace.id,
      },
    });

    const nowMs = Date.now();
    const liveAt = new Date(nowMs - 2 * 60 * 1000);
    const dayAt = new Date(nowMs - 6 * 60 * 60 * 1000);
    const weekAt = new Date(nowMs - 3 * 24 * 60 * 60 * 1000);

    const madridSessionId = randomUUID();
    const barcelonaSessionId = randomUUID();
    const bogotaSessionId = randomUUID();

    await prisma.websiteSession.createMany({
      data: [
        {
          id: madridSessionId,
          websiteId: website.id,
          hostname: website.domain,
          browser: 'Chrome',
          os: 'macOS',
          osVersion: '15.1',
          device: 'desktop',
          screen: '1920x1080',
          language: 'es-ES',
          ip: '88.14.92.11',
          country: 'ES',
          subdivision1: 'Madrid',
          city: 'Madrid',
          latitude: 40.4168,
          longitude: -3.7038,
          accuracyRadius: 10,
          createdAt: liveAt,
        },
        {
          id: barcelonaSessionId,
          websiteId: website.id,
          hostname: website.domain,
          browser: 'Safari',
          os: 'iOS',
          osVersion: '18.0',
          device: 'mobile',
          language: 'es-ES',
          ip: '88.14.95.22',
          country: 'ES',
          subdivision1: 'Catalonia',
          city: 'Barcelona',
          latitude: 41.3874,
          longitude: 2.1686,
          accuracyRadius: 20,
          createdAt: dayAt,
        },
        {
          id: bogotaSessionId,
          websiteId: website.id,
          hostname: website.domain,
          browser: 'Firefox',
          os: 'Linux',
          device: 'desktop',
          language: 'es-CO',
          ip: '181.50.10.9',
          country: 'CO',
          subdivision1: 'Bogota',
          city: 'Bogota',
          latitude: 4.711,
          longitude: -74.0721,
          accuracyRadius: 15,
          createdAt: weekAt,
        },
      ],
    });

    await prisma.websiteEvent.createMany({
      data: [
        {
          id: createId(),
          websiteId: website.id,
          sessionId: madridSessionId,
          urlPath: '/docs/inicio',
          referrerDomain: 'github.com',
          utmSource: 'readme',
          eventType: EVENT_TYPE.pageView,
          createdAt: liveAt,
        },
        {
          id: createId(),
          websiteId: website.id,
          sessionId: barcelonaSessionId,
          urlPath: '/docs/precios',
          referrerDomain: 'google.com',
          eventType: EVENT_TYPE.pageView,
          createdAt: dayAt,
        },
        {
          id: createId(),
          websiteId: website.id,
          sessionId: bogotaSessionId,
          urlPath: '/docs/guia',
          eventType: EVENT_TYPE.pageView,
          createdAt: weekAt,
        },
      ],
    });

    const caller = await createCaller();

    const liveHud = await caller.visitorMapHud({
      workspaceId: workspace.id,
      websiteId: website.id,
      range: 'live',
      timezone: 'UTC',
    });

    expect(liveHud.kind).toBe('website');
    expect(liveHud.title).toBe('docs.example.com');
    expect(liveHud.summary.online).toBe(1);
    expect(liveHud.summary.visitors).toBe(1);
    expect(liveHud.summary.events).toBe(1);
    expect(liveHud.nodes).toHaveLength(1);
    expect(liveHud.nodes[0]).toMatchObject({
      country: 'ES',
      city: 'Madrid',
      count: 1,
      online: 1,
      urlPath: '/docs/inicio',
    });
    expect(liveHud.recentSessions[0]?.nodeId).toBe(liveHud.nodes[0]?.id);
    expect(liveHud.rhythm).toHaveLength(30);
    expect(liveHud.breakdowns.countries[0]).toMatchObject({
      key: 'ES',
      count: 1,
      nodeId: liveHud.nodes[0]?.id,
    });
    expect(liveHud.breakdowns.secondary[0]).toMatchObject({
      key: '/docs/inicio',
      count: 1,
    });
    expect(liveHud.breakdowns.tertiary[0]).toMatchObject({
      key: 'Chrome',
      count: 1,
    });

    const dayHud = await caller.visitorMapHud({
      workspaceId: workspace.id,
      websiteId: website.id,
      range: '24h',
      timezone: 'UTC',
    });
    expect(dayHud.nodes).toHaveLength(2);
    expect(dayHud.summary.visitors).toBe(2);
    expect(dayHud.rhythm).toHaveLength(24);

    const weekHud = await caller.visitorMapHud({
      workspaceId: workspace.id,
      websiteId: website.id,
      range: '7d',
      timezone: 'UTC',
    });
    expect(weekHud.nodes).toHaveLength(3);
    expect(weekHud.summary.visitors).toBe(3);
    expect(weekHud.summary.countries).toBe(2);
    expect(weekHud.rhythm).toHaveLength(7);
  });

  test('picks the latest active session sample per cluster and includes returning or eventless sessions', async () => {
    const workspace = await prisma.workspace.create({
      data: { name: 'Visitor Map Cluster Sampling Workspace' },
    });
    workspaceId = workspace.id;
    const website = await prisma.website.create({
      data: {
        name: 'Tianji Portal',
        domain: 'portal.example.com',
        workspaceId: workspace.id,
      },
    });

    const nowMs = Date.now();
    const tenDaysAgo = new Date(nowMs - 10 * 24 * 60 * 60 * 1000);
    const twoDaysAgo = new Date(nowMs - 2 * 24 * 60 * 60 * 1000);
    const oneDayAgo = new Date(nowMs - 24 * 60 * 60 * 1000);
    const recentAt = new Date(nowMs - 2 * 60 * 1000);

    const returningSessionId = randomUUID();
    const newerClusterSessionId = randomUUID();
    const eventlessSessionId = randomUUID();

    await prisma.websiteSession.createMany({
      data: [
        {
          id: returningSessionId,
          websiteId: website.id,
          hostname: website.domain,
          browser: 'Chrome',
          os: 'macOS',
          device: 'desktop',
          country: 'ES',
          city: 'Madrid',
          latitude: 40.4168,
          longitude: -3.7038,
          createdAt: tenDaysAgo,
        },
        {
          id: newerClusterSessionId,
          websiteId: website.id,
          hostname: website.domain,
          browser: 'Safari',
          os: 'iOS',
          device: 'mobile',
          country: 'ES',
          city: 'Madrid',
          latitude: 40.4169,
          longitude: -3.7039,
          createdAt: twoDaysAgo,
        },
        {
          id: eventlessSessionId,
          websiteId: website.id,
          hostname: website.domain,
          browser: 'Firefox',
          os: 'Linux',
          device: 'desktop',
          country: 'MX',
          city: 'Monterrey',
          latitude: 25.6866,
          longitude: -100.3161,
          createdAt: oneDayAgo,
        },
      ],
    });

    await prisma.websiteEvent.createMany({
      data: [
        {
          id: createId(),
          websiteId: website.id,
          sessionId: returningSessionId,
          urlPath: '/es/vuelta',
          referrerDomain: 'news.example.es',
          utmSource: 'boletin',
          eventType: EVENT_TYPE.pageView,
          createdAt: recentAt,
        },
        {
          id: createId(),
          websiteId: website.id,
          sessionId: newerClusterSessionId,
          urlPath: '/es/anterior',
          eventType: EVENT_TYPE.pageView,
          createdAt: twoDaysAgo,
        },
      ],
    });

    const caller = await createCaller();
    const weekHud = await caller.visitorMapHud({
      workspaceId: workspace.id,
      websiteId: website.id,
      range: '7d',
      timezone: 'UTC',
    });

    expect(weekHud.nodes).toHaveLength(2);
    expect(weekHud.nodes[0]).toMatchObject({
      country: 'ES',
      city: 'Madrid',
      count: 2,
      online: 1,
      browser: 'Chrome',
      urlPath: '/es/vuelta',
      referrerDomain: 'news.example.es',
      utmSource: 'boletin',
    });
    expect(weekHud.nodes[1]).toMatchObject({
      country: 'MX',
      city: 'Monterrey',
      count: 1,
      online: 0,
      browser: 'Firefox',
      urlPath: null,
    });
    expect(weekHud.breakdowns.countries).toEqual([
      expect.objectContaining({ key: 'ES', count: 2 }),
    ]);
    expect(weekHud.breakdowns.tertiary).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ key: 'Chrome', count: 1 }),
        expect.objectContaining({ key: 'Safari', count: 1 }),
      ])
    );
  });

  test('rejects missing, deleted, and foreign websites', async () => {
    const workspace = await prisma.workspace.create({
      data: { name: 'Visitor Map Authorized Workspace' },
    });
    workspaceId = workspace.id;
    const otherWorkspace = await prisma.workspace.create({
      data: { name: 'Visitor Map Foreign Workspace' },
    });

    try {
      const foreignWebsite = await prisma.website.create({
        data: {
          name: 'Foreign Website',
          domain: 'foreign.example.com',
          workspaceId: otherWorkspace.id,
        },
      });
      const deletedWebsite = await prisma.website.create({
        data: {
          name: 'Deleted Website',
          domain: 'deleted.example.com',
          workspaceId: workspace.id,
          deletedAt: new Date(),
        },
      });
      const caller = await createCaller();

      for (const targetWebsiteId of [
        'missing-website',
        foreignWebsite.id,
        deletedWebsite.id,
      ]) {
        await expect(
          caller.visitorMapHud({
            workspaceId: workspace.id,
            websiteId: targetWebsiteId,
            range: 'live',
          })
        ).rejects.toMatchObject({ code: 'NOT_FOUND' });
      }
    } finally {
      await prisma.workspace.delete({ where: { id: otherWorkspace.id } });
    }
  });
});

describe('websiteRouter.workspaceOverview', () => {
  test('aggregates current and previous stats, timeline, sparklines, online counts, and resetAt in PostgreSQL', async () => {
    const workspace = await prisma.workspace.create({
      data: { name: 'Workspace Overview PG' },
    });
    workspaceId = workspace.id;
    const otherWorkspace = await prisma.workspace.create({
      data: { name: 'Workspace Overview Foreign' },
    });

    try {
      const now = new Date();
      const endAt = now.valueOf();
      const startAt = endAt - 3 * 60 * 60 * 1000;
      const resetAt = new Date(endAt - 2 * 60 * 60 * 1000);

      const siteA = await prisma.website.create({
        data: {
          name: 'Site Alpha',
          domain: 'alpha.example.com',
          workspaceId: workspace.id,
        },
      });
      const siteB = await prisma.website.create({
        data: {
          name: 'Site Beta',
          domain: 'beta.example.com',
          workspaceId: workspace.id,
          resetAt,
        },
      });
      const siteEmpty = await prisma.website.create({
        data: {
          name: 'Site Quiet',
          domain: 'quiet.example.com',
          workspaceId: workspace.id,
        },
      });
      const deletedSite = await prisma.website.create({
        data: {
          name: 'Site Deleted',
          domain: 'deleted.example.com',
          workspaceId: workspace.id,
          deletedAt: now,
        },
      });
      const foreignSite = await prisma.website.create({
        data: {
          name: 'Foreign Site',
          domain: 'foreign.example.com',
          workspaceId: otherWorkspace.id,
        },
      });

      const aSess1 = randomUUID();
      const aSess2 = randomUUID();
      const aPrevSess = randomUUID();
      const bSess1 = randomUUID();
      const deletedSess = randomUUID();
      const foreignSess = randomUUID();

      await prisma.websiteSession.createMany({
        data: [
          { id: aSess1, websiteId: siteA.id, hostname: 'alpha.example.com' },
          { id: aSess2, websiteId: siteA.id, hostname: 'alpha.example.com' },
          { id: aPrevSess, websiteId: siteA.id, hostname: 'alpha.example.com' },
          { id: bSess1, websiteId: siteB.id, hostname: 'beta.example.com' },
          {
            id: deletedSess,
            websiteId: deletedSite.id,
            hostname: 'deleted.example.com',
          },
          {
            id: foreignSess,
            websiteId: foreignSite.id,
            hostname: 'foreign.example.com',
          },
        ],
      });

      await prisma.websiteEvent.createMany({
        data: [
          // Site A current: 2 pageviews in same hour for aSess1 (non-bounce) + 1 pageview for aSess2 (bounce & online)
          {
            id: createId(),
            websiteId: siteA.id,
            sessionId: aSess1,
            urlPath: '/home',
            eventType: EVENT_TYPE.pageView,
            eventName: null,
            createdAt: new Date(endAt - 65 * 60 * 1000),
          },
          {
            id: createId(),
            websiteId: siteA.id,
            sessionId: aSess1,
            urlPath: '/pricing',
            eventType: EVENT_TYPE.pageView,
            eventName: null,
            createdAt: new Date(endAt - 64 * 60 * 1000),
          },
          {
            id: createId(),
            websiteId: siteA.id,
            sessionId: aSess2,
            urlPath: '/docs',
            eventType: EVENT_TYPE.pageView,
            eventName: null,
            createdAt: new Date(endAt - 60 * 1000),
          },
          // Custom event should not be counted in pageviews/visitors
          {
            id: createId(),
            websiteId: siteA.id,
            sessionId: aSess2,
            urlPath: '/docs',
            eventType: EVENT_TYPE.customEvent,
            eventName: 'signup',
            createdAt: new Date(endAt - 30 * 1000),
          },
          // Site A previous period: 1 pageview, 1 visitor, 1 bounce
          {
            id: createId(),
            websiteId: siteA.id,
            sessionId: aPrevSess,
            urlPath: '/home',
            eventType: EVENT_TYPE.pageView,
            eventName: null,
            createdAt: new Date(startAt - 60 * 60 * 1000),
          },
          // Site B: one event BEFORE resetAt (must be excluded), one AFTER resetAt
          {
            id: createId(),
            websiteId: siteB.id,
            sessionId: bSess1,
            urlPath: '/before-reset',
            eventType: EVENT_TYPE.pageView,
            eventName: null,
            createdAt: new Date(endAt - 150 * 60 * 1000),
          },
          {
            id: createId(),
            websiteId: siteB.id,
            sessionId: bSess1,
            urlPath: '/after-reset',
            eventType: EVENT_TYPE.pageView,
            eventName: null,
            createdAt: new Date(endAt - 2 * 60 * 1000),
          },
          // Deleted and foreign websites must be excluded
          {
            id: createId(),
            websiteId: deletedSite.id,
            sessionId: deletedSess,
            urlPath: '/deleted',
            eventType: EVENT_TYPE.pageView,
            eventName: null,
            createdAt: new Date(endAt - 60 * 1000),
          },
          {
            id: createId(),
            websiteId: foreignSite.id,
            sessionId: foreignSess,
            urlPath: '/foreign',
            eventType: EVENT_TYPE.pageView,
            eventName: null,
            createdAt: new Date(endAt - 60 * 1000),
          },
        ],
      });

      const caller = await createCaller();
      const result = await caller.workspaceOverview({
        workspaceId: workspace.id,
        startAt,
        endAt,
        unit: 'hour',
        timezone: 'UTC',
      });

      expect(result.summary).toEqual({
        pageviews: { value: 4, prev: 1 },
        visitors: { value: 3, prev: 1 },
        bounces: { value: 2, prev: 1 },
        onlineCount: 2,
        onlineWebsiteCount: 2,
        activeWebsiteCount: 2,
        totalWebsiteCount: 3,
      });

      expect(result.websites[siteA.id]).toMatchObject({
        pageviews: 3,
        prevPageviews: 1,
        visitors: 2,
        prevVisitors: 1,
        bounces: 1,
        onlineCount: 1,
      });
      expect(result.websites[siteB.id]).toMatchObject({
        pageviews: 1,
        prevPageviews: 0,
        visitors: 1,
        prevVisitors: 0,
        bounces: 1,
        onlineCount: 1,
      });
      expect(result.websites[siteEmpty.id]).toMatchObject({
        pageviews: 0,
        prevPageviews: 0,
        visitors: 0,
        prevVisitors: 0,
        bounces: 0,
        onlineCount: 0,
      });
      expect(result.websites[deletedSite.id]).toBeUndefined();
      expect(result.websites[foreignSite.id]).toBeUndefined();

      expect(result.timeline.length).toBeGreaterThanOrEqual(3);
      expect(
        result.timeline.reduce((sum, item) => sum + item.pageviews, 0)
      ).toBe(4);
      expect(result.websites[siteA.id].series).toHaveLength(
        result.timeline.length
      );
      expect(result.websites[siteEmpty.id].series).toEqual(
        new Array(result.timeline.length).fill(0)
      );
    } finally {
      await prisma.workspace.delete({ where: { id: otherWorkspace.id } });
    }
  });

  test('prefers ClickHouse when healthy and falls back to PostgreSQL on ClickHouse error', async () => {
    const workspace = await prisma.workspace.create({
      data: { name: 'Workspace Overview CH' },
    });
    workspaceId = workspace.id;
    const website = await prisma.website.create({
      data: {
        name: 'CH Site',
        domain: 'ch.example.com',
        workspaceId: workspace.id,
      },
    });
    const session = await prisma.websiteSession.create({
      data: {
        id: randomUUID(),
        websiteId: website.id,
        hostname: 'ch.example.com',
      },
    });
    const startAt = new Date('2026-07-01T00:00:00Z').valueOf();
    const endAt = new Date('2026-07-01T02:00:00Z').valueOf();
    await prisma.websiteEvent.create({
      data: {
        id: createId(),
        websiteId: website.id,
        sessionId: session.id,
        urlPath: '/pg-event',
        eventType: EVENT_TYPE.pageView,
        eventName: null,
        createdAt: new Date('2026-07-01T01:15:00Z'),
      },
    });

    mocks.isClickhouseHealthy.mockReturnValue(true);
    mocks.clickhouseQuery
      .mockResolvedValueOnce({
        json: async () => ({
          data: [
            { websiteId: website.id, pageviews: '12', visitors: '5', bounces: '2' },
          ],
        }),
      })
      .mockResolvedValueOnce({
        json: async () => ({
          data: [
            { websiteId: website.id, pageviews: '6', visitors: '3', bounces: '1' },
          ],
        }),
      })
      .mockResolvedValueOnce({
        json: async () => ({
          data: [
            {
              websiteId: website.id,
              date: '2026-07-01 01:00:00',
              pageviews: '12',
              visitors: '5',
            },
          ],
        }),
      });

    const caller = await createCaller();
    const chResult = await caller.workspaceOverview({
      workspaceId: workspace.id,
      startAt,
      endAt,
      unit: 'hour',
      timezone: 'UTC',
    });

    expect(chResult.summary.pageviews).toEqual({ value: 12, prev: 6 });
    expect(chResult.summary.visitors).toEqual({ value: 5, prev: 3 });
    expect(chResult.timeline).toEqual([
      { date: '2026-07-01 00:00:00', pageviews: 0, visitors: 0 },
      { date: '2026-07-01 01:00:00', pageviews: 12, visitors: 5 },
      { date: '2026-07-01 02:00:00', pageviews: 0, visitors: 0 },
    ]);
    expect(chResult.websites[website.id].series).toEqual([0, 5, 0]);

    // ClickHouse failure falls back cleanly to PostgreSQL
    mocks.clickhouseQuery.mockRejectedValue(new Error('CH unavailable'));
    const fallbackResult = await caller.workspaceOverview({
      workspaceId: workspace.id,
      startAt,
      endAt,
      unit: 'hour',
      timezone: 'UTC',
    });

    expect(mocks.forceClickhouseHealthCheck).toHaveBeenCalled();
    expect(fallbackResult.summary.pageviews).toEqual({ value: 1, prev: 0 });
    expect(fallbackResult.summary.visitors).toEqual({ value: 1, prev: 0 });
  });

  test('returns empty summary for workspace with no websites and rejects inverted range', async () => {
    const workspace = await prisma.workspace.create({
      data: { name: 'Workspace Overview Empty' },
    });
    workspaceId = workspace.id;
    const caller = await createCaller();

    const startAt = new Date('2026-07-01T00:00:00Z').valueOf();
    const endAt = new Date('2026-07-01T02:00:00Z').valueOf();

    const empty = await caller.workspaceOverview({
      workspaceId: workspace.id,
      startAt,
      endAt,
      unit: 'hour',
      timezone: 'UTC',
    });
    expect(empty.summary.totalWebsiteCount).toBe(0);
    expect(empty.websites).toEqual({});
    expect(empty.timeline).toHaveLength(3);

    await expect(
      caller.workspaceOverview({
        workspaceId: workspace.id,
        startAt: endAt,
        endAt: startAt,
      })
    ).rejects.toThrow();
  });
});
