import {
  AIGatewayAuthError,
  getBoundGatewayBaseUrl,
  type GatewayProviderBinding,
} from './aiGateway/provider.js';
export { AIGatewayAuthError } from './aiGateway/provider.js';
import { CustomGatewayOpenAI, fetchAIGatewayUrl } from '../utils/aiGatewayUrl.js';
import { buildQueryWithCache } from '../cache/index.js';
import { prisma } from './_client.js';
import { type RequestHandler, type Request, type Response } from 'express';
import { calcMessagesToken, calcOpenAIToken } from '../model/openai.js';
import { z } from 'zod';
import OpenAI from 'openai';
import {
  type AIGateway,
  AIGatewayLogs,
  AIGatewayLogsStatus,
  Prisma,
} from '@prisma/client';
import {
  getLLMCostDecimalV2,
  lookupLLMCostDecimalV2,
  lookupOpenRouterCostDecimal,
  regularInputTokens,
} from '../utils/llm.js';
import { get } from 'lodash-es';
import { isApiKeyWorkspaceAuthorized } from '@tianji/shared';
import { getUserApiKeyPrefix, verifyUserApiKey } from '../model/user.js';
import { getWorkspaceUser } from './workspace.js';
import {
  trackAIGatewayHandler,
  trackAIGatewayWork,
} from './aiGateway/shutdown.js';
import { checkQuotaAlert } from './aiGateway/quotaAlert.js';
import {
  getBusinessChatTokens,
  reportedTokens,
} from './aiGateway/businessChatUsage.js';
import { getCloudflareChatImageRequest } from './aiGateway/cloudflareChatImages.js';
import {
  classifyAIGatewayStreamEvent,
  createDirectExpressAIGatewaySink,
  createSSETextEventParser,
  mergeAIGatewayStreamEventSignals,
  type AIGatewayProtocol,
  type AIGatewayResponseSink,
  type AIGatewayStreamEventSignals,
} from './aiGateway/streamSink.js';
import { logger } from '../utils/logger.js';
import {
  promAIGatewayCostCounter,
  promAIGatewayRequestCounter,
} from '../utils/prometheus/client.js';

export const AI_GATEWAY_STREAM_HEARTBEAT = '\n\n';
export const AI_GATEWAY_STREAM_PING_INTERVAL_MS = 25_000;

export function buildAIGatewayForwardHeaders(
  req: Pick<Request, 'headers'> & Partial<Pick<Request, 'get'>>
): Record<string, string> {
  const sessionId =
    req.get?.('x-session-id') ?? req.headers['x-session-id'] ?? undefined;

  return sessionId ? { 'x-session-id': String(sessionId) } : {};
}

export function buildOpenRouterHeaders(req: Request) {
  const referer =
    req.get?.('HTTP-Referer') ?? req.headers['http-referer'] ?? undefined;
  const title = req.get?.('X-Title') ?? req.headers['x-title'] ?? undefined;

  return {
    'HTTP-Referer': referer ? String(referer) : 'https://tianji.dev/',
    'X-Title': title ? String(title) : 'Tianji',
    ...buildAIGatewayForwardHeaders(req),
  };
}

type AIGatewayStreamResponse = Pick<Response, 'write'> &
  Partial<Pick<Response, 'on' | 'off'>> & {
    flush?: () => void;
    writableEnded?: boolean;
    destroyed?: boolean;
    writableNeedDrain?: boolean;
  };

const streamKeepAlives = new WeakMap<AIGatewayStreamResponse, () => void>();

export function setAIGatewayStreamHeaders(res: Response) {
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders?.();
}

export function startAIGatewayStreamKeepAlive(
  res: AIGatewayStreamResponse,
  options: {
    intervalMs?: number;
    writeInitial?: boolean;
    canWrite?: () => boolean;
  } = {}
) {
  const existingStop = streamKeepAlives.get(res);
  if (existingStop) {
    return existingStop;
  }

  const intervalMs = options.intervalMs ?? AI_GATEWAY_STREAM_PING_INTERVAL_MS;
  let stopped = false;
  let timer: ReturnType<typeof setInterval> | undefined;

  const stop = () => {
    if (stopped) {
      return;
    }
    stopped = true;
    clearInterval(timer);
    res.off?.('finish', stop);
    res.off?.('close', stop);
    res.off?.('error', stop);
    streamKeepAlives.delete(res);
  };

  const ping = () => {
    if (stopped) {
      return;
    }
    if (res.writableEnded || res.destroyed) {
      stop();
      return;
    }
    try {
      if (res.writableNeedDrain || options.canWrite?.() === false) {
        return;
      }
      // A false return means accepted with backpressure, not a failed write.
      res.write(AI_GATEWAY_STREAM_HEARTBEAT);
      res.flush?.();
    } catch {
      stop();
    }
  };

  streamKeepAlives.set(res, stop);
  res.on?.('finish', stop);
  res.on?.('close', stop);
  res.on?.('error', stop);

  if (res.writableEnded || res.destroyed) {
    stop();
  } else if (options.writeInitial) {
    ping();
  }

  if (!stopped) {
    timer = setInterval(ping, intervalMs);
    timer.unref?.();
  }

  return stop;
}

function getAIGatewayOpenAIStreamErrorPayload(error: unknown) {
  return {
    error: {
      message: error instanceof Error ? error.message : 'Unknown error',
      type: 'server_error',
    },
  };
}

export function writeAIGatewayStreamError(res: Response, error: unknown) {
  if (res.writableEnded || res.destroyed) {
    return;
  }

  res.write(
    `data: ${JSON.stringify(getAIGatewayOpenAIStreamErrorPayload(error))}\n\n`
  );
  res.write('data: [DONE]\n\n');
  res.end();
}

function getAIGatewayAnthropicStreamErrorPayload(error: unknown) {
  return {
    type: 'error',
    error: {
      type: 'server_error',
      message: error instanceof Error ? error.message : 'Unknown error',
    },
  };
}

export function writeAIGatewayAnthropicStreamError(
  res: Response,
  error: unknown
) {
  if (res.writableEnded || res.destroyed) {
    return;
  }

  res.write('event: error\n');
  res.write(
    `data: ${JSON.stringify(getAIGatewayAnthropicStreamErrorPayload(error))}\n\n`
  );
  res.end();
}

export const { get: getGatewayInfoCache, del: clearGatewayInfoCache } =
  buildQueryWithCache(
    'aiGatewayInfoWithProvider',
    async (workspaceId: string, gatewayId: string) => {
      const gatewayInfo = await prisma.aIGateway.findUnique({
        include: { providerConnection: { select: { provider: true } } },
        where: {
          workspaceId,
          id: gatewayId,
        },
      });

      return gatewayInfo;
    }
  );

export function calcAIGatewayTpot(args: {
  stream: boolean;
  status: AIGatewayLogsStatus;
  duration: number;
  ttft: number;
  outputToken: number;
}) {
  if (!args.stream || args.status !== AIGatewayLogsStatus.Success) {
    return -1;
  }

  if (args.ttft < 0 || args.outputToken <= 1 || args.duration < args.ttft) {
    return -1;
  }

  return Math.max(
    1,
    Math.round((args.duration - args.ttft) / (args.outputToken - 1))
  );
}

const AI_GATEWAY_STOP_FINISH_REASONS = new Set([
  'stop',
  'end_turn',
  'stop_sequence',
]);

const AI_GATEWAY_LENGTH_FINISH_REASONS = new Set([
  'length',
  'max_tokens',
  'max_output_tokens',
  'model_context_window_exceeded',
]);

const AI_GATEWAY_CONTENT_FILTER_FINISH_REASONS = new Set([
  'content_filter',
  'refusal',
  'safety',
  'recitation',
  'blocklist',
  'prohibited_content',
  'spii',
  'image_safety',
  'image_prohibited_content',
  'image_recitation',
  'language',
  'model_armor',
]);

const AI_GATEWAY_TOOL_CALL_FINISH_REASONS = new Set([
  'tool_calls',
  'tool_use',
  'function_call',
]);

const OPENAI_RESPONSES_TOOL_CALL_TYPES = new Set([
  'function_call',
  'custom_tool_call',
  'computer_call',
  'local_shell_call',
]);

export function normalizeAIGatewayFinishReason(
  reason: unknown
): string | null {
  if (typeof reason !== 'string') {
    return null;
  }

  const normalized = reason.trim().toLowerCase();
  if (
    !normalized ||
    normalized === 'finish_reason_unspecified' ||
    normalized === 'unspecified'
  ) {
    return null;
  }

  if (AI_GATEWAY_STOP_FINISH_REASONS.has(normalized)) {
    return 'stop';
  }

  if (AI_GATEWAY_LENGTH_FINISH_REASONS.has(normalized)) {
    return 'length';
  }

  if (AI_GATEWAY_CONTENT_FILTER_FINISH_REASONS.has(normalized)) {
    return 'content_filter';
  }

  if (AI_GATEWAY_TOOL_CALL_FINISH_REASONS.has(normalized)) {
    return 'tool_calls';
  }

  return normalized;
}

export function getOpenAIResponsesFinishReason(
  response: any,
  options?: { terminalEventType?: string; error?: unknown }
): string | null {
  if (!isRecord(response)) {
    return null;
  }

  const incompleteReason = normalizeAIGatewayFinishReason(
    (response.incomplete_details as Record<string, unknown> | undefined)?.reason
  );
  if (incompleteReason) {
    return incompleteReason;
  }

  const directFinishReason = normalizeAIGatewayFinishReason(
    response.finish_reason
  );
  if (directFinishReason) {
    return directFinishReason;
  }

  if (
    response.status === 'incomplete' &&
    isRecord(options?.error) &&
    typeof options.error.reason === 'string'
  ) {
    const errorReason = normalizeAIGatewayFinishReason(options.error.reason);
    if (errorReason) {
      return errorReason;
    }
  }

  const responseStatus =
    typeof response.status === 'string' ? response.status : undefined;
  const isCompleted =
    responseStatus === 'completed' ||
    (!responseStatus &&
      (options?.terminalEventType === 'response.completed' ||
        options?.terminalEventType === 'response.done'));

  if (isCompleted) {
    const output = Array.isArray(response.output) ? response.output : [];
    const hasToolCall = output.some(
      (item: any) =>
        typeof item?.type === 'string' &&
        OPENAI_RESPONSES_TOOL_CALL_TYPES.has(item.type)
    );
    return hasToolCall ? 'tool_calls' : 'stop';
  }

  return null;
}

