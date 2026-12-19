import bcryptjs from 'bcryptjs';
import { TRPCError } from '@trpc/server';
import { ROLES } from '@tianji/shared';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { md5, sha256 } from '../utils/common.js';

const mocks = vi.hoisted(() => ({
  userCount: vi.fn(),
  userCreate: vi.fn(),
  userFindUnique: vi.fn(),
  workspaceCreate: vi.fn(),
  userApiKeyCreate: vi.fn(),
  userApiKeyFindUnique: vi.fn(),
  userApiKeyUpdate: vi.fn(),
  workspacesOnUsersFindFirst: vi.fn(),
  workspacesOnUsersFindMany: vi.fn(),
  transaction: vi.fn(),
}));

vi.mock('./_client.js', () => ({
  prisma: {
    user: {
      count: mocks.userCount,
      create: mocks.userCreate,
      findUnique: mocks.userFindUnique,
    },
    workspace: {
      create: mocks.workspaceCreate,
    },
    userApiKey: {
      create: mocks.userApiKeyCreate,
      findUnique: mocks.userApiKeyFindUnique,
      update: mocks.userApiKeyUpdate,
    },
    workspacesOnUsers: {
      findFirst: mocks.workspacesOnUsersFindFirst,
      findMany: mocks.workspacesOnUsersFindMany,
    },
    $transaction: mocks.transaction,
  },
}));

vi.mock('../utils/prometheus/client.js', () => ({
  promUserCounter: { inc: vi.fn() },
}));

import {
  assertUserCanAssignApiKeyScope,
  authUser,
  createUserWithAuthjs,
  generateUserApiKey,
  getUserApiKeyId,
  getUserApiKeyPrefix,
  verifyUserApiKey,
} from './user.js';

describe('user credential generation', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    vi.clearAllMocks();
    mocks.userApiKeyCreate.mockImplementation(async ({ data }) => data);
    mocks.userCount.mockResolvedValue(0);
    mocks.workspaceCreate.mockResolvedValue({ id: 'clnzoxcy10001vy2ohi4obbi0' });
    mocks.userCreate.mockImplementation(async ({ data }) => ({
      id: 'user-1',
      ...data,
    }));
    mocks.transaction.mockImplementation(async (fn) =>
      fn({
        workspace: {
          create: mocks.workspaceCreate,
          findUnique: vi.fn(),
        },
        user: {
          create: mocks.userCreate,
        },
      })
    );
  });

  test('generateUserApiKey uses CSPRNG entropy instead of Date.now()', async () => {
    const fixedNow = 1700000000000;
    vi.spyOn(Date, 'now').mockReturnValue(fixedNow);

    const key1 = await generateUserApiKey('user-1');
    const key2 = await generateUserApiKey('user-1');
    const predictableKey = `sk_${sha256(`user-1.${fixedNow}`)}`;

    expect(key1).toMatch(/^sk_[0-9a-f]{64}$/);
    expect(key2).toMatch(/^sk_[0-9a-f]{64}$/);
    expect(key1).not.toBe(predictableKey);
    expect(key2).not.toBe(predictableKey);
    expect(key1).not.toBe(key2);
  });

  test('createUserWithAuthjs does not derive password from Date.now()', async () => {
    const fixedNow = 1700000000000;
    vi.spyOn(Date, 'now').mockReturnValue(fixedNow);

    const created = await createUserWithAuthjs({
      email: 'oauth@example.com',
      emailVerified: new Date(fixedNow),
      name: 'OAuth User',
      image: null,
    });

    const storedHash = (created as any).password as string;
    expect(storedHash).toBeTruthy();
    const matchesPredictable = await bcryptjs.compare(
      md5(String(fixedNow)),
      storedHash
    );
    expect(matchesPredictable).toBe(false);
  });
});

