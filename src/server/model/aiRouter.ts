import { getBoundGatewayBaseUrl, isGatewayProviderAllowed, providerBaseUrls, type GatewayProviderBinding } from './aiGateway/provider.js';
export { AI_ROUTER_PROVIDER_VALUES, isAIRouterProvider, type AIRouterProvider } from './aiGateway/provider.js';
import { CustomGatewayOpenAI, fetchAIGatewayUrl } from '../utils/aiGatewayUrl.js';
import { AIRouterLogsStatus, type AIGatewayLogs, type Prisma } from '@prisma/client';
import { type Request, type RequestHandler, type Response } from 'express';
import OpenAI from 'openai';
import { z } from 'zod';
import {
  AIGatewayAuthError,
  anthropicRequestSchema,
  buildAIGatewayForwardHeaders,
  buildOpenRouterHeaders,
  executeAnthropicGatewayAttempt,
  executeOpenAIChatGatewayAttempt,
  executeOpenAIResponsesGatewayAttempt,
  getAIGatewayErrorStatusCode,
  isAIGatewayAuthError,
  isAIGatewayUserAllowed,
  openaiRequestSchema,
  openaiResponsesRequestSchema,
  setAIGatewayStreamHeaders,
  startAIGatewayStreamKeepAlive,
  writeAIGatewayAnthropicStreamError,
  writeAIGatewayStreamError,
} from './aiGateway.js';
import type {
  BusinessChatAttempt,
  AIGatewayLogAwareRequest,
  AIGatewayResponseSink,
} from './aiGateway.js';
import {
  inspectAIGatewayJsonContent,
  inspectAIGatewaySSEContent,
  readSSEErrorMessage,
  type AIGatewayContentInspection,
} from './aiGateway/streamSink.js';
import { trackAIGatewayHandler } from './aiGateway/shutdown.js';
import {
  AIRouterAttemptTimeoutError,
  AIRouterFailoverSink,
  captureChatStreamMetaFromText,
  type AIRouterBufferedResponseSnapshot,
  type AIRouterChatStreamMeta,
} from './aiRouter/failoverSink.js';
import { prisma } from './_client.js';
import { logger } from '../utils/logger.js';
import { isApiKeyWorkspaceAuthorized } from '@tianji/shared';
import { verifyUserApiKey } from './user.js';
import { getWorkspaceUser } from './workspace.js';
import {
  AIRouterCircuitBreaker,
  aiRouterCircuitBreaker,
  DEFAULT_AI_ROUTER_CIRCUIT_COOLDOWN_MS,
  DEFAULT_AI_ROUTER_CIRCUIT_FAILURE_THRESHOLD,
  MAX_AI_ROUTER_CIRCUIT_COOLDOWN_MS,
  MAX_AI_ROUTER_CIRCUIT_FAILURE_THRESHOLD,
  MIN_AI_ROUTER_CIRCUIT_COOLDOWN_MS,
  MIN_AI_ROUTER_CIRCUIT_FAILURE_THRESHOLD,
  normalizeAIRouterCircuitCooldownMs,
  normalizeAIRouterCircuitFailureThreshold,
  type AIRouterCircuitAttemptLease,
  type AIRouterCircuitFailureOptions,
  type AIRouterCircuitNodeConfig,
  type AIRouterCircuitState,
  type AIRouterCircuitStatus,
} from './aiRouter/circuitBreaker.js';

export {
  AIRouterCircuitBreaker,
  aiRouterCircuitBreaker,
  DEFAULT_AI_ROUTER_CIRCUIT_COOLDOWN_MS,
  DEFAULT_AI_ROUTER_CIRCUIT_FAILURE_THRESHOLD,
  MAX_AI_ROUTER_CIRCUIT_COOLDOWN_MS,
  MAX_AI_ROUTER_CIRCUIT_FAILURE_THRESHOLD,
  MIN_AI_ROUTER_CIRCUIT_COOLDOWN_MS,
  MIN_AI_ROUTER_CIRCUIT_FAILURE_THRESHOLD,
  normalizeAIRouterCircuitCooldownMs,
  normalizeAIRouterCircuitFailureThreshold,
  type AIRouterCircuitAttemptLease,
  type AIRouterCircuitFailureOptions,
  type AIRouterCircuitNodeConfig,
  type AIRouterCircuitState,
  type AIRouterCircuitStatus,
};

export const AI_ROUTER_PROTOCOLS = {
  OPENAI_CHAT: 'openai-chat',
  OPENAI_RESPONSES: 'openai-responses',
  ANTHROPIC_MESSAGES: 'anthropic-messages',
} as const;

export const AI_ROUTER_METADATA_REQUEST_HEADER = 'x-tianji-metadata';
export const AI_ROUTER_GATEWAY_ID_HEADER = 'X-Tianji-Gateway-Id';
export const AI_ROUTER_LOG_ID_HEADER = 'X-Tianji-Router-Log-Id';

export interface AIRouterResponseMetadata {
  gatewayId?: string;
  routerLogId?: string;
}

export function isAIRouterMetadataEnabled(
  req: Partial<Pick<Request, 'headers' | 'get'>> | undefined
): boolean {
  const rawHeader =
    req?.get?.(AI_ROUTER_METADATA_REQUEST_HEADER) ??
    req?.headers?.[AI_ROUTER_METADATA_REQUEST_HEADER];

  if (Array.isArray(rawHeader)) {
    return rawHeader.some(
      (value) => value.trim().toLowerCase() === 'enabled'
    );
  }

  return (
    typeof rawHeader === 'string' &&
    rawHeader.trim().toLowerCase() === 'enabled'
  );
}

export type AIRouterProtocol =
  (typeof AI_ROUTER_PROTOCOLS)[keyof typeof AI_ROUTER_PROTOCOLS];

const openAIChatProviders = new Set([
  'openai',
  'deepseek',
  'anthropic',
  'openrouter',
  'custom',
]);
const openAIResponsesProviders = new Set(['openai', 'custom']);
const anthropicMessagesProviders = new Set([
  'anthropic',
  'openrouter',
  'custom',
]);
const aiRouterProtocolValues = new Set<string>(
  Object.values(AI_ROUTER_PROTOCOLS)
);
const nodeGatewayInclude = {
  gateway: { include: { providerConnection: { select: { provider: true } } } },
} as const;

export function isAIRouterProtocol(
  protocol: string
): protocol is AIRouterProtocol {
  return aiRouterProtocolValues.has(protocol);
}

export function getAIRouterProtocolForPath(
  provider: string,
  endpoint: string
): AIRouterProtocol | null {
  if (endpoint === 'chat/completions' && openAIChatProviders.has(provider)) {
    return AI_ROUTER_PROTOCOLS.OPENAI_CHAT;
  }

  if (endpoint === 'responses' && openAIResponsesProviders.has(provider)) {
    return AI_ROUTER_PROTOCOLS.OPENAI_RESPONSES;
  }

  if (endpoint === 'messages' && anthropicMessagesProviders.has(provider)) {
    return AI_ROUTER_PROTOCOLS.ANTHROPIC_MESSAGES;
  }

  return null;
}

export function applyAIRouterModelOverride<T extends { model?: unknown }>(
  payload: T,
  modelOverride?: string | null
): T {
  if (
    modelOverride === undefined ||
    modelOverride === null ||
    modelOverride === ''
  ) {
    return { ...payload };
  }

  return {
    ...payload,
    model: modelOverride,
  };
}

export interface AIRouterGatewayEligibility extends GatewayProviderBinding {
  zeroDataRetention?: boolean;
  id?: string;
  modelApiKey?: string | null;
  allowedUserIds?: string[] | null;
  customModelName?: string | null;
  customModelStrategy?: unknown;
  customModelInputPrice?: Prisma.Decimal | number | string | null;
  customModelOutputPrice?: Prisma.Decimal | number | string | null;
}

export interface AIRouterNodeEligibility {
  enabled: boolean;
  order: number;
  provider?: string | null;
  weight?: number | null;
  gateway: AIRouterGatewayEligibility | null;
}

export function isAIRouterNodeEligibleForProtocol(
  node: AIRouterNodeEligibility,
  protocol: string
): boolean {
  const modelProvider = getAIRouterNodeProvider(node);

  return (
    isAIRouterProtocol(protocol) &&
    Boolean(node.enabled) &&
    Boolean(node.gateway?.modelApiKey?.trim()) &&
    Boolean(
      node.gateway && isGatewayProviderAllowed(node.gateway, modelProvider)
    ) &&
    isAIRouterLegacyGatewayProtocolAllowed(node, protocol) &&
    Boolean(
      resolveAIRouterGatewayHandlerConfig({
        protocol,
        modelProvider,
      })
    )
  );
}

export function isAIGatewayEligibleForAIRouter(
  gateway: AIRouterGatewayEligibility | null | undefined
): boolean {
  return Boolean(gateway?.modelApiKey?.trim());
}

function getAIRouterNodeProvider(
  node: AIRouterNodeEligibility
): string | null {
  const provider = node.provider?.trim();

  if (provider) {
    return provider;
  }

  return getLegacyAIRouterGatewayMetadata(node.gateway).modelProvider;
}

function isAIRouterLegacyGatewayProtocolAllowed(
  node: AIRouterNodeEligibility,
  protocol: string
) {
  if (node.provider?.trim()) {
    return true;
  }

  const modelProtocols = getLegacyAIRouterGatewayMetadata(
    node.gateway
  ).modelProtocols;

  return modelProtocols.length === 0 || modelProtocols.includes(protocol);
}

function getLegacyAIRouterGatewayMetadata(
  gateway: AIRouterGatewayEligibility | null | undefined
): {
  modelProvider: string | null;
  modelProtocols: string[];
} {
  const legacyGateway = gateway as
    | (AIRouterGatewayEligibility & {
        modelProvider?: string | null;
        modelProtocols?: string[] | null;
      })
    | null
    | undefined;

  return {
    modelProvider: legacyGateway?.modelProvider?.trim() || null,
    modelProtocols: legacyGateway?.modelProtocols ?? [],
  };
}

