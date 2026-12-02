import React, {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { Link } from '@tanstack/react-router';
import { useTranslation } from '@i18next-toolkit/react';
import {
  LuArrowLeft,
  LuMaximize2,
  LuMinimize2,
  LuRefreshCw,
} from 'react-icons/lu';
import { trpc } from '@/api/trpc';
import { Loading } from '@/components/Loading';
import { useCurrentWorkspaceId, useCurrentWorkspaceSafe } from '@/store/user';
import { buildAIRouteTopology, classifyVisualKind } from './layout';
import {
  FLOW_PALETTE,
  getCorePassProgress,
  getCoreRadius,
  getEndNodePosition,
  getVisualColor,
  renderFlowCanvasFrame,
  resolveParticleRoute,
  routeMatchesFocus,
  type FlowParticle,
  type FlowRipple,
} from './ribbonCanvas';
import {
  CORE_NODE_ID,
  type AIRouteFlowItem,
  type AIRouteVisualKind,
} from './types';
import './AIRouteFlowHud.css';

const POLL_INTERVAL_MS = 5_000;
const POLL_LIMIT = 100;
const INITIAL_LIVE_WINDOW_MS = 15_000;
const MAX_PARTICLES_PER_BATCH = 90;
const MAX_ACTIVE_PARTICLES = 220;

function getPrefersReducedMotion(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  );
}

interface PollCountdownLabelProps {
  live: boolean;
  resetKey: string;
  intervalMs: number;
}

const PollCountdownLabel: React.FC<PollCountdownLabelProps> = React.memo(
  ({ live, resetKey, intervalMs }) => {
    const { t } = useTranslation();
    const [remainSec, setRemainSec] = useState(intervalMs / 1000);

    useEffect(() => {
      if (!live) {
        return;
      }
      const targetAt = Date.now() + intervalMs;
      setRemainSec(intervalMs / 1000);
      const timer = window.setInterval(() => {
        const remain = Math.max(0, (targetAt - Date.now()) / 1000);
        setRemainSec(remain);
      }, 200);
      return () => window.clearInterval(timer);
    }, [live, resetKey, intervalMs]);

    return (
      <span style={{ color: '#a1a1aa' }}>
        {live
          ? t('next {{sec}}s', { sec: remainSec.toFixed(1) })
          : t('manual')}
      </span>
    );
  }
);
PollCountdownLabel.displayName = 'PollCountdownLabel';

function formatLatency(item: Pick<AIRouteFlowItem, 'ttft' | 'duration'>): string {
  const ms = item.ttft > 0 ? item.ttft : item.duration;
  if (ms <= 0) {
    return '—';
  }
  if (ms >= 10_000) {
    return `${(ms / 1000).toFixed(1)}s`;
  }
  return `${Math.round(ms)}ms`;
}

function formatMs(ms: number | null): string {
  if (ms == null || ms <= 0) {
    return '—';
  }
  if (ms >= 10_000) {
    return `${(ms / 1000).toFixed(1)}s`;
  }
  return `${Math.round(ms)}ms`;
}

function createFlowParticle(
  route: {
    userId: string;
    routerId: string | null;
    gatewayId: string | null;
    kind: AIRouteVisualKind;
  },
  options?: { delaySec?: number; replay?: boolean }
): FlowParticle {
  const isFailed = route.kind === 'failed' || route.kind === 'failover';
  return {
    userId: route.userId,
    routerId: route.routerId,
    gatewayId: route.gatewayId,
    kind: route.kind,
    progress: 0,
    speed: options?.replay
      ? 0.44
      : (0.3 + Math.random() * 0.14) * (route.kind === 'direct' ? 1.08 : 1.0),
    size: options?.replay
      ? 2.0
      : isFailed
        ? 1.85
        : 1.15 + Math.random() * 0.55,
    offsetY: options?.replay ? 0 : (Math.random() - 0.5) * 10,
    passedCore: false,
    endedSpark: false,
    delaySec: options?.delaySec ?? 0,
  };
}

