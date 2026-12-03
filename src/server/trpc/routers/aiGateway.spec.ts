import { createId } from '@paralleldrive/cuid2';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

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
    findGateway: vi.fn(),
    findGateways: vi.fn(),
    updateGateway: vi.fn(),
    deleteGateway: vi.fn(),
    findLogs: vi.fn(),
    findLog: vi.fn(),
    createGateway: vi.fn(),
    testConnection: vi.fn(),
    findWorkspaceMembers: vi.fn(),
    clearGatewayInfoCache: vi.fn(),
    findNotification: vi.fn(),
    upsertQuotaAlert: vi.fn(),
  };
});

vi.mock('../../middleware/auth.js', () => ({
  jwtVerify: mocks.jwtVerify,
}));

vi.mock('../../model/auth.js', () => ({ authConfig: {} }));

vi.mock('../../model/user.js', () => ({
  verifyUserApiKey: vi.fn(),
}));

vi.mock('../../model/workspace.js', () => ({
  getWorkspaceUser: mocks.getWorkspaceUser,
}));

vi.mock('../../utils/prometheus/client.js', () => ({
  promTrpcRequest: { startTimer: mocks.promStartTimer },
}));

vi.mock('../../model/_client.js', () => ({
  prisma: {
    workspaceAuditLog: {
      create: vi.fn(),
    },
    aIGateway: {
      findFirst: mocks.findGateway,
      findMany: mocks.findGateways,
      update: mocks.updateGateway,
      delete: mocks.deleteGateway,
      create: mocks.createGateway,
    },
    aIGatewayLogs: {
      findMany: mocks.findLogs,
      findFirst: mocks.findLog,
    },
    workspacesOnUsers: {
      findMany: mocks.findWorkspaceMembers,
    },
    notification: {
      findFirst: mocks.findNotification,
    },
    aIGatewayQuotaAlert: {
      upsert: mocks.upsertQuotaAlert,
    },
  },
}));

vi.mock('../../model/aiGateway.js', () => ({
  clearGatewayInfoCache: mocks.clearGatewayInfoCache,
}));

vi.mock('../../model/aiGateway/quotaAlert.js', () => ({
  clearQuotaAlertCacheForGateway: vi.fn(),
}));

vi.mock('../../model/aiGateway/connectivity.js', () => ({
  testAIGatewayCustomConnection: mocks.testConnection,
}));

vi.mock('../../utils/model_prices_and_context_window_v2.json', () => ({
  default: {
    alpha: {
      name: 'Alpha',
      models: { 'shared-model': { name: 'Shared Model' } },
    },
    beta: {
      name: 'Beta',
      models: {
        'shared-model': { name: 'Shared Model' },
        'beta-special': { name: 'Reasoning Model' },
      },
    },
  },
}));

