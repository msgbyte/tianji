import { Router, type Request, type RequestHandler } from 'express';
import { z } from 'zod';
import { prisma } from '../model/_client.js';
import {
  bindingInclude,
  businessAttemptRunner,
  resolveBusinessTiers,
} from '../model/aiModel.js';
import { openaiRequestSchema } from '../model/aiGateway.js';
import {
  AIRouterRuntimeError,
  buildAIRouterOpenAIChatHandler,
  resolveAIRouterAuthorizedUser,
} from '../model/aiRouter.js';

export const aiModelRouter = Router();

// Provider-specific routing extensions could override the workspace's explicit destinations.
const chatSchema = openaiRequestSchema
  .extend({
    stream_options: z
      .object({ include_usage: z.boolean().optional() })
      .optional(),
    max_completion_tokens: z.number().int().optional(),
    tools: z.array(z.unknown()).optional(),
    tool_choice: z.unknown().optional(),
    parallel_tool_calls: z.boolean().optional(),
    response_format: z.unknown().optional(),
    stop: z.union([z.string(), z.array(z.string())]).nullish(),
    seed: z.number().int().optional(),
    n: z.number().int().positive().optional(),
    user: z.string().optional(),
    logit_bias: z.record(z.string(), z.number()).nullish(),
    logprobs: z.boolean().optional(),
    top_logprobs: z.number().int().optional(),
    reasoning_effort: z.string().optional(),
  })
  .strict();

async function authenticate(req: Request) {
  const bearer = /^Bearer ([^\s]+)$/i.exec(req.headers.authorization ?? '');
  return resolveAIRouterAuthorizedUser(
    String(req.params.workspaceId),
    bearer?.[1] ?? ''
  );
}

const requireMember: RequestHandler = async (req, res, next) => {
  try {
    const authUser = await authenticate(req);
    res.locals.aiModelUserId = authUser.id;
    res.locals.aiModelApiKeyId = authUser.apiKeyId ?? null;
    res.locals.aiModelApiKeyPrefix = authUser.apiKeyPrefix ?? null;
    res.locals.aiModelApiKeyDescription = authUser.apiKeyDescription ?? null;
    next();
  } catch (error) {
    if (!(error instanceof AIRouterRuntimeError)) return next(error);
    res
      .status(error.statusCode)
      .json({ error: { type: error.type, message: error.message } });
  }
};

aiModelRouter.get(
  '/:workspaceId/v1/models',
  requireMember,
  async (req, res) => {
    const { workspaceId } = req.params;
    const bindings = await prisma.aIModel.findMany({
      where: { workspaceId, published: true },
      include: bindingInclude,
      orderBy: { modelId: 'asc' },
    });
    res.json({
      object: 'list',
      data: bindings
        .filter(
          (model) =>
            resolveBusinessTiers(model, res.locals.aiModelUserId).length
        )
        .map((model) => ({
          id: model.modelId,
          object: 'model',
          created: Math.floor(+model.createdAt / 1000),
          owned_by: workspaceId,
        })),
    });
  }
);

aiModelRouter.post(
  '/:workspaceId/v1/chat/completions',
  requireMember,
  async (req, res, next) => {
    const input = chatSchema.safeParse(req.body);
    if (!input.success) {
      res
        .status(400)
        .json({
          error: {
            type: 'invalid_request',
            message: input.error.issues[0].message,
          },
        });
      return;
    }
    const { workspaceId } = req.params;
    const modelId = input.data.model;
    const userId = String(res.locals.aiModelUserId);
    const binding = await prisma.aIModel.findUnique({
      where: { workspaceId_modelId: { workspaceId, modelId } },
      include: bindingInclude,
    });
    const tiers = binding?.published
      ? resolveBusinessTiers(binding, userId)
      : [];
    if (!binding || !tiers.length) {
      res
        .status(404)
        .json({
          error: { type: 'model_not_found', message: 'Model unavailable.' },
        });
      return;
    }
    const request = await prisma.aIModelRequest.create({
      data: {
        workspaceId,
        modelId,
        stream: input.data.stream === true,
      },
    });
    res.setHeader('X-Tianji-Request-Id', request.id);
    const chatReq = Object.create(req) as Request;
    chatReq.params = { workspaceId, routerId: '' };
    chatReq.body = input.data;
    await buildAIRouterOpenAIChatHandler({
      runAttempts: businessAttemptRunner(binding, tiers, userId, request, {
        apiKeyId: res.locals.aiModelApiKeyId ?? null,
        apiKeyPrefix: res.locals.aiModelApiKeyPrefix ?? null,
        apiKeyDescription: res.locals.aiModelApiKeyDescription ?? null,
      }),
    })(chatReq, res, next);
  }
);
