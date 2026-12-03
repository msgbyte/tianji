import { Redis } from 'ioredis';
import { env } from '../../utils/env.js';
import { logger } from '../../utils/logger.js';

export const DEFAULT_AI_ROUTER_CIRCUIT_FAILURE_THRESHOLD = 3;
export const MIN_AI_ROUTER_CIRCUIT_FAILURE_THRESHOLD = 1;
export const MAX_AI_ROUTER_CIRCUIT_FAILURE_THRESHOLD = 100;

export const DEFAULT_AI_ROUTER_CIRCUIT_COOLDOWN_MS = 300_000;
export const MIN_AI_ROUTER_CIRCUIT_COOLDOWN_MS = 0;
export const MAX_AI_ROUTER_CIRCUIT_COOLDOWN_MS = 3_600_000;

const MAX_LAST_ERROR_LENGTH = 500;
const PROBE_LEASE_TIMEOUT_MS = 10 * 60_000;
const ENTRY_TTL_BUFFER_MS = 24 * 60 * 60_000;
const DEFAULT_REDIS_KEY_PREFIX = 'tianji:ai-router:circuit';
const DEFAULT_REDIS_RETRY_COOLDOWN_MS = 10_000;
const REDIS_WARNING_INTERVAL_MS = 60_000;

export type AIRouterCircuitState = 'closed' | 'open' | 'half-open';

export interface AIRouterCircuitNodeConfig {
  id: string;
  routerId?: string | null;
  circuitFailureThreshold?: number | null;
  circuitCooldownMs?: number | null;
}

export interface AIRouterCircuitStatus {
  nodeId: string;
  state: AIRouterCircuitState;
  consecutiveFailures: number;
  openedAt: number | null;
  cooldownUntil: number | null;
  remainingCooldownMs: number;
  lastFailureAt: number | null;
  lastError: string | null;
  probeInFlight: boolean;
}

export interface AIRouterCircuitAttemptLease {
  allowed: boolean;
  isProbe: boolean;
  cooldownUntil: number | null;
}

export interface AIRouterCircuitFailureOptions {
  now?: number;
  errorMessage?: string;
  isProbe?: boolean;
  forcedFallback?: boolean;
}

export interface AIRouterCircuitRedisPipeline {
  hgetall(key: string): this;
  del(key: string): this;
  eval(
    script: string,
    numKeys: number,
    ...args: Array<string | number>
  ): this;
  srem(key: string, ...members: string[]): this;
  exec(): Promise<Array<[Error | null, unknown]> | null>;
}

export interface AIRouterCircuitRedisClient {
  status?: string;
  eval(
    script: string,
    numKeys: number,
    ...args: Array<string | number>
  ): Promise<unknown>;
  hget(key: string, field: string): Promise<string | null>;
  hgetall(key: string): Promise<Record<string, string>>;
  smembers(key: string): Promise<string[]>;
  srem(key: string, ...members: string[]): Promise<number>;
  del(...keys: string[]): Promise<number>;
  scan(
    cursor: string | number,
    matchToken: 'MATCH',
    pattern: string,
    countToken: 'COUNT',
    count: number
  ): Promise<[string, string[]]>;
  pipeline(): AIRouterCircuitRedisPipeline;
  disconnect?(): void;
}

export interface AIRouterCircuitBreakerOptions {
  /**
   * Explicit Redis client instance (primarily for testing or custom wiring).
   */
  redis?: AIRouterCircuitRedisClient | null;
  /**
   * Explicit Redis URL or getter. When omitted (and `redis` is omitted),
   * the instance uses in-memory storage only.
   */
  redisUrl?: string | null | (() => string | null | undefined);
  /**
   * Key prefix used in Redis storage.
   */
  keyPrefix?: string;
  /**
   * Cooldown before retrying a failed Redis connection (ms).
   */
  redisRetryCooldownMs?: number;
}

interface AIRouterCircuitEntry {
  routerId?: string;
  consecutiveFailures: number;
  openedAt: number | null;
  cooldownUntil: number | null;
  lastFailureAt: number | null;
  lastError: string | null;
  probeInFlight: boolean;
  probeStartedAt: number | null;
}