async function createCaller() {
  const { aiGatewayRouter } = await import('./aiGateway.js');

  return aiGatewayRouter.createCaller({
    token: 'jwt-token',
    timezone: 'utc',
    language: 'en',
    req: {} as any,
    origin: '',
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.findGateway.mockResolvedValue({});
  mocks.getWorkspaceUser.mockResolvedValue({ role: 'owner' });
});

afterEach(() => {
  vi.resetModules();
});

describe('AI Gateway secret boundaries', () => {
  const settings = {
    name: 'Gateway',
    modelApiKey: 'sk-private-upstream',
    customModelBaseUrl: null,
    customModelName: null,
    customModelStrategy: null,
    customModelInputPrice: null,
    customModelOutputPrice: null,
  };
  const gateway = {
    ...settings,
    zeroDataRetention: false,
    id: 'gateway_1',
    workspaceId: createId(),
    createdAt: new Date(),
    updatedAt: new Date(),
  };
  const target = { workspaceId: gateway.workspaceId, gatewayId: gateway.id };

  test('rejects unsafe base URLs before saving, copying or probing them', async () => {
    const input = { ...settings, ...target, customModelBaseUrl: 'http://169.254.169.254' };
    mocks.findGateway.mockResolvedValue({ ...gateway, ...input });
    const caller = await createCaller();
    const error = { code: 'BAD_REQUEST', message: expect.stringContaining('public IP') };

    await expect(caller.create(input)).rejects.toMatchObject(error);
    await expect(caller.update(input)).rejects.toMatchObject(error);
    await expect(caller.testConnection(input)).rejects.toMatchObject(error);
    await expect(caller.duplicate({ ...target, name: 'Copy' })).rejects.toMatchObject(error);
    expect(mocks.createGateway).not.toHaveBeenCalled();
    expect(mocks.updateGateway).not.toHaveBeenCalled();
    expect(mocks.testConnection).not.toHaveBeenCalled();
  });

  test('accepts retention settings on create and preserves them on partial updates', async () => {
    const caller = await createCaller();
    mocks.createGateway.mockResolvedValue({
      ...gateway,
      zeroDataRetention: true,
    });
    mocks.updateGateway.mockResolvedValue(gateway);
    await caller.create({ ...settings, ...target, zeroDataRetention: true });
    expect(mocks.createGateway.mock.calls[0][0].data.zeroDataRetention).toBe(
      true
    );
    await caller.update({ ...settings, ...target });
    expect(
      mocks.updateGateway.mock.calls[0][0].data.zeroDataRetention
    ).toBeUndefined();
    await caller.update({ ...settings, ...target, zeroDataRetention: false });
    expect(mocks.updateGateway.mock.calls[1][0].data.zeroDataRetention).toBe(
      false
    );
  });

  test('trims customModelBaseUrl before validating and saving it', async () => {
    mocks.createGateway.mockResolvedValue({
      ...gateway,
      customModelBaseUrl: 'https://1.1.1.1/v1',
    });
    mocks.updateGateway.mockResolvedValue({
      ...gateway,
      customModelBaseUrl: 'https://1.1.1.1/v1',
    });
    const caller = await createCaller();
    const padded = {
      ...settings,
      ...target,
      customModelBaseUrl: '  https://1.1.1.1/v1  ',
    };

    await caller.create(padded);
    await caller.update(padded);

    expect(mocks.createGateway).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          customModelBaseUrl: 'https://1.1.1.1/v1',
        }),
      })
    );
    expect(mocks.updateGateway).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          customModelBaseUrl: 'https://1.1.1.1/v1',
        }),
      })
    );
  });

  test('does not leak raw DNS lookup errors when validating customModelBaseUrl', async () => {
    const dns = (await import('node:dns/promises')).default;
    const lookup = vi
      .spyOn(dns, 'lookup')
      .mockRejectedValue(
        new Error('getaddrinfo ENOTFOUND secret-service.svc.cluster.local')
      );
    try {
      const caller = await createCaller();
      const caught = await caller
        .create({
          ...settings,
          workspaceId: gateway.workspaceId,
          customModelBaseUrl: 'https://secret-service.svc.cluster.local/v1',
        })
        .catch((error) => error);
      expect(caught).toMatchObject({
        code: 'BAD_REQUEST',
        message: expect.stringContaining('public IP'),
      });
      expect(caught.message).not.toContain('ENOTFOUND');
      expect(caught.message).not.toContain('secret-service.svc.cluster.local');
    } finally {
      lookup.mockRestore();
    }
  });

  test.each(['owner', 'admin', 'write', 'readOnly'])(
    'never returns the stored secret to a %s member',
    async (role) => {
      mocks.getWorkspaceUser.mockResolvedValue({ role });
      mocks.findGateways.mockResolvedValue([gateway]);
      mocks.findGateway.mockResolvedValue(gateway);
      const caller = await createCaller();

      for (const result of [
        await caller.all({ workspaceId: gateway.workspaceId }),
        await caller.info(target),
      ]) {
        const item = Array.isArray(result) ? result[0] : result;
        expect(item).toMatchObject({ id: gateway.id, hasModelApiKey: true });
        expect(item).not.toHaveProperty('modelApiKey');
        expect(JSON.stringify(result)).not.toContain(settings.modelApiKey);
      }
    }
  );

  test('redacts create, update and delete responses and reports an absent key', async () => {
    mocks.createGateway.mockResolvedValue(gateway);
    mocks.updateGateway.mockResolvedValue(gateway);
    mocks.deleteGateway.mockResolvedValue(gateway);
    const caller = await createCaller();
    for (const result of [
      await caller.create({ ...settings, workspaceId: gateway.workspaceId }),
      await caller.update({ ...settings, ...target }),
      await caller.delete(target),
    ]) {
      expect(result).toMatchObject({ hasModelApiKey: true });
      expect(result).not.toHaveProperty('modelApiKey');
      expect(JSON.stringify(result)).not.toContain(settings.modelApiKey);
    }

    mocks.findGateway.mockResolvedValue({ ...gateway, modelApiKey: null });
    expect(await caller.info(target)).toMatchObject({ hasModelApiKey: false });
    mocks.findGateway.mockResolvedValue(null);
    expect(await caller.info(target)).toBeNull();
  });

  test.each([undefined, null, 'sk-replacement'])(
    'preserves, clears or replaces a key explicitly: %s',
    async (modelApiKey) => {
      mocks.updateGateway.mockResolvedValue(gateway);
      const caller = await createCaller();
      const input = JSON.parse(
        JSON.stringify({ ...settings, ...target, modelApiKey })
      );
      await caller.update(input);
      expect(mocks.updateGateway).toHaveBeenCalledWith({
        where: { id: gateway.id, workspaceId: gateway.workspaceId },
        data: {
          ...settings,
          modelApiKey,
          customModelBaseUrl: modelApiKey === undefined ? undefined : null,
        },
      });
    }
  );

  test('carries the saved provider into probes and copies and validates gateway edits', async () => {
    mocks.findGateway.mockResolvedValue({
      ...gateway,
      providerConnection: { provider: 'deepseek' },
    });
    mocks.createGateway.mockResolvedValue({ id: 'copy', name: 'Copy' });
    mocks.testConnection.mockResolvedValue({ model: 'fixture', durationMs: 2 });
    const caller = await createCaller();

    await caller.testConnection({
      ...target,
      customModelBaseUrl: null,
      customModelName: 'fixture',
    });
    expect(mocks.testConnection).toHaveBeenCalledWith(
      expect.objectContaining({
        provider: 'deepseek',
        modelApiKey: settings.modelApiKey,
      })
    );
    const customModelBaseUrl = 'https://1.1.1.1/v1';
    await caller.testConnection({
      ...target,
      customModelBaseUrl,
      customModelName: 'fixture',
      modelApiKey: 'independent-key',
    });
    expect(mocks.testConnection.mock.lastCall?.[0]).toEqual({
      customModelBaseUrl,
      customModelName: 'fixture',
      modelApiKey: 'independent-key',
    });

    await caller.duplicate({ ...target, name: 'Copy' });
    expect(mocks.createGateway).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          providerConnection: { create: { provider: 'deepseek' } },
        }),
      })
    );
    for (const edit of [{ modelApiKey: null }, { customModelBaseUrl }]) {
      await expect(
        caller.update({ ...settings, ...target, ...edit })
      ).rejects.toMatchObject({ code: 'BAD_REQUEST' });
    }
    expect(mocks.updateGateway).not.toHaveBeenCalled();
  });

  test('tests the stored key on the server without returning it', async () => {
    mocks.findGateway.mockResolvedValue(gateway);
    mocks.testConnection.mockResolvedValue({
      model: settings.modelApiKey,
      durationMs: 1,
    });
    const caller = await createCaller();
    const result = await caller.testConnection({
      ...target,
      customModelBaseUrl: null,
      customModelName: null,
    });
    expect(mocks.testConnection).toHaveBeenCalledWith({
      modelApiKey: settings.modelApiKey,
      customModelBaseUrl: null,
      customModelName: null,
    });
    expect(result.model).toBe('[REDACTED]');

    mocks.testConnection.mockRejectedValueOnce(
      new Error(`Provider rejected ${settings.modelApiKey}`)
    );
    await expect(
      caller.testConnection({
        ...target,
        customModelBaseUrl: null,
        customModelName: null,
      })
    ).rejects.toMatchObject({
      code: 'BAD_GATEWAY',
      message: 'Provider rejected [REDACTED]',
    });

    mocks.testConnection.mockClear();
    await expect(
      caller.testConnection({
        ...target,
        modelApiKey: null,
        customModelBaseUrl: null,
        customModelName: null,
      })
    ).rejects.toMatchObject({ code: 'BAD_REQUEST' });
    expect(mocks.testConnection).not.toHaveBeenCalled();
  });

  test('rejects secret updates and connection tests from read-only members', async () => {
    mocks.getWorkspaceUser.mockResolvedValue({ role: 'readOnly' });
    const caller = await createCaller();
    await expect(
      caller.update({ ...settings, ...target })
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(
      caller.testConnection({
        ...target,
        modelApiKey: settings.modelApiKey,
        customModelBaseUrl: null,
        customModelName: null,
      })
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect(mocks.updateGateway).not.toHaveBeenCalled();
    expect(mocks.testConnection).not.toHaveBeenCalled();
  });
});