describe('authUser credential verification', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    vi.clearAllMocks();
  });

  test('returns identical UNAUTHORIZED error and still compares password when username does not exist', async () => {
    const compareSpy = vi.spyOn(bcryptjs, 'compare');
    mocks.userFindUnique.mockResolvedValueOnce(null);

    await expect(
      authUser('nonexistent-user', 'wrong-password')
    ).rejects.toSatisfy(
      (err: unknown) =>
        err instanceof TRPCError &&
        err.code === 'UNAUTHORIZED' &&
        err.message === 'Invalid credentials'
    );
    expect(compareSpy).toHaveBeenCalledTimes(1);

    const passwordHash = await bcryptjs.hash('correct-password', 10);
    mocks.userFindUnique.mockResolvedValueOnce({
      id: 'user-1',
      username: 'admin',
      password: passwordHash,
      role: 'admin',
    });

    await expect(authUser('admin', 'wrong-password')).rejects.toSatisfy(
      (err: unknown) =>
        err instanceof TRPCError &&
        err.code === 'UNAUTHORIZED' &&
        err.message === 'Invalid credentials'
    );
    expect(compareSpy).toHaveBeenCalledTimes(2);

    mocks.userFindUnique.mockResolvedValueOnce({
      id: 'user-2',
      username: 'oauth-empty-pass',
      password: '',
      role: 'user',
    });

    await expect(
      authUser('oauth-empty-pass', 'wrong-password')
    ).rejects.toSatisfy(
      (err: unknown) =>
        err instanceof TRPCError &&
        err.code === 'UNAUTHORIZED' &&
        err.message === 'Invalid credentials'
    );
    expect(compareSpy).toHaveBeenCalledTimes(3);
    expect(compareSpy.mock.calls[2][1]).toMatch(/^\$2a\$10\$/);
  });

  test('returns authenticated user without password hash when credentials match', async () => {
    const passwordHash = await bcryptjs.hash('correct-password', 10);
    mocks.userFindUnique.mockResolvedValueOnce({
      id: 'user-1',
      username: 'admin',
      password: passwordHash,
      role: 'admin',
    });

    const authenticated = await authUser('admin', 'correct-password');
    expect(authenticated).toEqual({
      id: 'user-1',
      username: 'admin',
      role: 'admin',
    });
    expect('password' in authenticated).toBe(false);
  });
});

