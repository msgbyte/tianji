import { afterEach, describe, expect, test, vi } from 'vitest';
import { Prisma } from '@prisma/client';
import { createId } from '@paralleldrive/cuid2';
import { randomUUID } from 'node:crypto';
import { createTestContext } from '../../tests/utils.js';
import { logger } from '../../utils/logger.js';
import { prisma } from '../../model/_client.js';
import {
  flushApplicationEventBatch,
  persistApplicationEventBatch,
} from '../../model/application/index.js';

describe('application router', () => {
  const { app, createTestWorkspace } = createTestContext();

  afterEach(async () => {
    await flushApplicationEventBatch();
    vi.restoreAllMocks();
  });

  test('returns 404 when the application does not exist', async () => {
    const applicationId = createId();
    vi.spyOn(logger, 'warn').mockImplementation(() => logger);

    const { body, status } = await app.post('/api/application/send').send({
      type: 'event',
      payload: {
        application: applicationId,
        name: 'open',
      },
    });

    expect(status).toBe(404);
    expect(body.error).toContain(`Application not found: ${applicationId}`);
  });

  test('returns 503 when session lookup hits a Prisma pool timeout', async () => {
    const workspace = await createTestWorkspace();
    const application = await prisma.application.create({
      data: {
        name: 'Test App',
        workspaceId: workspace.id,
      },
    });
    vi.spyOn(logger, 'error').mockImplementation(() => logger);
    const originalFindUnique = prisma.applicationSession.findUnique;
    (prisma.applicationSession as any).findUnique = vi
      .fn()
      .mockRejectedValueOnce(
        new Prisma.PrismaClientKnownRequestError(
          'Timed out fetching a new connection from the connection pool.',
          {
            code: 'P2024',
            clientVersion: Prisma.prismaVersion.client,
          }
        )
      );

    try {
      const { body, status } = await app.post('/api/application/batch').send({
        events: [
          {
            type: 'event',
            payload: {
              application: application.id,
              name: 'launch',
            },
          },
        ],
      });

      expect(status).toBe(503);
      expect(body.error).toBe('Database unavailable');
    } finally {
      (prisma.applicationSession as any).findUnique = originalFindUnique;
    }
  });

  test('fails fast with 503 on batch identify when database becomes unavailable', async () => {
    const workspace = await createTestWorkspace();
    const application = await prisma.application.create({
      data: {
        name: 'Batch Fail Fast App',
        workspaceId: workspace.id,
      },
    });
    vi.spyOn(logger, 'error').mockImplementation(() => logger);
    const txSpy = vi.spyOn(prisma, '$transaction').mockRejectedValue(
      new Prisma.PrismaClientKnownRequestError(
        'Timed out fetching a new connection from the connection pool.',
        {
          code: 'P2024',
          clientVersion: Prisma.prismaVersion.client,
        }
      )
    );

    const { body, status } = await app.post('/api/application/batch').send({
      events: [
        {
          type: 'identify',
          payload: {
            application: application.id,
            data: { plan: 'pro' },
          },
        },
        {
          type: 'identify',
          payload: {
            application: application.id,
            data: { plan: 'team' },
          },
        },
      ],
    });

    expect(status).toBe(503);
    expect(body.error).toBe('Database unavailable');
    expect(txSpy).toHaveBeenCalledTimes(1);
  });

  test('queues application batch events and persists them in bulk on flush', async () => {
    const workspace = await createTestWorkspace();
    const application = await prisma.application.create({
      data: {
        name: 'Batch Queue App',
        workspaceId: workspace.id,
      },
    });

    const { body, status } = await app
      .post('/api/application/batch')
      .set('user-agent', 'TestApp/1.0')
      .send({
        events: [
          {
            type: 'event',
            payload: {
              application: application.id,
              name: 'screen_open',
              screen: 'Home',
              data: { tab: 'inicio', count: 2 },
            },
          },
          {
            type: 'event',
            payload: {
              application: application.id,
              name: 'button_click',
              screen: 'Home',
            },
          },
        ],
      });

    expect(status).toBe(200);
    expect(body.processed).toBe(2);
    expect(body.errors).toBe(0);

    await flushApplicationEventBatch();

    const persistedEvents = await prisma.applicationEvent.findMany({
      where: { applicationId: application.id },
      orderBy: { eventName: 'asc' },
      select: { eventName: true, screenName: true },
    });
    const persistedData = await prisma.applicationEventData.findMany({
      where: { applicationId: application.id },
      orderBy: { eventKey: 'asc' },
      select: { eventKey: true, stringValue: true },
    });

    expect(persistedEvents).toEqual([
      { eventName: 'button_click', screenName: 'Home' },
      { eventName: 'screen_open', screenName: 'Home' },
    ]);
    expect(persistedData).toEqual([
      { eventKey: 'count', stringValue: '2' },
      { eventKey: 'tab', stringValue: 'inicio' },
    ]);
  });

  test('drops application events whose session was deleted before flush', async () => {
    const workspace = await createTestWorkspace();
    const application = await prisma.application.create({
      data: {
        name: 'Stale Session App',
        workspaceId: workspace.id,
      },
    });
    const validSession = await prisma.applicationSession.create({
      data: {
        id: randomUUID(),
        applicationId: application.id,
      },
    });
    const staleSession = await prisma.applicationSession.create({
      data: {
        id: randomUUID(),
        applicationId: application.id,
      },
    });
    await prisma.applicationSession.delete({
      where: { id: staleSession.id },
    });

    const errorSpy = vi.spyOn(logger, 'error').mockImplementation(() => logger);
    const warnSpy = vi.spyOn(logger, 'warn').mockImplementation(() => logger);

    await persistApplicationEventBatch([
      {
        event: {
          id: createId(),
          applicationId: application.id,
          sessionId: validSession.id,
          eventName: 'valid_event',
        },
      },
      {
        event: {
          id: createId(),
          applicationId: application.id,
          sessionId: staleSession.id,
          eventName: 'stale_event',
        },
      },
    ]);

    const events = await prisma.applicationEvent.findMany({
      where: { applicationId: application.id },
      select: { sessionId: true, eventName: true },
    });

    expect(events).toEqual([
      { sessionId: validSession.id, eventName: 'valid_event' },
    ]);
    expect(errorSpy).not.toHaveBeenCalled();
    expect(
      warnSpy.mock.calls.some((call) =>
        call.some((arg) =>
          String(arg).includes(
            'Dropped 1 item(s) because their sessions no longer exist'
          )
        )
      )
    ).toBe(true);
  });
});