describe('AI Gateway allowed users access control', () => {
  const settings = {
    name: 'Restricted Gateway',
    modelApiKey: 'sk-private-upstream',
    customModelBaseUrl: null,
    customModelName: null,
    customModelStrategy: null,
    customModelInputPrice: null,
    customModelOutputPrice: null,
  };
  const gateway = {
    ...settings,
    zeroDataRetention: false,
    allowedUserIds: ['user_a'],
    id: 'gateway_restricted',
    workspaceId: createId(),
    createdAt: new Date(),
    updatedAt: new Date(),
  };
  const target = { workspaceId: gateway.workspaceId, gatewayId: gateway.id };

  test('allows workspace admins to create and update deduplicated workspace member allowlists', async () => {
    mocks.getWorkspaceUser.mockResolvedValue({ role: 'admin' });
    mocks.findWorkspaceMembers.mockResolvedValue([
      { userId: 'user_a' },
      { userId: 'user_b' },
    ]);
    mocks.createGateway.mockResolvedValue({
      ...gateway,
      allowedUserIds: ['user_a', 'user_b'],
    });
    mocks.updateGateway.mockResolvedValue({
      ...gateway,
      allowedUserIds: [],
    });

    const caller = await createCaller();
    const created = await caller.create({
      ...settings,
      workspaceId: gateway.workspaceId,
      allowedUserIds: ['user_a', ' user_b ', 'user_a'],
    });

    expect(mocks.findWorkspaceMembers).toHaveBeenCalledWith({
      where: {
        workspaceId: gateway.workspaceId,
        userId: { in: ['user_a', 'user_b'] },
      },
      select: { userId: true },
    });
    expect(mocks.createGateway).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          allowedUserIds: ['user_a', 'user_b'],
        }),
      })
    );
    expect(created.allowedUserIds).toEqual(['user_a', 'user_b']);

    const updated = await caller.update({
      ...settings,
      ...target,
      allowedUserIds: [],
    });

    expect(mocks.updateGateway).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          allowedUserIds: [],
        }),
      })
    );
    expect(mocks.clearGatewayInfoCache).toHaveBeenCalledWith(
      gateway.workspaceId,
      gateway.id
    );
    expect(updated.allowedUserIds).toEqual([]);
  });

  test('preserves allowedUserIds when omitted during update and lets write members edit other fields', async () => {
    mocks.getWorkspaceUser.mockResolvedValue({ role: 'write' });
    mocks.createGateway.mockResolvedValue({ ...gateway, allowedUserIds: [] });
    mocks.updateGateway.mockResolvedValue(gateway);

    const caller = await createCaller();

    await caller.create({
      ...settings,
      workspaceId: gateway.workspaceId,
    });
    expect(mocks.createGateway.mock.calls[0][0].data.allowedUserIds).toBeUndefined();

    await caller.update({
      ...settings,
      ...target,
      name: 'Renamed by writer',
    });
    expect(mocks.updateGateway.mock.calls[0][0].data.allowedUserIds).toBeUndefined();
  });

  test('rejects write members trying to configure or clear allowedUserIds', async () => {
    mocks.getWorkspaceUser.mockResolvedValue({ role: 'write' });
    const caller = await createCaller();

    await expect(
      caller.create({
        ...settings,
        workspaceId: gateway.workspaceId,
        allowedUserIds: ['user_a'],
      })
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });

    await expect(
      caller.update({
        ...settings,
        ...target,
        allowedUserIds: ['user_a'],
      })
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });

    await expect(
      caller.update({
        ...settings,
        ...target,
        allowedUserIds: [],
      })
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });

    expect(mocks.createGateway).not.toHaveBeenCalled();
    expect(mocks.updateGateway).not.toHaveBeenCalled();
  });

  test('rejects allowedUserIds that are not members of the workspace', async () => {
    mocks.getWorkspaceUser.mockResolvedValue({ role: 'owner' });
    mocks.findWorkspaceMembers.mockResolvedValue([{ userId: 'user_a' }]);
    const caller = await createCaller();

    await expect(
      caller.create({
        ...settings,
        workspaceId: gateway.workspaceId,
        allowedUserIds: ['user_a', 'outsider'],
      })
    ).rejects.toMatchObject({
      code: 'BAD_REQUEST',
      message: 'All allowed users must be members of this workspace',
    });

    await expect(
      caller.update({
        ...settings,
        ...target,
        allowedUserIds: ['outsider'],
      })
    ).rejects.toMatchObject({
      code: 'BAD_REQUEST',
      message: 'All allowed users must be members of this workspace',
    });

    expect(mocks.createGateway).not.toHaveBeenCalled();
    expect(mocks.updateGateway).not.toHaveBeenCalled();
  });
});

