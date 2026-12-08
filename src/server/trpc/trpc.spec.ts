import { createId } from '@paralleldrive/cuid2';
import { TRPCError } from '@trpc/server';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { z } from 'zod';

const mocks = vi.hoisted(() => ({
  createAuditLog: vi.fn(),
  getWorkspaceUser: vi.fn(),
  verifyUserApiKey: vi.fn(),
  jwtVerify: vi.fn(() => ({
    id: 'user-id',
    username: 'user',
    role: 'user',
  })),
  endRequest: vi.fn(),
}));

vi.mock('../middleware/auth.js', () => ({ jwtVerify: mocks.jwtVerify }));
vi.mock('../model/auth.js', () => ({ authConfig: {} }));
vi.mock('../model/user.js', () => ({
  verifyUserApiKey: mocks.verifyUserApiKey,
}));
vi.mock('../model/workspace.js', () => ({
  getWorkspaceUser: mocks.getWorkspaceUser,
}));
vi.mock('../model/_client.js', () => ({
  prisma: { workspaceAuditLog: { create: mocks.createAuditLog } },
}));
vi.mock('../utils/prometheus/client.js', () => ({
  promTrpcRequest: { startTimer: vi.fn(() => mocks.endRequest) },
}));

const {
  router,
  systemAdminProcedure,
  workspaceAdminProcedure,
  workspaceWriteProcedure,
  workspaceOwnerProcedure,
  workspaceProcedure,
} = await import('./trpc.js');

const testRouter = router({
  system: router({
    ping: systemAdminProcedure.query(() => 'pong'),
  }),
  permissions: router({
    read: workspaceProcedure.query(() => 'read'),
    create: workspaceWriteProcedure.mutation(() => 'created'),
    update: workspaceWriteProcedure.mutation(() => 'updated'),
    delete: workspaceAdminProcedure.mutation(() => 'deleted'),
    manage: workspaceOwnerProcedure.mutation(() => 'managed'),
  }),
  entity: router({
    update: workspaceAdminProcedure
      .input(
        z.object({
          id: z.string(),
          name: z.string(),
          apiKey: z.string(),
          nested: z.object({ authorization: z.string(), label: z.string() }),
        })
      )
      .mutation(({ input }) => input),
    fail: workspaceAdminProcedure.mutation(() => {
      throw new TRPCError({ code: 'BAD_REQUEST' });
    }),
    get: workspaceAdminProcedure.query(() => null),
    sync: workspaceAdminProcedure.mutation(() => null),
    memberUpdate: workspaceProcedure
      .input(z.object({ id: z.string(), name: z.string() }))
      .mutation(({ input }) => input),
  }),
  notification: router({
    test: workspaceProcedure.mutation(() => null),
  }),
  aiGateway: router({
    testConnection: workspaceAdminProcedure.mutation(() => null),
  }),
});

const createCaller = (token = 'jwt-token') =>
  testRouter.createCaller({
    token,
    timezone: 'utc',
    language: 'en',
    req: {} as any,
    origin: '',
  });

beforeEach(() => {
  vi.clearAllMocks();
  mocks.getWorkspaceUser.mockResolvedValue({ role: 'owner' });
  mocks.createAuditLog.mockResolvedValue(undefined);
});

