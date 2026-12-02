import {
  CORE_NODE_ID,
  OTHER_GATEWAYS_ID,
  OTHER_ROUTERS_ID,
  OTHER_USERS_ID,
  type AIRouteVisualKind,
  type FlowTopology,
} from './types';

export interface Point2D {
  x: number;
  y: number;
}

type CubicSegment = [Point2D, Point2D, Point2D, Point2D];

export interface FlowParticle {
  userId: string;
  routerId: string | null;
  gatewayId: string | null;
  kind: AIRouteVisualKind;
  progress: number;
  speed: number;
  size: number;
  offsetY: number;
  passedCore: boolean;
  endedSpark: boolean;
  delaySec: number;
}

export interface FlowRipple {
  x: number;
  y: number;
  r: number;
  alpha: number;
  color: string;
}

export const FLOW_PALETTE = {
  ground: '#111113',
  routed: '#38bdf8',
  direct: '#f59e0b',
  failover: '#fb7185',
  failed: '#fb7185',
} as const;

const RGB_MAP: Record<AIRouteVisualKind, [number, number, number]> = {
  routed: [56, 189, 248],
  direct: [245, 158, 11],
  failover: [251, 113, 133],
  failed: [251, 113, 133],
};

const WHITE_RGB: [number, number, number] = [255, 255, 255];

function evalCubicBezier(seg: CubicSegment, t: number): Point2D {
  const u = 1 - t;
  const u2 = u * u;
  const t2 = t * t;
  return {
    x:
      u2 * u * seg[0].x +
      3 * u2 * t * seg[1].x +
      3 * u * t2 * seg[2].x +
      t2 * t * seg[3].x,
    y:
      u2 * u * seg[0].y +
      3 * u2 * t * seg[1].y +
      3 * u * t2 * seg[2].y +
      t2 * t * seg[3].y,
  };
}

export function getVisualColor(kind: AIRouteVisualKind): string {
  return FLOW_PALETTE[kind];
}

export function getNodePositionMap(
  topology: FlowTopology,
  width: number,
  height: number
): Map<string, Point2D> {
  const map = new Map<string, Point2D>();
  map.set(CORE_NODE_ID, {
    x: topology.core.nx * width,
    y: topology.core.ny * height,
  });
  for (const u of topology.users) {
    map.set(u.id, { x: u.nx * width, y: u.ny * height });
  }
  for (const r of topology.routers) {
    map.set(r.id, { x: r.nx * width, y: r.ny * height });
  }
  for (const g of topology.gateways) {
    map.set(g.id, { x: g.nx * width, y: g.ny * height });
  }
  return map;
}

export interface RouteNodeRefs {
  userId: string;
  routerId: string | null;
  gatewayId: string | null;
}

export function getCoreRadius(width: number): number {
  return Math.min(61, Math.max(47, width * 0.044 - 2), width * 0.065);
}

export function getRouteSegmentCount(
  route: Pick<RouteNodeRefs, 'routerId' | 'gatewayId'>
): number {
  if (route.routerId && route.gatewayId) {
    return 3;
  }
  if (route.routerId || route.gatewayId) {
    return 2;
  }
  return 1;
}

export function getCorePassProgress(
  route: Pick<RouteNodeRefs, 'routerId' | 'gatewayId'>
): number {
  const segCount = getRouteSegmentCount(route);
  if (segCount === 3) {
    return 0.34;
  }
  if (segCount === 2) {
    return 0.5;
  }
  return 0.98;
}

