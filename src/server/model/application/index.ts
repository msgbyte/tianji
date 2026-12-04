import { Prisma, Application, ApplicationSession } from '@prisma/client';
import { createId } from '@paralleldrive/cuid2';
import {
  flattenJSON,
  hashUuid,
  isCuid,
  isUuid,
  parseToken,
} from '../../utils/common.js';
import { prisma } from '../_client.js';
import { Request } from 'express';
import { getClientInfo } from '../../utils/detect.js';
import { DATA_TYPE, EVENT_NAME_LENGTH, EVENT_TYPE } from '../../utils/const.js';
import type { DynamicData } from '../../utils/types.js';
import { pick } from 'lodash-es';
import { buildQueryWithCache } from '../../cache/index.js';
import { createBatchWriter } from '../../utils/batchWriter.js';
import { logger } from '../../utils/logger.js';
import { upsertApplicationUser } from './user.js';

export interface ApplicationEventBatchItem {
  event: Prisma.ApplicationEventCreateManyInput;
  eventData?: Prisma.ApplicationEventDataCreateManyInput[];
}

export class ApplicationNotFoundError extends Error {
  constructor(public readonly applicationId: string) {
    super(`Application not found: ${applicationId}.`);
    this.name = 'ApplicationNotFoundError';
  }
}

async function filterBatchByExistingSessions(
  batch: ApplicationEventBatchItem[]
) {
  const sessionIds = [...new Set(batch.map((b) => b.event.sessionId))];
  const sessions = await prisma.applicationSession.findMany({
    where: {
      id: {
        in: sessionIds,
      },
    },
    select: {
      id: true,
    },
  });
  const existingSessionIds = new Set(sessions.map((session) => session.id));
  const filteredBatch = batch.filter((b) =>
    existingSessionIds.has(b.event.sessionId)
  );
  const droppedBatch = batch.filter(
    (b) => !existingSessionIds.has(b.event.sessionId)
  );
  const droppedCount = batch.length - filteredBatch.length;

  if (droppedCount > 0) {
    const applicationIds = [
      ...new Set(droppedBatch.map((b) => b.event.applicationId)),
    ];
    const droppedSessionIds = [
      ...new Set(droppedBatch.map((b) => b.event.sessionId)),
    ];

    logger.warn(
      `[ApplicationEvent] Dropped ${droppedCount} item(s) because their sessions no longer exist.`,
      {
        applicationIds,
        sessionIds: droppedSessionIds.slice(0, 10),
        sessionIdCount: droppedSessionIds.length,
      }
    );
  }

  return filteredBatch;
}

async function writeApplicationEventBatch(batch: ApplicationEventBatchItem[]) {
  const events = batch.map((b) => b.event);
  const allEventData = batch.flatMap((b) => b.eventData ?? []);

  if (allEventData.length > 0) {
    await prisma.$transaction([
      prisma.applicationEvent.createMany({ data: events }),
      prisma.applicationEventData.createMany({ data: allEventData }),
    ]);
  } else {
    await prisma.applicationEvent.createMany({ data: events });
  }
}

function isPrismaErrorCode(err: unknown, code: string) {
  return (
    err instanceof Prisma.PrismaClientKnownRequestError && err.code === code
  );
}

export async function persistApplicationEventBatch(
  batch: ApplicationEventBatchItem[]
) {
  const filteredBatch = await filterBatchByExistingSessions(batch);

  if (filteredBatch.length === 0) {
    return;
  }

  try {
    await writeApplicationEventBatch(filteredBatch);
  } catch (err) {
    if (!isPrismaErrorCode(err, 'P2003')) {
      throw err;
    }

    const retryBatch = await filterBatchByExistingSessions(filteredBatch);

    if (retryBatch.length === 0) {
      return;
    }

    await writeApplicationEventBatch(retryBatch);
  }
}

const applicationEventWriter = createBatchWriter<ApplicationEventBatchItem>({
  name: 'ApplicationEvent',
  flush: persistApplicationEventBatch,
});

export function flushApplicationEventBatch() {
  return applicationEventWriter.flush();
}

export interface ApplicationEventPayload {
  data?: object;
  language?: string;
  os?: string;
  osVersion?: string;
  url?: string;
  application: string;
  name?: string;
  version?: string;
  sdkVersion?: string;
}

