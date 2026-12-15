import {
  OpenApiMetaInfo,
  protectProedure,
  publicProcedure,
  router,
  workspaceAdminProcedure,
  workspaceOwnerProcedure,
  workspaceProcedure,
} from '../trpc.js';
import { TRPCError } from '@trpc/server';
import { z } from 'zod';
import { prisma } from '../../model/_client.js';
import {
  userInfoSchema,
  workspaceDashboardLayoutSchema,
  workspaceSchema,
} from '../../model/_schema/index.js';
import { Prisma } from '@prisma/client';
import { OPENAPI_TAG } from '../../utils/const.js';
import { OpenApiMeta } from 'trpc-to-openapi';
import { getServerCount } from '../../model/serverStatus.js';
import {
  ROLES,
  hasWriteLevelApiKeyRole,
  resolveScopedWorkspaceRole,
  type ApiKeyAuthScope,
} from '@tianji/shared';
import { createUserSelect, joinWorkspace } from '../../model/user.js';
import { WorkspacesOnUsersModelSchema } from '../../prisma/zod/workspacesonusers.js';
import { monitorManager } from '../../model/monitor/index.js';
import { get, merge } from 'lodash-es';
import { promWorkspaceCounter } from '../../utils/prometheus/client.js';
import {
  clearWorkspaceSettingsCache,
  getWorkspaceServiceCount,
} from '../../model/workspace.js';
import {
  createAuditLog,
  createWorkspaceMutationAuditLog,
} from '../../model/auditLog.js';
import {
  acceptInvitation,
  createWorkspaceInvitation,
  sendInvitationEmail,
} from '../../model/invitation.js';
import { workspaceConfigRouter } from './workspaceConfig.js';
import Cron from 'croner';
import { checkWorkspaceUsageAndUpdateStatus } from '../../model/billing/workspace.js';
import { workspaceEventBus } from '../../ws/shared.js';

function assertCanMutateUserWorkspaces(user: ApiKeyAuthScope) {
  if (user.apiKeyWorkspaceId != null) {
    throw new TRPCError({
      code: 'FORBIDDEN',
      message:
        'Workspace-scoped API keys cannot perform account-level workspace mutations',
    });
  }

  if (!hasWriteLevelApiKeyRole(user)) {
    throw new TRPCError({
      code: 'FORBIDDEN',
      message: 'API key does not have write permission',
    });
  }
}