describe('API key permissions and scope', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    vi.clearAllMocks();
    mocks.userApiKeyCreate.mockImplementation(async ({ data }) => data);
    mocks.userApiKeyUpdate.mockResolvedValue({});
  });

  test('generateUserApiKey defaults to readOnly role and all workspaces', async () => {
    await generateUserApiKey('user-1');

    expect(mocks.userApiKeyCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({
        userId: 'user-1',
        role: ROLES.readOnly,
        workspaceId: null,
      }),
    });
  });

  test('generateUserApiKey stores explicit role, workspaceId, description, and expiredAt', async () => {
    const expiredAt = new Date('2027-01-01T00:00:00.000Z');
    await generateUserApiKey('user-1', {
      role: ROLES.write,
      workspaceId: 'ws-1',
      description: 'CI deploy key',
      expiredAt,
    });

    expect(mocks.userApiKeyCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({
        userId: 'user-1',
        role: ROLES.write,
        workspaceId: 'ws-1',
        description: 'CI deploy key',
        expiredAt,
      }),
    });
  });

  test('verifyUserApiKey returns stored role, workspaceId, non-secret apiKeyId, masked prefix, and description', async () => {
    const fullSecretKey =
      'sk_0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
    mocks.userApiKeyFindUnique.mockResolvedValueOnce({
      user: { id: 'user-1', username: 'alice', role: 'admin' },
      description: '  OpenClaw Service  ',
      expiredAt: null,
      role: ROLES.write,
      workspaceId: 'ws-1',
    });

    const scopedUser = await verifyUserApiKey(fullSecretKey);
    expect(scopedUser).toEqual({
      id: 'user-1',
      username: 'alice',
      role: 'admin',
      apiKeyRole: ROLES.write,
      apiKeyWorkspaceId: 'ws-1',
      apiKeyId: getUserApiKeyId(fullSecretKey),
      apiKeyPrefix: 'sk_01234567...cdef',
      apiKeyDescription: 'OpenClaw Service',
    });
    expect(scopedUser.apiKeyId).toMatch(/^key_[0-9a-f]{16}$/);
    expect(scopedUser.apiKeyId).not.toContain('sk_0123');
    expect(getUserApiKeyPrefix('short')).toBe('***');
    expect(getUserApiKeyPrefix('sk_legacy')).toBe('sk_...');
    expect(
      getUserApiKeyPrefix(`sk-proj-a1b2c3d4${'x'.repeat(20)}o5p6`)
    ).toBe('sk-proj-a1b2c3d4...o5p6');
    expect(
      getUserApiKeyPrefix(`sk-ant-api03-a1b2c3d4${'x'.repeat(28)}s9t0`)
    ).toBe('sk-ant-api03-a1b2c3d4...s9t0');
    expect(
      getUserApiKeyPrefix(`${'sk'}-or-v1-a1b2c3d4${'x'.repeat(24)}o5p6`)
    ).toBe('sk-or-v1-a1b2c3d4...o5p6');
    expect(
      getUserApiKeyPrefix(`${'AIza'}SyB1c2d3e4${'x'.repeat(21)}5q6r`)
    ).toBe('AIzaSyB1c2d3e4...5q6r');

    mocks.userApiKeyFindUnique.mockResolvedValueOnce({
      user: { id: 'user-1', username: 'alice', role: 'admin' },
      description: '   ',
      expiredAt: null,
      role: null,
      workspaceId: null,
    });

    const legacyUser = await verifyUserApiKey('sk_legacy');
    expect(legacyUser).toEqual({
      id: 'user-1',
      username: 'alice',
      role: 'admin',
      apiKeyRole: null,
      apiKeyWorkspaceId: null,
      apiKeyId: getUserApiKeyId('sk_legacy'),
      apiKeyPrefix: 'sk_...',
      apiKeyDescription: null,
    });
  });

  test('assertUserCanAssignApiKeyScope enforces upper bound in a specific workspace', async () => {
    mocks.workspacesOnUsersFindFirst.mockResolvedValueOnce(null);
    await expect(
      assertUserCanAssignApiKeyScope('user-1', ROLES.readOnly, 'ws-foreign')
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });

    mocks.workspacesOnUsersFindFirst.mockResolvedValueOnce({ role: ROLES.write });
    await expect(
      assertUserCanAssignApiKeyScope('user-1', ROLES.write, 'ws-1')
    ).resolves.toBeUndefined();

    mocks.workspacesOnUsersFindFirst.mockResolvedValueOnce({ role: ROLES.write });
    await expect(
      assertUserCanAssignApiKeyScope('user-1', ROLES.admin, 'ws-1')
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });

  test('assertUserCanAssignApiKeyScope enforces upper bound across all workspaces when unscoped', async () => {
    mocks.workspacesOnUsersFindMany.mockResolvedValueOnce([
      { role: ROLES.readOnly },
      { role: ROLES.admin },
    ]);
    await expect(
      assertUserCanAssignApiKeyScope('user-1', ROLES.admin, null)
    ).resolves.toBeUndefined();

    mocks.workspacesOnUsersFindMany.mockResolvedValueOnce([
      { role: ROLES.readOnly },
      { role: ROLES.admin },
    ]);
    await expect(
      assertUserCanAssignApiKeyScope('user-1', ROLES.owner, null)
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });

    mocks.workspacesOnUsersFindMany.mockResolvedValueOnce([]);
    await expect(
      assertUserCanAssignApiKeyScope('user-1', ROLES.readOnly, null)
    ).resolves.toBeUndefined();

    mocks.workspacesOnUsersFindMany.mockResolvedValueOnce([]);
    await expect(
      assertUserCanAssignApiKeyScope('user-1', ROLES.write, null)
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });
});
