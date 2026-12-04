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
    verifyUserApiKey: vi.fn(),
    getSession: vi.fn(async () => null),
    getWorkspaceUser: vi.fn(async () => ({ role: ROLES.owner })),
    promStartTimer: vi.fn(() => endRequest),
    fetchDataByCursor: vi.fn(async () => ({ items: [], nextCursor: undefined })),
    getSurveyStats: vi.fn(async () => []),
    prisma: {
      workspaceAuditLog: {
        create: vi.fn(),
      },
      survey: {
        findFirst: vi.fn(),
        findUnique: vi.fn(),
        findMany: vi.fn(),
      },
      surveyResult: {
        count: vi.fn(),
        create: vi.fn(),
        groupBy: vi.fn(),
      },
    },
  };
});

vi.mock('@auth/express', () => ({
  getSession: mocks.getSession,
}));

vi.mock('../../middleware/auth.js', () => ({
  jwtVerify: mocks.jwtVerify,
}));

vi.mock('../../model/auth.js', () => ({
  authConfig: {},
}));

vi.mock('../../model/user.js', () => ({
  verifyUserApiKey: mocks.verifyUserApiKey,
}));

vi.mock('../../model/workspace.js', () => ({
  getWorkspaceUser: mocks.getWorkspaceUser,
}));

vi.mock('../../utils/prometheus/client.js', () => ({
  promTrpcRequest: {
    startTimer: mocks.promStartTimer,
  },
  promSurveySubmitCounter: {
    inc: vi.fn(),
  },
}));

vi.mock('../../model/_client.js', () => ({
  prisma: mocks.prisma,
}));

vi.mock('../../utils/prisma.js', () => ({
  fetchDataByCursor: mocks.fetchDataByCursor,
}));

vi.mock('../../model/survey.js', () => ({
  getSurveyStats: mocks.getSurveyStats,
}));

function buildSurvey(overrides: Partial<any> = {}) {
  return {
    id: createId(),
    workspaceId: createId(),
    name: 'Feedback Survey',
    desc: 'Public description',
    payload: {
      items: [{ label: 'Comment', name: 'comment', type: 'text' }],
    },
    feedChannelIds: ['feed-channel-secret'],
    feedTemplate: 'Secret template {{comment}}',
    webhookUrl: 'https://hooks.internal.example/secret-token',
    recentSuggestionCategory: ['Bug', 'Feature'],
    createdAt: new Date('2026-01-01T00:00:00.000Z'),
    updatedAt: new Date('2026-01-01T00:00:00.000Z'),
    ...overrides,
  };
}