describe('workspace mutation audit log', () => {
  test('records successful privileged mutations with redacted submitted changes only', async () => {
    const workspaceId = createId();
    const caller = createCaller();

    await caller.entity.update({
      workspaceId,
      id: 'target-id',
      name: 'Renamed',
      apiKey: 'top-secret',
      nested: { authorization: 'bearer-secret', label: 'visible' },
    });

    expect(mocks.createAuditLog).toHaveBeenCalledOnce();
    const data = mocks.createAuditLog.mock.calls[0][0].data;
    expect(data).toMatchObject({
      workspaceId,
      relatedId: 'target-id',
    });
    expect(data.content).toContain('entity.update');
    expect(data.content).toContain('user(user-id)');
    expect(data.content).toContain('"name":"Renamed"');
    expect(data.content).toContain('"apiKey":"[REDACTED]"');
    expect(data.content).toContain('"authorization":"[REDACTED]"');
    expect(data.content).toContain('"label":"visible"');
    expect(data.content).not.toContain('top-secret');
    expect(data.content).not.toContain('bearer-secret');
  });

  test('records successful ordinary member mutations', async () => {
    const workspaceId = createId();
    const caller = createCaller();

    await caller.entity.memberUpdate({
      workspaceId,
      id: 'target-id',
      name: 'Renamed by member',
    });

    expect(mocks.createAuditLog).toHaveBeenCalledOnce();
    expect(mocks.createAuditLog.mock.calls[0][0].data).toMatchObject({
      workspaceId,
      relatedId: 'target-id',
    });
  });

  test('records persistent mutations even when their operation name is reused', async () => {
    const workspaceId = createId();
    const caller = createCaller();

    await caller.entity.sync({ workspaceId });

    expect(mocks.createAuditLog).toHaveBeenCalledOnce();
  });

  test('skips failed, read-only, test, and non-persistent operations', async () => {
    const workspaceId = createId();
    const caller = createCaller();

    await expect(caller.entity.fail({ workspaceId })).rejects.toMatchObject({
      code: 'BAD_REQUEST',
    });
    await caller.entity.get({ workspaceId });
    await caller.aiGateway.testConnection({ workspaceId });
    await caller.notification.test({ workspaceId });

    expect(mocks.createAuditLog).not.toHaveBeenCalled();
  });
});