// Single-key Lua scripts keep every atomic operation Redis Cluster compatible.
const TRY_ACQUIRE_ATTEMPT_SCRIPT = `
if redis.call('EXISTS', KEYS[1]) == 0 then
  return {1, 0, ''}
end

local values = redis.call('HMGET', KEYS[1], 'cooldownUntil', 'probeInFlight', 'probeStartedAt')
local cooldownUntil = values[1]
local probeInFlight = values[2]
local probeStartedAt = values[3]

if not cooldownUntil or cooldownUntil == '' then
  return {1, 0, ''}
end

local now = tonumber(ARGV[1])
local probeTimeout = tonumber(ARGV[2])
local minTtl = tonumber(ARGV[3])
local cooldownUntilNum = tonumber(cooldownUntil)

if not cooldownUntilNum then
  return {1, 0, ''}
end

if probeInFlight == '1' and probeStartedAt and probeStartedAt ~= '' then
  local startedAtNum = tonumber(probeStartedAt)
  if startedAtNum and (now - startedAtNum) >= probeTimeout then
    redis.call('HSET', KEYS[1], 'probeInFlight', '0')
    redis.call('HDEL', KEYS[1], 'probeStartedAt')
    probeInFlight = '0'
  end
end

if now < cooldownUntilNum then
  return {0, 0, cooldownUntil}
end

if probeInFlight == '1' then
  return {0, 0, cooldownUntil}
end

redis.call('HSET', KEYS[1], 'probeInFlight', '1', 'probeStartedAt', ARGV[1])
local pttl = redis.call('PTTL', KEYS[1])
if pttl == -1 or (pttl >= 0 and pttl < minTtl) then
  redis.call('PEXPIRE', KEYS[1], minTtl)
end

return {1, 1, cooldownUntil}
`;

const RELEASE_PROBE_SCRIPT = `
if redis.call('HGET', KEYS[1], 'probeInFlight') == '1' then
  redis.call('HSET', KEYS[1], 'probeInFlight', '0')
  redis.call('HDEL', KEYS[1], 'probeStartedAt')
  return 1
end
return 0
`;

const RECORD_FAILURE_SCRIPT = `
local now = tonumber(ARGV[1])
local cooldownMs = tonumber(ARGV[2])
local threshold = tonumber(ARGV[3])
local isProbe = ARGV[4] == '1'
local forcedFallback = ARGV[5] == '1'
local hasErrorMessage = ARGV[6] == '1'
local errorMessage = ARGV[7]
local routerId = ARGV[8]
local entryTtlMs = tonumber(ARGV[9])

local current = redis.call(
  'HMGET',
  KEYS[1],
  'routerId',
  'consecutiveFailures',
  'openedAt',
  'cooldownUntil',
  'lastError'
)

local currentRouterId = current[1]
local consecutiveFailures = tonumber(current[2]) or 0
local openedAt = current[3]
local cooldownUntil = current[4]
local lastError = current[5]

local wasOpenOrHalfOpen = cooldownUntil and cooldownUntil ~= ''
consecutiveFailures = consecutiveFailures + 1

if hasErrorMessage then
  lastError = errorMessage
end

if wasOpenOrHalfOpen or isProbe or forcedFallback or consecutiveFailures >= threshold then
  openedAt = string.format('%.0f', now)
  cooldownUntil = string.format('%.0f', now + cooldownMs)
end

local nowStr = string.format('%.0f', now)
local fields = {
  'consecutiveFailures', string.format('%.0f', consecutiveFailures),
  'lastFailureAt', nowStr,
  'probeInFlight', '0',
}

if routerId ~= '' then
  table.insert(fields, 'routerId')
  table.insert(fields, routerId)
end

if openedAt and openedAt ~= '' then
  table.insert(fields, 'openedAt')
  table.insert(fields, tostring(openedAt))
end

if cooldownUntil and cooldownUntil ~= '' then
  table.insert(fields, 'cooldownUntil')
  table.insert(fields, tostring(cooldownUntil))
end

if lastError ~= false and lastError ~= nil then
  table.insert(fields, 'lastError')
  table.insert(fields, tostring(lastError))
end

redis.call('HSET', KEYS[1], unpack(fields))
redis.call('HDEL', KEYS[1], 'probeStartedAt')
redis.call('PEXPIRE', KEYS[1], entryTtlMs)

return {
  string.format('%.0f', consecutiveFailures),
  (openedAt and openedAt ~= '') and tostring(openedAt) or '',
  (cooldownUntil and cooldownUntil ~= '') and tostring(cooldownUntil) or '',
  nowStr,
  (lastError ~= false and lastError ~= nil) and tostring(lastError) or false,
  (currentRouterId and currentRouterId ~= '') and tostring(currentRouterId) or '',
}
`;

const ADD_ROUTER_INDEX_SCRIPT = `
redis.call('SADD', KEYS[1], ARGV[1])
local ttl = tonumber(ARGV[2])
local pttl = redis.call('PTTL', KEYS[1])
if pttl == -1 or (pttl >= 0 and pttl < ttl) then
  redis.call('PEXPIRE', KEYS[1], ttl)
end
return 1
`;

