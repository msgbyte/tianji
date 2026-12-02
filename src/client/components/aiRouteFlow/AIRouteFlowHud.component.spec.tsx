import React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { AIRouteFlowHud } from './AIRouteFlowHud';
import type { AIRouteFlowData, AIRouteFlowItem } from './types';

const TestRenderVersionContext = React.createContext(0);

const mocks = vi.hoisted(() => ({
  useQuery: vi.fn(),
  refetch: vi.fn(),
  renderFrame: vi.fn(),
  workspaceId: 'ws_demo',
  workspaceName: 'Estudio Central',
}));

const mockT = (text: string, vars?: Record<string, string | number>) => {
  if (!vars) {
    return text;
  }
  return text.replace(/\{\{(\w+)\}\}/g, (_, key) =>
    vars[key] !== undefined ? String(vars[key]) : ''
  );
};

vi.mock('@i18next-toolkit/react', () => ({
  useTranslation: () => ({ t: mockT }),
}));

vi.mock('@tanstack/react-router', () => ({
  Link: ({
    to,
    children,
    ...rest
  }: {
    to: string;
    children: React.ReactNode;
  }) => (
    <a href={to} {...rest}>
      {children}
    </a>
  ),
}));

vi.mock('@/store/user', () => ({
  useCurrentWorkspaceId: () => {
    React.useContext(TestRenderVersionContext);
    return mocks.workspaceId;
  },
  useCurrentWorkspaceSafe: () => {
    React.useContext(TestRenderVersionContext);
    return {
      id: mocks.workspaceId,
      name: mocks.workspaceName,
    };
  },
}));

vi.mock('@/api/trpc', () => ({
  trpc: {
    aiRouter: {
      recentFlow: {
        useQuery: (...args: unknown[]) => {
          React.useContext(TestRenderVersionContext);
          return mocks.useQuery(...args);
        },
      },
    },
  },
}));

vi.mock('./ribbonCanvas', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./ribbonCanvas')>();
  return {
    ...actual,
    renderFlowCanvasFrame: mocks.renderFrame,
  };
});

function makeItem(overrides: Partial<AIRouteFlowItem>): AIRouteFlowItem {
  return {
    id: 'router:rl_1',
    kind: 'routed',
    status: 'Success',
    isFailover: false,
    userId: 'u_1',
    userLabel: 'Sofia Ruiz',
    routerId: 'r_1',
    routerName: 'chat-primary',
    protocol: 'openai-chat',
    gatewayId: 'g_1',
    gatewayName: 'OpenAI GPT-5',
    attemptGatewayIds: ['g_1'],
    attemptCount: 1,
    modelName: 'gpt-5',
    modelProvider: 'openai',
    duration: 480,
    ttft: 310,
    inputToken: 120,
    outputToken: 80,
    price: 0.01,
    createdAt: '2026-12-02T12:05:00.000Z',
    ...overrides,
  };
}

function makeFixtureData(overrides?: Partial<AIRouteFlowData>): AIRouteFlowData {
  return {
    workspaceId: 'ws_demo',
    polledAt: '2026-12-02T12:10:00.000Z',
    limit: 100,
    items: [
      makeItem({
        id: 'router:rl_1',
        createdAt: '2026-12-02T12:05:00.000Z',
      }),
      makeItem({
        id: 'gateway:gl_2',
        kind: 'direct',
        userId: null,
        userLabel: null,
        routerId: null,
        routerName: null,
        protocol: null,
        gatewayId: 'g_2',
        gatewayName: 'Local vLLM',
        attemptGatewayIds: ['g_2'],
        modelName: 'qwen-32b',
        modelProvider: 'custom',
        duration: 190,
        ttft: 120,
        inputToken: 60,
        outputToken: 40,
        price: 0,
        createdAt: '2026-12-02T12:04:00.000Z',
      }),
    ],
    ...overrides,
  };
}

