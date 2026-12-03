import { Prisma, type AIRouterNode } from '@prisma/client';
import { prisma } from './_client.js';
import { isAIGatewayUserAllowed } from './aiGateway.js';
import {
  isAIRouterNodeEligibleForProtocol,
  runAIRouterAttempts,
  type AIRouterRuntimeAttemptRunner,
  type AIRouterAttemptNode,
} from './aiRouter.js';

export const bindingInclude = {
  targets: { include: { gateway: { include: { providerConnection: true } } } },
  router: {
    include: {
      tiers: {
        orderBy: { order: 'asc' },
        include: { nodes: { orderBy: { order: 'asc' } } },
      },
    },
  },
} satisfies Prisma.AIModelInclude;

type Binding = Prisma.AIModelGetPayload<{ include: typeof bindingInclude }>;
type Target = Binding['targets'][number];
type BusinessNode = AIRouterAttemptNode & {
  gateway: Target['gateway'];
  target: Target;
};

export function resolveBusinessTiers(
  binding: Pick<Binding, 'workspaceId' | 'targets' | 'routerId' | 'router'>,
  userId: string
) {
  const targets = binding.targets.filter(
    ({ gateway, provider, upstreamModel }) =>
      gateway.workspaceId === binding.workspaceId &&
      isAIGatewayUserAllowed(gateway, userId) &&
      (!gateway.customModelBaseUrl || provider === 'custom') &&
      (!gateway.providerConnection ||
        gateway.providerConnection.provider === provider) &&
      (provider !== 'custom' ||
        (gateway.customModelBaseUrl &&
          (!gateway.customModelName ||
            gateway.customModelName === upstreamModel))) &&
      isAIRouterNodeEligibleForProtocol(
        { gateway, provider, enabled: true, order: 0 },
        'openai-chat'
      )
  );
  function asNode(target: Target, node?: AIRouterNode): BusinessNode {
    const circuitGroup = [target.workspaceId, target.modelId].join(':');
    return {
      order: 0,
      enabled: true,
      ...node,
      id: [circuitGroup, node?.id ?? target.gatewayId].join(':'),
      // The attempt runner uses this group only for the circuit breaker index.
      routerId: circuitGroup,
      provider: target.provider,
      gatewayId: target.gatewayId,
      gateway: target.gateway,
      modelOverride: target.upstreamModel,
      target,
    };
  }
  if (!binding.routerId) {
    return targets.length === 1 && !targets[0].fallback
      ? [{ id: 'direct', order: 0, nodes: [asNode(targets[0])] }]
      : [];
  }
  if (
    !binding.router?.enabled ||
    binding.router.workspaceId !== binding.workspaceId
  )
    return [];
  const tiers = binding.router.tiers.map((tier) => ({
    id: tier.id,
    nodes: tier.nodes.flatMap((node) => {
      if (!node.enabled || node.workspaceId !== binding.workspaceId) return [];
      const matches = targets.filter(
        (target) =>
          node.gatewayId === target.gatewayId &&
          node.provider === target.provider &&
          (!node.modelOverride || node.modelOverride === target.upstreamModel)
      );
      // An unpinned node must resolve to exactly one deployment on its connection.
      return matches.length === 1 ? [asNode(matches[0], node)] : [];
    }),
  }));
  return [false, true]
    .flatMap((fallback) =>
      tiers.map((tier) => ({
        id: tier.id,
        nodes: tier.nodes.filter((node) => node.target.fallback === fallback),
      }))
    )
    .filter((tier) => tier.nodes.length)
    .map((tier, order) => ({ ...tier, order }));
}

export function utcDayStart(date = new Date()) {
  return new Date(
    Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate())
  );
}

export function businessAttemptRunner(
  binding: Binding,
  tiers: ReturnType<typeof resolveBusinessTiers>,
  userId: string,
  request: { id: string; createdAt: Date }
): AIRouterRuntimeAttemptRunner {
  return async (args) => {
    let position = 0;
    const start = Date.now();
    const execute = async (
      node: BusinessNode,
      payload: Record<string, unknown>
    ) => {
      const attempt = await prisma.aIModelAttempt.create({
        data: {
          requestId: request.id,
          position: ++position,
          gatewayId: node.gatewayId,
          provider: node.target.provider,
          upstreamModel: node.target.upstreamModel,
          fallback: node.target.fallback,
        },
      });
      const where = { id: attempt.id };
      const before = Date.now();
      try {
        const result = await args.executeAttempt({
          node,
          payload,
          businessAttempt: {
            gateway: node.gateway,
            userId,
            recordUsage: async (data) => {
              await prisma.aIModelAttempt.update({ where, data });
            },
          },
        });
        await prisma.aIModelAttempt.update({
          where,
          data: {
            status: result.ok
              ? 'Success'
              : result.committed
                ? 'Partial'
                : 'Failed',
            statusCode: result.statusCode,
            gatewayLogId: result.logId,
            duration: Date.now() - before,
          },
        });
        return result;
      } catch (error) {
        await prisma.aIModelAttempt.update({
          where,
          data: { status: 'Failed', duration: Date.now() - before },
        });
        throw error;
      }
    };

    const where = { id: request.id };
    try {
      const outcome = await runAIRouterAttempts<
        BusinessNode,
        { id: string } | null
      >({
        ...args,
        routerId: binding.routerId ?? '',
        callerUserId: userId,
        createLog: async (data) =>
          binding.routerId ? prisma.aIRouterLogs.create({ data }) : null,
        loadRouter: async () => ({ id: binding.routerId ?? '', tiers }),
        executeAttempt: ({ node, payload }) => execute(node, payload),
      });
      const result = outcome.result ?? outcome.finalResult;
      await prisma.aIModelRequest.update({
        where,
        data: {
          status: result?.ok
            ? 'Success'
            : result?.committed
              ? 'Partial'
              : 'Failed',
          routerLogId: outcome.log?.id,
          duration: Date.now() - start,
        },
      });
      return outcome;
    } catch (error) {
      await prisma.aIModelRequest.update({
        where,
        data: { status: 'Failed', duration: Date.now() - start },
      });
      throw error;
    }
  };
}