type CustomModelPriceValue =
  | Prisma.Decimal
  | number
  | string
  | null
  | undefined;

type CustomModelPriceConfig = Record<string, unknown>;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function toDecimal(value: unknown): Prisma.Decimal | null {
  if (value === null || value === undefined || value === '') {
    return null;
  }

  try {
    return new Prisma.Decimal(value as any);
  } catch {
    return null;
  }
}

function toNumber(value: unknown): number | null {
  if (value === null || value === undefined || value === '') {
    return null;
  }

  const num = Number(value);
  return Number.isFinite(num) ? num : null;
}

function getTierBoundary(
  price: CustomModelPriceConfig,
  keys: string[]
): number | null {
  for (const key of keys) {
    if (key in price) {
      return toNumber(price[key]);
    }
  }

  return null;
}

function isMatchingPriceTier(
  price: CustomModelPriceConfig,
  inputToken: number
) {
  const min =
    getTierBoundary(price, [
      'inputTokenMin',
      'inputTokenStart',
      'minInputToken',
    ]) ?? 0;
  const max = getTierBoundary(price, [
    'inputTokenMax',
    'inputTokenEnd',
    'maxInputToken',
  ]);

  return inputToken >= min && (max === null || inputToken <= max);
}

function resolveStrategyPrice(
  customModelStrategy: unknown,
  inputToken: number
): CustomModelPriceConfig | null {
  if (!isRecord(customModelStrategy)) {
    return null;
  }

  const price = customModelStrategy.price;

  if (Array.isArray(price)) {
    return (
      price.find(
        (item): item is CustomModelPriceConfig =>
          isRecord(item) && isMatchingPriceTier(item, inputToken)
      ) ?? null
    );
  }

  return isRecord(price) ? price : null;
}

function calcPriceFromConfig(args: {
  inputToken: number;
  outputToken: number;
  inputTokenIncludesCache?: boolean;
  cacheReadInputToken?: number;
  cacheWriteInputToken?: number;
  price: CustomModelPriceConfig;
}): Prisma.Decimal | null {
  const inputPrice = toDecimal(args.price.input);
  const outputPrice = toDecimal(args.price.output);
  const cacheReadPrice = toDecimal(
    args.price.cacheRead ?? args.price.cache_read
  );
  const cacheWritePrice = toDecimal(
    args.price.cacheWrite ?? args.price.cache_write
  );

  if (!inputPrice && !outputPrice && !cacheReadPrice && !cacheWritePrice) {
    return null;
  }

  return new Prisma.Decimal(0)
    .add(
      inputPrice
        ? inputPrice
            .mul(
              regularInputTokens(
                Math.max(0, args.inputToken),
                args.inputTokenIncludesCache ?? false,
                cacheReadPrice ? args.cacheReadInputToken ?? 0 : 0,
                cacheWritePrice ? args.cacheWriteInputToken ?? 0 : 0
              )
            )
            .div(1_000_000)
        : 0
    )
    .add(outputPrice ? outputPrice.mul(args.outputToken).div(1_000_000) : 0)
    .add(
      cacheReadPrice
        ? cacheReadPrice.mul(args.cacheReadInputToken ?? 0).div(1_000_000)
        : 0
    )
    .add(
      cacheWritePrice
        ? cacheWritePrice.mul(args.cacheWriteInputToken ?? 0).div(1_000_000)
        : 0
    );
}

export function calcAIGatewayCustomModelPrice(args: {
  inputToken: number;
  outputToken: number;
  /** Tier selection uses the full prompt even when it includes discounted cache tokens. */
  inputTokenIncludesCache?: boolean;
  cacheReadInputToken?: number;
  cacheWriteInputToken?: number;
  customModelStrategy?: unknown;
  customModelInputPrice?: CustomModelPriceValue;
  customModelOutputPrice?: CustomModelPriceValue;
}): Prisma.Decimal | null {
  const strategyPrice = resolveStrategyPrice(
    args.customModelStrategy,
    args.inputToken
  );
  const strategyCost = strategyPrice
    ? calcPriceFromConfig({
        ...args,
        price: strategyPrice,
      })
    : null;

  if (strategyCost) {
    return strategyCost;
  }

  return calcPriceFromConfig({
    ...args,
    price: {
      input: args.customModelInputPrice,
      output: args.customModelOutputPrice,
    },
  });
}

export const openaiRequestSchema = z
  .object({
    model: z.string(),
    messages: z.array(z.any()).nonempty(),
    temperature: z.number().optional(),
    top_p: z.number().optional(),
    max_tokens: z.number().int().optional(),
    stream: z.boolean().optional(),
    presence_penalty: z.number().optional(),
    frequency_penalty: z.number().optional(),
  })
  .passthrough();

export const openaiResponsesRequestSchema = z
  .object({
    model: z.string(),
    input: z.any(),
    stream: z.boolean().optional(),
  })
  .passthrough();

function readUsageNumber(...values: unknown[]): number {
  for (const value of values) {
    if (value === null || value === undefined || value === '') {
      continue;
    }

    const num = Number(value);
    if (Number.isFinite(num)) {
      return num;
    }
  }

  return 0;
}

export function getAIGatewayUsage(usage: any) {
  return {
    inputToken: readUsageNumber(usage?.input_tokens, usage?.prompt_tokens),
    outputToken: readUsageNumber(
      usage?.output_tokens,
      usage?.completion_tokens
    ),
    cacheReadInputToken: readUsageNumber(
      usage?.cache_read_input_tokens,
      usage?.input_tokens_details?.cached_tokens,
      usage?.input_token_details?.cached_tokens,
      usage?.prompt_tokens_details?.cached_tokens
    ),
    cacheWriteInputToken: readUsageNumber(
      usage?.cache_creation_input_tokens,
      usage?.cache_write_input_tokens,
      usage?.input_tokens_details?.cache_creation_tokens,
      usage?.input_tokens_details?.cache_write_tokens,
      usage?.input_token_details?.cache_creation_tokens,
      usage?.input_token_details?.cache_write_tokens,
      usage?.prompt_tokens_details?.cache_creation_tokens,
      usage?.prompt_tokens_details?.cache_write_tokens
    ),
  };
}

export function mergeAIGatewayStreamUsage(
  currentUsage: ReturnType<typeof getAIGatewayUsage>,
  usage: any
) {
  const nextUsage = getAIGatewayUsage(usage);

  return {
    inputToken: nextUsage.inputToken || currentUsage.inputToken,
    outputToken: nextUsage.outputToken || currentUsage.outputToken,
    cacheReadInputToken:
      nextUsage.cacheReadInputToken || currentUsage.cacheReadInputToken,
    cacheWriteInputToken:
      nextUsage.cacheWriteInputToken || currentUsage.cacheWriteInputToken,
  };
}

export function getOpenAIResponsesUsage(response: any) {
  return getAIGatewayUsage(response?.usage);
}

export function getOpenAIResponsesOutputText(response: any): string {
  if (typeof response?.output_text === 'string') {
    return response.output_text;
  }

  const output = Array.isArray(response?.output) ? response.output : [];
  return output
    .flatMap((item: any) => (Array.isArray(item?.content) ? item.content : []))
    .map((content: any) => {
      if (typeof content?.text === 'string') {
        return content.text;
      }

      if (typeof content?.text?.value === 'string') {
        return content.text.value;
      }

      return '';
    })
    .join('');
}

export function getOpenAIResponsesStreamDelta(event: any): string {
  if (
    event?.type === 'response.output_text.delta' &&
    typeof event.delta === 'string'
  ) {
    return event.delta;
  }

  return '';
}

export function getOpenAIResponsesTerminalResponse(event: any) {
  if (
    [
      'response.completed',
      'response.done',
      'response.failed',
      'response.incomplete',
    ].includes(event?.type) &&
    event.response
  ) {
    return event.response;
  }

  return undefined;
}

function stringifyResponseInput(input: unknown): string {
  return typeof input === 'string' ? input : JSON.stringify(input);
}

export async function finishOpenAIResponsesGatewayLog(args: {
  log: Pick<AIGatewayLogs, 'id' | 'requestPayload'>;
  workspaceId: string;
  gatewayId: string;
  modelName: string;
  input: unknown;
  startedAt: number;
  ttft: number;
  outputContent?: string;
  response?: any;
  error?: unknown;
  modelProvider?: string;
  customModelStrategy?: unknown;
  customModelInputPrice?: CustomModelPriceValue;
  customModelOutputPrice?: CustomModelPriceValue;
}) {
  const duration = Date.now() - args.startedAt;

  if (args.error !== undefined) {
    const finishReason = getOpenAIResponsesFinishReason(args.response, {
      error: args.error,
    });
    await updateAIGatewayLog(args.log, {
      status: AIGatewayLogsStatus.Failed,
      finishReason,
      duration,
      responsePayload: {
        content:
          getOpenAIResponsesOutputText(args.response) ||
          args.outputContent ||
          '',
        ...(args.response && { response: args.response }),
        error:
          typeof args.error === 'object' &&
          args.error !== null &&
          !(args.error instanceof Error)
            ? (args.error as Prisma.InputJsonObject)
            : String(args.error),
      },
    });
    return;
  }

  const outputContent =
    getOpenAIResponsesOutputText(args.response) || args.outputContent || '';
  const finishReason = getOpenAIResponsesFinishReason(args.response, {
    terminalEventType: 'response.completed',
  });
  const usage = getOpenAIResponsesUsage(args.response);
  const [inputToken, outputToken] = await Promise.all([
    usage.inputToken ||
      calcOpenAIToken(stringifyResponseInput(args.input), args.modelName),
    usage.outputToken || calcOpenAIToken(outputContent, args.modelName),
  ]);
  const modelProvider = args.modelProvider ?? 'openai';
  const customPrice =
    modelProvider === 'custom'
      ? calcAIGatewayCustomModelPrice({
          inputToken,
          outputToken,
          cacheReadInputToken: usage.cacheReadInputToken,
          cacheWriteInputToken: usage.cacheWriteInputToken,
          customModelStrategy: args.customModelStrategy,
          customModelInputPrice: args.customModelInputPrice,
          customModelOutputPrice: args.customModelOutputPrice,
        })
      : null;
  const responseCost = get(args.response, ['usage', 'cost']);
  const price =
    responseCost !== undefined
      ? new Prisma.Decimal(responseCost)
      : (customPrice ??
        getLLMCostDecimalV2(
          modelProvider,
          args.modelName,
          inputToken,
          outputToken,
          usage.cacheReadInputToken,
          usage.cacheWriteInputToken
        ));

  await updateAIGatewayLog(args.log, {
    status: AIGatewayLogsStatus.Success,
    finishReason,
    modelName: args.response?.model ?? args.modelName,
    inputToken,
    outputToken,
    cacheReadInputToken: usage.cacheReadInputToken,
    cacheWriteInputToken: usage.cacheWriteInputToken,
    duration,
    ttft: args.ttft,
    tpot: calcAIGatewayTpot({
      stream: true,
      status: AIGatewayLogsStatus.Success,
      duration,
      ttft: args.ttft,
      outputToken,
    }),
    price,
    responsePayload: {
      content: outputContent,
      response: args.response ?? {},
    },
  });

  await checkQuotaAlert(args.workspaceId, args.gatewayId, Number(price)).catch(
    (error) => {
      logger.error('Error checking quota alert:', error);
    }
  );
}

