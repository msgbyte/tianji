import { beforeEach, describe, expect, test, vi } from 'vitest';
import type {
  AIRouterCircuitRedisClient,
  AIRouterCircuitRedisPipeline,
} from './circuitBreaker.js';

const redisMocks = vi.hoisted(() => ({
  instances: [] as Array<{
    url: string;
    options: Record<string, unknown>;
    client: FakeRedisClientLike;
  }>,
  shouldFailConnect: false,
  sharedBackend: null as FakeRedisStore | null,
  env: {
    cache: {
      memoryOnly: false,
      redisUrl: undefined as string | undefined,
    },
  },
  warn: vi.fn(),
}));

interface FakeRedisStore {
  hashes: Map<string, Map<string, string>>;
  sets: Map<string, Set<string>>;
  ttls: Map<string, number>;
}

interface FakeRedisClientLike extends AIRouterCircuitRedisClient {
  connect: ReturnType<typeof vi.fn>;
  disconnect: ReturnType<typeof vi.fn>;
  on: ReturnType<typeof vi.fn>;
  emit: (event: string, ...args: unknown[]) => void;
  failNextCommand?: Error | null;
}

function createFakeRedisStore(): FakeRedisStore {
  return {
    hashes: new Map(),
    sets: new Map(),
    ttls: new Map(),
  };
}