export function selectEligibleAIRouterNodes<T extends AIRouterNodeEligibility>(
  nodes: T[],
  protocol: string
): T[] {
  return nodes
    .filter((node) => isAIRouterNodeEligibleForProtocol(node, protocol))
    .sort((a, b) => a.order - b.order);
}

export function selectAIRouterTierAttemptNodes<
  T extends AIRouterNodeEligibility,
>(
  nodes: T[],
  protocol: string,
  random = Math.random
): T[] {
  const eligibleNodes = selectEligibleAIRouterNodes(nodes, protocol);

  return orderNodesByWeightedRandom(eligibleNodes, random);
}

function orderNodesByWeightedRandom<T extends AIRouterNodeEligibility>(
  nodes: T[],
  random: () => number
): T[] {
  const remaining = [...nodes];
  const ordered: T[] = [];

  while (remaining.length > 0) {
    const totalWeight = remaining.reduce(
      (sum, node) => sum + normalizeAIRouterNodeWeight(node.weight),
      0
    );

    if (totalWeight <= 0) {
      ordered.push(...remaining.sort((a, b) => a.order - b.order));
      break;
    }

    const target = random() * totalWeight;
    let cursor = 0;
    let selectedIndex = remaining.length - 1;

    for (let i = 0; i < remaining.length; i += 1) {
      cursor += normalizeAIRouterNodeWeight(remaining[i].weight);

      if (target < cursor) {
        selectedIndex = i;
        break;
      }
    }

    const [selectedNode] = remaining.splice(selectedIndex, 1);
    ordered.push(selectedNode);
  }

  return ordered;
}

function normalizeAIRouterNodeWeight(weight: number | null | undefined) {
  if (typeof weight !== 'number' || !Number.isFinite(weight)) {
    return 100;
  }

  return Math.max(0, Math.round(weight));
}

export interface AIRouterFailure {
  statusCode?: number;
  errorType?: 'network' | 'timeout' | 'unknown';
  retryableStatusCodes?: number[];
}

const DEFAULT_RETRYABLE_STATUS_CODES = new Set([429, 500, 502, 503, 504, 529]);

export function isAIRouterRetryableFailure({
  statusCode,
  errorType,
  retryableStatusCodes,
}: AIRouterFailure): boolean {
  if (errorType === 'network' || errorType === 'timeout') {
    return true;
  }

  if (typeof statusCode !== 'number') {
    return false;
  }

  if (DEFAULT_RETRYABLE_STATUS_CODES.has(statusCode)) {
    return true;
  }

  return retryableStatusCodes?.includes(statusCode) ?? false;
}

interface AIRouterHandlerOptions {
  businessAttempt?: BusinessChatAttempt;
  baseUrl?: string;
  modelProvider?: string;
  isCustomRoute?: boolean;
  header?: (req: Request) => Record<string, string>;
}

export type AIRouterRuntimeAttemptRunner = (
  args: RunAIRouterAttemptsArgs
) => Promise<{
  result: AIRouterAttemptResult | null;
  finalResult: AIRouterAttemptResult | null;
  log: unknown;
  attempts: AIRouterAttemptSummary[];
}>;

interface AIRouterRuntimeHandlerOptions {
  runAttempts?: AIRouterRuntimeAttemptRunner;
}

export type AIRouterGatewayHandlerBuilder =
  | 'openai-chat'
  | 'openai-responses'
  | 'anthropic-messages';

export interface AIRouterGatewayHandlerConfig {
  builder: AIRouterGatewayHandlerBuilder;
  options: AIRouterHandlerOptions;
}

export function resolveAIRouterGatewayHandlerConfig(args: {
  protocol: string;
  modelProvider?: string | null;
}): AIRouterGatewayHandlerConfig | null {
  const modelProvider = args.modelProvider?.trim();

  if (!isAIRouterProtocol(args.protocol) || !modelProvider) {
    return null;
  }

  if (args.protocol === AI_ROUTER_PROTOCOLS.OPENAI_CHAT) {
    if (modelProvider === 'openai') {
      return {
        builder: 'openai-chat',
        options: {
          modelProvider: 'openai',
        },
      };
    }

    if (modelProvider === 'deepseek') {
      return {
        builder: 'openai-chat',
        options: {
          baseUrl: providerBaseUrls.deepseek,
          modelProvider: 'deepseek',
        },
      };
    }

    if (modelProvider === 'anthropic') {
      return {
        builder: 'openai-chat',
        options: {
          baseUrl: providerBaseUrls.anthropic + '/',
          modelProvider: 'anthropic',
        },
      };
    }

    if (modelProvider === 'openrouter') {
      return {
        builder: 'openai-chat',
        options: {
          baseUrl: providerBaseUrls.openrouter,
          modelProvider: 'openrouter',
          header: buildOpenRouterHeaders,
        },
      };
    }

    if (modelProvider === 'custom') {
      return {
        builder: 'openai-chat',
        options: {
          isCustomRoute: true,
        },
      };
    }
  }

  if (args.protocol === AI_ROUTER_PROTOCOLS.OPENAI_RESPONSES) {
    if (modelProvider === 'openai') {
      return {
        builder: 'openai-responses',
        options: {
          modelProvider: 'openai',
        },
      };
    }

    if (modelProvider === 'custom') {
      return {
        builder: 'openai-responses',
        options: {
          isCustomRoute: true,
        },
      };
    }
  }

  if (args.protocol === AI_ROUTER_PROTOCOLS.ANTHROPIC_MESSAGES) {
    if (modelProvider === 'anthropic') {
      return {
        builder: 'anthropic-messages',
        options: {
          baseUrl: providerBaseUrls.anthropic,
          modelProvider: 'anthropic',
        },
      };
    }

    if (modelProvider === 'openrouter') {
      return {
        builder: 'anthropic-messages',
        options: {
          baseUrl: providerBaseUrls.openrouter,
          modelProvider: 'openrouter',
          header: buildOpenRouterHeaders,
        },
      };
    }

    if (modelProvider === 'custom') {
      return {
        builder: 'anthropic-messages',
        options: {
          isCustomRoute: true,
        },
      };
    }
  }

  return null;
}

export interface AIRouterAttemptSummary {
  gatewayId: string;
  gatewayLogId?: string;
  statusCode?: number;
  retryable: boolean;
  errorType?: string;
  message?: string;
}

export function serializeAIRouterAttemptErrors(
  attempts: AIRouterAttemptSummary[]
) {
  return attempts
    .filter(
      (attempt) => attempt.message || attempt.statusCode || attempt.errorType
    )
    .map((attempt) =>
      compactObject({
        gatewayId: attempt.gatewayId,
        gatewayLogId: attempt.gatewayLogId,
        statusCode: attempt.statusCode,
        retryable: attempt.retryable,
        errorType: attempt.errorType,
        message: attempt.message,
      })
    );
}

export interface AIRouterAttemptNode extends AIRouterNodeEligibility {
  id: string;
  routerId?: string | null;
  gatewayId: string;
  provider?: string | null;
  weight?: number | null;
  modelOverride?: string | null;
  timeoutMs?: number | null;
  retryableStatusCodes?: number[];
  failOnEmptyContent?: boolean | null;
  circuitFailureThreshold?: number | null;
  circuitCooldownMs?: number | null;
  gateway: (AIRouterGatewayEligibility & { id: string }) | null;
}

export interface AIRouterAttemptTier<
  TNode extends AIRouterAttemptNode = AIRouterAttemptNode,
> {
  id: string;
  order: number;
  nodes: TNode[];
}

export interface AIRouterAttemptResult {
  zeroDataRetention?: boolean;
  ok: boolean;
  committed: boolean;
  streamedToClient?: boolean;
  gatewayId: string;
  logId?: string;
  statusCode?: number;
  response?: BufferedResponseSnapshot;
  deferredStreamTrailingChunk?: Buffer;
  chatStreamMeta?: AIRouterChatStreamMeta;
  failure?: {
    message: string;
    errorType?: 'network' | 'timeout' | 'upstream' | 'unknown' | string;
  };
}

interface AIRouterAttemptExecutionArgs<
  TNode extends AIRouterAttemptNode = AIRouterAttemptNode,
> {
  node: TNode;
  businessAttempt?: BusinessChatAttempt;
  payload: Record<string, unknown>;
}

interface AIRouterModelsListArgs<
  TNode extends AIRouterAttemptNode = AIRouterAttemptNode,
> {
  node: TNode;
}

interface AIRouterRuntimeRouter<
  TNode extends AIRouterAttemptNode = AIRouterAttemptNode,
> {
  id: string;
  tiers?: AIRouterAttemptTier<TNode>[];
  nodes?: TNode[];
}

interface RunAIRouterAttemptsArgs<
  TNode extends AIRouterAttemptNode = AIRouterAttemptNode,
  TLog = unknown,
> {
  workspaceId: string;
  routerId: string;
  protocol: AIRouterProtocol;
  requestPayload: Record<string, unknown>;
  executeAttempt: (
    args: AIRouterAttemptExecutionArgs<TNode>
  ) => Promise<AIRouterAttemptResult>;
  loadRouter?: () => Promise<AIRouterRuntimeRouter<TNode> | null>;
  createLog?: (data: Prisma.AIRouterLogsUncheckedCreateInput) => Promise<TLog>;
  now?: () => number;
  random?: () => number;
  circuitBreaker?: AIRouterCircuitBreaker;
  callerUserId?: string;
  resolveCallerUserId?: () => Promise<string>;
}

export async function getAIRouterNodeCircuitStatuses(
  nodes: AIRouterCircuitNodeConfig[],
  now = Date.now(),
  circuitBreaker = aiRouterCircuitBreaker
): Promise<AIRouterCircuitStatus[]> {
  return circuitBreaker.getStatuses(nodes, now);
}

export async function acquireAIRouterNodeCircuitAttempt(
  node: AIRouterCircuitNodeConfig,
  options?: {
    now?: number;
    circuitBreaker?: AIRouterCircuitBreaker;
  }
): Promise<AIRouterCircuitAttemptLease> {
  return (options?.circuitBreaker ?? aiRouterCircuitBreaker).tryAcquireAttempt(
    node,
    options?.now ?? Date.now()
  );
}

export async function releaseAIRouterNodeCircuitProbe(
  nodeId: string,
  circuitBreaker = aiRouterCircuitBreaker
): Promise<void> {
  await circuitBreaker.releaseProbe(nodeId);
}