export type { AIGatewayProtocol, AIGatewayResponseSink };

export interface AIGatewayAttemptFailure {
  statusCode?: number;
  errorType: 'network' | 'timeout' | 'upstream' | 'unknown';
  message: string;
  responseBody?: unknown;
}

export interface AIGatewayAttemptResult {
  ok: boolean;
  committed: boolean;
  logId?: string;
  gatewayId: string;
  statusCode?: number;
  failure?: AIGatewayAttemptFailure;
}

export interface AIGatewayAttemptRuntimeOptions {
  workspaceId: string;
  gatewayId: string;
  payloadOverride?: Record<string, unknown>;
  deferErrorResponse?: boolean;
  timeoutMs?: number;
}

export type AIGatewayLogCreatedCallback = (log: AIGatewayLogs) => void;

export interface AIGatewayLogAwareRequest extends Request {
  __onAIGatewayLogCreated?: AIGatewayLogCreatedCallback;
  __aiGatewayLogPromise?: Promise<AIGatewayLogs>;
}

export interface BusinessChatAttempt {
  gateway: AIGateway &
    Required<Pick<GatewayProviderBinding, 'providerConnection'>>;
  userId: string;
  apiKeyId?: string | null;
  apiKeyPrefix?: string | null;
  apiKeyDescription?: string | null;
  recordUsage: (data: {
    actualModel?: string;
    price?: Prisma.Decimal | null;
    priceSource?: 'receipt' | 'estimate' | null;
    inputToken?: number;
    outputToken?: number;
  }) => Promise<void>;
}

export interface OpenaiHandlerOptions {
  businessAttempt?: BusinessChatAttempt;
  baseUrl?: string;
  modelProvider?: string;
  modelPriceName?: (model: string) => string;
  isCustomRoute?: boolean;
  header?: (req: Request) => Record<string, string>;
}

const directExpressStreamTransport = {
  setStreamHeaders: setAIGatewayStreamHeaders,
  startStreamKeepAlive: startAIGatewayStreamKeepAlive,
  writeOpenAIStreamError: writeAIGatewayStreamError,
  writeAnthropicStreamError: writeAIGatewayAnthropicStreamError,
};

export function isAIGatewayAuthError(
  error: unknown
): error is AIGatewayAuthError {
  return (
    error instanceof AIGatewayAuthError ||
    Boolean(
      error &&
        typeof error === 'object' &&
        (error as { isGatewayAuthError?: unknown }).isGatewayAuthError === true
    )
  );
}

export function isAIGatewayUserAllowed(
  gateway:
    | { allowedUserIds?: readonly string[] | null }
    | null
    | undefined,
  userId: string
): boolean {
  const allowedUserIds = gateway?.allowedUserIds;
  if (!allowedUserIds || allowedUserIds.length === 0) {
    return true;
  }

  return allowedUserIds.includes(userId);
}

export async function resolveAIGatewayModelApiKey(args: {
  workspaceId: string;
  gatewayId: string;
  requestApiKey: string;
  provider: string;
}) {
  if (!args.requestApiKey) {
    throw new AIGatewayAuthError(401, 'API key is required.');
  }
  const gatewayInfo = await getGatewayInfoCache(
    args.workspaceId,
    args.gatewayId
  );
  if (!gatewayInfo || gatewayInfo.workspaceId !== args.workspaceId) {
    throw new AIGatewayAuthError(404, 'Gateway not found.');
  }
  let modelApiKey = args.requestApiKey;
  let userId: string | null = null;
  let apiKeyId: string | null = null;
  let apiKeyPrefix: string | null = null;
  let apiKeyDescription: string | null = null;
  let boundBaseUrl: string | undefined;
  const hasAllowedUsers = (gatewayInfo.allowedUserIds?.length ?? 0) > 0;

  if (gatewayInfo?.modelApiKey) {
    let user: Awaited<ReturnType<typeof verifyUserApiKey>>;
    try {
      user = await verifyUserApiKey(args.requestApiKey);
    } catch (error) {
      const status = (error as { status?: unknown })?.status;
      if (typeof status === 'number' && status >= 400 && status < 500) {
        const message =
          error instanceof Error ? error.message : 'Invalid API key.';
        throw new AIGatewayAuthError(status, message);
      }
      throw error;
    }
    if (
      !isApiKeyWorkspaceAuthorized(args.workspaceId, user) ||
      !(await getWorkspaceUser(args.workspaceId, user.id))
    ) {
      throw new AIGatewayAuthError(403, 'Workspace access denied.');
    }
    if (!isAIGatewayUserAllowed(gatewayInfo, user.id)) {
      throw new AIGatewayAuthError(403, 'Gateway access denied.');
    }
    userId = user.id;
    apiKeyId = user.apiKeyId ?? null;
    apiKeyPrefix = user.apiKeyPrefix ?? null;
    apiKeyDescription = user.apiKeyDescription ?? null;
    boundBaseUrl = getBoundGatewayBaseUrl(gatewayInfo, args.provider);
    modelApiKey = gatewayInfo.modelApiKey;
  } else if (hasAllowedUsers) {
    throw new AIGatewayAuthError(403, 'Gateway access denied.');
  } else {
    const trimmedKey = args.requestApiKey.trim();
    if (trimmedKey) {
      const maskedPrefix = getUserApiKeyPrefix(trimmedKey);
      apiKeyId = maskedPrefix;
      apiKeyPrefix = maskedPrefix;
    }
  }

  return {
    gatewayInfo,
    modelApiKey,
    boundBaseUrl,
    userId,
    apiKeyId,
    apiKeyPrefix,
    apiKeyDescription,
  };
}

export async function createAIGatewayPendingLog(args: {
  workspaceId: string;
  gatewayId: string;
  modelName: string;
  modelProvider: string;
  stream: boolean | undefined;
  requestPayload: unknown;
  userId: string | null;
  apiKeyId?: string | null;
  apiKeyPrefix?: string | null;
  apiKeyDescription?: string | null;
}): Promise<AIGatewayLogs> {
  // Read the current policy for every request, including messages on an open WebSocket.
  const gateway = await prisma.aIGateway.findUnique({
    where: { workspaceId: args.workspaceId, id: args.gatewayId },
    select: { zeroDataRetention: true },
  });
  if (!gateway) throw new Error('Gateway not found.');

  return prisma.aIGatewayLogs.create({
    data: {
      workspaceId: args.workspaceId,
      gatewayId: args.gatewayId,
      modelName: args.modelName,
      modelProvider: args.modelProvider,
      stream: args.stream,
      inputToken: 0,
      outputToken: 0,
      cacheReadInputToken: 0,
      cacheWriteInputToken: 0,
      duration: 0,
      ttft: 0,
      tpot: -1,
      requestPayload: gateway.zeroDataRetention
        ? Prisma.JsonNull
        : (args.requestPayload as Prisma.InputJsonValue),
      responsePayload: gateway.zeroDataRetention ? Prisma.JsonNull : {},
      userId: args.userId,
      apiKeyId: args.apiKeyId ?? null,
      apiKeyPrefix: args.apiKeyPrefix ?? null,
      apiKeyDescription: args.apiKeyDescription ?? null,
      status: AIGatewayLogsStatus.Pending,
    },
  });
}

export async function updateAIGatewayLog(
  log: Pick<AIGatewayLogs, 'id' | 'requestPayload'>,
  data: Omit<Prisma.AIGatewayLogsUpdateInput, 'requestPayload'>
) {
  // A JSON null request body records the retention policy at request start.
  if (log.requestPayload === null) {
    data.responsePayload = Prisma.JsonNull;
    // Custom providers can return free text in place of a finish reason.
    if (
      !['stop', 'length', 'content_filter', 'tool_calls'].includes(
        String(data.finishReason)
      )
    ) {
      data.finishReason = null;
    }
  }
  const updated = await prisma.aIGatewayLogs.update({
    where: { id: log.id },
    data,
  });
  if (data.price !== undefined) {
    const cost = Number(updated.price);
    if (Number.isFinite(cost) && cost >= 0) {
      promAIGatewayCostCounter.inc({ gatewayId: updated.gatewayId }, cost);
    }
  }
  return updated;
}

export function getAIGatewayErrorStatusCode(error: unknown): number {
  const status = get(error, 'status', 500);

  return typeof status === 'number' ? status : 500;
}

