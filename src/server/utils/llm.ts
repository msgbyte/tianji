import { Prisma } from '@prisma/client';
import axios, { AxiosError } from 'axios';

const contextWindows = await import('./model_prices_and_context_window.json', {
  with: { type: 'json' },
}).then((res) => res.default);

const contextWindowsV2 = await import(
  './model_prices_and_context_window_v2.json',
  {
    with: { type: 'json' },
  }
).then((res) => res.default);

/**
 * @deprecated please use v2
 */
export function getLLMCostDecimal(
  model: string,
  inputToken: number,
  outputToken: number
): Prisma.Decimal {
  const input = new Prisma.Decimal(inputToken);
  const output = new Prisma.Decimal(outputToken);

  const contextWindow = contextWindows[model as keyof typeof contextWindows];

  if (!contextWindow) {
    // if can not found this model in contextWindows, return -1 to indicate this model is not supported
    return new Prisma.Decimal(0);
  }

  if (
    'input_cost_per_token' in contextWindow &&
    'output_cost_per_token' in contextWindow
  ) {
    return input
      .mul(contextWindow.input_cost_per_token)
      .add(output.mul(contextWindow.output_cost_per_token));
  } else {
    return new Prisma.Decimal(0);
  }
}

export function regularInputTokens(
  total: number,
  includesCache: boolean,
  readAtCacheRate: number,
  writeAtCacheRate: number
) {
  return includesCache
    ? Math.max(0, total - readAtCacheRate - writeAtCacheRate)
    : total;
}

type TokenRates = {
  input?: number;
  output?: number;
  cache_read?: number;
  cache_write?: number;
};
type TierRates = TokenRates & { tier: { type: string; size: number } };

/**
 * Get LLM cost using v2 configuration with provider support
 * @param provider - The provider name (e.g., 'deepseek', 'xai', 'openai')
 * @param model - The model name (e.g., 'deepseek-chat', 'grok-3-mini-latest')
 * @param inputToken - Number of input tokens
 * @param outputToken - Number of output tokens
 * @returns Prisma.Decimal representing the total cost
 */
export function lookupLLMCostDecimalV2(
  provider: string,
  model: string,
  inputToken: number,
  outputToken: number,
  cacheReadInputToken?: number,
  cacheWriteInputToken?: number,
  inputTokenIncludesCache = false,
  contextTokens?: number
): Prisma.Decimal | null {
  const output = new Prisma.Decimal(outputToken);

  // Get provider data
  const providerData =
    contextWindowsV2[provider as keyof typeof contextWindowsV2];

  if (!providerData || !providerData.models) {
    return null;
  }

  // Get model data from provider
  const modelData = providerData.models[
    model as keyof typeof providerData.models
  ] as { cost?: TokenRates & { tiers?: TierRates[] } } | undefined;

  if (!modelData || !modelData.cost) {
    return null;
  }

  let cost: TokenRates = modelData.cost;
  if (contextTokens !== undefined && modelData.cost.tiers?.length) {
    let matched: TierRates | undefined;
    for (const rate of modelData.cost.tiers) {
      if (
        rate.tier.type === 'context' &&
        contextTokens > rate.tier.size &&
        (!matched || rate.tier.size > matched.tier.size)
      ) {
        matched = rate;
      }
    }
    if (matched) cost = { ...cost, ...matched };
  }

  if (typeof cost.input === 'number' && typeof cost.output === 'number') {
    const ordinaryInput = regularInputTokens(
      inputToken,
      inputTokenIncludesCache,
      typeof cost.cache_read === 'number' ? (cacheReadInputToken ?? 0) : 0,
      typeof cost.cache_write === 'number' ? (cacheWriteInputToken ?? 0) : 0
    );
    let totalCost = new Prisma.Decimal(ordinaryInput)
      .mul(cost.input)
      .div(1_000_000)
      .add(output.mul(cost.output).div(1_000_000));

    if (cacheReadInputToken && typeof cost.cache_read === 'number') {
      totalCost = totalCost.add(
        new Prisma.Decimal(cacheReadInputToken)
          .mul(cost.cache_read)
          .div(1_000_000)
      );
    }

    if (cacheWriteInputToken && typeof cost.cache_write === 'number') {
      totalCost = totalCost.add(
        new Prisma.Decimal(cacheWriteInputToken)
          .mul(cost.cache_write)
          .div(1_000_000)
      );
    }

    return totalCost;
  } else {
    return null;
  }
}

export function getLLMCostDecimalV2(
  ...args: Parameters<typeof lookupLLMCostDecimalV2>
) {
  return lookupLLMCostDecimalV2(...args) ?? new Prisma.Decimal(0);
}

/**
 * Get LLM context window using v2 configuration with provider support
 * @param modelName - The model name (e.g., 'deepseek-chat', 'grok-3-mini-latest')
 * @returns The context window in tokens
 */