export async function recordAIRouterNodeCircuitSuccess(
  node: AIRouterCircuitNodeConfig,
  circuitBreaker = aiRouterCircuitBreaker
): Promise<void> {
  await circuitBreaker.recordSuccess(node);
}

export async function recordAIRouterNodeCircuitFailure(
  node: AIRouterCircuitNodeConfig,
  options?: AIRouterCircuitFailureOptions & {
    circuitBreaker?: AIRouterCircuitBreaker;
  }
): Promise<AIRouterCircuitStatus> {
  return (options?.circuitBreaker ?? aiRouterCircuitBreaker).recordFailure(
    node,
    options
  );
}

export async function resetAIRouterCircuitBreaker(
  options?: {
    nodeId?: string;
    nodeIds?: string[];
    routerId?: string;
    circuitBreaker?: AIRouterCircuitBreaker;
  }
): Promise<number> {
  const breaker = options?.circuitBreaker ?? aiRouterCircuitBreaker;

  if (options?.nodeId) {
    return (await breaker.resetNode(options.nodeId)) ? 1 : 0;
  }

  let resetCount = 0;

  if (options?.nodeIds && options.nodeIds.length > 0) {
    resetCount += await breaker.resetNodes(options.nodeIds);
  }

  if (options?.routerId) {
    resetCount += await breaker.resetRouter(options.routerId);
    return resetCount;
  }

  if (options?.nodeIds) {
    return resetCount;
  }

  await breaker.clear();
  return 0;
}

export interface AIRouterModelsDiscoveryFailure {
  gatewayId: string;
  message: string;
}

interface RunAIRouterModelsDiscoveryArgs<
  TNode extends AIRouterAttemptNode = AIRouterAttemptNode,
> {
  workspaceId: string;
  routerId: string;
  protocol: AIRouterProtocol;
  loadRouter?: () => Promise<AIRouterRuntimeRouter<TNode> | null>;
  listModels: (args: AIRouterModelsListArgs<TNode>) => Promise<unknown[]>;
}

export async function runAIRouterAttempts<
  TNode extends AIRouterAttemptNode = AIRouterAttemptNode,
  TLog = unknown,
>(
  args: RunAIRouterAttemptsArgs<TNode, TLog>
): Promise<{
  result: AIRouterAttemptResult | null;
  finalResult: AIRouterAttemptResult | null;
  log: TLog;
  attempts: AIRouterAttemptSummary[];
}> {
  const now = args.now ?? Date.now;
  const start = now();
  const loadRouter =
    args.loadRouter ??
    (async () =>
      (await prisma.aIRouter.findFirst({
        where: {
          id: args.routerId,
          workspaceId: args.workspaceId,
          enabled: true,
        },
        include: {
          tiers: {
            include: {
              nodes: {
                include: nodeGatewayInclude,
                orderBy: {
                  order: 'asc',
                },
              },
            },
            orderBy: {
              order: 'asc',
            },
          },
        },
      })) as AIRouterRuntimeRouter<TNode> | null);
  const createLog =
    args.createLog ??
    (async (data: Prisma.AIRouterLogsUncheckedCreateInput) =>
      (await prisma.aIRouterLogs.create({
        data,
      })) as TLog);

  const router = await loadRouter();

  if (!router) {
    throw new AIRouterRuntimeError(
      404,
      'not_found',
      'AI Router not found or disabled'
    );
  }

  const tiers = getAIRouterRuntimeTiers(router);
  const attempts: AIRouterAttemptSummary[] = [];
  let finalResult: AIRouterAttemptResult | null = null;
  const circuitBreaker = args.circuitBreaker ?? aiRouterCircuitBreaker;
  const toCircuitNode = (node: TNode): AIRouterCircuitNodeConfig => ({
    id: node.id,
    routerId: node.routerId ?? args.routerId,
    circuitFailureThreshold: node.circuitFailureThreshold,
    circuitCooldownMs: node.circuitCooldownMs,
  });

  if (tiers.length === 0) {
    const log = await createLog(
      buildAIRouterLogData({
        workspaceId: args.workspaceId,
        routerId: args.routerId,
        protocol: args.protocol,
        status: AIRouterLogsStatus.Failed,
        attempts,
        duration: now() - start,
      })
    );

    return {
      result: null,
      finalResult: null,
      log,
      attempts,
    };
  }

  const skippedCoolingCandidates: Array<{
    node: TNode;
    tierIndex: number;
    nodeIndex: number;
    cooldownUntil: number;
  }> = [];

  const attemptNode = async (
    node: TNode,
    options: { isProbe: boolean; forcedFallback: boolean }
  ): Promise<
    | {
        done: true;
        output: {
          result: AIRouterAttemptResult;
          finalResult: AIRouterAttemptResult;
          log: TLog;
          attempts: AIRouterAttemptSummary[];
        };
      }
    | { done: false }
  > => {
    const circuitNode = toCircuitNode(node);
    const payload = applyAIRouterModelOverride(
      args.requestPayload,
      node.modelOverride
    );
    let settledCircuit = false;
    let result: AIRouterAttemptResult;

    try {
      result = await args.executeAttempt({
        node,
        payload,
      });
    } catch (error) {
      if (options.isProbe) {
        await circuitBreaker.releaseProbe(circuitNode.id);
      }
      throw error;
    }

    finalResult = result;
    const logMessage =
      node.gateway?.zeroDataRetention || result.zeroDataRetention
        ? undefined
        : result.failure?.message;
    const retryable =
      result.ok ||
      result.failure?.errorType === 'client_aborted' ||
      result.failure?.errorType === 'auth'
        ? false
        : isAIRouterRetryableFailure({
            statusCode: result.statusCode,
            errorType: toAIRouterRetryableErrorType(result.failure?.errorType),
            retryableStatusCodes: node.retryableStatusCodes,
          });

    if (result.ok) {
      await circuitBreaker.recordSuccess(circuitNode);
      settledCircuit = true;
    } else if (retryable) {
      await circuitBreaker.recordFailure(circuitNode, {
        now: now(),
        errorMessage:
          logMessage ??
          (result.statusCode ? `HTTP ${result.statusCode}` : undefined),
        isProbe: options.isProbe,
        forcedFallback: options.forcedFallback,
      });
      settledCircuit = true;
    }

    if (!settledCircuit && options.isProbe) {
      await circuitBreaker.releaseProbe(circuitNode.id);
    }

    attempts.push({
      gatewayId: result.gatewayId,
      gatewayLogId: result.logId,
      statusCode: result.statusCode,
      retryable,
      errorType: result.failure?.errorType,
      message: logMessage,
    });

    if (result.ok || result.committed || !retryable) {
      const status = result.ok
        ? AIRouterLogsStatus.Success
        : result.committed
          ? AIRouterLogsStatus.Partial
          : AIRouterLogsStatus.Failed;
      const log = await createLog(
        buildAIRouterLogData({
          workspaceId: args.workspaceId,
          routerId: args.routerId,
          protocol: args.protocol,
          status,
          attempts,
          finalAttempt: attempts[attempts.length - 1],
          duration: now() - start,
        })
      );

      return {
        done: true,
        output: {
          result,
          finalResult: result,
          log,
          attempts,
        },
      };
    }

    return { done: false };
  };

  let resolvedCallerUserId = args.callerUserId;
  const tierEligibleNodes = tiers.map((tier) =>
    selectEligibleAIRouterNodes(tier.nodes, args.protocol)
  );
  const totalEligibleNodes = tierEligibleNodes.reduce(
    (sum, nodes) => sum + nodes.length,
    0
  );
  const hasRestrictedEligibleNode = tierEligibleNodes.some((nodes) =>
    nodes.some((node) => (node.gateway?.allowedUserIds?.length ?? 0) > 0)
  );

  if (
    hasRestrictedEligibleNode &&
    resolvedCallerUserId === undefined &&
    args.resolveCallerUserId
  ) {
    resolvedCallerUserId = await args.resolveCallerUserId();
  }

  const authorizedTierNodes =
    resolvedCallerUserId === undefined
      ? tierEligibleNodes
      : tierEligibleNodes.map((nodes) =>
          nodes.filter((node) =>
            isAIGatewayUserAllowed(node.gateway, resolvedCallerUserId!)
          )
        );
  const totalAuthorizedNodes = authorizedTierNodes.reduce(
    (sum, nodes) => sum + nodes.length,
    0
  );

  if (totalEligibleNodes > 0 && totalAuthorizedNodes === 0) {
    throw new AIRouterRuntimeError(403, 'forbidden', 'Gateway access denied.');
  }

  for (
    let tierIndex = 0;
    tierIndex < authorizedTierNodes.length;
    tierIndex += 1
  ) {
    const nodes = selectAIRouterTierAttemptNodes(
      authorizedTierNodes[tierIndex],
      args.protocol,
      args.random
    );

    for (let nodeIndex = 0; nodeIndex < nodes.length; nodeIndex += 1) {
      const node = nodes[nodeIndex];
      const attemptTime = now();
      const lease = await circuitBreaker.tryAcquireAttempt(
        toCircuitNode(node),
        attemptTime
      );

      if (!lease.allowed) {
        skippedCoolingCandidates.push({
          node,
          tierIndex,
          nodeIndex,
          cooldownUntil: lease.cooldownUntil ?? attemptTime,
        });
        continue;
      }

      const outcome = await attemptNode(node, {
        isProbe: lease.isProbe,
        forcedFallback: false,
      });

      if (outcome.done) {
        return outcome.output;
      }
    }
  }

  if (attempts.length === 0 && skippedCoolingCandidates.length > 0) {
    const fallbackCandidates = [...skippedCoolingCandidates].sort((a, b) => {
      if (a.cooldownUntil !== b.cooldownUntil) {
        return a.cooldownUntil - b.cooldownUntil;
      }

      if (a.tierIndex !== b.tierIndex) {
        return a.tierIndex - b.tierIndex;
      }

      return a.nodeIndex - b.nodeIndex;
    });

    for (const candidate of fallbackCandidates) {
      const outcome = await attemptNode(candidate.node, {
        isProbe: false,
        forcedFallback: true,
      });

      if (outcome.done) {
        return outcome.output;
      }
    }
  }

  const log = await createLog(
    buildAIRouterLogData({
      workspaceId: args.workspaceId,
      routerId: args.routerId,
      protocol: args.protocol,
      status: AIRouterLogsStatus.Failed,
      attempts,
      finalAttempt: attempts[attempts.length - 1],
      duration: now() - start,
    })
  );

  return {
    result: null,
    finalResult,
    log,
    attempts,
  };
}

