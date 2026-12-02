import { Router } from 'express';
import { isPlainObject } from 'lodash-es';
import { param, validate } from '../middleware/validate.js';
import { execStoredWorker, getWorker } from '../model/worker/index.js';
import { logger } from '../utils/logger.js';
import { env } from '../utils/env.js';
import { FunctionWorkerVisibility } from '@prisma/client';

export const workerRouter = Router();

/**
 * Execute a worker by ID
 */
workerRouter.all(
  '/:workspaceId/:workerId',
  validate(param('workspaceId').isString(), param('workerId').isString()),
  async (req, res) => {
    if (!env.enableFunctionWorker) {
      return res.status(500).json({
        success: false,
        error: 'Function worker is not enabled',
      });
    }

    try {
      const { workspaceId, workerId } = req.params;
      const hasQuery = Object.keys(req.query).length > 0;
      const bodyIsPlainObject = isPlainObject(req.body);
      const requestPayload = hasQuery
        ? {
            ...req.query,
            ...req.body,
          }
        : bodyIsPlainObject
          ? req.body
          : { ...req.body };
      const requestPayloadBytes =
        bodyIsPlainObject && typeof req.rawBodyLength === 'number'
          ? hasQuery
            ? req.rawBodyLength +
              Buffer.byteLength(JSON.stringify(req.query), 'utf8')
            : req.rawBodyLength
          : undefined;

      const worker = await getWorker(workerId, workspaceId);

      if (!worker) {
        return res.status(404).json({
          success: false,
          error: 'Worker not found or does not belong to this workspace',
        });
      }

      if (!worker.active) {
        return res.status(400).json({
          success: false,
          error: 'Worker is not active',
        });
      }

      if (worker.visibility === FunctionWorkerVisibility.Private) {
        return res.status(403).json({
          success: false,
          error: 'Worker is private',
        });
      }

      // Execute the worker
      const httpContext = {
        type: 'http',
        request: {
          method: req.method,
          url: req.url,
          headers: { ...req.headers },
        },
      };
      const execution =
        requestPayloadBytes !== undefined
          ? await execStoredWorker(worker, requestPayload, httpContext, {
              requestPayloadBytes,
            })
          : await execStoredWorker(worker, requestPayload, httpContext);

      const response = execution.responsePayload;

      if (typeof response === 'object') {
        res.status(200).json(response);
      } else if (typeof response === 'number') {
        res.status(200).send(String(response));
      } else {
        res.status(200).send(response);
      }
    } catch (error) {
      logger.error('Worker execution error:', error);
      res.status(500).json({
        success: false,
        error: 'Internal server error during worker execution',
      });
    }
  }
);