export function resolveParticleRoute(
  route: RouteNodeRefs,
  topology: FlowTopology
): RouteNodeRefs | null {
  const hasUser = topology.users.some((u) => u.id === route.userId);
  const hasOtherUsers = topology.users.some((u) => u.id === OTHER_USERS_ID);
  const resolvedUserId = hasUser
    ? route.userId
    : hasOtherUsers
      ? OTHER_USERS_ID
      : null;
  if (!resolvedUserId) {
    return null;
  }

  let resolvedRouterId: string | null = null;
  if (route.routerId) {
    const hasRouter = topology.routers.some((r) => r.id === route.routerId);
    const hasOtherRouters = topology.routers.some(
      (r) => r.id === OTHER_ROUTERS_ID
    );
    resolvedRouterId = hasRouter
      ? route.routerId
      : hasOtherRouters
        ? OTHER_ROUTERS_ID
        : null;
    if (!resolvedRouterId) {
      return null;
    }
  }

  let resolvedGatewayId: string | null = null;
  if (route.gatewayId) {
    const hasGateway = topology.gateways.some((g) => g.id === route.gatewayId);
    const hasOtherGateways = topology.gateways.some(
      (g) => g.id === OTHER_GATEWAYS_ID
    );
    resolvedGatewayId = hasGateway
      ? route.gatewayId
      : hasOtherGateways
        ? OTHER_GATEWAYS_ID
        : null;
    if (!resolvedGatewayId) {
      return null;
    }
  }

  return {
    userId: resolvedUserId,
    routerId: resolvedRouterId,
    gatewayId: resolvedGatewayId,
  };
}

export function buildRouteSegments(
  route: RouteNodeRefs,
  posMap: Map<string, Point2D>,
  topology: FlowTopology,
  width: number,
  height: number
): CubicSegment[] | null {
  const u = posMap.get(route.userId);
  const c = posMap.get(CORE_NODE_ID);
  if (!u || !c) {
    return null;
  }

  // Matches CSS clamp(128px,11vw,160px), clamp(98px,8.8vw,126px),
  // clamp(144px,12.5vw,180px), clamp(152px,13.5vw,194px) tucked 1-2px behind edges
  const userHalfW = Math.min(79, Math.max(63, width * 0.055 - 1), width * 0.08);
  const coreRadius = getCoreRadius(width);
  const routerHalfW = Math.min(
    89,
    Math.max(71, width * 0.0625 - 1),
    width * 0.09
  );
  const gatewayHalfW = Math.min(
    96,
    Math.max(75, width * 0.0675 - 1),
    width * 0.095
  );

  const seg1: CubicSegment = [
    { x: u.x + userHalfW, y: u.y },
    { x: u.x + (c.x - u.x) * 0.55, y: u.y },
    { x: c.x - (c.x - u.x) * 0.45, y: c.y },
    { x: c.x - coreRadius, y: c.y },
  ];

  if (route.routerId) {
    const r = posMap.get(route.routerId);
    if (!r) {
      return null;
    }

    const seg2: CubicSegment = [
      { x: c.x + coreRadius, y: c.y },
      { x: c.x + (r.x - c.x) * 0.52, y: c.y },
      { x: r.x - (r.x - c.x) * 0.48, y: r.y },
      { x: r.x - routerHalfW, y: r.y },
    ];

    if (route.gatewayId) {
      const g = posMap.get(route.gatewayId);
      if (!g) {
        return null;
      }
      const seg3: CubicSegment = [
        { x: r.x + routerHalfW, y: r.y },
        { x: r.x + (g.x - r.x) * 0.52, y: r.y },
        { x: g.x - (g.x - r.x) * 0.48, y: g.y },
        { x: g.x - gatewayHalfW, y: g.y },
      ];
      return [seg1, seg2, seg3];
    }

    // Router failed before reaching any Gateway: terminates cleanly at Router
    return [seg1, seg2];
  }

  if (route.gatewayId) {
    const g = posMap.get(route.gatewayId);
    if (!g) {
      return null;
    }

    if (topology.hasRouters) {
      // Sweeping direct bypass channel beneath AI Routers
      const bypassY = height * topology.directBypassY;
      const segDirect: CubicSegment = [
        { x: c.x + coreRadius * 0.8, y: c.y + coreRadius * 0.58 },
        { x: c.x + (g.x - c.x) * 0.28, y: bypassY + 12 },
        {
          x: c.x + (g.x - c.x) * 0.72,
          y: bypassY + (g.y - bypassY) * 0.35,
        },
        { x: g.x - gatewayHalfW, y: g.y + 6 },
      ];
      return [seg1, segDirect];
    }

    // Direct-only workspace: smooth direct optical arcs across the open center
    const segDirectCenter: CubicSegment = [
      { x: c.x + coreRadius, y: c.y },
      { x: c.x + (g.x - c.x) * 0.46, y: c.y },
      { x: g.x - (g.x - c.x) * 0.46, y: g.y },
      { x: g.x - gatewayHalfW, y: g.y },
    ];
    return [seg1, segDirectCenter];
  }

  return [seg1];
}

