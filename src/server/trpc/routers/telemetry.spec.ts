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
    getTelemetryPageview: vi.fn(),
    getTelemetrySession: vi.fn(),
    getTelemetryUrlMetrics: vi.fn(),
    getTelemetrySessionMetrics: vi.fn(),
    getTelemetryPageviewMetrics: vi.fn(),
    getTelemetryStats: vi.fn(),
    prisma: {
      workspaceAuditLog: {
        create: vi.fn(),
      },
      telemetry: {
        findFirst: vi.fn(),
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

vi.mock('../../model/telemetry.js', () => ({
  getTelemetryPageview: mocks.getTelemetryPageview,
  getTelemetrySession: mocks.getTelemetrySession,
  getTelemetryUrlMetrics: mocks.getTelemetryUrlMetrics,
  getTelemetrySessionMetrics: mocks.getTelemetrySessionMetrics,
  getTelemetryPageviewMetrics: mocks.getTelemetryPageviewMetrics,
  getTelemetryStats: mocks.getTelemetryStats,
  delTelemetryCache: vi.fn(),
}));

async function createCaller() {
  const { telemetryRouter } = await import('./telemetry.js');
  return telemetryRouter.createCaller({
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

describe('telemetryRouter cross-workspace IDOR protection', () => {
  test('rejects cross-workspace telemetryId on pageviews, metrics, and stats', async () => {
    const workspaceId = createId();
    const victimTelemetryId = createId();
    mocks.prisma.telemetry.findFirst.mockResolvedValue(null);

    const caller = await createCaller();

    await expect(
      caller.pageviews({
        workspaceId,
        telemetryId: victimTelemetryId,
        startAt: 1000,
        endAt: 2000,
      })
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });

    await expect(
      caller.metrics({
        workspaceId,
        telemetryId: victimTelemetryId,
        type: 'source',
        startAt: 1000,
        endAt: 2000,
      })
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });

    await expect(
      caller.stats({
        workspaceId,
        telemetryId: victimTelemetryId,
        startAt: 1000,
        endAt: 2000,
      })
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });

    expect(mocks.getTelemetryPageview).not.toHaveBeenCalled();
    expect(mocks.getTelemetrySession).not.toHaveBeenCalled();
    expect(mocks.getTelemetryUrlMetrics).not.toHaveBeenCalled();
    expect(mocks.getTelemetryStats).not.toHaveBeenCalled();
  });
});