function createFakeRedisClient(
  store: FakeRedisStore = createFakeRedisStore()
): FakeRedisClientLike {
  const listeners = new Map<string, Array<(...args: unknown[]) => void>>();

  const deleteKey = (key: string): number => {
    const deletedHash = store.hashes.delete(key);
    const deletedSet = store.sets.delete(key);
    store.ttls.delete(key);
    return deletedHash || deletedSet ? 1 : 0;
  };

  const evalSync = (
    script: string,
    _numKeys: number,
    ...args: Array<string | number>
  ): unknown => {
    const key = String(args[0]);
    const argv = args.slice(1).map((arg) => String(arg));

    if (script.includes("'probeStartedAt'") && script.includes("'EXISTS'")) {
      // TRY_ACQUIRE_ATTEMPT_SCRIPT
      const hash = store.hashes.get(key);
      if (!hash) {
        return [1, 0, ''];
      }
      const cooldownUntil = hash.get('cooldownUntil');
      let probeInFlight = hash.get('probeInFlight');
      const probeStartedAt = hash.get('probeStartedAt');
      if (!cooldownUntil) {
        return [1, 0, ''];
      }

      const now = Number(argv[0]);
      const probeTimeout = Number(argv[1]);
      const minTtl = Number(argv[2]);
      const cooldownUntilNum = Number(cooldownUntil);

      if (!Number.isFinite(cooldownUntilNum)) {
        return [1, 0, ''];
      }

      if (probeInFlight === '1' && probeStartedAt) {
        const startedAtNum = Number(probeStartedAt);
        if (Number.isFinite(startedAtNum) && now - startedAtNum >= probeTimeout) {
          hash.set('probeInFlight', '0');
          hash.delete('probeStartedAt');
          probeInFlight = '0';
        }
      }

      if (now < cooldownUntilNum) {
        return [0, 0, cooldownUntil];
      }

      if (probeInFlight === '1') {
        return [0, 0, cooldownUntil];
      }

      hash.set('probeInFlight', '1');
      hash.set('probeStartedAt', argv[0]);
      const currentTtl = store.ttls.get(key) ?? -1;
      if (currentTtl === -1 || currentTtl < minTtl) {
        store.ttls.set(key, minTtl);
      }

      return [1, 1, cooldownUntil];
    }

    if (script.includes("HGET', KEYS[1], 'probeInFlight'")) {
      // RELEASE_PROBE_SCRIPT
      const hash = store.hashes.get(key);
      if (hash?.get('probeInFlight') === '1') {
        hash.set('probeInFlight', '0');
        hash.delete('probeStartedAt');
        return 1;
      }
      return 0;
    }

    if (script.includes("'consecutiveFailures'")) {
      // RECORD_FAILURE_SCRIPT
      const now = Number(argv[0]);
      const cooldownMs = Number(argv[1]);
      const threshold = Number(argv[2]);
      const isProbe = argv[3] === '1';
      const forcedFallback = argv[4] === '1';
      const hasErrorMessage = argv[5] === '1';
      const errorMessage = argv[6];
      const routerId = argv[7];
      const entryTtlMs = Number(argv[8]);

      let hash = store.hashes.get(key);
      if (!hash) {
        hash = new Map();
        store.hashes.set(key, hash);
      }

      const currentRouterId = hash.get('routerId') ?? '';
      let consecutiveFailures = Number(hash.get('consecutiveFailures') ?? 0);
      let openedAt = hash.get('openedAt') ?? '';
      let cooldownUntil = hash.get('cooldownUntil') ?? '';
      let lastError: string | null = hash.has('lastError')
        ? (hash.get('lastError') ?? '')
        : null;

      const wasOpenOrHalfOpen = Boolean(cooldownUntil);
      consecutiveFailures += 1;

      if (hasErrorMessage) {
        lastError = errorMessage;
      }

      if (
        wasOpenOrHalfOpen ||
        isProbe ||
        forcedFallback ||
        consecutiveFailures >= threshold
      ) {
        openedAt = String(Math.round(now));
        cooldownUntil = String(Math.round(now + cooldownMs));
      }

      hash.set('consecutiveFailures', String(consecutiveFailures));
      hash.set('lastFailureAt', String(Math.round(now)));
      hash.set('probeInFlight', '0');
      hash.delete('probeStartedAt');

      if (routerId) {
        hash.set('routerId', routerId);
      }
      if (openedAt) {
        hash.set('openedAt', openedAt);
      }
      if (cooldownUntil) {
        hash.set('cooldownUntil', cooldownUntil);
      }
      if (lastError !== null) {
        hash.set('lastError', lastError);
      }

      store.ttls.set(key, entryTtlMs);

      return [
        String(consecutiveFailures),
        openedAt,
        cooldownUntil,
        String(Math.round(now)),
        lastError,
        currentRouterId,
      ];
    }

    if (script.includes("'SADD'")) {
      // ADD_ROUTER_INDEX_SCRIPT
      let set = store.sets.get(key);
      if (!set) {
        set = new Set();
        store.sets.set(key, set);
      }
      set.add(argv[0]);
      const ttl = Number(argv[1]);
      const currentTtl = store.ttls.get(key) ?? -1;
      if (currentTtl === -1 || currentTtl < ttl) {
        store.ttls.set(key, ttl);
      }
      return 1;
    }

    if (script.includes("HGET', KEYS[1], 'routerId'")) {
      // DELETE_NODE_SCRIPT
      const routerId = store.hashes.get(key)?.get('routerId') ?? '';
      const deleted = deleteKey(key);
      return [deleted, routerId];
    }

    throw new Error(`Unsupported Lua script in fake Redis: ${script}`);
  };

  const client: FakeRedisClientLike = {
    status: 'wait',
    failNextCommand: null,
    connect: vi.fn(async () => {
      if (redisMocks.shouldFailConnect) {
        client.status = 'close';
        throw new Error('ECONNREFUSED');
      }
      client.status = 'ready';
    }),
    disconnect: vi.fn(() => {
      client.status = 'end';
    }),
    on: vi.fn((event: string, handler: (...args: unknown[]) => void) => {
      const list = listeners.get(event) ?? [];
      list.push(handler);
      listeners.set(event, list);
      return client;
    }),
    emit(event: string, ...args: unknown[]) {
      for (const handler of listeners.get(event) ?? []) {
        handler(...args);
      }
    },
    async eval(
      script: string,
      numKeys: number,
      ...args: Array<string | number>
    ) {
      if (client.failNextCommand) {
        const error = client.failNextCommand;
        client.failNextCommand = null;
        throw error;
      }
      return evalSync(script, numKeys, ...args);
    },
    async hget(key: string, field: string) {
      if (client.failNextCommand) {
        const error = client.failNextCommand;
        client.failNextCommand = null;
        throw error;
      }
      return store.hashes.get(key)?.get(field) ?? null;
    },
    async hgetall(key: string) {
      if (client.failNextCommand) {
        const error = client.failNextCommand;
        client.failNextCommand = null;
        throw error;
      }
      const hash = store.hashes.get(key);
      if (!hash) {
        return {};
      }
      return Object.fromEntries(hash.entries());
    },
    async smembers(key: string) {
      if (client.failNextCommand) {
        const error = client.failNextCommand;
        client.failNextCommand = null;
        throw error;
      }
      return [...(store.sets.get(key) ?? [])];
    },
    async srem(key: string, ...members: string[]) {
      if (client.failNextCommand) {
        const error = client.failNextCommand;
        client.failNextCommand = null;
        throw error;
      }
      const set = store.sets.get(key);
      if (!set) {
        return 0;
      }
      let removed = 0;
      for (const member of members) {
        if (set.delete(member)) {
          removed += 1;
        }
      }
      return removed;
    },
    async del(...keys: string[]) {
      if (client.failNextCommand) {
        const error = client.failNextCommand;
        client.failNextCommand = null;
        throw error;
      }
      let count = 0;
      for (const key of keys) {
        count += deleteKey(key);
      }
      return count;
    },
    async scan(
      _cursor: string | number,
      _matchToken: 'MATCH',
      pattern: string,
      _countToken: 'COUNT',
      _count: number
    ) {
      if (client.failNextCommand) {
        const error = client.failNextCommand;
        client.failNextCommand = null;
        throw error;
      }
      const prefix = pattern.endsWith('*') ? pattern.slice(0, -1) : pattern;
      const allKeys = new Set<string>([
        ...store.hashes.keys(),
        ...store.sets.keys(),
      ]);
      const matched = [...allKeys].filter((key) => key.startsWith(prefix));
      return ['0', matched];
    },
    pipeline(): AIRouterCircuitRedisPipeline {
      const ops: Array<() => unknown> = [];
      const pipe: AIRouterCircuitRedisPipeline = {
        hgetall(key: string) {
          ops.push(() => {
            const hash = store.hashes.get(key);
            return hash ? Object.fromEntries(hash.entries()) : {};
          });
          return pipe;
        },
        del(key: string) {
          ops.push(() => deleteKey(key));
          return pipe;
        },
        eval(script: string, numKeys: number, ...args: Array<string | number>) {
          ops.push(() => evalSync(script, numKeys, ...args));
          return pipe;
        },
        srem(key: string, ...members: string[]) {
          ops.push(() => {
            const set = store.sets.get(key);
            if (!set) {
              return 0;
            }
            let removed = 0;
            for (const member of members) {
              if (set.delete(member)) {
                removed += 1;
              }
            }
            return removed;
          });
          return pipe;
        },
        async exec() {
          if (client.failNextCommand) {
            const error = client.failNextCommand;
            client.failNextCommand = null;
            throw error;
          }
          return ops.map((op) => [null, op()] as [Error | null, unknown]);
        },
      };
      return pipe;
    },
  };

  return client;
}

