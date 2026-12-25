import { type Response, Router } from 'express';
import { body, validate } from '../middleware/validate.js';
import * as yup from 'yup';
import { COLLECTION_TYPE } from '../utils/const.js';
import {
  ApplicationNotFoundError,
  enqueueApplicationEvent,
  findSession,
  saveApplicationSessionData,
} from '../model/application/index.js';
import { createToken, jwtSecret } from '../utils/common.js';
import { isWorkspacePaused } from '../model/billing/workspace.js';
import { promApplicationEventCounter } from '../utils/prometheus/client.js';
import { isDatabaseUnavailableError, isPrismaError } from '../utils/dbUrl.js';
import { logger } from '../utils/logger.js';

export const applicationRouter = Router();

// Shared validation schema for event payload
const eventPayloadSchema = yup.object().shape({
  data: yup.object(),
  language: yup.string().max(35),
  os: yup.string().max(20),
  osVersion: yup.string().strict().max(20),
  application: yup.string().required(),
  name: yup.string().max(50),
  screen: yup.string().max(500),
  params: yup.object(),
});

function handleApplicationError(
  res: Response,
  error: unknown,
  endpoint: 'send' | 'batch',
  requestApplicationId?: string
) {
  if (error instanceof ApplicationNotFoundError) {
    logger.warn('[Application] Application not found in request', {
      endpoint,
      applicationId: error.applicationId || requestApplicationId,
    });
    res.status(404).json({
      error: error.message,
    });
    return;
  }

  const message = error instanceof Error ? error.message : 'Unknown error';

  if (isDatabaseUnavailableError(error)) {
    logger.error('[Application] Database unavailable for request', {
      endpoint,
      applicationId: requestApplicationId,
      error: message,
    });
    res.status(503).json({
      error: 'Database unavailable',
    });
    return;
  }

  if (isPrismaError(error)) {
    logger.error('[Application] Database error for request', {
      endpoint,
      applicationId: requestApplicationId,
      error: message,
    });
    res.status(500).json({
      error: 'Internal server error',
    });
    return;
  }

  logger.warn('[Application] Failed to process request', {
    endpoint,
    applicationId: requestApplicationId,
    error: message,
  });

  res.status(400).json({
    error: message,
  });
}

// Shared function to process a single event
async function processEvent(type: string, payload: any, session: any) {
  const {
    name: eventName,
    data: eventData,
    screen: screenName,
    params: screenParams,
  } = payload;

  if (type === COLLECTION_TYPE.event) {
    enqueueApplicationEvent({
      eventName,
      eventData,
      screenName,
      screenParams,
      ...session,
      sessionId: session.id,
    });
    return { status: 'success', type: 'event' };
  }

  if (type === COLLECTION_TYPE.identify) {
    if (!eventData) {
      throw new Error('Data required for identify event');
    }

    await yup
      .object({ osVersion: yup.string().strict().max(20) })
      .validate(eventData);

    await saveApplicationSessionData({
      ...session,
      sessionData: eventData,
      sessionId: session.id,
    });
    return { status: 'success', type: 'identify' };
  }

  throw new Error(`Unsupported event type: ${type}`);
}

applicationRouter.post(
  '/send',
  validate(
    body('payload')
      .exists()
      .withMessage('payload should be existed')
      .isObject()
      .custom(async (input) => {
        return eventPayloadSchema.required().validate(input);
      }),
    body('type')
      .exists()
      .withMessage('type should be existed')
      .isString()
      .matches(/event|identify/i)
  ),
  async (req, res) => {
    const { type, payload } = req.body;

    try {
      const session = await findSession(req, req.body);

      if (await isWorkspacePaused(session.workspaceId)) {
        res.status(403).send('Workspace is paused.');
        return;
      }

      await processEvent(type, payload, session);
      const token = createToken(session, jwtSecret, { expiresIn: '1d' });
      promApplicationEventCounter.inc({
        applicationId: payload.application,
        eventType: type,
        endpoint: 'send',
      });
      res.send(token);
    } catch (error) {
      handleApplicationError(res, error, 'send', payload?.application);
    }
  }
);

applicationRouter.post(
  '/batch',
  validate(
    body('events')
      .exists()
      .withMessage('events should be existed')
      .isArray({ min: 1, max: 100 })
      .withMessage('events should be an array with 1-100 items')
      .custom(async (events) => {
        // Validate each event in the array
        const eventSchema = yup.object().shape({
          type: yup
            .string()
            .required()
            .matches(/event|identify/i),
          payload: eventPayloadSchema.required(),
        });

        for (const event of events) {
          await eventSchema.validate(event);
        }
        return true;
      })
  ),
  async (req, res) => {
    const { events } = req.body;

    let session;
    try {
      session = await findSession(req, events[0]);

      if (await isWorkspacePaused(session.workspaceId)) {
        res.status(403).send('Workspace is paused.');
        return;
      }
    } catch (error) {
      handleApplicationError(
        res,
        error,
        'batch',
        events[0]?.payload?.application
      );
      return;
    }

    const results = [];
    const errors = [];

    // Process each event in the batch
    for (let i = 0; i < events.length; i++) {
      const event = events[i];
      try {
        const result = await processEvent(event.type, event.payload, session);
        results.push({ index: i, ...result });
        promApplicationEventCounter.inc({
          applicationId: event.payload.application,
          eventType: event.type,
          endpoint: 'batch',
        });
      } catch (error) {
        if (isDatabaseUnavailableError(error)) {
          handleApplicationError(
            res,
            error,
            'batch',
            event.payload?.application
          );
          return;
        }

        errors.push({
          index: i,
          status: 'error',
          message: error instanceof Error ? error.message : 'Unknown error',
        });
      }
    }

    const token = createToken(session, jwtSecret, { expiresIn: '1d' });

    res.json({
      token,
      processed: results.length,
      errors: errors.length,
      results,
      errorDetails: errors.length > 0 ? errors : undefined,
    });
  }
);
