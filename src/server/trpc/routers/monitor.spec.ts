import { createId } from '@paralleldrive/cuid2';
import { beforeEach, expect, test, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  getSession: vi.fn(),
  getWorkspaceUser: vi.fn(),
  verifyUserApiKey: vi.fn(),
  findMonitor: vi.fn(),
  findMonitors: vi.fn(),
  findNotifications: vi.fn(),
  findMonitorStatus: vi.fn(),
  createMonitorEvent: vi.fn(),
  findStatusPages: vi.fn(),
  aggregateMonitorData: vi.fn(),
  countMonitorData: vi.fn(),
  upsert: vi.fn(),
  getRunner: vi.fn(),
  ensureRunner: vi.fn(),
  setActive: vi.fn(),
  runCodeInVM: vi.fn(),
  audit: vi.fn(),
  getMonitorData: vi.fn(),
  getMonitorPublicInfos: vi.fn(),
  getMonitorRecentData: vi.fn(),
  getMonitorSummaryWithDay: vi.fn(),
}));
vi.mock('@auth/express', () => ({
  getSession: mocks.getSession,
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
    monitorEvent: { create: mocks.createMonitorEvent },
    monitorStatusPage: {
      findMany: mocks.findStatusPages,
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
    setActive: mocks.setActive,
  },
  getMonitorData: mocks.getMonitorData,
  getMonitorPublicInfos: mocks.getMonitorPublicInfos,
  getMonitorRecentData: mocks.getMonitorRecentData,
  getMonitorSummaryWithDay: mocks.getMonitorSummaryWithDay,
}));
vi.mock('../../model/notification/token/index.js', () => ({
  token: { paragraph: (text: string) => ({ type: 'paragraph', content: text }) },
}));
vi.mock('../../utils/vm/index.js', () => ({ runCodeInVM: mocks.runCodeInVM }));

const { monitorRouter } = await import('./monitor.js');

function createCaller(token = 'test-token', baseUrl = '/trpc') {
  return monitorRouter.createCaller({
    token,
    timezone: 'utc',
    language: 'en',
    req: {
      method: 'POST',
      baseUrl,
      protocol: 'https',
      headers: {
        host: 'dashboard.example',
        origin: 'https://dashboard.example',
        referer: 'https://dashboard.example/monitor/add',
        'sec-fetch-site': 'same-origin',
      },
    } as any,
    origin: '',
  });
}

const caller = createCaller('test-token');

