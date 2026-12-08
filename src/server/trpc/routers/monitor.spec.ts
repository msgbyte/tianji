import { createId } from '@paralleldrive/cuid2';
import { beforeEach, expect, test, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  getWorkspaceUser: vi.fn(),
  verifyUserApiKey: vi.fn(),
  findMonitor: vi.fn(),
  findMonitors: vi.fn(),
  findNotifications: vi.fn(),
  findMonitorStatus: vi.fn(),
  aggregateMonitorData: vi.fn(),
  countMonitorData: vi.fn(),
  upsert: vi.fn(),
  getRunner: vi.fn(),
  ensureRunner: vi.fn(),
  audit: vi.fn(),
}));
vi.mock('../../middleware/auth.js', () => ({
  jwtVerify: () => ({ id: 'user-id', username: 'user', role: 'user' }),
}));
vi.mock('../../model/auth.js', () => ({ authConfig: {} }));
vi.mock('../../model/user.js', () => ({
  verifyUserApiKey: mocks.verifyUserApiKey,
}));
vi.mock('../../model/workspace.js', () => ({
  getWorkspaceUser: mocks.getWorkspaceUser,
}));
vi.mock('../../utils/prometheus/client.js', () => ({
  promTrpcRequest: { startTimer: () => vi.fn() },
}));
vi.mock('../../model/_client.js', () => ({
  prisma: {
    monitor: {
      findUnique: mocks.findMonitor,
      findMany: mocks.findMonitors,
    },
    notification: {
      findMany: mocks.findNotifications,
    },
    monitorStatus: {
      findFirst: mocks.findMonitorStatus,
    },
    monitorData: {
      aggregate: mocks.aggregateMonitorData,
      count: mocks.countMonitorData,
    },
  },
}));
vi.mock('../../model/auditLog.js', () => ({
  createAuditLog: mocks.audit,
  createWorkspaceMutationAuditLog: mocks.audit,
}));
vi.mock('../../model/monitor/index.js', () => ({
  monitorManager: {
    upsert: mocks.upsert,
    getRunner: mocks.getRunner,
    ensureRunner: mocks.ensureRunner,
  },
  getMonitorData: vi.fn(),
  getMonitorPublicInfos: vi.fn(),
  getMonitorRecentData: vi.fn(),
  getMonitorSummaryWithDay: vi.fn(),
}));
vi.mock('../../model/notification/token/index.js', () => ({
  token: { paragraph: (text: string) => ({ type: 'paragraph', content: text }) },
}));
vi.mock('../../utils/vm/index.js', () => ({ runCodeInVM: vi.fn() }));

const { monitorRouter } = await import('./monitor.js');
const caller = monitorRouter.createCaller({
  token: 'test-token',
  timezone: 'utc',
  language: 'en',
  req: {} as any,
  origin: '',
});

beforeEach(() => {
  vi.resetAllMocks();
  mocks.getWorkspaceUser.mockResolvedValue({ role: 'write' });
  mocks.upsert.mockImplementation(async (input) => ({
    ...input,
    id: input.id ?? createId(),
    createdAt: new Date(),
    updatedAt: new Date(),
  }));
});

test.each([{}, { pushToken: '' }, { pushToken: 'replacement-token' }])(
  'editing preserves the existing push token with payload %j',
  async (payload) => {
    const workspaceId = createId();
    const id = createId();
    mocks.findMonitor.mockResolvedValue({
      payload: { pushToken: 'existing-token' },
    });
    for (const type of ['push', 'http']) {
      await caller.upsert({
        workspaceId,
        id,
        name: 'Edited monitor',
        type,
        payload,
      });
      expect(mocks.upsert).toHaveBeenLastCalledWith(
        expect.objectContaining({
          workspaceId,
          id,
          payload: { pushToken: 'existing-token' },
        })
      );
    }
    expect(mocks.audit).toHaveBeenCalledTimes(2);
  }
);

test('write can create monitors but cannot delete or rotate their tokens', async () => {
  const workspaceId = createId();
  const monitor = await caller.upsert({
    workspaceId,
    name: 'New monitor',
    type: 'push',
    payload: {},
  });
  expect(mocks.findMonitor).not.toHaveBeenCalled();
  await expect(
    caller.delete({ workspaceId, monitorId: monitor.id })
  ).rejects.toMatchObject({ code: 'FORBIDDEN' });
  await expect(
    caller.regeneratePushToken({ workspaceId, monitorId: monitor.id })
  ).rejects.toMatchObject({ code: 'FORBIDDEN' });
  expect(mocks.audit).toHaveBeenCalledOnce();
});