function mockMatchMedia(reducedMotion: boolean) {
  const listeners = new Set<(event: MediaQueryListEvent) => void>();
  const mql = {
    matches: reducedMotion,
    media: '(prefers-reduced-motion: reduce)',
    onchange: null,
    addEventListener: vi.fn((_: string, cb: (e: MediaQueryListEvent) => void) => {
      listeners.add(cb);
    }),
    removeEventListener: vi.fn(
      (_: string, cb: (e: MediaQueryListEvent) => void) => {
        listeners.delete(cb);
      }
    ),
    addListener: vi.fn(),
    removeListener: vi.fn(),
    dispatchEvent: vi.fn(),
  };

  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    writable: true,
    value: vi.fn(() => mql),
  });

  return {
    trigger(nextMatches: boolean) {
      mql.matches = nextMatches;
      listeners.forEach((cb) =>
        cb({ matches: nextMatches } as MediaQueryListEvent)
      );
    },
  };
}

describe('AIRouteFlowHud', () => {
  let rafCallbacks: Array<{ id: number; cb: FrameRequestCallback }>;
  let nextRafId: number;

  beforeEach(() => {
    vi.clearAllMocks();
    mocks.workspaceId = 'ws_demo';
    mocks.workspaceName = 'Estudio Central';
    rafCallbacks = [];
    nextRafId = 1;

    mockMatchMedia(false);

    vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => {
      const id = nextRafId++;
      rafCallbacks.push({ id, cb });
      return id;
    });
    vi.spyOn(window, 'cancelAnimationFrame').mockImplementation((id) => {
      rafCallbacks = rafCallbacks.filter((entry) => entry.id !== id);
    });

    mocks.useQuery.mockReturnValue({
      data: makeFixtureData(),
      isLoading: false,
      isError: false,
      dataUpdatedAt: 1000,
      errorUpdatedAt: 0,
      refetch: mocks.refetch,
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  function flushSingleRaf(timestamp: number) {
    const current = rafCallbacks.splice(0, rafCallbacks.length);
    for (const entry of current) {
      entry.cb(timestamp);
    }
  }

  function renderHud(strictMode = false) {
    let version = 0;
    const wrap = (v: number) => {
      const content = (
        <TestRenderVersionContext.Provider value={v}>
          <AIRouteFlowHud />
        </TestRenderVersionContext.Provider>
      );
      return strictMode ? <React.StrictMode>{content}</React.StrictMode> : content;
    };
    const result = render(wrap(version));
    return {
      ...result,
      triggerUpdate() {
        version += 1;
        result.rerender(wrap(version));
      },
    };
  }

  test('polls last 100 routes every 5s, avoids idle RAF spin, supports node focus, replay, pause & resume', () => {
    render(<AIRouteFlowHud />);

    expect(mocks.useQuery).toHaveBeenCalledWith(
      { workspaceId: 'ws_demo', limit: 100 },
      expect.objectContaining({
        enabled: true,
        refetchInterval: 5000,
      })
    );

    // Interactive topology and HUD live inside a single <main> landmark
    expect(screen.getByRole('main')).toBeInTheDocument();
    expect(screen.getByText('Estudio Central')).toBeInTheDocument();
    expect(screen.getByTitle('Sofia Ruiz')).toBeInTheDocument();
    expect(screen.getByTitle('Anonymous')).toBeInTheDocument();
    expect(screen.getByTitle('chat-primary')).toBeInTheDocument();
    expect(screen.getByTitle('OpenAI GPT-5')).toBeInTheDocument();
    expect(screen.getByTitle('Local vLLM')).toBeInTheDocument();
    expect(screen.getByText('DIRECT BYPASS · 1 REQ')).toBeInTheDocument();
    expect(screen.getByText('IDLE · 5s POLL')).toBeInTheDocument();

    // Idle mount paints static snapshot on demand with zero RAF animation spin
    expect(mocks.renderFrame).toHaveBeenCalledTimes(1);
    expect(rafCallbacks).toHaveLength(0);

    // Focus a router node exposes aria-pressed
    const routerBtn = screen.getByTitle('chat-primary');
    expect(routerBtn).toHaveAttribute('aria-pressed', 'false');
    fireEvent.click(routerBtn);
    expect(routerBtn).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByText('FOCUSED AI ROUTER')).toBeInTheDocument();
    expect(screen.getByText('chat-primary (1/2)')).toBeInTheDocument();

    // Reset focus
    fireEvent.click(screen.getByRole('button', { name: 'Reset Focus' }));
    expect(screen.getByText('TOPOLOGY INSPECTOR')).toBeInTheDocument();

    // Click recent route log row to focus gateway and queue replay photon into RAF
    fireEvent.click(
      screen.getByTitle('Sofia Ruiz: chat-primary -> OpenAI GPT-5')
    );
    expect(screen.getByText('FOCUSED AI GATEWAY')).toBeInTheDocument();
    expect(screen.getByText('OpenAI GPT-5 (1/2)')).toBeInTheDocument();
    expect(rafCallbacks.length).toBeGreaterThan(0);

    act(() => {
      flushSingleRaf(performance.now() + 16);
    });
    const lastRenderArgs =
      mocks.renderFrame.mock.calls[mocks.renderFrame.mock.calls.length - 1][0];
    expect(lastRenderArgs.particles).toHaveLength(1);

    // Pause 5s polling: all status tags stay coherent even while replay particle is active
    fireEvent.click(screen.getByRole('button', { name: /POLL/i }));
    expect(screen.getByText('PAUSED')).toBeInTheDocument();
    expect(screen.getByText('PAUSED SNAPSHOT')).toBeInTheDocument();
    expect(
      screen.getByText('Polling paused · holding last 2 routes')
    ).toBeInTheDocument();
    expect(mocks.useQuery).toHaveBeenLastCalledWith(
      { workspaceId: 'ws_demo', limit: 100 },
      expect.objectContaining({
        refetchInterval: false,
      })
    );

    // Resume 5s polling
    fireEvent.click(screen.getByRole('button', { name: /PAUSED/i }));
    expect(mocks.useQuery).toHaveBeenLastCalledWith(
      { workspaceId: 'ws_demo', limit: 100 },
      expect.objectContaining({
        refetchInterval: 5000,
      })
    );
  });

  test('calibrates initial 15s fresh-window animation separately from 5s rate and diffs subsequent polls by ID', () => {
    const initialData = makeFixtureData({
      polledAt: '2026-12-02T12:10:00.000Z',
      items: [
        // 3s old -> within 5s & 15s
        makeItem({
          id: 'router:fresh_3s',
          createdAt: '2026-12-02T12:09:57.000Z',
        }),
        // 10s old -> within 15s (animated on load) but outside 5s rate
        makeItem({
          id: 'router:fresh_10s',
          createdAt: '2026-12-02T12:09:50.000Z',
        }),
        // 60s old -> retained static only
        makeItem({
          id: 'router:stale_60s',
          createdAt: '2026-12-02T12:09:00.000Z',
        }),
      ],
    });

    mocks.useQuery.mockReturnValue({
      data: initialData,
      isLoading: false,
      isError: false,
      dataUpdatedAt: 1000,
      errorUpdatedAt: 0,
      refetch: mocks.refetch,
    });

    const { triggerUpdate } = renderHud();

    // Rate reflects exact 5s count (1), NOT inflated 15s count (2)
    expect(screen.getByText('1 req/5s')).toBeInTheDocument();
    expect(rafCallbacks.length).toBeGreaterThan(0);

    act(() => {
      flushSingleRaf(performance.now() + 16);
    });
    const firstFrame =
      mocks.renderFrame.mock.calls[mocks.renderFrame.mock.calls.length - 1][0];
    expect(firstFrame.particles).toHaveLength(2);

    // Next 5s poll adds 1 brand-new item alongside already-seen IDs
    mocks.useQuery.mockReturnValue({
      data: makeFixtureData({
        polledAt: '2026-12-02T12:10:05.000Z',
        items: [
          makeItem({
            id: 'router:new_1',
            isFailover: true,
            createdAt: '2026-12-02T12:10:04.000Z',
          }),
          ...initialData.items,
        ],
      }),
      isLoading: false,
      isError: false,
      dataUpdatedAt: 2000,
      errorUpdatedAt: 0,
      refetch: mocks.refetch,
    });
    triggerUpdate();

    expect(screen.getByText('1 req/5s')).toBeInTheDocument();
    expect(
      screen.getByTitle('Sofia Ruiz: chat-primary -> OpenAI GPT-5 (retry)')
    ).toBeInTheDocument();

    // Next poll has 0 new items; once particles drain, HUD returns to IDLE retaining all 4 routes
    mocks.useQuery.mockReturnValue({
      data: makeFixtureData({
        polledAt: '2026-12-02T12:10:10.000Z',
        items: [
          makeItem({
            id: 'router:new_1',
            isFailover: true,
            createdAt: '2026-12-02T12:10:04.000Z',
          }),
          ...initialData.items,
        ],
      }),
      isLoading: false,
      isError: false,
      dataUpdatedAt: 3000,
      errorUpdatedAt: 0,
      refetch: mocks.refetch,
    });
    triggerUpdate();

    // Advance enough RAF ticks for all particles + ripples to finish
    let ts = performance.now() + 100;
    for (let step = 0; step < 260 && rafCallbacks.length > 0; step += 1) {
      ts += 50;
      act(() => {
        flushSingleRaf(ts);
      });
    }

    expect(rafCallbacks).toHaveLength(0);
    expect(screen.getByText('IDLE · 5s POLL')).toBeInTheDocument();
    expect(
      screen.getByText('No new traffic · holding last 4 routes')
    ).toBeInTheDocument();
  });

  test('does not leak stale workspace data when switching workspaces', () => {
    const wsAData = makeFixtureData({ workspaceId: 'ws_demo' });
    mocks.useQuery.mockReturnValue({
      data: wsAData,
      isLoading: false,
      isError: false,
      dataUpdatedAt: 1000,
      errorUpdatedAt: 0,
      refetch: mocks.refetch,
    });

    const { triggerUpdate } = renderHud();
    expect(screen.getByTitle('Sofia Ruiz')).toBeInTheDocument();

    // Switch workspace while query still transiently exposes previous workspace's data
    mocks.workspaceId = 'ws_other';
    mocks.workspaceName = 'Laboratorio Norte';
    mocks.useQuery.mockReturnValue({
      data: wsAData,
      isLoading: true,
      isError: false,
      dataUpdatedAt: 1000,
      errorUpdatedAt: 0,
      refetch: mocks.refetch,
    });
    triggerUpdate();

    expect(screen.queryByTitle('Sofia Ruiz')).not.toBeInTheDocument();
    expect(screen.queryByText('Estudio Central')).not.toBeInTheDocument();

    // New workspace payload arrives
    mocks.useQuery.mockReturnValue({
      data: makeFixtureData({
        workspaceId: 'ws_other',
        polledAt: '2026-12-02T12:12:00.000Z',
        items: [
          makeItem({
            id: 'router:ws_other_1',
            userId: 'u_9',
            userLabel: 'Diego Morales',
            createdAt: '2026-12-02T12:00:00.000Z',
          }),
        ],
      }),
      isLoading: false,
      isError: false,
      dataUpdatedAt: 2000,
      errorUpdatedAt: 0,
      refetch: mocks.refetch,
    });
    triggerUpdate();

    expect(screen.getByText('Laboratorio Norte')).toBeInTheDocument();
    expect(screen.getByTitle('Diego Morales')).toBeInTheDocument();
  });

  test('respects prefers-reduced-motion: no particles/RAF queued and clean return to IDLE', () => {
    mockMatchMedia(true);

    const freshData = makeFixtureData({
      polledAt: '2026-12-02T12:10:00.000Z',
      items: [
        makeItem({
          id: 'router:fresh_rm',
          createdAt: '2026-12-02T12:09:58.000Z',
        }),
      ],
    });
    mocks.useQuery.mockReturnValue({
      data: freshData,
      isLoading: false,
      isError: false,
      dataUpdatedAt: 1000,
      errorUpdatedAt: 0,
      refetch: mocks.refetch,
    });

    const { triggerUpdate } = renderHud();

    // Zero RAF loops scheduled, zero particles rendered
    expect(rafCallbacks).toHaveLength(0);
    expect(mocks.renderFrame).toHaveBeenCalled();
    expect(
      mocks.renderFrame.mock.calls[mocks.renderFrame.mock.calls.length - 1][0]
        .particles
    ).toEqual([]);
    expect(screen.getByText('LIVE · 5s POLL')).toBeInTheDocument();

    // Replay click focuses gateway without queuing particles or trapping active state
    fireEvent.click(
      screen.getByTitle('Sofia Ruiz: chat-primary -> OpenAI GPT-5')
    );
    expect(screen.getByText('FOCUSED AI GATEWAY')).toBeInTheDocument();
    expect(rafCallbacks).toHaveLength(0);

    // Subsequent idle poll transitions cleanly to IDLE (not trapped active!)
    mocks.useQuery.mockReturnValue({
      data: {
        ...freshData,
        polledAt: '2026-12-02T12:10:05.000Z',
      },
      isLoading: false,
      isError: false,
      dataUpdatedAt: 2000,
      errorUpdatedAt: 0,
      refetch: mocks.refetch,
    });
    triggerUpdate();

    expect(screen.getByText('IDLE · 5s POLL')).toBeInTheDocument();
    expect(rafCallbacks).toHaveLength(0);
  });

  test('handles initial error with Retry, transient poll error while retaining buffer, and focus auto-clear', () => {
    mocks.useQuery.mockReturnValue({
      data: undefined,
      isLoading: false,
      isError: true,
      dataUpdatedAt: 0,
      errorUpdatedAt: 1000,
      refetch: mocks.refetch,
    });

    const { triggerUpdate } = renderHud();
    expect(
      screen.getByText('Failed to load AI route flow telemetry.')
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(mocks.refetch).toHaveBeenCalledTimes(1);

    // Load data, focus router, then simulate transient poll error
    const firstPayload = makeFixtureData();
    mocks.useQuery.mockReturnValue({
      data: firstPayload,
      isLoading: false,
      isError: false,
      dataUpdatedAt: 2000,
      errorUpdatedAt: 0,
      refetch: mocks.refetch,
    });
    triggerUpdate();

    fireEvent.click(screen.getByTitle('chat-primary'));
    expect(screen.getByText('FOCUSED AI ROUTER')).toBeInTheDocument();

    mocks.useQuery.mockReturnValue({
      data: firstPayload,
      isLoading: false,
      isError: true,
      dataUpdatedAt: 2000,
      errorUpdatedAt: 3000,
      refetch: mocks.refetch,
    });
    triggerUpdate();
    expect(
      screen.getByText('Poll error · retaining last 2 routes')
    ).toBeInTheDocument();
    expect(screen.getByText('RETAINED SNAPSHOT')).toBeInTheDocument();

    // Rolling window shifts out focused router -> focus resets cleanly
    mocks.useQuery.mockReturnValue({
      data: makeFixtureData({
        polledAt: '2026-12-02T12:10:10.000Z',
        items: [
          makeItem({
            id: 'gateway:direct_only_next',
            kind: 'direct',
            routerId: null,
            routerName: null,
            gatewayId: 'g_2',
            gatewayName: 'Local vLLM',
            createdAt: '2026-12-02T12:00:00.000Z',
          }),
        ],
      }),
      isLoading: false,
      isError: false,
      dataUpdatedAt: 4000,
      errorUpdatedAt: 0,
      refetch: mocks.refetch,
    });
    triggerUpdate();

    expect(screen.getByText('TOPOLOGY INSPECTOR')).toBeInTheDocument();
    // Direct-only workspace hides the 03 · AI ROUTERS column axis label
    expect(screen.queryByText('03 · AI ROUTERS')).not.toBeInTheDocument();
  });

  test('renders burst state cleanly, clears burst on pause, and keeps routed+direct percentages summing to 100%', () => {
    // 3 routed + 5 direct (8 total): 37.5% -> 38% and 62% (never 101%)
    const splitItems: AIRouteFlowItem[] = [
      ...Array.from({ length: 3 }, (_, idx) =>
        makeItem({
          id: `router:r_${idx}`,
          createdAt: '2026-12-02T12:09:58.000Z',
        })
      ),
      ...Array.from({ length: 5 }, (_, idx) =>
        makeItem({
          id: `gateway:d_${idx}`,
          kind: 'direct',
          routerId: null,
          routerName: null,
          gatewayId: 'g_2',
          gatewayName: 'Local vLLM',
          createdAt: '2026-12-02T12:09:58.000Z',
        })
      ),
    ];

    mocks.useQuery.mockReturnValue({
      data: makeFixtureData({
        polledAt: '2026-12-02T12:10:00.000Z',
        items: splitItems,
      }),
      isLoading: false,
      isError: false,
      dataUpdatedAt: 1000,
      errorUpdatedAt: 0,
      refetch: mocks.refetch,
    });

    const { triggerUpdate } = renderHud();
    expect(screen.getByText('38%')).toBeInTheDocument();
    expect(screen.getByText('62%')).toBeInTheDocument();

    // Burst poll: 22 brand-new items
    const burstItems = Array.from({ length: 22 }, (_, idx) =>
      makeItem({
        id: `router:burst_${idx}`,
        createdAt: '2026-12-02T12:10:04.000Z',
      })
    );
    mocks.useQuery.mockReturnValue({
      data: makeFixtureData({
        polledAt: '2026-12-02T12:10:05.000Z',
        items: [...burstItems, ...splitItems],
      }),
      isLoading: false,
      isError: false,
      dataUpdatedAt: 2000,
      errorUpdatedAt: 0,
      refetch: mocks.refetch,
    });
    triggerUpdate();

    expect(screen.getByText('HIGH FLOW')).toBeInTheDocument();
    expect(
      screen.getByText('High-density route stream active')
    ).toBeInTheDocument();
    expect(screen.getByText('22 req/5s')).toBeInTheDocument();

    // Pausing immediately replaces burst / active labels with paused state
    fireEvent.click(screen.getByRole('button', { name: /POLL/i }));
    expect(screen.queryByText('HIGH FLOW')).not.toBeInTheDocument();
    expect(screen.getByText('PAUSED · 30')).toBeInTheDocument();
    expect(screen.getByText('PAUSED SNAPSHOT')).toBeInTheDocument();
  });

  test('renders clean empty state and StrictMode double-mount does not duplicate initial particles', () => {
    mocks.useQuery.mockReturnValue({
      data: {
        workspaceId: 'ws_demo',
        polledAt: '2026-12-02T12:10:00.000Z',
        limit: 100,
        items: [],
      },
      isLoading: false,
      isError: false,
      dataUpdatedAt: 1000,
      errorUpdatedAt: 0,
      refetch: mocks.refetch,
    });

    const { unmount } = render(<AIRouteFlowHud />);
    expect(screen.getByText('No recent AI routes yet')).toBeInTheDocument();
    expect(screen.getByText('No route records in buffer')).toBeInTheDocument();
    unmount();

    // StrictMode mount with 1 fresh item queues exactly 1 particle (not 2)
    mocks.renderFrame.mockClear();
    mocks.useQuery.mockReturnValue({
      data: makeFixtureData({
        polledAt: '2026-12-02T12:10:00.000Z',
        items: [
          makeItem({
            id: 'router:strict_1',
            createdAt: '2026-12-02T12:09:58.000Z',
          }),
        ],
      }),
      isLoading: false,
      isError: false,
      dataUpdatedAt: 2000,
      errorUpdatedAt: 0,
      refetch: mocks.refetch,
    });

    render(
      <React.StrictMode>
        <AIRouteFlowHud />
      </React.StrictMode>
    );

    expect(rafCallbacks.length).toBeGreaterThan(0);
    act(() => {
      flushSingleRaf(performance.now() + 16);
    });
    const strictFrame =
      mocks.renderFrame.mock.calls[mocks.renderFrame.mock.calls.length - 1][0];
    expect(strictFrame.particles).toHaveLength(1);
  });
});
