import dayjs from 'dayjs';
import { logger } from '../utils/logger.js';
import { prisma } from '../model/_client.js';
import { env } from '../utils/env.js';
import pMap from 'p-map';
import { upsertStoreInfo } from '../model/application/storeInfo.js';
import { sendNotification } from '../model/notification/index.js';
import { get } from 'lodash-es';
import { token } from '../model/notification/token/index.js';
import { Prisma } from '@prisma/client';
import { monitorManager } from '../model/monitor/index.js';

type WebsiteEventCountSqlReturn = {
  workspace_id: string;
  count: bigint;
}[];

export async function statDailyUsage() {
  logger.info('[statDailyUsage] Statistics Workspace Daily Usage Start');
  const start = dayjs().subtract(1, 'day').startOf('day').toDate();
  const end = dayjs().startOf('day').toDate();
  const date = dayjs().subtract(1, 'day').toDate();

  const [
    websiteAcceptCountRes,
    websiteEventCountRes,
    monitorExecutionCount,
    surveyCount,
    feedEventCount,
  ] = await Promise.all([
    await prisma.$queryRaw<WebsiteEventCountSqlReturn>`
        SELECT
          w.id AS workspace_id,
          COALESCE(COUNT(we.id), 0) AS count
        FROM
          "Workspace" w
        LEFT JOIN
          "Website" ws ON w.id = ws."workspaceId"
        LEFT JOIN
          "WebsiteEvent" we ON ws.id = we."websiteId"
            AND we."createdAt" >= ${start}
            AND we."createdAt" < ${end}
        GROUP BY
          w.id, w.name
        ORDER BY
          w.id`,
    await prisma.$queryRaw<WebsiteEventCountSqlReturn>`
        SELECT
          w.id AS workspace_id,
          COALESCE(COUNT(we.id), 0) AS count
        FROM
          "Workspace" w
        LEFT JOIN
          "Website" ws ON w.id = ws."workspaceId"
        LEFT JOIN
          "WebsiteEvent" we ON ws.id = we."websiteId"
            AND we."eventType" = 2
            AND we."createdAt" >= ${start}
            AND we."createdAt" < ${end}
        GROUP BY
          w.id, w.name
        ORDER BY
          w.id`,
    await prisma.$queryRaw<WebsiteEventCountSqlReturn>`
        SELECT
          w.id AS workspace_id,
          COALESCE(COUNT(md.id), 0) AS count
        FROM
          "Workspace" w
        LEFT JOIN
          "Monitor" m ON w.id = m."workspaceId"
        LEFT JOIN
          "MonitorData" md ON m.id = md."monitorId"
            AND md."createdAt" >= ${start}
            AND md."createdAt" < ${end}
        GROUP BY
          w.id
        ORDER BY
          w.id`,
    await prisma.$queryRaw<WebsiteEventCountSqlReturn>`
        SELECT
          w.id AS workspace_id,
          COALESCE(COUNT(s.id), 0) AS count
        FROM
          "Workspace" w
        LEFT JOIN
          "Survey" s ON w.id = s."workspaceId"
        GROUP BY
          w.id
        ORDER BY
          w.id`,
    await prisma.$queryRaw<WebsiteEventCountSqlReturn>`
        SELECT
          w.id AS workspace_id,
          COALESCE(COUNT(fe.id), 0) AS count
        FROM
          "Workspace" w
        LEFT JOIN
          "FeedChannel" fc ON w.id = fc."workspaceId"
        LEFT JOIN
          "FeedEvent" fe ON fc.id = fe."channelId"
            AND fe."createdAt" >= ${start}
            AND fe."createdAt" < ${end}
        GROUP BY
          w.id
        ORDER BY
          w.id`,
  ]);

  const map: Map<string, Prisma.WorkspaceDailyUsageCreateManyInput> = new Map();

  const blank: Omit<Prisma.WorkspaceDailyUsageCreateManyInput, 'workspaceId'> =
    {
      websiteAcceptedCount: 0,
      websiteEventCount: 0,
      monitorExecutionCount: 0,
      surveyCount: 0,
      feedEventCount: 0,
      date,
    };

  websiteAcceptCountRes.forEach((item) => {
    const workspaceId = item.workspace_id;
    map.set(workspaceId, {
      ...blank,
      ...map.get(workspaceId),
      workspaceId,
      websiteAcceptedCount: Number(item.count),
    });
  });

  websiteEventCountRes.forEach((item) => {
    const workspaceId = item.workspace_id;
    map.set(workspaceId, {
      ...blank,
      ...map.get(workspaceId),
      workspaceId,
      websiteEventCount: Number(item.count),
    });
  });

  monitorExecutionCount.forEach((item) => {
    const workspaceId = item.workspace_id;
    map.set(workspaceId, {
      ...blank,
      ...map.get(workspaceId),
      workspaceId,
      monitorExecutionCount: Number(item.count),
    });
  });

  surveyCount.forEach((item) => {
    const workspaceId = item.workspace_id;
    map.set(workspaceId, {
      ...blank,
      ...map.get(workspaceId),
      workspaceId,
      surveyCount: Number(item.count),
    });
  });

  feedEventCount.forEach((item) => {
    const workspaceId = item.workspace_id;
    map.set(workspaceId, {
      ...blank,
      ...map.get(workspaceId),
      workspaceId,
      feedEventCount: Number(item.count),
    });
  });

  await prisma.workspaceDailyUsage.createMany({
    data: Array.from(map.values()),
    skipDuplicates: true,
  });

  logger.info('[statDailyUsage] Statistics Workspace Daily Usage Completed');
}