describe('workspace role permissions', () => {
  test.each([
    ['readOnly', false, false, false],
    ['write', true, false, false],
    ['admin', true, true, false],
    ['owner', true, true, true],
    ['unknown', false, false, false],
  ])(
    '%s enforces write, delete, and management boundaries',
    async (role, canWrite, canDelete, canManage) => {
      mocks.getWorkspaceUser.mockResolvedValue({ role });
      const caller = createCaller();
      const input = { workspaceId: createId() };
      for (const [operation, allowed, result] of [
        [caller.permissions.create, canWrite, 'created'],
        [caller.permissions.update, canWrite, 'updated'],
        [caller.permissions.delete, canDelete, 'deleted'],
        [caller.permissions.manage, canManage, 'managed'],
      ] as const) {
        mocks.createAuditLog.mockClear();
        if (allowed) {
          await expect(operation(input)).resolves.toBe(result);
          expect(mocks.createAuditLog).toHaveBeenCalledOnce();
        } else {
          await expect(operation(input)).rejects.toMatchObject({
            code: 'FORBIDDEN',
          });
          expect(mocks.createAuditLog).not.toHaveBeenCalled();
        }
      }
    }
  );

  test('rejects writing to a workspace without membership', async () => {
    mocks.getWorkspaceUser.mockResolvedValue(null);
    await expect(
      createCaller().permissions.create({ workspaceId: createId() })
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect(mocks.createAuditLog).not.toHaveBeenCalled();
  });
});

describe('API key combined permissions and workspace scope', () => {
  test.each([
    ['owner', 'readOnly', true, false, false, false],
    ['owner', 'write', true, true, false, false],
    ['owner', 'admin', true, true, true, false],
    ['owner', 'owner', true, true, true, true],
    ['admin', 'owner', true, true, true, false],
    ['write', 'admin', true, true, false, false],
    ['readOnly', 'admin', true, false, false, false],
    ['owner', null, true, true, true, true],
    ['admin', null, true, true, true, false],
    ['owner', 'invalid', false, false, false, false],
  ] as const)(
    'user role %s + API key role %s enforces effective permissions',
    async (
      userRole,
      apiKeyRole,
      canRead,
      canWrite,
      canDelete,
      canManage
    ) => {
      mocks.getWorkspaceUser.mockResolvedValue({ role: userRole });
      mocks.verifyUserApiKey.mockResolvedValue({
        id: 'user-id',
        username: 'user',
        role: 'admin',
        apiKeyRole,
        apiKeyWorkspaceId: null,
      });

      const caller = createCaller('sk_test_key');
      const input = { workspaceId: createId() };

      if (canRead) {
        await expect(caller.permissions.read(input)).resolves.toBe('read');
      } else {
        await expect(caller.permissions.read(input)).rejects.toMatchObject({
          code: 'FORBIDDEN',
        });
      }

      for (const [operation, allowed, result] of [
        [caller.permissions.create, canWrite, 'created'],
        [caller.permissions.delete, canDelete, 'deleted'],
        [caller.permissions.manage, canManage, 'managed'],
      ] as const) {
        if (allowed) {
          await expect(operation(input)).resolves.toBe(result);
        } else {
          await expect(operation(input)).rejects.toMatchObject({
            code: 'FORBIDDEN',
          });
        }
      }
    }
  );

  test('restricts workspace-scoped API keys to their bound workspace', async () => {
    const allowedWorkspaceId = createId();
    const otherWorkspaceId = createId();
    mocks.getWorkspaceUser.mockResolvedValue({ role: 'owner' });
    mocks.verifyUserApiKey.mockResolvedValue({
      id: 'user-id',
      username: 'user',
      role: 'admin',
      apiKeyRole: 'write',
      apiKeyWorkspaceId: allowedWorkspaceId,
    });

    const caller = createCaller('sk_workspace_bound');

    await expect(
      caller.permissions.read({ workspaceId: allowedWorkspaceId })
    ).resolves.toBe('read');
    await expect(
      caller.permissions.create({ workspaceId: allowedWorkspaceId })
    ).resolves.toBe('created');
    await expect(
      caller.permissions.delete({ workspaceId: allowedWorkspaceId })
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });

    await expect(
      caller.permissions.read({ workspaceId: otherWorkspaceId })
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(
      caller.permissions.create({ workspaceId: otherWorkspaceId })
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });

  test('downgrades systemAdminProcedure for non-admin or workspace-scoped API keys', async () => {
    const workspaceId = createId();

    mocks.verifyUserApiKey.mockResolvedValueOnce({
      id: 'admin-id',
      username: 'admin',
      role: 'admin',
      apiKeyRole: 'readOnly',
      apiKeyWorkspaceId: null,
    });
    await expect(createCaller('sk_ro').system.ping()).rejects.toMatchObject({
      code: 'FORBIDDEN',
    });

    mocks.verifyUserApiKey.mockResolvedValueOnce({
      id: 'admin-id',
      username: 'admin',
      role: 'admin',
      apiKeyRole: 'owner',
      apiKeyWorkspaceId: workspaceId,
    });
    await expect(createCaller('sk_scoped').system.ping()).rejects.toMatchObject(
      { code: 'FORBIDDEN' }
    );

    mocks.verifyUserApiKey.mockResolvedValueOnce({
      id: 'admin-id',
      username: 'admin',
      role: 'admin',
      apiKeyRole: null,
      apiKeyWorkspaceId: null,
    });
    await expect(createCaller('sk_legacy').system.ping()).resolves.toBe('pong');

    mocks.verifyUserApiKey.mockResolvedValueOnce({
      id: 'admin-id',
      username: 'admin',
      role: 'admin',
      apiKeyRole: 'admin',
      apiKeyWorkspaceId: null,
    });
    await expect(createCaller('sk_admin').system.ping()).resolves.toBe('pong');
  });

  test('returns UNAUTHORIZED for invalid or expired API keys', async () => {
    mocks.verifyUserApiKey.mockRejectedValueOnce(
      Object.assign(new Error('Invalid API key.'), { status: 401 })
    );

    await expect(
      createCaller('sk_invalid').permissions.read({ workspaceId: createId() })
    ).rejects.toMatchObject({
      code: 'UNAUTHORIZED',
      message: 'Invalid API key.',
    });

    mocks.verifyUserApiKey.mockRejectedValueOnce(
      Object.assign(new Error('API key has expired.'), { status: 401 })
    );

    await expect(
      createCaller('sk_expired').permissions.read({ workspaceId: createId() })
    ).rejects.toMatchObject({
      code: 'UNAUTHORIZED',
      message: 'API key has expired.',
    });
  });
});
