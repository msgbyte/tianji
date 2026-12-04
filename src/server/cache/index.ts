import Keyv, { type KeyvStoreAdapter } from 'keyv';
import KeyvRedis from '@keyv/redis';
import KeyvPostgres from '@keyv/postgres';
import { env } from '../utils/env.js';
import { logger } from '../utils/logger.js';
import {
  createWorkerCacheManager,
  scheduleWorkerKVPostgresCleanup,
} from './worker.js';

export const REDIS_CACHE_CONNECT_TIMEOUT_MS = 5_000;
export const REDIS_CACHE_RECONNECT_MAX_DELAY_MS = 2_000;
export const REDIS_CACHE_ERROR_LOG_INTERVAL_MS = 5_000;

interface ThrottledErrorLogger {
  log: (err: unknown) => void;
  reset: () => void;
}

function createThrottledErrorLogger(
  prefix: string,
  intervalMs = REDIS_CACHE_ERROR_LOG_INTERVAL_MS
): ThrottledErrorLogger {
  let lastLoggedAt = 0;
  let suppressedCount = 0;

  return {
    log(err: unknown) {
      try {
        const now = Date.now();
        if (lastLoggedAt > 0 && now - lastLoggedAt < intervalMs) {
          suppressedCount += 1;
          return;
        }

        const suffix =
          suppressedCount > 0
            ? ` (${suppressedCount} similar errors suppressed)`
            : '';
        lastLoggedAt = now;
        suppressedCount = 0;
        logger.error(`${prefix}${suffix}:`, err);
      } catch {
        // Error listeners must never throw synchronously into the Redis socket
        // error handler, otherwise @redis/client aborts its reconnect loop.
      }
    },
    reset() {
      lastLoggedAt = 0;
      suppressedCount = 0;
    },
  };
}

export function createRedisReconnectStrategy(retries: number): number {
  const backoff = Math.min(2 ** retries * 100, REDIS_CACHE_RECONNECT_MAX_DELAY_MS);
  const jitter = Math.floor(Math.random() * 100);
  return backoff + jitter;
}

export interface CreateRedisCacheStoreOptions {
  connectTimeoutMs?: number;
  errorLogIntervalMs?: number;
  onReady?: () => void;
}

export function createRedisCacheStore(
  redisUrl: string,
  options: CreateRedisCacheStoreOptions = {}
): KeyvRedis<unknown> {
  const connectTimeoutMs =
    options.connectTimeoutMs ?? REDIS_CACHE_CONNECT_TIMEOUT_MS;
  const clientErrorLogger = createThrottledErrorLogger(
    '[Cache] Redis client error',
    options.errorLogIntervalMs
  );

  const store = new KeyvRedis(
    {
      url: redisUrl,
      // Fail fast when Redis is temporarily disconnected instead of queuing
      // commands unboundedly in memory and stalling HTTP requests until OOM.
      disableOfflineQueue: true,
      socket: {
        connectTimeout: connectTimeoutMs,
        reconnectStrategy: createRedisReconnectStrategy,
      },
    },
    {
      connectionTimeout: connectTimeoutMs,
    }
  );

  // @keyv/redis@5 does not attach an 'error' listener to the underlying
  // @redis/client instance. Without one, a transient socket error (such as
  // ECONNRESET) throws synchronously inside RedisSocket.#onSocketError before
  // its reconnect loop starts, permanently stranding the client in an open
  // non-ready state.
  const client = store.client;
  if (typeof client?.on === 'function') {
    client.on('error', (err: unknown) => {
      clientErrorLogger.log(err);
    });
    client.on('reconnecting', () => {
      logger.warn('[Cache] Redis client reconnecting');
    });
    client.on('ready', () => {
      clientErrorLogger.reset();
      options.onReady?.();
      logger.info('[Cache] Redis client ready');
    });
  }

  return store;
}

let _cacheManager: Keyv;
let _workerCacheManager: Keyv;
export async function getCacheManager() {
  if (_cacheManager) {
    return _cacheManager;
  }

  const cacheErrorLogger = createThrottledErrorLogger('[Cache] Store error');

  let store: KeyvStoreAdapter | undefined = undefined;
  if (!env.cache.memoryOnly) {
    store = env.cache.redisUrl
      ? createRedisCacheStore(env.cache.redisUrl, {
          onReady: () => cacheErrorLogger.reset(),
        })
      : new KeyvPostgres({
          uri: env.db.url,
          schema: 'cache',
          table: 'cache',
        });
  }

  const cacheManager = new Keyv({
    store: store ?? new Map(),
    ttl: 10 * 60 * 1000,
    namespace: 'tianji-cache',
  });

  cacheManager.on('error', (err: unknown) => {
    cacheErrorLogger.log(err);
  });

  _cacheManager = cacheManager;

  return cacheManager;
}

export async function getWorkerCacheManager() {
  if (_workerCacheManager) {
    return _workerCacheManager;
  }

  const shared = await getCacheManager();
  _workerCacheManager = createWorkerCacheManager(
    shared,
    scheduleWorkerKVPostgresCleanup
  );

  return _workerCacheManager;
}

interface BuildQueryWithCacheOptions {
  /**
   * In-memory cache TTL in milliseconds. Defaults to 30s.
   * Set to 0 to disable the in-memory layer.
   */
  memTTL?: number;
}

interface MemCacheEntry<T> {
  value: T;
  expiry: number;
}

export function buildQueryWithCache<T, Args extends any[]>(
  name: string,
  fetchFn: (...args: Args) => Promise<T>,
  options?: BuildQueryWithCacheOptions
) {
  const id = `cache-query:${name}`;
  const memTTL = options?.memTTL ?? 30_000;
  const memCache = new Map<string, MemCacheEntry<T>>();

  const buildKey = (...args: Args) =>
    [id, ...args.map((a) => JSON.stringify(a))].join('|');

  const get = async (...args: Args): Promise<T> => {
    const key = buildKey(...args);

    // L1: in-memory cache
    if (memTTL > 0) {
      const mem = memCache.get(key);
      if (mem && mem.expiry > Date.now()) {
        return mem.value;
      }
    }

    // L2: distributed cache (Redis / PostgreSQL / Map)
    const cacheManager = await getCacheManager();
    const cachedValue = await cacheManager.get(key);
    if (cachedValue) {
      try {
        const parsed = JSON.parse(String(cachedValue)) as T;
        if (memTTL > 0) {
          memCache.set(key, { value: parsed, expiry: Date.now() + memTTL });
        }
        return parsed;
      } catch (err) {
        console.error(err);
      }
    }

    // L3: fetch from DB
    const realValue = await fetchFn(...args);

    if (realValue != null) {
      await cacheManager.set(key, JSON.stringify(realValue));

      if (memTTL > 0) {
        memCache.set(key, { value: realValue, expiry: Date.now() + memTTL });
      }
    }

    return realValue;
  };

  const update = (...args: Args) => {
    const key = buildKey(...args);

    return async (value: T) => {
      const cacheManager = await getCacheManager();
      await cacheManager.set(key, JSON.stringify(value));

      if (memTTL > 0) {
        memCache.set(key, { value, expiry: Date.now() + memTTL });
      }
    };
  };

  const del = async (...args: Args) => {
    const key = buildKey(...args);

    memCache.delete(key);

    const cacheManager = await getCacheManager();
    await cacheManager.delete(key);
  };

  return { get, del, update };
}

// Export distributed lock functionality
export {
  DistributedLock,
  distributedLock,
  withDistributedLock,
  type DistributedLockOptions,
  type LockResult,
} from './distributedLock.js';