/**
 * Clear over 1 month data
 */
export async function clearMonitorDataDaily() {
  if (env.disableAutoClear) {
    return;
  }

  const date = dayjs().subtract(32, 'days').toDate();
  logger.info(
    '[clearMonitorDataDaily] Start clear monitor data before:',
    date.toISOString()
  );
  const res = await prisma.monitorData.deleteMany({
    where: {
      createdAt: {
        lte: date,
      },
    },
  });

  logger.info(
    '[clearMonitorDataDaily] Clear monitor completed, delete record:',
    res.count
  );
}

/**
 * Clear over 1 month data
 */
export async function clearMonitorEventDaily() {
  if (env.disableAutoClear) {
    return;
  }

  const date = dayjs().subtract(1, 'month').toDate();
  logger.info(
    '[clearMonitorEventDaily] Start clear monitor data before:',
    date.toISOString()
  );
  const res = await prisma.monitorEvent.deleteMany({
    where: {
      createdAt: {
        lte: date,
      },
    },
  });

  logger.info(
    '[clearMonitorEventDaily] Clear monitor completed, delete record:',
    res.count
  );
}

/**
 * Clear expired audit logs
 */
export async function clearAuditLogDaily() {
  if (env.disableAutoClear) {
    return;
  }

  const date = dayjs().subtract(env.auditLogRetentionDays, 'days').toDate();
  logger.info(
    '[clearAuditLogDaily] Start clear log data before:',
    date.toISOString()
  );
  const res = await prisma.workspaceAuditLog.deleteMany({
    where: {
      createdAt: {
        lte: date,
      },
    },
  });

  logger.info(
    '[clearAuditLogDaily] Clear log completed, delete record:',
    res.count
  );
}

const ANALYTICS_EVENT_CLEAR_BATCH_SIZE = 5_000;
const ANALYTICS_EVENT_CLEAR_MAX_BATCHES = 100;

interface BatchedEventClearOptions {
  batchSize?: number;
  maxBatches?: number;
}

async function deleteEventsInBatches(params: {
  logPrefix: string;
  label: string;
  cutoff: Date;
  batchSize: number;
  maxBatches: number;
  deleteBatch: (cutoff: Date, batchSize: number) => Promise<number>;
}) {
  const { logPrefix, label, cutoff, batchSize, maxBatches, deleteBatch } =
    params;

  let totalDeleted = 0;
  let batches = 0;
  let hasMore = false;

  while (batches < maxBatches) {
    const deleted = await deleteBatch(cutoff, batchSize);
    totalDeleted += deleted;
    batches += 1;

    if (deleted < batchSize) {
      hasMore = false;
      break;
    }

    hasMore = true;
  }

  if (hasMore) {
    logger.info(
      `${logPrefix} Reached batch limit (${maxBatches} batches, ${totalDeleted} ${label} deleted); remaining expired records will continue in the next daily run`
    );
  }

  return totalDeleted;
}

