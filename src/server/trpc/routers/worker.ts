import {
  requireDashboardSession,
  router,
  workspaceAdminProcedure,
  workspaceProcedure,
  workspaceWriteProcedure,
  OpenApiMetaInfo,
} from '../trpc.js';
import { prisma } from '../../model/_client.js';
import { z } from 'zod';
import {
  FunctionWorkerModelSchema as StoredWorkerSchema,
  FunctionWorkerRevisionModelSchema,
  FunctionWorkerExecutionModelSchema,
} from '../../prisma/zod/index.js';
import { createAuditLog } from '../../model/auditLog.js';
import { execStoredWorker, execWorker } from '../../model/worker/index.js';
import {
  expectedUpdatedAtWhere,
  withEffectiveVisibility,
  workerPublication,
} from '../../model/worker/visibility.js';
import { WorkspaceAuditLogType } from '@prisma/client';
import { env } from '../../utils/env.js';
import { workerCronManager } from '../../model/worker/manager.js';
import { OPENAPI_TAG } from '../../utils/const.js';
import { OpenApiMeta } from 'trpc-to-openapi';
import { TRPCError } from '@trpc/server';
import { isEqual } from 'lodash-es';
import { getRateLimitIp } from '../../middleware/authRateLimit.js';
import { acquireWorkerTest } from '../../middleware/workerLimit.js';
import {
  toSafeWorkerEnvironmentVariable,
  resolveWorkerTestEnvironment,
  workerEnvironmentVariablesInputSchema,
} from '../../model/worker/environment.js';
import { createId } from '@paralleldrive/cuid2';
import { getWorkspaceUser } from '../../model/workspace.js';
import { ROLES } from '@tianji/shared';
import {
  loadModuleArtifactsForBindings,
  resolveWorkerModuleBindingsFromCode,
  validateWorkerModuleBindings,
  wrapSharedModuleDeclaration,
} from '../../model/sharedModule/bindings.js';
import type { WorkerModuleBindingInput } from '../../model/sharedModule/bindings.js';

const workerUserSchema = z.object({
  id: z.string(),
  username: z.string(),
  nickname: z.string().nullable(),
  avatar: z.string().nullable(),
});

const FunctionWorkerModelSchema = StoredWorkerSchema.omit({
  httpPublishedAt: true,
});

const FunctionWorkerWithMaintainersSchema = FunctionWorkerModelSchema.extend({
  creator: workerUserSchema.nullable(),
  owner: workerUserSchema.nullable(),
});

const FunctionWorkerRevisionWithOperatorSchema =
  FunctionWorkerRevisionModelSchema.extend({
    operator: workerUserSchema.nullable(),
  });

const functionWorkerUserSelect = {
  id: true,
  username: true,
  nickname: true,
  avatar: true,
} as const;

const workerModuleBindingsInputSchema = z.array(
  z.object({
    moduleId: z.cuid2(),
    moduleRevisionId: z.cuid2(),
    importAlias: z.string().startsWith('@shared/'),
  })
);

// Old dashboards always submitted `visibility`, even when the user only
// edited the name. Only an explicit HTTP access change can publish code.
const httpAccessChange = z.object({
  visibility: StoredWorkerSchema.shape.visibility,
  expectedUpdatedAt: z.iso.datetime().transform((value) => new Date(value)),
});

const workerTestInput = z.object({
  code: z.string(),
  payload: z.record(z.string(), z.any()).optional(),
  workerId: z.cuid2().optional(),
  environmentVariables: workerEnvironmentVariablesInputSchema.optional(),
  moduleBindings: workerModuleBindingsInputSchema.optional(),
});

const editWorkerProcedure = workspaceProcedure.use(({ ctx, next }) => {
  requireDashboardSession(ctx, 'worker');
  requireWorkerEnabled();
  return next();
});

