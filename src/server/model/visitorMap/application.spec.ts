import { beforeEach, describe, expect, test, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  applicationFindUnique: vi.fn(),
  applicationSessionFindMany: vi.fn(),
  queryRaw: vi.fn(),
  clickhouseQuery: vi.fn(),
  isClickhouseHealthy: vi.fn(() => false),
  forceClickhouseHealthCheck: vi.fn(async () => false),
  loggerWarn: vi.fn(),
  loggerError: vi.fn(),
}));

vi.mock('../_client.js', () => ({
  prisma: {
    application: {
      findUnique: mocks.applicationFindUnique,
    },
    applicationSession: {
      findMany: mocks.applicationSessionFindMany,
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

describe('application visitorMapHud and ClickHouse query optimizations', () => {
  const workspaceId = 'ws-app-visitor-map';
  const applicationId = 'app-visitor-map';

  beforeEach(async () => {
    vi.clearAllMocks();
    const { env } = await import('../../utils/env.js');
    env.clickhouse.enable = true;
    const { resetApplicationVisitorMapStateForTest } =
      await import('./application.js');
    resetApplicationVisitorMapStateForTest();
    mocks.isClickhouseHealthy.mockReturnValue(true);
    mocks.applicationFindUnique.mockResolvedValue({
      id: applicationId,
      name: 'App Hispanica',
    });
    mocks.applicationSessionFindMany.mockResolvedValue([]);
  });

  test('routes 7d totals, rhythm, geoClusters, sessionBreakdowns, and screens to ClickHouse while keeping only online, recentSessions, and cluster metadata hydration on PostgreSQL', async () => {
    const latestMs = Date.parse('2026-12-03T17:15:30.456Z');
    const sessionId1 = '11111111-1111-4111-8111-111111111111';
    const sessionId2 = '22222222-2222-4222-8222-222222222222';

    mocks.applicationSessionFindMany.mockResolvedValue([
      {
        id: sessionId1,
        version: '3.1.0',
        sdkVersion: '1.5.2',
        os: 'iOS',
        osVersion: '18.2',
        language: 'es-ES',
      },
    ]);

    mocks.clickhouseQuery.mockImplementation(
      async ({ query }: { query: string }) => {
        if (query.includes('uniqExact(sessionId) AS sessions')) {
          return {
            json: async () => ({
              data: [{ sessions: '15', events: '64' }],
            }),
          };
        }

        if (query.includes('toStartOfDay(toTimeZone(createdAt')) {
          return {
            json: async () => ({
              data: [{ date: '2026-12-03', count: '64' }],
            }),
          };
        }

        if (query.includes('toUnixTimestamp64Milli(max(ws.activityAt))')) {
          return {
            json: async () => ({
              data: [
                {
                  latBucket: 40.42,
                  lngBucket: -3.7,
                  country: 'ES',
                  city: 'Madrid',
                  latestSessionId: sessionId1,
                  latitude: 40.4168,
                  longitude: -3.7038,
                  subdivision1: 'Madrid',
                  accuracyRadius: '15',
                  ip: '88.14.92.11',
                  os: 'iOS',
                  osVersion: '',
                  language: 'es-ES',
                  screenName: 'PantallaInicio',
                  eventName: 'screen_view',
                  sessionCount: '12',
                  onlineCount: '2',
                  latestAtMs: String(latestMs),
                },
                {
                  latBucket: 19.43,
                  lngBucket: -99.13,
                  country: '\u0000\u0000',
                  city: '',
                  latestSessionId: sessionId2,
                  latitude: 19.4326,
                  longitude: -99.1332,
                  subdivision1: '',
                  accuracyRadius: '-1',
                  ip: '',
                  os: '',
                  osVersion: '',
                  language: '',
                  screenName: '',
                  eventName: '',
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
                { dimension: 'country', name: 'ES', count: '12' },
                { dimension: 'country', name: '\u0000\u0000', count: '3' },
                { dimension: 'version', name: '3.1.0', count: '10' },
                { dimension: 'version', name: '3.0.0', count: '5' },
                { dimension: 'os', name: 'iOS', count: '9' },
                { dimension: 'os', name: 'Android', count: '6' },
              ],
            }),
          };
        }

        if (query.includes("if(coalesce(screenName, '') != ''")) {
          return {
            json: async () => ({
              data: [
                { name: 'PantallaInicio', count: '40' },
                { name: 'AjustesPerfil', count: '24' },
              ],
            }),
          };
        }

        throw new Error(`Unexpected ClickHouse query: ${query}`);
      }
    );

    mocks.queryRaw.mockImplementation(async (...args: unknown[]) => {
      const sql = flattenRawQuery(args);
      if (
        sql.includes('SELECT COUNT(DISTINCT "sessionId") AS count') &&
        sql.includes('FROM "ApplicationEvent"')
      ) {
        return [{ count: 2n }];
      }
      if (sql.includes('WITH recent_events AS')) {
        return [
          {
            id: 'app-evt-1',
            country: 'ES',
            subdivision1: 'Madrid',
            city: 'Madrid',
            longitude: -3.7038,
            latitude: 40.4168,
            accuracyRadius: 15,
            ip: '88.14.92.11',
            os: 'iOS',
            osVersion: '18.2',
            version: '3.1.0',
            sdkVersion: '1.5.2',
            language: 'es-ES',
            screenName: 'PantallaInicio',
            eventName: 'screen_view',
            createdAt: new Date(latestMs),
          },
        ];
      }
      throw new Error(
        `Unexpected PostgreSQL query for 7d ClickHouse mode: ${sql}`
      );
    });

    const { getApplicationVisitorMapHud } = await import('./application.js');
    const result = await getApplicationVisitorMapHud({
      workspaceId,
      applicationId,
      range: '7d',
      timezone: 'Europe/Madrid',
    });

    // Only online (5m) and recentSessions (LIMIT 15) hit raw PostgreSQL
    expect(mocks.queryRaw).toHaveBeenCalledTimes(2);
    // Cluster metadata hydration looks up only the winning latestSessionIds
    expect(mocks.applicationSessionFindMany).toHaveBeenCalledTimes(1);
    expect(mocks.applicationSessionFindMany).toHaveBeenCalledWith({
      where: {
        applicationId,
        id: { in: [sessionId1, sessionId2] },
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
    // totals + rhythm + geoClusters + sessionBreakdowns + screens
    expect(mocks.clickhouseQuery).toHaveBeenCalledTimes(5);

    const chQueries = mocks.clickhouseQuery.mock.calls.map(([arg]) =>
      String(arg.query)
    );
    const geoQuery = chQueries.find((q) =>
      q.includes('toUnixTimestamp64Milli(max(ws.activityAt))')
    );
    expect(geoQuery).toContain("replaceAll(toString(s.country), '\\0', '')");
    expect(geoQuery).toContain('WHERE applicationId = {applicationId:String}');

    const breakdownQuery = chQueries.find((q) => q.includes('arrayJoin(['));
    expect(breakdownQuery).toContain('tupleElement(pair, 1) AS dimension');
    expect(breakdownQuery).toContain(
      "replaceAll(toString(country), '\\0', '')"
    );
    expect(breakdownQuery).toContain(
      'WHERE applicationId = {applicationId:String}'
    );

    const rhythmQuery = chQueries.find((q) => q.includes('toTimeZone(createdAt'));
    expect(rhythmQuery).toContain(
      'toStartOfDay(toTimeZone(createdAt, {timezone:String}))'
    );
    expect(rhythmQuery).toContain('GROUP BY bucket');

    expect(result.subtitle).toBe('Application · 3.1.0');
    expect(result.summary).toEqual({
      online: 2,
      visitors: 15,
      events: 64,
      countries: 1,
      bounceRate: null,
      avgDurationSec: null,
      topVersion: '3.1.0',
      topVersionPercent: 67,
      topOsShares: [
        { name: 'iOS', percent: 60 },
        { name: 'Android', percent: 40 },
      ],
    });
    expect(result.nodes).toHaveLength(2);
    expect(result.nodes[0]).toMatchObject({
      country: 'ES',
      city: 'Madrid',
      count: 12,
      online: 2,
      accuracyRadius: 15,
      os: 'iOS',
      osVersion: '18.2',
      version: '3.1.0',
      sdkVersion: '1.5.2',
      screenName: 'PantallaInicio',
      eventName: 'screen_view',
      latestAt: '2026-12-03T17:15:30.456Z',
    });
    expect(result.nodes[1]).toMatchObject({
      country: null,
      city: null,
      accuracyRadius: null,
      os: null,
      version: null,
      sdkVersion: null,
      screenName: null,
    });
    expect(result.breakdowns.countries).toEqual([
      {
        key: 'ES',
        label: 'ES',
        count: 12,
        nodeId: result.nodes[0]?.id,
      },
    ]);
    expect(result.breakdowns.secondary).toEqual([
      { key: 'PantallaInicio', label: 'PantallaInicio', count: 40 },
      { key: 'AjustesPerfil', label: 'AjustesPerfil', count: 24 },
    ]);
    expect(result.breakdowns.tertiary).toEqual([
      { key: '3.1.0', label: '3.1.0', count: 10 },
      { key: '3.0.0', label: '3.0.0', count: 5 },
    ]);
  });

  test('falls back cleanly when ClickHouse ApplicationSession lacks the version column without scanning ApplicationEvent on PostgreSQL', async () => {
    mocks.clickhouseQuery.mockImplementation(
      async ({ query }: { query: string }) => {
        if (query.includes('uniqExact(sessionId) AS sessions')) {
          return {
            json: async () => ({ data: [{ sessions: '8', events: '20' }] }),
          };
        }
        if (query.includes('toStartOfDay(toTimeZone(createdAt')) {
          return { json: async () => ({ data: [] }) };
        }
        if (query.includes('toUnixTimestamp64Milli(max(ws.activityAt))')) {
          return { json: async () => ({ data: [] }) };
        }
        if (query.includes("if(coalesce(screenName, '') != ''")) {
          return { json: async () => ({ data: [] }) };
        }
        if (query.includes("tuple('version', s.version)")) {
          throw new Error(
            "Code: 47. DB::Exception: Unknown expression or function identifier 'version' in scope (UNKNOWN_IDENTIFIER)"
          );
        }
        if (query.includes('arrayJoin([')) {
          return {
            json: async () => ({
              data: [
                { dimension: 'country', name: 'MX', count: '8' },
                { dimension: 'os', name: 'Android', count: '8' },
              ],
            }),
          };
        }
        throw new Error(`Unexpected ClickHouse query: ${query}`);
      }
    );

    const executedPgSql: string[] = [];
    mocks.queryRaw.mockImplementation(async (...args: unknown[]) => {
      const sql = flattenRawQuery(args);
      executedPgSql.push(sql);
      if (sql.includes('SELECT COUNT(DISTINCT "sessionId") AS count')) {
        return [{ count: 1n }];
      }
      if (sql.includes('WITH recent_events AS')) {
        return [];
      }
      if (
        sql.includes('FROM "ApplicationSession"') &&
        sql.includes('"version" AS name')
      ) {
        return [
          { name: '2.9.0', count: 6n },
          { name: '2.8.0', count: 2n },
        ];
      }
      throw new Error(`Unexpected PostgreSQL query: ${sql}`);
    });

    const { getApplicationVisitorMapHud } = await import('./application.js');
    const first = await getApplicationVisitorMapHud({
      workspaceId,
      applicationId,
      range: '7d',
      timezone: 'UTC',
    });

    // ClickHouse stays marked healthy when only the optional version column is missing
    expect(mocks.forceClickhouseHealthCheck).not.toHaveBeenCalled();
    expect(first.summary.countries).toBe(1);
    expect(first.summary.topVersion).toBe('2.9.0');
    expect(first.summary.topVersionPercent).toBe(75);
    expect(first.summary.topOsShares).toEqual([{ name: 'Android', percent: 100 }]);
    expect(first.breakdowns.tertiary).toEqual([
      { key: '2.9.0', label: '2.9.0', count: 6 },
      { key: '2.8.0', label: '2.8.0', count: 2 },
    ]);

    // Lightweight PG version fallback never joins or scans ApplicationEvent
    const versionPgSql = executedPgSql.find((sql) =>
      sql.includes('"version" AS name')
    );
    expect(versionPgSql).toBeDefined();
    expect(versionPgSql).not.toContain('"ApplicationEvent"');

    // Subsequent call skips retrying the missing ClickHouse version column during backoff
    const callsBeforeSecond = mocks.clickhouseQuery.mock.calls.length;
    await getApplicationVisitorMapHud({
      workspaceId,
      applicationId,
      range: '7d',
      timezone: 'UTC',
    });
    const secondRunQueries = mocks.clickhouseQuery.mock.calls
      .slice(callsBeforeSecond)
      .map(([arg]) => String(arg.query));
    expect(
      secondRunQueries.some((q) => q.includes("tuple('version', s.version)"))
    ).toBe(false);
    expect(secondRunQueries).toHaveLength(5);
  });

  test('keeps live range queries on PostgreSQL with optimized top_clusters, fenced recent_events, and active_event_sessions SQL', async () => {
    const executedPgSql: string[] = [];
    mocks.queryRaw.mockImplementation(async (...args: unknown[]) => {
      const sql = flattenRawQuery(args);
      executedPgSql.push(sql);
      if (sql.includes('SELECT COUNT(DISTINCT "sessionId") AS count')) {
        return [{ count: 1n }];
      }
      if (sql.includes('COUNT(DISTINCT "sessionId") AS sessions')) {
        return [{ sessions: 1n, events: 3n }];
      }
      return [];
    });

    const { getApplicationVisitorMapHud } = await import('./application.js');
    const result = await getApplicationVisitorMapHud({
      workspaceId,
      applicationId,
      range: 'live',
      timezone: 'UTC',
    });

    expect(mocks.clickhouseQuery).not.toHaveBeenCalled();
    expect(mocks.queryRaw).toHaveBeenCalledTimes(7);
    expect(result.summary.online).toBe(1);
    expect(result.summary.visitors).toBe(1);
    expect(result.summary.events).toBe(3);

    const geoPgSql = executedPgSql.find((sql) =>
      sql.includes('top_clusters AS')
    );
    expect(geoPgSql).toBeDefined();
    expect(geoPgSql).toContain('LEFT JOIN LATERAL');
    expect(geoPgSql).not.toContain('SELECT DISTINCT ON');

    const recentPgSql = executedPgSql.find((sql) =>
      sql.includes('WITH recent_events AS')
    );
    expect(recentPgSql).toBeDefined();

    const breakdownPgSql = executedPgSql.find((sql) =>
      sql.includes('WITH active_event_sessions AS')
    );
    expect(breakdownPgSql).toBeDefined();
    expect(breakdownPgSql).toContain('UNION ALL');
    expect(breakdownPgSql).toContain('NOT EXISTS');
  });

  test('falls back to PostgreSQL when ClickHouse fails and triggers a health check', async () => {
    mocks.clickhouseQuery.mockRejectedValue(new Error('ClickHouse timeout'));

    mocks.queryRaw.mockImplementation(async (...args: unknown[]) => {
      const sql = flattenRawQuery(args);
      if (sql.includes('SELECT COUNT(DISTINCT "sessionId") AS count')) {
        return [{ count: 1n }];
      }
      if (sql.includes('COUNT(DISTINCT "sessionId") AS sessions')) {
        return [{ sessions: 4n, events: 11n }];
      }
      return [];
    });

    const { getApplicationVisitorMapHud } = await import('./application.js');
    const result = await getApplicationVisitorMapHud({
      workspaceId,
      applicationId,
      range: '7d',
      timezone: 'UTC',
    });

    expect(mocks.forceClickhouseHealthCheck).toHaveBeenCalled();
    expect(mocks.loggerWarn).toHaveBeenCalled();
    expect(result.summary.visitors).toBe(4);
    expect(result.summary.events).toBe(11);
  });

  test('coalesces concurrent identical visitorMapHud requests in flight', async () => {
    let resolveTotals!: () => void;
    const totalsGate = new Promise<void>((resolve) => {
      resolveTotals = resolve;
    });

    mocks.clickhouseQuery.mockImplementation(
      async ({ query }: { query: string }) => {
        if (query.includes('uniqExact(sessionId) AS sessions')) {
          await totalsGate;
          return {
            json: async () => ({ data: [{ sessions: '6', events: '18' }] }),
          };
        }
        if (query.includes('arrayJoin([')) {
          return {
            json: async () => ({
              data: [{ dimension: 'version', name: '1.0.0', count: '6' }],
            }),
          };
        }
        return { json: async () => ({ data: [] }) };
      }
    );

    mocks.queryRaw.mockImplementation(async (...args: unknown[]) => {
      const sql = flattenRawQuery(args);
      if (sql.includes('SELECT COUNT(DISTINCT "sessionId") AS count')) {
        return [{ count: 2n }];
      }
      return [];
    });

    const { getApplicationVisitorMapHud } = await import('./application.js');
    const p1 = getApplicationVisitorMapHud({
      workspaceId,
      applicationId,
      range: '7d',
      timezone: 'America/Mexico_City',
    });
    const p2 = getApplicationVisitorMapHud({
      workspaceId,
      applicationId,
      range: '7d',
      timezone: 'America/Mexico_City',
    });

    resolveTotals();
    const [r1, r2] = await Promise.all([p1, p2]);

    expect(r1).toEqual(r2);
    expect(mocks.clickhouseQuery).toHaveBeenCalledTimes(5);
    expect(mocks.queryRaw).toHaveBeenCalledTimes(2);

    // Once settled, a subsequent request runs fresh rather than serving stale data
    await getApplicationVisitorMapHud({
      workspaceId,
      applicationId,
      range: '7d',
      timezone: 'America/Mexico_City',
    });
    expect(mocks.clickhouseQuery).toHaveBeenCalledTimes(10);
    expect(mocks.queryRaw).toHaveBeenCalledTimes(4);
  });

  test('falls back to UTC for invalid timezone strings in ClickHouse rhythm queries', async () => {
    mocks.clickhouseQuery.mockImplementation(
      async ({ query }: { query: string }) => {
        if (query.includes('arrayJoin([')) {
          return {
            json: async () => ({
              data: [{ dimension: 'version', name: '1.0.0', count: '1' }],
            }),
          };
        }
        return { json: async () => ({ data: [] }) };
      }
    );
    mocks.queryRaw.mockImplementation(async (...args: unknown[]) => {
      const sql = flattenRawQuery(args);
      if (sql.includes('SELECT COUNT(DISTINCT "sessionId") AS count')) {
        return [{ count: 0n }];
      }
      return [];
    });

    const { getApplicationVisitorMapHud } = await import('./application.js');
    await getApplicationVisitorMapHud({
      workspaceId,
      applicationId,
      range: '7d',
      timezone: 'Invalid/Timezone_Name',
    });

    const rhythmCall = mocks.clickhouseQuery.mock.calls.find(([arg]) =>
      String(arg.query).includes('toTimeZone(createdAt')
    );
    expect(rhythmCall?.[0]?.query_params?.timezone).toBe('UTC');
  });

  test('routes long-window getApplicationGeoStats to ClickHouse and keeps short windows on PostgreSQL', async () => {
    const endAt = Date.parse('2026-12-03T12:00:00.000Z');
    const weekStartAt = endAt - 7 * 24 * 60 * 60 * 1000;
    const shortStartAt = endAt - 30 * 60 * 1000;

    mocks.clickhouseQuery.mockResolvedValue({
      json: async () => ({
        data: [{ longitude: -3.7038, latitude: 40.4168, count: '9' }],
      }),
    });
    mocks.queryRaw.mockResolvedValue([
      { longitude: -99.1332, latitude: 19.4326, count: 2n },
    ]);

    const { getApplicationGeoStats } = await import('./application.js');

    const weekStats = await getApplicationGeoStats({
      workspaceId,
      applicationId,
      startAt: weekStartAt,
      endAt,
    });
    expect(weekStats).toEqual([
      { longitude: -3.7038, latitude: 40.4168, count: 9 },
    ]);
    expect(mocks.clickhouseQuery).toHaveBeenCalledTimes(1);
    expect(mocks.queryRaw).not.toHaveBeenCalled();

    const shortStats = await getApplicationGeoStats({
      workspaceId,
      applicationId,
      startAt: shortStartAt,
      endAt,
    });
    expect(shortStats).toEqual([
      { longitude: -99.1332, latitude: 19.4326, count: 2 },
    ]);
    expect(mocks.clickhouseQuery).toHaveBeenCalledTimes(1);
    expect(mocks.queryRaw).toHaveBeenCalledTimes(1);
  });
});
