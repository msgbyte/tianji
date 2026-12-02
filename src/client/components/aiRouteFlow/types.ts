export type AIRouteFlowStatus = 'Success' | 'Failed' | 'Partial' | 'Pending';
export type AIRouteFlowKind = 'routed' | 'direct';
export type AIRouteVisualKind = 'routed' | 'direct' | 'failover' | 'failed';

export interface AIRouteFlowItem {
  id: string;
  kind: AIRouteFlowKind;
  status: AIRouteFlowStatus;
  isFailover: boolean;
  userId: string | null;
  userLabel: string | null;
  routerId: string | null;
  routerName: string | null;
  protocol: string | null;
  gatewayId: string | null;
  gatewayName: string | null;
  attemptGatewayIds: string[];
  attemptCount: number;
  modelName: string | null;
  modelProvider: string | null;
  duration: number;
  ttft: number;
  inputToken: number;
  outputToken: number;
  price: number;
  createdAt: string;
}

export interface AIRouteFlowData {
  workspaceId: string;
  polledAt: string;
  limit: number;
  items: AIRouteFlowItem[];
}

export const CORE_NODE_ID = '__tianji_core__';
export const ANONYMOUS_USER_ID = '__anonymous_user__';
export const OTHER_USERS_ID = '__other_users__';
export const OTHER_ROUTERS_ID = '__other_routers__';
export const OTHER_GATEWAYS_ID = '__other_gateways__';

export interface FlowUserNode {
  id: string;
  label: string;
  isAnonymous: boolean;
  isAggregate: boolean;
  hiddenCount: number;
  hiddenLabels: string[];
  count: number;
  sharePct: number;
  routedCount: number;
  directCount: number;
  failedCount: number;
  nx: number;
  ny: number;
}

export interface FlowRouterNode {
  id: string;
  label: string;
  isAggregate: boolean;
  hiddenCount: number;
  hiddenLabels: string[];
  protocol: string | null;
  count: number;
  failoverCount: number;
  failedCount: number;
  nx: number;
  ny: number;
}

export interface FlowGatewayNode {
  id: string;
  label: string;
  isAggregate: boolean;
  hiddenCount: number;
  hiddenLabels: string[];
  provider: string | null;
  avgTtftMs: number | null;
  avgDurationMs: number | null;
  count: number;
  routedCount: number;
  directCount: number;
  failedCount: number;
  status: 'ok' | 'warn' | 'direct';
  nx: number;
  ny: number;
}

export interface FlowLink {
  id: string;
  userId: string;
  routerId: string | null;
  gatewayId: string | null;
  kind: AIRouteVisualKind;
  weight: number;
}

export interface FlowItemRouteMapping {
  itemId: string;
  userId: string;
  routerId: string | null;
  gatewayId: string | null;
  kind: AIRouteVisualKind;
}

export interface FlowSummary {
  total: number;
  routedCount: number;
  directCount: number;
  failoverCount: number;
  failedCount: number;
  successRate: number | null;
  avgTtftMs: number | null;
}

export interface FlowTopology {
  core: { id: string; nx: number; ny: number };
  users: FlowUserNode[];
  routers: FlowRouterNode[];
  gateways: FlowGatewayNode[];
  links: FlowLink[];
  itemRoutes: Record<string, FlowItemRouteMapping>;
  summary: FlowSummary;
  hasRouters: boolean;
  hasDirect: boolean;
  directBypassY: number;
  maxLinkWeight: number;
}