vi.mock('ioredis', () => ({
  Redis: vi.fn(function (url: string, options: Record<string, unknown>) {
    const store = redisMocks.sharedBackend ?? createFakeRedisStore();
    const client = createFakeRedisClient(store);
    redisMocks.instances.push({ url, options, client });
    return client;
  }),
}));

vi.mock('../../utils/env.js', () => ({ env: redisMocks.env }));
vi.mock('../../utils/logger.js', () => ({ logger: { warn: redisMocks.warn } }));

import {
  AIRouterCircuitBreaker,
  DEFAULT_AI_ROUTER_CIRCUIT_COOLDOWN_MS,
  DEFAULT_AI_ROUTER_CIRCUIT_FAILURE_THRESHOLD,
  aiRouterCircuitBreaker,
  normalizeAIRouterCircuitCooldownMs,
  normalizeAIRouterCircuitFailureThreshold,
} from './circuitBreaker.js';

beforeEach(async () => {
  redisMocks.instances = [];
  redisMocks.shouldFailConnect = false;
  redisMocks.sharedBackend = null;
  redisMocks.env.cache.memoryOnly = false;
  redisMocks.env.cache.redisUrl = undefined;
  redisMocks.warn.mockReset();
  aiRouterCircuitBreaker.close();
  await aiRouterCircuitBreaker.clear();
});

