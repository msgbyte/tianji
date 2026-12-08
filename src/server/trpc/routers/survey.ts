import { z } from 'zod';
import { TRPCError } from '@trpc/server';
import { getSession } from '@auth/express';
import {
  ROLES,
  isApiKeyWorkspaceAuthorized,
  resolveScopedWorkspaceRole,
  type ApiKeyAuthScope,
} from '@tianji/shared';
import {
  OpenApiMetaInfo,
  publicProcedure,
  router,
  workspaceAdminProcedure,
  workspaceProcedure,
  workspaceWriteProcedure,
} from '../trpc.js';
import { OPENAPI_TAG } from '../../utils/const.js';
import { prisma } from '../../model/_client.js';
import {
  SurveyModelSchema,
  SurveyResultModelSchema,
} from '../../prisma/zod/index.js';
import { OpenApiMeta } from 'trpc-to-openapi';
import { hashUuid } from '../../utils/common.js';
import { getRequestInfo } from '../../utils/detect.js';
import { SurveyPayloadSchema } from '../../prisma/zod/schemas/index.js';
import { buildCursorResponseSchema } from '../../utils/schema.js';
import { fetchDataByCursor } from '../../utils/prisma.js';
import { Prisma } from '@prisma/client';
import { createFeedEvent } from '../../model/feed/event.js';
import { formatString } from '../../utils/template.js';
import { logger } from '../../utils/logger.js';
import axios from 'axios';
import { getSurveyStats } from '../../model/survey.js';
import dayjs from 'dayjs';
import qs from 'qs';
import { promSurveySubmitCounter } from '../../utils/prometheus/client.js';
import { jwtVerify } from '../../middleware/auth.js';
import { authConfig } from '../../model/auth.js';
import { verifyUserApiKey } from '../../model/user.js';
import { getWorkspaceUser } from '../../model/workspace.js';

const ALLOWED_SURVEY_RESULT_FILTER_FIELDS = [
  'sessionId',
  'browser',
  'os',
  'language',
  'country',
  'subdivision1',
  'subdivision2',
  'city',
  'aiCategory',
] as const;

const SURVEY_INTERNAL_FIELDS_ROLES: ROLES[] = [
  ROLES.owner,
  ROLES.admin,
  ROLES.write,
];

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

async function resolveOptionalAuthUser(ctx: {
  token: string;
  req: any;
}): Promise<({ id: string } & ApiKeyAuthScope) | null> {
  try {
    if (ctx.token) {
      if (ctx.token.startsWith('sk_')) {
        const user = await verifyUserApiKey(ctx.token);
        if (!user?.id) {
          return null;
        }

        return {
          id: user.id,
          apiKeyRole: user.apiKeyRole ?? null,
          apiKeyWorkspaceId: user.apiKeyWorkspaceId ?? null,
        };
      }

      const payload = jwtVerify(ctx.token);
      return payload?.id ? { id: payload.id } : null;
    }

    if (ctx.req) {
      const session = await getSession(ctx.req, authConfig);
      return session?.user?.id ? { id: session.user.id } : null;
    }
  } catch {
    return null;
  }

  return null;
}

function parseSurveyResultFilter(
  rawFilter?: string
): Prisma.SurveyResultWhereInput {
  if (!rawFilter) {
    return {};
  }

  const parsed = qs.parse(rawFilter, { depth: 0 });
  const safeFilter: Prisma.SurveyResultWhereInput = {};

  for (const field of ALLOWED_SURVEY_RESULT_FILTER_FIELDS) {
    const value = parsed[field];
    if (typeof value === 'string' && value.length > 0) {
      safeFilter[field] = value;
    }
  }

  return safeFilter;
}

