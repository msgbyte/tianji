import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

const mocks = vi.hoisted(() => {
  const mysqlPools: any[] = [];
  const pgPools: any[] = [];
  const pgClients: any[] = [];
  const mysqlConnections: any[] = [];
  const dnsLookup = vi.fn(async () => [{ address: '93.184.216.34', family: 4 }]);

  const createMysqlPool = vi.fn((config: any) => {
    const pool = {
      config,
      end: vi.fn(async () => {}),
      query: vi.fn(),
    };
    mysqlPools.push(pool);
    return pool;
  });

  const createMysqlConnection = vi.fn(async (config: any) => {
    const conn = {
      config,
      query: vi.fn(async () => [[{ 1: 1 }], []]),
      end: vi.fn(async () => {}),
    };
    mysqlConnections.push(conn);
    return conn;
  });

  class PgPool {
    end = vi.fn(async () => {});
    query = vi.fn();

    constructor(public config: any) {
      pgPools.push(this);
    }
  }

  class PgClient {
    connect = vi.fn(async () => {});
    query = vi.fn(async () => ({ rows: [{ '?column?': 1 }] }));
    end = vi.fn(async () => {});

    constructor(public config: any) {
      pgClients.push(this);
    }
  }

  return {
    mysqlPools,
    pgPools,
    pgClients,
    mysqlConnections,
    dnsLookup,
    createMysqlPool,
    createMysqlConnection,
    PgPool,
    PgClient,
  };
});

vi.mock('node:dns/promises', () => ({
  default: {
    lookup: mocks.dnsLookup,
  },
  lookup: mocks.dnsLookup,
}));

vi.mock('mysql2/promise', () => ({
  createPool: mocks.createMysqlPool,
  createConnection: mocks.createMysqlConnection,
}));

vi.mock('pg', () => ({
  default: {
    Pool: mocks.PgPool,
    Client: mocks.PgClient,
  },
  Pool: mocks.PgPool,
  Client: mocks.PgClient,
}));

vi.mock('../../_client.js', () => ({
  prisma: {},
}));

vi.mock('../../workspace/config.js', () => ({
  getWorkspaceConfig: vi.fn(),
}));

vi.mock('../../../utils/env.js', () => ({
  env: {
    insights: {
      warehouse: {
        url: undefined,
        applicationsJson: undefined,
      },
    },
  },
}));

async function importUtils() {
  vi.resetModules();
  return (await import('./utils.js')) as any;
}

function mockMysqlTables(pool: any, tableName: string, ddl: string) {
  pool.query
    .mockResolvedValueOnce([
      [{ Tables_in_db: tableName }],
      [{ name: 'Tables_in_db' }],
    ])
    .mockResolvedValueOnce([[{ Table: tableName, 'Create Table': ddl }], []]);
}

beforeEach(() => {
  vi.unstubAllEnvs();
  mocks.dnsLookup.mockResolvedValue([{ address: '93.184.216.34', family: 4 }]);
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
  vi.clearAllMocks();
  mocks.mysqlPools.length = 0;
  mocks.pgPools.length = 0;
  mocks.pgClients.length = 0;
  mocks.mysqlConnections.length = 0;
});

