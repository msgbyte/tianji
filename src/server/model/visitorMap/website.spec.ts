import { beforeEach, describe, expect, test, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  websiteFindUnique: vi.fn(),
  queryRaw: vi.fn(),
  clickhouseQuery: vi.fn(),
  isClickhouseHealthy: vi.fn(() => false),
  forceClickhouseHealthCheck: vi.fn(async () => false),
  loadWebsite: vi.fn(),
  loggerWarn: vi.fn(),
  loggerError: vi.fn(),
}));

vi.mock('../_client.js', () => ({
  prisma: {
    website: {
      findUnique: mocks.websiteFindUnique,
    },
    $queryRaw: mocks.queryRaw,
  },
}));

vi.mock('../../clickhouse/index.js', () => ({
  clickhouse: {
    query: mocks.clickhouseQuery,
  },
}));

vi.mock('../../clickhouse/health.js', () => ({
  clickhouseHealthManager: {
    isClickHouseHealthy: mocks.isClickhouseHealthy,
    forceHealthCheck: mocks.forceClickhouseHealthCheck,
  },
}));

vi.mock('../../utils/logger.js', () => ({
  logger: {
    info: vi.fn(),
    warn: mocks.loggerWarn,
    error: mocks.loggerError,
    debug: vi.fn(),
  },
}));

vi.mock('../../cache/index.js', () => ({
  buildQueryWithCache: (_name: string, fetchFn: (...args: any[]) => any) => ({
    get: (...args: any[]) => fetchFn(...args),
    del: vi.fn(),
    update: () => vi.fn(),
  }),
}));

function flattenRawQuery(callArgs: unknown[]): string {
  const first = callArgs[0];
  if (Array.isArray(first)) {
    return first.join('?');
  }
  if (first && typeof first === 'object') {
    const candidate = first as { strings?: readonly string[]; text?: string };
    if (Array.isArray(candidate.strings)) {
      return candidate.strings.join('?');
    }
    if (typeof candidate.text === 'string') {
      return candidate.text;
    }
  }
  return '';
}

