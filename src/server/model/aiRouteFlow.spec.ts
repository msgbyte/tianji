import { AIGatewayLogsStatus, AIRouterLogsStatus, Prisma } from '@prisma/client';
import { beforeEach, describe, expect, test, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  prisma: {
    aIRouterLogs: { findMany: vi.fn() },
    aIGatewayLogs: { findMany: vi.fn() },
    aIRouter: { findMany: vi.fn() },
    aIGateway: { findMany: vi.fn() },
    workspacesOnUsers: { findMany: vi.fn() },
  },
}));

vi.mock('./_client.js', () => ({
  prisma: mocks.prisma,
}));

import { getWorkspaceRecentAIRouteFlow } from './aiRouteFlow.js';

describe('getWorkspaceRecentAIRouteFlow', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.prisma.aIRouterLogs.findMany.mockResolvedValue([]);
    mocks.prisma.aIGatewayLogs.findMany.mockResolvedValue([]);
    mocks.prisma.aIRouter.findMany.mockResolvedValue([]);
    mocks.prisma.aIGateway.findMany.mockResolvedValue([]);
    mocks.prisma.workspacesOnUsers.findMany.mockResolvedValue([]);
  });

  test('merges routed and direct logs, queries finalized gateway logs before router logs, and resolves labels', async () => {
    const workspaceId = 'ws_1';
    const t3 = new Date('2026-12-02T12:00:30.000Z');
    const t2 = new Date('2026-12-02T12:00:20.000Z');
    const t1 = new Date('2026-12-02T12:00:10.000Z');
    const t0 = new Date('2026-12-02T12:00:05.000Z');
    const callOrder: string[] = [];

    mocks.prisma.aIGateway.findMany.mockImplementation(async () => {
      callOrder.push('aIGateway.findMany');
      return [
        { id: 'gw_1', name: 'Claude Gateway' },
        { id: 'gw_2', name: 'OpenAI Gateway' },
      ];
    });

    mocks.prisma.aIGatewayLogs.findMany
      .mockImplementationOnce(async () => {
        callOrder.push('aIGatewayLogs.findMany:initial');
        return [
          // Linked to rl_failover -> must NOT appear as direct
          {
            id: 'gwl_attempt_2',
            gatewayId: 'gw_2',
            modelName: 'gpt-5',
            modelProvider: 'openai',
            status: AIGatewayLogsStatus.Success,
            duration: 510,
            ttft: 320,
            inputToken: 100,
            outputToken: 200,
            price: new Prisma.Decimal('0.012'),
            userId: 'user_1',
            createdAt: t3,
          },
          // Direct call by anonymous caller
          {
            id: 'gwl_direct_1',
            gatewayId: 'gw_1',
            modelName: 'claude-sonnet-4',
            modelProvider: 'anthropic',
            status: AIGatewayLogsStatus.Success,
            duration: 420,
            ttft: 280,
            inputToken: 80,
            outputToken: 120,
            price: new Prisma.Decimal('0.008'),
            userId: null,
            createdAt: t2,
          },
        ];
      })
      // Extra lookup for gwl_attempt_1 referenced by rl_failover
      .mockImplementationOnce(async () => {
        callOrder.push('aIGatewayLogs.findMany:extra');
        return [
          {
            id: 'gwl_attempt_1',
            gatewayId: 'gw_1',
            modelName: 'claude-sonnet-4',
            modelProvider: 'anthropic',
            status: AIGatewayLogsStatus.Failed,
            duration: 300,
            ttft: -1,
            inputToken: 50,
            outputToken: 0,
            price: new Prisma.Decimal('0.001'),
            userId: 'user_1',
            createdAt: t1,
          },
        ];
      });

    mocks.prisma.aIRouterLogs.findMany.mockImplementation(async () => {
      callOrder.push('aIRouterLogs.findMany');
      return [
        {
          id: 'rl_failover',
          routerId: 'router_1',
          protocol: 'openai-chat',
          status: AIRouterLogsStatus.Success,
          finalGatewayId: 'gw_2',
          finalGatewayLogId: 'gwl_attempt_2',
          attemptGatewayIds: ['gw_1', 'gw_2'],
          attemptGatewayLogIds: ['gwl_attempt_1', 'gwl_attempt_2'],
          attemptCount: 2,
          duration: 840,
          createdAt: t3,
        },
        {
          id: 'rl_no_gw_fail',
          routerId: 'router_1',
          protocol: 'anthropic-messages',
          status: AIRouterLogsStatus.Failed,
          finalGatewayId: null,
          finalGatewayLogId: null,
          attemptGatewayIds: [],
          attemptGatewayLogIds: [],
          attemptCount: 0,
          duration: 35,
          createdAt: t0,
        },
      ];
    });

    mocks.prisma.aIRouter.findMany.mockResolvedValue([
      { id: 'router_1', name: 'Chat Primary' },
    ]);
    mocks.prisma.workspacesOnUsers.findMany.mockResolvedValue([
      {
        userId: 'user_1',
        user: { nickname: 'Lucia Vega', username: 'lvega' },
      },
    ]);

    const result = await getWorkspaceRecentAIRouteFlow({
      workspaceId,
      limit: 100,
    });

    // Strict query ordering prevents MVCC commit-order race and reuses gateway map
    expect(callOrder).toEqual([
      'aIGateway.findMany',
      'aIGatewayLogs.findMany:initial',
      'aIRouterLogs.findMany',
      'aIGatewayLogs.findMany:extra',
    ]);
    expect(mocks.prisma.aIGateway.findMany).toHaveBeenCalledTimes(1);
    expect(mocks.prisma.aIGatewayLogs.findMany).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        where: {
          workspaceId,
          gatewayId: { in: ['gw_1', 'gw_2'] },
          status: { not: AIGatewayLogsStatus.Pending },
        },
        take: 100,
      })
    );

    expect(result.workspaceId).toBe(workspaceId);
    expect(result.limit).toBe(100);
    expect(result.items).toHaveLength(3);

    // 1. Failover routed item
    expect(result.items[0]).toMatchObject({
      id: 'router:rl_failover',
      kind: 'routed',
      status: 'Success',
      isFailover: true,
      userId: 'user_1',
      userLabel: 'Lucia Vega',
      routerId: 'router_1',
      routerName: 'Chat Primary',
      gatewayId: 'gw_2',
      gatewayName: 'OpenAI Gateway',
      attemptCount: 2,
      modelName: 'gpt-5',
      ttft: 320,
      inputToken: 150,
      outputToken: 200,
      createdAt: t3.toISOString(),
    });
    expect(result.items[0].price).toBeCloseTo(0.013, 6);

    // 2. Direct anonymous item
    expect(result.items[1]).toMatchObject({
      id: 'gateway:gwl_direct_1',
      kind: 'direct',
      status: 'Success',
      isFailover: false,
      userId: null,
      userLabel: null,
      routerId: null,
      routerName: null,
      gatewayId: 'gw_1',
      gatewayName: 'Claude Gateway',
      modelName: 'claude-sonnet-4',
      ttft: 280,
      price: 0.008,
      createdAt: t2.toISOString(),
    });

    // 3. Router failed before reaching gateway
    expect(result.items[2]).toMatchObject({
      id: 'router:rl_no_gw_fail',
      kind: 'routed',
      status: 'Failed',
      isFailover: false,
      userId: null,
      userLabel: null,
      routerId: 'router_1',
      routerName: 'Chat Primary',
      gatewayId: null,
      gatewayName: null,
      duration: 35,
      createdAt: t0.toISOString(),
    });

    // Verify missing gateway log fetch was scoped to workspaceId
    expect(mocks.prisma.aIGatewayLogs.findMany).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        where: {
          workspaceId,
          id: { in: ['gwl_attempt_1'] },
        },
      })
    );
  });

  test('returns empty items cleanly and skips AIGatewayLogs and metadata queries when workspace has no gateways', async () => {
    const result = await getWorkspaceRecentAIRouteFlow({
      workspaceId: 'ws_empty',
    });

    expect(result.items).toEqual([]);
    expect(result.limit).toBe(100);
    expect(mocks.prisma.aIGateway.findMany).toHaveBeenCalledTimes(1);
    expect(mocks.prisma.aIGatewayLogs.findMany).not.toHaveBeenCalled();
    expect(mocks.prisma.aIRouter.findMany).not.toHaveBeenCalled();
    expect(mocks.prisma.workspacesOnUsers.findMany).not.toHaveBeenCalled();
  });

  test('enforces requested limit after merging routed and direct entries', async () => {
    mocks.prisma.aIGateway.findMany.mockResolvedValue([
      { id: 'g1', name: 'Gateway One' },
    ]);
    mocks.prisma.aIRouterLogs.findMany.mockResolvedValue([
      {
        id: 'rl_1',
        routerId: 'r1',
        protocol: 'openai-chat',
        status: AIRouterLogsStatus.Success,
        finalGatewayId: 'g1',
        finalGatewayLogId: null,
        attemptGatewayIds: ['g1'],
        attemptGatewayLogIds: [],
        attemptCount: 1,
        duration: 100,
        createdAt: new Date('2026-12-02T12:00:05.000Z'),
      },
      {
        id: 'rl_2',
        routerId: 'r1',
        protocol: 'openai-chat',
        status: AIRouterLogsStatus.Success,
        finalGatewayId: 'g1',
        finalGatewayLogId: null,
        attemptGatewayIds: ['g1'],
        attemptGatewayLogIds: [],
        attemptCount: 1,
        duration: 110,
        createdAt: new Date('2026-12-02T12:00:02.000Z'),
      },
    ]);
    mocks.prisma.aIGatewayLogs.findMany.mockResolvedValue([
      {
        id: 'gl_1',
        gatewayId: 'g1',
        modelName: 'gpt-5',
        modelProvider: 'openai',
        status: AIGatewayLogsStatus.Success,
        duration: 90,
        ttft: 40,
        inputToken: 10,
        outputToken: 10,
        price: 0.001,
        userId: null,
        createdAt: new Date('2026-12-02T12:00:04.000Z'),
      },
    ]);

    const result = await getWorkspaceRecentAIRouteFlow({
      workspaceId: 'ws_cap',
      limit: 2,
    });

    expect(result.items.map((item) => item.id)).toEqual([
      'router:rl_1',
      'gateway:gl_1',
    ]);
  });

  test('runs bounded fallback query so multi-attempt router failovers do not starve newer direct gateway calls', async () => {
    const workspaceId = 'ws_starve';
    const t23 = new Date('2026-12-02T12:00:23.000Z');
    const t22 = new Date('2026-12-02T12:00:22.000Z');
    const t21 = new Date('2026-12-02T12:00:21.000Z');
    const t20 = new Date('2026-12-02T12:00:20.000Z');
    const t15 = new Date('2026-12-02T12:00:15.000Z');
    const t10 = new Date('2026-12-02T12:00:10.000Z');

    mocks.prisma.aIGateway.findMany.mockResolvedValue([
      { id: 'gw_1', name: 'Gateway A' },
      { id: 'gw_2', name: 'Gateway B' },
    ]);

    mocks.prisma.aIGatewayLogs.findMany
      // Initial take=3 batch is completely filled by routed failover attempts
      .mockResolvedValueOnce([
        {
          id: 'gwl_r2_a2',
          gatewayId: 'gw_2',
          modelName: 'gpt-5',
          modelProvider: 'openai',
          status: AIGatewayLogsStatus.Success,
          duration: 200,
          ttft: 80,
          inputToken: 20,
          outputToken: 30,
          price: '0.002',
          userId: null,
          createdAt: t23,
        },
        {
          id: 'gwl_r2_a1',
          gatewayId: 'gw_1',
          modelName: 'claude-sonnet-4',
          modelProvider: 'anthropic',
          status: AIGatewayLogsStatus.Failed,
          duration: 150,
          ttft: -1,
          inputToken: 10,
          outputToken: 0,
          price: '0.001',
          userId: null,
          createdAt: t22,
        },
        {
          id: 'gwl_r1_a2',
          gatewayId: 'gw_2',
          modelName: 'gpt-5',
          modelProvider: 'openai',
          status: AIGatewayLogsStatus.Success,
          duration: 180,
          ttft: 70,
          inputToken: 15,
          outputToken: 25,
          price: '0.002',
          userId: null,
          createdAt: t21,
        },
      ])
      // Bounded fallback fetches direct call at t15 (newer than older router log at t10)
      .mockResolvedValueOnce([
        {
          id: 'gwl_direct_recent',
          gatewayId: 'gw_1',
          modelName: 'claude-sonnet-4',
          modelProvider: 'anthropic',
          status: AIGatewayLogsStatus.Success,
          duration: 250,
          ttft: 90,
          inputToken: 40,
          outputToken: 60,
          price: '0.004',
          userId: null,
          createdAt: t15,
        },
      ])
      // Extra gateway log lookup for gwl_r1_a1 referenced by rl_new_1
      .mockResolvedValueOnce([
        {
          id: 'gwl_r1_a1',
          gatewayId: 'gw_1',
          modelName: 'claude-sonnet-4',
          modelProvider: 'anthropic',
          status: AIGatewayLogsStatus.Failed,
          duration: 120,
          ttft: -1,
          inputToken: 10,
          outputToken: 0,
          price: '0.001',
          userId: null,
          createdAt: t20,
        },
      ]);

    mocks.prisma.aIRouterLogs.findMany.mockResolvedValue([
      {
        id: 'rl_new_2',
        routerId: 'router_1',
        protocol: 'openai-chat',
        status: AIRouterLogsStatus.Success,
        finalGatewayId: 'gw_2',
        finalGatewayLogId: 'gwl_r2_a2',
        attemptGatewayIds: ['gw_1', 'gw_2'],
        attemptGatewayLogIds: ['gwl_r2_a1', 'gwl_r2_a2'],
        attemptCount: 2,
        duration: 360,
        createdAt: t23,
      },
      {
        id: 'rl_new_1',
        routerId: 'router_1',
        protocol: 'openai-chat',
        status: AIRouterLogsStatus.Success,
        finalGatewayId: 'gw_2',
        finalGatewayLogId: 'gwl_r1_a2',
        attemptGatewayIds: ['gw_1', 'gw_2'],
        attemptGatewayLogIds: ['gwl_r1_a1', 'gwl_r1_a2'],
        attemptCount: 2,
        duration: 310,
        createdAt: t21,
      },
      {
        id: 'rl_old',
        routerId: 'router_1',
        protocol: 'openai-chat',
        status: AIRouterLogsStatus.Success,
        finalGatewayId: 'gw_1',
        finalGatewayLogId: null,
        attemptGatewayIds: ['gw_1'],
        attemptGatewayLogIds: [],
        attemptCount: 1,
        duration: 140,
        createdAt: t10,
      },
    ]);

    const result = await getWorkspaceRecentAIRouteFlow({
      workspaceId,
      limit: 3,
    });

    expect(result.items.map((item) => item.id)).toEqual([
      'router:rl_new_2',
      'router:rl_new_1',
      'gateway:gwl_direct_recent',
    ]);

    // Verify bounded fallback query filters and exclusion set
    expect(mocks.prisma.aIGatewayLogs.findMany).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        where: {
          workspaceId,
          gatewayId: { in: ['gw_1', 'gw_2'] },
          status: { not: AIGatewayLogsStatus.Pending },
          createdAt: {
            lte: t21,
            gte: t10,
          },
          id: {
            notIn: expect.arrayContaining([
              'gwl_r2_a2',
              'gwl_r2_a1',
              'gwl_r1_a2',
              'gwl_r1_a1',
            ]),
          },
        },
        take: 2,
      })
    );
  });

  test('runs fallback query without lower date bound when merged count is below limit', async () => {
    const workspaceId = 'ws_starve_partial';
    const t21 = new Date('2026-12-02T12:00:21.000Z');
    const t20 = new Date('2026-12-02T12:00:20.000Z');
    const t05 = new Date('2026-12-02T12:00:05.000Z');

    mocks.prisma.aIGateway.findMany.mockResolvedValue([
      { id: 'gw_1', name: 'Gateway A' },
    ]);
    mocks.prisma.aIGatewayLogs.findMany
      .mockResolvedValueOnce([
        {
          id: 'gwl_a2',
          gatewayId: 'gw_1',
          modelName: 'gpt-5',
          modelProvider: 'openai',
          status: AIGatewayLogsStatus.Success,
          duration: 100,
          ttft: 40,
          inputToken: 10,
          outputToken: 10,
          price: '0.001',
          userId: null,
          createdAt: t21,
        },
        {
          id: 'gwl_a1',
          gatewayId: 'gw_1',
          modelName: 'gpt-5',
          modelProvider: 'openai',
          status: AIGatewayLogsStatus.Failed,
          duration: 90,
          ttft: -1,
          inputToken: 5,
          outputToken: 0,
          price: '0.0005',
          userId: null,
          createdAt: t20,
        },
      ])
      .mockResolvedValueOnce([
        {
          id: 'gwl_direct_old',
          gatewayId: 'gw_1',
          modelName: 'gpt-5',
          modelProvider: 'openai',
          status: AIGatewayLogsStatus.Failed,
          duration: 120,
          ttft: -1,
          inputToken: 10,
          outputToken: 0,
          price: '0',
          userId: null,
          createdAt: t05,
        },
      ]);

    mocks.prisma.aIRouterLogs.findMany.mockResolvedValue([
      {
        id: 'rl_only',
        routerId: 'router_1',
        protocol: 'openai-chat',
        status: AIRouterLogsStatus.Success,
        finalGatewayId: 'gw_1',
        finalGatewayLogId: 'gwl_a2',
        attemptGatewayIds: ['gw_1', 'gw_1'],
        attemptGatewayLogIds: ['gwl_a1', 'gwl_a2'],
        attemptCount: 2,
        duration: 210,
        createdAt: t21,
      },
    ]);

    const result = await getWorkspaceRecentAIRouteFlow({
      workspaceId,
      limit: 2,
    });

    expect(result.items.map((item) => item.id)).toEqual([
      'router:rl_only',
      'gateway:gwl_direct_old',
    ]);
    expect(result.items[1].status).toBe('Failed');
    expect(mocks.prisma.aIGatewayLogs.findMany).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        where: expect.objectContaining({
          createdAt: { lte: t20 },
        }),
        take: 1,
      })
    );
  });

  test('deduplicates gateway logs referenced by overlap-buffer router logs without fetching extra logs for overlap rows', async () => {
    const workspaceId = 'ws_overlap';
    const t2 = new Date('2026-12-02T12:00:20.000Z');
    const t1 = new Date('2026-12-02T12:00:10.000Z');

    mocks.prisma.aIGateway.findMany.mockResolvedValue([
      { id: 'gw_1', name: 'Gateway One' },
    ]);
    mocks.prisma.aIGatewayLogs.findMany
      .mockResolvedValueOnce([
        {
          id: 'gwl_overlap',
          gatewayId: 'gw_1',
          modelName: 'gpt-5',
          modelProvider: 'openai',
          status: AIGatewayLogsStatus.Success,
          duration: 100,
          ttft: 50,
          inputToken: 10,
          outputToken: 10,
          price: '0.001',
          userId: null,
          createdAt: t2,
        },
      ])
      .mockResolvedValueOnce([]);

    mocks.prisma.aIRouterLogs.findMany.mockResolvedValue([
      {
        id: 'rl_primary',
        routerId: 'router_1',
        protocol: 'openai-chat',
        status: AIRouterLogsStatus.Success,
        finalGatewayId: 'gw_1',
        finalGatewayLogId: null,
        attemptGatewayIds: ['gw_1'],
        attemptGatewayLogIds: [],
        attemptCount: 1,
        duration: 120,
        createdAt: t2,
      },
      // Overlap row beyond limit=1
      {
        id: 'rl_overlap',
        routerId: 'router_1',
        protocol: 'openai-chat',
        status: AIRouterLogsStatus.Success,
        finalGatewayId: 'gw_1',
        finalGatewayLogId: 'gwl_overlap',
        attemptGatewayIds: ['gw_1'],
        attemptGatewayLogIds: ['gwl_overlap', 'gwl_overlap_unfetched'],
        attemptCount: 2,
        duration: 240,
        createdAt: t1,
      },
    ]);

    const result = await getWorkspaceRecentAIRouteFlow({
      workspaceId,
      limit: 1,
    });

    expect(result.items.map((item) => item.id)).toEqual(['router:rl_primary']);
    // Only initial gateway log fetch + bounded fallback check (no extra lookup for gwl_overlap_unfetched)
    const calls = mocks.prisma.aIGatewayLogs.findMany.mock.calls;
    for (const [callArg] of calls) {
      expect(callArg?.where?.id?.in).toBeUndefined();
    }
  });

  test('does not mark single-attempt Partial logs as failover and uses last attempt for finalLog fallback', async () => {
    const workspaceId = 'ws_partial';
    const t2 = new Date('2026-12-02T12:00:20.000Z');
    const t1 = new Date('2026-12-02T12:00:10.000Z');

    mocks.prisma.aIGateway.findMany.mockResolvedValue([
      { id: 'gw_1', name: 'Primary Gateway' },
      { id: 'gw_2', name: 'Backup Gateway' },
    ]);
    mocks.prisma.aIGatewayLogs.findMany.mockResolvedValue([
      {
        id: 'gwl_partial_single',
        gatewayId: 'gw_1',
        modelName: 'gpt-5',
        modelProvider: 'openai',
        status: AIGatewayLogsStatus.Failed,
        duration: 600,
        ttft: 110,
        inputToken: 40,
        outputToken: 12,
        price: new Prisma.Decimal('0.003'),
        userId: null,
        createdAt: t2,
      },
      {
        id: 'gwl_fail_1',
        gatewayId: 'gw_1',
        modelName: 'claude-sonnet-4',
        modelProvider: 'anthropic',
        status: AIGatewayLogsStatus.Failed,
        duration: 200,
        ttft: -1,
        inputToken: 20,
        outputToken: 0,
        price: new Prisma.Decimal('-0.5'),
        userId: null,
        createdAt: t1,
      },
      {
        id: 'gwl_fail_2',
        gatewayId: 'gw_2',
        modelName: 'gpt-5-mini',
        modelProvider: 'openai',
        status: AIGatewayLogsStatus.Failed,
        duration: 350,
        ttft: 95,
        inputToken: 25,
        outputToken: 5,
        price: 'not-a-number' as any,
        userId: null,
        createdAt: t1,
      },
    ]);
    mocks.prisma.aIRouterLogs.findMany.mockResolvedValue([
      {
        id: 'rl_partial_single',
        routerId: 'router_1',
        protocol: 'openai-chat',
        status: AIRouterLogsStatus.Partial,
        finalGatewayId: 'gw_1',
        finalGatewayLogId: 'gwl_partial_single',
        attemptGatewayIds: ['gw_1'],
        attemptGatewayLogIds: ['gwl_partial_single'],
        attemptCount: 1,
        duration: 610,
        createdAt: t2,
      },
      {
        id: 'rl_multi_missing_final',
        routerId: 'router_1',
        protocol: 'openai-chat',
        status: AIRouterLogsStatus.Failed,
        finalGatewayId: null,
        finalGatewayLogId: null,
        attemptGatewayIds: ['gw_1', 'gw_2'],
        attemptGatewayLogIds: ['gwl_fail_1', 'gwl_fail_2'],
        attemptCount: 2,
        duration: 560,
        createdAt: t1,
      },
    ]);

    const result = await getWorkspaceRecentAIRouteFlow({
      workspaceId,
      limit: 10,
    });

    expect(result.items[0]).toMatchObject({
      id: 'router:rl_partial_single',
      status: 'Partial',
      isFailover: false,
      price: 0.003,
    });
    expect(result.items[1]).toMatchObject({
      id: 'router:rl_multi_missing_final',
      status: 'Failed',
      isFailover: true,
      gatewayId: 'gw_2',
      gatewayName: 'Backup Gateway',
      modelName: 'gpt-5-mini',
      modelProvider: 'openai',
      ttft: 95,
      inputToken: 45,
      outputToken: 5,
      price: 0,
    });
  });

  test('resolves whitespace nickname fallback, non-member userId fallback, limit normalization, and same-timestamp tie-breaking', async () => {
    const workspaceId = 'ws_labels';
    const sameTs = new Date('2026-12-02T12:00:00.000Z');

    mocks.prisma.aIGateway.findMany.mockResolvedValue([
      { id: 'gw_1', name: 'Gateway Madrid' },
    ]);
    mocks.prisma.aIGatewayLogs.findMany.mockResolvedValue([
      {
        id: 'gwl_member_ws',
        gatewayId: 'gw_1',
        modelName: 'gpt-5',
        modelProvider: 'openai',
        status: AIGatewayLogsStatus.Success,
        duration: 100,
        ttft: 40,
        inputToken: 10,
        outputToken: 20,
        price: null as any,
        userId: 'user_ws_nick',
        createdAt: sameTs,
      },
      {
        id: 'gwl_former_member',
        gatewayId: 'gw_1',
        modelName: 'gpt-5',
        modelProvider: 'openai',
        status: AIGatewayLogsStatus.Pending,
        duration: 0,
        ttft: 0,
        inputToken: 0,
        outputToken: 0,
        price: Number.NaN,
        userId: 'user_outside',
        createdAt: sameTs,
      },
    ]);
    mocks.prisma.aIRouterLogs.findMany.mockResolvedValue([
      {
        id: 'rl_tie',
        routerId: 'router_deleted',
        protocol: 'openai-chat',
        status: AIRouterLogsStatus.Success,
        finalGatewayId: 'gw_deleted',
        finalGatewayLogId: null,
        attemptGatewayIds: ['gw_deleted'],
        attemptGatewayLogIds: [],
        attemptCount: 1,
        duration: 120,
        createdAt: sameTs,
      },
    ]);
    mocks.prisma.workspacesOnUsers.findMany.mockResolvedValue([
      {
        userId: 'user_ws_nick',
        user: { nickname: '   ', username: 'cmorales' },
      },
    ]);

    const nanLimitResult = await getWorkspaceRecentAIRouteFlow({
      workspaceId,
      limit: Number.NaN,
    });
    expect(nanLimitResult.limit).toBe(100);
    // Descending id tie-break on equal createdAt: router:rl_tie > gateway:gwl_member_ws > gateway:gwl_former_member
    expect(nanLimitResult.items.map((item) => item.id)).toEqual([
      'router:rl_tie',
      'gateway:gwl_member_ws',
      'gateway:gwl_former_member',
    ]);
    expect(nanLimitResult.items[0]).toMatchObject({
      routerName: 'router_deleted',
      gatewayName: 'gw_deleted',
    });
    expect(nanLimitResult.items[1]).toMatchObject({
      userId: 'user_ws_nick',
      userLabel: 'cmorales',
      price: 0,
    });
    expect(nanLimitResult.items[2]).toMatchObject({
      userId: 'user_outside',
      userLabel: 'user_outside',
      status: 'Pending',
      price: 0,
    });

    const floatLimitResult = await getWorkspaceRecentAIRouteFlow({
      workspaceId,
      limit: 2.9,
    });
    expect(floatLimitResult.limit).toBe(2);
    expect(floatLimitResult.items).toHaveLength(2);

    const lowLimitResult = await getWorkspaceRecentAIRouteFlow({
      workspaceId,
      limit: 0,
    });
    expect(lowLimitResult.limit).toBe(1);
    expect(lowLimitResult.items).toHaveLength(1);
  });
});