interface SampledPoint {
  x: number;
  y: number;
  seg: number;
  frac: number;
}

function sampleRoute(
  segs: CubicSegment[],
  t: number,
  offsetY: number
): { x: number; y: number; seg: number } {
  const clamped = Math.min(0.9999, Math.max(0, t));
  const scaled = clamped * segs.length;
  const idx = Math.min(segs.length - 1, Math.floor(scaled));
  const localT = scaled - idx;
  const pt = evalCubicBezier(segs[idx], localT);
  const taper = Math.sin(localT * Math.PI);
  return { x: pt.x, y: pt.y + offsetY * taper, seg: idx };
}

function drawTaperedRibbon(
  ctx: CanvasRenderingContext2D,
  run: SampledPoint[],
  halfW: number,
  widthPow: number,
  rgb: [number, number, number],
  maxAlpha: number,
  alphaPow: number
) {
  const n = run.length;
  if (n < 2) {
    return;
  }

  const pStart = run[0];
  const pEnd = run[n - 1];
  if (Math.hypot(pEnd.x - pStart.x, pEnd.y - pStart.y) < 0.5) {
    return;
  }

  const grad = ctx.createLinearGradient(pStart.x, pStart.y, pEnd.x, pEnd.y);
  const f0 = pStart.frac;
  const f1 = pEnd.frac;
  for (let s = 0; s <= 4; s += 1) {
    const stop = s * 0.25;
    const f = f0 + (f1 - f0) * stop;
    const a = maxAlpha * Math.pow(Math.max(0, 1 - f), alphaPow);
    grad.addColorStop(
      stop,
      `rgba(${rgb[0]},${rgb[1]},${rgb[2]},${a.toFixed(4)})`
    );
  }

  const leftX = new Array<number>(n);
  const leftY = new Array<number>(n);
  const rightX = new Array<number>(n);
  const rightY = new Array<number>(n);
  let nx = 0;
  let ny = 1;

  for (let i = 0; i < n; i += 1) {
    const prev = run[i > 0 ? i - 1 : 0];
    const next = run[i < n - 1 ? i + 1 : n - 1];
    const dx = next.x - prev.x;
    const dy = next.y - prev.y;
    const len = Math.hypot(dx, dy);
    if (len > 1e-4) {
      nx = -dy / len;
      ny = dx / len;
    }
    const hw = halfW * Math.pow(Math.max(0, 1 - run[i].frac), widthPow);
    leftX[i] = run[i].x + nx * hw;
    leftY[i] = run[i].y + ny * hw;
    rightX[i] = run[i].x - nx * hw;
    rightY[i] = run[i].y - ny * hw;
  }

  ctx.fillStyle = grad;
  ctx.beginPath();
  ctx.moveTo(leftX[0], leftY[0]);
  for (let j = 1; j < n; j += 1) {
    ctx.lineTo(leftX[j], leftY[j]);
  }
  for (let k = n - 1; k >= 0; k -= 1) {
    ctx.lineTo(rightX[k], rightY[k]);
  }
  ctx.closePath();
  ctx.fill();
}

export function routeMatchesFocus(
  route: { userId: string; routerId: string | null; gatewayId: string | null },
  focusId: string | null
): boolean {
  if (!focusId || focusId === CORE_NODE_ID) {
    return true;
  }
  return (
    route.userId === focusId ||
    route.routerId === focusId ||
    route.gatewayId === focusId
  );
}

