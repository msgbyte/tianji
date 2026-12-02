import { describe, expect, test, vi } from 'vitest';
import { buildAIRouteTopology } from './layout';
import {
  buildRouteSegments,
  getCorePassProgress,
  getEndNodePosition,
  getNodePositionMap,
  renderFlowCanvasFrame,
  resolveParticleRoute,
  routeMatchesFocus,
  type FlowParticle,
} from './ribbonCanvas';
import {
  CORE_NODE_ID,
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
    userLabel: 'Lucia Vega',
    routerId: 'r_1',
    routerName: 'chat-primary',
    protocol: 'openai-chat',
    gatewayId: 'g_1',
    gatewayName: 'OpenAI',
    attemptGatewayIds: ['g_1'],
    attemptCount: 1,
    modelName: 'gpt-5',
    modelProvider: 'openai',
    duration: 380,
    ttft: 180,
    inputToken: 90,
    outputToken: 45,
    price: 0.01,
    createdAt: '2026-12-02T12:00:00.000Z',
    ...overrides,
  };
}

const labels = {
  anonymousLabel: 'Anonymous',
  otherLabel: (num: number) => `Other (+${num})`,
};

function createMockCanvas(width = 1440, height = 900) {
  const gradient = { addColorStop: vi.fn() };
  const ctx = {
    setTransform: vi.fn(),
    fillRect: vi.fn(),
    createRadialGradient: vi.fn(() => gradient),
    createLinearGradient: vi.fn(() => gradient),
    save: vi.fn(),
    restore: vi.fn(),
    setLineDash: vi.fn(),
    beginPath: vi.fn(),
    moveTo: vi.fn(),
    bezierCurveTo: vi.fn(),
    lineTo: vi.fn(),
    closePath: vi.fn(),
    stroke: vi.fn(),
    fill: vi.fn(),
    arc: vi.fn(),
    fillStyle: '',
    strokeStyle: '',
    globalAlpha: 1,
    lineWidth: 1,
    globalCompositeOperation: 'source-over',
  } as unknown as CanvasRenderingContext2D;

  const canvas = {
    clientWidth: width,
    clientHeight: height,
    width: 0,
    height: 0,
    getContext: vi.fn(() => ctx),
  } as unknown as HTMLCanvasElement;

  return { canvas, ctx, gradient };
}