describe('aiGatewayRouter.modelPricing', () => {
  test('returns all provider options independently of search and limit', async () => {
    const caller = await createCaller();
    const workspaceId = createId();

    for (const search of [undefined, 'no-match']) {
      const result = await caller.modelPricing({
        workspaceId,
        search,
        limit: 1,
      });

      expect(result).toMatchObject({
        availableProviders: [
          { id: 'alpha', name: 'Alpha' },
          { id: 'beta', name: 'Beta' },
        ],
      });
      expect(result.providers.map(({ id }) => id)).toEqual(
        search ? [] : ['alpha']
      );
    }
  });

  test('filters by exact provider before limiting and combines model search', async () => {
    const caller = await createCaller();
    const workspaceId = createId();

    for (const [search, modelId] of [
      [undefined, 'shared-model'],
      ['BETA-SPECIAL', 'beta-special'],
      ['reasoning', 'beta-special'],
    ]) {
      const result = await caller.modelPricing({
        workspaceId,
        providerId: 'beta',
        search,
        limit: 1,
      });

      expect(result.providers).toEqual([
        expect.objectContaining({
          id: 'beta',
          models: [expect.objectContaining({ id: modelId })],
        }),
      ]);
    }

    for (const providerId of ['bet', 'missing']) {
      const result = await caller.modelPricing({ workspaceId, providerId });
      expect(result.providers).toEqual([]);
    }
  });
});