describe('AIRouterCircuitBreaker normalization', () => {
  test('normalizes threshold and cooldown bounds with defaults', () => {
    expect(normalizeAIRouterCircuitFailureThreshold(undefined)).toBe(
      DEFAULT_AI_ROUTER_CIRCUIT_FAILURE_THRESHOLD
    );
    expect(normalizeAIRouterCircuitFailureThreshold(0)).toBe(1);
    expect(normalizeAIRouterCircuitFailureThreshold(999)).toBe(100);

    expect(DEFAULT_AI_ROUTER_CIRCUIT_COOLDOWN_MS).toBe(300_000);
    expect(normalizeAIRouterCircuitCooldownMs(undefined)).toBe(
      DEFAULT_AI_ROUTER_CIRCUIT_COOLDOWN_MS
    );
    expect(normalizeAIRouterCircuitCooldownMs(-500)).toBe(0);
    expect(normalizeAIRouterCircuitCooldownMs(9_999_999)).toBe(3_600_000);
  });
});

describe.each([
  {
    backend: 'in-memory',
    createBreaker: () => new AIRouterCircuitBreaker(),
  },
  {
    backend: 'redis',
    createBreaker: () =>
      new AIRouterCircuitBreaker({
        redis: createFakeRedisClient(),
      }),
  },
])('AIRouterCircuitBreaker ($backend)', ({ createBreaker }) => {
  test('preserves business model circuits in older mixed router indexes', async () => {
    const breaker = createBreaker();
    const legacy = { id: 'node', routerId: 'router', circuitFailureThreshold: 1 };
    const business = { ...legacy, id: 'workspace:model:node' };
    await breaker.recordFailure(legacy);
    await breaker.recordFailure(business);

    expect(await breaker.resetRouter(legacy.routerId)).toBe(1);
    expect((await breaker.getStatus(legacy)).state).toBe('closed');
    expect((await breaker.getStatus(business)).state).toBe('open');
    expect(await breaker.resetNode(business.id)).toBe(true);
  });

  test('opens after consecutive failures reach threshold and resets on success', async () => {
    const breaker = createBreaker();
    const node = {
      id: 'node_1',
      routerId: 'router_1',
      circuitFailureThreshold: 3,
      circuitCooldownMs: 60_000,
    };

    expect(await breaker.getStatus(node, 1_000)).toMatchObject({
      nodeId: 'node_1',
      state: 'closed',
      consecutiveFailures: 0,
      remainingCooldownMs: 0,
    });

    await breaker.recordFailure(node, {
      now: 1_000,
      errorMessage: '503 error 1',
    });
    await breaker.recordFailure(node, {
      now: 2_000,
      errorMessage: '503 error 2',
    });

    expect(await breaker.canAttempt(node, 2_500)).toBe(true);
    expect(await breaker.getStatus(node, 2_500)).toMatchObject({
      state: 'closed',
      consecutiveFailures: 2,
      lastError: '503 error 2',
    });

    await breaker.recordFailure(node, {
      now: 3_000,
      errorMessage: '503 error 3',
    });

    expect(await breaker.canAttempt(node, 3_500)).toBe(false);
    expect(await breaker.tryAcquireAttempt(node, 3_500)).toEqual({
      allowed: false,
      isProbe: false,
      cooldownUntil: 63_000,
    });
    expect(await breaker.getStatus(node, 13_000)).toMatchObject({
      state: 'open',
      consecutiveFailures: 3,
      openedAt: 3_000,
      cooldownUntil: 63_000,
      remainingCooldownMs: 50_000,
      lastError: '503 error 3',
    });
    expect(await breaker.getCooldownUntil(node)).toBe(63_000);

    await breaker.recordSuccess(node);
    expect(await breaker.getStatus(node, 14_000)).toMatchObject({
      state: 'closed',
      consecutiveFailures: 0,
      cooldownUntil: null,
      remainingCooldownMs: 0,
      lastError: null,
    });
    expect(await breaker.getCooldownUntil(node)).toBeNull();
  });

  test('allows only a single concurrent half-open probe after cooldown expires and expires stale probe leases', async () => {
    const breaker = createBreaker();
    const node = {
      id: 'node_1',
      routerId: 'router_1',
      circuitFailureThreshold: 1,
      circuitCooldownMs: 30_000,
    };

    await breaker.recordFailure(node, {
      now: 10_000,
      errorMessage: 'upstream down',
    });

    expect((await breaker.tryAcquireAttempt(node, 39_999)).allowed).toBe(false);

    const firstLease = await breaker.tryAcquireAttempt(node, 40_000);
    expect(firstLease).toEqual({
      allowed: true,
      isProbe: true,
      cooldownUntil: 40_000,
    });

    expect(await breaker.getStatus(node, 40_000)).toMatchObject({
      state: 'half-open',
      probeInFlight: true,
      remainingCooldownMs: 0,
    });

    const concurrentLease = await breaker.tryAcquireAttempt(node, 40_100);
    expect(concurrentLease).toEqual({
      allowed: false,
      isProbe: false,
      cooldownUntil: 40_000,
    });

    await breaker.releaseProbe(node.id);
    expect(await breaker.getStatus(node, 40_200)).toMatchObject({
      state: 'half-open',
      probeInFlight: false,
    });

    const retryProbe = await breaker.tryAcquireAttempt(node, 40_300);
    expect(retryProbe).toEqual({
      allowed: true,
      isProbe: true,
      cooldownUntil: 40_000,
    });

    // If a probe hangs past PROBE_LEASE_TIMEOUT_MS (10m), another attempt can take over.
    const staleTakeover = await breaker.tryAcquireAttempt(
      node,
      40_300 + 10 * 60_000
    );
    expect(staleTakeover).toEqual({
      allowed: true,
      isProbe: true,
      cooldownUntil: 40_000,
    });

    await breaker.recordFailure(node, {
      now: 40_300 + 10 * 60_000 + 200,
      errorMessage: 'still down',
      isProbe: true,
    });

    expect(
      await breaker.getStatus(node, 40_300 + 10 * 60_000 + 700)
    ).toMatchObject({
      state: 'open',
      openedAt: 40_300 + 10 * 60_000 + 200,
      cooldownUntil: 40_300 + 10 * 60_000 + 30_200,
      remainingCooldownMs: 29_500,
      probeInFlight: false,
      lastError: 'still down',
    });
  });

  test('disables cooldown when circuitCooldownMs is 0', async () => {
    const breaker = createBreaker();
    const node = {
      id: 'node_disabled',
      circuitFailureThreshold: 1,
      circuitCooldownMs: 0,
    };

    await breaker.recordFailure(node, { now: 1_000, errorMessage: '502' });
    await breaker.recordFailure(node, { now: 2_000, errorMessage: '502' });

    expect(await breaker.canAttempt(node, 2_500)).toBe(true);
    expect(await breaker.tryAcquireAttempt(node, 2_500)).toEqual({
      allowed: true,
      isProbe: false,
      cooldownUntil: null,
    });
    expect((await breaker.getStatus(node, 2_500)).state).toBe('closed');
  });

  test('fetches batch statuses and resets individual nodes, node lists, and routers independently', async () => {
    const breaker = createBreaker();
    const nodeA = {
      id: 'node_a',
      routerId: 'router_a',
      circuitFailureThreshold: 1,
      circuitCooldownMs: 60_000,
    };
    const nodeB = {
      id: 'node_b',
      routerId: 'router_a',
      circuitFailureThreshold: 1,
      circuitCooldownMs: 60_000,
    };
    const nodeC = {
      id: 'node_c',
      routerId: 'router_b',
      circuitFailureThreshold: 1,
      circuitCooldownMs: 60_000,
    };
    const nodeDisabled = {
      id: 'node_disabled',
      routerId: 'router_b',
      circuitFailureThreshold: 1,
      circuitCooldownMs: 0,
    };

    await breaker.recordFailure(nodeA, { now: 1_000, errorMessage: '502' });
    await breaker.recordFailure(nodeB, { now: 1_000, errorMessage: '503' });
    await breaker.recordFailure(nodeC, { now: 1_000, errorMessage: '504' });

    const batchStatuses = await breaker.getStatuses(
      [nodeA, nodeB, nodeC, nodeDisabled],
      2_000
    );
    expect(batchStatuses.map((status) => status.state)).toEqual([
      'open',
      'open',
      'open',
      'closed',
    ]);

    expect(await breaker.resetNode(nodeA.id)).toBe(true);
    expect(await breaker.resetNode(nodeA.id)).toBe(false);
    expect((await breaker.getStatus(nodeA, 2_000)).state).toBe('closed');
    expect((await breaker.getStatus(nodeB, 2_000)).state).toBe('open');

    expect(await breaker.resetRouter('router_a')).toBe(1);
    expect((await breaker.getStatus(nodeB, 2_000)).state).toBe('closed');
    expect((await breaker.getStatus(nodeC, 2_000)).state).toBe('open');

    expect(await breaker.resetNodes([nodeC.id, nodeC.id, 'missing'])).toBe(1);
    expect((await breaker.getStatus(nodeC, 2_000)).state).toBe('closed');
  });
});