export async function runAIRouterModelsDiscovery<
  TNode extends AIRouterAttemptNode = AIRouterAttemptNode,
>(
  args: RunAIRouterModelsDiscoveryArgs<TNode>
): Promise<{
  models: unknown[];
  failures: AIRouterModelsDiscoveryFailure[];
  gatewayCount: number;
}> {
  const loadRouter =
    args.loadRouter ??
    (async () =>
      (await prisma.aIRouter.findFirst({
        where: {
          id: args.routerId,
          workspaceId: args.workspaceId,
          enabled: true,
        },
        include: {
          tiers: {
            include: {
              nodes: {
                include: nodeGatewayInclude,
                orderBy: {
                  order: 'asc',
                },
              },
            },
            orderBy: {
              order: 'asc',
            },
          },
        },
      })) as AIRouterRuntimeRouter<TNode> | null);

  const router = await loadRouter();

  if (!router) {
    throw new AIRouterRuntimeError(
      404,
      'not_found',
      'AI Router not found or disabled'
    );
  }

  const models: unknown[] = [];
  const modelIds = new Set<string>();
  const failures: AIRouterModelsDiscoveryFailure[] = [];
  let gatewayCount = 0;
  let deniedCount = 0;

  for (const tier of getAIRouterRuntimeTiers(router)) {
    const nodes = selectEligibleAIRouterNodes(tier.nodes, args.protocol);

    for (const node of nodes) {
      gatewayCount += 1;

      try {
        const nodeModels = await args.listModels({ node });

        for (const model of nodeModels) {
          const modelId = getAIRouterModelId(model);

          if (!modelId || modelIds.has(modelId)) {
            continue;
          }

          modelIds.add(modelId);
          models.push(model);
        }
      } catch (error) {
        if (error instanceof AIRouterRuntimeError) {
          throw error;
        }
        if (isAIGatewayAuthError(error) && error.status === 403) {
          deniedCount += 1;
          continue;
        }

        failures.push({
          gatewayId: node.gatewayId,
          message: error instanceof Error ? error.message : 'Unknown error',
        });
      }
    }
  }

  if (gatewayCount > 0 && deniedCount === gatewayCount) {
    throw new AIRouterRuntimeError(403, 'forbidden', 'Gateway access denied.');
  }

  return {
    models,
    failures,
    gatewayCount,
  };
}

function getAIRouterRuntimeTiers<TNode extends AIRouterAttemptNode>(
  router: AIRouterRuntimeRouter<TNode>
): AIRouterAttemptTier<TNode>[] {
  if (router.tiers && router.tiers.length > 0) {
    return [...router.tiers].sort((a, b) => a.order - b.order);
  }

  if (router.nodes && router.nodes.length > 0) {
    return [
      {
        id: 'default',
        order: 0,
        nodes: router.nodes,
      },
    ];
  }

  return [];
}

export interface AIRouterResponsesWebSocketCandidate {
  node: AIRouterAttemptNode;
  modelProvider: 'openai' | 'custom';
  forcedFallback?: boolean;
}

export async function resolveAIRouterResponsesWebSocketCandidates(args: {
  workspaceId: string;
  routerId: string;
  userId?: string;
  random?: () => number;
  now?: () => number;
  circuitBreaker?: AIRouterCircuitBreaker;
}): Promise<AIRouterResponsesWebSocketCandidate[]> {
  const router = (await prisma.aIRouter.findFirst({
    where: {
      id: args.routerId,
      workspaceId: args.workspaceId,
      enabled: true,
    },
    include: {
      tiers: {
        include: {
          nodes: {
            include: nodeGatewayInclude,
            orderBy: { order: 'asc' },
          },
        },
        orderBy: { order: 'asc' },
      },
    },
  })) as AIRouterRuntimeRouter | null;

  if (!router) {
    throw new AIRouterRuntimeError(
      404,
      'not_found',
      'AI Router not found or disabled'
    );
  }

  const now = args.now ?? Date.now;
  const currentTime = now();
  const circuitBreaker = args.circuitBreaker ?? aiRouterCircuitBreaker;
  const readyCandidates: AIRouterResponsesWebSocketCandidate[] = [];
  const coolingCandidates: Array<{
    candidate: AIRouterResponsesWebSocketCandidate;
    tierIndex: number;
    nodeIndex: number;
    cooldownUntil: number;
  }> = [];

  const tiers = getAIRouterRuntimeTiers(router);
  const eligibleEntries: Array<{
    node: AIRouterAttemptNode;
    modelProvider: 'openai' | 'custom';
    circuitNode: AIRouterCircuitNodeConfig;
    tierIndex: number;
    nodeIndex: number;
  }> = [];

  let eligibleCountBeforeAuth = 0;

  for (let tierIndex = 0; tierIndex < tiers.length; tierIndex += 1) {
    const tier = tiers[tierIndex];
    const nodes = selectAIRouterTierAttemptNodes(
      tier.nodes,
      AI_ROUTER_PROTOCOLS.OPENAI_RESPONSES,
      args.random
    );

    for (let nodeIndex = 0; nodeIndex < nodes.length; nodeIndex += 1) {
      const node = nodes[nodeIndex];
      const modelProvider = getAIRouterNodeProvider(node);

      if (modelProvider !== 'openai' && modelProvider !== 'custom') {
        continue;
      }

      eligibleCountBeforeAuth += 1;

      if (
        args.userId !== undefined &&
        !isAIGatewayUserAllowed(node.gateway, args.userId)
      ) {
        continue;
      }

      eligibleEntries.push({
        node,
        modelProvider,
        circuitNode: {
          id: node.id,
          routerId: node.routerId ?? args.routerId,
          circuitFailureThreshold: node.circuitFailureThreshold,
          circuitCooldownMs: node.circuitCooldownMs,
        },
        tierIndex,
        nodeIndex,
      });
    }
  }

  if (eligibleCountBeforeAuth > 0 && eligibleEntries.length === 0) {
    throw new AIRouterRuntimeError(403, 'forbidden', 'Gateway access denied.');
  }

  const statuses = await circuitBreaker.getStatuses(
    eligibleEntries.map((entry) => entry.circuitNode),
    currentTime
  );

  for (let index = 0; index < eligibleEntries.length; index += 1) {
    const entry = eligibleEntries[index];
    const status = statuses[index];
    const attemptable =
      status.state === 'closed' ||
      (status.state === 'half-open' && !status.probeInFlight);

    if (attemptable) {
      readyCandidates.push({
        node: entry.node,
        modelProvider: entry.modelProvider,
      });
    } else {
      coolingCandidates.push({
        candidate: {
          node: entry.node,
          modelProvider: entry.modelProvider,
          forcedFallback: true,
        },
        tierIndex: entry.tierIndex,
        nodeIndex: entry.nodeIndex,
        cooldownUntil: status.cooldownUntil ?? currentTime,
      });
    }
  }

  if (readyCandidates.length > 0) {
    return readyCandidates;
  }

  return coolingCandidates
    .sort((a, b) => {
      if (a.cooldownUntil !== b.cooldownUntil) {
        return a.cooldownUntil - b.cooldownUntil;
      }

      if (a.tierIndex !== b.tierIndex) {
        return a.tierIndex - b.tierIndex;
      }

      return a.nodeIndex - b.nodeIndex;
    })
    .map((entry) => entry.candidate);
}

export function buildAIRouterOpenAIChatHandler(
  options?: AIRouterRuntimeHandlerOptions
): RequestHandler {
  return buildAIRouterRuntimeHandler({
    protocol: AI_ROUTER_PROTOCOLS.OPENAI_CHAT,
    schema: openaiRequestSchema,
    runAttempts: options?.runAttempts,
  });
}

export function buildAIRouterOpenAIResponsesHandler(
  options?: AIRouterRuntimeHandlerOptions
): RequestHandler {
  return buildAIRouterRuntimeHandler({
    protocol: AI_ROUTER_PROTOCOLS.OPENAI_RESPONSES,
    schema: openaiResponsesRequestSchema,
    runAttempts: options?.runAttempts,
  });
}

export function buildAIRouterAnthropicMessagesHandler(
  options?: AIRouterRuntimeHandlerOptions
): RequestHandler {
  return buildAIRouterRuntimeHandler({
    protocol: AI_ROUTER_PROTOCOLS.ANTHROPIC_MESSAGES,
    schema: anthropicRequestSchema,
    runAttempts: options?.runAttempts,
  });
}

export function buildAIRouterOpenAIModelsHandler(): RequestHandler {
  return buildAIRouterModelsHandler({
    protocol: AI_ROUTER_PROTOCOLS.OPENAI_CHAT,
    responseFormat: 'openai',
  });
}

export function buildAIRouterAnthropicModelsHandler(): RequestHandler {
  return buildAIRouterModelsHandler({
    protocol: AI_ROUTER_PROTOCOLS.ANTHROPIC_MESSAGES,
    responseFormat: 'anthropic',
  });
}

export async function resolveAIRouterAuthorizedUser(
  workspaceId: string,
  requestApiKey: string
) {
  if (!requestApiKey) {
    throw new AIRouterRuntimeError(
      401,
      'authentication_error',
      'API key is required.'
    );
  }

  let user: Awaited<ReturnType<typeof verifyUserApiKey>>;
  try {
    user = await verifyUserApiKey(requestApiKey);
  } catch (error) {
    const statusCode = (error as { status?: unknown })?.status;
    if (typeof statusCode === 'number' && statusCode >= 400 && statusCode < 500) {
      throw new AIRouterRuntimeError(
        statusCode,
        'authentication_error',
        error instanceof Error ? error.message : 'Invalid API key.'
      );
    }
    throw error;
  }

  if (
    !isApiKeyWorkspaceAuthorized(workspaceId, user) ||
    !(await getWorkspaceUser(workspaceId, user.id))
  ) {
    throw new AIRouterRuntimeError(
      403,
      'forbidden',
      'Workspace access denied.'
    );
  }

  return user;
}

