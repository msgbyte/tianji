import { createId } from '@paralleldrive/cuid2';
import { beforeEach, describe, expect, test, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  getWorkspaceUser: vi.fn(),
  findNotifications: vi.fn(),
  sendNotification: vi.fn(),
  audit: vi.fn(),
}));

vi.mock('../../middleware/auth.js', () => ({
  jwtVerify: () => ({ id: 'user-id', username: 'user', role: 'user' }),
}));
vi.mock('../../model/auth.js', () => ({ authConfig: {} }));
vi.mock('../../model/user.js', () => ({ verifyUserApiKey: vi.fn() }));
vi.mock('../../model/workspace.js', () => ({
  getWorkspaceUser: mocks.getWorkspaceUser,
}));
vi.mock('../../utils/prometheus/client.js', () => ({
  promTrpcRequest: { startTimer: () => vi.fn() },
}));
vi.mock('../../model/_client.js', () => ({
  prisma: {
    notification: {
      findMany: mocks.findNotifications,
    },
  },
}));
vi.mock('../../model/auditLog.js', () => ({
  createAuditLog: mocks.audit,
  createWorkspaceMutationAuditLog: mocks.audit,
}));
vi.mock('../../model/notification/index.js', () => ({
  sendNotification: mocks.sendNotification,
}));

const { notificationRouter } = await import('./notification.js');
const caller = notificationRouter.createCaller({
  token: 'test-token',
  timezone: 'utc',
  language: 'en',
  req: {} as any,
  origin: '',
});

beforeEach(() => {
  vi.resetAllMocks();
  mocks.getWorkspaceUser.mockResolvedValue({ role: 'write' });
});

describe('notificationRouter security', () => {
  test('notification.test rejects readOnly members and allows write members', async () => {
    const workspaceId = createId();
    mocks.getWorkspaceUser.mockResolvedValueOnce({ role: 'readOnly' });

    await expect(
      caller.test({
        workspaceId,
        name: 'Alert',
        type: 'webhook',
        payload: { webhookUrl: 'https://example.com/hook' },
      })
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect(mocks.sendNotification).not.toHaveBeenCalled();

    mocks.getWorkspaceUser.mockResolvedValueOnce({ role: 'write' });
    await caller.test({
      workspaceId,
      name: 'Alert',
      type: 'webhook',
      payload: { webhookUrl: 'https://example.com/hook' },
    });
    expect(mocks.sendNotification).toHaveBeenCalledOnce();
  });

  test('notification.all redacts sensitive payload fields for readOnly members', async () => {
    const workspaceId = createId();
    const notifications = [
      {
        id: 'n1',
        workspaceId,
        name: 'SMTP',
        type: 'smtp',
        payload: {
          hostname: 'smtp.example.com',
          port: 587,
          username: 'mailer',
          password: 'super-secret-password',
          from: 'a@example.com',
          to: 'b@example.com',
        },
      },
      {
        id: 'n2',
        workspaceId,
        name: 'Telegram',
        type: 'telegram',
        payload: {
          botToken: '123456:ABC-DEF',
          chatId: '99999',
        },
      },
      {
        id: 'n3',
        workspaceId,
        name: 'Apprise',
        type: 'apprise',
        payload: {
          appriseUrl: 'slack://TokenA/TokenB/TokenC/',
          nested: {
            webhookUrl: 'https://hooks.example.com/secret',
            label: 'keep-me',
          },
        },
      },
    ];
    mocks.findNotifications.mockResolvedValue(notifications);

    mocks.getWorkspaceUser.mockResolvedValue({ role: 'readOnly' });
    const readOnlyResult = await caller.all({ workspaceId });

    expect(readOnlyResult).toEqual([
      expect.objectContaining({
        id: 'n1',
        payload: {
          hostname: 'smtp.example.com',
          port: 587,
          username: 'mailer',
          password: '[REDACTED]',
          from: 'a@example.com',
          to: 'b@example.com',
        },
      }),
      expect.objectContaining({
        id: 'n2',
        payload: {
          botToken: '[REDACTED]',
          chatId: '99999',
        },
      }),
      expect.objectContaining({
        id: 'n3',
        payload: {
          appriseUrl: '[REDACTED]',
          nested: {
            webhookUrl: '[REDACTED]',
            label: 'keep-me',
          },
        },
      }),
    ]);
    expect(JSON.stringify(readOnlyResult)).not.toContain('super-secret-password');
    expect(JSON.stringify(readOnlyResult)).not.toContain('123456:ABC-DEF');
    expect(JSON.stringify(readOnlyResult)).not.toContain('TokenA');

    mocks.getWorkspaceUser.mockResolvedValue({ role: 'write' });
    const writeResult = await caller.all({ workspaceId });
    expect(writeResult).toEqual(notifications);
  });
});
