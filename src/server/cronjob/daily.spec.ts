import { afterEach, describe, expect, test, vi } from 'vitest';
import {
  autoDisableContinuousDownMonitorDaily,
  clearAIRouterLogsDaily,
  clearApplicationEventDaily,
  clearAuditLogDaily,
  clearWebsiteEventDaily,
  dailyUpdateApplicationStoreInfo,
} from './daily.js';
import { prisma } from '../model/_client.js';
import { env } from '../utils/env.js';
import { monitorBroadcast } from '../model/monitor/broadcast.js';

const originalAiGatewayLogClearDays = env.aiGatewayLogClearDays;
const originalAutoDisableMonitorDays = env.autoDisableMonitorDays;
const originalDisableAutoClear = env.disableAutoClear;
const originalAuditLogRetentionDays = env.auditLogRetentionDays;
const originalAnalyticsEventRetentionDays = env.analyticsEventRetentionDays;

afterEach(() => {
  env.aiGatewayLogClearDays = originalAiGatewayLogClearDays;
  env.autoDisableMonitorDays = originalAutoDisableMonitorDays;
  env.disableAutoClear = originalDisableAutoClear;
  env.auditLogRetentionDays = originalAuditLogRetentionDays;
  env.analyticsEventRetentionDays = originalAnalyticsEventRetentionDays;
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('autoDisableContinuousDownMonitorDaily', () => {
  test('automatically stops failing monitors including custom scripts on all replicas', async () => {
    env.autoDisableMonitorDays = 3;
    const candidate = {
      id: 'monitor-a',
      name: 'Script',
      workspaceId: 'workspace-a',
    };
    vi.spyOn(prisma, '$queryRaw').mockResolvedValue([candidate]);
    const update = vi.spyOn(prisma.monitor, 'update').mockResolvedValue({
      ...candidate,
      type: 'custom',
      active: false,
    } as any);
    const publish = vi.spyOn(monitorBroadcast, 'publish').mockResolvedValue();
    vi.spyOn(prisma.monitorEvent, 'create').mockResolvedValue({} as any);

    await autoDisableContinuousDownMonitorDaily();

    expect(update.mock.calls[0][0].where).toEqual({
      id: candidate.id,
      workspaceId: candidate.workspaceId,
    });
    expect(update.mock.calls[0][0].data).toEqual({ active: false });
    expect(publish).toHaveBeenCalledWith('stop', candidate.workspaceId, candidate.id);
  });
});

describe('clearAIRouterLogsDaily', () => {
  test('deletes AI Router logs older than the AI Gateway log retention cutoff', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-06-13T00:00:00.000Z'));
    env.aiGatewayLogClearDays = 7;
    const deleteMany = vi
      .spyOn(prisma.aIRouterLogs, 'deleteMany')
      .mockResolvedValue({ count: 2 });

    await clearAIRouterLogsDaily();

    expect(deleteMany).toHaveBeenCalledWith({
      where: {
        createdAt: {
          lte: new Date('2026-06-06T00:00:00.000Z'),
        },
      },
    });
  });
});

describe('clearAuditLogDaily', () => {
  test('deletes audit logs older than the configured retention days', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-06-13T00:00:00.000Z'));
    env.disableAutoClear = false;
    env.auditLogRetentionDays = 45;
    const deleteMany = vi
      .spyOn(prisma.workspaceAuditLog, 'deleteMany')
      .mockResolvedValue({ count: 2 });

    await clearAuditLogDaily();

    expect(deleteMany).toHaveBeenCalledWith({
      where: {
        createdAt: {
          lte: new Date('2026-04-29T00:00:00.000Z'),
        },
      },
    });
  });
});

describe('clearWebsiteEventDaily', () => {
  test('skips deletion when retention is disabled', async () => {
    env.analyticsEventRetentionDays = 0;
    const executeRaw = vi.spyOn(prisma, '$executeRaw').mockResolvedValue(0);

    await clearWebsiteEventDaily();

    expect(executeRaw).not.toHaveBeenCalled();
  });

  test('skips deletion when retention days overflow Date range', async () => {
    env.analyticsEventRetentionDays = 999_999_999;
    const executeRaw = vi.spyOn(prisma, '$executeRaw').mockResolvedValue(0);

    await clearWebsiteEventDaily();

    expect(executeRaw).not.toHaveBeenCalled();
  });

  test('deletes website events in batches even when DISABLE_AUTO_CLEAR is enabled', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-06-13T00:00:00.000Z'));
    env.disableAutoClear = true;
    env.analyticsEventRetentionDays = 90;
    const executeRaw = vi
      .spyOn(prisma, '$executeRaw')
      .mockResolvedValueOnce(500)
      .mockResolvedValueOnce(120);

    await clearWebsiteEventDaily({ batchSize: 500, maxBatches: 10 });

    expect(executeRaw).toHaveBeenCalledTimes(2);
    const [sqlStrings, cutoff, limit] = executeRaw.mock.calls[0] as unknown as [
      TemplateStringsArray,
      Date,
      number,
    ];
    expect(sqlStrings.join('')).toContain('DELETE FROM "WebsiteEvent"');
    expect(cutoff).toEqual(new Date('2026-03-15T00:00:00.000Z'));
    expect(limit).toBe(500);
  });

  test('stops after reaching maxBatches limit', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-06-13T00:00:00.000Z'));
    env.analyticsEventRetentionDays = 30;
    const executeRaw = vi.spyOn(prisma, '$executeRaw').mockResolvedValue(100);

    await clearWebsiteEventDaily({ batchSize: 100, maxBatches: 3 });

    expect(executeRaw).toHaveBeenCalledTimes(3);
  });
});

describe('clearApplicationEventDaily', () => {
  test('skips deletion when retention is disabled', async () => {
    env.analyticsEventRetentionDays = 0;
    const executeRaw = vi.spyOn(prisma, '$executeRaw').mockResolvedValue(0);

    await clearApplicationEventDaily();

    expect(executeRaw).not.toHaveBeenCalled();
  });

  test('skips deletion when retention days overflow Date range', async () => {
    env.analyticsEventRetentionDays = 999_999_999;
    const executeRaw = vi.spyOn(prisma, '$executeRaw').mockResolvedValue(0);

    await clearApplicationEventDaily();

    expect(executeRaw).not.toHaveBeenCalled();
  });

  test('deletes application events in batches even when DISABLE_AUTO_CLEAR is enabled', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-06-13T00:00:00.000Z'));
    env.disableAutoClear = true;
    env.analyticsEventRetentionDays = 90;
    const executeRaw = vi
      .spyOn(prisma, '$executeRaw')
      .mockResolvedValueOnce(500)
      .mockResolvedValueOnce(80);

    await clearApplicationEventDaily({ batchSize: 500, maxBatches: 10 });

    expect(executeRaw).toHaveBeenCalledTimes(2);
    const [sqlStrings, cutoff, limit] = executeRaw.mock.calls[0] as unknown as [
      TemplateStringsArray,
      Date,
      number,
    ];
    expect(sqlStrings.join('')).toContain('DELETE FROM "ApplicationEvent"');
    expect(cutoff).toEqual(new Date('2026-03-15T00:00:00.000Z'));
    expect(limit).toBe(500);
  });
});

describe.runIf(process.env.TEST_CRONJOB_APPLICATION)(
  'dailyUpdateApplicationStoreInfo',
  () => {
    test(
      'run dailyUpdateApplicationStoreInfo',
      {
        timeout: 30_000,
      },
      async () => {
        await dailyUpdateApplicationStoreInfo();
      }
    );
  }
);