describe('warehouse connection lifecycle', () => {
  test('closes and removes a cached mysql pool for a URL', async () => {
    const utils = await importUtils();
    const url = 'mysql://user:pass@db.example.com:3306/db';

    const first = utils.getWarehouseConnection(url, 'mysql');
    const second = utils.getWarehouseConnection(url, 'mysql');
    expect(second.pool).toBe(first.pool);

    await utils.disposeWarehouseConnection(url);

    expect(first.pool.end).toHaveBeenCalledTimes(1);
    const third = utils.getWarehouseConnection(url, 'mysql');
    expect(third.pool).not.toBe(first.pool);
  });

  test('closes and removes a cached postgresql pool for a URL', async () => {
    const utils = await importUtils();
    const url = 'postgresql://user:pass@db.example.com:5432/db?schema=analytics';

    const first = utils.getWarehouseConnection(url, 'postgresql');
    const second = utils.getWarehouseConnection(url, 'postgresql');
    expect(second.pool).toBe(first.pool);

    await utils.disposeWarehouseConnection(url);

    expect(first.pool.end).toHaveBeenCalledTimes(1);
    const third = utils.getWarehouseConnection(url, 'postgresql');
    expect(third.pool).not.toBe(first.pool);
  });

  test('clears cached table metadata for one URL', async () => {
    const utils = await importUtils();
    const url = 'mysql://user:pass@db.example.com:3306/db';
    const pool = utils.getWarehouseConnection(url, 'mysql').pool;
    mockMysqlTables(pool, 'events', 'CREATE TABLE events');

    await expect(utils.getWarehouseTables(url, 'mysql')).resolves.toEqual([
      { tableName: 'events', ddl: 'CREATE TABLE events' },
    ]);
    await utils.getWarehouseTables(url, 'mysql');
    expect(pool.query).toHaveBeenCalledTimes(2);

    utils.clearWarehouseTablesCache(url);
    mockMysqlTables(pool, 'events_v2', 'CREATE TABLE events_v2');

    await expect(utils.getWarehouseTables(url, 'mysql')).resolves.toEqual([
      { tableName: 'events_v2', ddl: 'CREATE TABLE events_v2' },
    ]);
    expect(pool.query).toHaveBeenCalledTimes(4);
  });

  test('disposing a URL also clears its cached table metadata', async () => {
    const utils = await importUtils();
    const url = 'mysql://user:pass@db.example.com:3306/db';
    const firstPool = utils.getWarehouseConnection(url, 'mysql').pool;
    mockMysqlTables(firstPool, 'events', 'CREATE TABLE events');

    await utils.getWarehouseTables(url, 'mysql');
    await utils.disposeWarehouseConnection(url);

    const secondPool = utils.getWarehouseConnection(url, 'mysql').pool;
    mockMysqlTables(secondPool, 'events_v2', 'CREATE TABLE events_v2');

    await expect(utils.getWarehouseTables(url, 'mysql')).resolves.toEqual([
      { tableName: 'events_v2', ddl: 'CREATE TABLE events_v2' },
    ]);
    expect(firstPool.end).toHaveBeenCalledTimes(1);
    expect(secondPool).not.toBe(firstPool);
  });

  test('constructs allowlisted MySQL and PostgreSQL configs without passing raw URI strings', async () => {
    const utils = await importUtils();
    const mysqlUrl =
      'mysql://user:p%40ss@db.example.com:3307/analytics?charset=utf8mb4&ssl=%7B%22rejectUnauthorized%22%3Afalse%7D';
    utils.getWarehouseConnection(mysqlUrl, 'mysql');

    expect(mocks.createMysqlPool).toHaveBeenCalledWith(
      expect.objectContaining({
        host: 'db.example.com',
        port: 3307,
        user: 'user',
        password: 'p@ss',
        database: 'analytics',
        charset: 'utf8mb4',
        ssl: { rejectUnauthorized: false },
        multipleStatements: false,
        flags: ['-MULTI_STATEMENTS', '-LOCAL_FILES'],
        connectTimeout: 10000,
        stream: expect.any(Function),
      })
    );
    expect(mocks.createMysqlPool.mock.calls[0][0]).not.toHaveProperty('uri');

    const pgUrl =
      'postgresql://pguser:pg%23pass@pg.example.com:5433/warehouse?schema=metrics&sslmode=verify-full';
    utils.getWarehouseConnection(pgUrl, 'postgresql');

    expect(mocks.pgPools[0].config).toEqual(
      expect.objectContaining({
        host: 'pg.example.com',
        port: 5433,
        user: 'pguser',
        password: 'pg#pass',
        database: 'warehouse',
        ssl: { rejectUnauthorized: true },
        options: '-c search_path=metrics,public',
        connectionTimeoutMillis: 10000,
        stream: expect.any(Function),
      })
    );
    expect(mocks.pgPools[0].config).not.toHaveProperty('connectionString');
  });

  test('validates warehouse identifiers and rejects dangerous characters', async () => {
    const utils = await importUtils();

    expect(utils.quoteWarehouseIdentifier('events').sql).toBe('"events"');
    expect(utils.quoteWarehouseIdentifierPath('events', 'user_id').sql).toBe(
      '"events"."user_id"'
    );
    expect(utils.quoteMysqlIdentifierText('events')).toBe('`events`');

    for (const bad of ['', 'a"b', 'a`b', 'a?b', 'a\nb', 'a\0b']) {
      expect(() => utils.quoteWarehouseIdentifier(bad)).toThrow(
        'Invalid warehouse identifier'
      );
      expect(() => utils.quoteMysqlIdentifierText(bad)).toThrow(
        'Invalid warehouse identifier'
      );
    }

    expect(
      utils.extractSchemaFromUrl(
        'postgresql://user:pass@db.example.com:5432/db?schema=analytics'
      )
    ).toBe('analytics');
    expect(
      utils.extractSchemaFromUrl(
        'postgresql://user:pass@db.example.com:5432/db?schema=public%20-c%20bad'
      )
    ).toBe('public');
  });
});

