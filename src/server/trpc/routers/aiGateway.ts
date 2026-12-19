import {
  AI_ROUTER_PROVIDER_VALUES,
  isGatewayProviderAllowed,
} from '../../model/aiGateway/provider.js';
import { validateAIGatewayUrl } from '../../utils/aiGatewayUrl.js';
import { z } from 'zod';
import { TRPCError } from '@trpc/server';
import {
  ROLES,
  resolveScopedWorkspaceRole,
  type ApiKeyAuthScope,
} from '@tianji/shared';
import {
  OpenApiMetaInfo,
  router,
  workspaceAdminProcedure,
  workspaceProcedure,
  workspaceWriteProcedure,
} from '../trpc.js';
import { OpenApiMeta } from 'trpc-to-openapi';
import { OPENAPI_TAG } from '../../utils/const.js';
import { AIGatewayLogsModelSchema } from '../../prisma/zod/aigatewaylogs.js';
import { prisma } from '../../model/_client.js';
import { getWorkspaceUser } from '../../model/workspace.js';
import { getUserApiKeyId, getUserApiKeyPrefix } from '../../model/user.js';
import { fetchDataByCursor } from '../../utils/prisma.js';
import { buildCursorResponseSchema } from '../../utils/schema.js';
import { clearGatewayInfoCache } from '../../model/aiGateway.js';
import { clearQuotaAlertCacheForGateway } from '../../model/aiGateway/quotaAlert.js';
import { testAIGatewayCustomConnection } from '../../model/aiGateway/connectivity.js';
import {
  aiGatewayOutputSchema,
  serializeAIGateway,
} from '../../model/aiGateway/serialize.js';
import { redactSecret } from '../../model/aiGateway/redactSecret.js';
import { logger } from '../../utils/logger.js';
import { Prisma } from '@prisma/client';

const logSummarySchema = AIGatewayLogsModelSchema.omit({
  requestPayload: true,
  responsePayload: true,
});

const logSummarySelect = {
  id: true,
  workspaceId: true,
  gatewayId: true,
  inputToken: true,
  outputToken: true,
  cacheReadInputToken: true,
  cacheWriteInputToken: true,
  stream: true,
  modelName: true,
  modelProvider: true,
  status: true,
  finishReason: true,
  duration: true,
  ttft: true,
  tpot: true,
  price: true,
  userId: true,
  apiKeyId: true,
  apiKeyPrefix: true,
  apiKeyDescription: true,
  createdAt: true,
  updatedAt: true,
} satisfies Prisma.AIGatewayLogsSelect;

const modelPricingData = await import(
  '../../utils/model_prices_and_context_window_v2.json',
  {
    with: { type: 'json' },
  }
).then((res) => res.default);

const modelPricingProviders = Object.entries(modelPricingData)
  .map(([id, provider]) => ({ id, name: provider.name }))
  .sort((a, b) => a.name.localeCompare(b.name));

const aiGatewayCustomModelPriceSchema = z
  .object({
    inputTokenMin: z.number().int().nonnegative().optional(),
    inputTokenMax: z.number().int().nonnegative().nullable().optional(),
    input: z.number().nullable().optional(),
    output: z.number().nullable().optional(),
    cacheRead: z.number().nullable().optional(),
    cacheWrite: z.number().nullable().optional(),
  })
  .passthrough();

const aiGatewayCustomModelStrategySchema = z
  .object({
    price: z
      .union([
        aiGatewayCustomModelPriceSchema,
        z.array(aiGatewayCustomModelPriceSchema),
      ])
      .optional(),
  })
  .passthrough();

const aiGatewayModelPricingCostSchema = z
  .object({
    input: z.number().optional(),
    output: z.number().optional(),
    cache_read: z.number().optional(),
    cache_write: z.number().optional(),
    context_over_200k: z
      .object({
        input: z.number().optional(),
        output: z.number().optional(),
        cache_read: z.number().optional(),
        cache_write: z.number().optional(),
      })
      .optional(),
  })
  .passthrough();

function validateProviderConnection(
  provider: string | undefined,
  modelApiKey: string | null,
  customModelBaseUrl: string | null
) {
  if (provider === undefined) return;
  if (!modelApiKey?.trim()) {
    throw new TRPCError({
      code: 'BAD_REQUEST',
      message: 'A provider connection requires an API key.',
    });
  }
  if (
    !isGatewayProviderAllowed(
      { providerConnection: { provider }, customModelBaseUrl },
      provider
    )
  ) {
    throw new TRPCError({
      code: 'BAD_REQUEST',
      message: 'Only custom provider connections require a base URL.',
    });
  }
}