export function notifyAIGatewayLogCreated(req: Request, log: AIGatewayLogs) {
  const callback = (req as AIGatewayLogAwareRequest).__onAIGatewayLogCreated;

  if (!callback) {
    return;
  }

  try {
    callback(log);
  } catch (error) {
    logger.warn('[ai-gateway] log-created callback failed', error);
  }
}

export function trackAIGatewayPendingLog(
  req: Request,
  logPromise: Promise<AIGatewayLogs>
): Promise<AIGatewayLogs> {
  const trackedLogPromise = logPromise.then((log) => {
    notifyAIGatewayLogCreated(req, log);
    return log;
  });

  (req as AIGatewayLogAwareRequest).__aiGatewayLogPromise = trackedLogPromise;
  // The finalizer observes this error after the upstream response ends.
  void trackedLogPromise.catch(() => {});
  return trackedLogPromise;
}

function finalizeAIGatewayLog(update: () => Promise<void>) {
  void trackAIGatewayWork(update()).catch((error) => {
    logger.error('[AI Gateway] Failed to finalize gateway log', error);
  });
}

function providerReceipt(value: unknown): Prisma.Decimal | null {
  if (typeof value !== 'number' && (typeof value !== 'string' || !value.trim()))
    return null;
  try {
    const price = new Prisma.Decimal(value);
    return price.isFinite() && price.gte(0) ? price : null;
  } catch {
    return null;
  }
}