export async function findSession(
  req: Request,
  body: any
): Promise<
  ApplicationSession & {
    workspaceId: string;
  }
> {
  // Verify payload
  const { payload } = body;

  const {
    application: applicationId,
    os,
    osVersion,
    language,
    version,
    sdkVersion,
  } = payload as ApplicationEventPayload;

  if (!isCuid(applicationId)) {
    throw new Error('Invalid application ID.');
  }

  // Find application
  const application = await loadApplication(applicationId);

  if (!application) {
    throw new ApplicationNotFoundError(applicationId);
  }

  const cacheToken = req.headers['x-tianji-cache'] as string;
  const cached = cacheToken ? parseToken(cacheToken) : null;
  if (
    cached &&
    typeof cached === 'object' &&
    'id' in cached &&
    typeof cached.id === 'string' &&
    isUuid(cached.id) &&
    'applicationId' in cached &&
    cached.applicationId === applicationId
  ) {
    let session = await loadSession(cached.id);
    if (session && session.applicationId === applicationId) {
      if (osVersion && session.osVersion !== osVersion) {
        session = await prisma.applicationSession.update({
          where: { id: session.id },
          data: { osVersion },
        });
        await delApplicationSessionCache(session.id);
      }
      return { ...session, workspaceId: application.workspaceId };
    }
  }

  const {
    userAgent,
    ip,
    country,
    subdivision1,
    subdivision2,
    city,
    longitude,
    latitude,
    accuracyRadius,
  } = await getClientInfo(req, payload);

  const sessionId = hashUuid(applicationId, ip, userAgent!);

  // Find session
  let session = await loadSession(sessionId);

  // Create a session if not found
  if (!session) {
    session = await prisma.applicationSession
      .upsert({
        where: { id: sessionId },
        create: {
          id: sessionId,
          applicationId,
          os,
          osVersion,
          language,
          ip,
          version,
          sdkVersion,
          country,
          subdivision1,
          subdivision2,
          city,
          longitude,
          latitude,
          accuracyRadius,
        },
        update: {},
      })
      .catch(async (error: unknown) => {
        if (
          !(error instanceof Prisma.PrismaClientKnownRequestError) ||
          error.code !== 'P2002'
        ) {
          throw error;
        }

        // Another request may have created the same session after our lookup.
        const existingSession = await prisma.applicationSession.findUnique({
          where: { id: sessionId },
        });
        if (!existingSession) {
          throw error;
        }

        return existingSession;
      });
  }

  if (osVersion && session.osVersion !== osVersion) {
    session = await prisma.applicationSession.update({
      where: { id: sessionId },
      data: { osVersion },
    });
    await delApplicationSessionCache(sessionId);
  }

  const res: any = { ...session!, workspaceId: application.workspaceId };

  return res;
}

const { get: getApplicationFromCache, del: delApplicationCache } =
  buildQueryWithCache(
    'application',
    async (applicationId: string): Promise<Application | null> => {
      const application = await prisma.application.findUnique({
        where: {
          id: applicationId,
        },
      });

      if (!application || application.deletedAt) {
        return null;
      }

      return application;
    }
  );

export async function loadApplication(
  applicationId: string
): Promise<Application | null> {
  return getApplicationFromCache(applicationId);
}

export { delApplicationCache };

const { get: getApplicationSessionFromCache, del: delApplicationSessionCache } =
  buildQueryWithCache(
    'applicationSession',
    async (sessionId: string): Promise<ApplicationSession | null> => {
      const session = await prisma.applicationSession.findUnique({
        where: {
          id: sessionId,
        },
      });

      if (!session) {
        return null;
      }

      return session;
    }
  );

async function loadSession(
  sessionId: string
): Promise<ApplicationSession | null> {
  return getApplicationSessionFromCache(sessionId);
}

export { delApplicationSessionCache };

