import { createId } from '@paralleldrive/cuid2';
import { beforeEach, describe, expect, test, vi } from 'vitest';

const mocks = vi.hoisted(() => {
  const endRequest = vi.fn();

  return {
    endRequest,
    jwtVerify: vi.fn(() => ({
      id: 'user-id',
      username: 'user',
      role: 'user',
    })),
    getWorkspaceUser: vi.fn(async () => ({ role: 'owner' })),
    promStartTimer: vi.fn(() => endRequest),
    pingWarehouse: vi.fn(async () => true),
    disposeWarehouseConnection: vi.fn(async () => {}),
    clearWarehouseTablesCache: vi.fn(),
    getWarehouseConnection: vi.fn(),
    upsertWarehouseTable: vi.fn(async () => ({
      created: 0,
      updated: 0,
      deleted: 0,
    })),
    prisma: {
      workspaceAuditLog: {
        create: vi.fn(),
      },
      warehouseDatabase: {
        findFirst: vi.fn(),
        update: vi.fn(),
        create: vi.fn(),
        delete: vi.fn(),
      },
      warehouseDatabaseTable: {
        update: vi.fn(),
        create: vi.fn(),
        delete: vi.fn(),
      },
    },
  };
});

vi.mock('@auth/express', () => ({
  getSession: async () => ({ user: { id: 'user-id', name: 'User' } }),
}));

vi.mock('../../../middleware/auth.js', () => ({
  jwtVerify: mocks.jwtVerify,
}));

vi.mock('../../../model/auth.js', () => ({
  authConfig: {},
}));

vi.mock('../../../model/user.js', () => ({
  verifyUserApiKey: vi.fn(),
}));

vi.mock('../../../model/workspace.js', () => ({
  getWorkspaceUser: mocks.getWorkspaceUser,
}));

vi.mock('../../../utils/prometheus/client.js', () => ({
  promTrpcRequest: {
    startTimer: mocks.promStartTimer,
  },
}));

vi.mock('../../../model/_client.js', () => ({
  prisma: mocks.prisma,
}));

vi.mock('../../../model/insights/warehouse/connections.js', () => ({
  upsertWarehouseTable: mocks.upsertWarehouseTable,
}));

vi.mock('../../../model/insights/warehouse/utils.js', async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import('../../../model/insights/warehouse/utils.js')
    >();
  return {
    ...actual,
    pingWarehouse: mocks.pingWarehouse,
    disposeWarehouseConnection: mocks.disposeWarehouseConnection,
    clearWarehouseTablesCache: mocks.clearWarehouseTablesCache,
    getWarehouseConnection: mocks.getWarehouseConnection,
    getMysqlFieldType: vi.fn(() => 'varchar'),
    getPostgresqlFieldType: vi.fn(() => 'TEXT'),
    extractSchemaFromUrl: vi.fn(() => 'public'),
  };
});

function database(overrides: Partial<any> = {}) {
  return {
    id: 'database-id',
    workspaceId: createId(),
    name: 'Warehouse',
    description: '',
    connectionUri: 'mysql://new',
    dbDriver: 'mysql',
    createdAt: new Date('2026-01-01T00:00:00.000Z'),
    updatedAt: new Date('2026-01-01T00:00:00.000Z'),
    ...overrides,
  };
}

function databaseTable(overrides: Partial<any> = {}) {
  return {
    id: 'table-id',
    workspaceId: createId(),
    databaseId: 'database-id',
    name: 'customers',
    description: '',
    ddl: '',
    prompt: '',
    createdAt: new Date('2026-01-01T00:00:00.000Z'),
    updatedAt: new Date('2026-01-01T00:00:00.000Z'),
    ...overrides,
  };
}

function matchesTenant(where: any, item: { id: string; workspaceId: string }) {
  return (
    where.id === item.id &&
    (where.workspaceId === undefined || where.workspaceId === item.workspaceId)
  );
}

const { warehouseRouter } = await import('./warehouse.js');

