import {
  ANONYMOUS_USER_ID,
  CORE_NODE_ID,
  OTHER_GATEWAYS_ID,
  OTHER_ROUTERS_ID,
  OTHER_USERS_ID,
  type AIRouteFlowItem,
  type AIRouteVisualKind,
  type FlowGatewayNode,
  type FlowItemRouteMapping,
  type FlowLink,
  type FlowRouterNode,
  type FlowTopology,
  type FlowUserNode,
} from './types';

export const MAX_VISIBLE_USERS = 6;
export const MAX_VISIBLE_ROUTERS = 6;
export const MAX_VISIBLE_GATEWAYS = 8;

const USER_NX = 0.11;
const CORE_NX = 0.33;
const CORE_NY = 0.47;
const ROUTER_NX = 0.59;
const GATEWAY_NX = 0.87;
const DIRECT_BYPASS_Y = 0.7;

export function classifyVisualKind(item: AIRouteFlowItem): AIRouteVisualKind {
  if (item.status === 'Failed') {
    return 'failed';
  }
  if (item.isFailover || item.status === 'Partial') {
    return 'failover';
  }
  if (item.kind === 'direct') {
    return 'direct';
  }
  return 'routed';
}

export function distributeColumnY(
  count: number,
  topY: number,
  bottomY: number,
  maxStep = 0.12
): number[] {
  if (count <= 0) {
    return [];
  }
  if (count === 1) {
    return [(topY + bottomY) / 2];
  }

  const availableSpan = Math.max(0, bottomY - topY);
  const desiredSpan = Math.min(availableSpan, maxStep * (count - 1));
  const startY = (topY + bottomY - desiredSpan) / 2;
  const step = desiredSpan / (count - 1);

  return Array.from({ length: count }, (_, index) => startY + step * index);
}

interface UserBucket {
  id: string;
  label: string;
  isAnonymous: boolean;
  count: number;
  routedCount: number;
  directCount: number;
  failedCount: number;
  latestAt: number;
}

interface RouterBucket {
  id: string;
  label: string;
  protocol: string | null;
  count: number;
  failoverCount: number;
  failedCount: number;
  latestAt: number;
}

interface GatewayBucket {
  id: string;
  label: string;
  provider: string | null;
  ttftSum: number;
  ttftCount: number;
  durationSum: number;
  durationCount: number;
  count: number;
  routedCount: number;
  directCount: number;
  failedCount: number;
  latestAt: number;
}

function sortBucketsDesc<T extends { count: number; latestAt: number; id: string }>(
  buckets: T[]
): T[] {
  return buckets.sort((a, b) => {
    if (b.count !== a.count) {
      return b.count - a.count;
    }
    if (b.latestAt !== a.latestAt) {
      return b.latestAt - a.latestAt;
    }
    return a.id.localeCompare(b.id);
  });
}