function buildApplicationEventDataRows(
  applicationId: string,
  applicationEventId: string,
  eventData: any
): Prisma.ApplicationEventDataCreateManyInput[] {
  const jsonKeys = flattenJSON(eventData);

  return jsonKeys.map((a) => ({
    applicationEventId,
    applicationId,
    eventKey: a.key,
    stringValue:
      a.dynamicDataType === DATA_TYPE.number
        ? String(Number(parseFloat(a.value).toFixed(4)))
        : a.dynamicDataType === DATA_TYPE.date
          ? a.value.split('.')[0] + 'Z'
          : a.value.toString(),
    numberValue: a.dynamicDataType === DATA_TYPE.number ? a.value : null,
    dateValue: a.dynamicDataType === DATA_TYPE.date ? new Date(a.value) : null,
    dataType: a.dynamicDataType,
  }));
}

export function enqueueApplicationEvent(data: {
  sessionId: string;
  applicationId: string;
  eventName?: string;
  eventData?: any;
  screenName?: string;
  screenParams?: Record<string, any>;
}) {
  const {
    applicationId,
    sessionId,
    eventName,
    eventData,
    screenName,
    screenParams,
  } = data;

  const eventId = createId();
  const event: Prisma.ApplicationEventCreateManyInput = {
    id: eventId,
    applicationId,
    sessionId,
    eventType: eventName ? EVENT_TYPE.customEvent : EVENT_TYPE.pageView,
    eventName: eventName ? eventName?.substring(0, EVENT_NAME_LENGTH) : null,
    screenName,
    screenParams,
  };

  const batchEventData = eventData
    ? buildApplicationEventDataRows(applicationId, eventId, eventData)
    : undefined;

  applicationEventWriter.enqueue({ event, eventData: batchEventData });
}

export async function saveApplicationEvent(data: {
  sessionId: string;
  applicationId: string;
  eventName?: string;
  eventData?: any;
  screenName?: string;
  screenParams?: Record<string, any>;
}) {
  const {
    applicationId,
    sessionId,
    eventName,
    eventData,
    screenName,
    screenParams,
  } = data;

  const applicationEvent = await prisma.applicationEvent.create({
    data: {
      applicationId,
      sessionId,
      eventType: eventName ? EVENT_TYPE.customEvent : EVENT_TYPE.pageView,
      eventName: eventName ? eventName?.substring(0, EVENT_NAME_LENGTH) : null,
      screenName,
      screenParams,
    },
  });

  if (eventData) {
    const flattendData = buildApplicationEventDataRows(
      applicationId,
      applicationEvent.id,
      eventData
    );

    await prisma.applicationEventData.createMany({
      data: flattendData,
    });
  }

  return applicationEvent;
}

const builtinSessionDataKeys = [
  'os',
  'osVersion',
  'language',
  'version',
  'sdkVersion',
];
export async function saveApplicationSessionData(data: {
  applicationId: string;
  sessionId: string;
  sessionData: DynamicData;
}) {
  const { applicationId, sessionId, sessionData } = data;
  const userUpdate = upsertApplicationUser(applicationId, sessionData);

  const builtinSessionData = pick(sessionData, builtinSessionDataKeys);
  if (Object.keys(builtinSessionData).length > 0) {
    await prisma.applicationSession.update({
      where: {
        id: sessionId,
      },
      data: builtinSessionData,
    });
    await delApplicationSessionCache(sessionId);
  }

  const jsonKeys = flattenJSON(sessionData);

  const flattendData = jsonKeys.map(
    (a) =>
      ({
        applicationId,
        sessionId,
        key: a.key,
        stringValue:
          a.dynamicDataType === DATA_TYPE.number
            ? String(Number(parseFloat(a.value).toFixed(4)))
            : a.dynamicDataType === DATA_TYPE.date
              ? a.value.split('.')[0] + 'Z'
              : (a.value?.toString() ?? null),
        numberValue: a.dynamicDataType === DATA_TYPE.number ? a.value : null,
        dateValue:
          a.dynamicDataType === DATA_TYPE.date ? new Date(a.value) : null,
        dataType: a.dynamicDataType,
      }) satisfies Prisma.ApplicationSessionDataCreateManyInput
  );

  return prisma.$transaction([
    prisma.applicationSessionData.deleteMany({
      where: {
        sessionId,
      },
    }),
    prisma.applicationSessionData.createMany({
      data: flattendData,
    }),
    ...(userUpdate ? [userUpdate] : []),
  ]);
}