export const workerRouter = router({
  // Get all workers in workspace
  all: workspaceProcedure
    .meta(
      buildWorkerOpenapi({
        method: 'GET',
        path: '/all',
        summary: 'Get all workers in workspace',
      })
    )
    .output(z.array(FunctionWorkerWithMaintainersSchema))
    .query(async ({ input }) => {
      const { workspaceId } = input;

      const workers = await prisma.functionWorker.findMany({
        where: {
          workspaceId,
        },
        orderBy: {
          updatedAt: 'desc',
        },
        include: {
          creator: { select: functionWorkerUserSelect },
          owner: { select: functionWorkerUserSelect },
        },
      });

      return workers.map(withEffectiveVisibility);
    }),

  // Get specific worker by id
  get: workspaceProcedure
    .meta(
      buildWorkerOpenapi({
        method: 'GET',
        path: '/{workerId}/info',
        summary: 'Get worker by ID',
      })
    )
    .input(
      z.object({
        workerId: z.cuid2(),
      })
    )
    .output(FunctionWorkerWithMaintainersSchema.nullable())
    .query(async ({ input }) => {
      const { workerId, workspaceId } = input;

      const worker = await prisma.functionWorker.findUnique({
        where: {
          id: workerId,
          workspaceId,
        },
        include: {
          creator: { select: functionWorkerUserSelect },
          owner: { select: functionWorkerUserSelect },
        },
      });

      return worker && withEffectiveVisibility(worker);
    }),

  getEnvironmentVariables: workspaceProcedure
    .input(
      z.object({
        workerId: z.cuid2(),
      })
    )
    .query(async ({ input }) => {
      const { workerId, workspaceId } = input;

      const worker = await prisma.functionWorker.findUnique({
        where: { id: workerId, workspaceId },
        select: { id: true },
      });

      if (!worker) {
        throw new TRPCError({ code: 'NOT_FOUND', message: 'Worker not found' });
      }

      const environmentVariables =
        await prisma.functionWorkerEnvironmentVariable.findMany({
          where: { workerId },
          orderBy: { createdAt: 'asc' },
        });

      return environmentVariables.map(toSafeWorkerEnvironmentVariable);
    }),

  // Restoring an endpoint must not resave its code, bindings, secrets or cron.
  setHttpVisibility: workspaceWriteProcedure
    .input(httpAccessChange.extend({ workerId: z.cuid2() }))
    .mutation(async ({ input, ctx }) => {
      requireDashboardSession(ctx, 'worker');
      requireWorkerEnabled();
      const { workspaceId, workerId, visibility, expectedUpdatedAt } = input;
      const { count } = await prisma.functionWorker.updateMany({
        where: {
          id: workerId,
          workspaceId,
          updatedAt: expectedUpdatedAtWhere(expectedUpdatedAt),
        },
        data: workerPublication(visibility, expectedUpdatedAt),
      });
      if (!count) {
        throw new TRPCError({
          code: 'CONFLICT',
          message: 'Worker changed. Reload before changing HTTP access.',
        });
      }
    }),

  // Create or update worker
  upsert: editWorkerProcedure
    .input(
      z.object({
        id: z.cuid2().optional(),
        name: z.string().min(1, 'Name is required'),
        description: z.string().optional(),
        code: z.string().min(1, 'Code is required'),
        httpAccess: httpAccessChange
          .partial({ expectedUpdatedAt: true })
          .optional(),
        enableCron: z.boolean().default(false),
        cronExpression: z.string().optional(),
        environmentVariables: workerEnvironmentVariablesInputSchema.optional(),
        moduleBindings: workerModuleBindingsInputSchema.optional(),
        ownerId: z.cuid2().optional(),
      })
    )
    .output(FunctionWorkerModelSchema)
    .mutation(async ({ input, ctx }) => {
      const {
        id,
        name,
        description,
        code,
        enableCron,
        cronExpression,
        environmentVariables,
        moduleBindings,
        ownerId,
        workspaceId,
      } = input;

      const hasAdminPermission = isWorkspaceAdmin(ctx.workspaceRole);
      const { httpAccess } = input;
      if (httpAccess) {
        if (!hasAdminPermission && ctx.workspaceRole !== ROLES.write) {
          throw new TRPCError({ code: 'FORBIDDEN' });
        }
        if (id && !httpAccess.expectedUpdatedAt) {
          throw new TRPCError({
            code: 'BAD_REQUEST',
            message: 'Reload the Worker before changing HTTP access.',
          });
        }
      }
      let currentOwnerId: string | null = null;
      let currentModuleBindings: Array<{
        moduleId: string;
        moduleRevisionId: string;
        importAlias: string;
      }> = [];

      if (id) {
        const existingWorker = await prisma.functionWorker.findUnique({
          where: { id, workspaceId },
          select: {
            ownerId: true,
            moduleBindings: {
              select: {
                moduleId: true,
                moduleRevisionId: true,
                importAlias: true,
              },
            },
          },
        });

        if (!existingWorker) {
          throw new TRPCError({
            code: 'NOT_FOUND',
            message: 'Worker not found',
          });
        }

        currentOwnerId = existingWorker.ownerId;
        currentModuleBindings = existingWorker.moduleBindings ?? [];
      }
      assertCanEditWorker(ctx.workspaceRole, ctx.user.id, currentOwnerId);

      if (
        ownerId !== undefined &&
        ownerId !== (id ? currentOwnerId : ctx.user.id)
      ) {
        if (!hasAdminPermission) {
          throw new TRPCError({ code: 'FORBIDDEN' });
        }

        const ownerWorkspaceUser = await getWorkspaceUser(workspaceId, ownerId);
        if (!ownerWorkspaceUser) {
          throw new TRPCError({
            code: 'BAD_REQUEST',
            message: 'Worker owner must be a workspace member',
          });
        }
      }

      // Validate cron expression if provided
      if (enableCron && cronExpression) {
        try {
          const { Cron } = await import('croner');
          const cronJob = new Cron(cronExpression, { paused: true }); // Test cron expression validity

          // Check if interval is less than 1 minute
          const now = new Date();
          const nextRun = cronJob.nextRun(now);
          if (!nextRun) {
            throw new Error(
              `Invalid cron expression: ${cronExpression}. Unable to calculate next execution time`
            );
          }

          const secondRun = cronJob.nextRun(nextRun);
          if (!secondRun) {
            throw new Error(
              `Invalid cron expression: ${cronExpression}. Unable to calculate subsequent execution time`
            );
          }

          const intervalMs = secondRun.getTime() - nextRun.getTime();
          const intervalSeconds = intervalMs / 1000;

          if (intervalSeconds < 60) {
            throw new Error(
              `Cron expression interval is too frequent. Minimum interval is 1 minute, but got ${intervalSeconds} seconds`
            );
          }
        } catch (err) {
          if (err instanceof Error) {
            throw err;
          }
          throw new Error(`Invalid cron expression: ${cronExpression}`);
        }
      }

      const resolvedModuleBindings =
        moduleBindings ??
        (await resolveWorkerModuleBindingsFromCode(
          workspaceId,
          code,
          currentModuleBindings
        ));
      const nextModuleBindings =
        moduleBindings !== undefined ||
        currentModuleBindings.length > 0 ||
        resolvedModuleBindings.length > 0
          ? resolvedModuleBindings
          : undefined;

      if (nextModuleBindings !== undefined) {
        await validateWorkerModuleBindings(workspaceId, nextModuleBindings, {
          allowedArchivedBindings: currentModuleBindings,
        });
      }

      const worker = await workerCronManager.upsert({
        id,
        creatorId: id ? undefined : ctx.user.id,
        operatorId: ctx.user.id,
        ownerId: id ? ownerId : (ownerId ?? ctx.user.id),
        workspaceId,
        name,
        description,
        code,
        httpAccess,
        enableCron,
        cronExpression: cronExpression || null,
        environmentVariables,
        moduleBindings: nextModuleBindings,
      });

      await createAuditLog({
        workspaceId,
        relatedId: worker.id,
        relatedType: WorkspaceAuditLogType.FunctionWorker,
        content: `${
          id ? `Updated worker: ${name}` : `Created worker: ${name}`
        }${formatModuleBindingAudit(currentModuleBindings, nextModuleBindings)}${httpAccess ? ` (visibility: ${httpAccess.visibility})` : ''} by ${ctx.user?.username}(${ctx.user?.id})`,
      });

      return withEffectiveVisibility(worker);
    }),

  // Delete worker
  delete: workspaceAdminProcedure
    .meta(
      buildWorkerOpenapi({
        method: 'DELETE',
        path: '/{workerId}/delete',
        summary: 'Delete worker',
      })
    )
    .input(
      z.object({
        workerId: z.cuid2(),
      })
    )
    .output(FunctionWorkerModelSchema)
    .mutation(async ({ input, ctx }) => {
      const { workerId, workspaceId } = input;

      const worker = await prisma.functionWorker.findUnique({
        where: {
          id: workerId,
          workspaceId,
        },
      });

      if (!worker) {
        throw new Error('Worker not found');
      }

      const deletedWorker = await workerCronManager.delete(
        workspaceId,
        workerId
      );

      await createAuditLog({
        workspaceId,
        relatedId: workerId,
        content: `Deleted worker: ${worker.name} by ${ctx.user?.username}(${ctx.user?.id})`,
      });

      return withEffectiveVisibility(deletedWorker);
    }),

  // Toggle worker active status
  toggleActive: editWorkerProcedure
    .input(
      z.object({
        workerId: z.string().cuid2(),
        active: z.boolean(),
      })
    )
    .output(FunctionWorkerModelSchema)
    .mutation(async ({ input, ctx }) => {
      const { workerId, active, workspaceId } = input;

      const worker = await prisma.functionWorker.findUnique({
        where: { id: workerId, workspaceId },
        select: { ownerId: true },
      });

      if (!worker) {
        throw new Error('Worker not found');
      }

      assertCanEditWorker(ctx.workspaceRole, ctx.user.id, worker.ownerId);

      const updatedWorker = await workerCronManager.setActive(
        workspaceId,
        workerId,
        active
      );

      await createAuditLog({
        workspaceId,
        relatedId: workerId,
        relatedType: WorkspaceAuditLogType.FunctionWorker,
        content: `${active ? 'Activated' : 'Deactivated'} worker: ${updatedWorker.name} by ${ctx.user?.username}(${ctx.user?.id})`,
      });

      return withEffectiveVisibility(updatedWorker);
    }),

  // Execute worker
  execute: workspaceWriteProcedure
    .input(
      z.object({
        workerId: z.cuid2(),
        payload: z.record(z.string(), z.any()).optional(),
      })
    )
    .mutation(async ({ input, ctx }) => {
      requireDashboardSession(ctx, 'worker');
      const { workerId, workspaceId, payload } = input;

      requireWorkerEnabled();

      // Verify worker exists and belongs to workspace
      const worker = await prisma.functionWorker.findUnique({
        where: {
          id: workerId,
          workspaceId,
        },
      });

      if (!worker) {
        throw new Error('Worker not found');
      }

      if (!worker.active) {
        throw new TRPCError({
          code: 'FORBIDDEN',
          message: 'Worker is not active',
        });
      }

      const execution = await execStoredWorker(worker, payload, {
        type: 'manual',
      });

      await createAuditLog({
        workspaceId,
        relatedId: workerId,
        content: `Executed worker: ${worker.name} (Status: ${execution.status}) by ${ctx.user?.username}(${ctx.user?.id})`,
      });

      return execution;
    }),

  // Get worker execution history
  getExecutions: workspaceProcedure
    .input(
      z.object({
        workerId: z.cuid2(),
        page: z.number().min(1).default(1),
        pageSize: z.number().min(1).max(100).default(20),
      })
    )
    .query(async ({ input }) => {
      const { workerId, workspaceId, page, pageSize } = input;

      // Verify worker exists and belongs to workspace
      const worker = await prisma.functionWorker.findUnique({
        where: {
          id: workerId,
          workspaceId,
        },
      });

      if (!worker) {
        throw new Error('Worker not found');
      }

      const [executions, total] = await Promise.all([
        prisma.functionWorkerExecution.findMany({
          where: {
            workerId,
          },
          orderBy: {
            createdAt: 'desc',
          },
          skip: (page - 1) * pageSize,
          take: pageSize,
        }),
        prisma.functionWorkerExecution.count({
          where: {
            workerId,
          },
        }),
      ]);

      const totalPages = Math.ceil(total / pageSize);

      return {
        executions,
        pagination: {
          page,
          pageSize,
          total,
          totalPages,
        },
      };
    }),

  // Get execution statistics
  getExecutionStats: workspaceProcedure
    .input(
      z.object({
        workerId: z.cuid2(),
        days: z.number().min(1).max(90).default(7),
      })
    )
    .output(
      z.object({
        totalExecutions: z.number(),
        successExecutions: z.number(),
        failedExecutions: z.number(),
        avgDuration: z.number().nullable(),
        avgMemoryUsed: z.number().nullable(),
        avgCpuTime: z.number().nullable(),
      })
    )
    .query(async ({ input }) => {
      const { workerId, workspaceId, days } = input;

      // Verify worker exists and belongs to workspace
      const worker = await prisma.functionWorker.findUnique({
        where: {
          id: workerId,
          workspaceId,
        },
      });

      if (!worker) {
        throw new Error('Worker not found');
      }

      const since = new Date();
      since.setDate(since.getDate() - days);

      // Use single SQL query for all statistics
      const stats = await prisma.$queryRaw<
        Array<{
          totalExecutions: bigint;
          successExecutions: bigint;
          failedExecutions: bigint;
          avgDuration: number | null;
          avgMemoryUsed: number | null;
          avgCpuTime: number | null;
        }>
      >`
        SELECT
          COUNT(*)::int as "totalExecutions",
          COUNT(CASE WHEN status = 'Success' THEN 1 END)::int as "successExecutions",
          COUNT(CASE WHEN status = 'Failed' THEN 1 END)::int as "failedExecutions",
          AVG(duration) as "avgDuration",
          AVG("memoryUsed") as "avgMemoryUsed",
          AVG("cpuTime") as "avgCpuTime"
        FROM "FunctionWorkerExecution"
        WHERE "workerId" = ${workerId}
          AND "createdAt" >= ${since}
      `;

      const result = stats[0];

      return {
        totalExecutions: Number(result.totalExecutions),
        successExecutions: Number(result.successExecutions),
        failedExecutions: Number(result.failedExecutions),
        avgDuration: Number(result.avgDuration),
        avgMemoryUsed: Number(result.avgMemoryUsed),
        avgCpuTime: Number(result.avgCpuTime),
      };
    }),

  // Get execution trend for sparkline (last 24 hours, grouped by hour)
  getExecutionTrend: workspaceProcedure
    .input(
      z.object({
        workerId: z.cuid2(),
      })
    )
    .output(
      z.array(
        z.object({
          date: z.string(),
          value: z.number(),
        })
      )
    )
    .query(async ({ input }) => {
      const { workerId, workspaceId } = input;

      // Verify worker exists and belongs to workspace
      const worker = await prisma.functionWorker.findUnique({
        where: {
          id: workerId,
          workspaceId,
        },
      });

      if (!worker) {
        throw new Error('Worker not found');
      }

      // Calculate time range for last 24 hours
      const endDate = new Date();
      const startDate = new Date();
      startDate.setHours(startDate.getHours() - 24);

      // Query execution counts grouped by hour
      const trendData = await prisma.$queryRaw<
        Array<{
          hour: Date;
          count: bigint;
        }>
      >`
        SELECT
          DATE_TRUNC('hour', "createdAt") as hour,
          COUNT(*)::int as count
        FROM "FunctionWorkerExecution"
        WHERE "workerId" = ${workerId}
          AND "createdAt" >= ${startDate}
          AND "createdAt" <= ${endDate}
        GROUP BY DATE_TRUNC('hour', "createdAt")
        ORDER BY hour ASC
      `;

      // Convert to the format expected by frontend
      return trendData.map((item) => ({
        date: item.hour.toISOString(),
        value: Number(item.count),
      }));
    }),

  // Get hourly execution stats for charts (last 24 hours)
  getExecutionHourlyStats: workspaceProcedure
    .input(
      z.object({
        workerId: z.cuid2(),
      })
    )
    .output(
      z.array(
        z.object({
          date: z.string(),
          count: z.number(),
          successCount: z.number(),
          failedCount: z.number(),
          avgDuration: z.number(),
          p75Duration: z.number(),
          p90Duration: z.number(),
          p99Duration: z.number(),
          avgMemoryUsed: z.number(),
          p75MemoryUsed: z.number(),
          p90MemoryUsed: z.number(),
          p99MemoryUsed: z.number(),
          avgCpuTime: z.number(),
          p75CpuTime: z.number(),
          p90CpuTime: z.number(),
          p99CpuTime: z.number(),
        })
      )
    )
    .query(async ({ input }) => {
      const { workerId, workspaceId } = input;

      const worker = await prisma.functionWorker.findUnique({
        where: {
          id: workerId,
          workspaceId,
        },
      });

      if (!worker) {
        throw new Error('Worker not found');
      }

      const endDate = new Date();
      const startDate = new Date();
      startDate.setHours(startDate.getHours() - 24);

      const hourlyData = await prisma.$queryRaw<
        Array<{
          hour: Date;
          count: bigint;
          successCount: bigint;
          failedCount: bigint;
          avgDuration: number | null;
          p75Duration: number | null;
          p90Duration: number | null;
          p99Duration: number | null;
          avgMemoryUsed: number | null;
          p75MemoryUsed: number | null;
          p90MemoryUsed: number | null;
          p99MemoryUsed: number | null;
          avgCpuTime: number | null;
          p75CpuTime: number | null;
          p90CpuTime: number | null;
          p99CpuTime: number | null;
        }>
      >`
        SELECT
          DATE_TRUNC('hour', "createdAt") as hour,
          COUNT(*)::int as count,
          COUNT(CASE WHEN status = 'Success' THEN 1 END)::int as "successCount",
          COUNT(CASE WHEN status = 'Failed' THEN 1 END)::int as "failedCount",
          AVG(duration) as "avgDuration",
          PERCENTILE_CONT(0.75) WITHIN GROUP (ORDER BY duration) as "p75Duration",
          PERCENTILE_CONT(0.90) WITHIN GROUP (ORDER BY duration) as "p90Duration",
          PERCENTILE_CONT(0.99) WITHIN GROUP (ORDER BY duration) as "p99Duration",
          AVG("memoryUsed") as "avgMemoryUsed",
          PERCENTILE_CONT(0.75) WITHIN GROUP (ORDER BY "memoryUsed") as "p75MemoryUsed",
          PERCENTILE_CONT(0.90) WITHIN GROUP (ORDER BY "memoryUsed") as "p90MemoryUsed",
          PERCENTILE_CONT(0.99) WITHIN GROUP (ORDER BY "memoryUsed") as "p99MemoryUsed",
          AVG("cpuTime") as "avgCpuTime",
          PERCENTILE_CONT(0.75) WITHIN GROUP (ORDER BY "cpuTime") as "p75CpuTime",
          PERCENTILE_CONT(0.90) WITHIN GROUP (ORDER BY "cpuTime") as "p90CpuTime",
          PERCENTILE_CONT(0.99) WITHIN GROUP (ORDER BY "cpuTime") as "p99CpuTime"
        FROM "FunctionWorkerExecution"
        WHERE "workerId" = ${workerId}
          AND "createdAt" >= ${startDate}
          AND "createdAt" <= ${endDate}
        GROUP BY DATE_TRUNC('hour', "createdAt")
        ORDER BY hour ASC
      `;

      const toNum = (v: number | null) => Math.round(Number(v ?? 0));

      return hourlyData.map((item) => ({
        date: item.hour.toISOString(),
        count: Number(item.count),
        successCount: Number(item.successCount),
        failedCount: Number(item.failedCount),
        avgDuration: toNum(item.avgDuration),
        p75Duration: toNum(item.p75Duration),
        p90Duration: toNum(item.p90Duration),
        p99Duration: toNum(item.p99Duration),
        avgMemoryUsed: toNum(item.avgMemoryUsed),
        p75MemoryUsed: toNum(item.p75MemoryUsed),
        p90MemoryUsed: toNum(item.p90MemoryUsed),
        p99MemoryUsed: toNum(item.p99MemoryUsed),
        avgCpuTime: toNum(item.avgCpuTime),
        p75CpuTime: toNum(item.p75CpuTime),
        p90CpuTime: toNum(item.p90CpuTime),
        p99CpuTime: toNum(item.p99CpuTime),
      }));
    }),
  testCode: workspaceProcedure
    .input(workerTestInput)
    .mutation(async ({ input, ctx }) => {
      const { workspaceId, workerId } = input;
      const { user, workspaceRole } = ctx;
      const executionId = createId();
      const started = Date.now();
      let outcome = 'INTERNAL_SERVER_ERROR';
      try {
        requireDashboardSession(ctx, 'worker');
        requireWorkerEnabled();
        if (
          !isWorkspaceAdmin(workspaceRole) &&
          (!workerId ||
            (workspaceRole !== ROLES.write && workspaceRole !== ROLES.readOnly))
        ) {
          throw new TRPCError({ code: 'FORBIDDEN' });
        }

        const execution = await runWorkerTest(
          input,
          user.id,
          workspaceRole,
          executionId,
          started
        );
        outcome = execution.status;
        return execution;
      } catch (error) {
        if (error instanceof TRPCError) outcome = error.code;
        throw error;
      } finally {
        await createAuditLog({
          workspaceId,
          relatedType: WorkspaceAuditLogType.FunctionWorker,
          relatedId: workerId ?? executionId,
          content: `worker.testCode ${JSON.stringify({
            actorId: user.id,
            authMethod: user.authMethod,
            apiKeyId: user.apiKeyId,
            ip: getRateLimitIp(ctx.req),
            executionId,
            workerId,
            outcome,
            durationMs: Date.now() - started,
          })}`,
        });
      }
    }),

  rollbackToRevision: editWorkerProcedure
    .input(
      z.object({
        workerId: z.string().cuid2(),
        revisionId: z.string().cuid2(),
      })
    )
    .output(FunctionWorkerModelSchema)
    .mutation(async ({ input, ctx }) => {
      const { workerId, revisionId, workspaceId } = input;

      const worker = await prisma.functionWorker.findUnique({
        where: {
          id: workerId,
          workspaceId,
        },
      });

      if (!worker) {
        throw new Error('Worker not found');
      }

      assertCanEditWorker(ctx.workspaceRole, ctx.user.id, worker.ownerId);

      const revision = await prisma.functionWorkerRevision.findUnique({
        where: {
          id: revisionId,
          workerId,
        },
        include: { moduleBindings: true },
      });

      if (!revision) {
        throw new Error('Revision not found');
      }

      const moduleBindings = revision.moduleBindings.map((binding) => ({
        moduleId: binding.moduleId,
        moduleRevisionId: binding.moduleRevisionId,
        importAlias: binding.importAlias,
      }));
      await validateWorkerModuleBindings(workspaceId, moduleBindings, {
        allowArchived: true,
      });

      const updatedWorker = await workerCronManager.upsert({
        id: workerId,
        operatorId: ctx.user.id,
        workspaceId,
        name: worker.name,
        description: worker.description ?? undefined,
        code: revision.code,
        enableCron: worker.enableCron,
        cronExpression: worker.cronExpression,
        moduleBindings,
      });

      await createAuditLog({
        workspaceId,
        relatedId: workerId,
        relatedType: WorkspaceAuditLogType.FunctionWorker,
        content: `Rolled back worker: ${worker.name} to revision #${revision.revision} by ${ctx.user?.username}(${ctx.user?.id})`,
      });

      return withEffectiveVisibility(updatedWorker);
    }),

  getRevisions: workspaceProcedure
    .meta(
      buildWorkerOpenapi({
        method: 'GET',
        path: '/{workerId}/revisions',
        summary: 'Get worker revisions',
      })
    )
    .input(
      z.object({
        workerId: z.string().cuid2(),
      })
    )
    .output(z.array(FunctionWorkerRevisionWithOperatorSchema))
    .query(async ({ input }) => {
      const { workerId, workspaceId } = input;

      const worker = await prisma.functionWorker.findUnique({
        where: {
          id: workerId,
          workspaceId,
        },
      });

      if (!worker) {
        throw new Error('Worker not found');
      }

      const revisions = await prisma.functionWorkerRevision.findMany({
        where: {
          workerId,
        },
        include: {
          operator: { select: functionWorkerUserSelect },
        },
        orderBy: {
          revision: 'desc',
        },
      });

      return revisions;
    }),

  getModuleBindings: workspaceProcedure
    .input(z.object({ workerId: z.cuid2() }))
    .query(async ({ input }) => {
      const worker = await prisma.functionWorker.findUnique({
        where: { id: input.workerId, workspaceId: input.workspaceId },
        select: { id: true },
      });
      if (!worker) {
        throw new TRPCError({ code: 'NOT_FOUND', message: 'Worker not found' });
      }

      const bindings = await prisma.functionWorkerModuleBinding.findMany({
        where: { workerId: input.workerId },
        include: {
          module: {
            select: {
              name: true,
              archivedAt: true,
              latestRevision: true,
            },
          },
          moduleRevision: {
            select: { revision: true, declarationCode: true },
          },
        },
        orderBy: { importAlias: 'asc' },
      });
      return bindings.map((binding) => ({
        id: binding.id,
        moduleId: binding.moduleId,
        moduleRevisionId: binding.moduleRevisionId,
        importAlias: binding.importAlias,
        name: binding.module.name,
        archivedAt: binding.module.archivedAt,
        latestRevision: binding.module.latestRevision,
        revision: binding.moduleRevision.revision,
        declarationCode: binding.moduleRevision.declarationCode,
        typeDeclaration: wrapSharedModuleDeclaration(
          binding.importAlias,
          binding.moduleRevision.declarationCode
        ),
      }));
    }),
});