describe('aiGatewayRouter.testConnection', () => {
  test('rejects a gateway outside the current workspace', async () => {
    const workspaceId = createId();
    mocks.findGateway.mockResolvedValue(null);
    const caller = await createCaller();

    await expect(
      caller.testConnection({
        workspaceId,
        gatewayId: 'gateway_1',
        modelApiKey: 'sk-current',
        customModelBaseUrl: 'https://1.1.1.1/v1',
        customModelName: null,
      })
    ).rejects.toMatchObject({
      code: 'NOT_FOUND',
      message: 'AI Gateway not found',
    });

    expect(mocks.findGateway).toHaveBeenCalledWith({
      where: { id: 'gateway_1', workspaceId },
      select: {
        id: true,
        modelApiKey: true,
        providerConnection: { select: { provider: true } },
        customModelBaseUrl: true,
        allowedUserIds: true,
      },
    });
    expect(mocks.testConnection).not.toHaveBeenCalled();
  });

  test('returns only the selected model and duration', async () => {
    const workspaceId = createId();
    mocks.findGateway.mockResolvedValue({ id: 'gateway_1' });
    mocks.testConnection.mockResolvedValue({
      model: 'selected-model',
      durationMs: 42,
    });
    const caller = await createCaller();

    const result = await caller.testConnection({
      workspaceId,
      gatewayId: 'gateway_1',
      modelApiKey: 'sk-current',
      customModelBaseUrl: 'https://1.1.1.1/v1',
      customModelName: 'selected-model',
    });

    expect(mocks.testConnection).toHaveBeenCalledWith({
      modelApiKey: 'sk-current',
      customModelBaseUrl: 'https://1.1.1.1/v1',
      customModelName: 'selected-model',
    });
    expect(result).toEqual({ model: 'selected-model', durationMs: 42 });
    expect(JSON.stringify(result)).not.toContain('sk-current');
  });

  test('redacts the submitted API key from a successful service result', async () => {
    const workspaceId = createId();
    const apiKey = 'sk-sensitive';
    mocks.findGateway.mockResolvedValue({ id: 'gateway_1' });
    mocks.testConnection.mockResolvedValue({
      model: `provider/${apiKey}/model`,
      durationMs: 42,
    });
    const caller = await createCaller();

    const result = await caller.testConnection({
      workspaceId,
      gatewayId: 'gateway_1',
      modelApiKey: apiKey,
      customModelBaseUrl: null,
      customModelName: null,
    });

    expect(result).toEqual({
      model: 'provider/[REDACTED]/model',
      durationMs: 42,
    });
    expect(JSON.stringify(result)).not.toContain(apiKey);
  });

  test('maps upstream failures to a BAD_GATEWAY error', async () => {
    const workspaceId = createId();
    mocks.findGateway.mockResolvedValue({ id: 'gateway_1' });
    mocks.testConnection.mockRejectedValue(new Error('Authentication failed'));
    const caller = await createCaller();

    await expect(
      caller.testConnection({
        workspaceId,
        gatewayId: 'gateway_1',
        modelApiKey: 'sk-current',
        customModelBaseUrl: null,
        customModelName: 'selected-model',
      })
    ).rejects.toMatchObject({
      code: 'BAD_GATEWAY',
      message: 'Authentication failed',
    });
  });
});

