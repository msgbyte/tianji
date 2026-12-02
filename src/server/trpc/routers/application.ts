import { z } from 'zod';
import { TRPCError } from '@trpc/server';
import { formatOSVersion } from '../../utils/os.js';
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
import { ApplicationModelSchema } from '../../prisma/zod/application.js';
import { ApplicationStoreInfoModelSchema } from '../../prisma/zod/applicationstoreinfo.js';
import { OpenApiMeta } from 'trpc-to-openapi';
import {
  searchStoreApps,
  setupStoreInfo,
} from '../../model/application/storeInfo.js';
import { delApplicationCache } from '../../model/application/index.js';
import { getApplicationRetention } from '../../model/application/retention.js';
import {
  eventStatsQueryResultItemSchema,
  eventBreakdownItemSchema,
  getApplicationEventStats,
} from '../../model/application/event.js';
import { ApplicationStoreInfoHistoryModelSchema } from '../../prisma/zod/applicationstoreinfohistory.js';
import {
  APPLICATION_USERS_MAX_PAGE,
  applicationUserFilterSchema,
  getApplicationUserFields,
  getApplicationUsers,
} from '../../model/application/user.js';
import {
  visitorMapHudOutputSchema,
  visitorMapRangeSchema,
} from '../../model/visitorMap/schema.js';
import {
  getApplicationGeoStats,
  getApplicationVisitorMapHud,
} from '../../model/visitorMap/application.js';

const applicationNameSchema = z.string().max(100);

const applicationCreateSchema = z.object({
  name: applicationNameSchema,
  appstoreId: z.string().regex(/^id.*/).optional(),
  playstoreId: z.string().optional(),
});

async function requireWorkspaceApplication(
  workspaceId: string,
  applicationId: string
) {
  const application = await prisma.application.findUnique({
    where: {
      id: applicationId,
      workspaceId,
      deletedAt: null,
    },
    select: { id: true },
  });

  if (!application) {
    throw new TRPCError({
      code: 'NOT_FOUND',
      message: 'Application not found',
    });
  }

  return application;
}