async function createCaller(token = '') {
  return warehouseRouter.createCaller({
    token,
    timezone: 'utc',
    language: 'en',
    req: {
      method: 'POST',
      baseUrl: '/trpc',
      protocol: 'https',
      headers: {
        host: 'dashboard.example',
        origin: 'https://dashboard.example',
        referer: 'https://dashboard.example/insights/warehouse/db/query',
        'sec-fetch-site': 'same-origin',
      },
    } as any,
    origin: '',
  });
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe('warehouse database router lifecycle', () => {
  test('disposes the previous connection when updating to a new connection URI', async () => {
    const workspaceId = createId();
    const oldUri = 'mysql://old';
    const newUri = 'mysql://new';
    mocks.prisma.warehouseDatabase.findFirst.mockResolvedValue(
      database({ workspaceId, connectionUri: oldUri })
    );
    mocks.prisma.warehouseDatabase.update.mockResolvedValue(
      database({ workspaceId, connectionUri: newUri })
    );
    const caller = await createCaller();

    const res = await caller.database.upsert({
      workspaceId,
      id: 'database-id',
      name: 'Warehouse',
      connectionUri: newUri,
      dbDriver: 'mysql',
    });

    expect(res).not.toHaveProperty('connectionUri');
    expect(mocks.pingWarehouse).toHaveBeenCalledWith(newUri, 'mysql');
    expect(mocks.disposeWarehouseConnection).toHaveBeenCalledWith(oldUri);
    expect(mocks.clearWarehouseTablesCache).toHaveBeenCalledWith(newUri);
    expect(mocks.upsertWarehouseTable).toHaveBeenCalledWith(
      'database-id',
      newUri
    );
  });

  test('does not expose connectionUri when creating a database', async () => {
    const workspaceId = createId();
    const uri = 'mysql://secret-user:secret-pass@db.example.com:3306/analytics';
    mocks.prisma.warehouseDatabase.create.mockResolvedValue(
      database({ workspaceId, connectionUri: uri })
    );
    const caller = await createCaller();

    const res = await caller.database.upsert({
      workspaceId,
      name: 'Warehouse',
      connectionUri: uri,
      dbDriver: 'mysql',
    });

    expect(res).not.toHaveProperty('connectionUri');
    expect(mocks.prisma.warehouseDatabase.create).toHaveBeenCalledWith(
      expect.objectContaining({
        select: expect.not.objectContaining({ connectionUri: true }),
      })
    );
  });

  test('does not dispose the current connection when updating metadata only', async () => {
    const workspaceId = createId();
    const oldUri = 'mysql://old';
    mocks.prisma.warehouseDatabase.findFirst.mockResolvedValue(
      database({ workspaceId, connectionUri: oldUri })
    );
    mocks.prisma.warehouseDatabase.update.mockResolvedValue(
      database({ workspaceId, connectionUri: oldUri, name: 'Renamed' })
    );
    const caller = await createCaller();

    const res = await caller.database.upsert({
      workspaceId,
      id: 'database-id',
      name: 'Renamed',
      description: '',
    });

    expect(res).not.toHaveProperty('connectionUri');
    expect(mocks.disposeWarehouseConnection).not.toHaveBeenCalled();
    expect(mocks.clearWarehouseTablesCache).not.toHaveBeenCalled();
    expect(mocks.upsertWarehouseTable).not.toHaveBeenCalled();
  });

  test('disposes the deleted database connection URI without leaking connectionUri', async () => {
    const workspaceId = createId();
    const oldUri = 'mysql://old';
    mocks.prisma.warehouseDatabase.delete.mockResolvedValue(
      database({ workspaceId, connectionUri: oldUri })
    );
    const caller = await createCaller();

    const res = await caller.database.delete({
      workspaceId,
      id: 'database-id',
    });

    expect(res).not.toHaveProperty('connectionUri');
    expect(mocks.disposeWarehouseConnection).toHaveBeenCalledWith(oldUri);
  });
});

describe('warehouse database authorization', () => {
  test('syncs a database that belongs to the current workspace', async () => {
    const workspaceId = createId();
    const currentDatabase = database({ workspaceId });
    mocks.prisma.warehouseDatabase.findFirst.mockImplementation(
      async ({ where }: any) =>
        matchesTenant(where, currentDatabase) ? currentDatabase : null
    );
    const caller = await createCaller();

    const result = await caller.database.sync({
      workspaceId,
      id: currentDatabase.id,
    });

    expect(result).toEqual({ created: 0, updated: 0, deleted: 0 });
  });

  test('rejects syncing a database that belongs to another workspace', async () => {
    const attackerWorkspaceId = createId();
    const victimDatabase = database({ workspaceId: createId() });
    mocks.prisma.warehouseDatabase.findFirst.mockImplementation(
      async ({ where }: any) =>
        matchesTenant(where, victimDatabase) ? victimDatabase : null
    );
    const caller = await createCaller();

    await expect(
      caller.database.sync({
        workspaceId: attackerWorkspaceId,
        id: victimDatabase.id,
      })
    ).rejects.toThrow('Warehouse database not found');
  });

  test('rejects updating another workspace database before pinging its new URI', async () => {
    const attackerWorkspaceId = createId();
    const victimDatabase = database({ workspaceId: createId() });
    mocks.prisma.warehouseDatabase.findFirst.mockImplementation(
      async ({ where }: any) =>
        matchesTenant(where, victimDatabase) ? victimDatabase : null
    );
    mocks.prisma.warehouseDatabase.update.mockResolvedValue(victimDatabase);
    const caller = await createCaller();

    await expect(
      caller.database.upsert({
        workspaceId: attackerWorkspaceId,
        id: victimDatabase.id,
        name: 'Hijacked',
        connectionUri: 'mysql://attacker-controlled',
      })
    ).rejects.toThrow('Warehouse database not found');
    expect(mocks.pingWarehouse).not.toHaveBeenCalled();
  });

  test('rejects deleting a database that belongs to another workspace', async () => {
    const attackerWorkspaceId = createId();
    const victimDatabase = database({ workspaceId: createId() });
    mocks.prisma.warehouseDatabase.delete.mockImplementation(
      async ({ where }: any) => {
        if (matchesTenant(where, victimDatabase)) {
          return victimDatabase;
        }
        throw new Error('Record not found');
      }
    );
    const caller = await createCaller();

    await expect(
      caller.database.delete({
        workspaceId: attackerWorkspaceId,
        id: victimDatabase.id,
      })
    ).rejects.toThrow('Record not found');
  });
});

describe('warehouse table authorization', () => {
  test('updates a table that belongs to the current workspace', async () => {
    const workspaceId = createId();
    const currentTable = databaseTable({ workspaceId });
    const updatedTable = databaseTable({
      workspaceId,
      name: 'renamed_customers',
    });
    mocks.prisma.warehouseDatabaseTable.update.mockImplementation(
      async ({ where }: any) => {
        if (matchesTenant(where, currentTable)) {
          return updatedTable;
        }
        throw new Error('Record not found');
      }
    );
    const caller = await createCaller();

    const result = await caller.table.upsert({
      workspaceId,
      id: currentTable.id,
      databaseId: currentTable.databaseId,
      name: updatedTable.name,
    });

    expect(result).toEqual(updatedTable);
  });

  test('deletes a table that belongs to the current workspace', async () => {
    const workspaceId = createId();
    const currentTable = databaseTable({ workspaceId });
    mocks.prisma.warehouseDatabaseTable.delete.mockImplementation(
      async ({ where }: any) => {
        if (matchesTenant(where, currentTable)) {
          return currentTable;
        }
        throw new Error('Record not found');
      }
    );
    const caller = await createCaller();

    const result = await caller.table.delete({
      workspaceId,
      id: currentTable.id,
    });

    expect(result).toEqual(currentTable);
  });

  test('rejects creating a table for another workspace database', async () => {
    const attackerWorkspaceId = createId();
    const victimDatabase = database({ workspaceId: createId() });
    const newTable = databaseTable({
      workspaceId: attackerWorkspaceId,
      databaseId: victimDatabase.id,
    });
    mocks.prisma.warehouseDatabase.findFirst.mockImplementation(
      async ({ where }: any) =>
        matchesTenant(where, victimDatabase) ? victimDatabase : null
    );
    mocks.prisma.warehouseDatabaseTable.create.mockResolvedValue(newTable);
    const caller = await createCaller();

    await expect(
      caller.table.upsert({
        workspaceId: attackerWorkspaceId,
        databaseId: victimDatabase.id,
        name: newTable.name,
      })
    ).rejects.toThrow('Warehouse database not found');
  });

  test('rejects updating a table that belongs to another workspace', async () => {
    const attackerWorkspaceId = createId();
    const victimTable = databaseTable({ workspaceId: createId() });
    mocks.prisma.warehouseDatabaseTable.update.mockImplementation(
      async ({ where }: any) => {
        if (matchesTenant(where, victimTable)) {
          return victimTable;
        }
        throw new Error('Record not found');
      }
    );
    const caller = await createCaller();

    await expect(
      caller.table.upsert({
        workspaceId: attackerWorkspaceId,
        id: victimTable.id,
        databaseId: victimTable.databaseId,
        name: 'Hijacked',
      })
    ).rejects.toThrow('Record not found');
  });

  test('rejects deleting a table that belongs to another workspace', async () => {
    const attackerWorkspaceId = createId();
    const victimTable = databaseTable({ workspaceId: createId() });
    mocks.prisma.warehouseDatabaseTable.delete.mockImplementation(
      async ({ where }: any) => {
        if (matchesTenant(where, victimTable)) {
          return victimTable;
        }
        throw new Error('Record not found');
      }
    );
    const caller = await createCaller();

    await expect(
      caller.table.delete({
        workspaceId: attackerWorkspaceId,
        id: victimTable.id,
      })
    ).rejects.toThrow('Record not found');
  });
});

describe('warehouse query authorization', () => {
  test('rejects a Bearer token before resolving a database', async () => {
    const caller = await createCaller('login-jwt');
    await expect(
      caller.query.execute({
        workspaceId: createId(),
        databaseId: 'database-id',
        sql: 'SELECT 1',
      })
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect(mocks.prisma.warehouseDatabase.findFirst).not.toHaveBeenCalled();
    expect(mocks.getWarehouseConnection).not.toHaveBeenCalled();
  });

  test('rejects a database that belongs to another workspace', async () => {
    const attackerWorkspaceId = createId();
    const victimWorkspaceId = createId();
    const victimDatabase = database({ workspaceId: victimWorkspaceId });
    mocks.prisma.warehouseDatabase.findFirst.mockImplementation(
      async ({ where }: any) =>
        matchesTenant(where, victimDatabase) ? victimDatabase : null
    );
    mocks.getWarehouseConnection.mockReturnValue({
      driver: 'mysql',
      pool: {
        query: vi.fn(async () => [
          [{ secret: 'victim-data' }],
          [{ name: 'secret', type: 253 }],
        ]),
      },
    });
    const caller = await createCaller();

    await expect(
      caller.query.execute({
        workspaceId: attackerWorkspaceId,
        databaseId: victimDatabase.id,
        sql: 'SELECT secret FROM customers',
      })
    ).rejects.toThrow('Database connection not found');
  });

  test('executes a query against a database in the current workspace in a MySQL read-only transaction', async () => {
    const workspaceId = createId();
    const currentDatabase = database({ workspaceId });
    mocks.prisma.warehouseDatabase.findFirst.mockImplementation(
      async ({ where }: any) =>
        matchesTenant(where, currentDatabase) ? currentDatabase : null
    );
    const connQuery = vi.fn(async (arg: any) => {
      if (typeof arg === 'object' && arg !== null && arg.sql?.startsWith('SELECT')) {
        return [[{ name: 'Alice' }], [{ name: 'name', type: 253 }]];
      }
      return [[], []];
    });
    const connRelease = vi.fn();
    mocks.getWarehouseConnection.mockReturnValue({
      driver: 'mysql',
      pool: {
        getConnection: vi.fn(async () => ({
          query: connQuery,
          release: connRelease,
        })),
      },
    });
    const caller = await createCaller();

    const result = await caller.query.execute({
      workspaceId,
      databaseId: currentDatabase.id,
      sql: "SELECT name FROM customers WHERE note != 'limit'",
    });

    expect(result.rows).toEqual([{ name: 'Alice' }]);
    expect(connQuery.mock.calls.map((c) => c[0])).toEqual([
      'START TRANSACTION READ ONLY',
      {
        sql: "SELECT name FROM customers WHERE note != 'limit'\nLIMIT 1000",
        timeout: 30000,
      },
      {
        sql: 'ROLLBACK',
        timeout: 5000,
      },
    ]);
    expect(connRelease).toHaveBeenCalledTimes(1);
  });

  test('executes a PostgreSQL query inside a READ ONLY transaction with extended protocol and ROLLBACK', async () => {
    const workspaceId = createId();
    const pgDatabase = database({
      workspaceId,
      connectionUri: 'postgresql://user:pass@db.example.com:5432/analytics',
      dbDriver: 'postgresql',
    });
    mocks.prisma.warehouseDatabase.findFirst.mockImplementation(
      async ({ where }: any) =>
        matchesTenant(where, pgDatabase) ? pgDatabase : null
    );
    const clientQuery = vi.fn(async (arg: any) => {
      if (typeof arg === 'object' && arg !== null) {
        return {
          rows: [{ total: 42 }],
          fields: [{ name: 'total', dataTypeID: 23 }],
        };
      }
      return { rows: [], fields: [] };
    });
    const clientRelease = vi.fn();
    mocks.getWarehouseConnection.mockReturnValue({
      driver: 'postgresql',
      schema: 'public',
      pool: {
        connect: vi.fn(async () => ({
          query: clientQuery,
          release: clientRelease,
        })),
      },
    });
    const caller = await createCaller();

    const result = await caller.query.execute({
      workspaceId,
      databaseId: pgDatabase.id,
      sql: 'WITH active AS (SELECT id FROM users) SELECT COUNT(*) AS total FROM active -- limit 1',
    });

    expect(result.rows).toEqual([{ total: 42 }]);
    expect(clientQuery.mock.calls).toEqual([
      ['BEGIN TRANSACTION READ ONLY'],
      ['SET LOCAL statement_timeout = 30000'],
      ['SET LOCAL search_path = "public"'],
      [
        {
          text: 'WITH active AS (SELECT id FROM users) SELECT COUNT(*) AS total FROM active -- limit 1\nLIMIT 1000',
          queryMode: 'extended',
        },
      ],
      ['ROLLBACK'],
    ]);
    expect(clientRelease).toHaveBeenCalledTimes(1);
  });

  test('rolls back and releases PostgreSQL and MySQL connections when query execution fails', async () => {
    const workspaceId = createId();
    const pgDatabase = database({
      workspaceId,
      connectionUri: 'postgresql://user:pass@db.example.com:5432/analytics',
      dbDriver: 'postgresql',
    });
    mocks.prisma.warehouseDatabase.findFirst.mockResolvedValueOnce(pgDatabase);

    const pgQuery = vi.fn(async (arg: any) => {
      if (typeof arg === 'object' && arg !== null) {
        throw new Error('permission denied');
      }
      return { rows: [], fields: [] };
    });
    const pgRelease = vi.fn();
    mocks.getWarehouseConnection.mockReturnValueOnce({
      driver: 'postgresql',
      schema: 'public',
      pool: {
        connect: vi.fn(async () => ({
          query: pgQuery,
          release: pgRelease,
        })),
      },
    });

    const caller = await createCaller();
    await expect(
      caller.query.execute({
        workspaceId,
        databaseId: pgDatabase.id,
        sql: 'SELECT 1',
      })
    ).rejects.toThrow('Query execution failed: permission denied');
    expect(pgQuery).toHaveBeenLastCalledWith('ROLLBACK');
    expect(pgRelease).toHaveBeenCalledTimes(1);

    const mysqlDatabase = database({ workspaceId });
    mocks.prisma.warehouseDatabase.findFirst.mockResolvedValueOnce(
      mysqlDatabase
    );
    const mysqlQuery = vi.fn(async (arg: any) => {
      if (typeof arg === 'object' && arg !== null && arg.sql?.startsWith('SELECT')) {
        throw new Error('mysql failure');
      }
      return [[], []];
    });
    const mysqlRelease = vi.fn();
    mocks.getWarehouseConnection.mockReturnValueOnce({
      driver: 'mysql',
      pool: {
        getConnection: vi.fn(async () => ({
          query: mysqlQuery,
          release: mysqlRelease,
        })),
      },
    });

    await expect(
      caller.query.execute({
        workspaceId,
        databaseId: mysqlDatabase.id,
        sql: 'SELECT 1',
      })
    ).rejects.toThrow('Query execution failed: mysql failure');
    expect(mysqlQuery).toHaveBeenLastCalledWith({
      sql: 'ROLLBACK',
      timeout: 5000,
    });
    expect(mysqlRelease).toHaveBeenCalledTimes(1);
  });

  test.each([
    "SELECT 'a\\'; CREATE TABLE t(x int); --'",
    "SELECT pg_catalog.pg_read_file('/etc/passwd')",
    'WITH d AS (DELETE FROM users) SELECT * FROM d',
    'SELECT * FROM users FOR UPDATE',
    "SELECT * FROM users INTO OUTFILE '/tmp/x'",
  ])(
    'rejects malicious SQL before opening a warehouse connection: %s',
    async (sql) => {
      const workspaceId = createId();
      const pgDatabase = database({
        workspaceId,
        connectionUri: 'postgresql://user:pass@db.example.com:5432/analytics',
        dbDriver: 'postgresql',
      });
      mocks.prisma.warehouseDatabase.findFirst.mockResolvedValue(pgDatabase);
      const caller = await createCaller();

      await expect(
        caller.query.execute({
          workspaceId,
          databaseId: pgDatabase.id,
          sql,
        })
      ).rejects.toThrow('Invalid SQL');

      expect(mocks.getWarehouseConnection).not.toHaveBeenCalled();
    }
  );
});