export async function executeOpenAIChatGatewayAttempt(
  req: Request,
  options: OpenaiHandlerOptions,
  sink: AIGatewayResponseSink
): Promise<void> {
  const payload = openaiRequestSchema.parse(req.body);
  const { messages, stream } = payload;
  const { workspaceId, gatewayId } = z
    .object({
      workspaceId: z.string(),
      gatewayId: z.string(),
    })
    .parse(req.params);
  const apiKey = (req.headers.authorization ?? '').replace('Bearer ', '');
  const business = options.businessAttempt;
  if (
    business &&
    (!business.gateway.modelApiKey ||
      business.gateway.id !== gatewayId ||
      business.gateway.workspaceId !== workspaceId ||
      !isAIGatewayUserAllowed(business.gateway, business.userId))
  ) {
    throw new AIGatewayAuthError(403, 'Gateway access denied.');
  }
  const modelProvider =
    options.modelProvider ?? (options.isCustomRoute ? 'custom' : 'openai');
  const {
    gatewayInfo,
    modelApiKey,
    userId,
    apiKeyId,
    apiKeyPrefix,
    apiKeyDescription,
    boundBaseUrl,
  } = business
    ? {
        gatewayInfo: business.gateway,
        boundBaseUrl: getBoundGatewayBaseUrl(business.gateway, modelProvider),
        modelApiKey: business.gateway.modelApiKey!,
        userId: business.userId,
        apiKeyId: business.apiKeyId ?? null,
        apiKeyPrefix: business.apiKeyPrefix ?? null,
        apiKeyDescription: business.apiKeyDescription ?? null,
      }
    : await resolveAIGatewayModelApiKey({
        workspaceId,
        gatewayId,
        requestApiKey: apiKey,
        provider: modelProvider,
      });

  // Use custom settings from gateway if available
  const customBaseUrl = options.isCustomRoute && gatewayInfo?.customModelBaseUrl;
  const baseUrl = boundBaseUrl || customBaseUrl || options.baseUrl;
  const modelName =
    options.isCustomRoute && gatewayInfo?.customModelName
      ? gatewayInfo?.customModelName
      : payload.model;

  const start = Date.now();

  const logP = trackAIGatewayPendingLog(
    req,
    createAIGatewayPendingLog({
      workspaceId,
      gatewayId,
      modelName,
      modelProvider,
      stream,
      requestPayload: payload,
      userId,
      apiKeyId,
      apiKeyPrefix,
      apiKeyDescription,
    })
  );

  let imageRequest: ReturnType<typeof getCloudflareChatImageRequest>;
  let imageController: AbortController | undefined;
  let detachImageDisconnect: (() => void) | undefined;
  let imagesPrepared = false;
  let partialUsage: OpenAI.Completions.CompletionUsage | undefined;
  let partialModel: string | undefined;
  const abortImages = () => imageController?.abort(sink.signal?.reason);
  try {
    const Client = boundBaseUrl || customBaseUrl ? CustomGatewayOpenAI : OpenAI;
    const openai = new Client({
      apiKey: modelApiKey,
      ...(business && { maxRetries: 0 }),
      baseURL: baseUrl,
      defaultHeaders: {
        ...options.header?.(req),
        ...buildAIGatewayForwardHeaders(req),
      },
    });
    const modelPriceName = options.modelPriceName
      ? options.modelPriceName(modelName)
      : modelName;

    async function settleChatUsage(
      actualModel: string,
      openrouterProvider: string,
      rawUsage: OpenAI.Completions.CompletionUsage | undefined,
      choices: unknown,
      primaryContent: unknown
    ) {
      // Legacy chat only needs pricing after its log exists.
      if (!business) await logP;
      const usage = rawUsage as
        | (OpenAI.Completions.CompletionUsage & Record<string, unknown>)
        | undefined;
      const responseCost = usage?.cost;
      const normalized = getAIGatewayUsage(usage);
      const { inputToken, outputToken } = business
        ? await getBusinessChatTokens(payload, choices, actualModel, usage)
        : {
            inputToken:
              normalized.inputToken ||
              (await calcMessagesToken(messages, modelName)),
            outputToken:
              normalized.outputToken ||
              (typeof primaryContent === 'string'
                ? await calcOpenAIToken(primaryContent, modelName)
                : 0),
          };
      const cacheReadInputToken =
        business && modelProvider === 'deepseek'
          ? (reportedTokens(usage?.prompt_cache_hit_tokens) ??
            normalized.cacheReadInputToken)
          : normalized.cacheReadInputToken;
      const cacheWriteInputToken = normalized.cacheWriteInputToken;
      // Chat and Responses report total prompt tokens. Native Anthropic usage
      // reports uncached input separately from cache reads and cache creation.
      const inputTokenIncludesCache =
        !!business &&
        (usage?.input_tokens == null ||
          usage?.prompt_tokens != null ||
          usage?.prompt_tokens_details != null ||
          usage?.input_tokens_details != null ||
          usage?.input_token_details != null);
      const receipt = business
        ? providerReceipt(responseCost)
        : responseCost !== undefined
          ? new Prisma.Decimal(responseCost as Prisma.Decimal.Value)
          : null;
      let price = receipt;
      if (
        price === null &&
        inputToken !== undefined &&
        outputToken !== undefined &&
        (!business ||
          (reportedTokens(cacheReadInputToken) !== undefined &&
            reportedTokens(cacheWriteInputToken) !== undefined)) &&
        (!inputTokenIncludesCache ||
          cacheReadInputToken + cacheWriteInputToken <= inputToken)
      ) {
        if (modelProvider === 'openrouter' && openrouterProvider) {
          const estimate = lookupOpenRouterCostDecimal(
            actualModel,
            openrouterProvider,
            inputToken,
            outputToken,
            business
              ? {
                  read: cacheReadInputToken,
                  write: cacheWriteInputToken,
                  included: inputTokenIncludesCache,
                }
              : undefined
          );
          price = await (business ? estimate.catch(() => null) : estimate);
        } else {
          const customPrice = options.isCustomRoute
            ? calcAIGatewayCustomModelPrice({
                inputToken,
                outputToken,
                cacheReadInputToken,
                cacheWriteInputToken,
                inputTokenIncludesCache,
                customModelStrategy: gatewayInfo?.customModelStrategy,
                customModelInputPrice: gatewayInfo?.customModelInputPrice,
                customModelOutputPrice: gatewayInfo?.customModelOutputPrice,
              })
            : null;
          const contextTokens = inputTokenIncludesCache
            ? inputToken
            : inputToken + cacheReadInputToken + cacheWriteInputToken;
          price =
            customPrice ??
            lookupLLMCostDecimalV2(
              modelProvider,
              modelPriceName,
              inputToken,
              outputToken,
              cacheReadInputToken,
              cacheWriteInputToken,
              inputTokenIncludesCache,
              business ? contextTokens : undefined
            );
        }
      }
      if (business) {
        await business
          .recordUsage({
            actualModel,
            inputToken,
            outputToken,
            price,
            priceSource:
              receipt !== null ? 'receipt' : price !== null ? 'estimate' : null,
          })
          .catch((error) =>
            logger.error('[ai-model] Failed to record usage', error)
          );
      }
      // Legacy gateway log columns require numbers. The business ledger above preserves unknowns.
      return {
        price: price ?? new Prisma.Decimal(0),
        inputToken: inputToken ?? 0,
        outputToken: outputToken ?? 0,
        cacheReadInputToken,
        cacheWriteInputToken,
      };
    }

    promAIGatewayRequestCounter.inc({ modelProvider, gatewayId });

    // Create payload with custom model name if specified
    const requestPayload = { ...payload, model: modelName };
    imageRequest = getCloudflareChatImageRequest(customBaseUrl, messages);
    if (imageRequest) {
      imageController = new AbortController();
      detachImageDisconnect = sink.onDisconnect?.(abortImages);
      sink.signal?.addEventListener('abort', abortImages, { once: true });
      if (sink.disconnected || sink.signal?.aborted) abortImages();
      requestPayload.messages = await imageRequest.download(
        imageController.signal,
        userId === null ? modelApiKey : undefined
      );
      imagesPrepared = true;
    }

    // Handle stream response
    if (stream) {
      sink.onStreamStart?.();

      const requestSignal = imageController?.signal ?? sink.signal;
      const uploadOptions = {
        signal: requestSignal,
        streamImageUpload: Boolean(imageRequest),
      };
      const streamOptions = isRecord(payload.stream_options)
        ? payload.stream_options
        : {};
      const requestInternalUsage =
        business &&
        streamOptions.include_usage !== true &&
        ['openai', 'deepseek', 'openrouter'].includes(modelProvider);
      const upstreamStream = await openai.chat.completions.create(
        {
          ...requestPayload,
          stream: true,
          ...(requestInternalUsage && {
            stream_options: { ...streamOptions, include_usage: true },
          }),
        },
        uploadOptions
      );
      if (imageRequest) {
        // Upstream has responded. Drop the inline images before reading the stream.
        requestPayload.messages = messages;
        imageRequest.release();
      }

      const abortUpstreamStream = () => {
        (
          upstreamStream as { controller?: AbortController }
        ).controller?.abort();
      };
      sink.signal?.addEventListener('abort', abortUpstreamStream, {
        once: true,
      });

      let ttft = -1;
      let usage: OpenAI.Completions.CompletionUsage = {
        prompt_tokens: 0,
        completion_tokens: 0,
        total_tokens: 0,
      };
      const responseMetadata: Prisma.InputJsonObject = {};
      let completeChoiceDeltas = true;
      const responseChoices = new Map<
        number,
        {
          index: number;
          message: Record<string, Prisma.InputJsonValue | null>;
          [key: string]: Prisma.InputJsonValue | null;
        }
      >();
      const choiceToolCalls = new Map<
        number,
        Map<
          number,
          {
            id?: string;
            type?: string;
            function: { name: string; arguments: string };
          }
        >
      >();
      let openrouterProviderName = ''; // only for open router, as for different openrouter provider, its will have different price.
      let responseModelName = modelName; // real model name which returned from remote. its will be some changed because of the model alias.
      try {
        for await (const chunk of upstreamStream) {
          responseModelName = chunk.model || responseModelName;
          partialModel = responseModelName;
          if (ttft === -1) {
            ttft = Date.now() - start;
          }
          const { choices = [], usage: chunkUsage, ...metadata } = chunk;
          // Azure filter annotations use placeholders for response identity.
          Object.assign(responseMetadata, metadata, {
            id: metadata.id || responseMetadata.id,
            object: metadata.object || responseMetadata.object,
            created: metadata.created || responseMetadata.created,
            model: metadata.model || responseMetadata.model,
          });
          for (const [position, choice] of choices.entries()) {
            const { delta, ...choiceMetadata } = choice;
            const index = choice.index ?? position;
            if (!Number.isInteger(index) || index < 0) {
              completeChoiceDeltas = false;
              continue;
            }
            let result = responseChoices.get(index);
            if (!result) {
              result = {
                index,
                message: { role: 'assistant', content: '' },
              };
              responseChoices.set(index, result);
            }
            Object.assign(result, choiceMetadata, {
              index,
              finish_reason:
                choice.finish_reason || result.finish_reason || null,
            });
            const { tool_calls: toolCallDeltas, ...messageDelta } = delta ?? {};
            if (toolCallDeltas != null && !Array.isArray(toolCallDeltas)) {
              completeChoiceDeltas = false;
            }
            for (const [key, value] of Object.entries(messageDelta)) {
              if (value == null) {
                continue;
              }
              if (
                typeof value === 'string' &&
                [
                  'content',
                  'refusal',
                  'reasoning',
                  'reasoning_content',
                ].includes(key)
              ) {
                result.message[key] =
                  String(result.message[key] ?? '') + value;
              } else {
                result.message[key] = value as Prisma.InputJsonValue;
              }
            }
            if (Array.isArray(toolCallDeltas)) {
              let toolCalls = choiceToolCalls.get(index);
              if (!toolCalls) {
                toolCalls = new Map();
                choiceToolCalls.set(index, toolCalls);
              }
              for (const delta of toolCallDeltas) {
                if (!Number.isInteger(delta?.index) || delta.index < 0) {
                  completeChoiceDeltas = false;
                  continue;
                }

                const toolCall = toolCalls.get(delta.index) ?? {
                  function: { name: '', arguments: '' },
                };
                toolCalls.set(delta.index, toolCall);
                if (typeof delta.id === 'string') {
                  toolCall.id = delta.id;
                }
                if (typeof delta.type === 'string') {
                  toolCall.type = delta.type;
                }
                if (typeof delta.function?.name === 'string') {
                  toolCall.function.name += delta.function.name;
                }
                if (typeof delta.function?.arguments === 'string') {
                  toolCall.function.arguments += delta.function.arguments;
                }
              }
            }
          }

          if (chunkUsage) {
            partialUsage = business
              ? { ...partialUsage, ...chunkUsage }
              : chunkUsage;
            usage = partialUsage;
          }

          if ('provider' in chunk) {
            openrouterProviderName = String(chunk.provider);
          }

          let downstreamChunk = chunk;
          if (requestInternalUsage && 'usage' in chunk) {
            if (
              chunkUsage &&
              choices.length === 0 &&
              Object.keys(metadata).every((key) =>
                [
                  'id',
                  'object',
                  'created',
                  'model',
                  'provider',
                  'system_fingerprint',
                  'service_tier',
                  'obfuscation',
                ].includes(key)
              )
            ) {
              continue;
            }
            downstreamChunk = { ...metadata, choices };
          }
          sink.onStreamChunk(
            `data: ${JSON.stringify(downstreamChunk)}\n\n`,
            classifyAIGatewayStreamEvent('openai-chat', downstreamChunk)
          );
        }
      } finally {
        sink.signal?.removeEventListener('abort', abortUpstreamStream);
      }

      if (sink.signal?.aborted) {
        throw sink.signal.reason ?? new Error('Request aborted');
      }

      sink.onStreamEnd('data: [DONE]\n\n');
      const duration = Date.now() - start;
      const choices = Array.from(responseChoices.values()).sort(
        (a, b) => a.index - b.index
      );
      for (const choice of choices) {
        const toolCalls = choiceToolCalls.get(choice.index);
        if (toolCalls?.size) {
          choice.message.tool_calls = Array.from(toolCalls.entries())
            .sort(([a], [b]) => a - b)
            .map(([, toolCall]) => toolCall);
        }
      }
      const firstMessage = responseChoices.get(0)?.message;
      const outputContent = String(firstMessage?.content ?? '');
      const finishReason = normalizeAIGatewayFinishReason(
        (responseChoices.get(0) ?? choices[0])?.finish_reason
      );

      finalizeAIGatewayLog(async () => {
        const {
          inputToken,
          outputToken,
          cacheReadInputToken,
          cacheWriteInputToken,
          price,
        } = await settleChatUsage(
          responseModelName,
          openrouterProviderName,
          partialUsage,
          completeChoiceDeltas && choices.every((choice) => choice.finish_reason)
            ? choices
            : undefined,
          outputContent
        );
        const tpot = calcAIGatewayTpot({
          stream: true,
          status: AIGatewayLogsStatus.Success,
          duration,
          ttft,
          outputToken,
        });

        await updateAIGatewayLog(await logP, {
          status: AIGatewayLogsStatus.Success,
          finishReason,
          modelName: responseModelName,
          inputToken,
          outputToken,
          cacheReadInputToken,
          cacheWriteInputToken,
          duration,
          ttft,
          tpot,
          price,
          responsePayload: {
            ...responseMetadata,
            choices,
            content: outputContent,
            usage,
            provider: openrouterProviderName,
            ...(firstMessage?.tool_calls && {
              tool_calls: firstMessage.tool_calls,
            }),
          },
        });

        // Check quota alert after successful request
        await checkQuotaAlert(workspaceId, gatewayId, Number(price)).catch(
          (error) => {
            logger.error('Error checking quota alert:', error);
          }
        );
      });
    } else {
      // Handle normal response
      const response = await openai.chat.completions.create(
        { ...requestPayload, stream: false },
        { signal: imageController?.signal ?? sink.signal }
      );

      const responseModelName = response.model ?? modelName;
      const openrouterProviderName = get(response, 'provider', '');

      sink.onJsonResponse(response);
      const duration = Date.now() - start;

      finalizeAIGatewayLog(async () => {
        const primaryChoice =
          response.choices?.find((choice) => choice?.index === 0) ??
          response.choices?.[0];
        const content = get(response, ['choices', 0, 'message', 'content']);
        const finishReason = normalizeAIGatewayFinishReason(
          primaryChoice?.finish_reason
        );
        const {
          inputToken,
          outputToken,
          cacheReadInputToken,
          cacheWriteInputToken,
          price,
        } = await settleChatUsage(
          responseModelName,
          openrouterProviderName,
          response.usage,
          response.choices,
          content
        );
        await updateAIGatewayLog(await logP, {
          status: AIGatewayLogsStatus.Success,
          finishReason,
          inputToken,
          outputToken,
          cacheReadInputToken,
          cacheWriteInputToken,
          duration,
          modelName: responseModelName,
          price,
          responsePayload: { ...response },
        });

        // Check quota alert after successful request
        await checkQuotaAlert(workspaceId, gatewayId, Number(price)).catch(
          (error) => {
            logger.error('Error checking quota alert:', error);
          }
        );
      });
    }
  } catch (cause) {
    const status = getAIGatewayErrorStatusCode(cause);
    // Providers can echo the inlined request in an error body.
    const error = imagesPrepared
      ? new Error(
          cause instanceof Error &&
            cause.message.length <= 512 &&
            !/;base64,/i.test(cause.message)
            ? cause.message
            : `Cloudflare chat completion failed (status ${status}).`
        )
      : cause;

    sink.onError({
      statusCode: status,
      error,
      message: error instanceof Error ? error.message : 'Unknown error',
    });

    const duration = Date.now() - start;
    finalizeAIGatewayLog(async () => {
      if (business) {
        const usage =
          get(cause, 'usage') ??
          get(cause, 'error.usage') ??
          get(cause, 'error.error.usage') ??
          partialUsage;
        const cost = providerReceipt(get(usage, 'cost'));
        await business
          .recordUsage({
            actualModel: partialModel,
            inputToken: reportedTokens(
              usage?.prompt_tokens ?? get(usage, 'input_tokens')
            ),
            outputToken: reportedTokens(
              usage?.completion_tokens ?? get(usage, 'output_tokens')
            ),
            ...(cost !== null && {
              price: cost,
              priceSource: 'receipt',
            }),
          })
          .catch((error) =>
            logger.error('[ai-model] Failed to record usage', error)
          );
      }
      const log = await logP;
      console.error(
        'OpenAI API error:',
        log.requestPayload === null ? status : error
      );
      await updateAIGatewayLog(log, {
        status: AIGatewayLogsStatus.Failed,
        duration,
        responsePayload: {
          error: String(error),
        },
      });
    });
  } finally {
    detachImageDisconnect?.();
    sink.signal?.removeEventListener('abort', abortImages);
    imageRequest?.release();
  }
}

