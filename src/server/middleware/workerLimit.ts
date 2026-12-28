import { TRPCError } from '@trpc/server';
import { env } from '../utils/env.js';
import { logger } from '../utils/logger.js';
import { getRateLimitRedisClient } from './authRateLimit.js';

const WINDOW_MS = 60_000;
const policies = {
  test: {
    caller: { starts: 10, active: 1 },
    workspace: { starts: 30, active: 3 },
  },
  http: {
    caller: { starts: 60, active: 5 },
    workspace: { starts: 300, active: 15 },
  },
};

// Without Redis, admission and release are synchronous within this process.
type Bucket = { starts: number[]; active: number };
const buckets = new Map<string, Bucket>();

function localBucket(key: string, now: number) {
  const bucket = buckets.get(key) ?? { starts: [], active: 0 };
  while (bucket.starts.length && bucket.starts[0] <= now - WINDOW_MS) {
    bucket.starts.shift();
  }
  return bucket;
}

function reserveLocal(key: string, bucket: Bucket, now: number) {
  if (!buckets.has(key)) {
    buckets.set(key, bucket);
    const expire = () => {
      const remaining =
        bucket.starts[bucket.starts.length - 1] + WINDOW_MS - Date.now();
      if (remaining > 0 || bucket.active) {
        setTimeout(expire, remaining > 0 ? remaining : WINDOW_MS).unref();
      } else {
        buckets.delete(key);
      }
    };
    setTimeout(expire, WINDOW_MS).unref();
  }
  bucket.starts.push(now);
  bucket.active++;
}

export function acquireWorkerTest(
  userId: string,
  workspaceId: string,
  executionId: string
) {
  return acquire('test', `user:${userId}`, workspaceId, executionId);
}

export function acquireWorkerHttp(
  ip: string,
  workspaceId: string,
  executionId: string
) {
  return acquire('http', `ip:${workspaceId}:${ip}`, workspaceId, executionId);
}

// Check both budgets before charging either. Active IDs expire after a crashed
// runner and a late release can only remove its own execution.
const reserveScript = `
local t = redis.call('TIME')
local now = t[1] * 1000 + math.floor(t[2] / 1000)
for i = 1, 4 do
  redis.call('ZREMRANGEBYSCORE', KEYS[i], '-inf', now - tonumber(ARGV[1]))
  if redis.call('ZCARD', KEYS[i]) >= tonumber(ARGV[i + 2]) then return 0 end
end
for i = 1, 4 do
  redis.call('ZADD', KEYS[i], now, ARGV[2])
  redis.call('PEXPIRE', KEYS[i], ARGV[1])
end
return 1
`;

async function acquire(
  kind: keyof typeof policies,
  callerKey: string,
  workspaceId: string,
  executionId: string
): Promise<() => void | Promise<void>> {
  const policy = policies[kind];
  const prefix = `tianji:{worker-${kind}}`;
  const userKey = `${prefix}:${callerKey}`;
  const workspaceKey = `${prefix}:workspace:${workspaceId}`;
  const limited = () =>
    new TRPCError({
      code: 'TOO_MANY_REQUESTS',
      message: `Worker ${kind} rate or concurrency limit reached. Try again later.`,
    });
  if (!env.cache.redisUrl) {
    const now = Date.now();
    const user = localBucket(userKey, now);
    const workspace = localBucket(workspaceKey, now);
    if (
      user.active >= policy.caller.active ||
      user.starts.length >= policy.caller.starts ||
      workspace.active >= policy.workspace.active ||
      workspace.starts.length >= policy.workspace.starts
    ) {
      throw limited();
    }
    reserveLocal(userKey, user, now);
    reserveLocal(workspaceKey, workspace, now);
    return () => {
      user.active--;
      workspace.active--;
    };
  }

  const userActive = `${userKey}:active`;
  const workspaceActive = `${workspaceKey}:active`;
  try {
    const client = await getRateLimitRedisClient(env.cache.redisUrl);
    const accepted = await client.eval(
      reserveScript,
      4,
      userKey,
      workspaceKey,
      userActive,
      workspaceActive,
      WINDOW_MS,
      executionId,
      policy.caller.starts,
      policy.workspace.starts,
      policy.caller.active,
      policy.workspace.active
    );
    if (accepted !== 1) throw limited();
    return async () => {
      try {
        await Promise.all([
          client.zrem(userActive, executionId),
          client.zrem(workspaceActive, executionId),
        ]);
      } catch {
        logger.warn(
          `Worker ${kind} slot release failed. The lease will expire.`
        );
      }
    };
  } catch (error) {
    if (error instanceof TRPCError) throw error;
    throw new TRPCError({
      code: 'SERVICE_UNAVAILABLE',
      message: `Worker ${kind} limits are temporarily unavailable.`,
    });
  }
}