/**
 * Clear expired PostgreSQL website events (does not touch ClickHouse).
 * Associated WebsiteEventData rows are removed via ON DELETE CASCADE.
 */
export async function clearWebsiteEventDaily(
  options?: BatchedEventClearOptions
) {
  const days = env.analyticsEventRetentionDays;
  if (days <= 0) {
    return;
  }

  const date = dayjs().subtract(days, 'days').toDate();
  if (Number.isNaN(date.getTime())) {
    logger.warn(
      '[clearWebsiteEventDaily] Invalid retention cutoff computed, skipping cleanup:',
      days
    );
    return;
  }

  const batchSize = options?.batchSize ?? ANALYTICS_EVENT_CLEAR_BATCH_SIZE;
  const maxBatches = options?.maxBatches ?? ANALYTICS_EVENT_CLEAR_MAX_BATCHES;

  logger.info(
    '[clearWebsiteEventDaily] Start clear website event data before:',
    date.toISOString()
  );
  const deletedCount = await deleteEventsInBatches({
    logPrefix: '[clearWebsiteEventDaily]',
    label: 'website event(s)',
    cutoff: date,
    batchSize,
    maxBatches,
    deleteBatch: (cutoff, limit) => prisma.$executeRaw`
      DELETE FROM "WebsiteEvent"
      WHERE "id" IN (
        SELECT "id"
        FROM "WebsiteEvent"
        WHERE "createdAt" <= ${cutoff}
        LIMIT ${limit}
      )
    `,
  });

  logger.info(
    '[clearWebsiteEventDaily] Clear website event completed, delete record:',
    deletedCount
  );
}

/**
 * Clear expired PostgreSQL application events (does not touch ClickHouse).
 * Associated ApplicationEventData rows are removed via ON DELETE CASCADE.
 */
export async function clearApplicationEventDaily(
  options?: BatchedEventClearOptions
) {
  const days = env.analyticsEventRetentionDays;
  if (days <= 0) {
    return;
  }

  const date = dayjs().subtract(days, 'days').toDate();
  if (Number.isNaN(date.getTime())) {
    logger.warn(
      '[clearApplicationEventDaily] Invalid retention cutoff computed, skipping cleanup:',
      days
    );
    return;
  }

  const batchSize = options?.batchSize ?? ANALYTICS_EVENT_CLEAR_BATCH_SIZE;
  const maxBatches = options?.maxBatches ?? ANALYTICS_EVENT_CLEAR_MAX_BATCHES;

  logger.info(
    '[clearApplicationEventDaily] Start clear application event data before:',
    date.toISOString()
  );
  const deletedCount = await deleteEventsInBatches({
    logPrefix: '[clearApplicationEventDaily]',
    label: 'application event(s)',
    cutoff: date,
    batchSize,
    maxBatches,
    deleteBatch: (cutoff, limit) => prisma.$executeRaw`
      DELETE FROM "ApplicationEvent"
      WHERE "id" IN (
        SELECT "id"
        FROM "ApplicationEvent"
        WHERE "createdAt" <= ${cutoff}
        LIMIT ${limit}
      )
    `,
  });

  logger.info(
    '[clearApplicationEventDaily] Clear application event completed, delete record:',
    deletedCount
  );
}

/**
 * Https notify
 */