const DELETE_NODE_SCRIPT = `
local routerId = redis.call('HGET', KEYS[1], 'routerId')
local deleted = redis.call('DEL', KEYS[1])
return {deleted, routerId or ''}
`;

export function normalizeAIRouterCircuitFailureThreshold(
  value: number | null | undefined
): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return DEFAULT_AI_ROUTER_CIRCUIT_FAILURE_THRESHOLD;
  }

  return Math.min(
    MAX_AI_ROUTER_CIRCUIT_FAILURE_THRESHOLD,
    Math.max(MIN_AI_ROUTER_CIRCUIT_FAILURE_THRESHOLD, Math.round(value))
  );
}

export function normalizeAIRouterCircuitCooldownMs(
  value: number | null | undefined
): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return DEFAULT_AI_ROUTER_CIRCUIT_COOLDOWN_MS;
  }

  return Math.min(
    MAX_AI_ROUTER_CIRCUIT_COOLDOWN_MS,
    Math.max(MIN_AI_ROUTER_CIRCUIT_COOLDOWN_MS, Math.round(value))
  );
}

function truncateErrorMessage(message: string): string {
  const trimmed = message.trim();

  if (trimmed.length <= MAX_LAST_ERROR_LENGTH) {
    return trimmed;
  }

  return `${trimmed.slice(0, MAX_LAST_ERROR_LENGTH - 3)}...`;
}

function computeEntryTtlMs(cooldownMs: number): number {
  return Math.max(cooldownMs, PROBE_LEASE_TIMEOUT_MS) + ENTRY_TTL_BUFFER_MS;
}

function createClosedStatus(nodeId: string): AIRouterCircuitStatus {
  return {
    nodeId,
    state: 'closed',
    consecutiveFailures: 0,
    openedAt: null,
    cooldownUntil: null,
    remainingCooldownMs: 0,
    lastFailureAt: null,
    lastError: null,
    probeInFlight: false,
  };
}

function belongsToCircuitGroup(nodeId: string, routerId: string): boolean {
  // Older router indexes can contain workspace:model:node entries as well as raw node IDs.
  const separator = nodeId.lastIndexOf(':');
  return separator < 0 || nodeId.slice(0, separator) === routerId;
}