test('all and get redact sensitive monitor payload fields for readOnly members', async () => {
  const workspaceId = createId();
  const monitorId = createId();
  const now = new Date();
  const storedMonitor = {
    id: monitorId,
    workspaceId,
    name: 'API Monitor',
    type: 'http',
    active: true,
    interval: 60,
    maxRetries: 0,
    trendingMode: false,
    recentError: null,
    upMessageTemplate: null,
    downMessageTemplate: null,
    createdAt: now,
    updatedAt: now,
    notifications: [],
    payload: {
      url: 'https://example.com/health',
      headers: '{"Authorization":"Bearer top-secret"}',
      pushToken: 'secret-push-token',
      apiKey: 'sk-monitor-secret',
      code: 'console.log("secret")',
      bodyValue: '{"secret":"body-secret"}',
    },
  };
  mocks.findMonitors.mockResolvedValue([storedMonitor]);
  mocks.findMonitor.mockResolvedValue(storedMonitor);

  mocks.getWorkspaceUser.mockResolvedValue({ role: 'readOnly' });
  const allResult = await caller.all({ workspaceId });
  const getResult = await caller.get({ workspaceId, monitorId });

  for (const item of [allResult[0], getResult]) {
    expect(item?.payload).toEqual({
      url: 'https://example.com/health',
      headers: '[REDACTED]',
      pushToken: '[REDACTED]',
      apiKey: '[REDACTED]',
      code: '[REDACTED]',
      bodyValue: '[REDACTED]',
    });
    expect(JSON.stringify(item)).not.toContain('top-secret');
    expect(JSON.stringify(item)).not.toContain('secret-push-token');
    expect(JSON.stringify(item)).not.toContain('sk-monitor-secret');
  }

  mocks.getWorkspaceUser.mockResolvedValue({ role: 'write' });
  const writeGetResult = await caller.get({ workspaceId, monitorId });
  expect(writeGetResult?.payload).toEqual(storedMonitor.payload);

  mocks.getWorkspaceUser.mockResolvedValue({ role: 'owner' });
  mocks.verifyUserApiKey.mockResolvedValueOnce({
    id: 'user-id',
    username: 'user',
    role: 'admin',
    apiKeyRole: 'readOnly',
    apiKeyWorkspaceId: null,
  });
  const readOnlyKeyCaller = monitorRouter.createCaller({
    token: 'sk_readonly_owner',
    timezone: 'utc',
    language: 'en',
    req: {} as any,
    origin: '',
  });
  const readOnlyKeyResult = await readOnlyKeyCaller.get({
    workspaceId,
    monitorId,
  });
  expect(readOnlyKeyResult?.payload).toMatchObject({
    headers: '[REDACTED]',
    pushToken: '[REDACTED]',
    apiKey: '[REDACTED]',
    code: '[REDACTED]',
    bodyValue: '[REDACTED]',
  });
});

test('triggerMonitor rejects readOnly members and allows write members', async () => {
  const workspaceId = createId();
  const monitorId = createId();
  const manualTrigger = vi.fn().mockResolvedValue(undefined);
  mocks.ensureRunner.mockResolvedValue({ manualTrigger });

  mocks.getWorkspaceUser.mockResolvedValueOnce({ role: 'readOnly' });
  await expect(
    caller.triggerMonitor({ workspaceId, monitorId })
  ).rejects.toMatchObject({ code: 'FORBIDDEN' });
  expect(mocks.ensureRunner).not.toHaveBeenCalled();

  mocks.getWorkspaceUser.mockResolvedValueOnce({ role: 'write' });
  await caller.triggerMonitor({ workspaceId, monitorId });
  expect(manualTrigger).toHaveBeenCalledOnce();
});

test('testNotifyScript rejects a runner belonging to another workspace', async () => {
  const workspaceId = createId();
  const otherWorkspaceId = createId();
  const monitorId = createId();
  const notify = vi.fn();
  mocks.getRunner.mockReturnValue({
    monitor: {
      workspaceId: otherWorkspaceId,
      name: 'Other Monitor',
      notifications: [{ id: 'n1' }],
    },
    notify,
    getCurrentTime: () => '2026-01-01',
  });

  await expect(
    caller.testNotifyScript({ workspaceId, monitorId })
  ).rejects.toThrow('This monitor is not running or not existed.');
  expect(notify).not.toHaveBeenCalled();
});

test('dataMetrics and getStatus enforce monitor workspace ownership', async () => {
  const workspaceId = createId();
  const monitorId = createId();

  mocks.findMonitor.mockResolvedValueOnce(null);
  await expect(
    caller.dataMetrics({ workspaceId, monitorId })
  ).rejects.toMatchObject({ code: 'NOT_FOUND', message: 'Monitor not found' });
  expect(mocks.aggregateMonitorData).not.toHaveBeenCalled();

  mocks.findMonitorStatus.mockResolvedValueOnce(null);
  const status = await caller.getStatus({
    workspaceId,
    monitorId,
    statusName: 'tls',
  });
  expect(status).toBeNull();
  expect(mocks.findMonitorStatus).toHaveBeenCalledWith({
    where: {
      monitorId,
      statusName: 'tls',
      monitor: { workspaceId },
    },
  });
});

test('upsert rejects notificationIds belonging to another workspace', async () => {
  const workspaceId = createId();
  mocks.findNotifications.mockResolvedValueOnce([{ id: 'n1' }]);

  await expect(
    caller.upsert({
      workspaceId,
      name: 'Monitor with foreign notification',
      type: 'http',
      notificationIds: ['n1', 'foreign_n2'],
      payload: {},
    })
  ).rejects.toMatchObject({
    code: 'BAD_REQUEST',
    message: 'All notifications must belong to this workspace',
  });
  expect(mocks.upsert).not.toHaveBeenCalled();
});
