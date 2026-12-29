import { createId } from '@paralleldrive/cuid2';
import { TRPCError } from '@trpc/server';
import { json, Router } from 'express';
import type { Response } from 'express';
import type { IncomingHttpHeaders } from 'node:http';
import { isPlainObject } from 'lodash-es';
import { getRateLimitIp } from '../middleware/authRateLimit.js';
import { acquireWorkerHttp } from '../middleware/workerLimit.js';
import { prisma } from '../model/_client.js';
import { execWorker, loadPublishedWorker } from '../model/worker/index.js';
import { isPublicWorker } from '../model/worker/visibility.js';
import { env } from '../utils/env.js';
import { logger } from '../utils/logger.js';

export const workerRouter = Router();

// A browser request to the app's own origin automatically carries Tianji's
// session cookies. Strip cookie and proxy credentials while preserving
// explicit caller headers (such as Authorization / X-Api-Key) for webhooks.
const credentialHeaders: Record<string, true> = {
  'proxy-authorization': true,
  cookie: true,
  'set-cookie': true,
};

function workerHeaders(headers: IncomingHttpHeaders) {
  const result: Record<string, string> = Object.create(null);
  for (const [name, value] of Object.entries(headers)) {
    if (typeof value === 'string' && !Object.hasOwn(credentialHeaders, name)) {
      result[name] = value;
    }
  }
  return result;
}

workerRouter.all(
  '/:workspaceId/:workerId',
  json({
    limit: '10mb',
    verify: (_req, res, buffer) => {
      (res as Response).locals.workerBodyBytes = buffer.length;
    },
  }),
  async (req, res) => {
    res.set('Cache-Control', 'no-store');
    res.set('X-Content-Type-Options', 'nosniff');
    const fail = (status: number, error: string) =>
      res.status(status).json({ success: false, error });
    if (!env.enableFunctionWorker) {
      return fail(404, 'Function worker is not enabled');
    }

    const { workspaceId, workerId } = req.params;
    try {
      // Never charge a workspace for requests to unknown or private Workers.
      const worker = await prisma.functionWorker.findUnique({
        where: { id: workerId, workspaceId },
        select: {
          active: true,
          visibility: true,
        },
      });
      if (!worker) {
        return fail(
          404,
          'Worker not found or does not belong to this workspace'
        );
      }
      if (!isPublicWorker(worker)) return fail(403, 'Worker is private');
      if (!worker.active) return fail(400, 'Worker is not active');

      const release = env.enableWorkerHttpRateLimit
        ? await acquireWorkerHttp(
            getRateLimitIp(req),
            workspaceId,
            createId()
          )
        : undefined;
      try {
        const snapshot = await loadPublishedWorker(workspaceId, workerId);
        if (!snapshot) return fail(403, 'Worker is no longer available');
        const bodyOnly =
          !Object.keys(req.query).length && isPlainObject(req.body);
        const execution = await execWorker(snapshot.code, {
          scope: { kind: 'worker', workspaceId, workerId },
          environment: snapshot.environment,
          secretValues: snapshot.secretValues,
          modules: snapshot.modules,
          requestPayload: bodyOnly ? req.body : { ...req.query, ...req.body },
          requestPayloadBytes: bodyOnly ? res.locals.workerBodyBytes : undefined,
          context: {
            type: 'http',
            request: {
              method: req.method,
              url: req.url,
              headers: workerHeaders(req.headers),
            },
          },
        });
        if (execution.status !== 'Success') {
          return fail(500, 'Internal server error during worker execution');
        }
        const result = execution.responsePayload;
        if (typeof result === 'string' || typeof result === 'number') {
          return res.type('text/plain').send(String(result));
        }
        return res.json(result);
      } finally {
        await release?.();
      }
    } catch (error) {
      if (error instanceof TRPCError) {
        if (error.code === 'TOO_MANY_REQUESTS') {
          return fail(429, 'Worker rate or concurrency limit reached');
        }
        if (error.code === 'SERVICE_UNAVAILABLE') {
          return fail(503, 'Worker service is temporarily unavailable');
        }
      }
      logger.error('Worker execution error:', error);
      return fail(500, 'Internal server error during worker execution');
    }
  }
);