export function buildOpenAIHandler(
  options: OpenaiHandlerOptions
): RequestHandler {
  return trackAIGatewayHandler(async (req, res) => {
    const sink = createDirectExpressAIGatewaySink({
      res,
      protocol: 'openai-chat',
      stream: req.body?.stream === true,
      transport: directExpressStreamTransport,
    });
    try {
      await executeOpenAIChatGatewayAttempt(req, options, sink);
    } finally {
      sink.dispose();
    }
  });
}

export async function executeOpenAIResponsesGatewayAttempt(
  req: Request,
  options: OpenaiHandlerOptions,
  sink: AIGatewayResponseSink
): Promise<void> {
  const payload = openaiResponsesRequestSchema.parse(req.body);
  const { stream } = payload;
  const { workspaceId, gatewayId } = z
    .object({
      workspaceId: z.string(),
      gatewayId: z.string(),
    })
    .parse(req.params);
  const apiKey = (req.headers.authorization ?? '').replace('Bearer ', '');
  const modelProvider =
    options.modelProvider ?? (options.isCustomRoute ? 'custom' : 'openai');
  const {
    gatewayInfo,
    modelApiKey,
    userId,
    apiKeyId,
    apiKeyPrefix,
    apiKeyDescription,
    boundBaseUrl,
  } = await resolveAIGatewayModelApiKey({
    workspaceId,
    gatewayId,
    requestApiKey: apiKey,
    provider: modelProvider,
  });

  const customBaseUrl = options.isCustomRoute && gatewayInfo?.customModelBaseUrl;
  const baseUrl = boundBaseUrl || customBaseUrl || options.baseUrl;
  const modelName =
    options.isCustomRoute && gatewayInfo?.customModelName
      ? gatewayInfo?.customModelName
      : payload.model;

  const start = Date.now();

  const logP = trackAIGatewayPendingLog(
    req,
    createAIGatewayPendingLog({
      workspaceId,
      gatewayId,
      modelName,
      modelProvider,
      stream: Boolean(stream),
      requestPayload: payload,
      userId,
      apiKeyId,
      apiKeyPrefix,
      apiKeyDescription,
    })
  );

  try {
    const Client = boundBaseUrl || customBaseUrl ? CustomGatewayOpenAI : OpenAI;
    const openai = new Client({
      apiKey: modelApiKey,
      baseURL: baseUrl,
      defaultHeaders: {
        ...options.header?.(req),
        ...buildAIGatewayForwardHeaders(req),
      },
    });
    const modelPriceName = options.modelPriceName
      ? options.modelPriceName(modelName)
      : modelName;

    promAIGatewayRequestCounter.inc({ modelProvider, gatewayId });

    const requestPayload = {
      ...payload,
      model: modelName,
    };

    if (stream) {
      sink.onStreamStart?.();

      const responseStream = await (openai as any).responses.create(
        {
          ...requestPayload,
          stream: true,
        },
        ...(sink.signal ? [{ signal: sink.signal }] : [])
      );

      const abortResponseStream = () => {
        (
          responseStream as { controller?: AbortController }
        ).controller?.abort();
      };
      sink.signal?.addEventListener('abort', abortResponseStream, {
        once: true,
      });

      let outputContent = '';
      let ttft = -1;
      let terminalResponse: any;
      let terminalEventType: string | undefined;
      let responseModelName = modelName;
      let status: AIGatewayLogsStatus = AIGatewayLogsStatus.Success;

      try {
        for await (const event of responseStream) {
          if (ttft === -1) {
            ttft = Date.now() - start;
          }

          outputContent += getOpenAIResponsesStreamDelta(event);
          const response = getOpenAIResponsesTerminalResponse(event);
          if (response) {
            terminalResponse = response;
            terminalEventType = event.type;
            responseModelName = response.model ?? responseModelName;
            if (
              event.type === 'response.failed' ||
              event.type === 'response.incomplete' ||
              ['failed', 'incomplete', 'cancelled'].includes(response.status)
            ) {
              status = AIGatewayLogsStatus.Failed;
            }
          }

          sink.onStreamChunk(
            `data: ${JSON.stringify(event)}\n\n`,
            classifyAIGatewayStreamEvent('openai-responses', event)
          );
        }
      } finally {
        sink.signal?.removeEventListener('abort', abortResponseStream);
      }

      if (sink.signal?.aborted) {
        throw sink.signal.reason ?? new Error('Request aborted');
      }

      sink.onStreamEnd('data: [DONE]\n\n');
      const duration = Date.now() - start;

      finalizeAIGatewayLog(async () => {
        const log = await logP;
        const finalOutputContent =
          getOpenAIResponsesOutputText(terminalResponse) || outputContent;
        const usage = getOpenAIResponsesUsage(terminalResponse);
        const [inputToken, outputToken] = await Promise.all([
          usage.inputToken ||
            calcOpenAIToken(stringifyResponseInput(payload.input), modelName),
          usage.outputToken || calcOpenAIToken(finalOutputContent, modelName),
        ]);

        const customPrice = options.isCustomRoute
          ? calcAIGatewayCustomModelPrice({
              inputToken,
              outputToken,
              cacheReadInputToken: usage.cacheReadInputToken,
              cacheWriteInputToken: usage.cacheWriteInputToken,
              customModelStrategy: gatewayInfo?.customModelStrategy,
              customModelInputPrice: gatewayInfo?.customModelInputPrice,
              customModelOutputPrice: gatewayInfo?.customModelOutputPrice,
            })
          : null;
        const responseCost = get(terminalResponse, ['usage', 'cost']);
        const price =
          responseCost !== undefined
            ? new Prisma.Decimal(responseCost)
            : customPrice
              ? customPrice
              : getLLMCostDecimalV2(
                  modelProvider,
                  modelPriceName,
                  inputToken,
                  outputToken,
                  usage.cacheReadInputToken,
                  usage.cacheWriteInputToken
                );
        const tpot = calcAIGatewayTpot({
          stream: true,
          status,
          duration,
          ttft,
          outputToken,
        });
        const finishReason = getOpenAIResponsesFinishReason(terminalResponse, {
          terminalEventType,
        });

        await updateAIGatewayLog(log, {
          status,
          finishReason,
          modelName: responseModelName,
          inputToken,
          outputToken,
          cacheReadInputToken: usage.cacheReadInputToken,
          cacheWriteInputToken: usage.cacheWriteInputToken,
          duration,
          ttft,
          tpot,
          price,
          responsePayload: {
            content: finalOutputContent,
            response: terminalResponse ?? {},
          },
        });

        await checkQuotaAlert(workspaceId, gatewayId, Number(price)).catch(
          (error) => {
            logger.error('Error checking quota alert:', error);
          }
        );
      });
    } else {
      const response = await (openai as any).responses.create(
        {
          ...requestPayload,
          stream: false,
        },
        ...(sink.signal ? [{ signal: sink.signal }] : [])
      );

      const responseModelName = response.model ?? modelName;

      sink.onJsonResponse(response);
      const duration = Date.now() - start;

      finalizeAIGatewayLog(async () => {
        const log = await logP;
        const outputContent = getOpenAIResponsesOutputText(response);
        const finishReason = getOpenAIResponsesFinishReason(response);
        const usage = getOpenAIResponsesUsage(response);
        const [inputToken, outputToken] = await Promise.all([
          usage.inputToken ||
            calcOpenAIToken(stringifyResponseInput(payload.input), modelName),
          usage.outputToken || calcOpenAIToken(outputContent, modelName),
        ]);

        const customPrice = options.isCustomRoute
          ? calcAIGatewayCustomModelPrice({
              inputToken,
              outputToken,
              cacheReadInputToken: usage.cacheReadInputToken,
              cacheWriteInputToken: usage.cacheWriteInputToken,
              customModelStrategy: gatewayInfo?.customModelStrategy,
              customModelInputPrice: gatewayInfo?.customModelInputPrice,
              customModelOutputPrice: gatewayInfo?.customModelOutputPrice,
            })
          : null;
        const responseCost = get(response, ['usage', 'cost']);
        const price =
          responseCost !== undefined
            ? new Prisma.Decimal(responseCost)
            : customPrice
              ? customPrice
              : getLLMCostDecimalV2(
                  modelProvider,
                  modelPriceName,
                  inputToken,
                  outputToken,
                  usage.cacheReadInputToken,
                  usage.cacheWriteInputToken
                );

        await updateAIGatewayLog(log, {
          status: AIGatewayLogsStatus.Success,
          finishReason,
          inputToken,
          outputToken,
          cacheReadInputToken: usage.cacheReadInputToken,
          cacheWriteInputToken: usage.cacheWriteInputToken,
          duration,
          modelName: responseModelName,
          price,
          responsePayload: { ...response },
        });

        await checkQuotaAlert(workspaceId, gatewayId, Number(price)).catch(
          (error) => {
            logger.error('Error checking quota alert:', error);
          }
        );
      });
    }
  } catch (error) {
    sink.onError({
      statusCode: getAIGatewayErrorStatusCode(error),
      error,
      message: error instanceof Error ? error.message : 'Unknown error',
    });

    const duration = Date.now() - start;
    finalizeAIGatewayLog(async () => {
      const log = await logP;
      console.error(
        'OpenAI Responses API error:',
        log.requestPayload === null ? getAIGatewayErrorStatusCode(error) : error
      );
      await updateAIGatewayLog(log, {
        status: AIGatewayLogsStatus.Failed,
        duration,
        responsePayload: {
          error: String(error),
        },
      });
    });
  }
}

