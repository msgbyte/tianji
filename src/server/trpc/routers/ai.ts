import { z } from 'zod';
import { TRPCError } from '@trpc/server';
import {
  OpenApiMetaInfo,
  router,
  workspaceWriteProcedure,
} from '../trpc.js';
import {
  calcOpenAIToken,
  modelName,
  getOpenAIClient,
} from '../../model/openai.js';
import { env } from '../../utils/env.js';
import {
  classifySurveyInputSchema,
  getSurveyPrompt,
  translateSurveyInputSchema,
} from '../../model/prompt/survey.js';
// @ts-ignore
import type { ChatCompletionMessageParam } from 'openai/resources/index.mjs';
import { sum } from 'lodash-es';
import { createAuditLog } from '../../model/auditLog.js';
import {
  checkCredit,
  costCredit,
  tokenCreditFactor,
} from '../../model/billing/credit.js';
import {
  sendBuildSurveyClassifyMessageQueue,
  sendBuildSurveyTranslationMessageQueue,
} from '../../mq/producer.js';
import { OpenApiMeta } from 'trpc-to-openapi';
import { OPENAPI_TAG } from '../../utils/const.js';
import { prisma } from '../../model/_client.js';

async function requireWorkspaceSurvey(workspaceId: string, surveyId: string) {
  const survey = await prisma.survey.findFirst({
    where: {
      id: surveyId,
      workspaceId,
    },
    select: { id: true },
  });

  if (!survey) {
    throw new TRPCError({
      code: 'NOT_FOUND',
      message: 'Survey not found',
    });
  }

  return survey;
}

export const aiRouter = router({
  ask: workspaceWriteProcedure
    .input(
      z.object({
        question: z.string(),
        context: z
          .union([
            z.object({
              type: z.literal('survey'),
              surveyId: z.string(),
            }),
            z.object({
              type: z.literal('unknown'),
            }),
          ])
          .optional(),
      })
    )
    .query(async function* ({ input, ctx }) {
      const { workspaceId, question, context } = input;
      const userId = ctx.user.id;

      if (env.isProd) {
        return '';
      }

      if (!env.openai.enable) {
        return '';
      }

      if (context?.type === 'survey') {
        await requireWorkspaceSurvey(workspaceId, context.surveyId);
      }

      await checkCredit(workspaceId);

      let promptMessages: ChatCompletionMessageParam[] = [];
      if (context?.type === 'survey') {
        promptMessages = await getSurveyPrompt(context.surveyId);
      }

      const messages: ChatCompletionMessageParam[] = [
        ...promptMessages,
        { role: 'user', content: question },
      ];

      const inputTokens = await Promise.all(
        messages.map((m) => calcOpenAIToken(String(m.content)))
      );
      const inputToken = sum(inputTokens);

      const stream = await getOpenAIClient().chat.completions.create({
        model: modelName,
        messages,
        stream: true,
      });
      let result = '';
      for await (const chunk of stream) {
        result += chunk.choices[0].delta.content ?? '';

        yield {
          finish_reason: chunk.choices[0].finish_reason,
          content: chunk.choices[0].delta.content ?? '',
        };
      }

      const outputToken = await calcOpenAIToken(result);

      const credit = tokenCreditFactor * (inputToken + outputToken);

      costCredit(workspaceId, credit, 'ai', {
        inputToken,
        outputToken,
        context,
        userId,
      });
      createAuditLog({
        workspaceId,
        content: JSON.stringify({
          type: 'ai',
          context,
          credit,
          inputToken,
          outputToken,
        }),
      });
    }),
  classifySurvey: workspaceWriteProcedure
    .meta(
      buildAIOpenapi({
        method: 'POST',
        path: '/classifySurvey',
        summary: 'Classify survey',
        description: 'classify survey',
      })
    )
    .input(classifySurveyInputSchema)
    .output(z.literal('ok'))
    .mutation(async ({ input, ctx }) => {
      const {
        workspaceId,
        surveyId,
        startAt,
        endAt,
        runStrategy,
        languageStrategy,
        payloadContentField,
        suggestionCategory,
      } = input;
      const { language } = ctx;

      await requireWorkspaceSurvey(workspaceId, surveyId);

      await prisma.survey.update({
        where: {
          id: surveyId,
          workspaceId,
        },
        data: {
          recentSuggestionCategory: [...(suggestionCategory || [])],
        },
      });

      await sendBuildSurveyClassifyMessageQueue({
        workspaceId,
        surveyId,
        startAt,
        endAt,
        runStrategy,
        languageStrategy,
        payloadContentField,
        suggestionCategory,
        language,
      });

      return 'ok' as const;
    }),
  translateSurvey: workspaceWriteProcedure
    .meta(
      buildAIOpenapi({
        method: 'POST',
        path: '/translateSurvey',
        summary: 'Translate survey',
        description: 'translate survey',
      })
    )
    .input(translateSurveyInputSchema)
    .output(z.literal('ok'))
    .mutation(async ({ input, ctx }) => {
      const {
        workspaceId,
        surveyId,
        startAt,
        endAt,
        runStrategy,
        languageStrategy,
        payloadContentField,
      } = input;
      const { language } = ctx;

      await requireWorkspaceSurvey(workspaceId, surveyId);

      await sendBuildSurveyTranslationMessageQueue({
        workspaceId,
        surveyId,
        startAt,
        endAt,
        runStrategy,
        languageStrategy,
        payloadContentField,
        language,
      });

      return 'ok' as const;
    }),
});

function buildAIOpenapi(meta: OpenApiMetaInfo): OpenApiMeta {
  return {
    openapi: {
      tags: [OPENAPI_TAG.AI],
      protect: true,
      ...meta,
      path: `/ai${meta.path}`,
    },
  };
}