export const workspaceRouter = router({
  create: protectProedure
    .meta(
      buildWorkspaceOpenapi({
        method: 'POST',
        path: '/create',
        summary: 'Create workspace',
      })
    )
    .input(
      z.object({
        name: z.string().max(60).min(4),
      })
    )
    .output(userInfoSchema)
    .mutation(async ({ input, ctx }) => {
      assertCanMutateUserWorkspaces(ctx.user);

      const { name } = input;
      const userId = ctx.user.id;

      const existed = await prisma.workspace.findFirst({
        where: {
          name,
        },
      });

      if (existed) {
        throw new Error('This workspace has been existed');
      }

      const userInfo = await prisma.$transaction(async (p) => {
        const newWorkspace = await p.workspace.create({
          data: {
            name,
          },
        });

        promWorkspaceCounter.inc();

        return await p.user.update({
          data: {
            currentWorkspaceId: newWorkspace.id,
            workspaces: {
              create: {
                workspaceId: newWorkspace.id,
                role: ROLES.owner,
              },
            },
          },
          where: {
            id: userId,
          },
          select: createUserSelect,
        });
      });

      if (userInfo.currentWorkspaceId) {
        await createWorkspaceMutationAuditLog({
          workspaceId: userInfo.currentWorkspaceId,
          path: 'workspace.create',
          input,
          actor: ctx.user,
          relatedId: userInfo.currentWorkspaceId,
          relatedType: 'Workspace',
        });
      }

      return userInfo;
    }),
  switch: protectProedure
    .meta(
      buildWorkspaceOpenapi({
        method: 'POST',
        path: '/switch',
        summary: 'Switch workspace',
      })
    )
    .input(
      z.object({
        workspaceId: z.string(),
      })
    )
    .output(userInfoSchema)
    .mutation(async ({ input, ctx }) => {
      assertCanMutateUserWorkspaces(ctx.user);

      const userId = ctx.user.id;
      const { workspaceId } = input;

      const targetWorkspace = await prisma.workspace.findFirst({
        where: {
          id: workspaceId,
          users: {
            some: {
              userId, // make sure is member of this workspace
            },
          },
        },
      });

      if (!targetWorkspace) {
        throw new Error('Target Workspace not found!');
      }

      const userInfo = await prisma.user.update({
        where: {
          id: userId,
        },
        data: {
          currentWorkspaceId: targetWorkspace.id,
        },
        select: createUserSelect,
      });

      await createWorkspaceMutationAuditLog({
        workspaceId,
        path: 'workspace.switch',
        input: { currentWorkspaceId: workspaceId },
        actor: ctx.user,
        relatedId: userId,
        relatedType: 'User',
      });

      return userInfo;
    }),
  rename: workspaceOwnerProcedure
    .meta(
      buildWorkspaceOpenapi({
        method: 'PATCH',
        path: '/rename',
        summary: 'Rename workspace',
      })
    )
    .input(
      z.object({
        name: z.string().max(60).min(4),
      })
    )
    .output(workspaceSchema)
    .mutation(async ({ input }) => {
      const { workspaceId, name } = input;

      const workspace = await prisma.workspace.update({
        where: {
          id: workspaceId,
        },
        data: {
          name,
        },
      });

      return workspace;
    }),
  delete: workspaceOwnerProcedure
    .meta(
      buildWorkspaceOpenapi({
        method: 'DELETE',
        path: '/{workspaceId}/del',
        summary: 'Delete workspace',
      })
    )
    .input(
      z.object({
        workspaceId: z.string(),
      })
    )
    .output(z.void())
    .mutation(async ({ input, ctx }) => {
      const { workspaceId } = input;
      const userId = ctx.user.id;

      const monitors = await prisma.monitor.findMany({
        where: {
          workspaceId,
        },
        select: {
          id: true,
        },
      });

      await Promise.all(
        monitors.map((m) => monitorManager.delete(workspaceId, m.id))
      );

      await prisma.$transaction([
        prisma.workspaceAuditLog.create({
          data: {
            workspaceId,
            relatedId: workspaceId,
            relatedType: 'Workspace',
            content: `Workspace deleted by ${String(ctx.user.username)}(${userId})`,
          },
        }),
        prisma.workspace.delete({
          where: {
            id: workspaceId,
            users: {
              some: {
                userId,
                role: ROLES.owner,
              },
            },
          },
        }),
      ]);
    }),
  members: workspaceProcedure
    .meta(
      buildWorkspaceOpenapi({
        method: 'GET',
        path: '/{workspaceId}/members',
        summary: 'Get members',
      })
    )
    .output(
      z.array(
        WorkspacesOnUsersModelSchema.merge(
          z.object({
            user: z.object({
              username: z.string(),
              nickname: z.string().nullable(),
              avatar: z.string().nullable(),
              email: z.string().nullable(),
              emailVerified: z.date().nullable(),
            }),
          })
        )
      )
    )
    .query(async ({ input }) => {
      const { workspaceId } = input;

      const list = await prisma.workspacesOnUsers.findMany({
        where: {
          workspaceId,
        },
        include: {
          user: {
            select: {
              username: true,
              nickname: true,
              avatar: true,
              email: true,
              emailVerified: true,
            },
          },
        },
      });

      return list;
    }),
  updateSettings: workspaceAdminProcedure
    .meta(
      buildWorkspaceOpenapi({
        method: 'POST',
        path: '/{workspaceId}/updateSettings',
        summary: 'Update settings',
      })
    )
    .input(
      z.object({
        settings: z.object({}).passthrough(),
      })
    )
    .output(workspaceSchema)
    .mutation(async ({ input }) => {
      const { workspaceId, settings } = input;

      const prev = await prisma.workspace.findUniqueOrThrow({
        where: {
          id: workspaceId,
        },
        select: {
          settings: true,
        },
      });

      const res = await prisma.workspace.update({
        where: {
          id: workspaceId,
        },
        data: {
          settings: merge({}, prev.settings, settings),
        },
      });

      if (
        'timezone' in settings &&
        get(prev, ['settings', 'timezone']) !== settings.timezone
      ) {
        // should be restart all monitor
        await monitorManager.restartWithWorkspaceId(workspaceId);
      }

      clearWorkspaceSettingsCache(workspaceId);

      return res;
    }),
  invite: workspaceAdminProcedure
    .meta(
      buildWorkspaceOpenapi({
        method: 'POST',
        path: '/{workspaceId}/invite',
        summary: 'Invite member',
      })
    )
    .input(
      z.object({
        emailOrId: z.string().trim().min(1),
        role: z
          .enum([ROLES.admin, ROLES.write, ROLES.readOnly])
          .default(ROLES.readOnly),
      })
    )
    .output(z.void())
    .mutation(async ({ ctx, input }) => {
      const { emailOrId, workspaceId } = input;
      const userId = ctx.user.id;

      if (input.role === ROLES.admin) {
        // Need to check if the user is the owner of the workspace
        const userWorkspace = await prisma.workspacesOnUsers.findUnique({
          where: {
            userId_workspaceId: {
              userId: userId,
              workspaceId: input.workspaceId,
            },
          },
        });

        const effectiveRole = resolveScopedWorkspaceRole(
          input.workspaceId,
          userWorkspace?.role,
          ctx.user
        );

        if (effectiveRole !== ROLES.owner) {
          throw new TRPCError({
            code: 'FORBIDDEN',
            message:
              'You do not have permission to invite members to this workspace',
          });
        }
      }

      const targetUser = await prisma.user.findFirst({
        where: {
          OR: [
            {
              email: emailOrId,
            },
            {
              id: emailOrId,
            },
          ],
        },
      });

      if (targetUser) {
        const existingMember = await prisma.workspacesOnUsers.findUnique({
          where: {
            userId_workspaceId: {
              userId: targetUser.id,
              workspaceId,
            },
          },
        });

        if (existingMember) {
          throw new TRPCError({
            code: 'CONFLICT',
            message: 'This user is already a member of this workspace',
          });
        }

        // if user exist
        await joinWorkspace(targetUser.id, workspaceId, input.role);
      } else if (emailOrId.includes('@')) {
        // user not exist, and is email invite user with send email
        const invitation = await createWorkspaceInvitation(
          input.workspaceId,
          userId,
          emailOrId,
          input.role
        );

        const baseUrl = `${ctx.req.protocol}://${ctx.req.get('host')}`;
        await sendInvitationEmail(invitation.id, baseUrl);
      } else {
        throw new Error('Target user not existed');
      }
    }),
  // Accept invitation
  acceptInvitation: protectProedure
    .input(z.object({ token: z.string() }))
    .mutation(async ({ ctx, input }) => {
      assertCanMutateUserWorkspaces(ctx.user);

      const result = await acceptInvitation(input.token, ctx.user.id);

      await createWorkspaceMutationAuditLog({
        workspaceId: result.workspaceId,
        path: 'workspace.acceptInvitation',
        input: { role: result.role },
        actor: ctx.user,
        relatedId: ctx.user.id,
        relatedType: 'User',
      });

      return result;
    }),

  // Get invitation info (no login required)
  getInvitationInfo: publicProcedure
    .input(z.object({ token: z.string() }))
    .query(async ({ ctx, input }) => {
      const invitation = await prisma.workspaceInvitation.findUnique({
        where: {
          token: input.token,
        },
        select: {
          email: true,
          expiresAt: true,
          status: true,
          workspace: {
            select: {
              name: true,
            },
          },
          inviter: {
            select: {
              username: true,
              nickname: true,
            },
          },
        },
      });

      if (!invitation) {
        throw new Error('Invitation does not exist');
      }

      if (invitation.status !== 'pending') {
        throw new Error('Invitation has been processed');
      }

      if (invitation.expiresAt < new Date()) {
        throw new Error('Invitation has expired');
      }

      return {
        email: invitation.email,
        workspace: invitation.workspace.name,
        inviter: invitation.inviter.nickname || invitation.inviter.username,
        expiresAt: invitation.expiresAt,
      };
    }),
  kick: workspaceOwnerProcedure
    .meta(
      buildWorkspaceOpenapi({
        method: 'DELETE',
        path: '/{workspaceId}/kick',
        summary: 'Remove workspace member',
        description: 'A workspace owner can remove a member who is not an owner.',
      })
    )
    .input(
      z.object({
        targetUserId: z.string(),
      })
    )
    .output(z.object({ userId: z.string() }))
    .mutation(async ({ input, ctx }) => {
      const { targetUserId, workspaceId } = input;

      if (targetUserId === ctx.user.id) {
        throw new TRPCError({
          code: 'FORBIDDEN',
          message: 'You cannot remove yourself from the workspace',
        });
      }

      await prisma.$transaction(async (tx) => {
        const { count } = await tx.workspacesOnUsers.deleteMany({
          where: {
            workspaceId,
            userId: targetUserId,
            role: { not: ROLES.owner },
          },
        });

        if (count === 0) {
          const member = await tx.workspacesOnUsers.findUnique({
            where: { userId_workspaceId: { userId: targetUserId, workspaceId } },
            select: { role: true },
          });
          if (member?.role === ROLES.owner) {
            throw new TRPCError({
              code: 'FORBIDDEN',
              message: 'Cannot remove a workspace owner',
            });
          }
          throw new TRPCError({ code: 'NOT_FOUND', message: 'Member not found' });
        }

        await tx.user.updateMany({
          where: { id: targetUserId, currentWorkspaceId: workspaceId },
          data: { currentWorkspaceId: null },
        });
        await tx.workspaceAuditLog.create({
          data: {
            workspaceId,
            relatedId: targetUserId,
            relatedType: 'User',
            content: `Member(${targetUserId}) kicked by ${String(ctx.user.username)}(${ctx.user.id})`,
          },
        });
      });

      workspaceEventBus.emit('memberRemoved', workspaceId, targetUserId);
      return { userId: targetUserId };
    }),

  updateMemberRole: workspaceOwnerProcedure
    .meta(
      buildWorkspaceOpenapi({
        method: 'PATCH',
        path: '/{workspaceId}/updateMemberRole',
        summary: 'Update member role',
        description: 'Update workspace member role',
      })
    )
    .input(
      z.object({
        userId: z.string(),
        role: z.nativeEnum(ROLES),
      })
    )
    .output(z.void())
    .mutation(async ({ input, ctx }) => {
      const { userId, workspaceId, role } = input;

      const member = await prisma.workspacesOnUsers.findUnique({
        where: {
          userId_workspaceId: {
            userId,
            workspaceId,
          },
        },
      });

      if (!member) {
        throw new Error('Member not found');
      }

      if (member.role === ROLES.owner) {
        throw new Error("Cannot change owner's role");
      }

      await prisma.workspacesOnUsers.update({
        where: {
          userId_workspaceId: {
            userId,
            workspaceId,
          },
        },
        data: {
          role,
        },
      });

      await createAuditLog({
        workspaceId,
        relatedId: userId,
        relatedType: 'User',
        content: `Member(${userId}) role changed to ${role} by ${String(ctx.user.username)}(${ctx.user.id})`,
      });
    }),
  getUserWorkspaceRole: workspaceProcedure
    .input(
      z.object({
        userId: z.string(),
      })
    )
    .output(z.string().nullable())
    .query(async ({ input }) => {
      const { userId, workspaceId } = input;

      const relation = await prisma.workspacesOnUsers.findUnique({
        where: {
          userId_workspaceId: {
            workspaceId,
            userId,
          },
        },
      });

      return relation?.role ?? null;
    }),
  getServiceCount: workspaceProcedure
    .meta(
      buildWorkspaceOpenapi({
        method: 'GET',
        path: '/{workspaceId}/getServiceCount',
        summary: 'Get service count',
      })
    )
    .output(
      z.object({
        website: z.number(),
        application: z.number(),
        monitor: z.number(),
        server: z.number(),
        telemetry: z.number(),
        page: z.number(),
        survey: z.number(),
        feed: z.number(),
        shortLink: z.number(),
        aiGateway: z.number(),
        aiRouter: z.number(),
        functionWorker: z.number(),
      })
    )
    .query(async ({ input }) => {
      const { workspaceId } = input;

      const [serviceCount, server] = await Promise.all([
        getWorkspaceServiceCount(workspaceId),
        getServerCount(workspaceId),
      ]);

      const {
        website,
        application,
        monitor,
        telemetry,
        page,
        survey,
        feed,
        shortLink,
        aiGateway,
        aiRouter,
        functionWorker,
      } = serviceCount;

      return {
        website,
        application,
        monitor,
        server,
        telemetry,
        page,
        survey,
        feed,
        shortLink,
        aiGateway,
        aiRouter,
        functionWorker,
      };
    }),
  /**
   * @deprecated
   */
  updateDashboardOrder: workspaceOwnerProcedure
    .input(
      z.object({
        dashboardOrder: z.array(z.string()),
      })
    )
    .mutation(async ({ input }) => {
      const { workspaceId, dashboardOrder } = input;

      await prisma.workspace.update({
        where: {
          id: workspaceId,
        },
        data: {
          dashboardOrder,
        },
      });
    }),
  /**
   * @deprecated
   */
  saveDashboardLayout: workspaceOwnerProcedure
    .input(
      z.object({
        dashboardLayout: workspaceDashboardLayoutSchema.nullable(),
      })
    )
    .mutation(async ({ input }) => {
      const { workspaceId, dashboardLayout } = input;

      await prisma.workspace.update({
        where: {
          id: workspaceId,
        },
        data: {
          dashboardLayout: dashboardLayout ?? Prisma.DbNull,
        },
      });
    }),
  previewCron: workspaceProcedure
    .input(
      z.object({
        cronExpression: z.string(),
        count: z.number().default(5),
      })
    )
    .output(
      z.object({
        nextRuns: z.string().array(),
      })
    )
    .mutation(async ({ input, ctx }) => {
      const { workspaceId, cronExpression, count } = input;

      const workspace = await prisma.workspace.findUniqueOrThrow({
        where: {
          id: workspaceId,
        },
      });

      const timezone =
        get(workspace, ['settings', 'timezone']) || ctx.timezone || 'utc';

      const cron = new Cron(cronExpression, {
        timezone,
        paused: true,
      });

      return {
        nextRuns: cron.nextRuns(count).map((run) => run.toISOString()),
      };
    }),

  recheckPauseStatus: workspaceOwnerProcedure
    .meta(
      buildWorkspaceOpenapi({
        method: 'POST',
        path: '/{workspaceId}/recheckPauseStatus',
        summary: 'Recheck workspace pause status',
        description: 'Manually trigger workspace pause status check based on usage limits',
      })
    )
    .output(z.void())
    .mutation(async ({ input }) => {
      const { workspaceId } = input;

      await checkWorkspaceUsageAndUpdateStatus(workspaceId);
    }),

  config: workspaceConfigRouter,
});

function buildWorkspaceOpenapi(meta: OpenApiMetaInfo): OpenApiMeta {
  return {
    openapi: {
      tags: [OPENAPI_TAG.WORKSPACE],
      protect: true,
      ...meta,
      path: `/workspace${meta.path}`,
    },
  };
}
