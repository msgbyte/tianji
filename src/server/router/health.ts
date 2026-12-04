import { Router } from 'express';
import { version } from '@tianji/shared';
import { prisma } from '../model/_client.js';
import { getCacheManager } from '../cache/index.js';
import { logger } from '../utils/logger.js';
import { parsePositiveIntegerEnv } from '../utils/env.js';

export const healthRouter = Router();

const DEFAULT_DB_HEALTH_TIMEOUT_MS = 3_000;

class HealthCheckTimeoutError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'HealthCheckTimeoutError';
  }
}

function getDbHealthTimeoutMs(): number {
  return parsePositiveIntegerEnv(
    process.env.HEALTH_CHECK_DB_TIMEOUT_MS,
    DEFAULT_DB_HEALTH_TIMEOUT_MS,
    60_000
  );
}

export async function runWithTimeout<T>(
  promise: Promise<T>,
  timeoutMs: number,
  timeoutMessage: string
): Promise<T> {
  // Prevent late rejections from turning into unhandled rejections after timeout.
  promise.catch(() => {});

  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new HealthCheckTimeoutError(timeoutMessage)),
          timeoutMs
        );
        if (typeof timer === 'object' && 'unref' in timer) {
          timer.unref();
        }
      }),
    ]);
  } finally {
    if (timer !== undefined) {
      clearTimeout(timer);
    }
  }
}

healthRouter.get('/', async (req, res) => {
  const startTime = Date.now();
  const checks: Record<
    string,
    { status: 'healthy' | 'unhealthy'; duration?: number; error?: string }
  > = {};

  const checkDb = 'db' in req.query;
  const checkCache = 'cache' in req.query;

  try {
    // Check database connectivity (only when ?db is present)
    if (checkDb) {
      const dbStartTime = Date.now();
      const timeoutMs = getDbHealthTimeoutMs();
      try {
        await runWithTimeout(
          prisma.$queryRaw`SELECT 1`,
          timeoutMs,
          `Database health check timed out after ${timeoutMs}ms`
        );
        checks.database = {
          status: 'healthy',
          duration: Date.now() - dbStartTime,
        };
      } catch (dbError) {
        logger.error('[HealthCheck] Database connection failed:', dbError);
        checks.database = {
          status: 'unhealthy',
          duration: Date.now() - dbStartTime,
          error:
            dbError instanceof HealthCheckTimeoutError
              ? 'Database health check timed out'
              : 'Database connection failed',
        };
      }
    }

    // Check cache connectivity (only when ?cache is present)
    if (checkCache) {
      const cacheStartTime = Date.now();
      try {
        const cacheManager = await getCacheManager();
        const testKey = 'healthcheck:test';
        const testValue = 'ok';

        // Test cache write and read
        await cacheManager.set(testKey, testValue, 1000); // 1 second TTL
        const retrievedValue = await cacheManager.get(testKey);

        if (retrievedValue === testValue) {
          checks.cache = {
            status: 'healthy',
            duration: Date.now() - cacheStartTime,
          };
        } else {
          checks.cache = {
            status: 'unhealthy',
            duration: Date.now() - cacheStartTime,
            error: 'Cache read/write test failed',
          };
        }
      } catch (cacheError) {
        logger.error('[HealthCheck] Cache connection failed:', cacheError);
        checks.cache = {
          status: 'unhealthy',
          duration: Date.now() - cacheStartTime,
          error: 'Cache connection failed',
        };
      }
    }

    // Determine overall health status
    const isHealthy = Object.values(checks).every(
      (check) => check.status === 'healthy'
    );
    const statusCode = isHealthy ? 200 : 503;

    res.status(statusCode).json({
      status: isHealthy ? 'healthy' : 'unhealthy',
      version,
      timestamp: new Date().toISOString(),
      duration: Date.now() - startTime,
      checks,
    });
  } catch (error) {
    logger.error('[HealthCheck] Unexpected error during health check:', error);

    res.status(503).json({
      status: 'unhealthy',
      version,
      timestamp: new Date().toISOString(),
      duration: Date.now() - startTime,
      error: 'Unexpected health check error',
      checks,
    });
  }
});
