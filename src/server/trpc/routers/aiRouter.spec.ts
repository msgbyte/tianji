import { createId } from '@paralleldrive/cuid2';
import { AIGatewayLogsStatus, AIRouterLogsStatus } from '@prisma/client';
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
    getWorkspaceUser: vi.fn(
      async (): Promise<{ role: string } | null> => ({ role: 'owner' })
    ),
    promStartTimer: vi.fn(() => endRequest),
    transaction: vi.fn(),
    prisma: {
      workspaceAuditLog: { create: vi.fn() },
      aIRouter: { findFirst: vi.fn(), findMany: vi.fn() },
      aIRouterTier: { findMany: vi.fn(), deleteMany: vi.fn(), create: vi.fn() },
      aIRouterNode: { createMany: vi.fn() },
      aIRouterLogs: {
        findMany: vi.fn(),
      },
      aIGateway: {
        findMany: vi.fn(),
      },
      aIGatewayLogs: {
        findMany: vi.fn(),
      },
      workspacesOnUsers: {
        findMany: vi.fn(),
      },
    },
  };
});

vi.mock('../../middleware/auth.js', () => ({
  jwtVerify: mocks.jwtVerify,
}));

vi.mock('../../model/auth.js', () => ({
  authConfig: {},
}));

vi.mock('../../model/user.js', () => ({
  verifyUserApiKey: vi.fn(),
}));

vi.mock('../../model/workspace.js', () => ({
  getWorkspaceUser: mocks.getWorkspaceUser,
}));

vi.mock('../../utils/prometheus/client.js', () => ({
  promTrpcRequest: {
    startTimer: mocks.promStartTimer,
  },
}));

vi.mock('../../model/_client.js', () => ({
  prisma: { ...mocks.prisma, $transaction: mocks.transaction },
}));