function buildAIRouterModelsHandler(args: {
  protocol: AIRouterProtocol;
  responseFormat: 'openai' | 'anthropic';
}): RequestHandler {
  return async (req, res) => {
    const { workspaceId, routerId } = z
      .object({
        workspaceId: z.string(),
        routerId: z.string(),
      })
      .parse(req.params);
    const requestApiKey = getAIRouterModelsRequestApiKey(
      req,
      args.responseFormat
    );
    let verifyRequestApiKeyPromise:
      | Promise<Awaited<ReturnType<typeof verifyUserApiKey>>>
      | undefined;
    const verifyRequestApiKey = () => {
      verifyRequestApiKeyPromise ??= resolveAIRouterAuthorizedUser(
        workspaceId,
        requestApiKey
      );

      return verifyRequestApiKeyPromise;
    };

    try {
      const result = await runAIRouterModelsDiscovery({
        workspaceId,
        routerId,
        protocol: args.protocol,
        listModels: ({ node }) =>
          listAIRouterNodeModels({
            req,
            node,
            responseFormat: args.responseFormat,
            requestApiKey,
            verifyRequestApiKey,
          }),
      });

      if (result.gatewayCount === 0) {
        res.status(503).json({
          error: {
            message: 'No eligible AI Router nodes are available',
            type: 'router_unavailable',
          },
        });
        return;
      }

      if (result.models.length === 0 && result.failures.length > 0) {
        res.status(502).json({
          error: {
            message: 'AI Router failed to discover models from every gateway',
            type: 'router_failed',
          },
        });
        return;
      }

      if (args.responseFormat === 'anthropic') {
        res.json(formatAnthropicModelsList(result.models));
        return;
      }

      res.json({
        object: 'list',
        data: result.models,
      });
    } catch (error) {
      if (error instanceof AIRouterRuntimeError) {
        res.status(error.statusCode).json({
          error: {
            message: error.message,
            type: error.type,
          },
        });
        return;
      }

      throw error;
    }
  };
}

async function listAIRouterNodeModels(args: {
  req: Request;
  node: AIRouterAttemptNode;
  responseFormat: 'openai' | 'anthropic';
  requestApiKey: string;
  verifyRequestApiKey: () => Promise<
    Awaited<ReturnType<typeof verifyUserApiKey>>
  >;
}): Promise<unknown[]> {
  const modelProvider = getAIRouterNodeProvider(args.node);

  if (!modelProvider) {
    return [];
  }

  const gatewayApiKey = args.node.gateway?.modelApiKey?.trim();
  const modelApiKey = gatewayApiKey || args.requestApiKey;
  let boundBaseUrl: string | undefined;

  if (gatewayApiKey && args.node.gateway) {
    const user = await args.verifyRequestApiKey();
    if (!isAIGatewayUserAllowed(args.node.gateway, user.id)) {
      throw new AIGatewayAuthError(403, 'Gateway access denied.');
    }
    boundBaseUrl = getBoundGatewayBaseUrl(args.node.gateway, modelProvider);
  } else if ((args.node.gateway?.allowedUserIds?.length ?? 0) > 0) {
    throw new AIGatewayAuthError(403, 'Gateway access denied.');
  }

  if (
    modelProvider === 'anthropic' ||
    (args.responseFormat === 'anthropic' && modelProvider !== 'openrouter')
  ) {
    return listAIRouterAnthropicModels({
      req: args.req,
      node: args.node,
      modelProvider,
      modelApiKey,
      boundBaseUrl,
    });
  }

  return listAIRouterOpenAIModels({
    req: args.req,
    node: args.node,
    modelProvider,
    modelApiKey,
    boundBaseUrl,
  });
}

async function listAIRouterOpenAIModels(args: {
  req: Request;
  node: AIRouterAttemptNode;
  modelProvider: string;
  modelApiKey: string;
  boundBaseUrl?: string;
}): Promise<unknown[]> {
  const baseURL =
    args.boundBaseUrl ??
    resolveAIRouterOpenAIModelsBaseUrl(args.node, args.modelProvider);
  const Client =
    args.boundBaseUrl || (args.modelProvider === 'custom' && baseURL)
      ? CustomGatewayOpenAI
      : OpenAI;
  const openai = new Client({
    apiKey: args.modelApiKey,
    baseURL,
    defaultHeaders:
      args.modelProvider === 'openrouter'
        ? buildOpenRouterHeaders(args.req)
        : buildAIGatewayForwardHeaders(args.req),
  });
  const list = await openai.models.list();

  return list.data;
}

async function listAIRouterAnthropicModels(args: {
  req: Request;
  node: AIRouterAttemptNode;
  modelProvider: string;
  modelApiKey: string;
  boundBaseUrl?: string;
}): Promise<unknown[]> {
  const baseUrl =
    args.boundBaseUrl ??
    resolveAIRouterAnthropicModelsBaseUrl(args.node, args.modelProvider);
  const queryString = new URLSearchParams(
    args.req.query as Record<string, string>
  ).toString();
  const fetchImpl =
    args.boundBaseUrl || args.modelProvider !== 'anthropic'
      ? fetchAIGatewayUrl
      : fetch;
  const upstreamResponse = await fetchImpl(
    `${baseUrl}/models${queryString ? `?${queryString}` : ''}`,
    {
      method: 'GET',
      headers: {
        'content-type': 'application/json',
        'x-api-key': args.modelApiKey,
        'anthropic-version':
          String(args.req.headers['anthropic-version'] ?? '') || '2023-06-01',
        ...buildAIGatewayForwardHeaders(args.req),
      },
    }
  );

  if (!upstreamResponse.ok) {
    throw new Error(
      `Models discovery failed with status ${upstreamResponse.status}`
    );
  }

  const body = await upstreamResponse.json();

  return Array.isArray(body?.data) ? body.data : [];
}

function resolveAIRouterOpenAIModelsBaseUrl(
  node: AIRouterAttemptNode,
  modelProvider: string
) {
  if (modelProvider === 'deepseek') {
    return providerBaseUrls.deepseek;
  }

  if (modelProvider === 'openrouter') {
    return providerBaseUrls.openrouter;
  }

  if (modelProvider === 'custom') {
    return node.gateway?.customModelBaseUrl?.trim() || undefined;
  }

  return undefined;
}

function resolveAIRouterAnthropicModelsBaseUrl(
  node: AIRouterAttemptNode,
  modelProvider: string
) {
  if (modelProvider === 'anthropic') {
    return providerBaseUrls.anthropic;
  }

  const baseUrl = node.gateway?.customModelBaseUrl?.trim();

  if (baseUrl) {
    return baseUrl;
  }

  throw new Error('Custom gateway base URL is required for models discovery');
}

function getAIRouterModelsRequestApiKey(
  req: Request,
  responseFormat: 'openai' | 'anthropic'
) {
  if (responseFormat === 'anthropic' && req.headers?.['x-api-key']) {
    return String(req.headers['x-api-key']);
  }

  return String(req.headers?.authorization ?? '').replace(/^Bearer\s+/i, '');
}

function formatAnthropicModelsList(models: unknown[]) {
  const modelIds = models.flatMap((model) => {
    const modelId = getAIRouterModelId(model);

    return modelId ? [modelId] : [];
  });

  return {
    data: models,
    first_id: modelIds[0] ?? null,
    last_id: modelIds[modelIds.length - 1] ?? null,
    has_more: false,
  };
}

function getAIRouterModelId(model: unknown): string | null {
  if (!model || typeof model !== 'object') {
    return null;
  }

  const id = (model as Record<string, unknown>).id;

  return typeof id === 'string' && id ? id : null;
}

