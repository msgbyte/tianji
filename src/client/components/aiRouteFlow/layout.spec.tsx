import { describe, expect, test } from 'vitest';
import {
  buildAIRouteTopology,
  classifyVisualKind,
  distributeColumnY,
  MAX_VISIBLE_GATEWAYS,
  MAX_VISIBLE_ROUTERS,
  MAX_VISIBLE_USERS,
} from './layout';
import {
  ANONYMOUS_USER_ID,
  OTHER_GATEWAYS_ID,
  OTHER_ROUTERS_ID,
  OTHER_USERS_ID,
  type AIRouteFlowItem,
} from './types';

function makeItem(overrides: Partial<AIRouteFlowItem>): AIRouteFlowItem {
  return {
    id: 'item_1',
    kind: 'routed',
    status: 'Success',
    isFailover: false,
    userId: 'u_1',
    userLabel: 'Mateo',
    routerId: 'r_1',
    routerName: 'chat-primary',
    protocol: 'openai-chat',
    gatewayId: 'g_1',
    gatewayName: 'OpenAI',
    attemptGatewayIds: ['g_1'],
    attemptCount: 1,
    modelName: 'gpt-5',
    modelProvider: 'openai',
    duration: 400,
    ttft: 220,
    inputToken: 100,
    outputToken: 50,
    price: 0.01,
    createdAt: '2026-12-02T12:00:00.000Z',
    ...overrides,
  };
}

const labels = {
  anonymousLabel: 'Anonymous',
  otherLabel: (num: number) => `Other (+${num})`,
};

