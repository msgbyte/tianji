import { Prisma } from '@prisma/client';
import { TRPCError } from '@trpc/server';
import { z } from 'zod';
import { prisma } from '../../model/_client.js';
import {
  bindingInclude,
  resolveBusinessTiers,
  utcDayStart,
} from '../../model/aiModel.js';
import {
  AI_ROUTER_PROVIDER_VALUES,
  getAIRouterNodeCircuitStatuses,
  normalizeAIRouterCircuitCooldownMs,
  resetAIRouterCircuitBreaker,
} from '../../model/aiRouter.js';
import {
  router,
  workspaceAdminProcedure,
  workspaceProcedure,
  workspaceWriteProcedure,
} from '../trpc.js';

const identity = z.object({
  modelId: z.string().regex(/^[a-z0-9][a-z0-9._-]{0,99}$/),
});
const editor = identity.extend({
  name: z.string().trim().min(1).max(100),
  published: z.boolean(),
  routerId: z.string().nullable(),
  targets: z
    .array(
      z.object({
        gatewayId: z.string(),
        provider: z.enum(AI_ROUTER_PROVIDER_VALUES),
        upstreamModel: z.string().trim().min(1).max(256),
        fallback: z.boolean(),
      })
    )
    .max(100),
  dailyThreshold: z.number().positive().max(1e12).nullable(),
  notificationId: z.string().nullable(),
});
const selection = {
  modelId: true,
  name: true,
  published: true,
  routerId: true,
} as const;
const badRequest = (message: string) =>
  new TRPCError({ code: 'BAD_REQUEST', message });

async function getModelCircuitNodes(
  key: { workspaceId: string; modelId: string },
  userId: string
) {
  const binding = await prisma.aIModel.findUnique({
    where: { workspaceId_modelId: key },
    include: bindingInclude,
  });
  if (!binding) throw new TRPCError({ code: 'NOT_FOUND' });
  const tierOrders = new Map(binding.router?.tiers.map((t) => [t.id, t.order]));
  return resolveBusinessTiers(binding, userId).flatMap((tier) =>
    tier.nodes.map((node) => ({
      id: node.id,
      circuitCooldownMs: node.circuitCooldownMs,
      gatewayId: node.gatewayId,
      provider: node.target.provider,
      upstreamModel: node.target.upstreamModel,
      tierOrder: tierOrders.get(tier.id) ?? null,
      nodeOrder: node.order,
    }))
  );
}

async function saveBinding(
  input: z.infer<typeof editor> & { workspaceId: string },
  userId: string,
  create: boolean
) {
  const { workspaceId, modelId, targets, ...fields } = input;
  const key = { workspaceId, modelId };
  try {
    return await prisma.$transaction(async (tx) => {
      const ids = [...new Set(targets.map((row) => row.gatewayId))];
      if (
        ids.length !==
        (await tx.aIGateway.count({ where: { workspaceId, id: { in: ids } } }))
      ) {
        throw badRequest('Select connections from this workspace.');
      }
      if (
        fields.routerId &&
        !(await tx.aIRouter.count({
          where: { workspaceId, id: fields.routerId },
        }))
      ) {
        throw badRequest('Select a router from this workspace.');
      }
      if (
        Boolean(fields.notificationId) !== Boolean(fields.dailyThreshold) ||
        (fields.notificationId &&
          !(await tx.notification.count({
            where: { workspaceId, id: fields.notificationId },
          })))
      ) {
        throw badRequest(
          'A daily threshold requires a notification channel in this workspace.'
        );
      }
      const data = { ...fields, targets: { createMany: { data: targets } } };
      const binding = create
        ? await tx.aIModel.create({
            data: { ...key, ...data },
            include: bindingInclude,
          })
        : await tx.aIModel.update({
            where: { workspaceId_modelId: key },
            data: {
              ...data,
              targets: { deleteMany: {}, ...data.targets },
            },
            include: bindingInclude,
          });
      if (binding.published) {
        const resolved = new Set(
          resolveBusinessTiers(binding, userId).flatMap((tier) =>
            tier.nodes.map((node) => node.target)
          )
        );
        if (
          !targets.some((row) => !row.fallback) ||
          resolved.size !== targets.length
        ) {
          throw badRequest(
            'Publish with a primary deployment and a matching enabled route, credential and provider for every target.'
          );
        }
      }
      return key;
    });
  } catch (error) {
    if (
      error instanceof Prisma.PrismaClientKnownRequestError &&
      error.code === 'P2002'
    ) {
      throw new TRPCError({
        code: 'CONFLICT',
        message: 'The model ID or deployment already exists.',
      });
    }
    throw error;
  }
}