function buildAIRouterRuntimeHandler(args: {
  protocol: AIRouterProtocol;
  schema: z.ZodType<Record<string, unknown>>;
  runAttempts?: AIRouterRuntimeAttemptRunner;
}): RequestHandler {
  return trackAIGatewayHandler(async (req, res) => {
    const start = Date.now();
    const includeBodyMetadata = isAIRouterMetadataEnabled(req);
    const { workspaceId, routerId } = z
      .object({
        workspaceId: z.string(),
        routerId: z.string(),
      })
      .parse(req.params);

    try {
      const requestPayload = args.schema.parse(req.body);
      const stream = requestPayload.stream === true;
      let stopKeepAlive: (() => void) | undefined;
      let activeCanWriteHeartbeat = () => true;
      let deferredStreamCompletion: { trailingChunk?: Buffer } | undefined;

      if (stream) {
        setAIGatewayStreamHeaders(res);
        stopKeepAlive = startAIGatewayStreamKeepAlive(res, {
          writeInitial: true,
          canWrite: () => activeCanWriteHeartbeat(),
        });
      }

      try {
        const runAttempts = args.runAttempts ?? runAIRouterAttempts;
        const requestApiKey = getAIRouterModelsRequestApiKey(
          req,
          args.protocol === AI_ROUTER_PROTOCOLS.ANTHROPIC_MESSAGES
            ? 'anthropic'
            : 'openai'
        );
        let callerUserIdPromise: Promise<string> | undefined;
        const resolveCallerUserId = () => {
          callerUserIdPromise ??= resolveAIRouterAuthorizedUser(
            workspaceId,
            requestApiKey
          ).then((user) => user.id);

          return callerUserIdPromise;
        };
        const outcome = await runAttempts({
          workspaceId,
          routerId,
          protocol: args.protocol,
          requestPayload,
          resolveCallerUserId,
          executeAttempt: ({ node, payload, businessAttempt }) => {
            if (req.aborted || res.destroyed) {
              return Promise.resolve({
                ok: false,
                committed: false,
                gatewayId: node.gatewayId,
                statusCode: 499,
                failure: {
                  message:
                    'Client disconnected before attempting gateway request',
                  errorType: 'client_aborted',
                },
              });
            }

            const gatewayConfig = resolveAIRouterGatewayHandlerConfig({
              protocol: args.protocol,
              modelProvider: getAIRouterNodeProvider(node),
            });

            if (!gatewayConfig) {
              const modelProvider = getAIRouterNodeProvider(node);

              return Promise.resolve({
                ok: false,
                committed: false,
                gatewayId: node.gatewayId,
                statusCode: 400,
                failure: {
                  message: `AI Router provider ${modelProvider ?? 'unknown'} cannot serve protocol ${args.protocol}`,
                  errorType: 'unknown',
                },
              });
            }

            return executeAIRouterGatewayAttempt({
              req,
              res,
              protocol: args.protocol,
              stream,
              deferStreamEnd: stream && includeBodyMetadata,
              onDeferredStreamEnd: (trailingChunk) => {
                deferredStreamCompletion = { trailingChunk };
              },
              node,
              payload,
              gatewayConfig: businessAttempt
                ? {
                    ...gatewayConfig,
                    options: { ...gatewayConfig.options, businessAttempt },
                  }
                : gatewayConfig,
              onCommitHeartbeatGate: (canWrite) => {
                activeCanWriteHeartbeat = canWrite ?? (() => true);
              },
            });
          },
        });
        const result = outcome.result ?? outcome.finalResult;
        const lastAttempt = outcome.attempts[outcome.attempts.length - 1];
        const responseMetadata = buildAIRouterResponseMetadata({
          gatewayId: result?.gatewayId ?? lastAttempt?.gatewayId,
          log: outcome.log,
        });
        const bodyMetadata = includeBodyMetadata ? responseMetadata : undefined;
        const canReplayAttemptResponse = result
          ? shouldReplayAIRouterAttemptResponse(result)
          : false;

        if (result?.failure?.errorType === 'client_aborted') {
          return;
        }

        if (result?.streamedToClient) {
          stopKeepAlive?.();
          deferredStreamCompletion = undefined;
          if (!res.writableEnded && !res.destroyed) {
            if (result.ok) {
              if (bodyMetadata) {
                res.write(
                  formatAIRouterStreamMetadataChunk(
                    args.protocol,
                    bodyMetadata,
                    result.chatStreamMeta
                  )
                );
              }
              if (result.deferredStreamTrailingChunk) {
                res.write(result.deferredStreamTrailingChunk);
              }
              res.flush?.();
              res.end();
            } else if (typeof res.destroy === 'function') {
              res.destroy();
            } else {
              res.end();
            }
          }
          return;
        }

        if (result?.response && result.ok && canReplayAttemptResponse) {
          replayBufferedResponse(result.response, res, {
            protocol: args.protocol,
            headersMetadata: responseMetadata,
            bodyMetadata,
            chatStreamMeta: result.chatStreamMeta,
          });
          return;
        }

        if (
          result?.response &&
          !result.committed &&
          !stream &&
          canReplayAttemptResponse
        ) {
          replayBufferedResponse(result.response, res, {
            protocol: args.protocol,
            headersMetadata: responseMetadata,
            bodyMetadata,
          });
          return;
        }

        if (
          result?.response &&
          !result.committed &&
          stream &&
          canReplayAttemptResponse
        ) {
          writeAIRouterStreamError(
            res,
            args.protocol,
            result.failure?.message ?? getBufferedFailureMessage(result.response),
            'router_failed',
            bodyMetadata
          );
          return;
        }

        if (outcome.attempts.length === 0) {
          writeAIRouterRuntimeErrorResponse({
            res,
            protocol: args.protocol,
            stream,
            statusCode: 503,
            message: 'No eligible AI Router nodes are available',
            type: 'router_unavailable',
            headersMetadata: responseMetadata,
            bodyMetadata,
          });
          return;
        }

        writeAIRouterRuntimeErrorResponse({
          res,
          protocol: args.protocol,
          stream,
          statusCode: lastAttempt?.statusCode ?? 502,
          message:
            result?.failure?.message ??
            lastAttempt?.message ??
            'AI Router exhausted all gateway attempts',
          type: 'router_failed',
          headersMetadata: responseMetadata,
          bodyMetadata,
        });
      } catch (error) {
        if (deferredStreamCompletion) {
          stopKeepAlive?.();
          logger.warn(
            '[ai-router] failed to finalize deferred stream metadata after upstream completion',
            error
          );
          if (!res.writableEnded && !res.destroyed) {
            if (deferredStreamCompletion.trailingChunk) {
              res.write(deferredStreamCompletion.trailingChunk);
            }
            res.flush?.();
            res.end();
          }
          return;
        }
        throw error;
      } finally {
        stopKeepAlive?.();
      }
    } catch (error) {
      if (error instanceof z.ZodError) {
        const message = formatAIRouterValidationError(error);

        const routerLogId = await createAIRouterRuntimeFailureLog({
          workspaceId,
          routerId,
          protocol: args.protocol,
          statusCode: 400,
          errorType: 'validation',
          message,
          duration: Date.now() - start,
        });
        const errorMetadata = buildAIRouterResponseMetadata({
          log: routerLogId ? { id: routerLogId } : undefined,
        });

        applyAIRouterResponseHeaders(res, errorMetadata);
        res.status(400).json({
          error: {
            message,
            type: 'invalid_request',
          },
          ...(includeBodyMetadata && errorMetadata
            ? { tianji_metadata: errorMetadata }
            : {}),
        });
        return;
      }

      if (error instanceof AIRouterRuntimeError) {
        writeAIRouterRuntimeErrorResponse({
          res,
          protocol: args.protocol,
          stream: res.headersSent,
          statusCode: error.statusCode,
          message: error.message,
          type: error.type,
        });
        return;
      }

      if (res.headersSent) {
        writeAIRouterStreamError(
          res,
          args.protocol,
          error instanceof Error ? error.message : 'Unknown error',
          'server_error'
        );
        return;
      }

      throw error;
    }
  });
}

function shouldReplayAIRouterAttemptResponse(result: AIRouterAttemptResult) {
  return result.failure?.errorType !== 'empty_content';
}

function writeAIRouterRuntimeErrorResponse(args: {
  res: Response;
  protocol: AIRouterProtocol;
  stream: boolean;
  statusCode: number;
  message: string;
  type: string;
  headersMetadata?: AIRouterResponseMetadata;
  bodyMetadata?: AIRouterResponseMetadata;
}) {
  if (args.stream || args.res.headersSent) {
    writeAIRouterStreamError(
      args.res,
      args.protocol,
      args.message,
      args.type,
      args.bodyMetadata
    );
    return;
  }

  applyAIRouterResponseHeaders(args.res, args.headersMetadata);
  args.res.status(args.statusCode).json({
    error: {
      message: args.message,
      type: args.type,
    },
    ...(args.bodyMetadata ? { tianji_metadata: args.bodyMetadata } : {}),
  });
}

function writeAIRouterStreamError(
  res: Response,
  protocol: AIRouterProtocol,
  message: string,
  type: string,
  bodyMetadata?: AIRouterResponseMetadata
) {
  if (protocol === AI_ROUTER_PROTOCOLS.ANTHROPIC_MESSAGES) {
    if (!bodyMetadata) {
      writeAIGatewayAnthropicStreamError(res, new Error(message));
      return;
    }

    if (res.writableEnded || res.destroyed) {
      return;
    }

    res.write('event: error\n');
    res.write(
      `data: ${JSON.stringify({
        type: 'error',
        error: {
          type: 'server_error',
          message,
        },
        tianji_metadata: bodyMetadata,
      })}\n\n`
    );
    res.end();
    return;
  }

  if (res.writableEnded || res.destroyed) {
    return;
  }

  res.write(
    `data: ${JSON.stringify({
      error: {
        message,
        type,
      },
      ...(bodyMetadata ? { tianji_metadata: bodyMetadata } : {}),
    })}\n\n`
  );
  res.write('data: [DONE]\n\n');
  res.end();
}

async function createAIRouterRuntimeFailureLog(args: {
  workspaceId: string;
  routerId: string;
  protocol: AIRouterProtocol;
  statusCode: number;
  errorType: string;
  message: string;
  duration: number;
}): Promise<string | undefined> {
  try {
    const router = await prisma.aIRouter.findFirst({
      where: {
        id: args.routerId,
        workspaceId: args.workspaceId,
        enabled: true,
      },
      select: {
        id: true,
      },
    });

    if (!router) {
      return undefined;
    }

    const created = await prisma.aIRouterLogs.create({
      data: buildAIRouterLogData({
        workspaceId: args.workspaceId,
        routerId: args.routerId,
        protocol: args.protocol,
        status: AIRouterLogsStatus.Failed,
        attempts: [],
        attemptErrors: [
          compactObject({
            statusCode: args.statusCode,
            retryable: false,
            errorType: args.errorType,
            message: args.message,
          }),
        ],
        duration: args.duration,
      }),
    });

    return created?.id;
  } catch (error) {
    logger.warn('[ai-router] failed to write runtime failure log', error);
    return undefined;
  }
}

function buildAIRouterLogData(args: {
  workspaceId: string;
  routerId: string;
  protocol: AIRouterProtocol;
  status: AIRouterLogsStatus;
  attempts: AIRouterAttemptSummary[];
  finalAttempt?: AIRouterAttemptSummary;
  attemptErrors?: Record<string, unknown>[];
  duration: number;
}): Prisma.AIRouterLogsUncheckedCreateInput {
  return {
    workspaceId: args.workspaceId,
    routerId: args.routerId,
    protocol: args.protocol,
    status: args.status,
    finalGatewayId: args.finalAttempt?.gatewayId,
    finalGatewayLogId: args.finalAttempt?.gatewayLogId,
    attemptGatewayIds: args.attempts.map((attempt) => attempt.gatewayId),
    attemptGatewayLogIds: args.attempts.flatMap((attempt) =>
      attempt.gatewayLogId ? [attempt.gatewayLogId] : []
    ),
    attemptErrors: (args.attemptErrors ??
      serializeAIRouterAttemptErrors(args.attempts)) as any,
    attemptCount: args.attempts.length,
    duration: Math.max(0, Math.round(args.duration)),
  };
}

