import { beforeEach, describe, expect, test, vi } from 'vitest';
import { prisma } from '../_client.js';
import {
  createAIGatewayPendingLog,
  isAIGatewayAuthError,
  isAIGatewayUserAllowed,
  resolveAIGatewayModelApiKey,
} from '../aiGateway.js';
import {
  getUserApiKeyId,
  getUserApiKeyPrefix,
  verifyUserApiKey,
} from '../user.js';

vi.mock('../_client.js', () => ({
  prisma: {
    aIGateway: { findUnique: vi.fn() },
    aIGatewayLogs: { create: vi.fn() },
    userApiKey: { findUnique: vi.fn(), update: vi.fn() },
    workspacesOnUsers: { findFirst: vi.fn() },
  },
}));
vi.mock('../../cache/index.js', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  buildQueryWithCache: (_name: string, get: unknown) => ({ get, del: vi.fn() }),
}));

const args = {
  provider: 'openai',
  workspaceId: 'workspace',
  gatewayId: 'gateway',
  requestApiKey: 'caller-secret-key',
};

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(prisma.aIGateway.findUnique).mockResolvedValue({
    id: args.gatewayId,
    workspaceId: args.workspaceId,
    modelApiKey: 'upstream-key',
  } as any);
  vi.mocked(prisma.userApiKey.findUnique).mockResolvedValue({
    user: { id: 'user' },
  } as any);
  vi.mocked(prisma.userApiKey.update).mockResolvedValue({} as any);
  vi.mocked(prisma.workspacesOnUsers.findFirst).mockResolvedValue({
    userId: 'user',
  } as any);
});