export function buildOpenAIResponsesHandler(
  options: OpenaiHandlerOptions
): RequestHandler {
  return trackAIGatewayHandler(async (req, res) => {
    const sink = createDirectExpressAIGatewaySink({
      res,
      protocol: 'openai-responses',
      stream: req.body?.stream === true,
      transport: directExpressStreamTransport,
    });
    try {
      await executeOpenAIResponsesGatewayAttempt(req, options, sink);
    } finally {
      sink.dispose();
    }
  });
}

interface ModelsHandlerOptions {
  modelProvider?: string;
  baseUrl?: string;
  isCustomRoute?: boolean;
  header?: (req: Request) => Record<string, string>;
}

/**
 * Forward the OpenAI-compatible `GET /v1/models` endpoint so external clients
 * can discover available models through the gateway.
 */
export function buildOpenAIModelsHandler(
  options: ModelsHandlerOptions
): RequestHandler {
  return async (req, res) => {
    const { workspaceId, gatewayId } = z
      .object({
        workspaceId: z.string(),
        gatewayId: z.string(),
      })
      .parse(req.params);

    const apiKey = (req.headers.authorization ?? '').replace('Bearer ', '');
    const modelProvider = options.modelProvider ?? (options.isCustomRoute ? 'custom' : 'openai');
    const { gatewayInfo, modelApiKey, boundBaseUrl } = await resolveAIGatewayModelApiKey({
      workspaceId,
      gatewayId,
      requestApiKey: apiKey,
      provider: modelProvider,
    });

    const customBaseUrl = options.isCustomRoute && gatewayInfo?.customModelBaseUrl;
    const baseUrl = boundBaseUrl || customBaseUrl || options.baseUrl;

    try {
      const Client =
        boundBaseUrl || customBaseUrl ? CustomGatewayOpenAI : OpenAI;
      const openai = new Client({
        apiKey: modelApiKey,
        baseURL: baseUrl,
        defaultHeaders: {
          ...options.header?.(req),
          ...buildAIGatewayForwardHeaders(req),
        },
      });

      const list = await openai.models.list();

      res.json({
        object: 'list',
        data: list.data,
      });
    } catch (error) {
      console.error('OpenAI models API error:', error);
      const status = get(error, 'status', 500) as number;
      res.status(typeof status === 'number' ? status : 500).json({
        error: {
          message: error instanceof Error ? error.message : 'Unknown error',
          type: 'server_error',
        },
      });
    }
  };
}

/**
 * Forward the native Anthropic `GET /v1/models` endpoint. Anthropic requires the
 * `x-api-key` and `anthropic-version` headers instead of a Bearer token.
 */
export function buildAnthropicModelsHandler(
  options: ModelsHandlerOptions
): RequestHandler {
  return async (req, res) => {
    const { workspaceId, gatewayId } = z
      .object({
        workspaceId: z.string(),
        gatewayId: z.string(),
      })
      .parse(req.params);

    const apiKey =
      (req.headers['x-api-key'] as string) ??
      (req.headers.authorization ?? '').replace('Bearer ', '');
    const modelProvider = options.modelProvider ?? (options.isCustomRoute ? 'custom' : 'anthropic');
    const { gatewayInfo, modelApiKey, boundBaseUrl } = await resolveAIGatewayModelApiKey({
      workspaceId,
      gatewayId,
      requestApiKey: apiKey,
      provider: modelProvider,
    });

    const customBaseUrl = options.isCustomRoute && gatewayInfo?.customModelBaseUrl;
    const baseUrl = boundBaseUrl || customBaseUrl || options.baseUrl;

    try {
      const queryString = new URLSearchParams(
        req.query as Record<string, string>
      ).toString();
      const upstreamUrl = `${baseUrl}/models${
        queryString ? `?${queryString}` : ''
      }`;
      const anthropicVersion =
        (req.headers['anthropic-version'] as string) ||
        DEFAULT_ANTHROPIC_VERSION;

      const headers: Record<string, string> = {
        'content-type': 'application/json',
        'x-api-key': modelApiKey,
        'anthropic-version': anthropicVersion,
        ...options.header?.(req),
        ...buildAIGatewayForwardHeaders(req),
      };

      const betaHeader = req.headers['anthropic-beta'];
      if (betaHeader) {
        headers['anthropic-beta'] = String(betaHeader);
      }

      const fetchImpl =
        boundBaseUrl || customBaseUrl ? fetchAIGatewayUrl : fetch;
      const upstreamResponse = await fetchImpl(upstreamUrl, {
        method: 'GET',
        headers,
      });

      const body = await upstreamResponse.text();
      res.status(upstreamResponse.status);
      res.setHeader(
        'content-type',
        upstreamResponse.headers.get('content-type') || 'application/json'
      );
      res.end(body);
    } catch (error) {
      console.error('Anthropic models proxy error:', error);
      res.status(500).json({
        type: 'error',
        error: {
          type: 'server_error',
          message: error instanceof Error ? error.message : 'Unknown error',
        },
      });
    }
  };
}

export const anthropicRequestSchema = z
  .object({
    model: z.string(),
    messages: z.array(z.any()).nonempty(),
    max_tokens: z.number().int(),
    stream: z.boolean().optional(),
  })
  .passthrough();

const DEFAULT_ANTHROPIC_VERSION = '2023-06-01';

export interface AnthropicHandlerOptions {
  baseUrl?: string;
  modelProvider?: string;
  isCustomRoute?: boolean;
  header?: (req: Request) => Record<string, string>;
  fetch?: typeof globalThis.fetch;
}