async function runWorkerTest(
  input: z.infer<typeof workerTestInput> & { workspaceId: string },
  userId: string,
  role: string | null,
  executionId: string,
  started: number
) {
  const { workspaceId, workerId, code, moduleBindings, environmentVariables } =
    input;
  const admin = isWorkspaceAdmin(role);
  let currentBindings: WorkerModuleBindingInput[] = [];
  if (workerId) {
    const worker = await prisma.functionWorker.findUnique({
      where: { id: workerId, workspaceId },
      select: {
        ownerId: true,
        code: !admin,
        environmentVariables: !admin && {
          where: { type: 'Secret' },
          select: { id: true },
          take: 1,
        },
        moduleBindings: {
          select: { moduleId: true, moduleRevisionId: true, importAlias: true },
        },
      },
    });
    if (!worker) {
      throw new TRPCError({ code: 'NOT_FOUND', message: 'Worker not found' });
    }
    currentBindings = worker.moduleBindings;
    // A saved ID alone does not make submitted code or imports a saved revision.
    if (
      !admin &&
      ((worker.ownerId !== userId && role !== ROLES.write) ||
        worker.code !== code ||
        (moduleBindings !== undefined &&
          (moduleBindings.length !== currentBindings.length ||
            !currentBindings.every((saved) =>
              moduleBindings.some((binding) => isEqual(binding, saved))
            ))) ||
        worker.environmentVariables.length > 0 ||
        environmentVariables?.some((variable) => variable.type === 'Secret'))
    ) {
      throw new TRPCError({ code: 'FORBIDDEN' });
    }
  }

  const { environment, secretValues } = await resolveWorkerTestEnvironment(
    workerId,
    admin ? environmentVariables : undefined
  );
  if (
    !admin &&
    environmentVariables &&
    (environmentVariables.length !== Object.keys(environment).length ||
      environmentVariables.some(({ key, value }) => environment[key] !== value))
  ) {
    throw new TRPCError({ code: 'FORBIDDEN' });
  }
  // Only authorized tests can consume the workspace's shared execution budget.
  const release = await acquireWorkerTest(userId, workspaceId, executionId);
  try {
    const bindings = admin
      ? (moduleBindings ??
        (await resolveWorkerModuleBindingsFromCode(
          workspaceId,
          code,
          currentBindings
        )))
      : currentBindings;
    if (bindings.length) {
      await validateWorkerModuleBindings(workspaceId, bindings, {
        allowedArchivedBindings: currentBindings,
      });
    }
    const modules = bindings.length
      ? await loadModuleArtifactsForBindings(bindings)
      : [];
    return await execWorker(code, {
      scope: { kind: 'test', workspaceId, executionId },
      requestPayload: input.payload,
      context: { type: 'test' },
      testStartedAt: started,
      environment,
      secretValues,
      modules,
    });
  } finally {
    await release();
  }
}