describe('AIRouterCircuitBreaker Redis selection and fallback', () => {
  test('shares 5-minute circuit state and single-flight probe lock across instances via Redis', async () => {
    const sharedStore = createFakeRedisStore();
    const instanceA = new AIRouterCircuitBreaker({
      redis: createFakeRedisClient(sharedStore),
    });
    const instanceB = new AIRouterCircuitBreaker({
      redis: createFakeRedisClient(sharedStore),
    });

    const node = {
      id: 'shared_node',
      routerId: 'shared_router',
      circuitFailureThreshold: 2,
      circuitCooldownMs: DEFAULT_AI_ROUTER_CIRCUIT_COOLDOWN_MS,
    };

    await instanceA.recordFailure(node, { now: 1_000, errorMessage: '503 #1' });
    await instanceB.recordFailure(node, { now: 2_000, errorMessage: '503 #2' });

    // Both instances observe the 5-minute open cooldown immediately.
    expect(await instanceA.getStatus(node, 62_000)).toMatchObject({
      state: 'open',
      consecutiveFailures: 2,
      openedAt: 2_000,
      cooldownUntil: 302_000,
      remainingCooldownMs: 240_000,
      lastError: '503 #2',
    });
    expect(await instanceB.tryAcquireAttempt(node, 62_000)).toEqual({
      allowed: false,
      isProbe: false,
      cooldownUntil: 302_000,
    });

    // Only one instance acquires the half-open probe after 5 minutes.
    const leaseA = await instanceA.tryAcquireAttempt(node, 302_000);
    const leaseB = await instanceB.tryAcquireAttempt(node, 302_001);
    expect(leaseA).toEqual({
      allowed: true,
      isProbe: true,
      cooldownUntil: 302_000,
    });
    expect(leaseB).toEqual({
      allowed: false,
      isProbe: false,
      cooldownUntil: 302_000,
    });

    // Recovery on instance A immediately closes the circuit for instance B.
    await instanceA.recordSuccess(node);
    expect((await instanceB.getStatus(node, 302_100)).state).toBe('closed');
    expect(sharedStore.hashes.size).toBe(0);
  });

  test('uses Node memory when REDIS_URL is unset or CACHE_MEMORY_ONLY is enabled, and Redis when REDIS_URL is configured', async () => {
    const node = {
      id: 'env_node',
      routerId: 'env_router',
      circuitFailureThreshold: 1,
      circuitCooldownMs: 300_000,
    };

    // Unset REDIS_URL -> pure in-memory, no Redis client created.
    await aiRouterCircuitBreaker.recordFailure(node, {
      now: 1_000,
      errorMessage: 'local failure',
    });
    expect(redisMocks.instances).toHaveLength(0);
    expect((await aiRouterCircuitBreaker.getStatus(node, 2_000)).state).toBe(
      'open'
    );

    // REDIS_URL set but CACHE_MEMORY_ONLY=true -> stays in-memory.
    redisMocks.env.cache.redisUrl = 'redis://localhost:6379';
    redisMocks.env.cache.memoryOnly = true;
    await aiRouterCircuitBreaker.clear();
    await aiRouterCircuitBreaker.recordFailure(node, { now: 1_000 });
    expect(redisMocks.instances).toHaveLength(0);

    // REDIS_URL set and CACHE_MEMORY_ONLY=false -> connects to Redis.
    const sharedStore = createFakeRedisStore();
    redisMocks.sharedBackend = sharedStore;
    redisMocks.env.cache.memoryOnly = false;
    await aiRouterCircuitBreaker.recordFailure(node, {
      now: 5_000,
      errorMessage: 'redis outage',
    });

    expect(redisMocks.instances).toHaveLength(1);
    expect(redisMocks.instances[0].url).toBe('redis://localhost:6379');
    expect(
      sharedStore.hashes.get('tianji:ai-router:circuit:node:env_node')?.get(
        'cooldownUntil'
      )
    ).toBe('305000');
    expect(
      sharedStore.sets
        .get('tianji:ai-router:circuit:router:env_router')
        ?.has('env_node')
    ).toBe(true);
    expect(
      await aiRouterCircuitBreaker.getStatus(node, 15_000)
    ).toMatchObject({
      state: 'open',
      cooldownUntil: 305_000,
      remainingCooldownMs: 290_000,
      lastError: 'redis outage',
    });
  });

  test('falls back to Node memory when Redis connection fails and retries after cooldown', async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(1_000_000);
      redisMocks.shouldFailConnect = true;
      const sharedStore = createFakeRedisStore();
      redisMocks.sharedBackend = sharedStore;

      const breaker = new AIRouterCircuitBreaker({
        redisUrl: 'redis://unavailable:6379',
        redisRetryCooldownMs: 5_000,
      });
      const node = {
        id: 'fallback_node',
        routerId: 'fallback_router',
        circuitFailureThreshold: 1,
        circuitCooldownMs: 60_000,
      };

      // Connection fails -> seamlessly falls back to in-memory circuit breaker.
      await breaker.recordFailure(node, {
        now: 10_000,
        errorMessage: 'upstream 503',
      });
      expect(redisMocks.instances).toHaveLength(1);
      expect(redisMocks.warn).toHaveBeenCalledTimes(1);
      expect(await breaker.getStatus(node, 15_000)).toMatchObject({
        state: 'open',
        remainingCooldownMs: 55_000,
        lastError: 'upstream 503',
      });

      // Within retry cooldown, does not spam new connection attempts.
      expect(redisMocks.instances).toHaveLength(1);

      // Once Redis comes back and retry cooldown expires, switches back to Redis.
      redisMocks.shouldFailConnect = false;
      vi.advanceTimersByTime(5_001);

      await breaker.recordFailure(node, {
        now: 20_000,
        errorMessage: 'redis recovered',
      });
      expect(redisMocks.instances).toHaveLength(2);
      expect(
        sharedStore.hashes
          .get('tianji:ai-router:circuit:node:fallback_node')
          ?.get('lastError')
      ).toBe('redis recovered');
    } finally {
      vi.useRealTimers();
    }
  });

  test('falls back to Node memory if an injected Redis command errors transiently', async () => {
    const fakeRedis = createFakeRedisClient();
    const breaker = new AIRouterCircuitBreaker({ redis: fakeRedis });
    const node = {
      id: 'transient_node',
      routerId: 'transient_router',
      circuitFailureThreshold: 1,
      circuitCooldownMs: 60_000,
    };

    fakeRedis.failNextCommand = new Error('Command timed out');
    const status = await breaker.recordFailure(node, {
      now: 1_000,
      errorMessage: 'fallback error',
    });

    expect(status).toMatchObject({
      state: 'open',
      consecutiveFailures: 1,
      cooldownUntil: 61_000,
      lastError: 'fallback error',
    });
    expect(redisMocks.warn).toHaveBeenCalledTimes(1);
  });
});
