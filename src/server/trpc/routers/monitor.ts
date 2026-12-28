import {
  Context,
  OpenApiMetaInfo,
  publicProcedure,
  isDashboardSession,
  requireDashboardSession,
  resolveAuthUser,
  router,
  workspaceAdminProcedure,
  workspaceProcedure,
  workspaceWriteProcedure,
} from '../trpc.js';
import { TRPCError } from '@trpc/server';
import {
  ROLES,
  isApiKeyWorkspaceAuthorized,
  resolveScopedWorkspaceRole,
} from '@tianji/shared';
import { prisma } from '../../model/_client.js';
import { getWorkspaceUser } from '../../model/workspace.js';
import { z } from 'zod';
import {
  getMonitorData,
  getMonitorPublicInfos,
  getMonitorRecentData,
  getMonitorSummaryWithDay,
  monitorManager,
} from '../../model/monitor/index.js';
import dayjs from 'dayjs';
import {
  monitorEventSchema,
  monitorInfoWithNotificationIdSchema,
  monitorStatusSchema,
} from '../../model/_schema/index.js';
import { OPENAPI_TAG } from '../../utils/const.js';
import { OpenApiMeta } from 'trpc-to-openapi';
import { MonitorModelSchema } from '../../prisma/zod/index.js';
import { createAuditLog } from '../../model/auditLog.js';
import {
  MonitorInfoWithNotificationIds,
  monitorPublicInfoSchema,
} from '../../model/_schema/monitor.js';
import { token } from '../../model/notification/token/index.js';
import { runCodeInVM } from '../../utils/vm/index.js';
import { nanoid } from 'nanoid';
import { get } from 'lodash-es';
import { logger } from '../../utils/logger.js';

const SENSITIVE_MONITOR_KEY_PATTERN =
  /header|token|password|passwd|secret|apikey|api_key|sessionkey|session_key|auth|credential|cookie|privatekey|private_key|^code$|^script$|^bodyvalue$/i;

function canViewMonitorSecrets(role?: string): boolean {
  return role === ROLES.owner || role === ROLES.admin || role === ROLES.write;
}

function extractStatusPageMonitorIds(page: {
  body?: unknown;
  monitorList?: unknown;
}): Set<string> {
  const monitorIds = new Set<string>();

  if (Array.isArray(page.monitorList)) {
    for (const item of page.monitorList) {
      if (typeof item === 'string' && item) {
        monitorIds.add(item);
      } else if (
        item &&
        typeof item === 'object' &&
        !Array.isArray(item) &&
        typeof (item as { id?: unknown }).id === 'string' &&
        (item as { id: string }).id
      ) {
        monitorIds.add((item as { id: string }).id);
      }
    }
  }

  if (page.body && typeof page.body === 'object' && !Array.isArray(page.body)) {
    const groups = (page.body as { groups?: unknown }).groups;
    if (Array.isArray(groups)) {
      for (const group of groups) {
        if (!group || typeof group !== 'object' || Array.isArray(group)) {
          continue;
        }
        const children = (group as { children?: unknown }).children;
        if (!Array.isArray(children)) {
          continue;
        }
        for (const item of children) {
          if (!item || typeof item !== 'object' || Array.isArray(item)) {
            continue;
          }
          const { id, type } = item as { id?: unknown; type?: unknown };
          if (type === 'monitor' && typeof id === 'string' && id) {
            monitorIds.add(id);
          }
        }
      }
    }
  }

  return monitorIds;
}

async function isMonitorPublishedInWorkspace(
  workspaceId: string,
  monitorId: string
): Promise<boolean> {
  const statusPages = await prisma.monitorStatusPage.findMany({
    where: {
      workspaceId,
    },
    select: {
      body: true,
      monitorList: true,
    },
  });

  return statusPages.some((page) =>
    extractStatusPageMonitorIds(page).has(monitorId)
  );
}