function normalizeBaseUrl(value?: string | null): string | null {
  const trimmed = value?.trim();
  return trimmed ? trimmed : null;
}

async function validateCustomBaseUrl(value: string | null) {
  // The gateway form uses an empty string to clear an optional base URL.
  if (!value) return;
  try {
    await validateAIGatewayUrl(value);
  } catch (cause) {
    throw new TRPCError({
      code: 'BAD_REQUEST',
      message: cause instanceof Error ? cause.message : 'Invalid custom model base URL.',
      cause,
    });
  }
}

function isWorkspaceAdmin(role?: string): boolean {
  return role === ROLES.owner || role === ROLES.admin;
}

async function validateAllowedUserIds(args: {
  workspaceId: string;
  actorUserId: string;
  actorScope?: ApiKeyAuthScope;
  allowedUserIds?: string[];
  requireAdminOnEmpty?: boolean;
}): Promise<string[] | undefined> {
  if (args.allowedUserIds === undefined) {
    return undefined;
  }

  const normalized = Array.from(new Set(args.allowedUserIds));
  const shouldCheckAdmin = args.requireAdminOnEmpty || normalized.length > 0;

  if (shouldCheckAdmin) {
    const workspaceUser = await getWorkspaceUser(
      args.workspaceId,
      args.actorUserId
    );
    const effectiveRole = resolveScopedWorkspaceRole(
      args.workspaceId,
      workspaceUser?.role,
      args.actorScope
    );
    if (!isWorkspaceAdmin(effectiveRole ?? undefined)) {
      throw new TRPCError({
        code: 'FORBIDDEN',
        message:
          'Only workspace admins can configure allowed users for an AI Gateway',
      });
    }
  }

  if (normalized.length > 0) {
    const members = await prisma.workspacesOnUsers.findMany({
      where: {
        workspaceId: args.workspaceId,
        userId: { in: normalized },
      },
      select: { userId: true },
    });
    const memberIdSet = new Set(members.map((member) => member.userId));
    if (normalized.some((userId) => !memberIdSet.has(userId))) {
      throw new TRPCError({
        code: 'BAD_REQUEST',
        message: 'All allowed users must be members of this workspace',
      });
    }
  }

  return normalized;
}

const aiGatewayCreateSchema = z.object({
  zeroDataRetention: z.boolean().optional(),
  name: z.string().max(100),
  modelApiKey: z.string().nullable(),
  allowedUserIds: z.array(z.string().trim().min(1)).max(500).optional(),
  customModelBaseUrl: z.string().trim().nullable(),
  customModelName: z.string().nullable(),
  customModelStrategy: aiGatewayCustomModelStrategySchema.nullable(),
  customModelInputPrice: z.number().nullable(),
  customModelOutputPrice: z.number().nullable(),
});

const aiGatewayDuplicateOutputSchema = z.object({
  id: z.string(),
  name: z.string(),
});

