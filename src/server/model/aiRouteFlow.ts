import { AIGatewayLogsStatus, AIRouterLogsStatus, Prisma } from '@prisma/client';
import { z } from 'zod';
import { prisma } from './_client.js';

export const AI_ROUTE_FLOW_DEFAULT_LIMIT = 100;
export const AI_ROUTE_FLOW_MAX_LIMIT = 100;

export const aiRouteFlowStatusSchema = z.enum([
  'Success',
  'Failed',
  'Partial',
  'Pending',
]);

export const aiRouteFlowItemSchema = z.object({
  id: z.string(),
  kind: z.enum(['routed', 'direct']),
  status: aiRouteFlowStatusSchema,
  isFailover: z.boolean(),
  userId: z.string().nullable(),
  userLabel: z.string().nullable(),
  routerId: z.string().nullable(),
  routerName: z.string().nullable(),
  protocol: z.string().nullable(),
  gatewayId: z.string().nullable(),
  gatewayName: z.string().nullable(),
  attemptGatewayIds: z.array(z.string()),
  attemptCount: z.number().int().min(0),
  modelName: z.string().nullable(),
  modelProvider: z.string().nullable(),
  duration: z.number().int().min(0),
  ttft: z.number().int(),
  inputToken: z.number().int().min(0),
  outputToken: z.number().int().min(0),
  price: z.number().min(0),
  createdAt: z.string(),
});

export const aiRouteFlowOutputSchema = z.object({
  workspaceId: z.string(),
  polledAt: z.string(),
  limit: z.number().int().min(1).max(AI_ROUTE_FLOW_MAX_LIMIT),
  items: z.array(aiRouteFlowItemSchema),
});

export type AIRouteFlowItem = z.infer<typeof aiRouteFlowItemSchema>;
export type AIRouteFlowOutput = z.infer<typeof aiRouteFlowOutputSchema>;

const routerLogSelect = {
  id: true,
  routerId: true,
  protocol: true,
  status: true,
  finalGatewayId: true,
  finalGatewayLogId: true,
  attemptGatewayIds: true,
  attemptGatewayLogIds: true,
  attemptCount: true,
  duration: true,
  createdAt: true,
} satisfies Prisma.AIRouterLogsSelect;

const gatewayLogSelect = {
  id: true,
  gatewayId: true,
  modelName: true,
  modelProvider: true,
  status: true,
  duration: true,
  ttft: true,
  inputToken: true,
  outputToken: true,
  price: true,
  userId: true,
  createdAt: true,
} satisfies Prisma.AIGatewayLogsSelect;

type RouterLogRow = Prisma.AIRouterLogsGetPayload<{
  select: typeof routerLogSelect;
}>;
type GatewayLogRow = Prisma.AIGatewayLogsGetPayload<{
  select: typeof gatewayLogSelect;
}>;

function mapRouterStatus(
  status: AIRouterLogsStatus
): z.infer<typeof aiRouteFlowStatusSchema> {
  if (status === AIRouterLogsStatus.Success) {
    return 'Success';
  }
  if (status === AIRouterLogsStatus.Partial) {
    return 'Partial';
  }
  return 'Failed';
}

function mapGatewayStatus(
  status: AIGatewayLogsStatus
): z.infer<typeof aiRouteFlowStatusSchema> {
  if (status === AIGatewayLogsStatus.Success) {
    return 'Success';
  }
  if (status === AIGatewayLogsStatus.Pending) {
    return 'Pending';
  }
  return 'Failed';
}

function normalizeFlowLimit(limit: number | undefined): number {
  if (typeof limit !== 'number' || !Number.isFinite(limit)) {
    return AI_ROUTE_FLOW_DEFAULT_LIMIT;
  }
  return Math.min(AI_ROUTE_FLOW_MAX_LIMIT, Math.max(1, Math.trunc(limit)));
}

function toSafePrice(value: unknown): number {
  const num = Number(value ?? 0);
  return Number.isFinite(num) && num >= 0 ? num : 0;
}