describe('warehouse SSRF and URI hardening', () => {
  test.each([
    'postgresql://tianji:tianji@172.18.0.3:5432/tianji',
    'postgresql://tianji:tianji@postgres:5432/tianji',
    'postgresql://user:pass@127.0.0.1:5432/db',
    'postgresql://user:pass@localhost:5432/db',
    'postgresql://user:pass@[::1]:5432/db',
    'postgresql://user:pass@[::ffff:127.0.0.1]:5432/db',
    'postgresql://user:pass@10.0.0.5:5432/db',
    'postgresql://user:pass@169.254.169.254:5432/db',
    'postgresql://user:pass@pg.default.svc:5432/db',
    'postgresql://user:pass@pg.default.svc.cluster.local:5432/db',
    'postgresql://user:pass@pg.internal:5432/db',
    'mysql://user:pass@127.0.0.1:3306/db',
    'mysql://user:pass@192.168.1.10:3306/db',
    'mysql://user:pass@localhost:3306/db',
  ])('blocks private, loopback, metadata, and cluster host: %s', async (url) => {
    const utils = await importUtils();

    expect(() => utils.getWarehouseConnection(url)).toThrow(
      /public IP address/i
    );
    await expect(utils.pingWarehouse(url)).rejects.toThrow(
      /public IP address/i
    );
    expect(mocks.pgClients).toHaveLength(0);
    expect(mocks.mysqlConnections).toHaveLength(0);
  });

  test('allows private hosts only when ALLOW_PRIVATE_NETWORK_REQUESTS=true, while still blocking metadata IPs', async () => {
    vi.stubEnv('ALLOW_PRIVATE_NETWORK_REQUESTS', 'true');
    const utils = await importUtils();

    const privatePg = 'postgresql://user:pass@10.0.0.8:5432/db';
    expect(utils.parseWarehouseConnectionConfig(privatePg)).toMatchObject({
      driver: 'postgresql',
      host: '10.0.0.8',
      port: 5432,
    });

    expect(() =>
      utils.parseWarehouseConnectionConfig(
        'postgresql://user:pass@169.254.169.254:5432/db'
      )
    ).toThrow(/public IP address/i);
    expect(() =>
      utils.parseWarehouseConnectionConfig(
        'postgresql://user:pass@100.100.100.200:5432/db'
      )
    ).toThrow(/public IP address/i);
  });

  test.each([
    'postgresql://user:pass@db.example.com:5432/db?sslcert=/etc/passwd&sslmode=verify-full',
    'postgresql://user:pass@db.example.com:5432/db?sslkey=/etc/passwd',
    'postgresql://user:pass@db.example.com:5432/db?sslrootcert=/etc/passwd',
    'postgresql://user:pass@db.example.com:5432/db?options=-c%20session_preload_libraries=/tmp/x.so',
    'postgresql://user:pass@db.example.com:5432/db?host=/var/run/postgresql',
    'postgresql://user:pass@db.example.com:5432/db?hostaddr=127.0.0.1',
    'postgresql://user:pass@db.example.com:5432/db?passfile=/etc/passwd',
    'mysql://user:pass@db.example.com:3306/db?flags=MULTI_STATEMENTS',
    'mysql://user:pass@db.example.com:3306/db?multipleStatements=true',
    'mysql://user:pass@db.example.com:3306/db?socketPath=/var/run/docker.sock',
    'mysql://user:pass@db.example.com:3306/db?localInfile=true',
    'mysql://user:pass@db.example.com:3306/db?ssl=%7B%22ca%22%3A%22/etc/passwd%22%7D',
    'http://db.example.com:5432/db',
  ])('rejects dangerous warehouse connection URI parameter or protocol: %s', async (url) => {
    const utils = await importUtils();

    expect(() => utils.getWarehouseConnection(url)).toThrow();
    await expect(utils.pingWarehouse(url)).rejects.toThrow();
    expect(mocks.pgClients).toHaveLength(0);
    expect(mocks.mysqlConnections).toHaveLength(0);
  });

  test('blocks pingWarehouse when a public hostname resolves to a private IP via DNS', async () => {
    mocks.dnsLookup.mockResolvedValueOnce([
      { address: '172.18.0.3', family: 4 },
    ]);
    const utils = await importUtils();

    await expect(
      utils.pingWarehouse(
        'postgresql://user:pass@rebind.example.com:5432/db',
        'postgresql'
      )
    ).rejects.toThrow(/public IP address/i);
    expect(mocks.pgClients).toHaveLength(0);
  });

  test('passes allowlisted config without raw connectionString during pingWarehouse', async () => {
    const utils = await importUtils();

    await expect(
      utils.pingWarehouse(
        'postgresql://user:pass@pg.example.com:5432/db?schema=analytics&sslmode=require',
        'postgresql'
      )
    ).resolves.toBe(true);
    expect(mocks.pgClients).toHaveLength(1);
    expect(mocks.pgClients[0].config).toEqual(
      expect.objectContaining({
        host: 'pg.example.com',
        port: 5432,
        database: 'db',
        ssl: { rejectUnauthorized: true },
        options: '-c search_path=analytics,public',
        stream: expect.any(Function),
      })
    );
    expect(mocks.pgClients[0].config).not.toHaveProperty('connectionString');

    await expect(
      utils.pingWarehouse(
        'mysql://user:pass@mysql.example.com:3306/db',
        'mysql'
      )
    ).resolves.toBe(true);
    expect(mocks.mysqlConnections).toHaveLength(1);
    expect(mocks.mysqlConnections[0].config).toEqual(
      expect.objectContaining({
        host: 'mysql.example.com',
        port: 3306,
        database: 'db',
        multipleStatements: false,
        flags: ['-MULTI_STATEMENTS', '-LOCAL_FILES'],
        stream: expect.any(Function),
      })
    );
    expect(mocks.mysqlConnections[0].config).not.toHaveProperty('uri');
  });

  test('strips flags, socketPath, and multipleStatements in sanitizeMysqlConnectionUri', async () => {
    const utils = await importUtils();
    expect(
      utils.sanitizeMysqlConnectionUri(
        'mysql://user:pass@db.example.com:3306/db?flags=MULTI_STATEMENTS&multipleStatements=true&socketPath=/tmp/s.sock&charset=utf8mb4'
      )
    ).toBe('mysql://user:pass@db.example.com:3306/db?charset=utf8mb4');
  });

  test('SafeWarehousePgSocket rejects Unix socket connect calls', async () => {
    const utils = await importUtils();
    const { pool } = utils.getWarehouseConnection(
      'postgresql://user:pass@pg.example.com:5432/db',
      'postgresql'
    );
    const socket = pool.config.stream();

    const error = await new Promise<Error>((resolve) => {
      socket.once('error', resolve);
      socket.connect('/var/run/postgresql/.s.PGSQL.5432');
    });

    expect(error.message).toMatch(/Unix domain sockets are not allowed/i);
  });

  test('preserves PostgreSQL SSL verification semantics, default schema pooler compatibility, MySQL Amazon RDS SSL, unencoded timezone, and public svc subdomains', async () => {
    const utils = await importUtils();

    // Public hostname containing '.svc.' as a subdomain is allowed (only trailing .svc / .cluster.local is blocked)
    expect(
      utils.parseWarehouseConnectionConfig(
        'postgresql://user:pass@db.svc.company.com:5432/analytics?sslmode=require'
      )
    ).toMatchObject({
      host: 'db.svc.company.com',
      ssl: { rejectUnauthorized: true },
    });

    // uselibpqcompat=true with sslmode=require or sslmode=no-verify opts into rejectUnauthorized=false
    expect(
      utils.parseWarehouseConnectionConfig(
        'postgresql://user:pass@pg.example.com:5432/db?sslmode=require&uselibpqcompat=true'
      )
    ).toMatchObject({
      ssl: { rejectUnauthorized: false },
    });
    expect(
      utils.parseWarehouseConnectionConfig(
        'postgresql://user:pass@pg.example.com:5432/db?sslmode=no-verify'
      )
    ).toMatchObject({
      ssl: { rejectUnauthorized: false },
    });

    // Default schema=public omits startup options so PgBouncer / Supabase / Neon poolers accept the connection
    utils.getWarehouseConnection(
      'postgresql://user:pass@pg-default.example.com:5432/db',
      'postgresql'
    );
    expect(mocks.pgPools[0].config).not.toHaveProperty('options');

    // MySQL built-in 'Amazon RDS' SSL profile and unencoded '+08:00' timezone are preserved
    utils.getWarehouseConnection(
      'mysql://user:pass@rds.example.com:3306/db?ssl=Amazon%20RDS&timezone=+08:00',
      'mysql'
    );
    expect(mocks.createMysqlPool).toHaveBeenCalledWith(
      expect.objectContaining({
        host: 'rds.example.com',
        ssl: 'Amazon RDS',
        timezone: '+08:00',
      })
    );
  });

  test('destroys timed-out MySQL connections and broken connections on ROLLBACK failure instead of returning them to the pool', async () => {
    const utils = await importUtils();

    // 1. MySQL query inactivity timeout -> destroy immediately without waiting on ROLLBACK or releasing
    const timeoutErr = Object.assign(new Error('Query inactivity timeout'), {
      code: 'PROTOCOL_SEQUENCE_TIMEOUT',
    });
    const mysqlTimeoutQuery = vi.fn(async (arg: any) => {
      if (typeof arg === 'object' && arg?.sql === 'SELECT SLEEP(60)') {
        throw timeoutErr;
      }
      return [[], []];
    });
    const mysqlTimeoutDestroy = vi.fn();
    const mysqlTimeoutRelease = vi.fn();
    await expect(
      utils.executeWarehouseReadOnlyQuery(
        {
          driver: 'mysql',
          pool: {
            getConnection: vi.fn(async () => ({
              query: mysqlTimeoutQuery,
              destroy: mysqlTimeoutDestroy,
              release: mysqlTimeoutRelease,
            })),
          } as any,
        },
        'SELECT SLEEP(60)',
        { timeoutMs: 500 }
      )
    ).rejects.toThrow('Query inactivity timeout');
    expect(mysqlTimeoutQuery).toHaveBeenCalledTimes(2); // START TRANSACTION + SELECT only (no ROLLBACK)
    expect(mysqlTimeoutDestroy).toHaveBeenCalledTimes(1);
    expect(mysqlTimeoutRelease).not.toHaveBeenCalled();

    // 2. MySQL ROLLBACK failure -> destroy instead of release
    const mysqlRollbackFailQuery = vi.fn(async (arg: any) => {
      if (typeof arg === 'object' && arg?.sql === 'ROLLBACK') {
        throw new Error('rollback timeout');
      }
      return [[{ ok: 1 }], [{ name: 'ok', type: 3 }]];
    });
    const mysqlRollbackDestroy = vi.fn();
    const mysqlRollbackRelease = vi.fn();
    const res = await utils.executeWarehouseReadOnlyQuery(
      {
        driver: 'mysql',
        pool: {
          getConnection: vi.fn(async () => ({
            query: mysqlRollbackFailQuery,
            destroy: mysqlRollbackDestroy,
            release: mysqlRollbackRelease,
          })),
        } as any,
      },
      'SELECT 1 AS ok'
    );
    expect(res.rows).toEqual([{ ok: 1 }]);
    expect(mysqlRollbackDestroy).toHaveBeenCalledTimes(1);
    expect(mysqlRollbackRelease).not.toHaveBeenCalled();

    // 3. PostgreSQL ROLLBACK failure -> release(true) to discard broken client
    const pgRollbackFailQuery = vi.fn(async (arg: any) => {
      if (arg === 'ROLLBACK') {
        throw new Error('connection terminated');
      }
      return { rows: [{ ok: 1 }], fields: [{ name: 'ok', dataTypeID: 23 }] };
    });
    const pgRelease = vi.fn();
    await utils.executeWarehouseReadOnlyQuery(
      {
        driver: 'postgresql',
        pool: {
          connect: vi.fn(async () => ({
            query: pgRollbackFailQuery,
            release: pgRelease,
          })),
        } as any,
      },
      'SELECT 1 AS ok'
    );
    expect(pgRelease).toHaveBeenCalledWith(true);
  });
});