export async function createAIRouterResponsesWebSocketLog(args: {
  workspaceId: string;
  routerId: string;
  gatewayId?: string;
  gatewayLogId?: string;
  handshakeAttempts: AIRouterAttemptSummary[];
  success: boolean;
  error?: unknown;
  duration: number;
}) {
  const finalAttempt = args.gatewayId
    ? {
        gatewayId: args.gatewayId,
        gatewayLogId: args.gatewayLogId,
        statusCode: args.success ? 200 : undefined,
        retryable: false,
        message:
          args.error === undefined
            ? undefined
            : args.error instanceof Error
              ? args.error.message
              : String(args.error),
      }
    : args.handshakeAttempts[args.handshakeAttempts.length - 1];
  const attempts = args.gatewayId
    ? [...args.handshakeAttempts, finalAttempt]
    : args.handshakeAttempts;

  return prisma.aIRouterLogs.create({
    data: buildAIRouterLogData({
      workspaceId: args.workspaceId,
      routerId: args.routerId,
      protocol: AI_ROUTER_PROTOCOLS.OPENAI_RESPONSES,
      status: args.gatewayId
        ? args.success
          ? AIRouterLogsStatus.Success
          : AIRouterLogsStatus.Partial
        : AIRouterLogsStatus.Failed,
      attempts,
      finalAttempt,
      duration: args.duration,
    }),
  });
}

function formatAIRouterValidationError(error: z.ZodError) {
  const details = error.issues
    .map((issue) => {
      const path = issue.path.join('.');

      return path ? `${path}: ${issue.message}` : issue.message;
    })
    .join('; ');

  return details
    ? `Invalid AI Router request payload: ${details}`
    : 'Invalid AI Router request payload';
}

function toAIRouterRetryableErrorType(
  errorType: NonNullable<AIRouterAttemptResult['failure']>['errorType']
): AIRouterFailure['errorType'] {
  return errorType === 'network' || errorType === 'timeout'
    ? errorType
    : 'unknown';
}

function runAIRouterGatewayConfigAttempt(
  config: AIRouterGatewayHandlerConfig,
  req: Request,
  sink: AIGatewayResponseSink
): Promise<void> {
  if (config.builder === 'openai-chat') {
    return executeOpenAIChatGatewayAttempt(req, config.options, sink);
  }

  if (config.builder === 'openai-responses') {
    return executeOpenAIResponsesGatewayAttempt(req, config.options, sink);
  }

  return executeAnthropicGatewayAttempt(req, config.options, sink);
}

export class AIRouterRuntimeError extends Error {
  constructor(
    public readonly statusCode: number,
    public readonly type: string,
    message: string
  ) {
    super(message);
  }
}

export type BufferedResponseSnapshot = AIRouterBufferedResponseSnapshot;

interface BufferedAIRouterAttemptResult extends AIRouterAttemptResult {
  response?: BufferedResponseSnapshot;
}

export interface AIRouterAttemptRequestContext {
  attemptReq: Request & AIGatewayLogAwareRequest;
  getGatewayLog: () => Promise<AIGatewayLogs | undefined>;
}

export function createAIRouterAttemptRequest(args: {
  req: Request;
  node: AIRouterAttemptNode;
  payload: Record<string, unknown>;
}): AIRouterAttemptRequestContext {
  const attemptReq = Object.create(args.req) as Request &
    AIGatewayLogAwareRequest;
  let capturedGatewayLog: AIGatewayLogs | undefined;

  attemptReq.params = {
    ...args.req.params,
    gatewayId: args.node.gatewayId,
  };
  attemptReq.body = args.payload;
  attemptReq.__aiGatewayLogPromise = undefined;
  attemptReq.__onAIGatewayLogCreated = (log) => {
    capturedGatewayLog = log;
  };

  return {
    attemptReq,
    getGatewayLog: async () => {
      try {
        return (await attemptReq.__aiGatewayLogPromise) ?? capturedGatewayLog;
      } catch (error) {
        logger.warn('[ai-router] gateway log promise rejected', error);
        return capturedGatewayLog;
      }
    },
  };
}

export function buildBufferedAIGatewayAttemptResult(args: {
  protocol?: AIRouterProtocol;
  failOnEmptyContent?: boolean | null;
  gatewayId: string;
  logId?: string;
  response?: BufferedResponseSnapshot;
  error?: unknown;
}): BufferedAIRouterAttemptResult {
  const timeout = args.error instanceof AIRouterAttemptTimeoutError;
  const heartbeatOnly =
    args.response &&
    String(args.response.headers['content-type']).includes('text/event-stream') &&
    args.response.chunks.every((chunk) =>
      chunk.every((byte) => byte === 10 || byte === 13)
    );
  const responseFailed =
    Boolean(args.response?.bodyStartedBeforeFailure) ||
    Boolean(args.response?.wroteBody && !args.response.ended) ||
    Boolean(args.error && args.response?.wroteBody);
  const partialFailure = responseFailed && !heartbeatOnly;

  if (args.error) {
    const isAuthError = isAIGatewayAuthError(args.error);
    const statusCode = timeout ? 504 : getAIGatewayErrorStatusCode(args.error);

    return {
      ok: false,
      committed: partialFailure,
      gatewayId: args.gatewayId,
      logId: args.logId,
      statusCode,
      failure: {
        message:
          partialFailure && args.response
            ? getBufferedFailureMessage(args.response)
            : args.error instanceof Error
              ? args.error.message
              : 'Unknown error',
        errorType: timeout ? 'timeout' : isAuthError ? 'auth' : 'unknown',
      },
      response: args.response,
    };
  }

  if (!args.response) {
    return {
      ok: false,
      committed: false,
      gatewayId: args.gatewayId,
      logId: args.logId,
      statusCode: 500,
      failure: {
        message: 'AI Gateway attempt did not produce a response',
        errorType: 'unknown',
      },
    };
  }

  const streamFailureMessage = readSSEErrorMessage(args.response.chunks);
  const statusCode =
    args.response.statusCode >= 200 &&
    args.response.statusCode < 300 &&
    responseFailed
      ? 500
      : args.response.statusCode >= 200 &&
          args.response.statusCode < 300 &&
          streamFailureMessage
        ? 502
        : args.response.statusCode;
  const ok =
    statusCode >= 200 &&
    statusCode < 300 &&
    !responseFailed &&
    !streamFailureMessage;
  const emptyContentFailure =
    ok &&
    args.failOnEmptyContent === true &&
    (heartbeatOnly ||
      (args.protocol &&
        isAIRouterBufferedResponseEmptyContent(args.protocol, args.response)));

  if (emptyContentFailure) {
    return {
      ok: false,
      committed: false,
      gatewayId: args.gatewayId,
      logId: args.logId,
      statusCode: 502,
      failure: {
        message: 'AI Router gateway returned empty content',
        errorType: 'empty_content',
      },
      response: args.response,
    };
  }

  return {
    ok,
    committed: ok || partialFailure,
    gatewayId: args.gatewayId,
    logId: args.logId,
    statusCode,
    failure: ok
      ? undefined
      : {
          message: responseFailed
            ? heartbeatOnly
              ? 'AI Gateway attempt ended before completing the response'
              : 'AI Gateway attempt ended after partial output'
            : streamFailureMessage ??
              getBufferedFailureMessage(args.response),
          errorType: 'upstream',
        },
    response: args.response,
  };
}

async function executeAIRouterGatewayAttempt(args: {
  req: Request;
  res: Response;
  protocol: AIRouterProtocol;
  stream: boolean;
  deferStreamEnd?: boolean;
  onDeferredStreamEnd?: (trailingChunk?: Buffer) => void;
  node: AIRouterAttemptNode;
  payload: Record<string, unknown>;
  gatewayConfig: AIRouterGatewayHandlerConfig;
  onCommitHeartbeatGate: (canWrite?: () => boolean) => void;
}): Promise<BufferedAIRouterAttemptResult> {
  const attemptRequest = createAIRouterAttemptRequest({
    req: args.req,
    node: args.node,
    payload: args.payload,
  });
  let cancelTimeout: (() => void) | undefined;
  let committedBeforeTimeoutSetup = false;

  const sink = new AIRouterFailoverSink({
    res: args.res,
    protocol: args.protocol,
    stream: args.stream,
    failOnEmptyContent: args.node.failOnEmptyContent === true,
    deferStreamEnd: args.deferStreamEnd,
    onDeferredStreamEnd: args.onDeferredStreamEnd,
    getErrorStatusCode: getAIGatewayErrorStatusCode,
    onCommit: ({ canWriteHeartbeat }) => {
      committedBeforeTimeoutSetup = true;
      cancelTimeout?.();
      args.onCommitHeartbeatGate(canWriteHeartbeat);
    },
    writeStreamError: (res, protocol, error) => {
      if (protocol === AI_ROUTER_PROTOCOLS.ANTHROPIC_MESSAGES) {
        writeAIGatewayAnthropicStreamError(res, error);
      } else {
        writeAIGatewayStreamError(res, error);
      }
    },
  });

  let thrownError: unknown;
  try {
    await runGatewayAttemptWithTimeout({
      run: () =>
        runAIRouterGatewayConfigAttempt(
          args.gatewayConfig,
          attemptRequest.attemptReq,
          sink
        ),
      timeoutMs: args.node.timeoutMs ?? undefined,
      clientDisconnectPromise: sink.clientDisconnectPromise,
      onTimeout: (timeoutMs) => sink.markTimedOut(timeoutMs),
      registerCancelTimeout: (cancel) => {
        cancelTimeout = cancel;
        if (committedBeforeTimeoutSetup) {
          cancel();
        }
      },
    });
  } catch (cause) {
    thrownError = cause;
  } finally {
    sink.dispose();
  }

  const log = await attemptRequest.getGatewayLog();
  return {
    ...sink.buildAttemptResult({
      gatewayId: args.node.gatewayId,
      logId: log?.id,
      thrownError,
    }),
    zeroDataRetention: log?.requestPayload === null,
  };
}