describe('aiGatewayRouter.duplicate', () => {
  test('rejects a gateway outside the current workspace', async () => {
    const workspaceId = createId();
    mocks.findGateway.mockResolvedValue(null);
    const caller = await createCaller();

    await expect(
      caller.duplicate({
        workspaceId,
        gatewayId: 'gateway_1',
        name: 'Gateway Copy',
      })
    ).rejects.toMatchObject({
      code: 'NOT_FOUND',
      message: 'AI Gateway not found',
    });

    expect(mocks.findGateway).toHaveBeenCalledWith({
      where: { id: 'gateway_1', workspaceId },
      select: {
        zeroDataRetention: true,
        modelApiKey: true,
        providerConnection: { select: { provider: true } },
        allowedUserIds: true,
        customModelBaseUrl: true,
        customModelName: true,
        customModelStrategy: true,
        customModelInputPrice: true,
        customModelOutputPrice: true,
      },
    });
    expect(mocks.createGateway).not.toHaveBeenCalled();
  });

  test('copies gateway configuration server-side and returns no secret', async () => {
    const workspaceId = createId();
    const apiKey = 'sk-sensitive-duplicate';
    mocks.findGateway.mockResolvedValue({
      zeroDataRetention: true,
      modelApiKey: apiKey,
      allowedUserIds: ['user_allowed'],
      customModelBaseUrl: 'https://1.1.1.1/v1',
      customModelName: 'model-a',
      customModelStrategy: { price: { input: 1 } },
      customModelInputPrice: 2,
      customModelOutputPrice: 3,
    });
    mocks.createGateway.mockResolvedValue({
      id: 'gateway_copy',
      name: 'Gateway Copy',
    });
    const caller = await createCaller();

    const result = await caller.duplicate({
      workspaceId,
      gatewayId: 'gateway_1',
      name: '  Gateway Copy  ',
    });

    expect(mocks.createGateway).toHaveBeenCalledWith({
      data: {
        workspaceId,
        name: 'Gateway Copy',
        zeroDataRetention: true,
        modelApiKey: apiKey,
        allowedUserIds: ['user_allowed'],
        customModelBaseUrl: 'https://1.1.1.1/v1',
        customModelName: 'model-a',
        customModelStrategy: { price: { input: 1 } },
        customModelInputPrice: 2,
        customModelOutputPrice: 3,
      },
      select: { id: true, name: true },
    });
    expect(result).toEqual({ id: 'gateway_copy', name: 'Gateway Copy' });
    expect(JSON.stringify(result)).not.toContain(apiKey);
  });

  test.each([
    ['empty', ''],
    ['whitespace-only', '   '],
    ['overlength', 'a'.repeat(101)],
  ])('rejects a %s gateway name', async (_label, name) => {
    const caller = await createCaller();

    await expect(
      caller.duplicate({
        workspaceId: createId(),
        gatewayId: 'gateway_1',
        name,
      })
    ).rejects.toMatchObject({ code: 'BAD_REQUEST' });

    expect(mocks.findGateway).not.toHaveBeenCalled();
    expect(mocks.createGateway).not.toHaveBeenCalled();
  });
});

describe('aiGatewayRouter.logs', () => {
  test('returns summary fields without reading or returning payloads', async () => {
    const workspaceId = createId();
    const log = createLog('log_1', new Date());
    log.requestPayload = { messages: ['Large request'.repeat(1000)] };
    log.responsePayload = { content: 'Large response'.repeat(1000) };
    mocks.findLogs.mockResolvedValueOnce([log]);
    const caller = await createCaller();

    const result = await caller.logs({ workspaceId, gatewayId: 'gateway_1' });

    expect(result.items).toEqual([
      expect.objectContaining({ id: log.id, price: 0 }),
    ]);
    expect(result.items[0]).not.toHaveProperty('requestPayload');
    expect(result.items[0]).not.toHaveProperty('responsePayload');
    expect(mocks.findLogs.mock.calls[0][0].select).toEqual(summarySelect);
  });

  test('accepts an openedAt date serialized by an HTTP client', async () => {
    const workspaceId = createId();
    const serializedOpenedAt = '2026-09-03T08:00:00.000Z';
    mocks.findLogs.mockResolvedValue([]);
    const caller = await createCaller();

    await caller.logs({
      workspaceId,
      gatewayId: 'gateway_1',
      openedAt: serializedOpenedAt as unknown as Date,
      limit: 100,
    });

    expect(mocks.findLogs).toHaveBeenCalledWith({
      where: {
        workspaceId,
        gatewayId: 'gateway_1',
        createdAt: { gte: new Date(serializedOpenedAt) },
      },
      take: 101,
      select: summarySelect,
      cursor: undefined,
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    });
  });

  test('filters from open time, paginates chronologically, and refreshes pending rows', async () => {
    const workspaceId = createId();
    const openedAt = new Date('2026-09-03T08:00:00Z');
    const freshLogs = Array.from({ length: 101 }, (_, index) =>
      createLog(`log_${index}`, new Date(openedAt.getTime() + index))
    );
    const completedPendingLog = createLog(
      'pending_1',
      new Date(openedAt.getTime() + 1),
      'Success'
    );
    mocks.findLogs
      .mockResolvedValueOnce(freshLogs)
      .mockResolvedValueOnce([completedPendingLog]);
    const caller = await createCaller();

    const result = await caller.logs({
      workspaceId,
      gatewayId: 'gateway_1',
      openedAt,
      pendingIds: ['pending_1'],
      limit: 100,
    });

    expect(mocks.findLogs).toHaveBeenNthCalledWith(1, {
      where: {
        workspaceId,
        gatewayId: 'gateway_1',
        createdAt: { gte: openedAt },
      },
      take: 101,
      select: summarySelect,
      cursor: undefined,
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    });
    expect(mocks.findLogs).toHaveBeenNthCalledWith(2, {
      where: {
        workspaceId,
        gatewayId: 'gateway_1',
        createdAt: { gte: openedAt },
        id: { in: ['pending_1'] },
      },
      select: summarySelect,
    });
    expect(result.nextCursor).toBe('log_100');
    const { requestPayload, responsePayload, ...summary } = completedPendingLog;
    expect(result.items).toContainEqual(summary);
    for (const item of result.items) {
      expect(item).not.toHaveProperty('requestPayload');
      expect(item).not.toHaveProperty('responsePayload');
    }
  });
});

