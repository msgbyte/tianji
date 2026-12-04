import express from 'express';
import supertest from 'supertest';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { prisma } from '../../model/_client.js';
import { logger } from '../../utils/logger.js';
import { healthRouter } from '../health.js';

describe('health router', () => {
  const app = supertest(express().use('/health', healthRouter));
  const originalTimeoutEnv = process.env.HEALTH_CHECK_DB_TIMEOUT_MS;

  afterEach(() => {
    vi.restoreAllMocks();
    if (originalTimeoutEnv === undefined) {
      delete process.env.HEALTH_CHECK_DB_TIMEOUT_MS;
    } else {
      process.env.HEALTH_CHECK_DB_TIMEOUT_MS = originalTimeoutEnv;
    }
  });

  test('returns 200 without querying the database by default', async () => {
    const querySpy = vi.spyOn(prisma, '$queryRaw');

    const res = await app.get('/health');

    expect(res.status).toBe(200);
    expect(res.body.status).toBe('healthy');
    expect(querySpy).not.toHaveBeenCalled();
  });

  test('returns 200 when ?db succeeds', async () => {
    vi.spyOn(prisma, '$queryRaw').mockResolvedValueOnce([{ '?column?': 1 }] as any);

    const res = await app.get('/health?db');

    expect(res.status).toBe(200);
    expect(res.body.status).toBe('healthy');
    expect(res.body.checks.database.status).toBe('healthy');
  });

  test('returns 503 when ?db query fails', async () => {
    vi.spyOn(logger, 'error').mockImplementation(() => logger);
    vi.spyOn(prisma, '$queryRaw').mockRejectedValueOnce(
      new Error('Connection pool timed out')
    );

    const res = await app.get('/health?db');

    expect(res.status).toBe(503);
    expect(res.body.status).toBe('unhealthy');
    expect(res.body.checks.database).toMatchObject({
      status: 'unhealthy',
      error: 'Database connection failed',
    });
  });

  test('returns 503 within bounded timeout when ?db hangs without unhandled rejection', async () => {
    process.env.HEALTH_CHECK_DB_TIMEOUT_MS = '40';
    vi.spyOn(logger, 'error').mockImplementation(() => logger);

    let rejectLater: ((err: Error) => void) | undefined;
    const hangingQuery = new Promise((_, reject) => {
      rejectLater = reject;
    });
    vi.spyOn(prisma, '$queryRaw').mockReturnValueOnce(hangingQuery as any);

    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => {
      unhandled.push(reason);
    };
    process.on('unhandledRejection', onUnhandled);

    try {
      const res = await app.get('/health?db');

      expect(res.status).toBe(503);
      expect(res.body.status).toBe('unhealthy');
      expect(res.body.checks.database).toMatchObject({
        status: 'unhealthy',
        error: 'Database health check timed out',
      });

      rejectLater?.(new Error('Late P2024 rejection'));
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(unhandled).toEqual([]);
    } finally {
      process.off('unhandledRejection', onUnhandled);
    }
  });
});