export const aiGatewayRouter = router({
  all: workspaceProcedure
    .meta({
      openapi: {
        method: 'GET',
        path: '/workspace/{workspaceId}/aiGateway/all',
        tags: [OPENAPI_TAG.AI_GATEWAY],
        protect: true,
        summary: 'Get all gateways',
      },
    })
    .output(z.array(aiGatewayOutputSchema))
    .query(async ({ input }) => {
      const { workspaceId } = input;

      const aiGateways = await prisma.aIGateway.findMany({
        where: {
          workspaceId,
        },
        orderBy: {
          updatedAt: 'desc',
        },
      });

      return aiGateways.map(serializeAIGateway);
    }),
  info: workspaceProcedure
    .meta(
      buildAIGatewayOpenapi({
        method: 'GET',
        path: '/info',
        summary: 'Get gateway info',
      })
    )
    .input(
      z.object({
        gatewayId: z.string(),
      })
    )
    .output(aiGatewayOutputSchema.nullable())
    .query(async ({ input }) => {
      const { workspaceId, gatewayId } = input;

      const aiGateway = await prisma.aIGateway.findFirst({
        where: {
          workspaceId,
          id: gatewayId,
        },
      });

      if (!aiGateway) {
        return null;
      }

      return serializeAIGateway(aiGateway);
    }),
  create: workspaceWriteProcedure
    .meta({
      openapi: {
        method: 'POST',
        path: '/workspace/{workspaceId}/aiGateway/create',
        tags: [OPENAPI_TAG.APPLICATION],
        protect: true,
        summary: 'Create gateway',
      },
    })
    .input(
      aiGatewayCreateSchema.extend({
        provider: z.enum(AI_ROUTER_PROVIDER_VALUES).optional(),
      })
    )
    .output(aiGatewayOutputSchema)
    .mutation(async ({ input, ctx }) => {
      const {
        workspaceId,
        name,
        zeroDataRetention,
        modelApiKey,
        allowedUserIds,
        customModelBaseUrl,
        customModelName,
        customModelStrategy,
        customModelInputPrice,
        customModelOutputPrice,
      } = input;

      const normalizedAllowedUserIds = await validateAllowedUserIds({
        workspaceId,
        actorUserId: ctx.user.id,
        actorScope: ctx.user,
        allowedUserIds,
      });
      validateProviderConnection(
        input.provider,
        modelApiKey,
        customModelBaseUrl
      );
      await validateCustomBaseUrl(customModelBaseUrl);
      const aiGateway = await prisma.aIGateway.create({
        data: {
          workspaceId,
          name,
          zeroDataRetention,
          modelApiKey,
          ...(input.provider && {
            providerConnection: { create: { provider: input.provider } },
          }),
          allowedUserIds: normalizedAllowedUserIds,
          customModelBaseUrl,
          customModelName,
          customModelStrategy,
          customModelInputPrice,
          customModelOutputPrice,
        },
      });

      return serializeAIGateway(aiGateway);
    }),

  update: workspaceWriteProcedure
    .meta(
      buildAIGatewayOpenapi({
        method: 'PATCH',
        path: '/update',
        summary: 'Update gateway',
      })
    )
    .input(
      z
        .object({
          gatewayId: z.string(),
        })
        .merge(aiGatewayCreateSchema.partial({ modelApiKey: true }))
    )
    .output(aiGatewayOutputSchema)
    .mutation(async ({ input, ctx }) => {
      const {
        workspaceId,
        gatewayId,
        name,
        zeroDataRetention,
        modelApiKey,
        allowedUserIds,
        customModelBaseUrl,
        customModelName,
        customModelStrategy,
        customModelInputPrice,
        customModelOutputPrice,
      } = input;

      const normalizedAllowedUserIds = await validateAllowedUserIds({
        workspaceId,
        actorUserId: ctx.user.id,
        actorScope: ctx.user,
        allowedUserIds,
        requireAdminOnEmpty: true,
      });
      await validateCustomBaseUrl(customModelBaseUrl);

      const existing = await prisma.aIGateway.findFirst({
        where: { id: gatewayId, workspaceId },
        select: {
          modelApiKey: true,
          customModelBaseUrl: true,
          providerConnection: { select: { provider: true } },
        },
      });
      if (!existing) {
        throw new TRPCError({
          code: 'NOT_FOUND',
          message: 'AI Gateway not found',
        });
      }
      validateProviderConnection(
        existing.providerConnection?.provider,
        modelApiKey === undefined ? existing.modelApiKey : modelApiKey,
        customModelBaseUrl
      );
      const changesUrl =
        normalizeBaseUrl(customModelBaseUrl) !==
        normalizeBaseUrl(existing.customModelBaseUrl);
      if (modelApiKey === undefined && existing.modelApiKey && changesUrl) {
        throw new TRPCError({
          code: 'BAD_REQUEST',
          message:
            'Model API Key is required when changing custom model base URL',
        });
      }
      const aiGateway = await prisma.aIGateway.update({
        where: {
          id: gatewayId,
          workspaceId,
          // A concurrent edit may have installed a key since the destination was checked.
          ...(modelApiKey === undefined &&
            changesUrl && { modelApiKey: existing.modelApiKey }),
        },
        data: {
          name,
          zeroDataRetention,
          modelApiKey,
          allowedUserIds: normalizedAllowedUserIds,
          customModelBaseUrl:
            modelApiKey !== undefined || changesUrl
              ? customModelBaseUrl
              : undefined,
          customModelName,
          customModelStrategy,
          customModelInputPrice,
          customModelOutputPrice,
        },
      });

      clearGatewayInfoCache(workspaceId, gatewayId);

      return serializeAIGateway(aiGateway);
    }),

  testConnection: workspaceWriteProcedure
    .input(
      z.object({
        gatewayId: z.string(),
        modelApiKey: z
          .string()
          .trim()
          .min(1, 'Model API Key is required')
          .nullish(),
        customModelBaseUrl: z.string().trim().url().nullable(),
        customModelName: z.string().nullable(),
      })
    )
    .output(
      z.object({
        model: z.string(),
        durationMs: z.number().nonnegative(),
      })
    )
    .mutation(async ({ input, ctx }) => {
      const {
        workspaceId,
        gatewayId,
        modelApiKey,
        customModelBaseUrl,
        customModelName,
      } = input;
      const gateway = await prisma.aIGateway.findFirst({
        where: { id: gatewayId, workspaceId },
        select: {
          id: true,
          modelApiKey: true,
          providerConnection: { select: { provider: true } },
          customModelBaseUrl: true,
          allowedUserIds: true,
        },
      });

      if (!gateway) {
        throw new TRPCError({
          code: 'NOT_FOUND',
          message: 'AI Gateway not found',
        });
      }

      if (modelApiKey === undefined) {
        if (
          Array.isArray(gateway.allowedUserIds) &&
          gateway.allowedUserIds.length > 0 &&
          !gateway.allowedUserIds.includes(ctx.user.id)
        ) {
          const workspaceUser = await getWorkspaceUser(
            workspaceId,
            ctx.user.id
          );
          const effectiveRole = resolveScopedWorkspaceRole(
            workspaceId,
            workspaceUser?.role,
            ctx.user
          );
          if (!isWorkspaceAdmin(effectiveRole ?? undefined)) {
            throw new TRPCError({
              code: 'FORBIDDEN',
              message: 'You do not have permission to use this AI Gateway',
            });
          }
        }

        if (
          normalizeBaseUrl(customModelBaseUrl) !==
          normalizeBaseUrl(gateway.customModelBaseUrl)
        ) {
          throw new TRPCError({
            code: 'BAD_REQUEST',
            message:
              'Model API Key is required when changing custom model base URL',
          });
        }
      }

      const apiKey =
        modelApiKey === undefined ? gateway.modelApiKey : modelApiKey;
      if (!apiKey) {
        throw new TRPCError({
          code: 'BAD_REQUEST',
          message: 'Model API Key is required',
        });
      }

      const provider = gateway.providerConnection?.provider;
      if (modelApiKey === undefined) {
        validateProviderConnection(
          provider,
          apiKey,
          gateway.customModelBaseUrl
        );
      }
      await validateCustomBaseUrl(customModelBaseUrl);

      // A replacement key can probe its own URL. Without a URL it tests the saved built-in provider.
      const probeProvider =
        modelApiKey === undefined ||
        (!customModelBaseUrl && provider !== 'custom')
          ? provider
          : undefined;
      try {
        const result = await testAIGatewayCustomConnection({
          modelApiKey: apiKey,
          ...(probeProvider && { provider: probeProvider }),
          customModelBaseUrl,
          customModelName,
        });

        return {
          ...result,
          model: redactSecret(result.model, apiKey),
        };
      } catch (error) {
        throw new TRPCError({
          code: 'BAD_GATEWAY',
          message:
            error instanceof Error
              ? redactSecret(error.message, apiKey)
              : 'AI Gateway connection test failed',
          cause: error,
        });
      }
    }),

  duplicate: workspaceWriteProcedure
    .meta(
      buildAIGatewayOpenapi({
        method: 'POST',
        path: '/duplicate',
        summary: 'Duplicate gateway',
      })
    )
    .input(
      z.object({
        gatewayId: z.string(),
        name: z.string().trim().min(1).max(100),
      })
    )
    .output(aiGatewayDuplicateOutputSchema)
    .mutation(async ({ input }) => {
      const { workspaceId, gatewayId, name } = input;
      const source = await prisma.aIGateway.findFirst({
        where: { id: gatewayId, workspaceId },
        select: {
          zeroDataRetention: true,
          modelApiKey: true,
          providerConnection: { select: { provider: true } },
          allowedUserIds: true,
          customModelBaseUrl: true,
          customModelName: true,
          customModelStrategy: true,
          customModelInputPrice: true,
          customModelOutputPrice: true,
        },
      });

      if (!source) {
        throw new TRPCError({
          code: 'NOT_FOUND',
          message: 'AI Gateway not found',
        });
      }

      await validateCustomBaseUrl(source.customModelBaseUrl);

      return prisma.aIGateway.create({
        data: {
          workspaceId,
          name,
          zeroDataRetention: source.zeroDataRetention,
          modelApiKey: source.modelApiKey,
          ...(source.providerConnection && {
            providerConnection: {
              create: { provider: source.providerConnection.provider },
            },
          }),
          allowedUserIds: source.allowedUserIds,
          customModelBaseUrl: source.customModelBaseUrl,
          customModelName: source.customModelName,
          customModelStrategy: source.customModelStrategy,
          customModelInputPrice: source.customModelInputPrice,
          customModelOutputPrice: source.customModelOutputPrice,
        },
        select: { id: true, name: true },
      });
    }),

  delete: workspaceAdminProcedure
    .meta(
      buildAIGatewayOpenapi({
        method: 'DELETE',
        path: '/delete',
        summary: 'Delete gateway',
      })
    )
    .input(
      z.object({
        gatewayId: z.string(),
      })
    )
    .output(aiGatewayOutputSchema)
    .mutation(async ({ input }) => {
      const { workspaceId, gatewayId } = input;

      const aiGateway = await prisma.aIGateway
        .delete({ where: { id: gatewayId, workspaceId } })
        .catch(async (error) => {
          if (
            !(error instanceof Prisma.PrismaClientKnownRequestError) ||
            error.code !== 'P2003'
          )
            throw error;
          const models = await prisma.aIModel.findMany({
            where: { workspaceId, targets: { some: { gatewayId } } },
            select: { modelId: true },
            orderBy: { modelId: 'asc' },
          });
          if (!models.length) throw error;
          throw new TRPCError({
            code: 'CONFLICT',
            message: `Reassign these models before deleting this gateway: ${models.map((model) => model.modelId).join(', ')}.`,
          });
        });

      clearGatewayInfoCache(workspaceId, gatewayId);

      return serializeAIGateway(aiGateway);
    }),
  logs: workspaceProcedure
    .meta(
      buildAIGatewayOpenapi({
        method: 'GET',
        path: '/logs',
        summary: 'Get gateway logs',
      })
    )
    .input(
      z.object({
        gatewayId: z.string(),
        cursor: z.string().optional(),
        limit: z.number().int().min(1).max(100).default(20),
        logId: z.string().optional(),
        apiKeyId: z.string().max(256).optional(),
        apiKey: z.string().max(256).optional(),
        openedAt: z.coerce.date<Date>().optional(),
        pendingIds: z.array(z.string()).optional(),
      })
    )
    .output(buildCursorResponseSchema(logSummarySchema))
    .query(async ({ input }) => {
      const {
        workspaceId,
        gatewayId,
        cursor,
        limit,
        logId,
        apiKeyId,
        apiKey,
        openedAt,
        pendingIds,
      } = input;

      const trimmedApiKeyQuery = apiKey?.trim();
      const apiKeySearchFilter: Prisma.AIGatewayLogsWhereInput =
        trimmedApiKeyQuery
          ? {
              OR: [
                {
                  apiKeyDescription: {
                    contains: trimmedApiKeyQuery,
                    mode: 'insensitive',
                  },
                },
                {
                  apiKeyPrefix: {
                    contains: trimmedApiKeyQuery,
                    mode: 'insensitive',
                  },
                },
                {
                  apiKeyId: {
                    contains: trimmedApiKeyQuery,
                    mode: 'insensitive',
                  },
                },
                ...(trimmedApiKeyQuery.length >= 20 &&
                !trimmedApiKeyQuery.includes('...')
                  ? [
                      { apiKeyId: getUserApiKeyId(trimmedApiKeyQuery) },
                      { apiKeyPrefix: getUserApiKeyPrefix(trimmedApiKeyQuery) },
                    ]
                  : []),
              ],
            }
          : {};

      if (openedAt) {
        const where: Prisma.AIGatewayLogsWhereInput = {
          workspaceId,
          gatewayId,
          createdAt: { gte: openedAt },
          ...(apiKeyId && { apiKeyId }),
          ...apiKeySearchFilter,
        };
        const [freshItems, pendingItems] = await Promise.all([
          prisma.aIGatewayLogs.findMany({
            where,
            select: logSummarySelect,
            take: limit + 1,
            cursor: cursor ? { id: cursor } : undefined,
            orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
          }),
          pendingIds?.length
            ? prisma.aIGatewayLogs.findMany({
                where: { ...where, id: { in: pendingIds } },
                select: logSummarySelect,
              })
            : [],
        ]);
        const nextItem =
          freshItems.length > limit ? freshItems.pop() : undefined;
        const items = new Map(freshItems.map((item) => [item.id, item]));
        pendingItems.forEach((item) => items.set(item.id, item));

        return {
          items: Array.from(items.values()).map((item) => ({
            ...item,
            price: Number(item.price),
          })),
          nextCursor: nextItem?.id,
        };
      }

      const { items, nextCursor } = await fetchDataByCursor(
        prisma.aIGatewayLogs,
        {
          where: {
            workspaceId,
            gatewayId,
            ...(logId && { id: logId }),
            ...(apiKeyId && { apiKeyId }),
            ...apiKeySearchFilter,
          },
          limit,
          select: logSummarySelect,
          cursor,
          cursorName: 'id',
          order: 'desc',
        }
      );

      return {
        items: items.map((item) => ({
          ...item,
          price: Number(item.price),
        })),
        nextCursor,
      };
    }),
  apiKeys: workspaceProcedure
    .meta(
      buildAIGatewayOpenapi({
        method: 'POST',
        path: '/api-keys',
        summary: 'Resolve non-secret metadata for observed gateway API keys',
      })
    )
    .input(
      z.object({
        gatewayId: z.string(),
        apiKeyIds: z.array(z.string().min(1)).max(200),
      })
    )
    .output(
      z.array(
        z.object({
          apiKeyId: z.string(),
          apiKeyPrefix: z.string().nullable(),
          description: z.string().nullable(),
          userId: z.string().nullable(),
          active: z.boolean(),
        })
      )
    )
    .query(async ({ input }) => {
      const { workspaceId, gatewayId, apiKeyIds } = input;
      const uniqueIds = Array.from(new Set(apiKeyIds));
      if (uniqueIds.length === 0) {
        return [];
      }

      const gateway = await prisma.aIGateway.findFirst({
        where: { id: gatewayId, workspaceId },
        select: { id: true },
      });
      if (!gateway) {
        return [];
      }

      const loggedGroups = await prisma.aIGatewayLogs.groupBy({
        by: ['apiKeyId', 'apiKeyPrefix', 'apiKeyDescription', 'userId'],
        where: {
          workspaceId,
          gatewayId,
          apiKeyId: { in: uniqueIds },
        },
        _max: {
          createdAt: true,
        },
      });

      const loggedMap = new Map<
        string,
        {
          apiKeyPrefix: string | null;
          description: string | null;
          userId: string | null;
          lastUsedAt: number;
        }
      >();
      const relevantUserIds = new Set<string>();

      for (const group of loggedGroups) {
        if (!group.apiKeyId) {
          continue;
        }
        if (group.userId) {
          relevantUserIds.add(group.userId);
        }
        const apiKeyPrefix = group.apiKeyPrefix?.trim() || null;
        const description = group.apiKeyDescription?.trim() || null;
        const lastUsedAt = group._max.createdAt?.getTime() ?? 0;
        const existing = loggedMap.get(group.apiKeyId);
        if (!existing || lastUsedAt > existing.lastUsedAt) {
          loggedMap.set(group.apiKeyId, {
            apiKeyPrefix: apiKeyPrefix ?? existing?.apiKeyPrefix ?? null,
            description,
            userId: group.userId ?? existing?.userId ?? null,
            lastUsedAt,
          });
        } else if (
          lastUsedAt === existing.lastUsedAt &&
          !existing.description &&
          Boolean(description)
        ) {
          loggedMap.set(group.apiKeyId, {
            apiKeyPrefix: apiKeyPrefix ?? existing.apiKeyPrefix ?? null,
            description,
            userId: group.userId ?? existing.userId ?? null,
            lastUsedAt,
          });
        } else if (!existing.apiKeyPrefix && apiKeyPrefix) {
          loggedMap.set(group.apiKeyId, {
            ...existing,
            apiKeyPrefix,
          });
        }
      }

      const activeKeyRows =
        relevantUserIds.size > 0
          ? await prisma.userApiKey.findMany({
              where: {
                userId: { in: Array.from(relevantUserIds) },
                OR: [{ workspaceId: null }, { workspaceId }],
              },
              select: {
                apiKey: true,
                description: true,
                userId: true,
                expiredAt: true,
              },
            })
          : [];

      const now = Date.now();
      const resultMap = new Map<
        string,
        {
          apiKeyId: string;
          apiKeyPrefix: string | null;
          description: string | null;
          userId: string | null;
          active: boolean;
        }
      >();

      for (const [apiKeyId, entry] of loggedMap.entries()) {
        resultMap.set(apiKeyId, {
          apiKeyId,
          apiKeyPrefix: entry.apiKeyPrefix,
          description: entry.description,
          userId: entry.userId,
          // BYOK requests have no Tianji userId and are not tracked in UserApiKey,
          // so only Tianji-managed keys default to revoked until matched below.
          active: entry.userId === null,
        });
      }

      for (const row of activeKeyRows) {
        const apiKeyId = getUserApiKeyId(row.apiKey);
        if (!loggedMap.has(apiKeyId)) {
          continue;
        }

        const active = !row.expiredAt || row.expiredAt.valueOf() > now;
        resultMap.set(apiKeyId, {
          apiKeyId,
          apiKeyPrefix: getUserApiKeyPrefix(row.apiKey),
          description: row.description?.trim() || null,
          userId: row.userId,
          active,
        });
      }

      return Array.from(resultMap.values()).sort((a, b) => {
        if (a.active !== b.active) {
          return a.active ? -1 : 1;
        }
        if (a.description && b.description) {
          const cmp = a.description.localeCompare(b.description);
          if (cmp !== 0) return cmp;
        } else if (a.description || b.description) {
          return a.description ? -1 : 1;
        }
        return (a.apiKeyPrefix ?? a.apiKeyId).localeCompare(
          b.apiKeyPrefix ?? b.apiKeyId
        );
      });
    }),
  logDetail: workspaceProcedure
    .meta(
      buildAIGatewayOpenapi({
        method: 'GET',
        path: '/logs/{logId}',
        summary: 'Get gateway log detail',
      })
    )
    .input(z.object({ gatewayId: z.string(), logId: z.string() }))
    .output(
      logSummarySchema.extend({
        requestPayload: z.any().optional(),
        responsePayload: z.any().optional(),
      })
    )
    .query(async ({ input: { workspaceId, gatewayId, logId } }) => {
      const log = await prisma.aIGatewayLogs.findFirst({
        where: { workspaceId, gatewayId, id: logId },
      });
      if (!log) {
        throw new TRPCError({ code: 'NOT_FOUND', message: 'Log not found' });
      }
      return { ...log, price: Number(log.price) };
    }),
  modelPricing: workspaceProcedure
    .meta(
      buildAIGatewayOpenapi({
        method: 'GET',
        path: '/model-pricing',
        summary: 'Get model pricing',
      })
    )
    .input(
      z.object({
        search: z.string().optional(),
        providerId: z.string().optional(),
        limit: z.number().int().min(1).max(50).default(10),
      })
    )
    .output(
      z.object({
        availableProviders: z.array(
          z.object({ id: z.string(), name: z.string() })
        ),
        providers: z.array(
          z.object({
            id: z.string(),
            name: z.string(),
            api: z.string().optional(),
            doc: z.string().optional(),
            models: z.array(
              z.object({
                id: z.string(),
                name: z.string(),
                attachment: z.boolean().optional(),
                reasoning: z.boolean().optional(),
                temperature: z.boolean().optional(),
                tool_call: z.boolean().optional(),
                knowledge: z.string().optional(),
                release_date: z.string().optional(),
                last_updated: z.string().optional(),
                modalities: z
                  .object({
                    input: z.array(z.string()).optional(),
                    output: z.array(z.string()).optional(),
                  })
                  .optional(),
                open_weights: z.boolean().optional(),
                cost: aiGatewayModelPricingCostSchema.optional(),
                limit: z
                  .object({
                    context: z.number().optional(),
                    output: z.number().optional(),
                  })
                  .optional(),
              })
            ),
          })
        ),
      })
    )
    .query(async ({ input }) => {
      const { search, providerId: selectedProviderId, limit } = input;

      try {
        const allModels = [];

        for (const [providerId, providerInfo] of Object.entries(
          modelPricingData
        )) {
          if (selectedProviderId && providerId !== selectedProviderId) {
            continue;
          }

          const provider = providerInfo as any;

          for (const [modelId, modelInfo] of Object.entries(
            provider.models || {}
          )) {
            const model = modelInfo as any;

            // Filter by search term if provided
            if (
              search &&
              !model.name.toLowerCase().includes(search.toLowerCase()) &&
              !modelId.toLowerCase().includes(search.toLowerCase()) &&
              !provider.name.toLowerCase().includes(search.toLowerCase())
            ) {
              continue;
            }

            allModels.push({
              providerId,
              providerName: provider.name,
              providerApi: provider.api,
              providerDoc: provider.doc,
              model: {
                id: modelId,
                name: model.name,
                attachment: model.attachment,
                reasoning: model.reasoning,
                temperature: model.temperature,
                tool_call: model.tool_call,
                knowledge: model.knowledge,
                release_date: model.release_date,
                last_updated: model.last_updated,
                modalities: model.modalities,
                open_weights: model.open_weights,
                cost: model.cost,
                limit: model.limit,
              },
            });
          }
        }

        // Limit total models returned
        const limitedModels = allModels.slice(0, limit);

        // Group models back by provider
        const providerMap = new Map();

        for (const item of limitedModels) {
          if (!providerMap.has(item.providerId)) {
            providerMap.set(item.providerId, {
              id: item.providerId,
              name: item.providerName,
              api: item.providerApi,
              doc: item.providerDoc,
              models: [],
            });
          }
          providerMap.get(item.providerId).models.push(item.model);
        }

        const providers = Array.from(providerMap.values());

        return { providers, availableProviders: modelPricingProviders };
      } catch (error) {
        logger.error('Error reading model pricing data:', error);
        return { providers: [], availableProviders: modelPricingProviders };
      }
    }),
  quotaAlert: {
    get: workspaceProcedure
      .meta(
        buildAIGatewayOpenapi({
          method: 'GET',
          path: '/quota-alert',
          summary: 'Get quota alert',
        })
      )
      .input(
        z.object({
          gatewayId: z.string(),
        })
      )
      .output(
        z
          .object({
            id: z.string(),
            dailyQuota: z.number(),
            enabled: z.boolean(),
            notificationId: z.string().nullable(),
            lastAlertSentAt: z.date().nullable(),
            alertLevel80Sent: z.boolean(),
            alertLevel100Sent: z.boolean(),
            alertLevel150Sent: z.boolean(),
          })
          .nullable()
      )
      .query(async ({ input }) => {
        const { workspaceId, gatewayId } = input;

        const quotaAlert = await prisma.aIGatewayQuotaAlert.findFirst({
          where: {
            workspaceId,
            gatewayId,
          },
        });

        if (!quotaAlert) {
          return null;
        }

        return {
          id: quotaAlert.id,
          dailyQuota: Number(quotaAlert.dailyQuota),
          enabled: quotaAlert.enabled,
          notificationId: quotaAlert.notificationId,
          lastAlertSentAt: quotaAlert.lastAlertSentAt,
          alertLevel80Sent: quotaAlert.alertLevel80Sent,
          alertLevel100Sent: quotaAlert.alertLevel100Sent,
          alertLevel150Sent: quotaAlert.alertLevel150Sent,
        };
      }),

    upsert: workspaceWriteProcedure
      .meta(
        buildAIGatewayOpenapi({
          method: 'POST',
          path: '/quota-alert/upsert',
          summary: 'Upsert quota alert',
        })
      )
      .input(
        z.object({
          gatewayId: z.string(),
          dailyQuota: z.number().min(0),
          enabled: z.boolean(),
          notificationId: z.string().nullable(),
        })
      )
      .output(
        z.object({
          id: z.string(),
          dailyQuota: z.number(),
          enabled: z.boolean(),
          notificationId: z.string().nullable(),
        })
      )
      .mutation(async ({ input }) => {
        const { workspaceId, gatewayId, dailyQuota, enabled, notificationId } =
          input;

        const gateway = await prisma.aIGateway.findFirst({
          where: {
            id: gatewayId,
            workspaceId,
          },
          select: { id: true },
        });

        if (!gateway) {
          throw new TRPCError({
            code: 'NOT_FOUND',
            message: 'AI Gateway not found',
          });
        }

        if (notificationId) {
          const notification = await prisma.notification.findFirst({
            where: {
              id: notificationId,
              workspaceId,
            },
            select: { id: true },
          });

          if (!notification) {
            throw new TRPCError({
              code: 'BAD_REQUEST',
              message: 'Notification not found in this workspace',
            });
          }
        }

        const quotaAlert = await prisma.aIGatewayQuotaAlert.upsert({
          where: {
            workspaceId_gatewayId: {
              workspaceId,
              gatewayId,
            },
          },
          create: {
            workspaceId,
            gatewayId,
            dailyQuota,
            enabled,
            notificationId,
          },
          update: {
            dailyQuota,
            enabled,
            notificationId,
          },
        });

        // Clear cache after updating quota alert settings
        clearQuotaAlertCacheForGateway(workspaceId, gatewayId);

        return {
          id: quotaAlert.id,
          dailyQuota: Number(quotaAlert.dailyQuota),
          enabled: quotaAlert.enabled,
          notificationId: quotaAlert.notificationId,
        };
      }),

    delete: workspaceAdminProcedure
      .meta(
        buildAIGatewayOpenapi({
          method: 'DELETE',
          path: '/quota-alert/delete',
          summary: 'Delete quota alert',
        })
      )
      .input(
        z.object({
          gatewayId: z.string(),
        })
      )
      .output(z.boolean())
      .mutation(async ({ input }) => {
        const { workspaceId, gatewayId } = input;

        await prisma.aIGatewayQuotaAlert.deleteMany({
          where: {
            workspaceId,
            gatewayId,
          },
        });

        // Clear cache after deleting quota alert
        clearQuotaAlertCacheForGateway(workspaceId, gatewayId);

        return true;
      }),
  },
});

function buildAIGatewayOpenapi(meta: OpenApiMetaInfo): OpenApiMeta {
  return {
    openapi: {
      tags: [OPENAPI_TAG.AI],
      protect: true,
      ...meta,
      path: `/aiGateway${meta.path}`,
    },
  };
}
