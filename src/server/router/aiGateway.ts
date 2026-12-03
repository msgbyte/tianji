import { providerBaseUrls } from '../model/aiGateway/provider.js';
import { Router } from 'express';
import {
  buildOpenAIHandler,
  buildOpenRouterHeaders,
  buildOpenAIResponsesHandler,
  buildAnthropicHandler,
  buildOpenAIModelsHandler,
  buildAnthropicModelsHandler,
} from '../model/aiGateway.js';
import { geminiHandler } from '../model/aiGateway/gemini.js';
import { buildAIGatewayPassthroughHandler } from '../model/aiGateway/passthrough.js';

export const aiGatewayRouter = Router();
export const aiGatewayImageRouter = Router();

for (const action of ['generations', 'edits', 'variations'] as const) {
  aiGatewayImageRouter.post(
    `/:workspaceId/:gatewayId/openai/v1/images/${action}`,
    buildAIGatewayPassthroughHandler({
      path: `/v1/images/${action}`,
      provider: 'openai',
      baseUrl: providerBaseUrls.openai,
    })
  );
  aiGatewayImageRouter.post(
    `/:workspaceId/:gatewayId/custom/v1/images/${action}`,
    buildAIGatewayPassthroughHandler({ path: `/v1/images/${action}` })
  );
}

aiGatewayRouter.post(
  '/:workspaceId/:gatewayId/openrouter/api/alpha/decisions',
  buildAIGatewayPassthroughHandler({
    provider: 'openrouter',
    baseUrl: providerBaseUrls.openrouter,
    path: '/api/alpha/decisions',
    header: buildOpenRouterHeaders,
  })
);

aiGatewayRouter.post(
  '/:workspaceId/:gatewayId/custom/api/alpha/decisions',
  buildAIGatewayPassthroughHandler({ path: '/api/alpha/decisions' })
);

aiGatewayRouter.post(
  '/:workspaceId/:gatewayId/openai/v1/chat/completions',
  buildOpenAIHandler({
    modelProvider: 'openai',
  })
);

aiGatewayRouter.post(
  '/:workspaceId/:gatewayId/openai/v1/responses',
  buildOpenAIResponsesHandler({
    modelProvider: 'openai',
  })
);

aiGatewayRouter.post(
  '/:workspaceId/:gatewayId/deepseek/v1/chat/completions',
  buildOpenAIHandler({
    baseUrl: providerBaseUrls.deepseek,
    modelProvider: 'deepseek',
  })
);

aiGatewayRouter.post(
  '/:workspaceId/:gatewayId/anthropic/v1/chat/completions',
  buildOpenAIHandler({
    baseUrl: providerBaseUrls.anthropic,
    modelProvider: 'anthropic',
  })
);

aiGatewayRouter.post(
  '/:workspaceId/:gatewayId/openrouter/v1/chat/completions',
  buildOpenAIHandler({
    baseUrl: providerBaseUrls.openrouter,
    modelProvider: 'openrouter',
    header: buildOpenRouterHeaders,
  })
);

aiGatewayRouter.post(
  '/:workspaceId/:gatewayId/custom/v1/chat/completions',
  buildOpenAIHandler({
    isCustomRoute: true,
  })
);

aiGatewayRouter.post(
  '/:workspaceId/:gatewayId/custom/v1/responses',
  buildOpenAIResponsesHandler({
    isCustomRoute: true,
  })
);

//#region Anthropic Messages API format (/v1/messages)
aiGatewayRouter.post(
  '/:workspaceId/:gatewayId/anthropic/v1/messages',
  buildAnthropicHandler({
    baseUrl: providerBaseUrls.anthropic,
    modelProvider: 'anthropic',
  })
);

aiGatewayRouter.post(
  '/:workspaceId/:gatewayId/openrouter/v1/messages',
  buildAnthropicHandler({
    baseUrl: providerBaseUrls.openrouter,
    modelProvider: 'openrouter',
    header: buildOpenRouterHeaders,
  })
);

aiGatewayRouter.post(
  '/:workspaceId/:gatewayId/custom/v1/messages',
  buildAnthropicHandler({
    isCustomRoute: true,
  })
);
//#endregion

//#region Models list API (/v1/models)
aiGatewayRouter.get(
  '/:workspaceId/:gatewayId/openai/v1/models',
  buildOpenAIModelsHandler({})
);

aiGatewayRouter.get(
  '/:workspaceId/:gatewayId/deepseek/v1/models',
  buildOpenAIModelsHandler({
    modelProvider: 'deepseek',
    baseUrl: providerBaseUrls.deepseek,
  })
);

aiGatewayRouter.get(
  '/:workspaceId/:gatewayId/openrouter/v1/models',
  buildOpenAIModelsHandler({
    modelProvider: 'openrouter',
    baseUrl: providerBaseUrls.openrouter,
    header: buildOpenRouterHeaders,
  })
);

aiGatewayRouter.get(
  '/:workspaceId/:gatewayId/custom/v1/models',
  buildOpenAIModelsHandler({
    isCustomRoute: true,
  })
);

aiGatewayRouter.get(
  '/:workspaceId/:gatewayId/anthropic/v1/models',
  buildAnthropicModelsHandler({
    baseUrl: providerBaseUrls.anthropic,
  })
);
//#endregion

aiGatewayRouter.all(
  '/:workspaceId/:gatewayId/custom/:version/models/*',
  geminiHandler
);

//#region Alias should be remove in future
aiGatewayRouter.post(
  '/v1/:workspaceId/:gatewayId/openai/chat/completions',
  buildOpenAIHandler({
    modelProvider: 'openai',
  })
);

aiGatewayRouter.post(
  '/v1/:workspaceId/:gatewayId/deepseek/chat/completions',
  buildOpenAIHandler({
    baseUrl: providerBaseUrls.deepseek,
    modelProvider: 'deepseek',
  })
);

aiGatewayRouter.post(
  '/v1/:workspaceId/:gatewayId/anthropic/chat/completions',
  buildOpenAIHandler({
    baseUrl: providerBaseUrls.anthropic,
    modelProvider: 'anthropic',
  })
);

aiGatewayRouter.post(
  '/v1/:workspaceId/:gatewayId/openrouter/chat/completions',
  buildOpenAIHandler({
    baseUrl: providerBaseUrls.openrouter,
    modelProvider: 'openrouter',
    header: buildOpenRouterHeaders,
  })
);

aiGatewayRouter.post(
  '/v1/:workspaceId/:gatewayId/custom/chat/completions',
  buildOpenAIHandler({
    isCustomRoute: true,
  })
);

//#endregion
