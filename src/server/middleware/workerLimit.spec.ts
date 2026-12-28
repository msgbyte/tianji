import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import * as rateLimit from './authRateLimit.js';
import { acquireWorkerHttp, acquireWorkerTest } from './workerLimit.js';

const cache = vi.hoisted(() => ({ redisUrl: undefined as string | undefined }));
vi.mock('../utils/env.js', () => ({ env: { cache } }));
vi.mock('../utils/logger.js', () => ({ logger: { warn: vi.fn() } }));

beforeEach(() => {
  cache.redisUrl = undefined;
  vi.useFakeTimers();
});

afterEach(() => {
  vi.advanceTimersByTime(60_000);
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('Worker HTTP admission', () => {
  test('isolates IP budgets by workspace and keeps dashboard tests independent', async () => {
    const ip = '192.0.2.1';
    for (let i = 0; i < 60; i++) {
      const release = await acquireWorkerHttp(ip, 'one', String(i));
      await release();
    }
    await expect(acquireWorkerHttp(ip, 'one', 'denied')).rejects.toMatchObject({
      code: 'TOO_MANY_REQUESTS',
    });
    const other = await acquireWorkerHttp(ip, 'two', 'other');
    const dashboard = await acquireWorkerTest('user', 'one', 'dashboard');
    await other();
    await dashboard();
    vi.advanceTimersByTime(60_000);
    const next = await acquireWorkerHttp(ip, 'one', 'next');
    await next();
  });

  test('shares the rolling HTTP workspace budget across different client IPs', async () => {
    for (let i = 0; i < 300; i++) {
      const release = await acquireWorkerHttp(
        `192.0.2.${i % 5}`,
        'many',
        String(i)
      );
      await release();
    }
    await expect(
      acquireWorkerHttp('192.0.2.6', 'many', 'overflow')
    ).rejects.toMatchObject({
      code: 'TOO_MANY_REQUESTS',
    });
    vi.advanceTimersByTime(60_000);
    const release = await acquireWorkerHttp('192.0.2.6', 'many', 'next');
    await release();
  });

  test('limits concurrent HTTP runs across IPs and frees completed slots', async () => {
    const releases = await Promise.all(
      Array.from({ length: 15 }, (_, i) =>
        acquireWorkerHttp(`192.0.2.${i % 3}`, 'shared', String(i))
      )
    );
    await expect(
      acquireWorkerHttp('192.0.2.4', 'shared', 'full')
    ).rejects.toMatchObject({
      code: 'TOO_MANY_REQUESTS',
    });
    await releases.shift()!();
    await expect(
      acquireWorkerHttp('192.0.2.1', 'shared', 'busy')
    ).rejects.toMatchObject({
      code: 'TOO_MANY_REQUESTS',
    });
    const next = await acquireWorkerHttp('192.0.2.4', 'shared', 'next');
    await next();
    await Promise.all(releases.map((release) => release()));
  });
});

describe('Worker test admission', () => {
  test('enforces a rolling user budget across workspaces and expires individual starts', async () => {
    for (let index = 0; index < 10; index++) {
      const release = await acquireWorkerTest(
        'user',
        'workspace',
        String(index)
      );
      await release();
      vi.advanceTimersByTime(1_000);
    }
    vi.advanceTimersByTime(49_999);
    await expect(
      acquireWorkerTest('user', 'other', 'denied')
    ).rejects.toMatchObject({
      code: 'TOO_MANY_REQUESTS',
    });
    vi.advanceTimersByTime(1);
    const release = await acquireWorkerTest('user', 'other', 'allowed');
    await release();
    await expect(
      acquireWorkerTest('user', 'other', 'denied-again')
    ).rejects.toMatchObject({
      code: 'TOO_MANY_REQUESTS',
    });
  });

  test('shares the workspace budget across users without charging denied attempts', async () => {
    for (let index = 0; index < 30; index++) {
      const release = await acquireWorkerTest(
        String(index),
        'shared',
        String(index)
      );
      await release();
    }
    await expect(
      acquireWorkerTest('new', 'shared', 'denied')
    ).rejects.toMatchObject({
      code: 'TOO_MANY_REQUESTS',
    });
    for (let index = 0; index < 10; index++) {
      const release = await acquireWorkerTest('new', 'other', String(index));
      await release();
    }
    vi.advanceTimersByTime(60_000);
    const release = await acquireWorkerTest('new', 'shared', 'next');
    await release();
  });

  test('limits simultaneous starts by user and workspace and frees completed slots', async () => {
    const releases = await Promise.all(
      ['a', 'b', 'c'].map((id) => acquireWorkerTest(id, 'shared', id))
    );
    await expect(acquireWorkerTest('a', 'other', 'd')).rejects.toMatchObject({
      code: 'TOO_MANY_REQUESTS',
    });
    await expect(acquireWorkerTest('d', 'shared', 'e')).rejects.toMatchObject({
      code: 'TOO_MANY_REQUESTS',
    });
    await releases[0]();
    const next = await acquireWorkerTest('d', 'shared', 'f');
    await next();
    await releases[1]();
    await releases[2]();
  });

  test('fails closed when the configured Redis instance cannot be reached', async () => {
    cache.redisUrl = 'redis://localhost';
    vi.spyOn(rateLimit, 'getRateLimitRedisClient').mockRejectedValue(
      new Error('connection refused')
    );
    await expect(
      acquireWorkerTest('user', 'shared', 'test')
    ).rejects.toMatchObject({
      code: 'SERVICE_UNAVAILABLE',
    });
  });
});