function requireWorkerEnabled() {
  if (!env.enableFunctionWorker) {
    throw new TRPCError({
      code: 'FORBIDDEN',
      message: 'Function worker is not enabled',
    });
  }
}

function isWorkspaceAdmin(role?: string | null): boolean {
  return role === ROLES.owner || role === ROLES.admin;
}

function formatModuleBindingAudit(
  currentBindings: Array<{
    moduleId: string;
    moduleRevisionId: string;
    importAlias: string;
  }>,
  nextBindings:
    | Array<{
        moduleId: string;
        moduleRevisionId: string;
        importAlias: string;
      }>
    | undefined
) {
  if (nextBindings === undefined) {
    return '';
  }

  const currentByModuleId = new Map(
    currentBindings.map((binding) => [binding.moduleId, binding])
  );
  const nextByModuleId = new Map(
    nextBindings.map((binding) => [binding.moduleId, binding])
  );
  const changes: string[] = [];

  for (const binding of nextBindings) {
    const current = currentByModuleId.get(binding.moduleId);
    if (!current) {
      changes.push(`bound ${binding.importAlias}@${binding.moduleRevisionId}`);
    } else if (current.moduleRevisionId !== binding.moduleRevisionId) {
      changes.push(
        `upgraded ${binding.importAlias} ${current.moduleRevisionId}->${binding.moduleRevisionId}`
      );
    }
  }
  for (const binding of currentBindings) {
    if (!nextByModuleId.has(binding.moduleId)) {
      changes.push(
        `unbound ${binding.importAlias}@${binding.moduleRevisionId}`
      );
    }
  }

  return changes.length > 0 ? `; modules: ${changes.join(', ')}` : '';
}

function assertCanEditWorker(
  role: string | null,
  userId: string,
  ownerId: string | null
) {
  if (ownerId !== userId && role !== ROLES.write && !isWorkspaceAdmin(role)) {
    throw new TRPCError({ code: 'FORBIDDEN' });
  }
}

function buildWorkerOpenapi(meta: OpenApiMetaInfo): OpenApiMeta {
  return {
    openapi: {
      tags: [OPENAPI_TAG.WORKER],
      protect: true,
      ...meta,
      path: `/workspace/{workspaceId}/worker${meta.path}`,
    },
  };
}