async function assertMonitorReadAccess(
  ctx: Context,
  workspaceId: string,
  monitorId: string
): Promise<void> {
  const user = await resolveAuthUser(ctx);
  let isWorkspaceMember = false;

  if (user?.id && isApiKeyWorkspaceAuthorized(workspaceId, user)) {
    const workspaceUser = await getWorkspaceUser(workspaceId, user.id);
    if (workspaceUser) {
      isWorkspaceMember = true;
    }
  }

  const monitor = await prisma.monitor.findUnique({
    where: {
      id: monitorId,
      workspaceId,
    },
    select: {
      id: true,
    },
  });

  if (isWorkspaceMember) {
    if (!monitor) {
      throw new TRPCError({
        code: 'NOT_FOUND',
        message: 'Monitor not found',
      });
    }
    return;
  }

  if (!monitor) {
    throw new TRPCError({
      code: 'FORBIDDEN',
      message: 'Monitor is not publicly accessible',
    });
  }

  const isPublic = await isMonitorPublishedInWorkspace(workspaceId, monitorId);
  if (!isPublic) {
    throw new TRPCError({
      code: 'FORBIDDEN',
      message: 'Monitor is not publicly accessible',
    });
  }
}

function redactMonitorPayload(payload: unknown): any {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return payload;
  }

  return Object.fromEntries(
    Object.entries(payload as Record<string, unknown>).map(([key, value]) => {
      if (SENSITIVE_MONITOR_KEY_PATTERN.test(key)) {
        return [key, value ? '[REDACTED]' : value];
      }

      if (value && typeof value === 'object' && !Array.isArray(value)) {
        return [key, redactMonitorPayload(value)];
      }

      return [key, value];
    })
  );
}