describe('ribbonCanvas', () => {
  test('builds 3-segment routed paths, 2-segment router-failed paths, and direct bypass vs center paths', () => {
    const mixedTopology = buildAIRouteTopology(
      [
        makeItem({ id: 'routed_ok' }),
        makeItem({
          id: 'router_fail',
          status: 'Failed',
          gatewayId: null,
          gatewayName: null,
        }),
        makeItem({
          id: 'direct_ok',
          kind: 'direct',
          routerId: null,
          routerName: null,
          gatewayId: 'g_2',
          gatewayName: 'Local vLLM',
        }),
      ],
      labels
    );
    const mixedPos = getNodePositionMap(mixedTopology, 1440, 900);

    const routedSegs = buildRouteSegments(
      { userId: 'u_1', routerId: 'r_1', gatewayId: 'g_1' },
      mixedPos,
      mixedTopology,
      1440,
      900
    );
    expect(routedSegs).toHaveLength(3);

    const routerFailSegs = buildRouteSegments(
      { userId: 'u_1', routerId: 'r_1', gatewayId: null },
      mixedPos,
      mixedTopology,
      1440,
      900
    );
    expect(routerFailSegs).toHaveLength(2);

    const directBypassSegs = buildRouteSegments(
      { userId: 'u_1', routerId: null, gatewayId: 'g_2' },
      mixedPos,
      mixedTopology,
      1440,
      900
    );
    expect(directBypassSegs).toHaveLength(2);
    // Bypass control point dips toward directBypassY beneath routers
    expect(directBypassSegs![1][1].y).toBeGreaterThan(900 * 0.65);

    // Missing referenced router returns null instead of shortening mid-flight path
    expect(
      buildRouteSegments(
        { userId: 'u_1', routerId: 'r_missing', gatewayId: 'g_1' },
        mixedPos,
        mixedTopology,
        1440,
        900
      )
    ).toBeNull();

    // Direct-only workspace uses smooth center arc aligned with core Y
    const directOnlyTopology = buildAIRouteTopology(
      [
        makeItem({
          id: 'direct_only',
          kind: 'direct',
          routerId: null,
          routerName: null,
          gatewayId: 'g_2',
          gatewayName: 'Local vLLM',
        }),
      ],
      labels
    );
    const directPos = getNodePositionMap(directOnlyTopology, 1440, 900);
    const centerSegs = buildRouteSegments(
      { userId: 'u_1', routerId: null, gatewayId: 'g_2' },
      directPos,
      directOnlyTopology,
      1440,
      900
    );
    expect(centerSegs).toHaveLength(2);
    expect(centerSegs![1][0].y).toBeCloseTo(directPos.get(CORE_NODE_ID)!.y, 5);
  });

  test('remaps mid-flight particles into Other (+N) when folded and drops them if no fallback exists', () => {
    const items: AIRouteFlowItem[] = [];
    for (let i = 0; i < 10; i += 1) {
      const weight = 10 - i;
      for (let k = 0; k < weight; k += 1) {
        items.push(
          makeItem({
            id: `it_${i}_${k}`,
            userId: `u_${i % 9}`,
            userLabel: `User ${i % 9}`,
            routerId: `r_${i % 8}`,
            routerName: `Router ${i % 8}`,
            gatewayId: `g_${i}`,
            gatewayName: `Gateway ${i}`,
          })
        );
      }
    }
    const foldedTopology = buildAIRouteTopology(items, labels);

    // Nodes dropped out of top N remap cleanly to aggregate buckets
    expect(
      resolveParticleRoute(
        { userId: 'u_folded_old', routerId: 'r_folded_old', gatewayId: 'g_folded_old' },
        foldedTopology
      )
    ).toEqual({
      userId: OTHER_USERS_ID,
      routerId: OTHER_ROUTERS_ID,
      gatewayId: OTHER_GATEWAYS_ID,
    });

    // When no Other (+N) exists, missing node returns null so particle is cleanly dropped
    const smallTopology = buildAIRouteTopology([makeItem({ id: 'only_1' })], labels);
    expect(
      resolveParticleRoute(
        { userId: 'u_1', routerId: 'r_gone', gatewayId: 'g_1' },
        smallTopology
      )
    ).toBeNull();
  });

  test('computes core pass progress, focus matching, and end node positions', () => {
    expect(getCorePassProgress({ routerId: 'r_1', gatewayId: 'g_1' })).toBe(0.34);
    expect(getCorePassProgress({ routerId: null, gatewayId: 'g_1' })).toBe(0.5);
    expect(getCorePassProgress({ routerId: 'r_1', gatewayId: null })).toBe(0.5);
    expect(getCorePassProgress({ routerId: null, gatewayId: null })).toBe(0.98);

    const route = { userId: 'u_1', routerId: 'r_1', gatewayId: 'g_1' };
    expect(routeMatchesFocus(route, null)).toBe(true);
    expect(routeMatchesFocus(route, CORE_NODE_ID)).toBe(true);
    expect(routeMatchesFocus(route, 'r_1')).toBe(true);
    expect(routeMatchesFocus(route, 'g_other')).toBe(false);

    const topology = buildAIRouteTopology([makeItem({ id: 'a' })], labels);
    const routerPos = getEndNodePosition(
      { routerId: 'r_1', gatewayId: null },
      topology,
      1000,
      800
    );
    expect(routerPos.x).toBeCloseTo(topology.routers[0].nx * 1000, 5);
  });

  test('renders canvas frame with HiDPI cap (<= 2), dashed failure rails, ripples, and tapered comet ribbons', () => {
    const origDpr = window.devicePixelRatio;
    Object.defineProperty(window, 'devicePixelRatio', {
      configurable: true,
      value: 3,
    });

    try {
      const topology = buildAIRouteTopology(
        [
          makeItem({ id: 'ok_1' }),
          makeItem({
            id: 'fail_1',
            status: 'Failed',
            gatewayId: null,
            gatewayName: null,
          }),
          makeItem({
            id: 'direct_1',
            kind: 'direct',
            routerId: null,
            routerName: null,
            gatewayId: 'g_2',
            gatewayName: 'Local',
          }),
        ],
        labels
      );

      const particles: FlowParticle[] = [
        {
          userId: 'u_1',
          routerId: 'r_1',
          gatewayId: 'g_1',
          kind: 'routed',
          progress: 0.55,
          speed: 0.35,
          size: 1.6,
          offsetY: 2,
          passedCore: true,
          endedSpark: false,
          delaySec: 0,
        },
        {
          userId: 'u_1',
          routerId: null,
          gatewayId: 'g_2',
          kind: 'direct',
          progress: 0.4,
          speed: 0.4,
          size: 1.5,
          offsetY: 0,
          passedCore: false,
          endedSpark: false,
          delaySec: 0,
        },
      ];

      const { canvas, ctx } = createMockCanvas(1200, 800);
      renderFlowCanvasFrame({
        canvas,
        topology,
        particles,
        ripples: [{ x: 400, y: 380, r: 52, alpha: 0.4, color: '#38bdf8' }],
        focusId: null,
        isIdle: false,
        isBurst: false,
      });

      // DPR 3 is capped at 2
      expect(canvas.width).toBe(2400);
      expect(canvas.height).toBe(1600);
      expect(ctx.setTransform).toHaveBeenCalledWith(2, 0, 0, 2, 0, 0);
      expect(ctx.setLineDash).toHaveBeenCalledWith([5, 5]);
      expect(ctx.bezierCurveTo).toHaveBeenCalled();
      expect(ctx.createLinearGradient).toHaveBeenCalled();
      expect(ctx.arc).toHaveBeenCalled();
    } finally {
      Object.defineProperty(window, 'devicePixelRatio', {
        configurable: true,
        value: origDpr,
      });
    }
  });
});