async function createCaller(token = 'jwt-token') {
  const { surveyRouter } = await import('./survey.js');
  return surveyRouter.createCaller({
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
  mocks.getSession.mockResolvedValue(null);
  mocks.jwtVerify.mockReturnValue({
    id: 'user-id',
    username: 'user',
    role: 'user',
  });
});

describe('surveyRouter security', () => {
  test('allResultCount scopes groupBy to the requested workspaceId', async () => {
    const workspaceId = createId();
    const surveyId = createId();
    mocks.prisma.surveyResult.groupBy.mockResolvedValue([
      { surveyId, _count: 7 },
    ]);

    const caller = await createCaller();
    const res = await caller.allResultCount({ workspaceId });

    expect(res).toEqual({ [surveyId]: 7 });
    expect(mocks.prisma.surveyResult.groupBy).toHaveBeenCalledWith({
      by: ['surveyId'],
      where: {
        survey: {
          workspaceId,
        },
      },
      _count: true,
    });
  });

  test('resultList rejects surveyId belonging to another workspace', async () => {
    const workspaceId = createId();
    const victimSurveyId = createId();
    mocks.prisma.survey.findFirst.mockResolvedValue(null);

    const caller = await createCaller();

    await expect(
      caller.resultList({
        workspaceId,
        surveyId: victimSurveyId,
      })
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });

    expect(mocks.fetchDataByCursor).not.toHaveBeenCalled();
  });

  test('resultList allows safe scalar filters and strips Prisma relation/operator injection', async () => {
    const workspaceId = createId();
    const surveyId = createId();
    mocks.prisma.survey.findFirst.mockResolvedValue({ id: surveyId });

    const caller = await createCaller();
    await caller.resultList({
      workspaceId,
      surveyId,
      filter:
        'aiCategory=Bug&country=US&surveyId=attacker-override&survey[workspaceId]=victim&city[not]=Paris&ip=1.2.3.4',
    });

    expect(mocks.fetchDataByCursor).toHaveBeenCalledWith(
      mocks.prisma.surveyResult,
      expect.objectContaining({
        where: {
          aiCategory: 'Bug',
          country: 'US',
          surveyId,
        },
      })
    );
  });

  test('get strips internal webhook and feed fields for unauthenticated callers', async () => {
    const survey = buildSurvey();
    mocks.prisma.survey.findUnique.mockResolvedValue(survey);

    const caller = await createCaller('');
    const res = await caller.get({
      workspaceId: survey.workspaceId,
      surveyId: survey.id,
    });

    expect(res).toEqual({
      ...survey,
      webhookUrl: '',
      feedChannelIds: [],
      feedTemplate: '',
      recentSuggestionCategory: [],
    });
  });

  test('get strips webhook and feed fields for readOnly workspace members', async () => {
    const survey = buildSurvey();
    mocks.prisma.survey.findUnique.mockResolvedValue(survey);
    mocks.getWorkspaceUser.mockResolvedValue({ role: ROLES.readOnly });

    const caller = await createCaller('jwt-token');
    const res = await caller.get({
      workspaceId: survey.workspaceId,
      surveyId: survey.id,
    });

    expect(res).toEqual({
      ...survey,
      webhookUrl: '',
      feedChannelIds: [],
      feedTemplate: '',
    });
  });

  test('get returns internal fields for workspace writers and owners', async () => {
    const survey = buildSurvey();
    mocks.prisma.survey.findUnique.mockResolvedValue(survey);
    mocks.getWorkspaceUser.mockResolvedValue({ role: ROLES.write });

    const caller = await createCaller('jwt-token');
    const res = await caller.get({
      workspaceId: survey.workspaceId,
      surveyId: survey.id,
    });

    expect(res).toEqual(survey);
  });

  test('count, stats, and aiCategoryList reject cross-workspace surveyId', async () => {
    const workspaceId = createId();
    const victimSurveyId = createId();
    mocks.prisma.survey.findFirst.mockResolvedValue(null);

    const caller = await createCaller();

    await expect(
      caller.count({ workspaceId, surveyId: victimSurveyId })
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(
      caller.stats({ workspaceId, surveyId: victimSurveyId })
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(
      caller.aiCategoryList({ workspaceId, surveyId: victimSurveyId })
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });

    expect(mocks.prisma.surveyResult.count).not.toHaveBeenCalled();
    expect(mocks.getSurveyStats).not.toHaveBeenCalled();
    expect(mocks.prisma.surveyResult.groupBy).not.toHaveBeenCalled();
  });

  test('submit catches async post-processing survey lookup rejections', async () => {
    const workspaceId = createId();
    const surveyId = createId();
    mocks.prisma.surveyResult.create.mockResolvedValue({
      id: createId(),
      surveyId,
      sessionId: '00000000-0000-0000-0000-000000000000',
      payload: { comment: 'hola' },
      createdAt: new Date('2026-01-01T00:00:00.000Z'),
    });
    mocks.prisma.survey.findFirst.mockRejectedValueOnce(
      new Error('Timed out fetching a new connection from the connection pool')
    );

    const { logger } = await import('../../utils/logger.js');
    const errorSpy = vi.spyOn(logger, 'error').mockImplementation(() => logger);
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => {
      unhandled.push(reason);
    };
    process.on('unhandledRejection', onUnhandled);

    try {
      const caller = await createCaller('');
      const res = await caller.submit({
        workspaceId,
        surveyId,
        payload: { comment: 'hola' },
      });

      expect(res).toBe('success');
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(unhandled).toEqual([]);
      expect(errorSpy).toHaveBeenCalledWith(
        '[surveySubmitPostProcess]',
        expect.any(Error)
      );
    } finally {
      process.off('unhandledRejection', onUnhandled);
      errorSpy.mockRestore();
    }
  });
});