export const monitorRouter = router({
  all: workspaceProcedure
    .meta(
      buildMonitorOpenapi({
        method: 'GET',
        path: '/all',
        summary: 'Get all monitors',
      })
    )
    .output(z.array(monitorInfoWithNotificationIdSchema))
    .query(async ({ input, ctx }) => {
      const workspaceId = input.workspaceId;
      const workspaceUser = await getWorkspaceUser(workspaceId, ctx.user.id);
      const effectiveRole = resolveScopedWorkspaceRole(
        workspaceId,
        workspaceUser?.role,
        ctx.user
      );
      const monitors = await prisma.monitor.findMany({
        where: {
          workspaceId,
        },
        include: {
          notifications: {
            select: {
              id: true,
            },
          },
        },
        orderBy: {
          updatedAt: 'desc',
        },
      });

      if (canViewMonitorSecrets(effectiveRole ?? undefined)) {
        return monitors as MonitorInfoWithNotificationIds[];
      }

      return monitors.map((monitor) => ({
        ...monitor,
        payload: redactMonitorPayload(monitor.payload),
      })) as MonitorInfoWithNotificationIds[];
    }),
  get: workspaceProcedure
    .meta(
      buildMonitorOpenapi({
        method: 'GET',
        path: '/{monitorId}/get',
        summary: 'Get monitor',
      })
    )
    .input(
      z.object({
        monitorId: z.string().cuid2(),
      })
    )
    .output(monitorInfoWithNotificationIdSchema.nullable())
    .query(async ({ input, ctx }) => {
      const { monitorId, workspaceId } = input;
      const workspaceUser = await getWorkspaceUser(workspaceId, ctx.user.id);
      const effectiveRole = resolveScopedWorkspaceRole(
        workspaceId,
        workspaceUser?.role,
        ctx.user
      );
      const monitor = await prisma.monitor.findUnique({
        where: {
          id: monitorId,
          workspaceId,
        },
        include: {
          notifications: {
            select: {
              id: true,
            },
          },
        },
      });

      if (!monitor || canViewMonitorSecrets(effectiveRole ?? undefined)) {
        return monitor;
      }

      return {
        ...monitor,
        payload: redactMonitorPayload(monitor.payload),
      };
    }),
  getPublicInfo: publicProcedure
    .meta({
      openapi: {
        tags: [OPENAPI_TAG.MONITOR],
        protect: false,
        method: 'POST',
        path: '/monitor/getPublicInfo',
        summary: 'Get public info',
      },
    })
    .input(
      z.object({
        monitorIds: z.array(z.string()),
      })
    )
    .output(z.array(monitorPublicInfoSchema))
    .query(async ({ input }) => {
      const { monitorIds } = input;

      return getMonitorPublicInfos(monitorIds);
    }),
  upsert: workspaceWriteProcedure
    .meta(
      buildMonitorOpenapi({
        method: 'POST',
        path: '/upsert',
        summary: 'Upsert monitor',
      })
    )
    .input(
      z.object({
        id: z.string().cuid2().optional(),
        name: z.string(),
        type: z.string(),
        active: z.boolean().default(true),
        interval: z.number().int().min(5).max(10000).default(20),
        maxRetries: z.number().int().min(0).max(10).default(0),
        trendingMode: z.boolean().default(false),
        notificationIds: z.array(z.string()).default([]),
        payload: z.object({}).passthrough(),
        upMessageTemplate: z.string().nullish(),
        downMessageTemplate: z.string().nullish(),
      })
    )
    .output(MonitorModelSchema)
    .mutation(async ({ input, ctx }) => {
      if (input.type === 'custom') requireDashboardSession(ctx, 'monitor');
      const {
        id,
        workspaceId,
        name,
        type,
        active,
        interval,
        maxRetries,
        trendingMode,
        notificationIds,
        payload,
        upMessageTemplate,
        downMessageTemplate,
      } = input;

      if (notificationIds.length > 0) {
        const uniqueNotificationIds = Array.from(new Set(notificationIds));
        const notifications = await prisma.notification.findMany({
          where: {
            workspaceId,
            id: { in: uniqueNotificationIds },
          },
          select: { id: true },
        });
        if (notifications.length !== uniqueNotificationIds.length) {
          throw new TRPCError({
            code: 'BAD_REQUEST',
            message: 'All notifications must belong to this workspace',
          });
        }
      }

      if (id) {
        const existing = await prisma.monitor.findUnique({
          where: { id, workspaceId },
          select: { type: true, payload: true },
        });
        if (existing?.type === 'custom')
          requireDashboardSession(ctx, 'monitor');
        // Token rotation is handled by the admin-only regeneration endpoint.
        const pushToken = get(existing?.payload, 'pushToken');
        if (pushToken) {
          payload.pushToken = pushToken;
        }
      }

      const monitor = await monitorManager.upsert({
        id,
        workspaceId,
        name,
        type,
        active,
        interval,
        maxRetries,
        trendingMode,
        notificationIds,
        payload,
        upMessageTemplate: upMessageTemplate || null,
        downMessageTemplate: downMessageTemplate || null,
      });

      return monitor;
    }),
  delete: workspaceAdminProcedure
    .meta(
      buildMonitorOpenapi({
        method: 'DELETE',
        path: '/{monitorId}/del',
        summary: 'Delete monitor',
      })
    )
    .input(
      z.object({
        monitorId: z.string().cuid2(),
      })
    )
    .output(MonitorModelSchema)
    .mutation(async ({ input }) => {
      const { workspaceId, monitorId } = input;

      return monitorManager.delete(workspaceId, monitorId);
    }),
  regeneratePushToken: workspaceAdminProcedure
    .meta(
      buildMonitorOpenapi({
        method: 'POST',
        path: '/{monitorId}/regeneratePushToken',
        summary: 'Regenerate push token',
      })
    )
    .input(
      z.object({
        monitorId: z.string().cuid2(),
      })
    )
    .output(z.string())
    .mutation(async ({ input, ctx }) => {
      const { workspaceId, monitorId } = input;

      const monitor = await prisma.monitor.findUnique({
        where: {
          id: monitorId,
          workspaceId,
        },
      });

      if (!monitor) {
        throw new Error('Monitor not found');
      }

      if (monitor.type !== 'push') {
        throw new Error('This operation is only available for push monitors');
      }

      const newPushToken = nanoid(16);

      await prisma.monitor.update({
        where: {
          id: monitorId,
          workspaceId,
        },
        data: {
          payload: {
            ...monitor.payload,
            pushToken: newPushToken,
          },
        },
      });

      await createAuditLog({
        workspaceId,
        relatedId: monitorId,
        relatedType: 'Monitor',
        content: `Monitor(id: ${monitorId}) push token regenerated by ${String(ctx.user.username)}(${ctx.user.id})`,
      });

      return newPushToken;
    }),
  testCustomScript: workspaceWriteProcedure
    .input(
      z.object({
        code: z.string(),
      })
    )
    .output(
      z.object({
        logger: z.array(z.array(z.any())),
        result: z.number(),
        usage: z.number(),
      })
    )
    .mutation(async ({ input, ctx }) => {
      requireDashboardSession(ctx, 'monitor');
      const res = await runCodeInVM(input.code);

      return {
        logger: res.logger,
        result: res.result ?? -1,
        usage: res.usage,
      };
    }),
  testNotifyScript: workspaceWriteProcedure
    .input(
      z.object({
        monitorId: z.string(),
      })
    )
    .output(z.void())
    .mutation(async ({ input }) => {
      const { workspaceId, monitorId } = input;
      const runner = monitorManager.getRunner(monitorId);
      if (!runner || runner.monitor.workspaceId !== workspaceId) {
        throw new Error('This monitor is not running or not existed.');
      }

      if (runner.monitor.notifications.length === 0) {
        throw new Error('This monitor not has any notifications.');
      }

      await runner.notify('Test title', [
        token.paragraph('Test content'),
        token.paragraph(`Send from monitor: ${runner.monitor.name}`),
        token.paragraph(`Date: ${runner.getCurrentTime()}`),
      ]);
    }),
  triggerMonitor: workspaceWriteProcedure
    .meta(
      buildMonitorOpenapi({
        method: 'POST',
        path: '/{monitorId}/trigger',
        summary: 'Trigger monitor',
      })
    )
    .input(
      z.object({
        monitorId: z.string(),
      })
    )
    .output(z.void())
    .mutation(async ({ input, ctx }) => {
      const { workspaceId, monitorId } = input;
      const user = ctx.user;

      try {
        const runner = await monitorManager.ensureRunner(
          workspaceId,
          monitorId,
          (monitor) => {
            if (monitor.type === 'custom')
              requireDashboardSession(ctx, 'monitor');
          }
        );

        await runner.manualTrigger();

        await createAuditLog({
          workspaceId,
          relatedId: monitorId,
          relatedType: 'Monitor',
          content: `Monitor(id: ${monitorId}) manual trigger by ${String(
            user.username
          )}(${String(user.id)})`,
        });
      } catch (err) {
        const errorMessage = get(err, 'message', String(err));
        logger.error(
          `[Monitor] (id: ${monitorId}) manual trigger error:`,
          errorMessage
        );

        // Create audit log for error
        await createAuditLog({
          workspaceId: workspaceId,
          relatedId: monitorId,
          relatedType: 'Monitor',
          content: `Monitor(id: ${monitorId}) manual trigger error: ${errorMessage} by ${String(
            user.username
          )}(${String(user.id)})`,
        });

        if (err instanceof TRPCError) throw err;
        throw new Error(`Manual trigger failed: ${errorMessage}`);
      }
    }),
  data: workspaceProcedure
    .meta(
      buildMonitorOpenapi({
        method: 'GET',
        path: '/{monitorId}/data',
        summary: 'Get data',
      })
    )
    .input(
      z.object({
        monitorId: z.string().cuid2(),
        startAt: z.number(),
        endAt: z.number(),
      })
    )
    .output(
      z.array(
        z.object({
          value: z.number(),
          createdAt: z.date(),
        })
      )
    )
    .query(async ({ input }) => {
      const { monitorId, workspaceId, startAt, endAt } = input;

      return getMonitorData(
        workspaceId,
        monitorId,
        new Date(startAt),
        new Date(endAt)
      );
    }),
  changeActive: workspaceWriteProcedure
    .meta(
      buildMonitorOpenapi({
        method: 'PATCH',
        path: '/{monitorId}/changeActive',
        summary: 'Change active status',
      })
    )
    .input(
      z.object({
        monitorId: z.string(),
        active: z.boolean(),
      })
    )
    .output(MonitorModelSchema)
    .mutation(async ({ input, ctx }) => {
      const { workspaceId, monitorId, active } = input;
      const user = ctx.user;

      const canStartCustom = isDashboardSession(ctx, 'monitor');
      const { monitor } = await monitorManager
        .setActive(workspaceId, monitorId, active, canStartCustom)
        .catch((error) => {
          if (!canStartCustom && error.code === 'P2025') {
            throw new TRPCError({ code: 'FORBIDDEN' });
          }
          throw error;
        });

      if (active === true) {
        await prisma.monitorEvent.create({
          data: {
            monitorId,
            type: 'UP',
            message: `Monitor [${monitor.name}] has been manual start`,
          },
        });
        await createAuditLog({
          workspaceId: workspaceId,
          relatedId: monitorId,
          relatedType: 'Monitor',
          content: `Monitor(id: ${monitor.id}) manual start by ${String(
            user.username
          )}(${String(user.id)})`,
        });
      } else {
        await prisma.monitorEvent.create({
          data: {
            monitorId,
            type: 'DOWN',
            message: `Monitor [${monitor.name}] has been manual stop`,
          },
        });
        await createAuditLog({
          workspaceId: workspaceId,
          relatedId: monitorId,
          relatedType: 'Monitor',
          content: `Monitor(id: ${monitor.id}) manual stop by ${String(
            user.username
          )}(${String(user.id)})`,
        });
      }

      return monitor;
    }),
  recentData: publicProcedure
    .meta(
      buildMonitorOpenapi({
        method: 'GET',
        protect: false,
        path: '/{monitorId}/recentData',
        summary: 'Get recent data',
      })
    )
    .input(
      z.object({
        workspaceId: z.string().cuid2(),
        monitorId: z.string().cuid2(),
        take: z.number(),
      })
    )
    .output(
      z.array(
        z.object({
          value: z.number(),
          createdAt: z.date(),
        })
      )
    )
    .query(async ({ input, ctx }) => {
      const { workspaceId, monitorId, take } = input;
      await assertMonitorReadAccess(ctx, workspaceId, monitorId);

      return getMonitorRecentData(workspaceId, monitorId, take);
    }),
  publicSummary: publicProcedure
    .meta(
      buildMonitorOpenapi({
        method: 'GET',
        protect: false,
        path: '/{monitorId}/publicSummary',
        summary: 'Get public summary',
      })
    )
    .input(
      z.object({
        workspaceId: z.string().cuid2(),
        monitorId: z.string().cuid2(),
      })
    )
    .output(
      z.array(
        z.object({
          day: z.string(),
          totalCount: z.number(),
          upCount: z.number(),
          upRate: z.number(),
        })
      )
    )
    .query(async ({ input, ctx }) => {
      const { workspaceId, monitorId } = input;
      const { timezone } = ctx;
      await assertMonitorReadAccess(ctx, workspaceId, monitorId);
      const summary = await getMonitorSummaryWithDay(monitorId, 30, timezone);

      return summary;
    }),
  publicData: publicProcedure
    .meta(
      buildMonitorOpenapi({
        method: 'GET',
        protect: false,
        path: '/{monitorId}/publicData',
        summary: 'Get public data',
      })
    )
    .input(
      z.object({
        workspaceId: z.string().cuid2(),
        monitorId: z.string().cuid2(),
      })
    )
    .output(
      z.array(
        z.object({
          value: z.number(),
          createdAt: z.date(),
        })
      )
    )
    .query(async ({ input, ctx }) => {
      const { workspaceId, monitorId } = input;
      await assertMonitorReadAccess(ctx, workspaceId, monitorId);

      return getMonitorData(
        workspaceId,
        monitorId,
        dayjs().subtract(1, 'days').toDate(),
        dayjs().toDate()
      );
    }),
  dataMetrics: workspaceProcedure
    .meta(
      buildMonitorOpenapi({
        method: 'GET',
        path: '/{monitorId}/dataMetrics',
        summary: 'Get data metrics',
      })
    )
    .input(
      z.object({
        monitorId: z.string().cuid2(),
      })
    )
    .output(
      z.object({
        recent1DayAvg: z.number(),
        recent1DayOnlineCount: z.number(),
        recent1DayOfflineCount: z.number(),
        recent30DayOnlineCount: z.number(),
        recent30DayOfflineCount: z.number(),
      })
    )
    .query(async ({ input }) => {
      const { workspaceId, monitorId } = input;
      const monitor = await prisma.monitor.findUnique({
        where: {
          id: monitorId,
          workspaceId,
        },
        select: { id: true },
      });

      if (!monitor) {
        throw new TRPCError({
          code: 'NOT_FOUND',
          message: 'Monitor not found',
        });
      }

      const now = dayjs();

      const [
        recent1DayAvg,
        recent1DayOnlineCount,
        recent1DayOfflineCount,
        recent30DayOnlineCount,
        recent30DayOfflineCount,
      ] = await Promise.all([
        prisma.monitorData
          .aggregate({
            _avg: {
              value: true,
            },
            where: {
              monitorId,
              createdAt: {
                lte: now.toDate(),
                gte: now.subtract(1, 'day').toDate(),
              },
            },
          })
          .then((res) => res._avg.value ?? -1),
        prisma.monitorData.count({
          where: {
            monitorId,
            createdAt: {
              lte: now.toDate(),
              gte: now.subtract(1, 'day').toDate(),
            },
            value: {
              gte: 0,
            },
          },
        }),
        prisma.monitorData.count({
          where: {
            monitorId,
            createdAt: {
              lte: now.toDate(),
              gte: now.subtract(1, 'day').toDate(),
            },
            value: -1,
          },
        }),
        prisma.monitorData.count({
          where: {
            monitorId,
            createdAt: {
              lte: now.toDate(),
              gte: now.subtract(30, 'day').toDate(),
            },
            value: {
              gte: 0,
            },
          },
        }),
        prisma.monitorData.count({
          where: {
            monitorId,
            createdAt: {
              lte: now.toDate(),
              gte: now.subtract(30, 'day').toDate(),
            },
            value: -1,
          },
        }),
      ]);

      return {
        recent1DayAvg,
        recent1DayOnlineCount,
        recent1DayOfflineCount,
        recent30DayOnlineCount,
        recent30DayOfflineCount,
      };
    }),
  events: workspaceProcedure
    .meta(
      buildMonitorOpenapi({
        method: 'GET',
        path: '/events',
        summary: 'Get events',
      })
    )
    .input(
      z.object({
        monitorId: z.cuid2().optional(),
        limit: z.number().default(20),
      })
    )
    .output(z.array(monitorEventSchema))
    .query(async ({ input }) => {
      const { workspaceId, monitorId, limit } = input;

      const list = await prisma.monitorEvent.findMany({
        where: {
          monitorId,
          monitor: {
            workspaceId: workspaceId,
          },
        },
        orderBy: {
          createdAt: 'desc',
        },
        take: limit,
      });

      return list;
    }),
  clearEvents: workspaceAdminProcedure
    .meta(
      buildMonitorOpenapi({
        method: 'DELETE',
        path: '/clearEvents',
        summary: 'Clear events',
      })
    )
    .input(
      z.object({
        monitorId: z.string().cuid2(),
      })
    )
    .output(z.number())
    .mutation(async ({ input }) => {
      const { workspaceId, monitorId } = input;

      const { count } = await prisma.monitorEvent.deleteMany({
        where: {
          monitor: {
            id: monitorId,
            workspaceId,
          },
        },
      });

      return count;
    }),
  clearData: workspaceAdminProcedure
    .meta(
      buildMonitorOpenapi({
        method: 'DELETE',
        path: '/clearData',
        summary: 'Clear data',
      })
    )
    .input(
      z.object({
        monitorId: z.string().cuid2(),
      })
    )
    .output(z.number())
    .mutation(async ({ input }) => {
      const { workspaceId, monitorId } = input;

      const { count } = await prisma.monitorData.deleteMany({
        where: {
          monitor: {
            id: monitorId,
            workspaceId,
          },
        },
      });

      return count;
    }),
  getStatus: workspaceProcedure
    .meta(
      buildMonitorOpenapi({
        method: 'GET',
        path: '/{monitorId}/status',
        summary: 'Get status',
      })
    )
    .input(
      z.object({
        monitorId: z.string().cuid2(),
        statusName: z.string(),
      })
    )
    .output(monitorStatusSchema.nullable())
    .query(async ({ input }) => {
      const { workspaceId, monitorId, statusName } = input;

      return prisma.monitorStatus.findFirst({
        where: {
          monitorId,
          statusName,
          monitor: {
            workspaceId,
          },
        },
      });
    }),
});

function buildMonitorOpenapi(meta: OpenApiMetaInfo): OpenApiMeta {
  return {
    openapi: {
      tags: [OPENAPI_TAG.MONITOR],
      protect: true,
      ...meta,
      path: `/workspace/{workspaceId}/monitor${meta.path}`,
    },
  };
}