export const AIRouteFlowHud: React.FC = React.memo(() => {
  const { t } = useTranslation();
  const workspaceId = useCurrentWorkspaceId();
  const workspace = useCurrentWorkspaceSafe();

  const [live, setLive] = useState(true);
  const [focusId, setFocusId] = useState<string | null>(null);
  const [focusLogId, setFocusLogId] = useState<string | null>(null);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [lastBatchNewCount, setLastBatchNewCount] = useState(0);
  const [hasActiveParticles, setHasActiveParticles] = useState(false);

  const containerRef = useRef<HTMLElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);

  const particlesRef = useRef<FlowParticle[]>([]);
  const ripplesRef = useRef<FlowRipple[]>([]);
  const seenIdsRef = useRef<Set<string>>(new Set());
  const initializedWorkspaceRef = useRef<string | null>(null);
  const lastPolledAtRef = useRef<string | null>(null);
  const activeParticlesStateRef = useRef(false);
  const reducedMotionRef = useRef<boolean>(getPrefersReducedMotion());
  const rafIdRef = useRef<number | null>(null);
  const lastTsRef = useRef<number>(0);

  const { data, isLoading, isError, dataUpdatedAt, errorUpdatedAt, refetch } =
    trpc.aiRouter.recentFlow.useQuery(
      {
        workspaceId,
        limit: POLL_LIMIT,
      },
      {
        enabled: Boolean(workspaceId),
        refetchInterval: live ? POLL_INTERVAL_MS : false,
        refetchIntervalInBackground: false,
      }
    );

  const scopedData = data?.workspaceId === workspaceId ? data : undefined;
  const items = scopedData?.items ?? [];
  const hasScopedData = Boolean(scopedData);
  const pollResetKey = `${workspaceId}:${dataUpdatedAt ?? 0}:${errorUpdatedAt ?? 0}:${scopedData?.polledAt ?? ''}`;

  const topology = useMemo(
    () =>
      buildAIRouteTopology(items, {
        anonymousLabel: t('Anonymous'),
        otherLabel: (hiddenCount) => t('Other (+{{num}})', { num: hiddenCount }),
      }),
    [items, t]
  );

  const topologyRef = useRef(topology);
  topologyRef.current = topology;
  const focusIdRef = useRef(focusId);
  focusIdRef.current = focusId;
  const isIdleRef = useRef(true);
  const isBurstRef = useRef(false);

  const isIdle =
    !hasActiveParticles && (!live || isError || lastBatchNewCount === 0);
  const isBurst = live && !isError && lastBatchNewCount >= 20;
  isIdleRef.current = isIdle;
  isBurstRef.current = isBurst;

  const paintCurrentFrame = useCallback(() => {
    const canvas = canvasRef.current;
    if (!canvas) {
      return;
    }
    renderFlowCanvasFrame({
      canvas,
      topology: topologyRef.current,
      particles: reducedMotionRef.current ? [] : particlesRef.current,
      ripples: reducedMotionRef.current ? [] : ripplesRef.current,
      focusId: focusIdRef.current,
      isIdle: isIdleRef.current,
      isBurst: isBurstRef.current,
    });
  }, []);

  const stopAnimationLoop = useCallback(() => {
    if (rafIdRef.current !== null) {
      window.cancelAnimationFrame(rafIdRef.current);
      rafIdRef.current = null;
    }
  }, []);

  const ensureAnimationLoop = useCallback(() => {
    if (reducedMotionRef.current || rafIdRef.current !== null) {
      return;
    }
    if (particlesRef.current.length === 0 && ripplesRef.current.length === 0) {
      paintCurrentFrame();
      return;
    }

    lastTsRef.current = performance.now();

    const step = (now: number) => {
      rafIdRef.current = null;
      const dt = Math.min(0.06, Math.max(0, (now - lastTsRef.current) / 1000));
      lastTsRef.current = now;

      const canvas = canvasRef.current;
      const currentTopology = topologyRef.current;

      if (canvas && !reducedMotionRef.current) {
        const cw = canvas.clientWidth || 1440;
        const ch = canvas.clientHeight || 900;

        const particles = particlesRef.current;
        for (let i = particles.length - 1; i >= 0; i -= 1) {
          const p = particles[i];
          const resolved = resolveParticleRoute(p, currentTopology);
          if (!resolved) {
            particles.splice(i, 1);
            continue;
          }
          p.userId = resolved.userId;
          p.routerId = resolved.routerId;
          p.gatewayId = resolved.gatewayId;

          if (p.delaySec > 0) {
            p.delaySec = Math.max(0, p.delaySec - dt);
            continue;
          }
          p.progress += dt * p.speed;
          const corePassT = getCorePassProgress(p);
          if (!p.passedCore && p.progress >= corePassT) {
            p.passedCore = true;
            if (Math.random() < 0.14) {
              ripplesRef.current.push({
                x: currentTopology.core.nx * cw,
                y: currentTopology.core.ny * ch,
                r: getCoreRadius(cw),
                alpha: 0.28,
                color: getVisualColor(p.kind),
              });
            }
          }
          if (
            !p.endedSpark &&
            p.progress >= 1 &&
            p.kind === 'failed' &&
            !p.gatewayId
          ) {
            p.endedSpark = true;
            const endPos = getEndNodePosition(p, currentTopology, cw, ch);
            ripplesRef.current.push({
              x: endPos.x,
              y: endPos.y,
              r: 10,
              alpha: 0.72,
              color: FLOW_PALETTE.failed,
            });
          }
          const maxProgress = 1 + (p.kind === 'direct' ? 0.19 : 0.16);
          if (p.progress >= maxProgress) {
            particles.splice(i, 1);
          }
        }

        const ripples = ripplesRef.current;
        for (let k = ripples.length - 1; k >= 0; k -= 1) {
          ripples[k].r += dt * 76;
          ripples[k].alpha -= dt * 0.58;
          if (ripples[k].alpha <= 0) {
            ripples.splice(k, 1);
          }
        }

        const nextHasActive = particles.length > 0;
        if (nextHasActive !== activeParticlesStateRef.current) {
          activeParticlesStateRef.current = nextHasActive;
          setHasActiveParticles(nextHasActive);
        }
      }

      paintCurrentFrame();

      if (
        !reducedMotionRef.current &&
        (particlesRef.current.length > 0 || ripplesRef.current.length > 0)
      ) {
        rafIdRef.current = window.requestAnimationFrame(step);
      }
    };

    rafIdRef.current = window.requestAnimationFrame(step);
  }, [paintCurrentFrame]);

  // Reset state cleanly if workspace changes
  useEffect(() => {
    if (initializedWorkspaceRef.current !== workspaceId) {
      stopAnimationLoop();
      initializedWorkspaceRef.current = null;
      lastPolledAtRef.current = null;
      seenIdsRef.current = new Set();
      particlesRef.current = [];
      ripplesRef.current = [];
      activeParticlesStateRef.current = false;
      setHasActiveParticles(false);
      setLastBatchNewCount(0);
      setFocusId(null);
      setFocusLogId(null);
    }
  }, [stopAnimationLoop, workspaceId]);

  // Listen to prefers-reduced-motion changes dynamically
  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
      return;
    }
    const mq = window.matchMedia('(prefers-reduced-motion: reduce)');
    const apply = (matches: boolean) => {
      reducedMotionRef.current = matches;
      if (matches) {
        stopAnimationLoop();
        particlesRef.current = [];
        ripplesRef.current = [];
        if (activeParticlesStateRef.current) {
          activeParticlesStateRef.current = false;
          setHasActiveParticles(false);
        }
      }
      paintCurrentFrame();
    };
    reducedMotionRef.current = mq.matches;

    const onChange = (event: MediaQueryListEvent) => apply(event.matches);
    if (typeof mq.addEventListener === 'function') {
      mq.addEventListener('change', onChange);
      return () => mq.removeEventListener('change', onChange);
    }
    mq.addListener?.(onChange);
    return () => mq.removeListener?.(onChange);
  }, [paintCurrentFrame, stopAnimationLoop]);

  // Clear focus if selected node disappears after rolling 100-item window shifts
  useEffect(() => {
    if (!focusId || focusId === CORE_NODE_ID) {
      return;
    }
    const exists =
      topology.users.some((u) => u.id === focusId) ||
      topology.routers.some((r) => r.id === focusId) ||
      topology.gateways.some((g) => g.id === focusId);
    if (!exists) {
      setFocusId(null);
      setFocusLogId(null);
    }
  }, [focusId, topology]);

  // Process each 5s polling snapshot -> diff new route IDs & schedule comet ribbons
  useEffect(() => {
    if (!scopedData) {
      return;
    }
    if (lastPolledAtRef.current === scopedData.polledAt) {
      return;
    }
    lastPolledAtRef.current = scopedData.polledAt;

    const polledAtMs = Date.parse(scopedData.polledAt) || Date.now();
    const isInitialLoad = initializedWorkspaceRef.current !== workspaceId;

    if (isInitialLoad) {
      initializedWorkspaceRef.current = workspaceId;
      seenIdsRef.current = new Set(scopedData.items.map((item) => item.id));

      const freshItems = scopedData.items.filter((item) => {
        const ts = Date.parse(item.createdAt);
        return Number.isFinite(ts) && polledAtMs - ts <= INITIAL_LIVE_WINDOW_MS;
      });
      // Keep the 5s rate badge & burst threshold calibrated to 5s even though
      // initial animation replays items from the last 15s window.
      const recentFiveSecCount = freshItems.filter((item) => {
        const ts = Date.parse(item.createdAt);
        return Number.isFinite(ts) && polledAtMs - ts <= POLL_INTERVAL_MS;
      }).length;
      setLastBatchNewCount(recentFiveSecCount);

      if (freshItems.length > 0 && !reducedMotionRef.current) {
        const batch = freshItems.slice(0, MAX_PARTICLES_PER_BATCH);
        const spreadSec = Math.min(3.5, Math.max(0.8, batch.length * 0.14));
        let queued = 0;
        batch.forEach((item, index) => {
          const mapped = topology.itemRoutes[item.id];
          if (!mapped) {
            return;
          }
          const delaySec =
            batch.length === 1
              ? 0
              : (index / batch.length) * spreadSec + Math.random() * 0.25;
          particlesRef.current.push(createFlowParticle(mapped, { delaySec }));
          queued += 1;
        });
        if (queued > 0) {
          if (!activeParticlesStateRef.current) {
            activeParticlesStateRef.current = true;
            setHasActiveParticles(true);
          }
          ensureAnimationLoop();
        }
      }
      return;
    }

    const newItems = scopedData.items.filter(
      (item) => !seenIdsRef.current.has(item.id)
    );
    for (const item of newItems) {
      seenIdsRef.current.add(item.id);
    }
    if (seenIdsRef.current.size > 1000) {
      const keep = new Set(scopedData.items.map((item) => item.id));
      seenIdsRef.current = keep;
    }

    setLastBatchNewCount(newItems.length);

    if (newItems.length > 0 && !reducedMotionRef.current) {
      const canvas = canvasRef.current;
      const cw = canvas?.clientWidth || 1440;
      const ch = canvas?.clientHeight || 900;
      ripplesRef.current.push({
        x: topology.core.nx * cw,
        y: topology.core.ny * ch,
        r: getCoreRadius(cw),
        alpha: 0.52,
        color: FLOW_PALETTE.routed,
      });

      const batch = newItems.slice(0, MAX_PARTICLES_PER_BATCH);
      const staggerWindowSec = 4.5;
      let queued = 0;
      batch.forEach((item, index) => {
        const mapped = topology.itemRoutes[item.id];
        if (!mapped) {
          return;
        }
        const delaySec =
          batch.length === 1
            ? 0
            : (index / batch.length) * staggerWindowSec + Math.random() * 0.22;
        particlesRef.current.push(createFlowParticle(mapped, { delaySec }));
        queued += 1;
      });

      if (particlesRef.current.length > MAX_ACTIVE_PARTICLES) {
        particlesRef.current.splice(
          0,
          particlesRef.current.length - MAX_ACTIVE_PARTICLES
        );
      }

      if (queued > 0 && !activeParticlesStateRef.current) {
        activeParticlesStateRef.current = true;
        setHasActiveParticles(true);
      }
      ensureAnimationLoop();
    }
  }, [ensureAnimationLoop, scopedData, topology, workspaceId]);

  // Fullscreen listener
  useEffect(() => {
    const onFullscreenChange = () => {
      setIsFullscreen(Boolean(document.fullscreenElement));
      paintCurrentFrame();
    };
    document.addEventListener('fullscreenchange', onFullscreenChange);
    return () =>
      document.removeEventListener('fullscreenchange', onFullscreenChange);
  }, [paintCurrentFrame]);

  const toggleFullscreen = useCallback(() => {
    const el = containerRef.current;
    if (!el) {
      return;
    }
    if (!document.fullscreenElement) {
      el.requestFullscreen?.().catch(() => {});
    } else {
      document.exitFullscreen?.().catch(() => {});
    }
  }, []);

  // Paint on demand whenever static scene state changes (no idle 60fps spin)
  useEffect(() => {
    if (!hasScopedData) {
      return;
    }
    if (rafIdRef.current === null) {
      paintCurrentFrame();
    }
  }, [topology, focusId, isIdle, isBurst, hasScopedData, paintCurrentFrame]);

  // Observe canvas resize & manage RAF lifecycle (StrictMode-safe)
  useEffect(() => {
    if (!hasScopedData) {
      return;
    }
    const canvas = canvasRef.current;

    if (
      !reducedMotionRef.current &&
      (particlesRef.current.length > 0 || ripplesRef.current.length > 0)
    ) {
      ensureAnimationLoop();
    }

    let resizeObserver: ResizeObserver | null = null;
    const onResize = () => paintCurrentFrame();

    if (canvas && typeof ResizeObserver !== 'undefined') {
      resizeObserver = new ResizeObserver(onResize);
      resizeObserver.observe(canvas);
    } else if (typeof window !== 'undefined') {
      window.addEventListener('resize', onResize);
    }

    return () => {
      resizeObserver?.disconnect();
      if (typeof window !== 'undefined') {
        window.removeEventListener('resize', onResize);
      }
      stopAnimationLoop();
    };
  }, [ensureAnimationLoop, hasScopedData, paintCurrentFrame, stopAnimationLoop]);

  const handleToggleNodeFocus = useCallback((nodeId: string) => {
    setFocusId((prev) => (prev === nodeId ? null : nodeId));
    setFocusLogId(null);
  }, []);

  const handleReplayLog = useCallback(
    (item: AIRouteFlowItem) => {
      const mapped = topology.itemRoutes[item.id];
      setFocusLogId(item.id);
      if (mapped) {
        setFocusId(mapped.gatewayId ?? mapped.routerId ?? mapped.userId);
        if (!reducedMotionRef.current) {
          particlesRef.current.push(createFlowParticle(mapped, { replay: true }));
          if (particlesRef.current.length > MAX_ACTIVE_PARTICLES) {
            particlesRef.current.splice(
              0,
              particlesRef.current.length - MAX_ACTIVE_PARTICLES
            );
          }
          if (!activeParticlesStateRef.current) {
            activeParticlesStateRef.current = true;
            setHasActiveParticles(true);
          }
          ensureAnimationLoop();
        }
      }
    },
    [ensureAnimationLoop, topology.itemRoutes]
  );

  const isNodeConnectedToFocus = useCallback(
    (nodeId: string): boolean => {
      if (!focusId || focusId === CORE_NODE_ID || focusId === nodeId) {
        return true;
      }
      return topology.links.some(
        (link) =>
          routeMatchesFocus(link, focusId) &&
          (link.userId === nodeId ||
            link.routerId === nodeId ||
            link.gatewayId === nodeId)
      );
    },
    [focusId, topology.links]
  );

  // Build Inspector summary
  const inspector = useMemo(() => {
    const formatHiddenList = (labelsList: string[], hiddenCount: number) => {
      const joined = labelsList.join(', ');
      const remaining = hiddenCount - labelsList.length;
      return remaining > 0
        ? t('{{list}}, +{{num}} more', { list: joined, num: remaining })
        : joined;
    };

    if (!focusId) {
      return {
        eyebrow: t('TOPOLOGY INSPECTOR'),
        title: t('Workspace Routing Overview'),
        detail:
          topology.summary.total === 0
            ? t(
                'Waiting for workspace AI requests. Routes through AI Routers and direct AI Gateways will stream here automatically.'
              )
            : t(
                'Click any User, Router, Gateway, or recent trace row to isolate its glowing optical paths and replay a tracer pulse.'
              ),
      };
    }

    if (focusId === CORE_NODE_ID) {
      return {
        eyebrow: t('FOCUSED · CORE HUB'),
        title: t('Tianji Core Relay'),
        detail: t(
          'Processed {{total}} recent requests: {{routed}} dispatched via AI Routers and {{direct}} sent directly to AI Gateways.',
          {
            total: topology.summary.total,
            routed: topology.summary.routedCount,
            direct: topology.summary.directCount,
          }
        ),
      };
    }

    const user = topology.users.find((u) => u.id === focusId);
    if (user) {
      const detail = user.isAggregate
        ? t('Aggregated callers: {{list}}', {
            list: formatHiddenList(user.hiddenLabels, user.hiddenCount),
          })
        : t(
            '{{routed}} via AI Router · {{direct}} direct to Gateway · {{failed}} failed ({{share}}% of window).',
            {
              routed: user.routedCount,
              direct: user.directCount,
              failed: user.failedCount,
              share: user.sharePct,
            }
          );
      return {
        eyebrow: t('FOCUSED CALLER'),
        title: `${user.label} (${user.count}/${topology.summary.total})`,
        detail,
      };
    }

    const router = topology.routers.find((r) => r.id === focusId);
    if (router) {
      const detail = router.isAggregate
        ? t('Aggregated routers: {{list}}', {
            list: formatHiddenList(router.hiddenLabels, router.hiddenCount),
          })
        : t(
            'Protocol: {{protocol}} · {{failover}} failovers · {{failed}} failed requests in recent window.',
            {
              protocol: router.protocol ?? '—',
              failover: router.failoverCount,
              failed: router.failedCount,
            }
          );
      return {
        eyebrow: t('FOCUSED AI ROUTER'),
        title: `${router.label} (${router.count}/${topology.summary.total})`,
        detail,
      };
    }

    const gateway = topology.gateways.find((g) => g.id === focusId);
    if (gateway) {
      const detail = gateway.isAggregate
        ? t('Aggregated gateways: {{list}}', {
            list: formatHiddenList(gateway.hiddenLabels, gateway.hiddenCount),
          })
        : t(
            'Provider: {{provider}} · Avg TTFT {{ttft}} · {{routed}} routed / {{direct}} direct · {{failed}} failed.',
            {
              provider: gateway.provider ?? '—',
              ttft: formatMs(gateway.avgTtftMs),
              routed: gateway.routedCount,
              direct: gateway.directCount,
              failed: gateway.failedCount,
            }
          );
      return {
        eyebrow: t('FOCUSED AI GATEWAY'),
        title: `${gateway.label} (${gateway.count}/${topology.summary.total})`,
        detail,
      };
    }

    return {
      eyebrow: t('TOPOLOGY INSPECTOR'),
      title: t('Workspace Routing Overview'),
      detail: t('Click any node or trace row to inspect its routes.'),
    };
  }, [focusId, t, topology]);

  const routedPct =
    topology.summary.total > 0
      ? Math.round((topology.summary.routedCount / topology.summary.total) * 100)
      : 0;
  const directPct = topology.summary.total > 0 ? 100 - routedPct : 0;

  if (isLoading && !scopedData) {
    return (
      <main className="tianji-route-flow-hud flex items-center justify-center">
        <Loading />
      </main>
    );
  }

  if (isError && !scopedData) {
    return (
      <main className="tianji-route-flow-hud flex flex-col items-center justify-center gap-4">
        <div className="text-sm text-zinc-300">
          {t('Failed to load AI route flow telemetry.')}
        </div>
        <div className="flex items-center gap-3">
          <button
            type="button"
            className="rf-ctrl-btn"
            onClick={() => refetch()}
          >
            <LuRefreshCw size={13} />
            <span>{t('Retry')}</span>
          </button>
          <Link to="/aiRouter" className="rf-back-link">
            <LuArrowLeft size={12} />
            <span>{t('Back')}</span>
          </Link>
        </div>
      </main>
    );
  }

  const pollDotClass = !live
    ? 'is-paused'
    : isError
      ? 'is-error'
      : isIdle
        ? 'is-idle'
        : '';

  const pollStateLabel = !live
    ? t('PAUSED')
    : isIdle
      ? t('IDLE · 5s POLL')
      : t('LIVE · 5s POLL');

  const streamStatusText = isError
    ? t('Poll error · retaining last {{num}} routes', {
        num: topology.summary.total,
      })
    : !live
      ? topology.summary.total === 0
        ? t('Polling paused · waiting for workspace routes')
        : t('Polling paused · holding last {{num}} routes', {
            num: topology.summary.total,
          })
      : topology.summary.total === 0
        ? t('Waiting for first workspace route')
        : isIdle
          ? t('No new traffic · holding last {{num}} routes', {
              num: topology.summary.total,
            })
          : isBurst
            ? t('High-density route stream active')
            : t('Live route flow active');

  const bufferPanelTag = !live
    ? t('PAUSED SNAPSHOT')
    : isError || isIdle
      ? t('RETAINED SNAPSHOT')
      : t('POLLING 5s');

  return (
    <main ref={containerRef} className="tianji-route-flow-hud">
      <canvas
        ref={canvasRef}
        className="rf-canvas"
        role="img"
        aria-label={t(
          'Optical Sankey AI routing flow canvas displaying glowing light trails from callers through Tianji core to AI Routers and AI Gateways'
        )}
      />

      {/* Column Axis Headers */}
      <div className="rf-axis-row" aria-hidden="true">
        <div className="rf-axis-label" style={{ left: '11%' }}>
          {t('01 · USERS')}
        </div>
        <div className="rf-axis-label" style={{ left: '33%' }}>
          {t('02 · TIANJI CORE')}
        </div>
        {(!topology.hasDirect || topology.hasRouters) && (
          <div className="rf-axis-label" style={{ left: '59%' }}>
            {t('03 · AI ROUTERS')}
          </div>
        )}
        <div className="rf-axis-label" style={{ left: '87%' }}>
          {t('04 · AI GATEWAYS')}
        </div>
      </div>

      {/* Synchronized Interactive DOM Nodes */}
      <div className="rf-nodes-layer">
        {/* Callers / Users */}
        {topology.users.map((user) => {
          const isSelected = focusId === user.id;
          const isDim = !isNodeConnectedToFocus(user.id);
          return (
            <button
              key={user.id}
              type="button"
              aria-pressed={isSelected}
              className={`rf-node-btn rf-node-user${isSelected ? ' is-selected' : ''}${isDim ? ' is-dim' : ''}${user.isAggregate ? ' is-aggregate' : ''}`}
              style={{ left: `${user.nx * 100}%`, top: `${user.ny * 100}%` }}
              onClick={() => handleToggleNodeFocus(user.id)}
              title={user.label}
            >
              <div className="rf-node-head">
                <span className="rf-node-name">{user.label}</span>
                <span className="rf-node-count is-routed">
                  {t('{{num}} req', { num: user.count })}
                </span>
              </div>
              <div className="rf-node-sub">
                <span>
                  {user.isAggregate
                    ? t('{{num}} callers', { num: user.hiddenCount })
                    : user.isAnonymous
                      ? t('Unidentified')
                      : t('Workspace User')}
                </span>
                <span>{user.sharePct}%</span>
              </div>
            </button>
          );
        })}

        {/* Central Tianji Core Hub */}
        <button
          type="button"
          aria-pressed={focusId === CORE_NODE_ID}
          className={`rf-core-btn${focusId === CORE_NODE_ID ? ' is-selected' : ''}${isBurst ? ' is-burst' : ''}${isIdle ? ' is-idle' : ''}`}
          style={{
            left: `${topology.core.nx * 100}%`,
            top: `${topology.core.ny * 100}%`,
          }}
          aria-label={t('Focus Tianji Core Hub')}
          onClick={() => handleToggleNodeFocus(CORE_NODE_ID)}
        >
          <svg
            width="32"
            height="32"
            viewBox="0 0 512 512"
            fill="none"
            aria-hidden="true"
          >
            <path
              d="M257.106 206.055C277.953 206.822 330.317 199.265 373.004 162.897C404.216 168.882 434.586 174.598 445.87 176.708C389.643 210.083 298.416 268.202 257.106 268.202C212.577 268.202 114.242 210.083 53.6336 176.708C65.7966 174.598 98.5337 168.882 132.178 162.897C178.191 199.265 234.636 206.822 257.106 206.055Z"
              fill="#f4f4f5"
            />
            <path
              d="M257.106 289.493C270.303 289.493 303.236 287.997 347.759 270.503C338.579 282.012 327.104 319.415 318.497 332.65C297.842 361.422 274.089 379.145 257.106 392.495C238.8 379.145 213.196 361.422 190.931 332.65C181.654 319.415 169.285 282.012 159.39 270.503C207.382 287.997 243.91 289.493 257.106 289.493Z"
              fill={FLOW_PALETTE.routed}
            />
            <path
              d="M375.299 235.402C388.113 232.717 415.691 226.655 423.494 223.893C403.986 282.587 312.186 392.495 265.139 450.039L275.466 391.344C275.466 391.344 306.449 367.176 321.366 344.159C336.284 321.142 375.299 235.402 375.299 235.402Z"
              fill="#d4d4d8"
            />
            <path
              d="M257.106 48.3858L273.745 34L324.809 51.8385L352.349 159.445C336.284 175.557 303.465 194.546 257.106 194.546C207.135 194.546 171.759 175.557 154.442 159.445L184.128 51.8385L239.171 34L257.106 48.3858Z"
              fill="#f4f4f5"
            />
            <path
              d="M129.704 235.402C115.892 232.717 86.1645 226.655 77.7535 223.893C98.7811 282.587 197.734 392.495 248.448 450.039L237.316 391.344C237.316 391.344 203.919 367.176 187.839 344.159C171.759 321.142 129.704 235.402 129.704 235.402Z"
              fill="#d4d4d8"
            />
          </svg>
          <span className="rf-core-title">TIANJI</span>
          <span className="rf-core-badge">
            {topology.summary.total === 0
              ? t('STANDBY')
              : !live
                ? t('PAUSED · {{num}}', { num: topology.summary.total })
                : isIdle
                  ? t('HOLD · {{num}}', { num: topology.summary.total })
                  : isBurst
                    ? t('HIGH FLOW')
                    : t('{{num}} REQ', { num: topology.summary.total })}
          </span>
        </button>

        {/* AI Routers */}
        {topology.routers.map((router) => {
          const isSelected = focusId === router.id;
          const isDim = !isNodeConnectedToFocus(router.id);
          const metaColor =
            router.failedCount > 0
              ? FLOW_PALETTE.failed
              : router.failoverCount > 0
                ? '#fbbf24'
                : '#4ade80';
          const metaLabel =
            router.failedCount > 0
              ? t('{{num}} failed', { num: router.failedCount })
              : router.failoverCount > 0
                ? t('{{num}} retry', { num: router.failoverCount })
                : t('healthy');

          return (
            <button
              key={router.id}
              type="button"
              aria-pressed={isSelected}
              className={`rf-node-btn rf-node-router${isSelected ? ' is-selected' : ''}${isDim ? ' is-dim' : ''}${router.isAggregate ? ' is-aggregate' : ''}`}
              style={{
                left: `${router.nx * 100}%`,
                top: `${router.ny * 100}%`,
              }}
              onClick={() => handleToggleNodeFocus(router.id)}
              title={router.label}
            >
              <div className="rf-node-head">
                <span className="rf-node-name">{router.label}</span>
                <span className="rf-node-count is-routed">
                  {t('{{num}} req', { num: router.count })}
                </span>
              </div>
              <div className="rf-node-sub">
                <span>
                  {router.isAggregate
                    ? t('{{num}} routers', { num: router.hiddenCount })
                    : (router.protocol ?? t('router'))}
                </span>
                <span style={{ color: metaColor }}>{metaLabel}</span>
              </div>
            </button>
          );
        })}

        {/* Direct Bypass Rail Indicator */}
        {topology.hasDirect && (
          <div
            className="rf-direct-pill"
            style={{
              left: '59%',
              top: topology.hasRouters
                ? `${topology.directBypassY * 100}%`
                : `${topology.core.ny * 100}%`,
            }}
          >
            {t('DIRECT BYPASS · {{num}} REQ', {
              num: topology.summary.directCount,
            })}
          </div>
        )}

        {/* AI Gateways */}
        {topology.gateways.map((gw) => {
          const isSelected = focusId === gw.id;
          const isDim = !isNodeConnectedToFocus(gw.id);
          const dotColor =
            gw.status === 'warn'
              ? FLOW_PALETTE.failed
              : gw.status === 'direct'
                ? FLOW_PALETTE.direct
                : '#4ade80';

          return (
            <button
              key={gw.id}
              type="button"
              aria-pressed={isSelected}
              className={`rf-node-btn rf-node-gateway${isSelected ? ' is-selected' : ''}${isDim ? ' is-dim' : ''}${gw.isAggregate ? ' is-aggregate' : ''}`}
              style={{ left: `${gw.nx * 100}%`, top: `${gw.ny * 100}%` }}
              onClick={() => handleToggleNodeFocus(gw.id)}
              title={gw.label}
            >
              <div className="rf-node-head">
                <span className="rf-gw-title">
                  <span
                    className="rf-status-dot"
                    style={{
                      background: dotColor,
                      boxShadow: `0 0 8px ${dotColor}`,
                    }}
                  />
                  <span className="rf-node-name">{gw.label}</span>
                </span>
                <span className="rf-node-count">
                  {t('{{num}} req', { num: gw.count })}
                </span>
              </div>
              <div className="rf-node-sub">
                <span>
                  {gw.isAggregate
                    ? t('{{num}} gateways', { num: gw.hiddenCount })
                    : (gw.provider ?? t('gateway'))}
                </span>
                <span>
                  {formatMs(gw.avgTtftMs ?? gw.avgDurationMs)} ·{' '}
                  {t('{{routed}}R/{{direct}}D', {
                    routed: gw.routedCount,
                    direct: gw.directCount,
                  })}
                </span>
              </div>
            </button>
          );
        })}
      </div>

      {/* Empty Workspace Callout */}
      {topology.summary.total === 0 && (
        <div className="rf-empty-callout" role="status">
          <h2>{t('No recent AI routes yet')}</h2>
          <p>
            {t(
              'Polling the latest 100 workspace requests every 5 seconds. Send traffic through an AI Router or AI Gateway to watch routes light up live.'
            )}
          </p>
          <div className="rf-empty-actions">
            <Link to="/aiRouter" className="rf-back-link">
              {t('Open AI Router')}
            </Link>
            <Link to="/aiGateway" className="rf-back-link">
              {t('Open AI Gateway')}
            </Link>
          </div>
        </div>
      )}

      {/* 4-Corner HUD Layer */}
      <div className="rf-hud-layer">
        {/* TOP ROW */}
        <div className="rf-hud-row">
          {/* TOP-LEFT: Workspace Title & KPI Strip */}
          <section className="rf-tl">
            <div className="rf-eyebrow">
              <Link
                to="/aiRouter"
                className="rf-back-link"
                aria-label={t('Back to AI Router')}
              >
                <LuArrowLeft size={11} />
                <span>{t('Back')}</span>
              </Link>
              <span className="rf-brand-inline">
                <span className="rf-brand-dot" />
                TIANJI
              </span>
              <span>{t('AI ROUTE TELEMETRY · LAST 100')}</span>
            </div>

            <div className="rf-title-row">
              <h1 className="rf-title">
                {workspace?.name || t('Workspace')}
              </h1>
            </div>

            <div className="rf-kpi-row">
              <div className="rf-kpi">
                <b>{topology.summary.total}</b>
                <span>{t('Window')}</span>
              </div>
              <div className="rf-kpi">
                <b className="is-routed">{routedPct}%</b>
                <span>{t('Via Router')}</span>
              </div>
              <div className="rf-kpi">
                <b className="is-direct">{directPct}%</b>
                <span>{t('Direct GW')}</span>
              </div>
              <div className="rf-kpi">
                <b className="is-ok">
                  {topology.summary.successRate != null
                    ? `${topology.summary.successRate}%`
                    : '—'}
                </b>
                <span>{t('Success')}</span>
              </div>
            </div>
          </section>

          {/* TOP-RIGHT: 5s Polling Heartbeat & Fullscreen Toggle */}
          <section className="rf-tr">
            <div className="rf-controls">
              <button
                type="button"
                className="rf-ctrl-btn"
                aria-pressed={live}
                onClick={() => setLive((prev) => !prev)}
              >
                <span className={`rf-live-dot ${pollDotClass}`} />
                <span>{pollStateLabel}</span>
                <PollCountdownLabel
                  live={live}
                  resetKey={pollResetKey}
                  intervalMs={POLL_INTERVAL_MS}
                />
              </button>

              <button
                type="button"
                className="rf-ctrl-btn is-icon"
                aria-label={
                  isFullscreen ? t('Exit fullscreen') : t('Enter fullscreen')
                }
                title={
                  isFullscreen ? t('Exit fullscreen') : t('Enter fullscreen')
                }
                onClick={toggleFullscreen}
              >
                {isFullscreen ? (
                  <LuMinimize2 size={14} />
                ) : (
                  <LuMaximize2 size={14} />
                )}
              </button>
            </div>

            <div className="rf-stream-meta">
              <span role="status" aria-live="polite">
                {streamStatusText}
              </span>
              <span className="rf-stream-rate">
                {live
                  ? t('{{num}} req/5s', { num: lastBatchNewCount })
                  : t('paused')}
              </span>
            </div>
          </section>
        </div>

        {/* BOTTOM ROW */}
        <div className="rf-hud-row is-bottom">
          {/* BOTTOM-LEFT: Recent 100 Routes Ticker */}
          <section className="rf-panel rf-panel-logs">
            <div className="rf-panel-head">
              <span className="rf-panel-eyebrow">
                {t('RECENT ROUTES · BUFFER {{num}}/100', {
                  num: topology.summary.total,
                })}
              </span>
              <span className="rf-panel-tag">{bufferPanelTag}</span>
            </div>

            <div className="rf-log-list">
              {items.length === 0 ? (
                <div className="py-3 text-center font-mono text-[11px] text-zinc-500">
                  {t('No route records in buffer')}
                </div>
              ) : (
                items.map((item) => {
                  const visualKind = classifyVisualKind(item);
                  const pathColor = getVisualColor(visualKind);
                  const userText = item.userId
                    ? (item.userLabel ?? item.userId)
                    : t('Anonymous');
                  const targetText =
                    item.gatewayName ?? item.gatewayId ?? t('Failed');
                  const retrySuffix = item.isFailover ? ` (${t('retry')})` : '';
                  const pathText =
                    item.kind === 'routed'
                      ? `${item.routerName ?? item.routerId ?? t('Router')} -> ${targetText}${retrySuffix}`
                      : `${t('Direct')} -> ${targetText}`;
                  const isSelected = focusLogId === item.id;

                  return (
                    <button
                      key={item.id}
                      type="button"
                      className={`rf-log-btn${isSelected ? ' is-selected' : ''}`}
                      onClick={() => handleReplayLog(item)}
                      title={`${userText}: ${pathText}`}
                    >
                      <span className="rf-ellipsis">{userText}</span>
                      <span
                        className="rf-ellipsis"
                        style={{ color: pathColor }}
                      >
                        {pathText}
                      </span>
                      <span
                        className="rf-ellipsis rf-right"
                        style={{ color: '#a1a1aa' }}
                      >
                        {item.modelName ?? item.protocol ?? '—'}
                      </span>
                      <span className="rf-right">{formatLatency(item)}</span>
                    </button>
                  );
                })
              )}
            </div>
          </section>

          {/* BOTTOM-RIGHT: Legend & Focus Inspector */}
          <section className="rf-panel rf-panel-inspector">
            <div className="rf-panel-head">
              <span className="rf-panel-eyebrow">{inspector.eyebrow}</span>
              {focusId && (
                <button
                  type="button"
                  className="rf-reset-btn"
                  onClick={() => {
                    setFocusId(null);
                    setFocusLogId(null);
                  }}
                >
                  {t('Reset Focus')}
                </button>
              )}
            </div>
            <div className="rf-inspector-title">{inspector.title}</div>
            <div className="rf-inspector-detail">{inspector.detail}</div>
            <div className="rf-legend">
              <span className="rf-legend-item">
                <span
                  className="rf-legend-dot"
                  style={{ background: FLOW_PALETTE.routed }}
                />
                {t('Routed')}
              </span>
              <span className="rf-legend-item">
                <span
                  className="rf-legend-dot"
                  style={{ background: FLOW_PALETTE.direct }}
                />
                {t('Direct')}
              </span>
              <span className="rf-legend-item">
                <span
                  className="rf-legend-dot"
                  style={{ background: FLOW_PALETTE.failover }}
                />
                {t('Failover / Failed')}
              </span>
            </div>
          </section>
        </div>
      </div>
    </main>
  );
});
AIRouteFlowHud.displayName = 'AIRouteFlowHud';