describe('buildAIRouteTopology', () => {
  test('folds overflow users, routers, and gateways into Other (+N) aggregate nodes', () => {
    const items: AIRouteFlowItem[] = [];

    // 9 distinct users (> 6), 8 distinct routers (> 6), 10 distinct gateways (> 8)
    for (let i = 0; i < 10; i += 1) {
      const weight = 10 - i;
      for (let k = 0; k < weight; k += 1) {
        const userIdx = i % 9;
        const routerIdx = i % 8;
        items.push(
          makeItem({
            id: `item_${i}_${k}`,
            userId: `u_${userIdx}`,
            userLabel: `User ${userIdx}`,
            routerId: `r_${routerIdx}`,
            routerName: `Router ${routerIdx}`,
            gatewayId: `g_${i}`,
            gatewayName: `Gateway ${i}`,
          })
        );
      }
    }

    const topology = buildAIRouteTopology(items, labels);

    expect(topology.users).toHaveLength(MAX_VISIBLE_USERS + 1);
    const otherUsers = topology.users.find((u) => u.id === OTHER_USERS_ID);
    expect(otherUsers).toBeDefined();
    expect(otherUsers?.isAggregate).toBe(true);
    expect(otherUsers?.hiddenCount).toBe(9 - MAX_VISIBLE_USERS);
    expect(otherUsers?.label).toBe('Other (+3)');

    expect(topology.routers).toHaveLength(MAX_VISIBLE_ROUTERS + 1);
    const otherRouters = topology.routers.find((r) => r.id === OTHER_ROUTERS_ID);
    expect(otherRouters?.hiddenCount).toBe(8 - MAX_VISIBLE_ROUTERS);
    expect(otherRouters?.label).toBe('Other (+2)');

    expect(topology.gateways).toHaveLength(MAX_VISIBLE_GATEWAYS + 1);
    const otherGateways = topology.gateways.find(
      (g) => g.id === OTHER_GATEWAYS_ID
    );
    expect(otherGateways?.hiddenCount).toBe(10 - MAX_VISIBLE_GATEWAYS);
    expect(otherGateways?.label).toBe('Other (+2)');

    // Every item route must map to an existing visible or aggregate node ID
    const validUserIds = new Set(topology.users.map((u) => u.id));
    const validRouterIds = new Set(topology.routers.map((r) => r.id));
    const validGatewayIds = new Set(topology.gateways.map((g) => g.id));
    for (const item of items) {
      const mapped = topology.itemRoutes[item.id];
      expect(validUserIds.has(mapped.userId)).toBe(true);
      expect(mapped.routerId && validRouterIds.has(mapped.routerId)).toBe(true);
      expect(mapped.gatewayId && validGatewayIds.has(mapped.gatewayId)).toBe(
        true
      );
    }
  });

  test('groups missing userId into Anonymous and handles direct-only + router-failed flows', () => {
    const items: AIRouteFlowItem[] = [
      makeItem({
        id: 'direct_anon',
        kind: 'direct',
        userId: null,
        userLabel: null,
        routerId: null,
        routerName: null,
        gatewayId: 'gw_direct',
        gatewayName: 'Local vLLM',
      }),
      makeItem({
        id: 'router_fail_no_gw',
        kind: 'routed',
        status: 'Failed',
        userId: null,
        userLabel: null,
        routerId: 'r_err',
        routerName: 'edge-router',
        gatewayId: null,
        gatewayName: null,
      }),
    ];

    const topology = buildAIRouteTopology(items, labels);

    expect(topology.users).toHaveLength(1);
    expect(topology.users[0]).toMatchObject({
      id: ANONYMOUS_USER_ID,
      label: 'Anonymous',
      isAnonymous: true,
      count: 2,
      routedCount: 1,
      directCount: 1,
      failedCount: 1,
    });
    expect(topology.hasDirect).toBe(true);
    expect(topology.hasRouters).toBe(true);
    expect(topology.summary).toMatchObject({
      total: 2,
      routedCount: 1,
      directCount: 1,
      failedCount: 1,
      successRate: 50,
    });
    expect(topology.itemRoutes.router_fail_no_gw).toMatchObject({
      userId: ANONYMOUS_USER_ID,
      routerId: 'r_err',
      gatewayId: null,
      kind: 'failed',
    });
  });

  test('returns clean empty topology for zero logs', () => {
    const topology = buildAIRouteTopology([], labels);

    expect(topology.users).toEqual([]);
    expect(topology.routers).toEqual([]);
    expect(topology.gateways).toEqual([]);
    expect(topology.links).toEqual([]);
    expect(topology.summary).toMatchObject({
      total: 0,
      routedCount: 0,
      directCount: 0,
      successRate: null,
    });
  });

  test('builds direct-only workspace topology without router column', () => {
    const items: AIRouteFlowItem[] = [
      makeItem({
        id: 'direct_1',
        kind: 'direct',
        routerId: null,
        routerName: null,
        protocol: null,
        gatewayId: 'g_direct',
        gatewayName: 'Ollama Local',
        ttft: -1,
        duration: 320,
      }),
    ];

    const topology = buildAIRouteTopology(items, labels);

    expect(topology.hasDirect).toBe(true);
    expect(topology.hasRouters).toBe(false);
    expect(topology.routers).toEqual([]);
    expect(topology.gateways).toHaveLength(1);
    expect(topology.gateways[0]).toMatchObject({
      id: 'g_direct',
      status: 'direct',
      avgTtftMs: null,
      avgDurationMs: 320,
      routedCount: 0,
      directCount: 1,
    });
    expect(topology.summary.avgTtftMs).toBeNull();
  });

  test('builds routed-only workspace topology and handles visual classification, Pending, and Partial statuses', () => {
    const items: AIRouteFlowItem[] = [
      makeItem({
        id: 'routed_ok',
        kind: 'routed',
        status: 'Success',
        isFailover: false,
        ttft: 200,
      }),
      makeItem({
        id: 'routed_retry',
        kind: 'routed',
        status: 'Success',
        isFailover: true,
        ttft: 400,
      }),
      makeItem({
        id: 'routed_partial',
        kind: 'routed',
        status: 'Partial',
        isFailover: false,
        ttft: -1,
      }),
      makeItem({
        id: 'routed_pending',
        kind: 'routed',
        status: 'Pending',
        isFailover: false,
        ttft: -1,
      }),
      makeItem({
        id: 'routed_failed_failover',
        kind: 'routed',
        status: 'Failed',
        isFailover: true,
        ttft: -1,
      }),
    ];

    expect(classifyVisualKind(items[0])).toBe('routed');
    expect(classifyVisualKind(items[1])).toBe('failover');
    expect(classifyVisualKind(items[2])).toBe('failover');
    expect(classifyVisualKind(items[4])).toBe('failed');
    expect(
      classifyVisualKind(
        makeItem({ id: 'direct_failed', kind: 'direct', status: 'Failed' })
      )
    ).toBe('failed');

    const topology = buildAIRouteTopology(items, labels);

    expect(topology.hasRouters).toBe(true);
    expect(topology.hasDirect).toBe(false);
    // 4 completed (Pending excluded): 2 Success -> 50%
    expect(topology.summary).toMatchObject({
      total: 5,
      routedCount: 5,
      directCount: 0,
      failoverCount: 2,
      failedCount: 1,
      successRate: 50,
      avgTtftMs: 300,
    });
    expect(topology.routers[0]).toMatchObject({
      failoverCount: 2,
      failedCount: 1,
    });
  });

  test('distributes column Y coordinates cleanly across 0, 1, and many nodes', () => {
    expect(distributeColumnY(0, 0.2, 0.7)).toEqual([]);
    const single = distributeColumnY(1, 0.2, 0.7);
    expect(single).toHaveLength(1);
    expect(single[0]).toBeCloseTo(0.45, 5);

    const compact = distributeColumnY(2, 0.2, 0.7, 0.1);
    expect(compact[0]).toBeCloseTo(0.4, 5);
    expect(compact[1]).toBeCloseTo(0.5, 5);

    const clamped = distributeColumnY(9, 0.22, 0.72, 0.105);
    expect(clamped).toHaveLength(9);
    expect(clamped[0]).toBeCloseTo(0.22, 5);
    expect(clamped[8]).toBeCloseTo(0.72, 5);
  });
});