describe('gateway credentials', () => {
  test('releases a bound key only for its configured provider and base URL', async () => {
    vi.mocked(prisma.aIGateway.findUnique).mockResolvedValue({
      id: args.gatewayId,
      workspaceId: args.workspaceId,
      modelApiKey: 'fixture-provider-key',
      providerConnection: { provider: 'deepseek' },
      customModelBaseUrl: null,
    } as any);

    await expect(resolveAIGatewayModelApiKey(args)).rejects.toMatchObject({
      status: 403,
    });
    await expect(
      resolveAIGatewayModelApiKey({ ...args, provider: 'deepseek' })
    ).resolves.toMatchObject({
      boundBaseUrl: 'https://api.deepseek.com',
      modelApiKey: 'fixture-provider-key',
    });
    expect(prisma.aIGateway.findUnique).toHaveBeenCalledWith(
      expect.objectContaining({
        include: { providerConnection: { select: { provider: true } } },
      })
    );
  });

  test.each([
    { provider: 'custom', customModelBaseUrl: null },
    { provider: 'deepseek', customModelBaseUrl: 'https://custom.example' },
    { provider: 'unknown', customModelBaseUrl: null },
  ])(
    'fails closed for an invalid stored $provider destination',
    async ({ provider, customModelBaseUrl }) => {
      vi.mocked(prisma.aIGateway.findUnique).mockResolvedValue({
        id: args.gatewayId,
        workspaceId: args.workspaceId,
        modelApiKey: 'fixture-provider-key',
        providerConnection: { provider },
        customModelBaseUrl,
      } as any);
      await expect(
        resolveAIGatewayModelApiKey({ ...args, provider })
      ).rejects.toMatchObject({ status: 403 });
    }
  );

  test('requires workspace membership before releasing a stored upstream key', async () => {
    vi.mocked(prisma.workspacesOnUsers.findFirst).mockResolvedValue(null);
    await expect(resolveAIGatewayModelApiKey(args)).rejects.toMatchObject({
      status: 403,
    });
  });
  test.each([null, { id: 'gateway', workspaceId: 'other' }])(
    'rejects missing or mismatched gateways',
    async (gateway) => {
      vi.mocked(prisma.aIGateway.findUnique).mockResolvedValue(gateway as any);
      await expect(resolveAIGatewayModelApiKey(args)).rejects.toMatchObject({
        status: 404,
      });
    }
  );
  test('requires a credential even for BYOK', async () => {
    await expect(
      resolveAIGatewayModelApiKey({ ...args, requestApiKey: '' })
    ).rejects.toMatchObject({ status: 401 });
  });
  test('uses the stored key only for a verified workspace member and records non-secret key attribution', async () => {
    vi.mocked(prisma.userApiKey.findUnique).mockResolvedValue({
      user: { id: 'user' },
      description: 'Home Assistant',
    } as any);
    const resolved = await resolveAIGatewayModelApiKey(args);
    expect(resolved).toMatchObject({
      modelApiKey: 'upstream-key',
      userId: 'user',
      apiKeyId: getUserApiKeyId(args.requestApiKey),
      apiKeyPrefix: getUserApiKeyPrefix(args.requestApiKey),
      apiKeyDescription: 'Home Assistant',
    });
    expect(resolved.apiKeyId).not.toContain(args.requestApiKey);
    expect(resolved.apiKeyPrefix).not.toBe(args.requestApiKey);
    expect(prisma.workspacesOnUsers.findFirst).toHaveBeenCalledWith({
      where: { workspaceId: 'workspace', userId: 'user' },
    });
  });
  test('preserves BYOK without requiring a Tianji account and records only the masked prefix', async () => {
    const byokKey = `sk-proj-a1b2c3d4${'x'.repeat(20)}o5p6`;
    vi.mocked(prisma.aIGateway.findUnique).mockResolvedValue({
      id: 'gateway',
      workspaceId: 'workspace',
    } as any);
    const resolved = await resolveAIGatewayModelApiKey({
      ...args,
      requestApiKey: byokKey,
    });
    expect(resolved).toMatchObject({
      modelApiKey: byokKey,
      userId: null,
      apiKeyId: 'sk-proj-a1b2c3d4...o5p6',
      apiKeyPrefix: 'sk-proj-a1b2c3d4...o5p6',
      apiKeyDescription: null,
    });
    expect(resolved.apiKeyId).not.toBe(byokKey);
    expect(resolved.apiKeyId).not.toBe(getUserApiKeyId(byokKey));
    expect(prisma.userApiKey.findUnique).not.toHaveBeenCalled();
  });
  test('leaves BYOK attribution null when requestApiKey is whitespace only', async () => {
    vi.mocked(prisma.aIGateway.findUnique).mockResolvedValue({
      id: 'gateway',
      workspaceId: 'workspace',
    } as any);
    const resolved = await resolveAIGatewayModelApiKey({
      ...args,
      requestApiKey: '   ',
    });
    expect(resolved).toMatchObject({
      modelApiKey: '   ',
      userId: null,
      apiKeyId: null,
      apiKeyPrefix: null,
      apiKeyDescription: null,
    });
  });
  test('persists apiKeyId, apiKeyPrefix, and apiKeyDescription on pending gateway logs', async () => {
    vi.mocked(prisma.aIGateway.findUnique).mockResolvedValue({
      zeroDataRetention: true,
    } as any);
    vi.mocked(prisma.aIGatewayLogs.create).mockResolvedValue({
      id: 'log_1',
    } as any);

    await createAIGatewayPendingLog({
      workspaceId: 'workspace',
      gatewayId: 'gateway',
      modelName: 'gpt-5',
      modelProvider: 'openai',
      stream: false,
      requestPayload: { messages: [] },
      userId: 'user',
      apiKeyId: 'key_0123456789abcdef',
      apiKeyPrefix: 'sk_01234567...',
      apiKeyDescription: 'Billing Worker',
    });

    expect(prisma.aIGatewayLogs.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        userId: 'user',
        apiKeyId: 'key_0123456789abcdef',
        apiKeyPrefix: 'sk_01234567...',
        apiKeyDescription: 'Billing Worker',
      }),
    });
  });
  test('does not disclose invalid key prefixes', async () => {
    vi.mocked(prisma.userApiKey.findUnique).mockResolvedValue(null);
    await expect(verifyUserApiKey(args.requestApiKey)).rejects.toMatchObject({
      status: 401,
      message: 'Invalid API key.',
    });
  });
  test('rejects expired keys with 401', async () => {
    vi.mocked(prisma.userApiKey.findUnique).mockResolvedValue({
      expiredAt: new Date(0),
      user: { id: 'user' },
    } as any);
    const error = await resolveAIGatewayModelApiKey(args).catch((e) => e);
    expect(error).toMatchObject({
      status: 401,
    });
    expect(isAIGatewayAuthError(error)).toBe(true);
  });
  test('allows a workspace member listed in allowedUserIds', async () => {
    vi.mocked(prisma.aIGateway.findUnique).mockResolvedValue({
      id: args.gatewayId,
      workspaceId: args.workspaceId,
      modelApiKey: 'upstream-key',
      allowedUserIds: ['user', 'other-user'],
    } as any);

    await expect(resolveAIGatewayModelApiKey(args)).resolves.toMatchObject({
      modelApiKey: 'upstream-key',
      userId: 'user',
    });
  });
  test('rejects a workspace member excluded from allowedUserIds with 403', async () => {
    vi.mocked(prisma.aIGateway.findUnique).mockResolvedValue({
      id: args.gatewayId,
      workspaceId: args.workspaceId,
      modelApiKey: 'upstream-key',
      allowedUserIds: ['other-user'],
    } as any);

    const error = await resolveAIGatewayModelApiKey(args).catch((e) => e);
    expect(error).toMatchObject({
      status: 403,
      message: 'Gateway access denied.',
    });
    expect(isAIGatewayAuthError(error)).toBe(true);
  });
  test('rejects a user in allowedUserIds who is no longer a workspace member', async () => {
    vi.mocked(prisma.aIGateway.findUnique).mockResolvedValue({
      id: args.gatewayId,
      workspaceId: args.workspaceId,
      modelApiKey: 'upstream-key',
      allowedUserIds: ['user'],
    } as any);
    vi.mocked(prisma.workspacesOnUsers.findFirst).mockResolvedValue(null);

    await expect(resolveAIGatewayModelApiKey(args)).rejects.toMatchObject({
      status: 403,
      message: 'Workspace access denied.',
    });
  });
  test('fails closed with 403 when allowedUserIds is configured without modelApiKey', async () => {
    vi.mocked(prisma.aIGateway.findUnique).mockResolvedValue({
      id: args.gatewayId,
      workspaceId: args.workspaceId,
      modelApiKey: null,
      allowedUserIds: ['user'],
    } as any);

    const error = await resolveAIGatewayModelApiKey(args).catch((e) => e);
    expect(error).toMatchObject({
      status: 403,
      message: 'Gateway access denied.',
    });
    expect(isAIGatewayAuthError(error)).toBe(true);
    expect(prisma.userApiKey.findUnique).not.toHaveBeenCalled();
  });
  test('rethrows unexpected database errors instead of masking them as 401', async () => {
    const dbError = new Error('database connection lost');
    vi.mocked(prisma.userApiKey.findUnique).mockRejectedValue(dbError);

    const error = await resolveAIGatewayModelApiKey(args).catch((e) => e);
    expect(error).toBe(dbError);
    expect(isAIGatewayAuthError(error)).toBe(false);
  });
  test('isAIGatewayUserAllowed treats empty or absent allowlists as unrestricted', () => {
    expect(isAIGatewayUserAllowed({ allowedUserIds: [] }, 'user')).toBe(true);
    expect(isAIGatewayUserAllowed({ allowedUserIds: undefined }, 'user')).toBe(
      true
    );
    expect(isAIGatewayUserAllowed({ allowedUserIds: ['user'] }, 'user')).toBe(
      true
    );
    expect(isAIGatewayUserAllowed({ allowedUserIds: ['other'] }, 'user')).toBe(
      false
    );
  });
});