export async function dailyHTTPCertCheckNotify() {
  logger.info('[dailyHTTPCertCheckNotify] Start run dailyHTTPCertCheckNotify');
  const start = Date.now();

  const res = await prisma.$queryRaw<
    { monitorId: string; daysRemaining: number }[]
  >`
    SELECT "monitorId", (payload -> 'certInfo' ->> 'daysRemaining')::int as "daysRemaining"
    FROM "MonitorStatus"
    WHERE "statusName" = 'tls'
      AND "updatedAt" >= now() - interval '1 day'
      AND (payload -> 'certInfo' ->> 'daysRemaining')::int in (1, 3, 7, 14);
  `;

  logger.info(`[dailyHTTPCertCheckNotify] find ${res.length} records`);

  const monitors = await prisma.monitor.findMany({
    where: {
      id: {
        in: res.map((r) => r.monitorId),
      },
    },
    include: {
      notifications: true,
    },
  });

  let sendCount = 0;

  for (const m of monitors) {
    if (m.active === false) {
      continue;
    }

    for (const n of m.notifications) {
      const daysRemaining = res.find(
        (item) => item.monitorId === m.id
      )?.daysRemaining;
      if (!daysRemaining) {
        continue;
      }

      const content = `[${m.name}][${get(m.payload, 'url')}] Certificate will be expired in ${daysRemaining} days`;

      try {
        await sendNotification(n, content, [token.text(content)]).catch(
          logger.error
        );
        sendCount++;
      } catch (err) {
        logger.error(err);
      }
    }
  }

  logger.info(
    `[dailyHTTPCertCheckNotify] run completed, send ${sendCount} notifications, time usage: ${Date.now() - start}ms`
  );
}

/**
 * Update Application Store Info
 */
export async function dailyUpdateApplicationStoreInfo() {
  logger.info(
    '[dailyUpdateApplicationStoreInfo] Start run dailyUpdateApplicationStoreInfo'
  );

  const allStores = await prisma.applicationStoreInfo.findMany({
    select: {
      applicationId: true,
      storeType: true,
      storeId: true,
    },
  });

  await pMap(
    allStores,
    async (storeInfo) => {
      const { applicationId, storeType, storeId } = storeInfo;

      await upsertStoreInfo(applicationId, storeType, storeId);
    },
    {
      concurrency: 3,
      stopOnError: false,
    }
  );

  logger.info(
    '[dailyUpdateApplicationStoreInfo] Completed, update store info:',
    allStores.length
  );
}

export async function clearWorkerExecutionDaily() {
  const days = env.workerExecutionClearDays;
  if (days <= 0) {
    return;
  }

  const date = dayjs().subtract(days, 'days').toDate();
  logger.info(
    '[clearWorkerExecutionDaily] Start clear worker execution data before:',
    date.toISOString()
  );
  const res = await prisma.functionWorkerExecution.deleteMany({
    where: {
      createdAt: {
        lte: date,
      },
    },
  });

  logger.info(
    '[clearWorkerExecutionDaily] Clear completed, delete record:',
    res.count
  );
}

export async function clearWorkerExecutionPayloadDaily() {
  const days = env.workerExecutionPayloadClearDays;
  if (days <= 0) {
    return;
  }

  const date = dayjs().subtract(days, 'days').toDate();
  logger.info(
    '[clearWorkerExecutionPayloadDaily] Start clear worker execution payload before:',
    date.toISOString()
  );
  const res = await prisma.functionWorkerExecution.updateMany({
    where: {
      createdAt: {
        lte: date,
      },
      OR: [
        { requestPayload: { not: Prisma.DbNull } },
        { responsePayload: { not: Prisma.DbNull } },
      ],
    },
    data: {
      requestPayload: Prisma.DbNull,
      responsePayload: Prisma.DbNull,
    },
  });

  logger.info(
    '[clearWorkerExecutionPayloadDaily] Clear completed, update record:',
    res.count
  );
}

export async function clearAIGatewayLogsDaily() {
  const days = env.aiGatewayLogClearDays;
  if (days <= 0) {
    return;
  }

  const date = dayjs().subtract(days, 'days').toDate();
  logger.info(
    '[clearAIGatewayLogsDaily] Start clear AI Gateway logs before:',
    date.toISOString()
  );
  const res = await prisma.aIGatewayLogs.deleteMany({
    where: {
      createdAt: {
        lte: date,
      },
    },
  });

  logger.info(
    '[clearAIGatewayLogsDaily] Clear completed, delete record:',
    res.count
  );
}