export interface RenderFlowFrameArgs {
  canvas: HTMLCanvasElement;
  topology: FlowTopology;
  particles: FlowParticle[];
  ripples: FlowRipple[];
  focusId: string | null;
  isIdle: boolean;
  isBurst: boolean;
}

export function renderFlowCanvasFrame(args: RenderFlowFrameArgs): void {
  const { canvas, topology, particles, ripples, focusId, isIdle, isBurst } =
    args;
  const cw = canvas.clientWidth || 1440;
  const ch = canvas.clientHeight || 900;
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const tw = Math.round(cw * dpr);
  const th = Math.round(ch * dpr);

  if (canvas.width !== tw || canvas.height !== th) {
    canvas.width = tw;
    canvas.height = th;
  }

  const ctx = canvas.getContext('2d');
  if (!ctx) {
    return;
  }
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

  // 1. Neutral Carbon Charcoal Ground + Subtle Achromatic Core Glow
  ctx.fillStyle = FLOW_PALETTE.ground;
  ctx.fillRect(0, 0, cw, ch);

  const posMap = getNodePositionMap(topology, cw, ch);
  const core = posMap.get(CORE_NODE_ID) ?? { x: cw * 0.33, y: ch * 0.47 };

  const bgGlow = ctx.createRadialGradient(
    core.x,
    core.y,
    12,
    core.x,
    core.y,
    Math.max(cw, ch) * 0.48
  );
  bgGlow.addColorStop(
    0,
    isBurst
      ? 'rgba(255, 255, 255, 0.065)'
      : isIdle
        ? 'rgba(255, 255, 255, 0.022)'
        : 'rgba(255, 255, 255, 0.042)'
  );
  bgGlow.addColorStop(0.55, 'rgba(255, 255, 255, 0.012)');
  bgGlow.addColorStop(1, 'rgba(0, 0, 0, 0)');
  ctx.fillStyle = bgGlow;
  ctx.fillRect(0, 0, cw, ch);

  // 2. Neutral Fine Technical Dot Matrix Field
  ctx.fillStyle = 'rgba(255, 255, 255, 0.075)';
  const spacing = 36;
  for (let gx = 24; gx < cw; gx += spacing) {
    for (let gy = 24; gy < ch; gy += spacing) {
      ctx.fillRect(gx, gy, 1.2, 1.2);
    }
  }

  // 3. Static Weighted Optical Rails (Always retained in Idle mode!)
  const maxWeight = Math.max(1, topology.maxLinkWeight);
  for (const link of topology.links) {
    const segs = buildRouteSegments(link, posMap, topology, cw, ch);
    if (!segs) {
      continue;
    }

    const active = routeMatchesFocus(link, focusId);
    const weightRatio = link.weight / maxWeight;
    const color = getVisualColor(link.kind);
    let baseAlpha = active ? 0.095 + weightRatio * 0.18 : 0.028;
    if (isIdle && active) {
      baseAlpha = 0.16 + weightRatio * 0.24;
    }

    ctx.save();
    ctx.strokeStyle = color;
    ctx.globalAlpha = baseAlpha;
    ctx.lineWidth = Math.max(1.0, weightRatio * 3.6);
    if (link.kind === 'failover' || link.kind === 'failed') {
      ctx.setLineDash([5, 5]);
    }
    ctx.beginPath();
    for (const seg of segs) {
      ctx.moveTo(seg[0].x, seg[0].y);
      ctx.bezierCurveTo(
        seg[1].x,
        seg[1].y,
        seg[2].x,
        seg[2].y,
        seg[3].x,
        seg[3].y
      );
    }
    ctx.stroke();
    ctx.restore();
  }

  // 4. Core & Node Pulse Ripples
  for (const rip of ripples) {
    ctx.save();
    ctx.strokeStyle = rip.color;
    ctx.globalAlpha = Math.max(0, rip.alpha);
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    ctx.arc(rip.x, rip.y, rip.r, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();
  }

  // 5. Additive Glowing Photon Comets with Seamless Tapered Ribbon Trails
  const steps = 24;
  const glowVal = 1.1;
  ctx.save();
  ctx.globalCompositeOperation = 'lighter';

  for (const p of particles) {
    if (p.delaySec > 0) {
      continue;
    }
    const resolvedP = resolveParticleRoute(p, topology);
    if (!resolvedP) {
      continue;
    }
    const segsP = buildRouteSegments(resolvedP, posMap, topology, cw, ch);
    if (!segsP) {
      continue;
    }

    const focused = routeMatchesFocus(resolvedP, focusId);
    const pColor = getVisualColor(p.kind);
    const pRgb = RGB_MAP[p.kind];
    const alpha = focused ? 0.94 : 0.11;
    const trailSpan = (p.kind === 'direct' ? 0.185 : 0.155);

    const runs: SampledPoint[][] = [];
    let currentRun: SampledPoint[] | null = null;
    for (let st = 0; st <= steps; st += 1) {
      const frac = st / steps;
      const stT = p.progress - frac * trailSpan;
      if (stT >= 0 && stT <= 1) {
        const sp = sampleRoute(segsP, stT, p.offsetY);
        const node: SampledPoint = { x: sp.x, y: sp.y, seg: sp.seg, frac };
        if (!currentRun || currentRun[currentRun.length - 1].seg !== sp.seg) {
          currentRun = [node];
          runs.push(currentRun);
        } else {
          currentRun.push(node);
        }
      } else {
        currentRun = null;
      }
    }

    // Pass A: Single-path continuous tapered ribbons (zero cap overlaps / zero grain)
    ctx.globalAlpha = 1;
    for (const run of runs) {
      if (run.length < 2) {
        continue;
      }
      drawTaperedRibbon(
        ctx,
        run,
        p.size * 2.15 * glowVal,
        1.05,
        pRgb,
        alpha * 0.24 * glowVal,
        2.0
      );
      drawTaperedRibbon(
        ctx,
        run,
        p.size * 0.78,
        0.85,
        pRgb,
        alpha * 0.92,
        1.65
      );
      if (run[0].frac < 0.35) {
        const hotRun = run.filter((pt) => pt.frac <= 0.44);
        if (hotRun.length >= 2) {
          drawTaperedRibbon(
            ctx,
            hotRun,
            p.size * 0.42,
            1.15,
            WHITE_RGB,
            alpha * 0.86,
            2.8
          );
        }
      }
    }

    // Pass B: Delicate pinpoint photon head
    if (p.progress >= 0 && p.progress <= 1) {
      const pt = sampleRoute(segsP, p.progress, p.offsetY);
      const haloR = p.size * 2.75 * glowVal;
      const halo = ctx.createRadialGradient(pt.x, pt.y, 0.15, pt.x, pt.y, haloR);
      halo.addColorStop(0, '#ffffff');
      halo.addColorStop(0.32, pColor);
      halo.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.fillStyle = halo;
      ctx.globalAlpha = alpha * 0.96;
      ctx.beginPath();
      ctx.arc(pt.x, pt.y, haloR, 0, Math.PI * 2);
      ctx.fill();

      ctx.fillStyle = '#ffffff';
      ctx.globalAlpha = alpha;
      ctx.beginPath();
      ctx.arc(pt.x, pt.y, Math.max(0.85, p.size * 0.68), 0, Math.PI * 2);
      ctx.fill();
    }
  }
  ctx.restore();
}

export function getEndNodePosition(
  particle: Pick<FlowParticle, 'routerId' | 'gatewayId'>,
  topology: FlowTopology,
  width: number,
  height: number
): Point2D {
  const posMap = getNodePositionMap(topology, width, height);
  if (particle.gatewayId && posMap.has(particle.gatewayId)) {
    return posMap.get(particle.gatewayId)!;
  }
  if (particle.routerId && posMap.has(particle.routerId)) {
    return posMap.get(particle.routerId)!;
  }
  return posMap.get(CORE_NODE_ID) ?? { x: width * 0.33, y: height * 0.47 };
}
