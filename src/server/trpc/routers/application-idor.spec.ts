import { createId } from '@paralleldrive/cuid2';
import { ROLES } from '@tianji/shared';
import { beforeEach, describe, expect, test, vi } from 'vitest';

const mocks = vi.hoisted(() => {
  const endRequest = vi.fn();

  return {
    jwtVerify: vi.fn(() => ({
      id: 'user-id',
      username: 'user',
      role: 'user',
    })),
    getWorkspaceUser: vi.fn(async () => ({ role: ROLES.owner })),
    promStartTimer: vi.fn(() => endRequest),
    getApplicationEventStats: vi.fn(),
    prisma: {
      workspaceAuditLog: {
        create: vi.fn(),
      },
      application: {
        findUnique: vi.fn(),
      },
      applicationStoreInfoHistory: {
        findMany: vi.fn(),
      },
      applicationSession: {
        groupBy: vi.fn(),
      },
    },
  };
});

vi.mock('../../middleware/auth.js', () => ({
  jwtVerify: mocks.jwtVerify,
}));

vi.mock('../../model/auth.js', () => ({
  authConfig: {},
}));

vi.mock('../../model/user.js', () => ({
  verifyUserApiKey: vi.fn(),
}));

vi.mock('../../model/workspace.js', () => ({
  getWorkspaceUser: mocks.getWorkspaceUser,
}));

vi.mock('../../utils/prometheus/client.js', () => ({
  promTrpcRequest: {
    startTimer: mocks.promStartTimer,
  },
}));

vi.mock('../../model/_client.js', () => ({
  prisma: mocks.prisma,
}));

vi.mock('../../model/application/event.js', async (importOriginal) => {
  const original = await importOriginal<
    typeof import('../../model/application/event.js')
  >();
  return {
    ...original,
    getApplicationEventStats: mocks.getApplicationEventStats,
  };
});

async function createCaller() {
  const { applicationRouter } = await import('./application.js');
  return applicationRouter.createCaller({
    token: 'jwt-token',
    timezone: 'utc',
    language: 'en',
    req: { headers: {} } as any,
    origin: '',
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.getWorkspaceUser.mockResolvedValue({ role: ROLES.owner });
});

describe('applicationRouter cross-workspace IDOR protection', () => {
  test('rejects cross-workspace applicationId on storeInfoHistory, eventStats, and sessionStats', async () => {
    const workspaceId = createId();
    const victimApplicationId = createId();
    mocks.prisma.application.findUnique.mockResolvedValue(null);

    const caller = await createCaller();

    await expect(
      caller.storeInfoHistory({
        workspaceId,
        applicationId: victimApplicationId,
        storeType: 'appstore',
        startAt: 1000,
        endAt: 2000,
      })
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });

    await expect(
      caller.eventStats({
        workspaceId,
        applicationId: victimApplicationId,
        startAt: 1000,
        endAt: 2000,
      })
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });

    await expect(
      caller.sessionStats({
        workspaceId,
        applicationId: victimApplicationId,
        startAt: 1000,
        endAt: 2000,
        groupBy: 'country',
      })
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });

    expect(mocks.prisma.applicationStoreInfoHistory.findMany).not.toHaveBeenCalled();
    expect(mocks.getApplicationEventStats).not.toHaveBeenCalled();
    expect(mocks.prisma.applicationSession.groupBy).not.toHaveBeenCalled();
  });
});