interface RawFlowEntry {
  id: string;
  kind: 'routed' | 'direct';
  status: z.infer<typeof aiRouteFlowStatusSchema>;
  isFailover: boolean;
  userId: string | null;
  routerId: string | null;
  protocol: string | null;
  gatewayId: string | null;
  attemptGatewayIds: string[];
  attemptCount: number;
  modelName: string | null;
  modelProvider: string | null;
  duration: number;
  ttft: number;
  inputToken: number;
  outputToken: number;
  price: number;
  createdAt: Date;
}

export async function getWorkspaceRecentAIRouteFlow(args: {
  workspaceId: string;
  limit?: number;
}): Promise<AIRouteFlowOutput> {
  const limit = normalizeFlowLimit(args.limit);
  // Fetch a small overlap buffer of router logs so recent gateway attempt logs
  // produced by concurrent router calls are never misclassified as direct calls.
  const routerFetchLimit = Math.min(limit + 20, 150);

  // Resolve workspace gateways first so AIGatewayLogs queries can scope by the
  // indexed gatewayId column and empty workspaces skip AIGatewayLogs entirely.
  const workspaceGateways = await prisma.aIGateway.findMany({
    where: {
      workspaceId: args.workspaceId,
    },
    select: {
      id: true,
      name: true,
    },
  });
  const workspaceGatewayIds = workspaceGateways.map((gateway) => gateway.id);
  const gatewayNameById = new Map(
    workspaceGateways.map((gateway) => [gateway.id, gateway.name])
  );

  // Query finalized gateway logs before router logs so any completed routed
  // attempt present in the gateway snapshot is guaranteed to be visible in the
  // subsequent router snapshot, preventing commit-order misclassification.
  const gatewayLogs =
    workspaceGatewayIds.length > 0
      ? await prisma.aIGatewayLogs.findMany({
          where: {
            workspaceId: args.workspaceId,
            gatewayId: { in: workspaceGatewayIds },
            status: { not: AIGatewayLogsStatus.Pending },
          },
          orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
          take: limit,
          select: gatewayLogSelect,
        })
      : [];

  const routerLogs = await prisma.aIRouterLogs.findMany({
    where: { workspaceId: args.workspaceId },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    take: routerFetchLimit,
    select: routerLogSelect,
  });

  const gatewayLogById = new Map<string, GatewayLogRow>();
  for (const log of gatewayLogs) {
    gatewayLogById.set(log.id, log);
  }

  const routedGatewayLogIds = new Set<string>();
  const referencedGatewayLogIds = new Set<string>();
  const primaryRouterLogs = routerLogs.slice(0, limit);

  for (const log of routerLogs) {
    if (log.finalGatewayLogId) {
      routedGatewayLogIds.add(log.finalGatewayLogId);
    }
    for (const attemptLogId of log.attemptGatewayLogIds) {
      routedGatewayLogIds.add(attemptLogId);
    }
  }

  const directGatewayLogs = gatewayLogs.filter(
    (log) => !routedGatewayLogIds.has(log.id)
  );

  // If multi-attempt router failovers consumed slots in the initial gateway log
  // batch, fetch older non-routed gateway logs bounded by the initial batch's
  // oldest timestamp so newer direct calls are not starved out of the window.
  if (
    workspaceGatewayIds.length > 0 &&
    gatewayLogs.length === limit &&
    directGatewayLogs.length < gatewayLogs.length
  ) {
    const oldestGatewayLog = gatewayLogs[gatewayLogs.length - 1];
    const oldestGatewayTime = oldestGatewayLog.createdAt.getTime();
    const currentTimestamps = [
      ...primaryRouterLogs.map((log) => log.createdAt.getTime()),
      ...directGatewayLogs.map((log) => log.createdAt.getTime()),
    ];
    const alreadyStrictlyNewer = currentTimestamps.filter(
      (ts) => ts > oldestGatewayTime
    ).length;
    const fallbackTake = limit - alreadyStrictlyNewer;

    if (fallbackTake > 0) {
      let lowerBoundDate: Date | undefined;
      if (currentTimestamps.length >= limit) {
        currentTimestamps.sort((a, b) => b - a);
        lowerBoundDate = new Date(currentTimestamps[limit - 1]);
      }

      const excludedGatewayLogIds = new Set<string>(routedGatewayLogIds);
      for (const log of gatewayLogs) {
        excludedGatewayLogIds.add(log.id);
      }

      const fallbackDirectLogs = await prisma.aIGatewayLogs.findMany({
        where: {
          workspaceId: args.workspaceId,
          gatewayId: { in: workspaceGatewayIds },
          status: { not: AIGatewayLogsStatus.Pending },
          createdAt: {
            lte: oldestGatewayLog.createdAt,
            ...(lowerBoundDate ? { gte: lowerBoundDate } : {}),
          },
          id: { notIn: Array.from(excludedGatewayLogIds) },
        },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        take: fallbackTake,
        select: gatewayLogSelect,
      });

      for (const log of fallbackDirectLogs) {
        directGatewayLogs.push(log);
      }
    }
  }

  for (const log of primaryRouterLogs) {
    if (log.finalGatewayLogId && !gatewayLogById.has(log.finalGatewayLogId)) {
      referencedGatewayLogIds.add(log.finalGatewayLogId);
    }
    for (const attemptLogId of log.attemptGatewayLogIds) {
      if (!gatewayLogById.has(attemptLogId)) {
        referencedGatewayLogIds.add(attemptLogId);
      }
    }
  }

  if (workspaceGatewayIds.length > 0 && referencedGatewayLogIds.size > 0) {
    const extraGatewayLogs = await prisma.aIGatewayLogs.findMany({
      where: {
        workspaceId: args.workspaceId,
        id: { in: Array.from(referencedGatewayLogIds) },
      },
      select: gatewayLogSelect,
    });
    for (const log of extraGatewayLogs) {
      gatewayLogById.set(log.id, log);
    }
  }

  const entries: RawFlowEntry[] = [];

  for (const routerLog of primaryRouterLogs) {
    const linkedLogs: GatewayLogRow[] = [];
    const seenLinked = new Set<string>();

    const pushLinked = (logId: string | null | undefined) => {
      if (!logId || seenLinked.has(logId)) {
        return;
      }
      const found = gatewayLogById.get(logId);
      if (found) {
        seenLinked.add(logId);
        linkedLogs.push(found);
      }
    };

    pushLinked(routerLog.finalGatewayLogId);
    for (const attemptLogId of routerLog.attemptGatewayLogIds) {
      pushLinked(attemptLogId);
    }

    const finalLog =
      (routerLog.finalGatewayLogId
        ? gatewayLogById.get(routerLog.finalGatewayLogId)
        : undefined) ?? linkedLogs[linkedLogs.length - 1];
    const userLog = linkedLogs.find((item) => Boolean(item.userId));
    const totalPrice = linkedLogs.reduce(
      (sum, item) => sum + toSafePrice(item.price),
      0
    );
    const totalInputTokens = linkedLogs.reduce(
      (sum, item) => sum + Math.max(0, item.inputToken),
      0
    );
    const totalOutputTokens = linkedLogs.reduce(
      (sum, item) => sum + Math.max(0, item.outputToken),
      0
    );
    const resolvedGatewayId =
      routerLog.finalGatewayId ??
      routerLog.attemptGatewayIds[routerLog.attemptGatewayIds.length - 1] ??
      finalLog?.gatewayId ??
      null;
    const isFailover =
      routerLog.attemptCount > 1 || routerLog.attemptGatewayIds.length > 1;

    entries.push({
      id: `router:${routerLog.id}`,
      kind: 'routed',
      status: mapRouterStatus(routerLog.status),
      isFailover,
      userId: userLog?.userId ?? null,
      routerId: routerLog.routerId,
      protocol: routerLog.protocol || null,
      gatewayId: resolvedGatewayId,
      attemptGatewayIds: routerLog.attemptGatewayIds,
      attemptCount: Math.max(
        routerLog.attemptCount,
        routerLog.attemptGatewayIds.length
      ),
      modelName: finalLog?.modelName || null,
      modelProvider: finalLog?.modelProvider || null,
      duration: Math.max(0, routerLog.duration || finalLog?.duration || 0),
      ttft: finalLog?.ttft ?? -1,
      inputToken: totalInputTokens,
      outputToken: totalOutputTokens,
      price: totalPrice,
      createdAt: routerLog.createdAt,
    });
  }

  for (const gatewayLog of directGatewayLogs) {
    entries.push({
      id: `gateway:${gatewayLog.id}`,
      kind: 'direct',
      status: mapGatewayStatus(gatewayLog.status),
      isFailover: false,
      userId: gatewayLog.userId ?? null,
      routerId: null,
      protocol: null,
      gatewayId: gatewayLog.gatewayId,
      attemptGatewayIds: [gatewayLog.gatewayId],
      attemptCount: 1,
      modelName: gatewayLog.modelName || null,
      modelProvider: gatewayLog.modelProvider || null,
      duration: Math.max(0, gatewayLog.duration),
      ttft: gatewayLog.ttft,
      inputToken: Math.max(0, gatewayLog.inputToken),
      outputToken: Math.max(0, gatewayLog.outputToken),
      price: toSafePrice(gatewayLog.price),
      createdAt: gatewayLog.createdAt,
    });
  }

  entries.sort((left, right) => {
    const timeDiff = right.createdAt.getTime() - left.createdAt.getTime();
    if (timeDiff !== 0) {
      return timeDiff;
    }
    return right.id.localeCompare(left.id);
  });

  const sliced = entries.slice(0, limit);

  const routerIds = Array.from(
    new Set(
      sliced
        .map((item) => item.routerId)
        .filter((id): id is string => Boolean(id))
    )
  );
  const userIds = Array.from(
    new Set(
      sliced
        .map((item) => item.userId)
        .filter((id): id is string => Boolean(id))
    )
  );

  const [routers, members] = await Promise.all([
    routerIds.length > 0
      ? prisma.aIRouter.findMany({
          where: {
            workspaceId: args.workspaceId,
            id: { in: routerIds },
          },
          select: { id: true, name: true },
        })
      : Promise.resolve([]),
    userIds.length > 0
      ? prisma.workspacesOnUsers.findMany({
          where: {
            workspaceId: args.workspaceId,
            userId: { in: userIds },
          },
          select: {
            userId: true,
            user: {
              select: {
                nickname: true,
                username: true,
              },
            },
          },
        })
      : Promise.resolve([]),
  ]);

  const routerNameById = new Map(routers.map((r) => [r.id, r.name]));
  const userLabelById = new Map<string, string>();
  for (const member of members) {
    const label =
      member.user.nickname?.trim() || member.user.username.trim() || null;
    if (label) {
      userLabelById.set(member.userId, label);
    }
  }

  return {
    workspaceId: args.workspaceId,
    polledAt: new Date().toISOString(),
    limit,
    items: sliced.map((entry) => ({
      id: entry.id,
      kind: entry.kind,
      status: entry.status,
      isFailover: entry.isFailover,
      userId: entry.userId,
      userLabel: entry.userId
        ? (userLabelById.get(entry.userId) ?? entry.userId)
        : null,
      routerId: entry.routerId,
      routerName: entry.routerId
        ? (routerNameById.get(entry.routerId) ?? entry.routerId)
        : null,
      protocol: entry.protocol,
      gatewayId: entry.gatewayId,
      gatewayName: entry.gatewayId
        ? (gatewayNameById.get(entry.gatewayId) ?? entry.gatewayId)
        : null,
      attemptGatewayIds: entry.attemptGatewayIds,
      attemptCount: entry.attemptCount,
      modelName: entry.modelName,
      modelProvider: entry.modelProvider,
      duration: entry.duration,
      ttft: entry.ttft,
      inputToken: entry.inputToken,
      outputToken: entry.outputToken,
      price: entry.price,
      createdAt: entry.createdAt.toISOString(),
    })),
  };
}