beforeEach(() => {
  vi.resetAllMocks();
  mocks.getSession.mockResolvedValue(null);
  mocks.getWorkspaceUser.mockResolvedValue({ role: 'write' });
  mocks.findStatusPages.mockResolvedValue([]);
  mocks.getMonitorRecentData.mockResolvedValue([]);
  mocks.getMonitorData.mockResolvedValue([]);
  mocks.getMonitorSummaryWithDay.mockResolvedValue([]);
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

test('custom monitor code requires a dashboard session even when reusing a saved monitor', async () => {
  const workspaceId = createId();
  const monitorId = createId();
  const code = 'return 1;';
  const custom = {
    workspaceId,
    type: 'custom',
    name: 'Script',
    payload: { code },
  };
  const manualTrigger = vi.fn();
  mocks.getSession.mockResolvedValue({ user: { id: 'user-id', name: 'User' } });
  mocks.verifyUserApiKey.mockResolvedValue({ id: 'user-id', role: 'admin' });
  mocks.findMonitor.mockResolvedValue(custom);
  mocks.ensureRunner.mockImplementation(
    async (_workspaceId, _monitorId, authorize) => {
      authorize(custom);
      return { manualTrigger };
    }
  );
  mocks.setActive.mockRejectedValue({ code: 'P2025' });
  for (const api of [
    caller,
    createCaller('sk_owner'),
    createCaller('', '/open'),
  ]) {
    await expect(
      api.testCustomScript({ workspaceId, code })
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(api.upsert(custom)).rejects.toMatchObject({
      code: 'FORBIDDEN',
    });
    await expect(
      api.upsert({ ...custom, id: monitorId, type: 'http' })
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(
      api.triggerMonitor({ workspaceId, monitorId })
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(
      api.changeActive({ workspaceId, monitorId, active: true })
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
  }
  expect(mocks.upsert).not.toHaveBeenCalled();
  expect(mocks.runCodeInVM).not.toHaveBeenCalled();
  expect(manualTrigger).not.toHaveBeenCalled();
  const dashboard = createCaller('');
  mocks.runCodeInVM.mockResolvedValue({ logger: [], result: 1, usage: 2 });
  expect(await dashboard.testCustomScript({ workspaceId, code })).toMatchObject(
    { result: 1 }
  );
  await dashboard.upsert(custom);
  await dashboard.triggerMonitor({ workspaceId, monitorId });
  expect(manualTrigger).toHaveBeenCalledOnce();
});

test('only keys with workspace write access can pause a custom monitor via OpenAPI', async () => {
  const workspaceId = createId();
  const monitorId = createId();
  const api = createCaller('sk_monitor', '/open');
  const input = { workspaceId, monitorId, active: false };
  const key = {
    id: 'user-id',
    username: 'user',
    role: 'user',
    apiKeyRole: 'write',
    apiKeyWorkspaceId: workspaceId,
  };
  mocks.verifyUserApiKey
    .mockResolvedValueOnce({ ...key, apiKeyRole: 'readOnly' })
    .mockResolvedValueOnce({ ...key, apiKeyWorkspaceId: createId() })
    .mockResolvedValue(key);
  await expect(api.changeActive(input)).rejects.toMatchObject({
    code: 'FORBIDDEN',
  });
  await expect(api.changeActive(input)).rejects.toMatchObject({
    code: 'FORBIDDEN',
  });
  expect(mocks.setActive).not.toHaveBeenCalled();
  expect(mocks.createMonitorEvent).not.toHaveBeenCalled();

  mocks.setActive.mockResolvedValue({
    monitor: {
      id: monitorId,
      workspaceId,
      type: 'custom',
      name: 'Script',
      payload: { code: 'return 1;' },
      interval: 60,
      maxRetries: 0,
      trendingMode: false,
      active: false,
      createdAt: new Date(),
      updatedAt: new Date(),
    },
  });
  await expect(api.changeActive(input)).resolves.toMatchObject({
    id: monitorId,
    active: false,
  });
  expect(mocks.createMonitorEvent).toHaveBeenCalledWith({
    data: expect.objectContaining({ monitorId, type: 'DOWN' }),
  });
  expect(mocks.audit).toHaveBeenCalledWith(
    expect.objectContaining({
      workspaceId,
      relatedId: monitorId,
      relatedType: 'Monitor',
    })
  );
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

test('allows anonymous access to recentData, publicSummary, and publicData when monitor is published on a status page body', async () => {
  const workspaceId = createId();
  const monitorId = createId();
  const createdAt = new Date('2026-01-01T00:00:00.000Z');
  const anonCaller = createCaller('');

  mocks.findMonitor.mockImplementation(async ({ where }) =>
    where.id === monitorId && where.workspaceId === workspaceId
      ? { id: monitorId }
      : null
  );
  mocks.findStatusPages.mockImplementation(async ({ where }) =>
    where.workspaceId === workspaceId
      ? [
          {
            body: {
              groups: [
                {
                  key: 'g1',
                  title: 'Servicios',
                  children: [
                    {
                      key: 'c1',
                      id: monitorId,
                      type: 'monitor',
                      showDetail: true,
                    },
                  ],
                },
              ],
            },
            monitorList: [],
          },
        ]
      : []
  );
  mocks.getMonitorRecentData.mockResolvedValue([{ value: 42, createdAt }]);
  mocks.getMonitorSummaryWithDay.mockResolvedValue([
    { day: '2026-01-01', totalCount: 10, upCount: 10, upRate: 100 },
  ]);
  mocks.getMonitorData.mockResolvedValue([{ value: 42, createdAt }]);

  const recent = await anonCaller.recentData({
    workspaceId,
    monitorId,
    take: 5,
  });
  const summary = await anonCaller.publicSummary({ workspaceId, monitorId });
  const data = await anonCaller.publicData({ workspaceId, monitorId });

  expect(recent).toEqual([{ value: 42, createdAt }]);
  expect(summary).toEqual([
    { day: '2026-01-01', totalCount: 10, upCount: 10, upRate: 100 },
  ]);
  expect(data).toEqual([{ value: 42, createdAt }]);
  expect(mocks.findMonitor).toHaveBeenCalledWith({
    where: { id: monitorId, workspaceId },
    select: { id: true },
  });
  expect(mocks.findStatusPages).toHaveBeenCalledWith({
    where: { workspaceId },
    select: { body: true, monitorList: true },
  });
});

test('allows anonymous access when monitor is published via legacy status page monitorList', async () => {
  const workspaceId = createId();
  const monitorId = createId();
  const createdAt = new Date('2026-01-01T00:00:00.000Z');
  const anonCaller = createCaller('');

  mocks.findMonitor.mockResolvedValue({ id: monitorId });
  mocks.findStatusPages.mockResolvedValue([
    {
      body: {},
      monitorList: [{ id: monitorId, showCurrent: true, showDetail: true }],
    },
  ]);
  mocks.getMonitorRecentData.mockResolvedValue([{ value: 18, createdAt }]);

  const recent = await anonCaller.recentData({
    workspaceId,
    monitorId,
    take: 1,
  });
  expect(recent).toEqual([{ value: 18, createdAt }]);
});

test('rejects anonymous access to unpublished private monitors on recentData, publicSummary, and publicData', async () => {
  const workspaceId = createId();
  const monitorId = createId();
  const anonCaller = createCaller('');

  mocks.findMonitor.mockResolvedValue({ id: monitorId });
  mocks.findStatusPages.mockResolvedValue([
    {
      body: {
        groups: [
          {
            key: 'g1',
            title: 'Servidores',
            children: [
              // A server entry with the same id must not unlock monitor reads.
              { key: 's1', id: monitorId, type: 'server' },
              { key: 'm2', id: createId(), type: 'monitor' },
            ],
          },
        ],
      },
      monitorList: [{ id: createId() }],
    },
  ]);

  await expect(
    anonCaller.recentData({ workspaceId, monitorId, take: 10 })
  ).rejects.toMatchObject({ code: 'FORBIDDEN' });
  await expect(
    anonCaller.publicSummary({ workspaceId, monitorId })
  ).rejects.toMatchObject({ code: 'FORBIDDEN' });
  await expect(
    anonCaller.publicData({ workspaceId, monitorId })
  ).rejects.toMatchObject({ code: 'FORBIDDEN' });

  expect(mocks.getMonitorRecentData).not.toHaveBeenCalled();
  expect(mocks.getMonitorSummaryWithDay).not.toHaveBeenCalled();
  expect(mocks.getMonitorData).not.toHaveBeenCalled();
});

test('allows authenticated workspace members to read unpublished private monitors', async () => {
  const workspaceId = createId();
  const monitorId = createId();
  const createdAt = new Date('2026-01-01T00:00:00.000Z');

  mocks.getWorkspaceUser.mockResolvedValue({ role: 'readOnly' });
  mocks.findMonitor.mockResolvedValue({ id: monitorId });
  mocks.getMonitorRecentData.mockResolvedValue([{ value: 55, createdAt }]);
  mocks.getMonitorSummaryWithDay.mockResolvedValue([
    { day: '2026-01-01', totalCount: 5, upCount: 5, upRate: 100 },
  ]);
  mocks.getMonitorData.mockResolvedValue([{ value: 55, createdAt }]);

  await expect(
    caller.recentData({ workspaceId, monitorId, take: 20 })
  ).resolves.toEqual([{ value: 55, createdAt }]);
  await expect(
    caller.publicSummary({ workspaceId, monitorId })
  ).resolves.toEqual([
    { day: '2026-01-01', totalCount: 5, upCount: 5, upRate: 100 },
  ]);
  await expect(
    caller.publicData({ workspaceId, monitorId })
  ).resolves.toEqual([{ value: 55, createdAt }]);
  expect(mocks.findStatusPages).not.toHaveBeenCalled();
});

test('rejects authenticated non-members reading unpublished private monitors but allows published ones', async () => {
  const workspaceId = createId();
  const privateMonitorId = createId();
  const publicMonitorId = createId();
  const createdAt = new Date('2026-01-01T00:00:00.000Z');

  mocks.getWorkspaceUser.mockResolvedValue(null);
  mocks.findMonitor.mockImplementation(async ({ where }) => ({ id: where.id }));
  mocks.findStatusPages.mockResolvedValue([
    {
      body: {
        groups: [
          {
            key: 'g1',
            title: 'Publico',
            children: [{ key: 'm1', id: publicMonitorId, type: 'monitor' }],
          },
        ],
      },
      monitorList: [],
    },
  ]);
  mocks.getMonitorRecentData.mockResolvedValue([{ value: 12, createdAt }]);

  await expect(
    caller.recentData({ workspaceId, monitorId: privateMonitorId, take: 10 })
  ).rejects.toMatchObject({ code: 'FORBIDDEN' });
  await expect(
    caller.publicSummary({ workspaceId, monitorId: privateMonitorId })
  ).rejects.toMatchObject({ code: 'FORBIDDEN' });
  await expect(
    caller.publicData({ workspaceId, monitorId: privateMonitorId })
  ).rejects.toMatchObject({ code: 'FORBIDDEN' });
  expect(mocks.getMonitorRecentData).not.toHaveBeenCalled();

  await expect(
    caller.recentData({ workspaceId, monitorId: publicMonitorId, take: 10 })
  ).resolves.toEqual([{ value: 12, createdAt }]);
});

test('rejects cross-workspace monitorId on publicSummary, recentData, and publicData even for workspace members', async () => {
  const workspaceId = createId();
  const foreignWorkspaceId = createId();
  const foreignMonitorId = createId();

  mocks.getWorkspaceUser.mockResolvedValue({ role: 'owner' });
  mocks.findMonitor.mockImplementation(async ({ where }) =>
    where.id === foreignMonitorId &&
    (where.workspaceId === undefined ||
      where.workspaceId === foreignWorkspaceId)
      ? { id: foreignMonitorId }
      : null
  );

  await expect(
    caller.publicSummary({ workspaceId, monitorId: foreignMonitorId })
  ).rejects.toMatchObject({ code: 'NOT_FOUND', message: 'Monitor not found' });
  await expect(
    caller.recentData({ workspaceId, monitorId: foreignMonitorId, take: 10 })
  ).rejects.toMatchObject({ code: 'NOT_FOUND', message: 'Monitor not found' });
  await expect(
    caller.publicData({ workspaceId, monitorId: foreignMonitorId })
  ).rejects.toMatchObject({ code: 'NOT_FOUND', message: 'Monitor not found' });

  expect(mocks.findMonitor).toHaveBeenCalledTimes(3);
  expect(mocks.findMonitor).toHaveBeenNthCalledWith(1, {
    where: { id: foreignMonitorId, workspaceId },
    select: { id: true },
  });
  expect(mocks.getMonitorSummaryWithDay).not.toHaveBeenCalled();
  expect(mocks.getMonitorRecentData).not.toHaveBeenCalled();
  expect(mocks.getMonitorData).not.toHaveBeenCalled();
});

test('rejects anonymous access when a status page references a monitorId outside the workspace', async () => {
  const workspaceId = createId();
  const foreignWorkspaceId = createId();
  const foreignMonitorId = createId();
  const anonCaller = createCaller('');

  mocks.findMonitor.mockImplementation(async ({ where }) =>
    where.id === foreignMonitorId &&
    (where.workspaceId === undefined ||
      where.workspaceId === foreignWorkspaceId)
      ? { id: foreignMonitorId }
      : null
  );
  mocks.findStatusPages.mockImplementation(async ({ where }) =>
    where.workspaceId === workspaceId
      ? [
          {
            body: {},
            monitorList: [{ id: foreignMonitorId }],
          },
        ]
      : []
  );

  await expect(
    anonCaller.publicSummary({ workspaceId, monitorId: foreignMonitorId })
  ).rejects.toMatchObject({ code: 'FORBIDDEN' });
  expect(mocks.findMonitor).toHaveBeenCalledWith({
    where: { id: foreignMonitorId, workspaceId },
    select: { id: true },
  });
  expect(mocks.findStatusPages).not.toHaveBeenCalled();
  expect(mocks.getMonitorSummaryWithDay).not.toHaveBeenCalled();
});

test('rejects anonymous access when monitor is only listed on another workspace status page', async () => {
  const workspaceId = createId();
  const otherWorkspaceId = createId();
  const monitorId = createId();
  const anonCaller = createCaller('');

  mocks.findMonitor.mockImplementation(async ({ where }) =>
    where.id === monitorId && where.workspaceId === workspaceId
      ? { id: monitorId }
      : null
  );
  mocks.findStatusPages.mockImplementation(async ({ where }) => {
    const pages = [
      {
        workspaceId: otherWorkspaceId,
        body: {
          groups: [
            {
              key: 'g1',
              title: 'Otro',
              children: [{ key: 'm1', id: monitorId, type: 'monitor' }],
            },
          ],
        },
        monitorList: [{ id: monitorId }],
      },
    ];
    return where?.workspaceId
      ? pages.filter((p) => p.workspaceId === where.workspaceId)
      : pages;
  });

  await expect(
    anonCaller.publicSummary({ workspaceId, monitorId })
  ).rejects.toMatchObject({ code: 'FORBIDDEN' });
  expect(mocks.findStatusPages).toHaveBeenCalledWith({
    where: { workspaceId },
    select: { body: true, monitorList: true },
  });
  expect(mocks.getMonitorSummaryWithDay).not.toHaveBeenCalled();
});

test('enforces API key workspace scope for private monitor reads', async () => {
  const allowedWorkspaceId = createId();
  const otherWorkspaceId = createId();
  const monitorId = createId();
  const createdAt = new Date('2026-01-01T00:00:00.000Z');

  mocks.verifyUserApiKey.mockResolvedValue({
    id: 'user-id',
    username: 'user',
    role: 'user',
    apiKeyRole: 'readOnly',
    apiKeyWorkspaceId: allowedWorkspaceId,
  });
  mocks.getWorkspaceUser.mockResolvedValue({ role: 'owner' });
  mocks.findMonitor.mockResolvedValue({ id: monitorId });
  mocks.findStatusPages.mockResolvedValue([]);
  mocks.getMonitorRecentData.mockResolvedValue([{ value: 33, createdAt }]);

  const scopedKeyCaller = createCaller('sk_scoped_workspace_key');

  await expect(
    scopedKeyCaller.recentData({
      workspaceId: otherWorkspaceId,
      monitorId,
      take: 5,
    })
  ).rejects.toMatchObject({ code: 'FORBIDDEN' });
  expect(mocks.getWorkspaceUser).not.toHaveBeenCalled();

  await expect(
    scopedKeyCaller.recentData({
      workspaceId: allowedWorkspaceId,
      monitorId,
      take: 5,
    })
  ).resolves.toEqual([{ value: 33, createdAt }]);
});