export const applicationRouter = router({
  userFields: workspaceProcedure
    .input(z.object({ applicationId: z.string() }))
    .query(({ input }) =>
      getApplicationUserFields(input.workspaceId, input.applicationId)
    ),

  users: workspaceProcedure
    .input(
      z.object({
        applicationId: z.string(),
        page: z
          .number()
          .int()
          .min(1)
          .max(APPLICATION_USERS_MAX_PAGE)
          .default(1),
        pageSize: z.number().int().min(1).max(100).default(20),
        filter: applicationUserFilterSchema.optional(),
      })
    )
    .query(({ input }) => getApplicationUsers(input)),

  all: workspaceProcedure
    .meta({
      openapi: {
        method: 'GET',
        path: '/workspace/{workspaceId}/application/all',
        tags: [OPENAPI_TAG.APPLICATION],
        protect: true,
        summary: 'Get all applications',
      },
    })
    .output(z.array(ApplicationModelSchema))
    .query(async ({ input }) => {
      const { workspaceId } = input;

      const applications = await prisma.application.findMany({
        where: {
          workspaceId,
          deletedAt: null,
        },
        orderBy: {
          updatedAt: 'desc',
        },
      });

      return applications;
    }),

  allOverview: workspaceProcedure
    .meta({
      openapi: {
        method: 'GET',
        path: '/workspace/{workspaceId}/application/allOverview',
        tags: [OPENAPI_TAG.APPLICATION],
        protect: true,
        summary: 'Get application session counts for the last 24 hours',
      },
    })
    .output(z.record(z.string(), z.number()))
    .query(async ({ input }) => {
      const endAt = new Date();
      const startAt = new Date(endAt.getTime() - 24 * 60 * 60 * 1000);
      const stats = await prisma.applicationSession.groupBy({
        by: ['applicationId'],
        where: {
          application: { workspaceId: input.workspaceId, deletedAt: null },
          applicationEvent: {
            some: { createdAt: { gte: startAt, lte: endAt } },
          },
        },
        _count: true,
      });

      return Object.fromEntries(
        stats.map((item) => [item.applicationId, item._count])
      );
    }),

  info: workspaceProcedure
    .meta(
      buildApplicationOpenapi({
        method: 'GET',
        path: '/info',
        summary: 'Get application info',
      })
    )
    .input(
      z.object({
        applicationId: z.string(),
      })
    )
    .output(
      ApplicationModelSchema.merge(
        z.object({
          applicationStoreInfos: ApplicationStoreInfoModelSchema.array(),
        })
      ).nullable()
    )
    .query(async ({ input }) => {
      const { workspaceId, applicationId } = input;

      const application = await prisma.application.findUnique({
        where: {
          id: applicationId,
          workspaceId,
          deletedAt: null,
        },
        include: {
          applicationStoreInfos: true,
        },
      });

      return application;
    }),

  create: workspaceWriteProcedure
    .meta({
      openapi: {
        method: 'POST',
        path: '/workspace/{workspaceId}/application/create',
        tags: [OPENAPI_TAG.APPLICATION],
        protect: true,
        summary: 'Create application',
      },
    })
    .input(applicationCreateSchema)
    .output(
      z.object({
        id: z.string(),
        workspaceId: z.string(),
        name: z.string(),
        createdAt: z.date(),
        updatedAt: z.date(),
        deletedAt: z.date().nullable(),
      })
    )
    .mutation(async ({ input }) => {
      const { workspaceId, name, appstoreId, playstoreId } = input;

      const application = await prisma.application.create({
        data: {
          workspaceId,
          name,
        },
      });

      await setupStoreInfo(application.id, {
        appstoreId,
        playstoreId,
      });

      return application;
    }),

  update: workspaceWriteProcedure
    .meta(
      buildApplicationOpenapi({
        method: 'PATCH',
        path: '/update',
        summary: 'Update application',
      })
    )
    .input(
      z
        .object({
          applicationId: z.string(),
        })
        .merge(applicationCreateSchema)
    )
    .output(
      z.object({
        id: z.string(),
        workspaceId: z.string(),
        name: z.string(),
        createdAt: z.date(),
        updatedAt: z.date(),
        deletedAt: z.date().nullable(),
      })
    )
    .mutation(async ({ input }) => {
      const { workspaceId, applicationId, name, appstoreId, playstoreId } =
        input;

      const application = await prisma.application.update({
        where: {
          id: applicationId,
          workspaceId,
          deletedAt: null,
        },
        data: {
          name,
        },
      });

      await delApplicationCache(applicationId);

      await setupStoreInfo(application.id, {
        appstoreId,
        playstoreId,
      });

      return application;
    }),

  delete: workspaceAdminProcedure
    .meta(
      buildApplicationOpenapi({
        method: 'DELETE',
        path: '/delete',
        summary: 'Delete application',
      })
    )
    .input(
      z.object({
        applicationId: z.string(),
      })
    )
    .output(
      z.object({
        id: z.string(),
        workspaceId: z.string(),
        name: z.string(),
        createdAt: z.date(),
        updatedAt: z.date(),
        deletedAt: z.date().nullable(),
      })
    )
    .mutation(async ({ input }) => {
      const { workspaceId, applicationId } = input;

      const application = await prisma.application.delete({
        where: {
          id: applicationId,
          workspaceId,
        },
      });

      await delApplicationCache(applicationId);

      return application;
    }),
  storeAppSearch: workspaceProcedure
    .meta({
      openapi: {
        tags: [OPENAPI_TAG.APPLICATION],
        protect: true,
        method: 'GET',
        path: `/application/storeAppSearch`,
        summary: 'Search store apps',
      },
    })
    .input(
      z.object({
        keyword: z.string(),
        storeType: z.enum(['appstore', 'googleplay']),
      })
    )
    .output(
      z
        .object({
          id: z.string().optional(),
          appId: z.string(),
          title: z.string(),
          icon: z.string(),
        })
        .array()
    )
    .query(async ({ input }) => {
      const { keyword, storeType } = input;

      return searchStoreApps(keyword, storeType);
    }),
  storeInfoHistory: workspaceProcedure
    .meta(
      buildApplicationOpenapi({
        method: 'GET',
        path: '/storeInfoHistory',
        summary: 'Get store info history',
      })
    )
    .input(
      z.object({
        applicationId: z.string(),
        storeType: z.enum(['appstore', 'googleplay']),
        storeId: z.string().optional(),
        startAt: z.number(),
        endAt: z.number(),
      })
    )
    .output(
      ApplicationStoreInfoHistoryModelSchema.pick({
        downloads: true,
        score: true,
        ratingCount: true,
        reviews: true,
        size: true,
        createdAt: true,
      }).array()
    )
    .query(async ({ input }) => {
      const { workspaceId, applicationId, storeType, storeId, startAt, endAt } =
        input;

      await requireWorkspaceApplication(workspaceId, applicationId);

      const startDate = new Date(startAt);
      const endDate = new Date(endAt);

      const history = await prisma.applicationStoreInfoHistory.findMany({
        where: {
          applicationId,
          storeType,
          storeId,
          createdAt: {
            gte: startDate,
            lte: endDate,
          },
        },
        select: {
          downloads: true,
          score: true,
          ratingCount: true,
          reviews: true,
          size: true,
          createdAt: true,
        },
      });

      return history;
    }),
  retention: workspaceProcedure
    .meta(
      buildApplicationOpenapi({
        method: 'GET',
        path: '/retention',
        summary: 'Get visitor retention',
      })
    )
    .input(
      z.object({
        applicationId: z.string(),
        startAt: z.number(),
        endAt: z.number(),
        timezone: z.string().optional(),
      })
    )
    .output(
      z.array(
        z.object({
          date: z.string(),
          cohortSize: z.number(),
          retention: z.array(z.number().nullable()).length(31),
        })
      )
    )
    .query(async ({ ctx, input }) => {
      const {
        workspaceId,
        applicationId,
        startAt,
        endAt,
        timezone = ctx.timezone,
      } = input;
      const application = await prisma.application.findUnique({
        where: { id: applicationId, workspaceId, deletedAt: null },
        select: { id: true },
      });

      if (!application) {
        throw new TRPCError({
          code: 'NOT_FOUND',
          message: 'Application not found',
        });
      }

      return getApplicationRetention(applicationId, {
        startDate: new Date(startAt),
        endDate: new Date(endAt),
        timezone,
      });
    }),
  eventStats: workspaceProcedure
    .meta(
      buildApplicationOpenapi({
        method: 'GET',
        path: '/eventStats',
        summary: 'Get event stats',
      })
    )
    .input(
      z.object({
        applicationId: z.string(),
        startAt: z.number(),
        endAt: z.number(),
        timezone: z.string().optional(),
        unit: z.enum(['minute', 'hour', 'day', 'month', 'year']).optional(),
      })
    )
    .output(
      z.object({
        current: eventStatsQueryResultItemSchema.array(),
        previous: eventStatsQueryResultItemSchema.array(),
        eventBreakdown: eventBreakdownItemSchema.array(),
        currentTotalSessionCount: z.number(),
        previousTotalSessionCount: z.number(),
      })
    )
    .query(async ({ ctx, input }) => {
      const {
        workspaceId,
        applicationId,
        startAt,
        endAt,
        timezone = ctx.timezone,
        unit,
      } = input;

      await requireWorkspaceApplication(workspaceId, applicationId);

      const startDate = new Date(startAt);
      const endDate = new Date(endAt);

      // Get application event stats
      const stats = await getApplicationEventStats(applicationId, {
        startDate,
        endDate,
        timezone,
        unit,
      });

      return stats;
    }),
  sessionStats: workspaceProcedure
    .meta(
      buildApplicationOpenapi({
        method: 'GET',
        path: '/sessionStats',
        summary: 'Get session distribution stats based on session updatedAt',
      })
    )
    .input(
      z.object({
        applicationId: z.string(),
        startAt: z.number(),
        endAt: z.number(),
        groupBy: z.enum(['version', 'country', 'os', 'osVersion', 'language']),
      })
    )
    .output(
      z
        .object({
          name: z.string(),
          count: z.number(),
        })
        .array()
    )
    .query(async ({ input }) => {
      const { workspaceId, applicationId, startAt, endAt, groupBy } = input;

      await requireWorkspaceApplication(workspaceId, applicationId);

      const startDate = new Date(startAt);
      const endDate = new Date(endAt);

      const stats = await prisma.applicationSession.groupBy({
        by: groupBy === 'osVersion' ? ['os', 'osVersion'] : [groupBy],
        where: {
          applicationId,
          updatedAt: {
            gte: startDate,
            lte: endDate,
          },
        },
        _count: true,
      });

      return stats
        .map((item) => ({
          name:
            groupBy === 'osVersion'
              ? formatOSVersion(item.os, item.osVersion)
              : (item[groupBy] as string) || 'Unknown',
          count: item._count || 0,
        }))
        .sort((a, b) => b.count - a.count);
    }),
  geoStats: workspaceProcedure
    .meta(
      buildApplicationOpenapi({
        method: 'GET',
        path: '/geoStats',
        summary: 'Get application geo stats',
      })
    )
    .input(
      z.object({
        applicationId: z.string(),
        startAt: z.number(),
        endAt: z.number(),
      })
    )
    .output(
      z.array(
        z.object({
          longitude: z.number(),
          latitude: z.number(),
          count: z.number(),
        })
      )
    )
    .query(async ({ input }) => {
      return getApplicationGeoStats(input);
    }),
  visitorMapHud: workspaceProcedure
    .meta(
      buildApplicationOpenapi({
        method: 'GET',
        path: '/visitorMapHud',
        summary: 'Get application visitor map HUD telemetry',
      })
    )
    .input(
      z.object({
        applicationId: z.string(),
        range: visitorMapRangeSchema.default('live'),
        timezone: z.string().optional(),
      })
    )
    .output(visitorMapHudOutputSchema)
    .query(async ({ ctx, input }) => {
      const {
        workspaceId,
        applicationId,
        range,
        timezone = ctx.timezone,
      } = input;

      return getApplicationVisitorMapHud({
        workspaceId,
        applicationId,
        range,
        timezone,
      });
    }),
});

function buildApplicationOpenapi(meta: OpenApiMetaInfo): OpenApiMeta {
  return {
    openapi: {
      tags: [OPENAPI_TAG.APPLICATION],
      protect: true,
      ...meta,
      path: `/workspace/{workspaceId}/application/{applicationId}${meta.path}`,
    },
  };
}
