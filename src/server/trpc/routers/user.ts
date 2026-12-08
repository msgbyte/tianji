import { protectProedure, publicProcedure, router } from '../trpc.js';
import { z } from 'zod';
import {
  assertUserCanAssignApiKeyScope,
  authUser,
  authUserWithToken,
  changeUserPassword,
  createAdminUser,
  createUser,
  generateUserApiKey,
  getUserCount,
  getUserInfo,
} from '../../model/user.js';
import { jwtSign } from '../../middleware/auth.js';
import { TRPCError } from '@trpc/server';
import { env } from '../../utils/env.js';
import { userInfoSchema } from '../../model/_schema/index.js';
import { OPENAPI_TAG } from '../../utils/const.js';
import { prisma } from '../../model/_client.js';
import { UserApiKeyModelSchema } from '../../prisma/zod/userapikey.js';
import {
  createAuditLog,
  createWorkspaceMutationAuditLog,
} from '../../model/auditLog.js';
import {
  ROLES,
  isScopedApiKey,
  isValidWorkspaceRole,
  resolveEffectiveWorkspaceRole,
  type ApiKeyAuthScope,
} from '@tianji/shared';

function assertNotScopedApiKey(user: ApiKeyAuthScope) {
  if (isScopedApiKey(user)) {
    throw new TRPCError({
      code: 'FORBIDDEN',
      message: 'Scoped API keys cannot manage account credentials or API keys',
    });
  }
}