export async function executeAnthropicGatewayAttempt(
  req: Request,
  options: AnthropicHandlerOptions,
  sink: AIGatewayResponseSink
): Promise<void> {
  const payload = anthropicRequestSchema.parse(req.body);
  const { stream } = payload;
  const { workspaceId, gatewayId } = z
    .object({
      workspaceId: z.string(),
      gatewayId: z.string(),
    })
    .parse(req.params);

  // Anthropic uses x-api-key header, fall back to Authorization Bearer
  const apiKey =
    (req.headers['x-api-key'] as string) ??
    (req.headers.authorization ?? '').replace('Bearer ', '');
  const modelProvider =
    options.modelProvider ?? (options.isCustomRoute ? 'custom' : 'anthropic');
  const {
    gatewayInfo,
    modelApiKey,
    userId,
    apiKeyId,
    apiKeyPrefix,
    apiKeyDescription,
    boundBaseUrl,
  } = await resolveAIGatewayModelApiKey({
    workspaceId,
    gatewayId,
    requestApiKey: apiKey,
    provider: modelProvider,
  });

  const customBaseUrl = options.isCustomRoute && gatewayInfo?.customModelBaseUrl;
  const baseUrl = boundBaseUrl || customBaseUrl || options.baseUrl;
  const modelName =
    options.isCustomRoute && gatewayInfo?.customModelName
      ? gatewayInfo?.customModelName
      : payload.model;

  const start = Date.now();

  const logP = trackAIGatewayPendingLog(
    req,
    createAIGatewayPendingLog({
      workspaceId,
      gatewayId,
      modelName,
      modelProvider,
      stream,
      requestPayload: payload,
      userId,
      apiKeyId,
      apiKeyPrefix,
      apiKeyDescription,
    })
  );

  let atEventBoundary = true;
  let lineHasContent = false;
  let previousCR = false;

  try {
    promAIGatewayRequestCounter.inc({ modelProvider, gatewayId });

    const upstreamUrl = `${baseUrl}/messages`;
    const fetchImpl =
      options.fetch ??
      (boundBaseUrl || customBaseUrl ? fetchAIGatewayUrl : fetch);
    const anthropicVersion =
      (req.headers['anthropic-version'] as string) || DEFAULT_ANTHROPIC_VERSION;

    const requestPayload = {
      ...payload,
      model: modelName,
    };

    const headers: Record<string, string> = {
      'content-type': 'application/json',
      'x-api-key': modelApiKey,
      'anthropic-version': anthropicVersion,
      ...options.header?.(req),
      ...buildAIGatewayForwardHeaders(req),
    };

    // Forward anthropic-beta header if present
    const betaHeader = req.headers['anthropic-beta'];
    if (betaHeader) {
      headers['anthropic-beta'] = String(betaHeader);
    }

    if (stream) {
      sink.onStreamStart?.({
        // A trailing CR may still be the first half of a CRLF.
        canWriteHeartbeat: () => atEventBoundary && !previousCR,
      });
    }

    const upstreamResponse = await fetchImpl(upstreamUrl, {
      method: 'POST',
      ...(boundBaseUrl && { redirect: 'error' }),
      headers,
      body: JSON.stringify(requestPayload),
      ...(sink.signal && { signal: sink.signal }),
    });

    if (!upstreamResponse.ok) {
      const errorBody = await upstreamResponse.text();

      sink.onError({
        statusCode: upstreamResponse.status,
        error: new Error(errorBody),
        message: errorBody,
        contentType:
          upstreamResponse.headers.get('content-type') || 'application/json',
        rawBody: errorBody,
      });

      const duration = Date.now() - start;
      finalizeAIGatewayLog(async () => {
        const log = await logP;
        await updateAIGatewayLog(log, {
          status: AIGatewayLogsStatus.Failed,
          duration,
          responsePayload: { error: errorBody },
        });
      });
      return;
    }

    if (stream) {
      let inputTokens = 0;
      let outputTokens = 0;
      let cacheReadInputTokens = 0;
      let cacheWriteInputTokens = 0;
      let outputContent = '';
      let ttft = -1;
      let responseModelName = modelName;
      let responseCost: number | undefined;
      let stopReason: unknown;
      let usage: Record<string, any> | undefined;
      let streamUsage = getAIGatewayUsage(undefined);
      const responseMetadata: Record<string, any> = {};
      const toolUseBlocks = new Map<number, Record<string, any>>();
      const toolUseInputJson = new Map<number, string>();

      const body = upstreamResponse.body;
      if (!body) {
        throw new Error('No response body from upstream');
      }

      const reader = body.getReader();
      const decoder = new TextDecoder();
      let chunkSignals: AIGatewayStreamEventSignals = {};
      const sseParser = createSSETextEventParser(
        ({ eventType, data: rawData }) => {
          const trimmed = rawData.trim();
          if (!trimmed || trimmed === '[DONE]') {
            return;
          }

          let data: any;
          try {
            data = JSON.parse(trimmed);
          } catch {
            return;
          }

          const effectiveEventType =
            eventType || (typeof data?.type === 'string' ? data.type : '');
          chunkSignals = mergeAIGatewayStreamEventSignals(
            chunkSignals,
            classifyAIGatewayStreamEvent('anthropic-messages', data, {
              eventType: effectiveEventType,
            })
          );

          if (effectiveEventType === 'message_start' && data.message) {
            Object.assign(responseMetadata, data.message);
            responseModelName = data.message.model || responseModelName;
            if (data.message.stop_reason) {
              stopReason = data.message.stop_reason;
            }
            usage = {
              ...(usage ?? {}),
              ...(data.message.usage ?? {}),
            };
            streamUsage = mergeAIGatewayStreamUsage(
              streamUsage,
              data.message.usage
            );
            inputTokens = streamUsage.inputToken;
            outputTokens = streamUsage.outputToken;
            cacheReadInputTokens = streamUsage.cacheReadInputToken;
            cacheWriteInputTokens = streamUsage.cacheWriteInputToken;
            responseCost = data.message.usage?.cost ?? responseCost;
          } else if (
            effectiveEventType === 'content_block_start' &&
            Number.isInteger(data.index) &&
            (data.content_block?.type === 'tool_use' ||
              data.content_block?.type === 'server_tool_use')
          ) {
            toolUseBlocks.set(data.index, data.content_block);
          } else if (effectiveEventType === 'content_block_delta') {
            if (ttft === -1) {
              ttft = Date.now() - start;
            }
            if (data.delta?.type === 'text_delta') {
              outputContent += data.delta.text || '';
            } else if (
              Number.isInteger(data.index) &&
              data.delta?.type === 'input_json_delta' &&
              typeof data.delta.partial_json === 'string'
            ) {
              toolUseInputJson.set(
                data.index,
                (toolUseInputJson.get(data.index) ?? '') +
                  data.delta.partial_json
              );
            }
          } else if (effectiveEventType === 'message_delta') {
            Object.assign(responseMetadata, data.delta);
            if (data.delta?.stop_reason) {
              stopReason = data.delta.stop_reason;
            }
            usage = {
              ...(usage ?? {}),
              ...(data.usage ?? {}),
            };
            streamUsage = mergeAIGatewayStreamUsage(streamUsage, data.usage);
            inputTokens = streamUsage.inputToken;
            outputTokens = streamUsage.outputToken;
            cacheReadInputTokens = streamUsage.cacheReadInputToken;
            cacheWriteInputTokens = streamUsage.cacheWriteInputToken;
            responseCost = data.usage?.cost ?? responseCost;
          } else if (effectiveEventType === 'error') {
            responseMetadata.error = data.error ?? data;
          }
        }
      );

      const cancelReader = () => {
        void reader.cancel().catch(() => {});
      };
      sink.signal?.addEventListener('abort', cancelReader, { once: true });

      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) {
            if (sink.signal?.aborted) {
              throw sink.signal.reason ?? new Error('Request aborted');
            }
            if (!atEventBoundary) {
              throw new Error('Anthropic upstream stream ended mid-event');
            }
            const trailingText = decoder.decode();
            if (trailingText) {
              sseParser.push(trailingText);
            }
            sseParser.finish();
            break;
          }

          const text = decoder.decode(value, { stream: true });
          // Track framing bytes only; retain neither events nor JSON here.
          // Scan bytes so a buffered partial UTF-8 character also blocks pings.
          for (const byte of value) {
            if (byte === 10 && previousCR) {
              previousCR = false;
              continue;
            }
            if (byte === 10 || byte === 13) {
              atEventBoundary = !lineHasContent;
              lineHasContent = false;
              previousCR = byte === 13;
            } else {
              atEventBoundary = false;
              lineHasContent = true;
              previousCR = false;
            }
          }

          chunkSignals = {};
          sseParser.push(text);
          sink.onStreamChunk(text, chunkSignals);
        }
      } finally {
        sink.signal?.removeEventListener('abort', cancelReader);
        reader.releaseLock();
      }

      sink.onStreamEnd();
      const duration = Date.now() - start;
      const status = responseMetadata.error
        ? AIGatewayLogsStatus.Failed
        : AIGatewayLogsStatus.Success;
      const toolUse = [...toolUseBlocks.entries()]
        .sort(([a], [b]) => a - b)
        .map(([index, block]) => {
          const inputJson = toolUseInputJson.get(index);
          if (!inputJson) {
            return block;
          }

          try {
            return { ...block, input: JSON.parse(inputJson) };
          } catch {
            return { ...block, input_json: inputJson };
          }
        });

      finalizeAIGatewayLog(async () => {
        const log = await logP;
        const customPrice = options.isCustomRoute
          ? calcAIGatewayCustomModelPrice({
              inputToken: inputTokens,
              outputToken: outputTokens,
              cacheReadInputToken: cacheReadInputTokens,
              cacheWriteInputToken: cacheWriteInputTokens,
              customModelStrategy: gatewayInfo?.customModelStrategy,
              customModelInputPrice: gatewayInfo?.customModelInputPrice,
              customModelOutputPrice: gatewayInfo?.customModelOutputPrice,
            })
          : null;

        const price =
          responseCost !== undefined
            ? new Prisma.Decimal(responseCost)
            : customPrice
              ? customPrice
              : getLLMCostDecimalV2(
                  modelProvider,
                  modelName,
                  inputTokens,
                  outputTokens,
                  cacheReadInputTokens,
                  cacheWriteInputTokens
                );
        const tpot = calcAIGatewayTpot({
          stream: true,
          status,
          duration,
          ttft,
          outputToken: outputTokens,
        });
        const finishReason = normalizeAIGatewayFinishReason(
          stopReason ?? responseMetadata.stop_reason
        );

        await updateAIGatewayLog(log, {
          status,
          finishReason,
          modelName: responseModelName,
          inputToken: inputTokens,
          outputToken: outputTokens,
          cacheReadInputToken: cacheReadInputTokens,
          cacheWriteInputToken: cacheWriteInputTokens,
          duration,
          ttft,
          tpot,
          price,
          responsePayload: {
            ...responseMetadata,
            content: outputContent,
            usage: {
              ...usage,
            },
            ...(toolUse.length > 0 && { tool_use: toolUse }),
          },
        });

        await checkQuotaAlert(workspaceId, gatewayId, Number(price)).catch(
          (error) => {
            logger.error('Error checking quota alert:', error);
          }
        );
      });
    } else {
      const responseBody = await upstreamResponse.json();

      sink.onJsonResponse(responseBody);
      const duration = Date.now() - start;

      finalizeAIGatewayLog(async () => {
        const log = await logP;
        const responseModelName = responseBody.model || modelName;
        const finishReason = normalizeAIGatewayFinishReason(
          responseBody.stop_reason
        );
        const usage = responseBody.usage;
        const normalizedUsage = getAIGatewayUsage(usage);
        const inputTokens = normalizedUsage.inputToken;
        const outputTokens = normalizedUsage.outputToken;
        const cacheReadInputTokens = normalizedUsage.cacheReadInputToken;
        const cacheWriteInputTokens = normalizedUsage.cacheWriteInputToken;
        const responseCost = usage?.cost;

        const contentBlocks = responseBody.content || [];
        const outputContent = contentBlocks
          .filter((b: any) => b.type === 'text')
          .map((b: any) => b.text)
          .join('');

        const customPrice = options.isCustomRoute
          ? calcAIGatewayCustomModelPrice({
              inputToken: inputTokens,
              outputToken: outputTokens,
              cacheReadInputToken: cacheReadInputTokens,
              cacheWriteInputToken: cacheWriteInputTokens,
              customModelStrategy: gatewayInfo?.customModelStrategy,
              customModelInputPrice: gatewayInfo?.customModelInputPrice,
              customModelOutputPrice: gatewayInfo?.customModelOutputPrice,
            })
          : null;

        const price =
          responseCost !== undefined
            ? new Prisma.Decimal(responseCost)
            : customPrice
              ? customPrice
              : getLLMCostDecimalV2(
                  modelProvider,
                  modelName,
                  inputTokens,
                  outputTokens,
                  cacheReadInputTokens,
                  cacheWriteInputTokens
                );

        await updateAIGatewayLog(log, {
          status: AIGatewayLogsStatus.Success,
          finishReason,
          modelName: responseModelName,
          inputToken: inputTokens,
          outputToken: outputTokens,
          cacheReadInputToken: cacheReadInputTokens,
          cacheWriteInputToken: cacheWriteInputTokens,
          duration,
          price,
          responsePayload: {
            content: outputContent,
            usage,
            response: responseBody,
          },
        });

        await checkQuotaAlert(workspaceId, gatewayId, Number(price)).catch(
          (error) => {
            logger.error('Error checking quota alert:', error);
          }
        );
      });
    }
  } catch (error) {
    sink.onError({
      statusCode: getAIGatewayErrorStatusCode(error),
      error,
      message: error instanceof Error ? error.message : 'Unknown error',
      midEvent: !atEventBoundary || previousCR,
    });

    const duration = Date.now() - start;
    finalizeAIGatewayLog(async () => {
      const log = await logP;
      console.error(
        'Anthropic proxy error:',
        log.requestPayload === null ? getAIGatewayErrorStatusCode(error) : error
      );
      await updateAIGatewayLog(log, {
        status: AIGatewayLogsStatus.Failed,
        duration,
        responsePayload: { error: String(error) },
      });
    });
  }
}

export function buildAnthropicHandler(
  options: AnthropicHandlerOptions
): RequestHandler {
  return trackAIGatewayHandler(async (req, res) => {
    const sink = createDirectExpressAIGatewaySink({
      res,
      protocol: 'anthropic-messages',
      stream: req.body?.stream === true,
      transport: directExpressStreamTransport,
    });
    try {
      await executeAnthropicGatewayAttempt(req, options, sink);
    } finally {
      sink.dispose();
    }
  });
}
