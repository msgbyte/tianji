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
    getWebsiteOnlineUserCount: vi.fn(async () => 42),
    getWorkspaceWebsiteStats: vi.fn(),
    getWorkspaceWebsitePageview: vi.fn(),
    getWorkspaceWebsiteSession: vi.fn(),
    getWebsiteSessionMetrics: vi.fn(),
    getWebsitePageviewMetrics: vi.fn(),
    prisma: {
      workspaceAuditLog: {
        create: vi.fn(),
      },
      website: {
        findFirst: vi.fn(),
      },
      websiteSession: {
        groupBy: vi.fn(),
      },
    },
  };
});

vi.mock('@auth/express', () => ({
  getSession: vi.fn(async () => null),
}));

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

vi.mock('../../model/website/index.js', () => ({
  getWebsiteOnlineUserCount: mocks.getWebsiteOnlineUserCount,
  getWorkspaceWebsitePageview: mocks.getWorkspaceWebsitePageview,
  getWorkspaceWebsiteSession: mocks.getWorkspaceWebsiteSession,
  getWorkspaceWebsiteRetention: vi.fn(),
  getWorkspaceWebsiteStats: mocks.getWorkspaceWebsiteStats,
  getWorkspaceWebsiteVisitorCounts: vi.fn(),
  delWebsiteCache: vi.fn(),
  getWebsiteSessionMetrics: mocks.getWebsiteSessionMetrics,
  getWebsitePageviewMetrics: mocks.getWebsitePageviewMetrics,
}));

vi.mock('../../utils/prisma.js', () => ({
  POSTGRESQL_DATE_FORMATS: {},
}));

async function createCaller(token = 'jwt-token') {
  const { websiteRouter } = await import('./website.js');
  return websiteRouter.createCaller({
    token,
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

describe('websiteRouter cross-workspace IDOR protection', () => {
  test('rejects cross-workspace websiteId across analytics procedures', async () => {
    const workspaceId = createId();
    const victimWebsiteId = createId();
    mocks.prisma.website.findFirst.mockResolvedValue(null);

    const caller = await createCaller();

    await expect(
      caller.onlineCount({ workspaceId, websiteId: victimWebsiteId })
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });

    await expect(
      caller.stats({
        workspaceId,
        websiteId: victimWebsiteId,
        startAt: 1000,
        endAt: 2000,
      })
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });

    await expect(
      caller.geoStats({
        workspaceId,
        websiteId: victimWebsiteId,
        startAt: 1000,
        endAt: 2000,
      })
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });

    await expect(
      caller.pageviews({
        workspaceId,
        websiteId: victimWebsiteId,
        startAt: 1000,
        endAt: 2000,
      })
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });

    await expect(
      caller.metrics({
        workspaceId,
        websiteId: victimWebsiteId,
        type: 'country',
        startAt: 1000,
        endAt: 2000,
      })
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });

    expect(mocks.getWebsiteOnlineUserCount).not.toHaveBeenCalled();
    expect(mocks.getWorkspaceWebsiteStats).not.toHaveBeenCalled();
    expect(mocks.prisma.websiteSession.groupBy).not.toHaveBeenCalled();
    expect(mocks.getWorkspaceWebsitePageview).not.toHaveBeenCalled();
    expect(mocks.getWebsiteSessionMetrics).not.toHaveBeenCalled();
  });
});