export const userRouter = router({
  login: publicProcedure
    .meta({
      openapi: {
        method: 'POST',
        path: '/login',
        tags: [OPENAPI_TAG.USER],
        summary: 'User login',
      },
    })
    .input(
      z.object({
        username: z.string(),
        password: z.string(),
      })
    )
    .output(
      z.object({
        info: userInfoSchema,
        token: z.string(),
      })
    )
    .mutation(async ({ input }) => {
      const { username, password } = input;
      const user = await authUser(username, password);

      const token = jwtSign(user);

      if (user.currentWorkspaceId) {
        await createAuditLog({
          workspaceId: user.currentWorkspaceId,
          relatedId: user.id,
          relatedType: 'User',
          content: `User login: ${username}`,
        });
      }

      return { info: user, token };
    }),
  loginWithToken: publicProcedure
    .meta({
      openapi: {
        method: 'POST',
        path: '/loginWithToken',
        tags: [OPENAPI_TAG.USER],
        summary: 'Login with token',
      },
    })
    .input(
      z.object({
        token: z.string(),
      })
    )
    .output(
      z.object({
        info: userInfoSchema,
        token: z.string(),
      })
    )
    .mutation(async ({ input }) => {
      const { token } = input;

      if (!token) {
        throw new Error('Cannot get token');
      }

      try {
        const user = await authUserWithToken(token);

        const newToken = jwtSign(user);

        if (user.currentWorkspaceId) {
          await createAuditLog({
            workspaceId: user.currentWorkspaceId,
            relatedId: user.id,
            relatedType: 'User',
            content: `User login with token: ${user.username}`,
          });
        }

        return { info: user, token: newToken };
      } catch (err) {
        throw new TRPCError({ code: 'FORBIDDEN', message: 'Invalid token' });
      }
    }),
  register: publicProcedure
    .meta({
      openapi: {
        enabled: env.allowRegister,
        method: 'POST',
        path: '/register',
        tags: [OPENAPI_TAG.USER],
        summary: 'Register user',
      },
    })
    .input(
      z.object({
        username: z.string(),
        password: z.string(),
      })
    )
    .output(
      z.object({
        info: userInfoSchema,
        token: z.string(),
      })
    )
    .mutation(async ({ input }) => {
      if (!env.allowRegister) {
        throw new TRPCError({
          code: 'FORBIDDEN',
          message: 'Not allow register',
        });
      }

      const { username, password } = input;

      const userCount = await getUserCount();
      const user =
        userCount === 0
          ? await createAdminUser(username, password)
          : await createUser(username, password);
      const token = jwtSign(user);

      if (user.currentWorkspaceId) {
        await createWorkspaceMutationAuditLog({
          workspaceId: user.currentWorkspaceId,
          path: 'user.register',
          input: { username },
          actor: user,
          relatedId: user.id,
          relatedType: 'User',
        });
      }

      return { info: user, token };
    }),
  changePassword: protectProedure
    .input(
      z.object({
        oldPassword: z.string(),
        newPassword: z.string(),
      })
    )
    .mutation(async ({ input, ctx }) => {
      assertNotScopedApiKey(ctx.user);

      const userId = ctx.user.id;
      const { oldPassword, newPassword } = input;

      const result = await changeUserPassword(userId, oldPassword, newPassword);

      const user = await prisma.user.findUnique({
        where: { id: userId },
        select: { currentWorkspaceId: true, username: true },
      });
      if (user?.currentWorkspaceId) {
        await createAuditLog({
          workspaceId: user.currentWorkspaceId,
          relatedId: userId,
          relatedType: 'User',
          content: `User changed password: ${user.username}`,
        });
      }

      return result;
    }),
  info: protectProedure
    .input(z.void())
    .output(userInfoSchema.nullable())
    .query(async ({ ctx }) => {
      if (
        ctx.user.apiKeyRole != null &&
        !isValidWorkspaceRole(ctx.user.apiKeyRole)
      ) {
        throw new TRPCError({
          code: 'FORBIDDEN',
          message: 'Invalid API key permission',
        });
      }

      const info = await getUserInfo(ctx.user.id);
      if (
        !info ||
        (!ctx.user.apiKeyWorkspaceId && ctx.user.apiKeyRole == null)
      ) {
        return info;
      }

      const filteredWorkspaces = ctx.user.apiKeyWorkspaceId
        ? info.workspaces.filter(
            (item) => item.workspace.id === ctx.user.apiKeyWorkspaceId
          )
        : info.workspaces;

      const scopedWorkspaces = filteredWorkspaces.flatMap((item) => {
        const effectiveRole = resolveEffectiveWorkspaceRole(
          item.role,
          ctx.user.apiKeyRole
        );
        if (!effectiveRole) {
          return [];
        }

        return [
          {
            ...item,
            role: effectiveRole,
          },
        ];
      });

      return {
        ...info,
        currentWorkspaceId: ctx.user.apiKeyWorkspaceId
          ? scopedWorkspaces.length > 0
            ? ctx.user.apiKeyWorkspaceId
            : null
          : info.currentWorkspaceId,
        workspaces: scopedWorkspaces,
      };
    }),
  allApiKeys: protectProedure
    .input(z.void())
    .output(UserApiKeyModelSchema.array())
    .query(async ({ ctx }) => {
      assertNotScopedApiKey(ctx.user);

      return prisma.userApiKey.findMany({
        where: {
          userId: ctx.user.id,
        },
        orderBy: {
          createdAt: 'desc',
        },
      });
    }),
  generateApiKey: protectProedure
    .input(
      z
        .object({
          description: z.string().nullable().optional(),
          role: z.nativeEnum(ROLES).optional(),
          workspaceId: z.string().cuid2().nullable().optional(),
          expiredAt: z.coerce.date<Date>().nullable().optional(),
        })
        .optional()
    )
    .output(z.string())
    .mutation(async ({ input, ctx }) => {
      assertNotScopedApiKey(ctx.user);

      const role = input?.role ?? ROLES.readOnly;
      const workspaceId = input?.workspaceId ?? null;
      const description = input?.description ?? null;
      const expiredAt = input?.expiredAt ?? null;

      await assertUserCanAssignApiKeyScope(ctx.user.id, role, workspaceId);

      const apiKey = await generateUserApiKey(ctx.user.id, {
        role,
        workspaceId,
        description,
        expiredAt,
      });

      const user = await prisma.user.findUnique({
        where: { id: ctx.user.id },
        select: { currentWorkspaceId: true, username: true },
      });
      const auditWorkspaceId = workspaceId ?? user?.currentWorkspaceId;
      if (auditWorkspaceId) {
        await createWorkspaceMutationAuditLog({
          workspaceId: auditWorkspaceId,
          path: 'user.generateApiKey',
          input: {
            role,
            scopedWorkspaceId: workspaceId,
            description,
            expiredAt: expiredAt ? expiredAt.toISOString() : null,
          },
          actor: ctx.user,
          relatedId: ctx.user.id,
          relatedType: 'User',
        });
      }

      return apiKey;
    }),
  deleteApiKey: protectProedure
    .input(
      z.object({
        apiKey: z.string(),
      })
    )
    .output(z.void())
    .mutation(async ({ input, ctx }) => {
      assertNotScopedApiKey(ctx.user);

      const deleted = await prisma.userApiKey.delete({
        where: {
          userId: ctx.user.id,
          apiKey: input.apiKey,
        },
        select: {
          role: true,
          workspaceId: true,
        },
      });

      const user = await prisma.user.findUnique({
        where: { id: ctx.user.id },
        select: { currentWorkspaceId: true, username: true },
      });
      const auditWorkspaceId = deleted?.workspaceId ?? user?.currentWorkspaceId;
      if (auditWorkspaceId) {
        await createWorkspaceMutationAuditLog({
          workspaceId: auditWorkspaceId,
          path: 'user.deleteApiKey',
          input: {
            role: deleted?.role ?? null,
            scopedWorkspaceId: deleted?.workspaceId ?? null,
          },
          actor: ctx.user,
          relatedId: ctx.user.id,
          relatedType: 'User',
        });
      }
    }),
  updateApiKey: protectProedure
    .input(
      z.object({
        apiKey: z.string(),
        description: z.string().nullable().optional(),
        role: z.nativeEnum(ROLES).optional(),
        workspaceId: z.string().cuid2().nullable().optional(),
      })
    )
    .output(z.void())
    .mutation(async ({ input, ctx }) => {
      assertNotScopedApiKey(ctx.user);

      const existing = await prisma.userApiKey.findFirst({
        where: {
          userId: ctx.user.id,
          apiKey: input.apiKey,
        },
        select: {
          apiKey: true,
          role: true,
          workspaceId: true,
        },
      });

      if (!existing) {
        throw new TRPCError({
          code: 'NOT_FOUND',
          message: 'API key not found',
        });
      }

      const nextWorkspaceId =
        input.workspaceId !== undefined
          ? input.workspaceId
          : existing.workspaceId;
      const nextRole = input.role !== undefined ? input.role : existing.role;

      if (nextRole !== null && !isValidWorkspaceRole(nextRole)) {
        throw new TRPCError({
          code: 'BAD_REQUEST',
          message: 'Invalid API key permission',
        });
      }

      if (nextRole !== null || nextWorkspaceId !== null) {
        await assertUserCanAssignApiKeyScope(
          ctx.user.id,
          nextRole as ROLES | null,
          nextWorkspaceId ?? null
        );
      }

      await prisma.userApiKey.update({
        where: {
          userId: ctx.user.id,
          apiKey: input.apiKey,
        },
        data: {
          ...(input.description !== undefined
            ? { description: input.description }
            : {}),
          ...(input.role !== undefined ? { role: input.role } : {}),
          ...(input.workspaceId !== undefined
            ? { workspaceId: input.workspaceId }
            : {}),
        },
      });

      const user = await prisma.user.findUnique({
        where: { id: ctx.user.id },
        select: { currentWorkspaceId: true },
      });
      const auditWorkspaceId =
        nextWorkspaceId ?? existing.workspaceId ?? user?.currentWorkspaceId;
      if (auditWorkspaceId) {
        const { workspaceId: inputWorkspaceId, ...auditRest } = input;
        await createWorkspaceMutationAuditLog({
          workspaceId: auditWorkspaceId,
          path: 'user.updateApiKey',
          input: {
            ...auditRest,
            ...(inputWorkspaceId !== undefined
              ? { scopedWorkspaceId: inputWorkspaceId }
              : {}),
          },
          actor: ctx.user,
          relatedId: ctx.user.id,
          relatedType: 'User',
        });
      }
    }),
  updateApiKeyDescription: protectProedure
    .input(
      z.object({
        apiKey: z.string(),
        description: z.string().nullable(),
      })
    )
    .output(z.void())
    .mutation(async ({ input, ctx }) => {
      assertNotScopedApiKey(ctx.user);

      await prisma.userApiKey.update({
        where: {
          userId: ctx.user.id,
          apiKey: input.apiKey,
        },
        data: {
          description: input.description,
        },
      });

      const user = await prisma.user.findUnique({
        where: { id: ctx.user.id },
        select: { currentWorkspaceId: true },
      });
      if (user?.currentWorkspaceId) {
        await createWorkspaceMutationAuditLog({
          workspaceId: user.currentWorkspaceId,
          path: 'user.updateApiKeyDescription',
          input,
          actor: ctx.user,
          relatedId: ctx.user.id,
          relatedType: 'User',
        });
      }
    }),
});
