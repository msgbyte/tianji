import { createId } from '@paralleldrive/cuid2';
import { ROLES } from '@tianji/shared';
import { TRPCError } from '@trpc/server';
import { beforeEach, describe, expect, test, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  assertUserCanAssignApiKeyScope: vi.fn(),
  authUser: vi.fn(),
  authUserWithToken: vi.fn(),
  createAuditLog: vi.fn(),
  createUser: vi.fn(),
  createWorkspaceMutationAuditLog: vi.fn(),
  generateUserApiKey: vi.fn(),
  getUserCount: vi.fn(),
  getUserInfo: vi.fn(),
  verifyUserApiKey: vi.fn(),
  jwtVerify: vi.fn(),
  userFindUnique: vi.fn(),
  userApiKeyFindMany: vi.fn(),
  userApiKeyFindFirst: vi.fn(),
  userApiKeyUpdate: vi.fn(),
  userApiKeyDelete: vi.fn(),
}));

vi.mock('../../model/user.js', () => ({
  assertUserCanAssignApiKeyScope: mocks.assertUserCanAssignApiKeyScope,
  authUser: mocks.authUser,
  authUserWithToken: mocks.authUserWithToken,
  changeUserPassword: vi.fn(),
  createAdminUser: vi.fn(),
  createUser: mocks.createUser,
  generateUserApiKey: mocks.generateUserApiKey,
  getUserCount: mocks.getUserCount,
  getUserInfo: mocks.getUserInfo,
  verifyUserApiKey: mocks.verifyUserApiKey,
}));
vi.mock('../../middleware/auth.js', () => ({
  jwtSign: vi.fn(() => 'new-token'),
  jwtVerify: mocks.jwtVerify,
}));
vi.mock('../../model/auditLog.js', () => ({
  createAuditLog: mocks.createAuditLog,
  createWorkspaceMutationAuditLog: mocks.createWorkspaceMutationAuditLog,
}));
vi.mock('../../model/auth.js', () => ({ authConfig: {} }));
vi.mock('../../model/_client.js', () => ({
  prisma: {
    user: { findUnique: mocks.userFindUnique },
    userApiKey: {
      findMany: mocks.userApiKeyFindMany,
      findFirst: mocks.userApiKeyFindFirst,
      update: mocks.userApiKeyUpdate,
      delete: mocks.userApiKeyDelete,
    },
  },
}));
vi.mock('../../model/workspace.js', () => ({ getWorkspaceUser: vi.fn() }));
vi.mock('../../utils/env.js', () => ({ env: { allowRegister: true } }));
vi.mock('../../utils/prometheus/client.js', () => ({
  promTrpcRequest: { startTimer: vi.fn(() => vi.fn()) },
}));

const { userRouter } = await import('./user.js');

const user = {
  id: 'user-id',
  role: 'user',
  username: 'user',
  nickname: null,
  avatar: null,
  email: null,
  createdAt: new Date(),
  updatedAt: new Date(),
  deletedAt: null,
  currentWorkspaceId: 'workspace-id',
  workspaces: [],
};

beforeEach(() => {
  vi.clearAllMocks();
  mocks.authUserWithToken.mockResolvedValue(user);
  mocks.getUserCount.mockResolvedValue(1);
  mocks.createUser.mockResolvedValue(user);
  mocks.assertUserCanAssignApiKeyScope.mockResolvedValue(undefined);
  mocks.generateUserApiKey.mockResolvedValue('sk_generated_secret');
  mocks.jwtVerify.mockReturnValue({
    id: 'user-id',
    username: 'user',
    role: 'user',
  });
  mocks.userFindUnique.mockResolvedValue({
    currentWorkspaceId: 'workspace-id',
    username: 'user',
  });
  mocks.userApiKeyFindMany.mockResolvedValue([]);
  mocks.userApiKeyUpdate.mockResolvedValue({});
  mocks.userApiKeyDelete.mockResolvedValue({});
});

test('records token login and registration without exposing credentials', async () => {
  const caller = userRouter.createCaller({
    token: '',
    timezone: 'utc',
    language: 'en',
    req: {} as any,
    origin: '',
  });

  await caller.loginWithToken({ token: 'secret-token' });
  await caller.register({ username: 'user', password: 'secret-password' });

  expect(mocks.createAuditLog).toHaveBeenCalledWith({
    workspaceId: 'workspace-id',
    relatedId: 'user-id',
    relatedType: 'User',
    content: 'User login with token: user',
  });
  expect(mocks.createWorkspaceMutationAuditLog).toHaveBeenCalledWith(
    expect.objectContaining({
      path: 'user.register',
      input: { username: 'user' },
    })
  );
});