export const surveyRouter = router({
  all: workspaceProcedure
    .meta(
      buildSurveyOpenapi({
        summary: 'Get all surveys',
        description: 'Get all surveys',
        method: 'GET',
        path: '/all',
      })
    )
    .output(z.array(SurveyModelSchema))
    .query(async ({ input }) => {
      const { workspaceId } = input;

      const res = await prisma.survey.findMany({
        where: {
          workspaceId,
        },
        orderBy: {
          updatedAt: 'desc',
        },
      });

      return res;
    }),
  get: publicProcedure
    .meta(
      buildSurveyOpenapi({
        summary: 'Get survey',
        description: 'Get a specific survey by ID',
        method: 'GET',
        path: '/{surveyId}/get',
      })
    )
    .input(
      z.object({
        workspaceId: z.string(),
        surveyId: z.string(),
      })
    )
    .output(SurveyModelSchema.nullable())
    .query(async ({ input, ctx }) => {
      const { workspaceId, surveyId } = input;

      const res = await prisma.survey.findUnique({
        where: {
          workspaceId,
          id: surveyId,
        },
      });

      if (!res) {
        return null;
      }

      const authUser = await resolveOptionalAuthUser(ctx);
      const workspaceUser =
        authUser && isApiKeyWorkspaceAuthorized(workspaceId, authUser)
          ? await getWorkspaceUser(workspaceId, authUser.id)
          : null;

      if (!workspaceUser) {
        return {
          ...res,
          webhookUrl: '',
          feedChannelIds: [],
          feedTemplate: '',
          recentSuggestionCategory: [],
        };
      }

      const effectiveRole = resolveScopedWorkspaceRole(
        workspaceId,
        workspaceUser.role,
        authUser
      );
      if (!SURVEY_INTERNAL_FIELDS_ROLES.includes(effectiveRole as ROLES)) {
        return {
          ...res,
          webhookUrl: '',
          feedChannelIds: [],
          feedTemplate: '',
        };
      }

      return res;
    }),
  count: workspaceProcedure
    .meta(
      buildSurveyOpenapi({
        summary: 'Get result count',
        description: 'Get the total count of survey results',
        method: 'GET',
        path: '/{surveyId}/count',
      })
    )
    .input(
      z.object({
        surveyId: z.string(),
      })
    )
    .output(z.number())
    .query(async ({ input }) => {
      const { workspaceId, surveyId } = input;

      await requireWorkspaceSurvey(workspaceId, surveyId);

      const count = await prisma.surveyResult.count({
        where: {
          surveyId: surveyId,
        },
      });

      return count;
    }),
  allResultCount: workspaceProcedure
    .meta(
      buildSurveyOpenapi({
        summary: 'Get all result counts',
        description: 'Get result counts for all surveys in the workspace',
        method: 'GET',
        path: '/allResultCount',
      })
    )
    .output(z.record(z.string(), z.number()))
    .query(async ({ input }) => {
      const { workspaceId } = input;

      const res = await prisma.surveyResult.groupBy({
        by: ['surveyId'],
        where: {
          survey: {
            workspaceId,
          },
        },
        _count: true,
      });

      return res.reduce<Record<string, number>>((prev, item) => {
        if (item.surveyId) {
          prev[item.surveyId] = item._count;
        }

        return prev;
      }, {});
    }),
  submit: publicProcedure
    .meta(
      buildSurveyOpenapi({
        summary: 'Submit survey',
        description: 'Submit survey responses',
        method: 'POST',
        path: '/{surveyId}/submit',
      })
    )
    .input(
      z.object({
        workspaceId: z.string(),
        surveyId: z.string(),
        payload: z.record(z.string(), z.any()),
      })
    )
    .output(z.literal('success'))
    .mutation(async ({ input, ctx }) => {
      const { req } = ctx;
      const { workspaceId, surveyId, payload } = input;

      const {
        userAgent,
        browser,
        os,
        language,
        ip,
        country,
        subdivision1,
        subdivision2,
        city,
        longitude,
        latitude,
        accuracyRadius,
      } = await getRequestInfo(req);

      const sessionId = hashUuid(workspaceId, surveyId, ip, userAgent!);

      promSurveySubmitCounter.inc({ surveyId });

      const result = await prisma.surveyResult.create({
        data: {
          surveyId,
          sessionId,
          payload,
          browser,
          os,
          language,
          ip,
          country,
          subdivision1,
          subdivision2,
          city,
          longitude,
          latitude,
          accuracyRadius,
        },
      });

      // async to push into feed channel
      prisma.survey
        .findFirst({
          where: {
            id: surveyId,
            workspaceId,
          },
        })
        .then((survey) => {
          if (
            survey &&
            Array.isArray(survey.feedChannelIds) &&
            survey.feedChannelIds.length > 0
          ) {
            const templateStr =
              survey.feedTemplate ||
              'survey {{_surveyName}} receive a new record.';

            survey.feedChannelIds.forEach(async (channelId) => {
              try {
                const surveyPayload = SurveyPayloadSchema.parse(survey.payload);

                await createFeedEvent(workspaceId, {
                  channelId: channelId,
                  eventName: 'receive',
                  eventContent: formatString(templateStr, {
                    _surveyName: survey.name,
                    ...Object.fromEntries(
                      surveyPayload.items.map((item) => [
                        item.name,
                        payload[item.name] ?? '',
                      ])
                    ),
                  }),
                  tags: [],
                  source: 'survey',
                  important: false,
                });
              } catch (err) {
                logger.error('[surveySubmitSendFeed]', err);
              }
            });
          }

          if (survey && survey.webhookUrl) {
            axios
              .post(survey.webhookUrl, {
                ...result,
              })
              .then(() => {
                logger.info(
                  `[surveySubmitWebhook] send webhooks to ${survey.webhookUrl} success!`
                );
              })
              .catch((err) => logger.error('[surveySubmitWebhook]', err));
          }
        })
        .catch((err) => {
          logger.error('[surveySubmitPostProcess]', err);
        });

      return 'success' as const;
    }),
  create: workspaceWriteProcedure
    .meta(
      buildSurveyOpenapi({
        summary: 'Create survey',
        description:
          'Create a new survey with payload, feed channels and webhook configuration',
        method: 'POST',
        path: '/create',
      })
    )
    .input(
      z.object({
        name: z.string(),
        desc: z.string().optional(),
        payload: SurveyPayloadSchema,
        feedChannelIds: z.array(z.string()),
        feedTemplate: z.string(),
        webhookUrl: z.string(),
      })
    )
    .output(SurveyModelSchema)
    .mutation(async ({ input }) => {
      const {
        workspaceId,
        name,
        desc,
        payload,
        feedChannelIds,
        feedTemplate,
        webhookUrl,
      } = input;

      const res = await prisma.survey.create({
        data: {
          workspaceId,
          name,
          desc,
          payload,
          feedChannelIds,
          feedTemplate,
          webhookUrl,
        },
      });

      return res;
    }),
  update: workspaceWriteProcedure
    .meta(
      buildSurveyOpenapi({
        summary: 'Update survey',
        description: 'Update an existing survey configuration',
        method: 'PATCH',
        path: '/{surveyId}/update',
      })
    )
    .input(
      z.object({
        surveyId: z.string(),
        name: z.string().optional(),
        desc: z.string().optional(),
        payload: SurveyPayloadSchema.optional(),
        feedChannelIds: z.array(z.string()).optional(),
        feedTemplate: z.string().optional(),
        webhookUrl: z.string().optional(),
      })
    )
    .output(SurveyModelSchema)
    .mutation(async ({ input }) => {
      const {
        workspaceId,
        surveyId,
        name,
        desc,
        payload,
        feedChannelIds,
        feedTemplate,
        webhookUrl,
      } = input;

      const res = await prisma.survey.update({
        where: {
          workspaceId,
          id: surveyId,
        },
        data: {
          name,
          desc,
          payload,
          feedChannelIds,
          feedTemplate,
          webhookUrl,
        },
      });

      return res;
    }),
  delete: workspaceAdminProcedure
    .meta(
      buildSurveyOpenapi({
        summary: 'Delete survey',
        description: 'Delete a survey permanently',
        method: 'DELETE',
        path: '/{surveyId}/delete',
      })
    )
    .input(
      z.object({
        surveyId: z.string(),
      })
    )
    .output(SurveyModelSchema)
    .mutation(async ({ input }) => {
      const { workspaceId, surveyId } = input;

      const res = await prisma.survey.delete({
        where: {
          id: surveyId,
          workspaceId,
        },
      });

      return res;
    }),
  duplicate: workspaceWriteProcedure
    .meta(
      buildSurveyOpenapi({
        summary: 'Duplicate survey',
        description: 'Duplicate an existing survey with a new name',
        method: 'POST',
        path: '/{surveyId}/duplicate',
      })
    )
    .input(
      z.object({
        surveyId: z.string(),
        name: z.string(),
      })
    )
    .output(SurveyModelSchema)
    .mutation(async ({ input }) => {
      const { workspaceId, surveyId, name } = input;

      // Get the original survey
      const originalSurvey = await prisma.survey.findUnique({
        where: {
          id: surveyId,
          workspaceId,
        },
      });

      if (!originalSurvey) {
        throw new Error('Survey not found');
      }

      // Create a duplicate survey with new name
      const duplicatedSurvey = await prisma.survey.create({
        data: {
          workspaceId,
          name,
          desc: originalSurvey.desc,
          payload: originalSurvey.payload,
          feedChannelIds: originalSurvey.feedChannelIds,
          feedTemplate: originalSurvey.feedTemplate,
          webhookUrl: originalSurvey.webhookUrl,
          // Reset suggestion categories for the new survey
          recentSuggestionCategory: [],
        },
      });

      return duplicatedSurvey;
    }),
  getResult: workspaceProcedure
    .meta(
      buildSurveyOpenapi({
        summary: 'Get result',
        description: 'Get a specific survey result by result ID',
        method: 'GET',
        path: '/result/{resultId}',
      })
    )
    .input(
      z.object({
        resultId: z.string(),
      })
    )
    .output(SurveyResultModelSchema.nullable())
    .query(async ({ input }) => {
      const { workspaceId, resultId } = input;

      const result = await prisma.surveyResult.findUnique({
        where: {
          id: resultId,
          survey: {
            workspaceId,
          },
        },
      });

      return result;
    }),
  resultList: workspaceProcedure
    .meta(
      buildSurveyOpenapi({
        summary: 'Get result list',
        description:
          'Get paginated list of survey results with optional date range and filters',
        method: 'GET',
        path: '/{surveyId}/result/list',
      })
    )
    .input(
      z.object({
        surveyId: z.string(),
        limit: z.number().min(1).max(1000).default(50),
        cursor: z.string().optional(),
        startAt: z.number().optional(),
        endAt: z.number().optional(),
        filter: z.string().optional(),
      })
    )
    .output(buildCursorResponseSchema(SurveyResultModelSchema))
    .query(async ({ input }) => {
      const { workspaceId, cursor, surveyId, limit } = input;

      await requireWorkspaceSurvey(workspaceId, surveyId);

      const safeFilter = parseSurveyResultFilter(input.filter);

      const where: Prisma.SurveyResultWhereInput = {
        ...safeFilter,
        surveyId,
      };

      if (input.startAt && input.endAt) {
        where.createdAt = {
          gte: new Date(input.startAt),
          lte: new Date(input.endAt),
        };
      }

      const { items, nextCursor } = await fetchDataByCursor(
        prisma.surveyResult,
        {
          where,
          limit,
          cursor,
        }
      );

      return {
        items,
        nextCursor,
      };
    }),
  stats: workspaceProcedure
    .meta(
      buildSurveyOpenapi({
        summary: 'Get stats',
        description: 'Get survey submission statistics grouped by date',
        method: 'GET',
        path: '/{surveyId}/stats',
      })
    )
    .input(
      z.object({
        surveyId: z.string(),
        startAt: z.number().optional(),
        endAt: z.number().optional(),
      })
    )
    .output(
      z.array(
        z.object({
          date: z.string(),
          count: z.number(),
        })
      )
    )
    .query(async ({ input, ctx }) => {
      const {
        workspaceId,
        surveyId,
        startAt = dayjs().subtract(7, 'week').startOf('day').toDate(),
        endAt = dayjs().endOf('day').toDate(),
      } = input;
      const timezone = ctx.timezone;

      await requireWorkspaceSurvey(workspaceId, surveyId);

      const res = await getSurveyStats(
        surveyId,
        {
          startDate: new Date(startAt),
          endDate: new Date(endAt),
        },
        {
          timezone,
          unit: 'day',
        }
      );

      return res;
    }),
  aiCategoryList: workspaceProcedure
    .meta(
      buildSurveyOpenapi({
        summary: 'Get AI categories',
        description:
          'Get AI-categorized survey results with counts for each category',
        method: 'GET',
        path: '/{surveyId}/aiCategoryList',
      })
    )
    .input(
      z.object({
        surveyId: z.string(),
      })
    )
    .output(
      z.array(
        z.object({
          name: z.string().nullable(),
          count: z.number(),
        })
      )
    )
    .query(async ({ input }) => {
      const { workspaceId, surveyId } = input;

      await requireWorkspaceSurvey(workspaceId, surveyId);

      const res = await prisma.surveyResult.groupBy({
        by: ['aiCategory'],
        where: {
          surveyId,
        },
        _count: true,
      });

      return res.map((item) => ({
        name: item.aiCategory,
        count: item._count,
      }));
    }),
});

function buildSurveyOpenapi(meta: OpenApiMetaInfo): OpenApiMeta {
  return {
    openapi: {
      tags: [OPENAPI_TAG.SURVEY],
      protect: true,
      ...meta,
      path: `/workspace/{workspaceId}/survey${meta.path}`,
    },
  };
}