export function getLLMContextWindow(modelName: string): number {
  let contextWindow = 0;

  for (const provider of Object.values(contextWindowsV2)) {
    if (contextWindow > 0) {
      break;
    }

    for (const model of Object.values(provider.models)) {
      if (model.id === modelName) {
        contextWindow = model.limit.context ?? 0;
        break;
      }
    }
  }

  return contextWindow;
}

export function getLLMCostDecimalWithCustomPrice(
  inputToken: number,
  outputToken: number,
  customInputPrice: Prisma.Decimal | null | undefined,
  customOutputPrice: Prisma.Decimal | null | undefined
): Prisma.Decimal {
  return (
    customInputPrice
      ? new Prisma.Decimal(customInputPrice).mul(inputToken).div(1_000_000)
      : new Prisma.Decimal(0)
  ).add(
    customOutputPrice
      ? new Prisma.Decimal(customOutputPrice).mul(outputToken).div(1_000_000)
      : new Prisma.Decimal(0)
  );
}

//#region open router
export interface OpenRouterPricing {
  prompt: string;
  completion: string;
  request: string;
  image: string;
  image_output: string;
  web_search: string;
  internal_reasoning: string;
  input_cache_read?: string;
  input_cache_write?: string;
  discount: number;
}

export interface OpenRouterArchitecture {
  tokenizer: string;
  instruct_type: string | null;
  modality: string;
  input_modalities: string[];
  output_modalities: string[];
}

export interface OpenRouterEndpoint {
  name: string;
  model_name: string;
  context_length: number;
  pricing: OpenRouterPricing;
  provider_name: string;
  tag: string;
  quantization: string | null;
  max_completion_tokens: number | null;
  max_prompt_tokens: number | null;
  supported_parameters: string[];
  status: number;
  uptime_last_30m: number | null;
  supports_implicit_caching: boolean;
}

export interface OpenRouterModelData {
  id: string;
  name: string;
  created: number;
  description: string;
  architecture: OpenRouterArchitecture;
  endpoints: OpenRouterEndpoint[];
}

export interface OpenRouterResponse {
  data: OpenRouterModelData;
}

const openRouterRequestCache = new Map<string, Promise<OpenRouterResponse>>();
function fetchOpenrouterEndpoints(model: string): Promise<OpenRouterResponse> {
  if (openRouterRequestCache.has(model)) {
    return openRouterRequestCache.get(model)!;
  }

  const promise = axios
    .get(`https://openrouter.ai/api/v1/models/${model}/endpoints`)
    .then((res) => {
      return res.data;
    })
    .catch((error: AxiosError) => {
      if (error.response?.status === 404) {
        const promise = Promise.resolve({
          data: {
            endpoints: [],
          },
        } as unknown as OpenRouterResponse);

        openRouterRequestCache.set(model, promise);

        return promise;
      }

      openRouterRequestCache.delete(model); // remove cache its fetch failed

      throw error;
    });
  openRouterRequestCache.set(model, promise);

  return promise;
}
async function lookupOpenRouterPricing(
  model: string,
  openrouterProviderName: string
) {
  const endpoints = await fetchOpenrouterEndpoints(model);

  const endpoint = endpoints.data.endpoints.find(
    (endpoint) => endpoint.provider_name === openrouterProviderName
  );

  return endpoint?.pricing;
}

export async function getOpenRouterPrice(
  ...args: Parameters<typeof lookupOpenRouterPricing>
) {
  const rates = await lookupOpenRouterPricing(...args);
  return {
    input: new Prisma.Decimal(rates?.prompt ?? 0),
    output: new Prisma.Decimal(rates?.completion ?? 0),
  };
}

export async function lookupOpenRouterCostDecimal(
  model: string,
  provider: string,
  inputTokens: number,
  outputTokens: number,
  cache?: { read: number; write: number; included: boolean }
) {
  const rates = await lookupOpenRouterPricing(model, provider);
  if (!rates) return null;
  const read = rates.input_cache_read != null ? (cache?.read ?? 0) : 0;
  const write = rates.input_cache_write != null ? (cache?.write ?? 0) : 0;
  return new Prisma.Decimal(rates.prompt)
    .mul(regularInputTokens(inputTokens, cache?.included ?? false, read, write))
    .add(new Prisma.Decimal(rates.completion).mul(outputTokens))
    .add(read ? new Prisma.Decimal(rates.input_cache_read!).mul(read) : 0)
    .add(write ? new Prisma.Decimal(rates.input_cache_write!).mul(write) : 0);
}

export async function getOpenRouterCostDecimal(
  ...args: Parameters<typeof lookupOpenRouterCostDecimal>
) {
  return (await lookupOpenRouterCostDecimal(...args)) ?? new Prisma.Decimal(0);
}
// endregion