test('propagates UNAUTHORIZED without distinguishing account existence on user.login', async () => {
  mocks.authUser.mockRejectedValue(
    new TRPCError({
      code: 'UNAUTHORIZED',
      message: 'Invalid credentials',
    })
  );

  const caller = userRouter.createCaller({
    token: '',
    timezone: 'utc',
    language: 'en',
    req: {} as any,
    origin: '',
  });

  await expect(
    caller.login({ username: 'admin', password: 'wrong-password' })
  ).rejects.toMatchObject({
    code: 'UNAUTHORIZED',
    message: 'Invalid credentials',
  });
  expect(mocks.createAuditLog).not.toHaveBeenCalled();
});

describe('API key management', () => {
  const createCaller = (token = 'jwt-token') =>
    userRouter.createCaller({
      token,
      timezone: 'utc',
      language: 'en',
      req: {} as any,
      origin: '',
    });

  test('generateApiKey defaults to readOnly and all workspaces without leaking key in audit log', async () => {
    const caller = createCaller();

    const key = await caller.generateApiKey();

    expect(key).toBe('sk_generated_secret');
    expect(mocks.assertUserCanAssignApiKeyScope).toHaveBeenCalledWith(
      'user-id',
      ROLES.readOnly,
      null
    );
    expect(mocks.generateUserApiKey).toHaveBeenCalledWith('user-id', {
      role: ROLES.readOnly,
      workspaceId: null,
      description: null,
      expiredAt: null,
    });
    expect(mocks.createWorkspaceMutationAuditLog).toHaveBeenCalledWith(
      expect.objectContaining({
        workspaceId: 'workspace-id',
        path: 'user.generateApiKey',
        input: {
          role: ROLES.readOnly,
          scopedWorkspaceId: null,
          description: null,
          expiredAt: null,
        },
      })
    );
    expect(
      JSON.stringify(mocks.createWorkspaceMutationAuditLog.mock.calls)
    ).not.toContain('sk_generated_secret');
  });

  test('generateApiKey accepts explicit role, workspaceId, description, and serialized ISO expiredAt', async () => {
    const workspaceId = createId();
    const expiredAtIso = '2027-06-01T00:00:00.000Z';
    const caller = createCaller();

    await caller.generateApiKey({
      role: ROLES.admin,
      workspaceId,
      description: 'Automation key',
      expiredAt: expiredAtIso as unknown as Date,
    });

    expect(mocks.assertUserCanAssignApiKeyScope).toHaveBeenCalledWith(
      'user-id',
      ROLES.admin,
      workspaceId
    );
    expect(mocks.generateUserApiKey).toHaveBeenCalledWith('user-id', {
      role: ROLES.admin,
      workspaceId,
      description: 'Automation key',
      expiredAt: new Date(expiredAtIso),
    });
  });

  test('generateApiKey rejects permissions exceeding the caller role', async () => {
    mocks.assertUserCanAssignApiKeyScope.mockRejectedValueOnce(
      new TRPCError({
        code: 'FORBIDDEN',
        message: 'API key permission cannot exceed your highest workspace role',
      })
    );

    await expect(
      createCaller().generateApiKey({ role: ROLES.owner })
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect(mocks.generateUserApiKey).not.toHaveBeenCalled();
  });

  test('updateApiKey validates role and workspace scope before updating', async () => {
    const workspaceId = createId();
    mocks.userApiKeyFindFirst.mockResolvedValueOnce({
      apiKey: 'sk_existing',
      role: ROLES.readOnly,
      workspaceId: null,
    });

    await createCaller().updateApiKey({
      apiKey: 'sk_existing',
      role: ROLES.write,
      workspaceId,
      description: 'Updated label',
    });

    expect(mocks.assertUserCanAssignApiKeyScope).toHaveBeenCalledWith(
      'user-id',
      ROLES.write,
      workspaceId
    );
    expect(mocks.userApiKeyUpdate).toHaveBeenCalledWith({
      where: {
        userId: 'user-id',
        apiKey: 'sk_existing',
      },
      data: {
        description: 'Updated label',
        role: ROLES.write,
        workspaceId,
      },
    });
    expect(mocks.createWorkspaceMutationAuditLog).toHaveBeenCalledWith(
      expect.objectContaining({
        workspaceId,
        path: 'user.updateApiKey',
        input: expect.objectContaining({
          role: ROLES.write,
          scopedWorkspaceId: workspaceId,
          description: 'Updated label',
        }),
      })
    );
  });

  test('deleteApiKey writes audit log to the deleted key workspace with scope metadata', async () => {
    const scopedWorkspaceId = createId();
    mocks.userApiKeyDelete.mockResolvedValueOnce({
      role: ROLES.write,
      workspaceId: scopedWorkspaceId,
    });

    await createCaller().deleteApiKey({ apiKey: 'sk_to_delete' });

    expect(mocks.createWorkspaceMutationAuditLog).toHaveBeenCalledWith(
      expect.objectContaining({
        workspaceId: scopedWorkspaceId,
        path: 'user.deleteApiKey',
        input: {
          role: ROLES.write,
          scopedWorkspaceId,
        },
      })
    );
  });

  test('updateApiKey preserves legacy null role when only updating description', async () => {
    mocks.userApiKeyFindFirst.mockResolvedValueOnce({
      apiKey: 'sk_legacy',
      role: null,
      workspaceId: null,
    });

    await createCaller().updateApiKey({
      apiKey: 'sk_legacy',
      description: 'Keep legacy compatibility',
    });

    expect(mocks.assertUserCanAssignApiKeyScope).not.toHaveBeenCalled();
    expect(mocks.userApiKeyUpdate).toHaveBeenCalledWith({
      where: {
        userId: 'user-id',
        apiKey: 'sk_legacy',
      },
      data: {
        description: 'Keep legacy compatibility',
      },
    });
  });

  test('blocks scoped API keys from reading or mutating account credentials and API keys', async () => {
    mocks.verifyUserApiKey.mockResolvedValue({
      id: 'user-id',
      username: 'user',
      role: 'admin',
      apiKeyRole: ROLES.readOnly,
      apiKeyWorkspaceId: null,
    });
    const caller = createCaller('sk_scoped_readonly');

    await expect(caller.allApiKeys()).rejects.toMatchObject({
      code: 'FORBIDDEN',
    });
    await expect(caller.generateApiKey()).rejects.toMatchObject({
      code: 'FORBIDDEN',
    });
    await expect(
      caller.updateApiKey({ apiKey: 'sk_any', role: ROLES.owner })
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(
      caller.deleteApiKey({ apiKey: 'sk_any' })
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(
      caller.updateApiKeyDescription({ apiKey: 'sk_any', description: 'x' })
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(
      caller.changePassword({ oldPassword: 'a', newPassword: 'b' })
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });

  test('scopes user.info workspaces and effective roles when authenticated with a scoped API key', async () => {
    const ws1 = createId();
    const ws2 = createId();
    mocks.verifyUserApiKey.mockResolvedValue({
      id: 'user-id',
      username: 'user',
      role: 'user',
      apiKeyRole: ROLES.readOnly,
      apiKeyWorkspaceId: ws2,
    });
    mocks.getUserInfo.mockResolvedValue({
      ...user,
      currentWorkspaceId: ws1,
      workspaces: [
        { role: ROLES.owner, workspace: { id: ws1, name: 'WS 1', settings: {}, paused: false } },
        { role: ROLES.admin, workspace: { id: ws2, name: 'WS 2', settings: {}, paused: false } },
      ],
    });

    const info = await createCaller('sk_ws_scoped').info();
    expect(info?.currentWorkspaceId).toBe(ws2);
    expect(info?.workspaces).toHaveLength(1);
    expect(info?.workspaces[0].workspace.id).toBe(ws2);
    expect(info?.workspaces[0].role).toBe(ROLES.readOnly);
  });

  test('user.info fails closed when API key carries an invalid role', async () => {
    mocks.verifyUserApiKey.mockResolvedValueOnce({
      id: 'user-id',
      username: 'user',
      role: 'admin',
      apiKeyRole: 'corrupted-role',
      apiKeyWorkspaceId: null,
    });

    await expect(createCaller('sk_corrupted').info()).rejects.toMatchObject({
      code: 'FORBIDDEN',
    });
    expect(mocks.getUserInfo).not.toHaveBeenCalled();
  });
});