export const aiModelRouter = router({
  list: workspaceProcedure
    .input(z.object({ routerId: z.string().optional() }))
    .query(({ input }) =>
      prisma.aIModel.findMany({
        where: input,
        select: selection,
        orderBy: { modelId: 'asc' },
      })
    ),
  info: workspaceProcedure.input(identity).query(async ({ input }) => {
    const model = await prisma.aIModel.findUnique({
      where: { workspaceId_modelId: input },
      select: {
        ...selection,
        dailyThreshold: true,
        notificationId: true,
        targets: {
          select: {
            gatewayId: true,
            provider: true,
            upstreamModel: true,
            fallback: true,
          },
          orderBy: [
            { fallback: 'asc' },
            { gatewayId: 'asc' },
            { upstreamModel: 'asc' },
          ],
        },
      },
    });
    return (
      model && {
        ...model,
        dailyThreshold: model.dailyThreshold?.toString() ?? null,
      }
    );
  }),
  create: workspaceWriteProcedure
    .input(editor)
    .mutation(({ input, ctx }) => saveBinding(input, ctx.user.id, true)),
  update: workspaceWriteProcedure
    .input(editor)
    .mutation(({ input, ctx }) => saveBinding(input, ctx.user.id, false)),
  circuitStatus: workspaceProcedure
    .input(identity)
    .query(async ({ input, ctx }) => {
      const nodes = await getModelCircuitNodes(input, ctx.user.id);
      const statuses = await getAIRouterNodeCircuitStatuses(nodes);
      return statuses.map((status, index) => {
        const { id, circuitCooldownMs, ...deployment } = nodes[index];
        return {
          ...deployment,
          nodeId: id,
          enabled: normalizeAIRouterCircuitCooldownMs(circuitCooldownMs) > 0,
          state: status.state,
          consecutiveFailures: status.consecutiveFailures,
          remainingCooldownMs: status.remainingCooldownMs,
          probeInFlight: status.probeInFlight,
        };
      });
    }),
  resetCircuit: workspaceWriteProcedure
    .input(identity.extend({ nodeId: z.string().min(1) }))
    .mutation(async ({ input: { nodeId, ...key }, ctx }) => {
      const nodes = await getModelCircuitNodes(key, ctx.user.id);
      if (!nodes.some((node) => node.id === nodeId)) {
        throw new TRPCError({
          code: 'NOT_FOUND',
          message: 'Model node not found.',
        });
      }
      return { resetCount: await resetAIRouterCircuitBreaker({ nodeId }) };
    }),
  remove: workspaceAdminProcedure.input(identity).mutation(({ input }) =>
    prisma.aIModel.delete({
      where: { workspaceId_modelId: input },
      select: { modelId: true },
    })
  ),
  connections: workspaceProcedure.query(async ({ input }) => {
    const gateways = await prisma.aIGateway.findMany({
      where: input,
      orderBy: { name: 'asc' },
      select: {
        id: true,
        name: true,
        modelApiKey: true,
        customModelName: true,
        customModelBaseUrl: true,
        aiRouterNodes: { select: { provider: true }, distinct: ['provider'] },
        providerConnection: { select: { provider: true } },
      },
    });
    return {
      providers: AI_ROUTER_PROVIDER_VALUES,
      items: gateways.map(
        ({
          modelApiKey,
          customModelBaseUrl,
          providerConnection,
          aiRouterNodes,
          ...gateway
        }) => ({
          ...gateway,
          routerProviders: aiRouterNodes.map((node) => node.provider),
          provider:
            providerConnection?.provider ??
            (customModelBaseUrl ? 'custom' : null),
          hasBaseUrlMismatch:
            !!providerConnection &&
            (providerConnection.provider === 'custom') !==
              Boolean(customModelBaseUrl),
          hasKey: Boolean(modelApiKey?.trim()),
        })
      ),
    };
  }),
  requests: workspaceProcedure
    .input(
      identity.extend({
        cursor: z.string().optional(),
        requestId: z.string().optional(),
      })
    )
    .query(async ({ input: { cursor, requestId, ...key } }) => {
      const rows = await prisma.aIModelRequest.findMany({
        where: { ...key, id: requestId },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        ...(cursor && { cursor: { id: cursor }, skip: 1 }),
        take: 26,
        include: { attempts: { orderBy: { position: 'asc' } } },
      });
      const items = rows.slice(0, 25).map((row) => ({
        ...row,
        attempts: row.attempts.map((a) => ({
          ...a,
          price: a.price?.toString() ?? null,
        })),
      }));
      return { items, nextCursor: rows.length > 25 ? items[24].id : undefined };
    }),
  usage: workspaceProcedure
    .input(identity.extend({ day: z.iso.date().optional() }))
    .query(async ({ input: { day, ...key } }) => {
      const start = day ? new Date(day) : utcDayStart();
      const request = {
        ...key,
        createdAt: { gte: start, lt: new Date(+start + 86400000) },
      };
      return prisma.$transaction(
        async (tx) => {
          const statuses = await tx.aIModelRequest.groupBy({
            by: ['status'],
            where: request,
            _count: true,
          });
          const costs = await tx.aIModelAttempt.aggregate({
            where: { request },
            _count: { _all: true, price: true },
            _sum: { price: true, inputToken: true, outputToken: true },
          });
          const delivered = await tx.aIModelAttempt.aggregate({
            where: { request, status: 'Success' },
            _sum: { inputToken: true, outputToken: true },
          });
          return {
            statuses: statuses.map((s) => ({
              status: s.status,
              count: s._count,
            })),
            attempts: costs._count._all,
            priced: costs._count.price,
            knownSpend: costs._sum.price?.toString() ?? null,
            inputTokens: costs._sum.inputToken,
            outputTokens: costs._sum.outputToken,
            deliveredInput: delivered._sum.inputToken,
            deliveredOutput: delivered._sum.outputToken,
          };
        },
        { isolationLevel: 'RepeatableRead' }
      );
    }),
  routerRequests: workspaceProcedure
    .input(
      z.object({ routerId: z.string(), logIds: z.array(z.string()).max(25) })
    )
    .query(({ input: { workspaceId, routerId, logIds } }) =>
      prisma.aIModelRequest.findMany({
        where: { workspaceId, routerId, routerLogId: { in: logIds } },
        select: { routerLogId: true, id: true, modelId: true },
      })
    ),
});