async function runGatewayAttemptWithTimeout(args: {
  run: () => Promise<void>;
  timeoutMs?: number;
  clientDisconnectPromise: Promise<void>;
  onTimeout: (timeoutMs: number) => void;
  registerCancelTimeout: (cancel: () => void) => void;
}) {
  let didTimeout = false;
  let timeout: NodeJS.Timeout | undefined;
  let timeoutPromise: Promise<never> | undefined;

  if (args.timeoutMs && args.timeoutMs > 0) {
    timeoutPromise = new Promise<never>((_, reject) => {
      timeout = setTimeout(() => {
        didTimeout = true;
        args.onTimeout(args.timeoutMs!);
        reject(new AIRouterAttemptTimeoutError(args.timeoutMs!));
      }, args.timeoutMs);
    });
    args.registerCancelTimeout(() => {
      if (timeout) {
        clearTimeout(timeout);
        timeout = undefined;
      }
    });
  }

  const attemptPromise = Promise.resolve().then(() => args.run());
  const racers: Array<Promise<unknown>> = [
    attemptPromise,
    args.clientDisconnectPromise,
  ];
  if (timeoutPromise) {
    racers.push(timeoutPromise);
  }

  let finishedEarly = false;
  try {
    await Promise.race(racers);
    finishedEarly = true;
  } finally {
    if (timeout) {
      clearTimeout(timeout);
      timeout = undefined;
    }

    if (didTimeout || finishedEarly) {
      attemptPromise.catch((error) => {
        logger.warn(
          '[ai-router] settled gateway attempt after abort or timeout',
          error
        );
      });
    }
  }
}

function buildAIRouterResponseMetadata(args: {
  gatewayId?: string | null;
  log?: unknown;
}): AIRouterResponseMetadata | undefined {
  const gatewayId =
    typeof args.gatewayId === 'string' && args.gatewayId
      ? args.gatewayId
      : undefined;
  const routerLogId =
    args.log &&
    typeof args.log === 'object' &&
    typeof (args.log as Record<string, unknown>).id === 'string' &&
    (args.log as Record<string, unknown>).id
      ? ((args.log as Record<string, unknown>).id as string)
      : undefined;

  if (!gatewayId && !routerLogId) {
    return undefined;
  }

  return {
    ...(gatewayId ? { gatewayId } : {}),
    ...(routerLogId ? { routerLogId } : {}),
  };
}

function applyAIRouterResponseHeaders(
  res: Response,
  metadata: AIRouterResponseMetadata | undefined
) {
  if (!metadata || res.headersSent || res.destroyed || res.writableEnded) {
    return;
  }

  try {
    if (metadata.gatewayId && isSafeHeaderValue(metadata.gatewayId)) {
      res.setHeader?.(AI_ROUTER_GATEWAY_ID_HEADER, metadata.gatewayId);
    }

    if (metadata.routerLogId && isSafeHeaderValue(metadata.routerLogId)) {
      res.setHeader?.(AI_ROUTER_LOG_ID_HEADER, metadata.routerLogId);
    }
  } catch (error) {
    logger.warn('[ai-router] failed to set response metadata headers', error);
  }
}

function isSafeHeaderValue(value: string): boolean {
  return /^[\x21-\x7e]+$/.test(value);
}

function formatAIRouterStreamMetadataChunk(
  protocol: AIRouterProtocol,
  metadata: AIRouterResponseMetadata,
  chatStreamMeta?: AIRouterChatStreamMeta
): string {
  if (protocol === AI_ROUTER_PROTOCOLS.OPENAI_CHAT) {
    return `data: ${JSON.stringify({
      id: chatStreamMeta?.id ?? metadata.routerLogId ?? '',
      object: 'chat.completion.chunk',
      created: chatStreamMeta?.created ?? Math.floor(Date.now() / 1000),
      model: chatStreamMeta?.model ?? '',
      choices: [],
      tianji_metadata: metadata,
    })}\n\n`;
  }

  if (protocol === AI_ROUTER_PROTOCOLS.ANTHROPIC_MESSAGES) {
    return `event: tianji_metadata\ndata: ${JSON.stringify({
      type: 'tianji_metadata',
      tianji_metadata: metadata,
    })}\n\n`;
  }

  return `data: ${JSON.stringify({
    type: 'tianji.metadata',
    tianji_metadata: metadata,
  })}\n\n`;
}

function ensureSSEEventBoundary(text: string): string {
  if (!text) {
    return '';
  }

  if (text.endsWith('\n\n') || text.endsWith('\r\n\r\n')) {
    return text;
  }

  if (text.endsWith('\r\n')) {
    return `${text}\r\n`;
  }

  if (text.endsWith('\n')) {
    return `${text}\n`;
  }

  return `${text}\n\n`;
}

function insertSSEMetadataChunk(
  text: string,
  protocol: AIRouterProtocol,
  metadataChunk: string
): string {
  if (protocol === AI_ROUTER_PROTOCOLS.ANTHROPIC_MESSAGES) {
    return `${ensureSSEEventBoundary(text)}${metadataChunk}`;
  }

  const doneMatch = text.match(/((?:^|\r?\n)data:\s*\[DONE\](?:\r?\n)*)$/);
  if (doneMatch && doneMatch.index !== undefined) {
    const prefix = text.slice(0, doneMatch.index);
    const doneSuffix = doneMatch[1].replace(/^\r?\n/, '');
    return `${ensureSSEEventBoundary(prefix)}${metadataChunk}${doneSuffix}`;
  }

  return `${ensureSSEEventBoundary(text)}${metadataChunk}`;
}

function readBufferedJsonObject(
  snapshot: BufferedResponseSnapshot
): Record<string, unknown> | null {
  if (isPlainRecord(snapshot.jsonBody)) {
    return snapshot.jsonBody;
  }

  const contentType = String(snapshot.headers['content-type'] ?? '').toLowerCase();
  if (contentType && !contentType.includes('json')) {
    return null;
  }
  if (snapshot.chunks.length === 0) {
    return null;
  }

  try {
    const parsed = JSON.parse(Buffer.concat(snapshot.chunks).toString('utf8'));
    return isPlainRecord(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value));
}

function prepareBufferedResponseChunks(
  snapshot: BufferedResponseSnapshot,
  options?: {
    protocol?: AIRouterProtocol;
    bodyMetadata?: AIRouterResponseMetadata;
    chatStreamMeta?: AIRouterChatStreamMeta;
  }
): {
  chunks: Buffer[];
  rewritten: boolean;
} {
  if (!options?.bodyMetadata) {
    return { chunks: snapshot.chunks, rewritten: false };
  }

  const contentType = String(snapshot.headers['content-type'] ?? '').toLowerCase();
  if (contentType.includes('text/event-stream') && options.protocol) {
    const text = Buffer.concat(snapshot.chunks).toString('utf8');
    const chatStreamMeta =
      options.protocol === AI_ROUTER_PROTOCOLS.OPENAI_CHAT
        ? captureChatStreamMetaFromText(text, options.chatStreamMeta)
        : undefined;
    const metadataChunk = formatAIRouterStreamMetadataChunk(
      options.protocol,
      options.bodyMetadata,
      chatStreamMeta
    );
    const rewrittenText = insertSSEMetadataChunk(
      text,
      options.protocol,
      metadataChunk
    );

    return {
      chunks: [Buffer.from(rewrittenText)],
      rewritten: true,
    };
  }

  const jsonObject = readBufferedJsonObject(snapshot);
  if (jsonObject) {
    return {
      chunks: [
        Buffer.from(
          JSON.stringify({
            ...jsonObject,
            tianji_metadata: options.bodyMetadata,
          })
        ),
      ],
      rewritten: true,
    };
  }

  return { chunks: snapshot.chunks, rewritten: false };
}

// Non-streaming attempts and pre-commit SSE prefixes stay buffered so the
// router can fail over to the next gateway before anything is committed to the
// client. Streaming attempts switch to live passthrough on the first valid
// output event; replayBufferedResponse handles non-streaming responses and any
// stream that completes before triggering early commit.
function replayBufferedResponse(
  snapshot: BufferedResponseSnapshot,
  res: Response,
  options?: {
    protocol?: AIRouterProtocol;
    headersMetadata?: AIRouterResponseMetadata;
    bodyMetadata?: AIRouterResponseMetadata;
    chatStreamMeta?: AIRouterChatStreamMeta;
  }
) {
  const prepared = prepareBufferedResponseChunks(snapshot, options);

  if (!res.headersSent) {
    res.status(snapshot.statusCode);

    for (const [name, value] of Object.entries(snapshot.headers)) {
      if (prepared.rewritten && name.toLowerCase() === 'content-length') {
        continue;
      }
      res.setHeader?.(name, value);
    }

    applyAIRouterResponseHeaders(res, options?.headersMetadata);
  }

  for (const chunk of prepared.chunks) {
    res.write(chunk);
  }

  res.end();
}

function getBufferedFailureMessage(snapshot: BufferedResponseSnapshot): string {
  const jsonMessage = readJsonErrorMessage(snapshot.jsonBody);

  if (jsonMessage) {
    return jsonMessage;
  }

  const sseMessage = readSSEErrorMessage(snapshot.chunks);

  if (sseMessage) {
    return sseMessage;
  }

  const text = Buffer.concat(snapshot.chunks).toString('utf8').trim();

  return text || `AI Gateway attempt failed with status ${snapshot.statusCode}`;
}

function readJsonErrorMessage(value: unknown): string | null {
  if (!value || typeof value !== 'object') {
    return null;
  }

  const record = value as Record<string, any>;
  const message =
    record.error?.message ??
    record.error?.error?.message ??
    record.message ??
    record.type;

  return typeof message === 'string' && message ? message : null;
}

export type AIRouterBufferedContentInspection = AIGatewayContentInspection;

export function inspectAIRouterBufferedResponseContent(
  protocol: AIRouterProtocol,
  snapshot: BufferedResponseSnapshot
): AIRouterBufferedContentInspection {
  const fromJson = inspectAIGatewayJsonContent(protocol, snapshot.jsonBody);

  if (fromJson.parsed) {
    return fromJson;
  }

  return inspectAIGatewaySSEContent(protocol, snapshot.chunks);
}

function isAIRouterBufferedResponseEmptyContent(
  protocol: AIRouterProtocol,
  snapshot: BufferedResponseSnapshot
) {
  const inspection = inspectAIRouterBufferedResponseContent(protocol, snapshot);

  return inspection.parsed && inspection.empty;
}

function compactObject<T extends Record<string, unknown>>(value: T) {
  return Object.fromEntries(
    Object.entries(value).filter(([, item]) => item !== undefined)
  );
}