describe('aiGatewayRouter.logDetail', () => {
  test('loads payloads only for a log in the requested workspace and gateway', async () => {
    const workspaceId = createId();
    const log = createLog('log_1', new Date(), 'Success');
    log.requestPayload = { messages: [{ role: 'user', content: 'Hola' }] };
    log.responsePayload = { content: 'Respuesta' };
    mocks.findLog.mockResolvedValueOnce(log);
    const caller = await createCaller();

    const result = await caller.logDetail({
      workspaceId,
      gatewayId: 'gateway_1',
      logId: log.id,
    });

    expect(mocks.findLog).toHaveBeenCalledWith({
      where: { workspaceId, gatewayId: 'gateway_1', id: log.id },
    });
    expect(result).toEqual(log);
  });

  test('does not return a log outside the requested workspace or gateway', async () => {
    mocks.findLog.mockResolvedValueOnce(null);
    const caller = await createCaller();

    await expect(
      caller.logDetail({
        workspaceId: createId(),
        gatewayId: 'gateway_1',
        logId: 'missing',
      })
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });
});

describe('AI Gateway stored key exfiltration & quotaAlert workspace ownership', () => {
  const settings = {
    name: 'Gateway',
    customModelBaseUrl: 'https://1.1.1.1/v1',
    customModelName: null,
    customModelStrategy: null,
    customModelInputPrice: null,
    customModelOutputPrice: null,
  };

  test('testConnection rejects changing customModelBaseUrl when reusing stored modelApiKey', async () => {
    const workspaceId = createId();
    mocks.findGateway.mockResolvedValue({
      id: 'gateway_1',
      modelApiKey: 'sk-stored-secret',
      customModelBaseUrl: 'https://1.1.1.1/v1',
      allowedUserIds: [],
    });
    const caller = await createCaller();

    await expect(
      caller.testConnection({
        workspaceId,
        gatewayId: 'gateway_1',
        customModelBaseUrl: 'https://8.8.8.8/v1',
        customModelName: null,
      })
    ).rejects.toMatchObject({
      code: 'BAD_REQUEST',
      message: 'Model API Key is required when changing custom model base URL',
    });

    expect(mocks.testConnection).not.toHaveBeenCalled();
  });

  test('testConnection rejects non-admin caller outside allowedUserIds when reusing stored modelApiKey', async () => {
    const workspaceId = createId();
    mocks.getWorkspaceUser.mockResolvedValue({ role: 'write' });
    mocks.findGateway.mockResolvedValue({
      id: 'gateway_1',
      modelApiKey: 'sk-stored-secret',
      customModelBaseUrl: 'https://1.1.1.1/v1',
      allowedUserIds: ['other-user'],
    });
    const caller = await createCaller();

    await expect(
      caller.testConnection({
        workspaceId,
        gatewayId: 'gateway_1',
        customModelBaseUrl: 'https://1.1.1.1/v1',
        customModelName: null,
      })
    ).rejects.toMatchObject({
      code: 'FORBIDDEN',
    });

    expect(mocks.testConnection).not.toHaveBeenCalled();
  });

  test('update rejects changing customModelBaseUrl without modelApiKey when a key is stored', async () => {
    const workspaceId = createId();
    mocks.findGateway.mockResolvedValue({
      modelApiKey: 'sk-stored-secret',
      customModelBaseUrl: 'https://1.1.1.1/v1',
    });
    const caller = await createCaller();

    await expect(
      caller.update({
        ...settings,
        workspaceId,
        gatewayId: 'gateway_1',
        customModelBaseUrl: 'https://8.8.8.8/v1',
      })
    ).rejects.toMatchObject({
      code: 'BAD_REQUEST',
      message: 'Model API Key is required when changing custom model base URL',
    });

    expect(mocks.updateGateway).not.toHaveBeenCalled();
  });

  test('update allows changing customModelBaseUrl when a new modelApiKey is provided', async () => {
    const workspaceId = createId();
    const updatedGateway = {
      ...settings,
      id: 'gateway_1',
      workspaceId,
      modelApiKey: 'sk-new-key',
      customModelBaseUrl: 'https://8.8.8.8/v1',
      zeroDataRetention: false,
      allowedUserIds: [],
      createdAt: new Date(),
      updatedAt: new Date(),
    };
    mocks.updateGateway.mockResolvedValue(updatedGateway);
    const caller = await createCaller();

    const result = await caller.update({
      ...settings,
      workspaceId,
      gatewayId: 'gateway_1',
      modelApiKey: 'sk-new-key',
      customModelBaseUrl: 'https://8.8.8.8/v1',
    });

    expect(result).toMatchObject({ id: 'gateway_1', hasModelApiKey: true });
    expect(mocks.updateGateway).toHaveBeenCalledOnce();
  });

  test('quotaAlert.upsert verifies gatewayId and notificationId belong to workspace', async () => {
    const workspaceId = createId();
    const caller = await createCaller();

    mocks.findGateway.mockResolvedValueOnce(null);
    await expect(
      caller.quotaAlert.upsert({
        workspaceId,
        gatewayId: 'other_gateway',
        dailyQuota: 10,
        enabled: true,
        notificationId: null,
      })
    ).rejects.toMatchObject({ code: 'NOT_FOUND', message: 'AI Gateway not found' });
    expect(mocks.upsertQuotaAlert).not.toHaveBeenCalled();

    mocks.findGateway.mockResolvedValueOnce({ id: 'gateway_1' });
    mocks.findNotification.mockResolvedValueOnce(null);
    await expect(
      caller.quotaAlert.upsert({
        workspaceId,
        gatewayId: 'gateway_1',
        dailyQuota: 10,
        enabled: true,
        notificationId: 'other_notification',
      })
    ).rejects.toMatchObject({
      code: 'BAD_REQUEST',
      message: 'Notification not found in this workspace',
    });
    expect(mocks.upsertQuotaAlert).not.toHaveBeenCalled();

    mocks.findGateway.mockResolvedValueOnce({ id: 'gateway_1' });
    mocks.findNotification.mockResolvedValueOnce({ id: 'notif_1' });
    mocks.upsertQuotaAlert.mockResolvedValueOnce({
      id: 'alert_1',
      dailyQuota: 10,
      enabled: true,
      notificationId: 'notif_1',
    });

    const result = await caller.quotaAlert.upsert({
      workspaceId,
      gatewayId: 'gateway_1',
      dailyQuota: 10,
      enabled: true,
      notificationId: 'notif_1',
    });

    expect(result).toEqual({
      id: 'alert_1',
      dailyQuota: 10,
      enabled: true,
      notificationId: 'notif_1',
    });
  });
});

const summarySelect = {
  id: true,
  workspaceId: true,
  gatewayId: true,
  inputToken: true,
  outputToken: true,
  cacheReadInputToken: true,
  cacheWriteInputToken: true,
  stream: true,
  modelName: true,
  modelProvider: true,
  status: true,
  finishReason: true,
  duration: true,
  ttft: true,
  tpot: true,
  price: true,
  userId: true,
  createdAt: true,
  updatedAt: true,
};

function createLog(id: string, createdAt: Date, status = 'Pending') {
  return {
    id,
    workspaceId: 'workspace_1',
    gatewayId: 'gateway_1',
    inputToken: 0,
    outputToken: 0,
    cacheReadInputToken: 0,
    cacheWriteInputToken: 0,
    stream: true,
    modelName: 'gpt-5',
    modelProvider: 'openai',
    status,
    finishReason: status === 'Success' ? 'stop' : null,
    duration: 0,
    ttft: -1,
    tpot: -1,
    price: 0,
    requestPayload: {},
    responsePayload: {},
    userId: null,
    createdAt,
    updatedAt: createdAt,
  };
}