export async function clearAIRouterLogsDaily() {
  const days = env.aiGatewayLogClearDays;
  if (days <= 0) {
    return;
  }

  const date = dayjs().subtract(days, 'days').toDate();
  logger.info(
    '[clearAIRouterLogsDaily] Start clear AI Router logs before:',
    date.toISOString()
  );
  const res = await prisma.aIRouterLogs.deleteMany({
    where: {
      createdAt: {
        lte: date,
      },
    },
  });

  logger.info(
    '[clearAIRouterLogsDaily] Clear completed, delete record:',
    res.count
  );
}

export async function clearAIGatewayPayloadDaily() {
  const days = env.aiGatewayPayloadClearDays;
  if (days <= 0) {
    return;
  }

  const date = dayjs().subtract(days, 'days').toDate();
  logger.info(
    '[clearAIGatewayPayloadDaily] Start clear AI Gateway payload before:',
    date.toISOString()
  );
  const res = await prisma.aIGatewayLogs.updateMany({
    where: {
      createdAt: {
        lte: date,
      },
      requestPayload: { not: Prisma.JsonNull },
      OR: [
        { requestPayload: { not: {} } },
        { responsePayload: { not: {} } },
      ],
    },
    data: {
      requestPayload: {},
      responsePayload: {},
    },
  });

  logger.info(
    '[clearAIGatewayPayloadDaily] Clear completed, update record:',
    res.count
  );
}

/**
 * Auto disable monitors that have been continuously down for N days.
 * A monitor is considered "continuously down" only if all of its records
 * within the window have value < 0, and it has at least one record.
 * Newly created monitors (createdAt within the window) are skipped.
 * Controlled by AUTO_DISABLE_MONITOR_DAYS env (0 = disabled).
 */
export async function autoDisableContinuousDownMonitorDaily() {
  const days = env.autoDisableMonitorDays;
  if (days <= 0) {
    return;
  }

  const cutoff = dayjs().subtract(days, 'days').toDate();
  logger.info(
    '[autoDisableContinuousDownMonitorDaily] Start scan, cutoff:',
    cutoff.toISOString()
  );

  const candidates = await prisma.$queryRaw<
    { id: string; name: string; workspaceId: string }[]
  >`
    SELECT m.id, m.name, m."workspaceId"
    FROM "Monitor" m
    WHERE m.active = true
      AND m."createdAt" < ${cutoff}
      AND EXISTS (
        SELECT 1 FROM "MonitorData" md
        WHERE md."monitorId" = m.id
          AND md."createdAt" >= ${cutoff}
      )
      AND NOT EXISTS (
        SELECT 1 FROM "MonitorData" md
        WHERE md."monitorId" = m.id
          AND md."createdAt" >= ${cutoff}
          AND md.value >= 0
      );
  `;

  if (candidates.length === 0) {
    logger.info(
      '[autoDisableContinuousDownMonitorDaily] No monitor needs to be auto disabled'
    );
    return;
  }

  logger.info(
    `[autoDisableContinuousDownMonitorDaily] Found ${candidates.length} monitor(s) to auto disable`
  );

  let successCount = 0;
  for (const candidate of candidates) {
    try {
      // The internal cleanup job must also stop failing custom monitors.
      await monitorManager.setActive(
        candidate.workspaceId,
        candidate.id,
        false,
        true
      );

      await prisma.monitorEvent.create({
        data: {
          monitorId: candidate.id,
          type: 'DOWN',
          message: `Monitor [${candidate.name}] has been auto disabled because it was continuously down for ${days} day(s).`,
        },
      });

      successCount++;
      logger.info(
        `[autoDisableContinuousDownMonitorDaily] Disabled monitor: id=${candidate.id} name=${candidate.name} workspaceId=${candidate.workspaceId}`
      );
    } catch (err) {
      logger.error(
        `[autoDisableContinuousDownMonitorDaily] Disable monitor failed: id=${candidate.id}`,
        err
      );
    }
  }

  logger.info(
    `[autoDisableContinuousDownMonitorDaily] Completed, disabled ${successCount}/${candidates.length} monitor(s)`
  );
}