export function buildAIRouteTopology(
  items: AIRouteFlowItem[],
  labels: {
    anonymousLabel: string;
    otherLabel: (hiddenCount: number) => string;
  }
): FlowTopology {
  const total = items.length;
  const userBuckets = new Map<string, UserBucket>();
  const routerBuckets = new Map<string, RouterBucket>();
  const gatewayBuckets = new Map<string, GatewayBucket>();

  let routedCount = 0;
  let directCount = 0;
  let failoverCount = 0;
  let failedCount = 0;
  let completedCount = 0;
  let successCount = 0;
  let ttftSum = 0;
  let ttftCount = 0;

  for (const item of items) {
    const createdAtMs = Date.parse(item.createdAt) || 0;
    const isFailed = item.status === 'Failed';

    if (item.kind === 'routed') {
      routedCount += 1;
    } else {
      directCount += 1;
    }
    if (item.isFailover) {
      failoverCount += 1;
    }
    if (isFailed) {
      failedCount += 1;
    }
    if (item.status !== 'Pending') {
      completedCount += 1;
      if (item.status === 'Success') {
        successCount += 1;
      }
    }
    if (item.ttft > 0) {
      ttftSum += item.ttft;
      ttftCount += 1;
    }

    // User bucket
    const rawUserId = item.userId ?? ANONYMOUS_USER_ID;
    const existingUser = userBuckets.get(rawUserId);
    if (existingUser) {
      existingUser.count += 1;
      existingUser.routedCount += item.kind === 'routed' ? 1 : 0;
      existingUser.directCount += item.kind === 'direct' ? 1 : 0;
      existingUser.failedCount += isFailed ? 1 : 0;
      existingUser.latestAt = Math.max(existingUser.latestAt, createdAtMs);
    } else {
      userBuckets.set(rawUserId, {
        id: rawUserId,
        label: item.userId ? (item.userLabel || item.userId) : labels.anonymousLabel,
        isAnonymous: !item.userId,
        count: 1,
        routedCount: item.kind === 'routed' ? 1 : 0,
        directCount: item.kind === 'direct' ? 1 : 0,
        failedCount: isFailed ? 1 : 0,
        latestAt: createdAtMs,
      });
    }

    // Router bucket
    if (item.kind === 'routed' && item.routerId) {
      const existingRouter = routerBuckets.get(item.routerId);
      if (existingRouter) {
        existingRouter.count += 1;
        existingRouter.failoverCount += item.isFailover ? 1 : 0;
        existingRouter.failedCount += isFailed ? 1 : 0;
        existingRouter.latestAt = Math.max(existingRouter.latestAt, createdAtMs);
        if (!existingRouter.protocol && item.protocol) {
          existingRouter.protocol = item.protocol;
        }
      } else {
        routerBuckets.set(item.routerId, {
          id: item.routerId,
          label: item.routerName || item.routerId,
          protocol: item.protocol,
          count: 1,
          failoverCount: item.isFailover ? 1 : 0,
          failedCount: isFailed ? 1 : 0,
          latestAt: createdAtMs,
        });
      }
    }

    // Gateway bucket
    if (item.gatewayId) {
      const existingGw = gatewayBuckets.get(item.gatewayId);
      if (existingGw) {
        existingGw.count += 1;
        existingGw.routedCount += item.kind === 'routed' ? 1 : 0;
        existingGw.directCount += item.kind === 'direct' ? 1 : 0;
        existingGw.failedCount += isFailed ? 1 : 0;
        if (item.ttft > 0) {
          existingGw.ttftSum += item.ttft;
          existingGw.ttftCount += 1;
        }
        if (item.duration > 0) {
          existingGw.durationSum += item.duration;
          existingGw.durationCount += 1;
        }
        if (!existingGw.provider && item.modelProvider) {
          existingGw.provider = item.modelProvider;
        }
        existingGw.latestAt = Math.max(existingGw.latestAt, createdAtMs);
      } else {
        gatewayBuckets.set(item.gatewayId, {
          id: item.gatewayId,
          label: item.gatewayName || item.gatewayId,
          provider: item.modelProvider,
          ttftSum: item.ttft > 0 ? item.ttft : 0,
          ttftCount: item.ttft > 0 ? 1 : 0,
          durationSum: item.duration > 0 ? item.duration : 0,
          durationCount: item.duration > 0 ? 1 : 0,
          count: 1,
          routedCount: item.kind === 'routed' ? 1 : 0,
          directCount: item.kind === 'direct' ? 1 : 0,
          failedCount: isFailed ? 1 : 0,
          latestAt: createdAtMs,
        });
      }
    }
  }

  // Fold overflow users (> MAX_VISIBLE_USERS) into Other (+N)
  const sortedUsers = sortBucketsDesc(Array.from(userBuckets.values()));
  const visibleUsers = sortedUsers.slice(0, MAX_VISIBLE_USERS);
  const overflowUsers = sortedUsers.slice(MAX_VISIBLE_USERS);
  const userIdMap = new Map<string, string>();
  visibleUsers.forEach((u) => userIdMap.set(u.id, u.id));
  overflowUsers.forEach((u) => userIdMap.set(u.id, OTHER_USERS_ID));

  const userEntries: Array<Omit<FlowUserNode, 'nx' | 'ny'>> = visibleUsers.map(
    (u) => ({
      id: u.id,
      label: u.label,
      isAnonymous: u.isAnonymous,
      isAggregate: false,
      hiddenCount: 0,
      hiddenLabels: [],
      count: u.count,
      sharePct: total > 0 ? Math.round((u.count / total) * 100) : 0,
      routedCount: u.routedCount,
      directCount: u.directCount,
      failedCount: u.failedCount,
    })
  );
  if (overflowUsers.length > 0) {
    const aggCount = overflowUsers.reduce((sum, u) => sum + u.count, 0);
    userEntries.push({
      id: OTHER_USERS_ID,
      label: labels.otherLabel(overflowUsers.length),
      isAnonymous: false,
      isAggregate: true,
      hiddenCount: overflowUsers.length,
      hiddenLabels: overflowUsers.slice(0, 8).map((u) => `${u.label} (${u.count})`),
      count: aggCount,
      sharePct: total > 0 ? Math.round((aggCount / total) * 100) : 0,
      routedCount: overflowUsers.reduce((sum, u) => sum + u.routedCount, 0),
      directCount: overflowUsers.reduce((sum, u) => sum + u.directCount, 0),
      failedCount: overflowUsers.reduce((sum, u) => sum + u.failedCount, 0),
    });
  }

  // Fold overflow routers (> MAX_VISIBLE_ROUTERS)
  const sortedRouters = sortBucketsDesc(Array.from(routerBuckets.values()));
  const visibleRouters = sortedRouters.slice(0, MAX_VISIBLE_ROUTERS);
  const overflowRouters = sortedRouters.slice(MAX_VISIBLE_ROUTERS);
  const routerIdMap = new Map<string, string>();
  visibleRouters.forEach((r) => routerIdMap.set(r.id, r.id));
  overflowRouters.forEach((r) => routerIdMap.set(r.id, OTHER_ROUTERS_ID));

  const routerEntries: Array<Omit<FlowRouterNode, 'nx' | 'ny'>> =
    visibleRouters.map((r) => ({
      id: r.id,
      label: r.label,
      isAggregate: false,
      hiddenCount: 0,
      hiddenLabels: [],
      protocol: r.protocol,
      count: r.count,
      failoverCount: r.failoverCount,
      failedCount: r.failedCount,
    }));
  if (overflowRouters.length > 0) {
    routerEntries.push({
      id: OTHER_ROUTERS_ID,
      label: labels.otherLabel(overflowRouters.length),
      isAggregate: true,
      hiddenCount: overflowRouters.length,
      hiddenLabels: overflowRouters
        .slice(0, 8)
        .map((r) => `${r.label} (${r.count})`),
      protocol: null,
      count: overflowRouters.reduce((sum, r) => sum + r.count, 0),
      failoverCount: overflowRouters.reduce((sum, r) => sum + r.failoverCount, 0),
      failedCount: overflowRouters.reduce((sum, r) => sum + r.failedCount, 0),
    });
  }

  // Fold overflow gateways (> MAX_VISIBLE_GATEWAYS)
  const sortedGateways = sortBucketsDesc(Array.from(gatewayBuckets.values()));
  const visibleGateways = sortedGateways.slice(0, MAX_VISIBLE_GATEWAYS);
  const overflowGateways = sortedGateways.slice(MAX_VISIBLE_GATEWAYS);
  const gatewayIdMap = new Map<string, string>();
  visibleGateways.forEach((g) => gatewayIdMap.set(g.id, g.id));
  overflowGateways.forEach((g) => gatewayIdMap.set(g.id, OTHER_GATEWAYS_ID));

  const gatewayEntries: Array<Omit<FlowGatewayNode, 'nx' | 'ny'>> =
    visibleGateways.map((g) => ({
      id: g.id,
      label: g.label,
      isAggregate: false,
      hiddenCount: 0,
      hiddenLabels: [],
      provider: g.provider,
      avgTtftMs: g.ttftCount > 0 ? Math.round(g.ttftSum / g.ttftCount) : null,
      avgDurationMs:
        g.durationCount > 0 ? Math.round(g.durationSum / g.durationCount) : null,
      count: g.count,
      routedCount: g.routedCount,
      directCount: g.directCount,
      failedCount: g.failedCount,
      status:
        g.failedCount > 0
          ? 'warn'
          : g.routedCount === 0 && g.directCount > 0
            ? 'direct'
            : 'ok',
    }));
  if (overflowGateways.length > 0) {
    const aggTtftSum = overflowGateways.reduce((s, g) => s + g.ttftSum, 0);
    const aggTtftCount = overflowGateways.reduce((s, g) => s + g.ttftCount, 0);
    const aggDurSum = overflowGateways.reduce((s, g) => s + g.durationSum, 0);
    const aggDurCount = overflowGateways.reduce((s, g) => s + g.durationCount, 0);
    const aggFailed = overflowGateways.reduce((s, g) => s + g.failedCount, 0);
    const aggRouted = overflowGateways.reduce((s, g) => s + g.routedCount, 0);
    const aggDirect = overflowGateways.reduce((s, g) => s + g.directCount, 0);

    gatewayEntries.push({
      id: OTHER_GATEWAYS_ID,
      label: labels.otherLabel(overflowGateways.length),
      isAggregate: true,
      hiddenCount: overflowGateways.length,
      hiddenLabels: overflowGateways
        .slice(0, 8)
        .map((g) => `${g.label} (${g.count})`),
      provider: null,
      avgTtftMs: aggTtftCount > 0 ? Math.round(aggTtftSum / aggTtftCount) : null,
      avgDurationMs:
        aggDurCount > 0 ? Math.round(aggDurSum / aggDurCount) : null,
      count: overflowGateways.reduce((s, g) => s + g.count, 0),
      routedCount: aggRouted,
      directCount: aggDirect,
      failedCount: aggFailed,
      status:
        aggFailed > 0
          ? 'warn'
          : aggRouted === 0 && aggDirect > 0
            ? 'direct'
            : 'ok',
    });
  }

  const hasRouters = routerEntries.length > 0;
  const hasDirect = directCount > 0;

  const userYs = distributeColumnY(userEntries.length, 0.23, 0.71, 0.105);
  const routerYs = distributeColumnY(
    routerEntries.length,
    0.23,
    hasDirect ? 0.61 : 0.7,
    0.12
  );
  const gatewayYs = distributeColumnY(gatewayEntries.length, 0.22, 0.72, 0.105);

  const users: FlowUserNode[] = userEntries.map((u, idx) => ({
    ...u,
    nx: USER_NX,
    ny: userYs[idx] ?? CORE_NY,
  }));
  const routers: FlowRouterNode[] = routerEntries.map((r, idx) => ({
    ...r,
    nx: ROUTER_NX,
    ny: routerYs[idx] ?? CORE_NY,
  }));
  const gateways: FlowGatewayNode[] = gatewayEntries.map((g, idx) => ({
    ...g,
    nx: GATEWAY_NX,
    ny: gatewayYs[idx] ?? CORE_NY,
  }));

  const linkMap = new Map<string, FlowLink>();
  const itemRoutes: Record<string, FlowItemRouteMapping> = {};

  for (const item of items) {
    const rawUserId = item.userId ?? ANONYMOUS_USER_ID;
    const mappedUserId = userIdMap.get(rawUserId) ?? rawUserId;
    const mappedRouterId =
      item.kind === 'routed' && item.routerId
        ? (routerIdMap.get(item.routerId) ?? item.routerId)
        : null;
    const mappedGatewayId = item.gatewayId
      ? (gatewayIdMap.get(item.gatewayId) ?? item.gatewayId)
      : null;
    const visualKind = classifyVisualKind(item);

    itemRoutes[item.id] = {
      itemId: item.id,
      userId: mappedUserId,
      routerId: mappedRouterId,
      gatewayId: mappedGatewayId,
      kind: visualKind,
    };

    const linkKey = `${mappedUserId}|${mappedRouterId ?? ''}|${mappedGatewayId ?? ''}|${visualKind}`;
    const existing = linkMap.get(linkKey);
    if (existing) {
      existing.weight += 1;
    } else {
      linkMap.set(linkKey, {
        id: linkKey,
        userId: mappedUserId,
        routerId: mappedRouterId,
        gatewayId: mappedGatewayId,
        kind: visualKind,
        weight: 1,
      });
    }
  }

  const links = Array.from(linkMap.values()).sort((a, b) => b.weight - a.weight);
  const maxLinkWeight = links.reduce((max, link) => Math.max(max, link.weight), 1);

  return {
    core: { id: CORE_NODE_ID, nx: CORE_NX, ny: CORE_NY },
    users,
    routers,
    gateways,
    links,
    itemRoutes,
    summary: {
      total,
      routedCount,
      directCount,
      failoverCount,
      failedCount,
      successRate:
        completedCount > 0
          ? Math.round((successCount / completedCount) * 1000) / 10
          : null,
      avgTtftMs: ttftCount > 0 ? Math.round(ttftSum / ttftCount) : null,
    },
    hasRouters,
    hasDirect,
    directBypassY: DIRECT_BYPASS_Y,
    maxLinkWeight,
  };
}
