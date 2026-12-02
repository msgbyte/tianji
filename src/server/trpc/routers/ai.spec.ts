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
    getWorkspaceUser: vi.fn(async () => ({ role: ROLES.write })),
    promStartTimer: vi.fn(() => endRequest),
    sendClassify: vi.fn(),
    sendTranslation: vi.fn(),
    checkCredit: vi.fn(),
    getSurveyPrompt: vi.fn(async () => []),
    prisma: {
      workspaceAuditLog: {
        create: vi.fn(),
      },
      survey: {
        findFirst: vi.fn(),
        update: vi.fn(),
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

vi.mock('../../mq/producer.js', () => ({
  sendBuildSurveyClassifyMessageQueue: mocks.sendClassify,
  sendBuildSurveyTranslationMessageQueue: mocks.sendTranslation,
}));

vi.mock('../../model/billing/credit.js', () => ({
  checkCredit: mocks.checkCredit,
  costCredit: vi.fn(),
  tokenCreditFactor: 1,
}));

vi.mock('../../model/prompt/survey.js', async (importOriginal) => {
  const original = await importOriginal<
    typeof import('../../model/prompt/survey.js')
  >();
  return {
    ...original,
    getSurveyPrompt: mocks.getSurveyPrompt,
  };
});

vi.mock('../../utils/env.js', () => ({
  env: {
    isProd: false,
    openai: {
      enable: true,
    },
  },
}));

async function createCaller() {
  const { aiRouter } = await import('./ai.js');
  return aiRouter.createCaller({
    token: 'jwt-token',
    timezone: 'utc',
    language: 'en',
    req: { headers: {} } as any,
    origin: '',
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.getWorkspaceUser.mockResolvedValue({ role: ROLES.write });
});

describe('aiRouter authorization and survey ownership', () => {
  test('rejects readOnly workspace members on classifySurvey, translateSurvey, and ask', async () => {
    const workspaceId = createId();
    const surveyId = createId();
    mocks.getWorkspaceUser.mockResolvedValue({ role: ROLES.readOnly });

    const caller = await createCaller();

    await expect(
      caller.classifySurvey({
        workspaceId,
        surveyId,
        startAt: Date.now() - 1000,
        endAt: Date.now(),
        runStrategy: 'skipExist',
        languageStrategy: 'user',
        payloadContentField: 'comment',
        suggestionCategory: ['Bug'],
      })
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });

    await expect(
      caller.translateSurvey({
        workspaceId,
        surveyId,
        startAt: Date.now() - 1000,
        endAt: Date.now(),
        runStrategy: 'skipExist',
        languageStrategy: 'user',
        payloadContentField: 'comment',
      })
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });

    await expect(
      caller.ask({
        workspaceId,
        question: 'Summarize survey',
        context: { type: 'survey', surveyId },
      })
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });

  test('rejects cross-workspace surveyId on classifySurvey, translateSurvey, and ask', async () => {
    const workspaceId = createId();
    const victimSurveyId = createId();
    mocks.prisma.survey.findFirst.mockResolvedValue(null);

    const caller = await createCaller();

    await expect(
      caller.classifySurvey({
        workspaceId,
        surveyId: victimSurveyId,
        startAt: Date.now() - 1000,
        endAt: Date.now(),
        runStrategy: 'skipExist',
        languageStrategy: 'user',
        payloadContentField: 'comment',
        suggestionCategory: ['Bug'],
      })
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });

    await expect(
      caller.translateSurvey({
        workspaceId,
        surveyId: victimSurveyId,
        startAt: Date.now() - 1000,
        endAt: Date.now(),
        runStrategy: 'skipExist',
        languageStrategy: 'user',
        payloadContentField: 'comment',
      })
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });

    const askStream = await caller.ask({
      workspaceId,
      question: 'Summarize survey',
      context: { type: 'survey', surveyId: victimSurveyId },
    });
    await expect(askStream[Symbol.asyncIterator]().next()).rejects.toMatchObject(
      { code: 'NOT_FOUND' }
    );

    expect(mocks.prisma.survey.update).not.toHaveBeenCalled();
    expect(mocks.sendClassify).not.toHaveBeenCalled();
    expect(mocks.sendTranslation).not.toHaveBeenCalled();
    expect(mocks.getSurveyPrompt).not.toHaveBeenCalled();
  });

  test('allows classifySurvey and translateSurvey when survey belongs to workspace', async () => {
    const workspaceId = createId();
    const surveyId = createId();
    mocks.prisma.survey.findFirst.mockResolvedValue({ id: surveyId });
    mocks.prisma.survey.update.mockResolvedValue({ id: surveyId });

    const caller = await createCaller();

    const classifyRes = await caller.classifySurvey({
      workspaceId,
      surveyId,
      startAt: 1000,
      endAt: 2000,
      runStrategy: 'skipExist',
      languageStrategy: 'user',
      payloadContentField: 'comment',
      suggestionCategory: ['Bug'],
    });

    const translateRes = await caller.translateSurvey({
      workspaceId,
      surveyId,
      startAt: 1000,
      endAt: 2000,
      runStrategy: 'skipExist',
      languageStrategy: 'user',
      payloadContentField: 'comment',
    });

    expect(classifyRes).toBe('ok');
    expect(translateRes).toBe('ok');
    expect(mocks.prisma.survey.update).toHaveBeenCalledWith({
      where: { id: surveyId, workspaceId },
      data: { recentSuggestionCategory: ['Bug'] },
    });
    expect(mocks.sendClassify).toHaveBeenCalledTimes(1);
    expect(mocks.sendTranslation).toHaveBeenCalledTimes(1);
  });
});