async function createCaller() {
  const { aiRouterRouter } = await import('./aiRouter.js');

  return aiRouterRouter.createCaller({
    token: 'jwt-token',
    timezone: 'utc',
    language: 'en',
    req: {} as any,
    origin: '',
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.getWorkspaceUser.mockResolvedValue({ role: 'owner' });
  mocks.transaction.mockImplementation((callback) => callback(mocks.prisma));
});

afterEach(() => {
  vi.resetModules();
});

test('omits gateway secrets from router options, nested info and saved tiers', async () => {
  const workspaceId = createId();
  const timestamps = { createdAt: new Date(), updatedAt: new Date() };
  const gateway = {
    ...timestamps,
    id: 'gateway_1',
    workspaceId,
    name: 'Gateway',
    zeroDataRetention: false,
    modelApiKey: 'sk-private-upstream',
    customModelInputPrice: null,
    customModelOutputPrice: null,
    customModelStrategy: null,
  };
  const node = {
    ...timestamps,
    id: 'node_1',
    workspaceId,
    routerId: 'router_1',
    tierId: 'tier_1',
    gatewayId: gateway.id,
    provider: 'openai' as const,
    order: 0,
    enabled: true,
    weight: 100,
    timeoutMs: 30000,
    retryableStatusCodes: [],
    failOnEmptyContent: false,
    circuitFailureThreshold: 3,
    circuitCooldownMs: 60000,
    gateway,
  };
  const tier = {
    ...timestamps,
    id: 'tier_1',
    workspaceId,
    routerId: 'router_1',
    order: 0,
    nodes: [node],
  };
  const router = {
    ...timestamps,
    id: 'router_1',
    workspaceId,
    name: 'Router',
    enabled: true,
    tiers: [tier],
  };
  mocks.prisma.aIGateway.findMany.mockResolvedValue([gateway]);
  mocks.prisma.aIRouter.findFirst.mockResolvedValue(router);
  mocks.prisma.aIRouterTier.findMany.mockResolvedValue([tier]);
  mocks.prisma.aIRouterTier.create.mockResolvedValue(tier);
  mocks.getWorkspaceUser.mockResolvedValue({ role: 'readOnly' });
  const caller = await createCaller();
  const options = await caller.compatibleGateways({ workspaceId });
  const info = await caller.info({ workspaceId, routerId: router.id });
  mocks.getWorkspaceUser.mockResolvedValue({ role: 'write' });
  const tiers = await caller.replaceTiers({
    workspaceId,
    routerId: router.id,
    tiers: [{ order: 0, nodes: [node] }],
  });
  for (const result of [options, info, tiers]) {
    expect(JSON.stringify(result)).not.toContain(gateway.modelApiKey);
    expect(JSON.stringify(result)).not.toContain('"modelApiKey"');
  }
  for (const result of [
    options[0],
    info?.tiers[0].nodes[0].gateway,
    tiers[0].nodes[0].gateway,
  ]) {
    expect(result).toMatchObject({ id: gateway.id, hasModelApiKey: true });
  }
});

describe('aiRouterRouter.logs', () => {
  test('does not query gateways while listing router logs', async () => {
    const workspaceId = createId();
    const createdAt = new Date('2026-06-28T00:00:00.000Z');

    mocks.prisma.aIRouterLogs.findMany.mockResolvedValue([
      {
        id: 'router_log_1',
        workspaceId,
        routerId: 'router_1',
        protocol: 'openai-chat',
        status: AIRouterLogsStatus.Success,
        finalGatewayId: 'gateway_1',
        finalGatewayLogId: 'gateway_log_1',
        attemptGatewayIds: ['gateway_1'],
        attemptGatewayLogIds: ['gateway_log_1'],
        attemptErrors: null,
        attemptCount: 1,
        duration: 123,
        createdAt,
      },
    ]);

    const caller = await createCaller();

    const result = await caller.logs({
      workspaceId,
      routerId: 'router_1',
      limit: 20,
    });

    expect(mocks.prisma.aIGateway.findMany).not.toHaveBeenCalled();
    expect(result.items[0]).toMatchObject({
      finalGatewayId: 'gateway_1',
      finalGatewayLogId: 'gateway_log_1',
    });
    expect('finalGateway' in result.items[0]).toBe(false);
  });
});

describe('aiRouterRouter circuit breaker controls', () => {
  test('persists circuit breaker settings in replaceTiers and resets stale circuit state', async () => {
    const workspaceId = createId();
    const timestamps = { createdAt: new Date(), updatedAt: new Date() };
    const { recordAIRouterNodeCircuitFailure, resetAIRouterCircuitBreaker } =
      await import('../../model/aiRouter.js');
    await resetAIRouterCircuitBreaker();

    const gateway = {
      ...timestamps,
      id: 'gateway_cb_1',
      workspaceId,
      name: 'Gateway CB',
      zeroDataRetention: false,
      modelApiKey: 'sk-test',
      customModelInputPrice: null,
      customModelOutputPrice: null,
      customModelStrategy: null,
    };
    const savedNode = {
      ...timestamps,
      id: 'node_cb_new',
      workspaceId,
      routerId: 'router_cb',
      tierId: 'tier_cb',
      gatewayId: gateway.id,
      provider: 'openai' as const,
      order: 0,
      enabled: true,
      weight: 100,
      modelOverride: null,
      timeoutMs: 30000,
      retryableStatusCodes: [429, 503],
      failOnEmptyContent: false,
      circuitFailureThreshold: 2,
      circuitCooldownMs: 45000,
      gateway,
    };
    const tier = {
      ...timestamps,
      id: 'tier_cb',
      workspaceId,
      routerId: 'router_cb',
      order: 0,
      nodes: [savedNode],
    };

    await recordAIRouterNodeCircuitFailure(
      {
        id: 'node_cb_old',
        routerId: 'router_cb',
        circuitFailureThreshold: 1,
        circuitCooldownMs: 60000,
      },
      { errorMessage: 'old outage' }
    );

    mocks.prisma.aIRouter.findFirst.mockResolvedValue({
      id: 'router_cb',
      workspaceId,
      name: 'Router CB',
      enabled: true,
    });
    mocks.prisma.aIGateway.findMany.mockResolvedValue([gateway]);
    mocks.prisma.aIRouterTier.create.mockResolvedValue(tier);
    mocks.prisma.aIRouterTier.findMany.mockResolvedValue([tier]);

    const caller = await createCaller();
    await caller.replaceTiers({
      workspaceId,
      routerId: 'router_cb',
      tiers: [
        {
          order: 0,
          nodes: [
            {
              gatewayId: gateway.id,
              provider: 'openai',
              order: 0,
              enabled: true,
              weight: 100,
              modelOverride: null,
              timeoutMs: 30000,
              retryableStatusCodes: [429, 503],
              failOnEmptyContent: false,
              circuitFailureThreshold: 2,
              circuitCooldownMs: 45000,
            },
          ],
        },
      ],
    });

    expect(mocks.prisma.aIRouterNode.createMany).toHaveBeenCalledWith({
      data: [
        expect.objectContaining({
          gatewayId: gateway.id,
          circuitFailureThreshold: 2,
          circuitCooldownMs: 45000,
        }),
      ],
    });

    // Old node circuit entry should be cleared when tiers are replaced.
    mocks.prisma.aIRouter.findFirst.mockResolvedValue({
      id: 'router_cb',
      nodes: [
        {
          id: 'node_cb_old',
          routerId: 'router_cb',
          circuitFailureThreshold: 1,
          circuitCooldownMs: 60000,
        },
      ],
    });
    const statuses = await caller.circuitStatus({
      workspaceId,
      routerId: 'router_cb',
    });
    expect(statuses[0].state).toBe('closed');
  });

  test('reports node circuit statuses and resets a single node or whole router', async () => {
    const workspaceId = createId();
    const { recordAIRouterNodeCircuitFailure, resetAIRouterCircuitBreaker } =
      await import('../../model/aiRouter.js');
    await resetAIRouterCircuitBreaker();

    const node1 = {
      id: 'node_status_1',
      routerId: 'router_status',
      circuitFailureThreshold: 1,
      circuitCooldownMs: 60000,
    };
    const node2 = {
      id: 'node_status_2',
      routerId: 'router_status',
      circuitFailureThreshold: 1,
      circuitCooldownMs: 60000,
    };

    await recordAIRouterNodeCircuitFailure(node1, { errorMessage: 'HTTP 503' });
    await recordAIRouterNodeCircuitFailure(node2, { errorMessage: 'timeout' });

    mocks.prisma.aIRouter.findFirst.mockResolvedValue({
      id: 'router_status',
      nodes: [node1, node2],
    });

    const caller = await createCaller();
    const statusesBefore = await caller.circuitStatus({
      workspaceId,
      routerId: 'router_status',
    });

    expect(statusesBefore).toEqual([
      expect.objectContaining({
        nodeId: 'node_status_1',
        state: 'open',
        consecutiveFailures: 1,
        lastError: 'HTTP 503',
      }),
      expect.objectContaining({
        nodeId: 'node_status_2',
        state: 'open',
        consecutiveFailures: 1,
        lastError: 'timeout',
      }),
    ]);

    const resetSingle = await caller.resetCircuit({
      workspaceId,
      routerId: 'router_status',
      nodeId: 'node_status_1',
    });
    expect(resetSingle).toEqual({ resetCount: 1 });

    const statusesAfterSingle = await caller.circuitStatus({
      workspaceId,
      routerId: 'router_status',
    });
    expect(statusesAfterSingle.map((s) => s.state)).toEqual(['closed', 'open']);

    await expect(
      caller.resetCircuit({
        workspaceId,
        routerId: 'router_status',
        nodeId: 'node_other_router',
      })
    ).rejects.toThrow('AI router node not found: node_other_router');

    const resetAll = await caller.resetCircuit({
      workspaceId,
      routerId: 'router_status',
    });
    expect(resetAll).toEqual({ resetCount: 1 });

    const statusesAfterAll = await caller.circuitStatus({
      workspaceId,
      routerId: 'router_status',
    });
    expect(statusesAfterAll.map((s) => s.state)).toEqual(['closed', 'closed']);
  });
});

describe('aiRouterRouter.recentFlow', () => {
  test('returns merged workspace routed and direct AI flow items with workspace scoping', async () => {
    const workspaceId = createId();
    const now = new Date('2026-12-02T12:00:00.000Z');

    mocks.prisma.aIRouterLogs.findMany.mockResolvedValue([
      {
        id: 'rl_1',
        routerId: 'router_1',
        protocol: 'openai-chat',
        status: AIRouterLogsStatus.Success,
        finalGatewayId: 'gw_1',
        finalGatewayLogId: 'gwl_1',
        attemptGatewayIds: ['gw_1'],
        attemptGatewayLogIds: ['gwl_1'],
        attemptCount: 1,
        duration: 320,
        createdAt: now,
      },
    ]);
    mocks.prisma.aIGatewayLogs.findMany.mockResolvedValue([
      {
        id: 'gwl_1',
        gatewayId: 'gw_1',
        modelName: 'gpt-5',
        modelProvider: 'openai',
        status: AIGatewayLogsStatus.Success,
        duration: 300,
        ttft: 140,
        inputToken: 50,
        outputToken: 60,
        price: '0.005',
        userId: 'user_1',
        createdAt: now,
      },
    ]);
    mocks.prisma.aIRouter.findMany.mockResolvedValue([
      { id: 'router_1', name: 'Primary Router' },
    ]);
    mocks.prisma.aIGateway.findMany.mockResolvedValue([
      { id: 'gw_1', name: 'OpenAI Main' },
    ]);
    mocks.prisma.workspacesOnUsers.findMany.mockResolvedValue([
      { userId: 'user_1', user: { nickname: 'Elena', username: 'elena' } },
    ]);

    const caller = await createCaller();
    const result = await caller.recentFlow({ workspaceId, limit: 100 });

    expect(result.workspaceId).toBe(workspaceId);
    expect(result.limit).toBe(100);
    expect(result.items).toHaveLength(1);
    expect(result.items[0]).toMatchObject({
      id: 'router:rl_1',
      kind: 'routed',
      userLabel: 'Elena',
      routerName: 'Primary Router',
      gatewayName: 'OpenAI Main',
      createdAt: now.toISOString(),
    });
    expect(mocks.prisma.aIGateway.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { workspaceId },
      })
    );
    expect(mocks.prisma.aIGatewayLogs.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          workspaceId,
          gatewayId: { in: ['gw_1'] },
          status: { not: AIGatewayLogsStatus.Pending },
        }),
      })
    );
    expect(mocks.prisma.aIRouterLogs.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { workspaceId },
      })
    );
    expect(mocks.prisma.aIRouter.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { workspaceId, id: { in: ['router_1'] } },
      })
    );
    expect(mocks.prisma.workspacesOnUsers.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { workspaceId, userId: { in: ['user_1'] } },
      })
    );
  });

  test('uses default limit of 100 and allows readOnly workspace members', async () => {
    const workspaceId = createId();
    mocks.getWorkspaceUser.mockResolvedValue({ role: 'readOnly' });
    mocks.prisma.aIGateway.findMany.mockResolvedValue([]);
    mocks.prisma.aIRouterLogs.findMany.mockResolvedValue([]);

    const caller = await createCaller();
    const result = await caller.recentFlow({ workspaceId });

    expect(result.workspaceId).toBe(workspaceId);
    expect(result.limit).toBe(100);
    expect(result.items).toEqual([]);
    expect(mocks.prisma.aIGatewayLogs.findMany).not.toHaveBeenCalled();
  });

  test('rejects non-workspace members with FORBIDDEN before querying logs', async () => {
    const workspaceId = createId();
    mocks.getWorkspaceUser.mockResolvedValue(null);

    const caller = await createCaller();

    await expect(caller.recentFlow({ workspaceId })).rejects.toMatchObject({
      code: 'FORBIDDEN',
    });
    expect(mocks.prisma.aIGateway.findMany).not.toHaveBeenCalled();
    expect(mocks.prisma.aIGatewayLogs.findMany).not.toHaveBeenCalled();
    expect(mocks.prisma.aIRouterLogs.findMany).not.toHaveBeenCalled();
  });

  test('rejects invalid limit inputs via Zod validation', async () => {
    const workspaceId = createId();
    const caller = await createCaller();

    for (const invalidLimit of [0, 101, 12.5]) {
      await expect(
        caller.recentFlow({ workspaceId, limit: invalidLimit })
      ).rejects.toMatchObject({
        code: 'BAD_REQUEST',
      });
    }
    expect(mocks.prisma.aIGateway.findMany).not.toHaveBeenCalled();
    expect(mocks.prisma.aIRouterLogs.findMany).not.toHaveBeenCalled();
  });
});