describe('website visitorMapHud and ClickHouse query optimizations', () => {
  const workspaceId = 'ws-visitor-map';
  const websiteId = 'site-visitor-map';

  beforeEach(async () => {
    vi.clearAllMocks();
    const { env } = await import('../../utils/env.js');
    env.clickhouse.enable = true;
    mocks.isClickhouseHealthy.mockReturnValue(true);
    mocks.websiteFindUnique.mockResolvedValue({
      id: websiteId,
      workspaceId,
      name: 'Portal Hispanico',
      domain: 'portal.example.es',
      resetAt: null,
      deletedAt: null,
    });
  });

  test('routes 24h geoClusters, rhythm, sessionBreakdowns, stats, and pages to ClickHouse while keeping only online and recentSessions on PostgreSQL', async () => {
    const latestMs = Date.parse('2026-12-02T17:15:30.456Z');

    mocks.clickhouseQuery.mockImplementation(
      async ({ query }: { query: string }) => {
        if (query.includes('toUnixTimestamp64Milli(max(ws.activityAt))')) {
          return {
            json: async () => ({
              data: [
                {
                  latBucket: 40.42,
                  lngBucket: -3.7,
                  country: 'ES',
                  city: 'Madrid',
                  latitude: 40.4168,
                  longitude: -3.7038,
                  subdivision1: 'Madrid',
                  accuracyRadius: '15',
                  ip: '88.14.92.11',
                  browser: 'Chrome',
                  os: 'macOS',
                  osVersion: '',
                  device: 'desktop',
                  screen: '1920x1080',
                  language: 'es-ES',
                  urlPath: '/es/guia',
                  referrerDomain: '',
                  utmSource: 'boletin',
                  sessionCount: '12',
                  onlineCount: '2',
                  latestAtMs: String(latestMs),
                },
                {
                  latBucket: 19.43,
                  lngBucket: -99.13,
                  country: '\u0000\u0000',
                  city: '',
                  latitude: 19.4326,
                  longitude: -99.1332,
                  subdivision1: '',
                  accuracyRadius: '-1',
                  ip: '',
                  browser: '',
                  os: '',
                  osVersion: '',
                  device: '',
                  screen: '',
                  language: '',
                  urlPath: '',
                  referrerDomain: '',
                  utmSource: '',
                  sessionCount: '3',
                  onlineCount: '0',
                  latestAtMs: String(latestMs - 60_000),
                },
              ],
            }),
          };
        }

        if (query.includes('arrayJoin([')) {
          return {
            json: async () => ({
              data: [
                { dimension: 'country', x: 'ES', y: '12' },
                { dimension: 'country', x: '\u0000\u0000', y: '3' },
                { dimension: 'browser', x: 'Chrome', y: '9' },
                { dimension: 'browser', x: 'Safari', y: '6' },
              ],
            }),
          };
        }

        if (query.includes('toStartOfHour(toTimeZone(createdAt')) {
          return {
            json: async () => ({
              data: [{ date: '2026-12-03 01:00:00', count: '20' }],
            }),
          };
        }

        if (query.includes('as pageviews')) {
          return {
            json: async () => ({
              data: [{ pageviews: 42, uniques: 15, bounces: 3, totaltime: 900 }],
            }),
          };
        }

        if (query.includes('select urlPath as x')) {
          return {
            json: async () => ({
              data: [{ x: '/es/guia', y: '30' }],
            }),
          };
        }

        throw new Error(`Unexpected ClickHouse query: ${query}`);
      }
    );

    mocks.queryRaw.mockImplementation(async (...args: unknown[]) => {
      const sql = flattenRawQuery(args);
      if (sql.includes('count(distinct coalesce("distinctId", "sessionId"))')) {
        return [{ x: 2n }];
      }
      if (sql.includes('WITH recent_events AS')) {
        return [
          {
            id: 'evt-1',
            country: 'ES',
            subdivision1: 'Madrid',
            city: 'Madrid',
            longitude: -3.7038,
            latitude: 40.4168,
            accuracyRadius: 15,
            ip: '88.14.92.11',
            browser: 'Chrome',
            os: 'macOS',
            osVersion: '15.1',
            device: 'desktop',
            screen: '1920x1080',
            language: 'es-ES',
            urlPath: '/es/guia',
            referrerDomain: 'buscador.example.es',
            utmSource: 'boletin',
            createdAt: new Date(latestMs),
          },
        ];
      }
      throw new Error(`Unexpected PostgreSQL query for 24h ClickHouse mode: ${sql}`);
    });

    const { getWebsiteVisitorMapHud } = await import('./website.js');
    const result = await getWebsiteVisitorMapHud({
      workspaceId,
      websiteId,
      range: '24h',
      timezone: 'Asia/Shanghai',
    });

    // Only online (5m) and recentSessions (LIMIT 15) hit PostgreSQL
    expect(mocks.queryRaw).toHaveBeenCalledTimes(2);
    // stats + rhythm + geoClusters + sessionBreakdowns (single query) + pages
    expect(mocks.clickhouseQuery).toHaveBeenCalledTimes(5);

    const chQueries = mocks.clickhouseQuery.mock.calls.map(([arg]) =>
      String(arg.query)
    );
    const geoQuery = chQueries.find((q) =>
      q.includes('toUnixTimestamp64Milli(max(ws.activityAt))')
    );
    expect(geoQuery).toContain("replaceAll(toString(s.country), '\\0', '')");
    expect(geoQuery).toContain('WHERE websiteId = {websiteId:String}');

    const breakdownQuery = chQueries.find((q) => q.includes('arrayJoin(['));
    expect(breakdownQuery).toContain('tupleElement(pair, 1) AS dimension');
    expect(breakdownQuery).toContain(
      "replaceAll(toString(country), '\\0', '')"
    );
    expect(breakdownQuery).toContain('WHERE websiteId = {websiteId:String}');

    const rhythmQuery = chQueries.find((q) => q.includes('toTimeZone(createdAt'));
    expect(rhythmQuery).toContain(
      'toStartOfHour(toTimeZone(createdAt, {timezone:String}))'
    );
    expect(rhythmQuery).toContain('GROUP BY bucket');

    expect(result.summary).toMatchObject({
      online: 2,
      visitors: 15,
      events: 42,
      countries: 1,
      bounceRate: 20,
      avgDurationSec: 60,
    });
    expect(result.nodes).toHaveLength(2);
    expect(result.nodes[0]).toMatchObject({
      country: 'ES',
      city: 'Madrid',
      count: 12,
      online: 2,
      accuracyRadius: 15,
      osVersion: null,
      referrerDomain: null,
      urlPath: '/es/guia',
      utmSource: 'boletin',
      latestAt: '2026-12-02T17:15:30.456Z',
    });
    expect(result.nodes[1]).toMatchObject({
      country: null,
      city: null,
      accuracyRadius: null,
      browser: null,
      urlPath: null,
    });
    expect(result.breakdowns.countries).toEqual([
      {
        key: 'ES',
        label: 'ES',
        count: 12,
        nodeId: result.nodes[0]?.id,
      },
    ]);
    expect(result.breakdowns.tertiary).toEqual([
      { key: 'Chrome', label: 'Chrome', count: 9 },
      { key: 'Safari', label: 'Safari', count: 6 },
    ]);
    expect(result.breakdowns.secondary).toEqual([
      { key: '/es/guia', label: '/es/guia', count: 30 },
    ]);
  });

  test('keeps live range geoClusters, rhythm, and sessionBreakdowns on PostgreSQL for real-time freshness', async () => {
    mocks.clickhouseQuery.mockImplementation(
      async ({ query }: { query: string }) => {
        if (query.includes('as pageviews')) {
          return {
            json: async () => ({
              data: [{ pageviews: 2, uniques: 1, bounces: 0, totaltime: 10 }],
            }),
          };
        }
        if (query.includes('select urlPath as x')) {
          return {
            json: async () => ({
              data: [{ x: '/es/vivo', y: '2' }],
            }),
          };
        }
        throw new Error(`Unexpected live ClickHouse query: ${query}`);
      }
    );

    const executedPgSql: string[] = [];
    mocks.queryRaw.mockImplementation(async (...args: unknown[]) => {
      const sql = flattenRawQuery(args);
      executedPgSql.push(sql);
      if (sql.includes('count(distinct coalesce("distinctId", "sessionId"))')) {
        return [{ x: 1n }];
      }
      return [];
    });

    const { getWebsiteVisitorMapHud } = await import('./website.js');
    await getWebsiteVisitorMapHud({
      workspaceId,
      websiteId,
      range: 'live',
      timezone: 'UTC',
    });

    // Only stats and pages hit ClickHouse on live; rhythm, geoClusters, sessionBreakdowns stay on PG
    expect(mocks.clickhouseQuery).toHaveBeenCalledTimes(2);
    expect(mocks.queryRaw).toHaveBeenCalledTimes(5);

    const breakdownPgSql = executedPgSql.find((sql) =>
      sql.includes('session_visitors AS')
    );
    expect(breakdownPgSql).toBeDefined();
    expect(breakdownPgSql).toContain('WHERE s."websiteId" =');
    expect(breakdownPgSql).not.toContain('GROUPING SETS');

    const recentPgSql = executedPgSql.find((sql) =>
      sql.includes('WITH recent_events AS')
    );
    expect(recentPgSql).toBeDefined();
  });

  test('falls back to PostgreSQL when ClickHouse fails for geoClusters, rhythm, and sessionBreakdowns', async () => {
    mocks.clickhouseQuery.mockRejectedValue(
      new Error('ClickHouse timeout')
    );

    mocks.queryRaw.mockImplementation(async (...args: unknown[]) => {
      const sql = flattenRawQuery(args);
      if (sql.includes('count(distinct coalesce("distinctId", "sessionId"))')) {
        return [{ x: 1n }];
      }
      if (sql.includes('sum(stats.c) as "pageviews"')) {
        return [{ pageviews: 5n, uniques: 2n, bounces: 1n, totaltime: 40n }];
      }
      return [];
    });

    const { getWebsiteVisitorMapHud } = await import('./website.js');
    const result = await getWebsiteVisitorMapHud({
      workspaceId,
      websiteId,
      range: '24h',
      timezone: 'UTC',
    });

    expect(mocks.forceClickhouseHealthCheck).toHaveBeenCalled();
    expect(mocks.loggerWarn).toHaveBeenCalled();
    expect(result.summary.events).toBe(5);
    expect(result.summary.visitors).toBe(2);
  });

  test('coalesces concurrent identical visitorMapHud requests in flight', async () => {
    let resolveStats!: () => void;
    const statsGate = new Promise<void>((resolve) => {
      resolveStats = resolve;
    });

    mocks.clickhouseQuery.mockImplementation(
      async ({ query }: { query: string }) => {
        if (query.includes('as pageviews')) {
          await statsGate;
          return {
            json: async () => ({
              data: [{ pageviews: 10, uniques: 4, bounces: 1, totaltime: 120 }],
            }),
          };
        }
        return { json: async () => ({ data: [] }) };
      }
    );

    mocks.queryRaw.mockImplementation(async (...args: unknown[]) => {
      const sql = flattenRawQuery(args);
      if (sql.includes('count(distinct coalesce("distinctId", "sessionId"))')) {
        return [{ x: 1n }];
      }
      return [];
    });

    const { getWebsiteVisitorMapHud } = await import('./website.js');
    const p1 = getWebsiteVisitorMapHud({
      workspaceId,
      websiteId,
      range: '24h',
      timezone: 'Asia/Shanghai',
    });
    const p2 = getWebsiteVisitorMapHud({
      workspaceId,
      websiteId,
      range: '24h',
      timezone: 'Asia/Shanghai',
    });

    resolveStats();
    const [r1, r2] = await Promise.all([p1, p2]);

    expect(r1).toEqual(r2);
    expect(mocks.clickhouseQuery).toHaveBeenCalledTimes(5);
    expect(mocks.queryRaw).toHaveBeenCalledTimes(2);

    // Once settled, a subsequent request runs fresh rather than serving stale data
    await getWebsiteVisitorMapHud({
      workspaceId,
      websiteId,
      range: '24h',
      timezone: 'Asia/Shanghai',
    });
    expect(mocks.clickhouseQuery).toHaveBeenCalledTimes(10);
    expect(mocks.queryRaw).toHaveBeenCalledTimes(4);
  });

  test('qualifies WebsiteEvent columns and scopes WebsiteSession join in ClickHouse website metrics', async () => {
    mocks.clickhouseQuery.mockResolvedValue({
      json: async () => ({
        data: [
          { x: 'ES', y: '8' },
          { x: '\u0000\u0000', y: '2' },
        ],
      }),
    });

    const { getWebsitePageviewMetrics, getWebsiteSessionMetrics } =
      await import('../website/index.js');

    const filters = {
      startDate: new Date('2026-12-01T00:00:00.000Z'),
      endDate: new Date('2026-12-02T00:00:00.000Z'),
    };

    const countryMetrics = await getWebsiteSessionMetrics(
      websiteId,
      'country',
      filters
    );
    const pageMetricsWithCountryFilter = await getWebsitePageviewMetrics(
      websiteId,
      'urlPath',
      {
        ...filters,
        country: 'ES',
      }
    );

    expect(countryMetrics).toEqual([
      { x: 'ES', y: 8 },
      { x: '', y: 2 },
    ]);
    expect(pageMetricsWithCountryFilter).toHaveLength(2);
    expect(mocks.clickhouseQuery).toHaveBeenCalledTimes(2);

    for (const [call] of mocks.clickhouseQuery.mock.calls) {
      const sql = String(call.query);
      expect(sql).toContain('where WebsiteEvent.websiteId = {websiteId:String}');
      expect(sql).toContain('and WebsiteEvent.createdAt between');
      expect(sql).toContain('and WebsiteEvent.eventType = {eventType:UInt64}');
      expect(sql).toContain('FROM WebsiteSession');
      expect(sql).toContain("replaceAll(toString(country), '\\0', '')");
      expect(sql).toContain('WHERE websiteId = {websiteId:String}');
      expect(sql).toContain('AND id IN (');
      expect(sql).not.toContain('anyLast(osVersion)');
    }
  });

  test('falls back to UTC for invalid timezone strings in ClickHouse rhythm queries', async () => {
    mocks.clickhouseQuery.mockResolvedValue({
      json: async () => ({ data: [] }),
    });
    mocks.queryRaw.mockImplementation(async (...args: unknown[]) => {
      const sql = flattenRawQuery(args);
      if (sql.includes('count(distinct coalesce("distinctId", "sessionId"))')) {
        return [{ x: 0n }];
      }
      return [];
    });

    const { getWebsiteVisitorMapHud } = await import('./website.js');
    await getWebsiteVisitorMapHud({
      workspaceId,
      websiteId,
      range: '24h',
      timezone: 'Invalid/Timezone_Name',
    });

    const rhythmCall = mocks.clickhouseQuery.mock.calls.find(([arg]) =>
      String(arg.query).includes('toTimeZone(createdAt')
    );
    expect(rhythmCall?.[0]?.query_params?.timezone).toBe('UTC');
  });
});