function parseNullableNumber(value: unknown): number | null {
  if (value === null || value === undefined || value === '' || value === false) {
    return null;
  }

  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function parseEntryFromHash(
  hash: Record<string, string> | null | undefined
): AIRouterCircuitEntry | null {
  if (!hash || Object.keys(hash).length === 0) {
    return null;
  }

  return {
    routerId: hash.routerId || undefined,
    consecutiveFailures: parseNullableNumber(hash.consecutiveFailures) ?? 0,
    openedAt: parseNullableNumber(hash.openedAt),
    cooldownUntil: parseNullableNumber(hash.cooldownUntil),
    lastFailureAt: parseNullableNumber(hash.lastFailureAt),
    lastError: Object.prototype.hasOwnProperty.call(hash, 'lastError')
      ? hash.lastError
      : null,
    probeInFlight: hash.probeInFlight === '1',
    probeStartedAt: parseNullableNumber(hash.probeStartedAt),
  };
}

function toCircuitStatus(
  nodeId: string,
  entry: AIRouterCircuitEntry | null,
  now: number
): AIRouterCircuitStatus {
  if (!entry) {
    return createClosedStatus(nodeId);
  }

  const probeInFlight =
    entry.probeInFlight &&
    !(
      entry.probeStartedAt !== null &&
      now - entry.probeStartedAt >= PROBE_LEASE_TIMEOUT_MS
    );

  let state: AIRouterCircuitState = 'closed';
  let remainingCooldownMs = 0;

  if (entry.cooldownUntil !== null) {
    if (now < entry.cooldownUntil) {
      state = 'open';
      remainingCooldownMs = entry.cooldownUntil - now;
    } else {
      state = 'half-open';
    }
  }

  return {
    nodeId,
    state,
    consecutiveFailures: entry.consecutiveFailures,
    openedAt: entry.openedAt,
    cooldownUntil: entry.cooldownUntil,
    remainingCooldownMs,
    lastFailureAt: entry.lastFailureAt,
    lastError: entry.lastError,
    probeInFlight,
  };
}

export class AIRouterCircuitBreaker {
  private readonly memoryEntries = new Map<string, AIRouterCircuitEntry>();
  private readonly explicitRedisClient: AIRouterCircuitRedisClient | null;
  private readonly resolveRedisUrl: () => string | null | undefined;
  private readonly keyPrefix: string;
  private readonly redisRetryCooldownMs: number;

  private managedClient: Redis | null = null;
  private managedClientUrl: string | null = null;
  private connectingPromise: Promise<Redis | null> | null = null;
  private connectingUrl: string | null = null;
  private connectionEpoch = 0;
  private nextRetryAt = 0;
  private lastWarningAt = 0;

  constructor(options: AIRouterCircuitBreakerOptions = {}) {
    this.explicitRedisClient = options.redis ?? null;
    const redisUrlOption = options.redisUrl;
    this.resolveRedisUrl =
      typeof redisUrlOption === 'function'
        ? redisUrlOption
        : () => redisUrlOption;
    this.keyPrefix = options.keyPrefix ?? DEFAULT_REDIS_KEY_PREFIX;
    this.redisRetryCooldownMs =
      options.redisRetryCooldownMs ?? DEFAULT_REDIS_RETRY_COOLDOWN_MS;
  }

  private getNodeKey(nodeId: string): string {
    return `${this.keyPrefix}:node:${nodeId}`;
  }

  private getRouterKey(routerId: string): string {
    return `${this.keyPrefix}:router:${routerId}`;
  }

  private warnRedisFallback(reason: string, error?: unknown) {
    const now = Date.now();
    if (now - this.lastWarningAt < REDIS_WARNING_INTERVAL_MS) {
      return;
    }
    this.lastWarningAt = now;

    const message =
      error instanceof Error ? error.message : error ? String(error) : undefined;
    logger.warn(
      `[AI Router] Circuit breaker Redis ${reason}; falling back to in-memory store${message ? `: ${message}` : ''}`
    );
  }

  private resetManagedClient(setCooldown: boolean) {
    this.connectionEpoch += 1;
    const client = this.managedClient;
    this.managedClient = null;
    this.managedClientUrl = null;
    this.connectingPromise = null;
    this.connectingUrl = null;
    if (client) {
      try {
        client.disconnect();
      } catch {
        // Ignore disconnect errors during cleanup.
      }
    }
    if (setCooldown) {
      this.nextRetryAt = Date.now() + this.redisRetryCooldownMs;
    }
  }

  private async getRedisClient(): Promise<AIRouterCircuitRedisClient | null> {
    if (this.explicitRedisClient) {
      return this.explicitRedisClient;
    }

    const redisUrl = this.resolveRedisUrl();
    if (!redisUrl) {
      if (this.managedClient || this.connectingPromise) {
        this.resetManagedClient(false);
      }
      return null;
    }

    if (
      (this.managedClient && this.managedClientUrl !== redisUrl) ||
      (this.connectingPromise && this.connectingUrl !== redisUrl)
    ) {
      this.resetManagedClient(false);
    }

    if (this.managedClient && this.managedClient.status === 'ready') {
      return this.managedClient;
    }

    if (this.connectingPromise && this.connectingUrl === redisUrl) {
      return this.connectingPromise;
    }

    if (Date.now() < this.nextRetryAt) {
      return null;
    }

    const epoch = this.connectionEpoch;
    const client = new Redis(redisUrl, {
      lazyConnect: true,
      connectTimeout: 2000,
      commandTimeout: 1000,
      maxRetriesPerRequest: 0,
      enableOfflineQueue: false,
      retryStrategy: () => null,
    });

    client.on('error', (error) => {
      this.warnRedisFallback('error', error);
    });
    client.on('close', () => {
      if (this.managedClient === client) {
        this.managedClient = null;
        this.managedClientUrl = null;
        this.nextRetryAt = Date.now() + this.redisRetryCooldownMs;
      }
    });
    client.on('end', () => {
      if (this.managedClient === client) {
        this.managedClient = null;
        this.managedClientUrl = null;
        this.nextRetryAt = Date.now() + this.redisRetryCooldownMs;
      }
    });

    const connectPromise = client
      .connect()
      .then(() => {
        if (
          epoch !== this.connectionEpoch ||
          this.resolveRedisUrl() !== redisUrl
        ) {
          try {
            client.disconnect();
          } catch {
            // Ignore disconnect errors for superseded client.
          }
          return null;
        }
        this.managedClient = client;
        this.managedClientUrl = redisUrl;
        this.nextRetryAt = 0;
        return client;
      })
      .catch((error) => {
        this.warnRedisFallback('connection failed', error);
        try {
          client.disconnect();
        } catch {
          // Ignore disconnect errors after failed connect.
        }
        if (epoch === this.connectionEpoch) {
          this.nextRetryAt = Date.now() + this.redisRetryCooldownMs;
        }
        return null;
      })
      .finally(() => {
        if (this.connectingPromise === connectPromise) {
          this.connectingPromise = null;
          this.connectingUrl = null;
        }
      });

    this.connectingPromise = connectPromise;
    this.connectingUrl = redisUrl;
    return connectPromise;
  }

  private handleRedisCommandError(error: unknown) {
    this.warnRedisFallback('command failed', error);
    if (!this.explicitRedisClient && this.managedClient) {
      // Tear down the managed connection even if status is still 'ready'
      // (e.g. half-open TCP blackhole hitting commandTimeout) so subsequent
      // requests immediately fall back during the retry cooldown.
      this.resetManagedClient(true);
    }
  }

  private async runBestEffortIndexCleanup(
    cleanup: () => Promise<unknown>
  ): Promise<void> {
    try {
      await cleanup();
    } catch (error) {
      this.warnRedisFallback('router index cleanup failed', error);
    }
  }

  private async runWithStorage<T>(
    redisOp: (client: AIRouterCircuitRedisClient) => Promise<T>,
    memoryOp: () => T
  ): Promise<T> {
    const client = await this.getRedisClient();
    if (!client) {
      return memoryOp();
    }

    try {
      return await redisOp(client);
    } catch (error) {
      this.handleRedisCommandError(error);
      return memoryOp();
    }
  }

  private clearStaleMemoryProbe(entry: AIRouterCircuitEntry, now: number) {
    if (
      entry.probeInFlight &&
      entry.probeStartedAt !== null &&
      now - entry.probeStartedAt >= PROBE_LEASE_TIMEOUT_MS
    ) {
      entry.probeInFlight = false;
      entry.probeStartedAt = null;
    }
  }

  private getMemoryStatus(
    node: AIRouterCircuitNodeConfig,
    now: number
  ): AIRouterCircuitStatus {
    const cooldownMs = normalizeAIRouterCircuitCooldownMs(
      node.circuitCooldownMs
    );

    if (cooldownMs <= 0) {
      return createClosedStatus(node.id);
    }

    const entry = this.memoryEntries.get(node.id);
    if (!entry) {
      return createClosedStatus(node.id);
    }

    this.clearStaleMemoryProbe(entry, now);
    return toCircuitStatus(node.id, entry, now);
  }

  private tryAcquireMemoryAttempt(
    node: AIRouterCircuitNodeConfig,
    now: number
  ): AIRouterCircuitAttemptLease {
    const cooldownMs = normalizeAIRouterCircuitCooldownMs(
      node.circuitCooldownMs
    );

    if (cooldownMs <= 0) {
      return {
        allowed: true,
        isProbe: false,
        cooldownUntil: null,
      };
    }

    const entry = this.memoryEntries.get(node.id);

    if (!entry || entry.cooldownUntil === null) {
      return {
        allowed: true,
        isProbe: false,
        cooldownUntil: null,
      };
    }

    this.clearStaleMemoryProbe(entry, now);

    if (now < entry.cooldownUntil) {
      return {
        allowed: false,
        isProbe: false,
        cooldownUntil: entry.cooldownUntil,
      };
    }

    if (entry.probeInFlight) {
      return {
        allowed: false,
        isProbe: false,
        cooldownUntil: entry.cooldownUntil,
      };
    }

    entry.probeInFlight = true;
    entry.probeStartedAt = now;

    return {
      allowed: true,
      isProbe: true,
      cooldownUntil: entry.cooldownUntil,
    };
  }

  private releaseMemoryProbe(nodeId: string) {
    const entry = this.memoryEntries.get(nodeId);

    if (!entry || !entry.probeInFlight) {
      return;
    }

    entry.probeInFlight = false;
    entry.probeStartedAt = null;
  }

  private recordMemoryFailure(
    node: AIRouterCircuitNodeConfig,
    options?: AIRouterCircuitFailureOptions
  ): AIRouterCircuitStatus {
    const now = options?.now ?? Date.now();
    const cooldownMs = normalizeAIRouterCircuitCooldownMs(
      node.circuitCooldownMs
    );

    if (cooldownMs <= 0) {
      this.memoryEntries.delete(node.id);
      return createClosedStatus(node.id);
    }

    const threshold = normalizeAIRouterCircuitFailureThreshold(
      node.circuitFailureThreshold
    );
    let entry = this.memoryEntries.get(node.id);

    if (!entry) {
      entry = {
        routerId: node.routerId ?? undefined,
        consecutiveFailures: 0,
        openedAt: null,
        cooldownUntil: null,
        lastFailureAt: null,
        lastError: null,
        probeInFlight: false,
        probeStartedAt: null,
      };
      this.memoryEntries.set(node.id, entry);
    } else if (node.routerId) {
      entry.routerId = node.routerId;
    }

    const wasOpenOrHalfOpen = entry.cooldownUntil !== null;

    entry.consecutiveFailures += 1;
    entry.lastFailureAt = now;
    if (options?.errorMessage) {
      entry.lastError = truncateErrorMessage(options.errorMessage);
    }
    entry.probeInFlight = false;
    entry.probeStartedAt = null;

    if (
      wasOpenOrHalfOpen ||
      options?.isProbe ||
      options?.forcedFallback ||
      entry.consecutiveFailures >= threshold
    ) {
      entry.openedAt = now;
      entry.cooldownUntil = now + cooldownMs;
    }

    return toCircuitStatus(node.id, entry, now);
  }

  private resetMemoryNodes(nodeIds: string[]): number {
    let resetCount = 0;

    for (const nodeId of nodeIds) {
      if (this.memoryEntries.delete(nodeId)) {
        resetCount += 1;
      }
    }

    return resetCount;
  }

  private resetMemoryRouter(routerId: string): number {
    let resetCount = 0;

    for (const [nodeId, entry] of this.memoryEntries.entries()) {
      if (
        entry.routerId === routerId &&
        belongsToCircuitGroup(nodeId, routerId)
      ) {
        this.memoryEntries.delete(nodeId);
        resetCount += 1;
      }
    }

    return resetCount;
  }

  async getStatus(
    node: AIRouterCircuitNodeConfig,
    now = Date.now()
  ): Promise<AIRouterCircuitStatus> {
    const cooldownMs = normalizeAIRouterCircuitCooldownMs(
      node.circuitCooldownMs
    );

    if (cooldownMs <= 0) {
      return createClosedStatus(node.id);
    }

    return this.runWithStorage(
      async (client) => {
        const hash = await client.hgetall(this.getNodeKey(node.id));
        const entry = parseEntryFromHash(hash);
        return toCircuitStatus(node.id, entry, now);
      },
      () => this.getMemoryStatus(node, now)
    );
  }

  async getStatuses(
    nodes: AIRouterCircuitNodeConfig[],
    now = Date.now()
  ): Promise<AIRouterCircuitStatus[]> {
    if (nodes.length === 0) {
      return [];
    }

    const enabledIndices: number[] = [];
    for (let index = 0; index < nodes.length; index += 1) {
      if (normalizeAIRouterCircuitCooldownMs(nodes[index].circuitCooldownMs) > 0) {
        enabledIndices.push(index);
      }
    }

    if (enabledIndices.length === 0) {
      return nodes.map((node) => createClosedStatus(node.id));
    }

    return this.runWithStorage(
      async (client) => {
        const pipeline = client.pipeline();
        for (const index of enabledIndices) {
          pipeline.hgetall(this.getNodeKey(nodes[index].id));
        }

        const results = await pipeline.exec();
        if (!results || results.length !== enabledIndices.length) {
          throw new Error('Redis pipeline returned incomplete status results');
        }

        const statuses = nodes.map((node) => createClosedStatus(node.id));

        for (let i = 0; i < enabledIndices.length; i += 1) {
          const [error, rawHash] = results[i];
          if (error) {
            throw error;
          }
          const nodeIndex = enabledIndices[i];
          const entry = parseEntryFromHash(
            rawHash as Record<string, string> | null | undefined
          );
          statuses[nodeIndex] = toCircuitStatus(
            nodes[nodeIndex].id,
            entry,
            now
          );
        }

        return statuses;
      },
      () => nodes.map((node) => this.getMemoryStatus(node, now))
    );
  }

  async canAttempt(
    node: AIRouterCircuitNodeConfig,
    now = Date.now()
  ): Promise<boolean> {
    const status = await this.getStatus(node, now);
    return (
      status.state === 'closed' ||
      (status.state === 'half-open' && !status.probeInFlight)
    );
  }

  async tryAcquireAttempt(
    node: AIRouterCircuitNodeConfig,
    now = Date.now()
  ): Promise<AIRouterCircuitAttemptLease> {
    const cooldownMs = normalizeAIRouterCircuitCooldownMs(
      node.circuitCooldownMs
    );

    if (cooldownMs <= 0) {
      return {
        allowed: true,
        isProbe: false,
        cooldownUntil: null,
      };
    }

    const minTtlMs = computeEntryTtlMs(cooldownMs);
    const timestamp = Math.trunc(now);

    return this.runWithStorage(
      async (client) => {
        const result = (await client.eval(
          TRY_ACQUIRE_ATTEMPT_SCRIPT,
          1,
          this.getNodeKey(node.id),
          String(timestamp),
          String(PROBE_LEASE_TIMEOUT_MS),
          String(minTtlMs)
        )) as [number | string, number | string, string | null];

        return {
          allowed: Number(result?.[0]) === 1,
          isProbe: Number(result?.[1]) === 1,
          cooldownUntil: parseNullableNumber(result?.[2]),
        };
      },
      () => this.tryAcquireMemoryAttempt(node, timestamp)
    );
  }

  async releaseProbe(nodeId: string): Promise<void> {
    await this.runWithStorage(
      async (client) => {
        await client.eval(RELEASE_PROBE_SCRIPT, 1, this.getNodeKey(nodeId));
        this.releaseMemoryProbe(nodeId);
      },
      () => {
        this.releaseMemoryProbe(nodeId);
      }
    );
  }

  async recordSuccess(node: AIRouterCircuitNodeConfig): Promise<void> {
    await this.runWithStorage(
      async (client) => {
        const result = (await client.eval(
          DELETE_NODE_SCRIPT,
          1,
          this.getNodeKey(node.id)
        )) as [number | string, string | null];

        const deleted = Number(result?.[0]) > 0;
        const storedRouterId = result?.[1] ? String(result[1]) : '';

        // Skip router-index SREM on healthy nodes where no circuit entry existed.
        if (deleted || storedRouterId) {
          const routerIds = new Set<string>();
          if (storedRouterId) {
            routerIds.add(storedRouterId);
          }
          if (node.routerId) {
            routerIds.add(node.routerId);
          }

          if (routerIds.size > 0) {
            await this.runBestEffortIndexCleanup(async () => {
              const pipeline = client.pipeline();
              for (const routerId of routerIds) {
                pipeline.srem(this.getRouterKey(routerId), node.id);
              }
              await pipeline.exec();
            });
          }
        }

        this.memoryEntries.delete(node.id);
      },
      () => {
        this.memoryEntries.delete(node.id);
      }
    );
  }

  async recordFailure(
    node: AIRouterCircuitNodeConfig,
    options?: AIRouterCircuitFailureOptions
  ): Promise<AIRouterCircuitStatus> {
    const now = Math.trunc(options?.now ?? Date.now());
    const cooldownMs = normalizeAIRouterCircuitCooldownMs(
      node.circuitCooldownMs
    );

    if (cooldownMs <= 0) {
      await this.recordSuccess(node);
      return createClosedStatus(node.id);
    }

    const threshold = normalizeAIRouterCircuitFailureThreshold(
      node.circuitFailureThreshold
    );
    const hasErrorMessage = Boolean(options?.errorMessage);
    const errorMessage = options?.errorMessage
      ? truncateErrorMessage(options.errorMessage)
      : '';
    const routerId = node.routerId ?? '';
    const entryTtlMs = computeEntryTtlMs(cooldownMs);

    return this.runWithStorage(
      async (client) => {
        if (routerId) {
          await client.eval(
            ADD_ROUTER_INDEX_SCRIPT,
            1,
            this.getRouterKey(routerId),
            node.id,
            String(entryTtlMs)
          );
        }

        const result = (await client.eval(
          RECORD_FAILURE_SCRIPT,
          1,
          this.getNodeKey(node.id),
          String(now),
          String(cooldownMs),
          String(threshold),
          options?.isProbe ? '1' : '0',
          options?.forcedFallback ? '1' : '0',
          hasErrorMessage ? '1' : '0',
          errorMessage,
          routerId,
          String(entryTtlMs)
        )) as [
          string,
          string,
          string,
          string,
          string | null | false,
          string,
        ];

        const previousRouterId = result?.[5] ? String(result[5]) : '';
        if (routerId && previousRouterId && previousRouterId !== routerId) {
          await this.runBestEffortIndexCleanup(() =>
            client.srem(this.getRouterKey(previousRouterId), node.id)
          );
        }

        const entry: AIRouterCircuitEntry = {
          routerId: routerId || previousRouterId || undefined,
          consecutiveFailures: parseNullableNumber(result?.[0]) ?? 1,
          openedAt: parseNullableNumber(result?.[1]),
          cooldownUntil: parseNullableNumber(result?.[2]),
          lastFailureAt: parseNullableNumber(result?.[3]) ?? now,
          lastError:
            result?.[4] !== false &&
            result?.[4] !== null &&
            result?.[4] !== undefined
              ? String(result[4])
              : null,
          probeInFlight: false,
          probeStartedAt: null,
        };

        return toCircuitStatus(node.id, entry, now);
      },
      () => this.recordMemoryFailure(node, { ...options, now })
    );
  }

  async getCooldownUntil(
    node: AIRouterCircuitNodeConfig
  ): Promise<number | null> {
    if (normalizeAIRouterCircuitCooldownMs(node.circuitCooldownMs) <= 0) {
      return null;
    }

    return this.runWithStorage(
      async (client) => {
        const raw = await client.hget(
          this.getNodeKey(node.id),
          'cooldownUntil'
        );
        return parseNullableNumber(raw);
      },
      () => this.memoryEntries.get(node.id)?.cooldownUntil ?? null
    );
  }

  async resetNode(nodeId: string): Promise<boolean> {
    return this.runWithStorage(
      async (client) => {
        const result = (await client.eval(
          DELETE_NODE_SCRIPT,
          1,
          this.getNodeKey(nodeId)
        )) as [number | string, string | null];

        const deleted = Number(result?.[0]) > 0;
        if (result?.[1]) {
          await this.runBestEffortIndexCleanup(() =>
            client.srem(this.getRouterKey(String(result[1])), nodeId)
          );
        }

        this.memoryEntries.delete(nodeId);
        return deleted;
      },
      () => this.memoryEntries.delete(nodeId)
    );
  }

  async resetNodes(nodeIds: string[]): Promise<number> {
    const uniqueNodeIds = [...new Set(nodeIds)];
    if (uniqueNodeIds.length === 0) {
      return 0;
    }

    return this.runWithStorage(
      async (client) => {
        const pipeline = client.pipeline();
        for (const nodeId of uniqueNodeIds) {
          pipeline.eval(DELETE_NODE_SCRIPT, 1, this.getNodeKey(nodeId));
        }

        const results = await pipeline.exec();
        if (!results || results.length !== uniqueNodeIds.length) {
          throw new Error('Redis pipeline returned incomplete reset results');
        }

        let resetCount = 0;
        const routerRemovals = new Map<string, string[]>();

        for (let i = 0; i < uniqueNodeIds.length; i += 1) {
          const [error, rawResult] = results[i];
          if (error) {
            throw error;
          }
          const result = rawResult as [number | string, string | null];
          if (Number(result?.[0]) > 0) {
            resetCount += 1;
          }
          if (result?.[1]) {
            const routerId = String(result[1]);
            const existing = routerRemovals.get(routerId);
            if (existing) {
              existing.push(uniqueNodeIds[i]);
            } else {
              routerRemovals.set(routerId, [uniqueNodeIds[i]]);
            }
          }
        }

        if (routerRemovals.size > 0) {
          await this.runBestEffortIndexCleanup(async () => {
            const cleanupPipeline = client.pipeline();
            for (const [routerId, members] of routerRemovals.entries()) {
              cleanupPipeline.srem(this.getRouterKey(routerId), ...members);
            }
            await cleanupPipeline.exec();
          });
        }

        this.resetMemoryNodes(uniqueNodeIds);
        return resetCount;
      },
      () => this.resetMemoryNodes(uniqueNodeIds)
    );
  }

  async resetRouter(routerId: string): Promise<number> {
    return this.runWithStorage(
      async (client) => {
        const routerKey = this.getRouterKey(routerId);
        const nodeIds = (await client.smembers(routerKey)).filter((id) =>
          belongsToCircuitGroup(id, routerId)
        );
        let resetCount = 0;

        if (nodeIds.length > 0) {
          const pipeline = client.pipeline();
          for (const nodeId of nodeIds) {
            pipeline.del(this.getNodeKey(nodeId));
          }
          const results = await pipeline.exec();
          if (!results || results.length !== nodeIds.length) {
            throw new Error(
              'Redis pipeline returned incomplete router reset results'
            );
          }

          for (const [error, deleted] of results) {
            if (error) {
              throw error;
            }
            if (Number(deleted) > 0) {
              resetCount += 1;
            }
          }
        }

        await this.runBestEffortIndexCleanup(() => client.del(routerKey));
        this.resetMemoryRouter(routerId);
        return resetCount;
      },
      () => this.resetMemoryRouter(routerId)
    );
  }

  async clear(): Promise<void> {
    await this.runWithStorage(
      async (client) => {
        let cursor = '0';
        const pattern = `${this.keyPrefix}:*`;

        do {
          const [nextCursor, keys] = await client.scan(
            cursor,
            'MATCH',
            pattern,
            'COUNT',
            200
          );
          cursor = nextCursor;

          if (keys.length > 0) {
            const pipeline = client.pipeline();
            for (const key of keys) {
              pipeline.del(key);
            }
            const results = await pipeline.exec();
            if (!results) {
              throw new Error('Redis pipeline returned null during clear');
            }
            for (const [error] of results) {
              if (error) {
                throw error;
              }
            }
          }
        } while (cursor !== '0');

        this.memoryEntries.clear();
      },
      () => {
        this.memoryEntries.clear();
      }
    );
  }

  close() {
    this.resetManagedClient(false);
  }
}

export const aiRouterCircuitBreaker = new AIRouterCircuitBreaker({
  redisUrl: () => (!env.cache.memoryOnly ? env.cache.redisUrl : undefined),
});
