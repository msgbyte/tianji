import { initTRPC, TRPCError } from '@trpc/server';
import { z } from 'zod';
import { jwtVerify } from '../middleware/auth.js';
import {
  isDashboardRequest,
  type DashboardSection,
} from '../middleware/dashboard.js';
import { getWorkspaceUser } from '../model/workspace.js';
import {
  ROLES,
  SYSTEM_ROLES,
  isApiKeyWorkspaceAuthorized,
  resolveEffectiveSystemRole,
  resolveScopedWorkspaceRole,
} from '@tianji/shared';
import { OpenApiMeta } from 'trpc-to-openapi';
import { getSession } from '@auth/express';
import { authConfig } from '../model/auth.js';
import { get } from 'lodash-es';
import { promTrpcRequest } from '../utils/prometheus/client.js';
import { verifyUserApiKey } from '../model/user.js';
import { CreateExpressContextOptions } from '@trpc/server/adapters/express';
import { parse as languageParse } from 'accept-language-parser';
import { createWorkspaceMutationAuditLog } from '../model/auditLog.js';
import {
  authRateLimitMessage,
  authRateLimitProcedures,
  consumeAuthRateLimit,
} from '../middleware/authRateLimit.js';

const WORKSPACE_MUTATION_AUDIT_EXCLUDED_PATHS = new Set([
  'aiGateway.testConnection',
  'insights.warehouse.query.execute',
  'monitor.testCustomScript',
  'monitor.testNotifyScript',
  'notification.test',
  'sharedModule.validate',
  'workspace.previewCron',
]);

const WORKSPACE_MUTATION_AUDIT_EXISTING_PATHS = new Set([
  'artifact.create',
  'artifact.update',
  'artifact.delete',
  'monitor.changeActive',
  'monitor.regeneratePushToken',
  'monitor.triggerMonitor',
  'sharedModule.archive',
  'sharedModule.publish',
  'shortlink.create',
  'shortlink.delete',
  'shortlink.update',
  'worker.delete',
  'worker.execute',
  'worker.rollbackToRevision',
  'worker.testCode',
  'worker.toggleActive',
  'worker.upsert',
  'workspace.delete',
  'workspace.kick',
  'workspace.updateMemberRole',
]);

export async function createContext({ req }: CreateExpressContextOptions) {
  const authorization = req.headers['authorization'] ?? '';
  const token = authorization.replace('Bearer ', '');
  const timezone = req.headers['timezone']
    ? String(req.headers['timezone'])
    : 'utc';
  const language =
    get(languageParse(req.headers['accept-language']), [0, 'code']) ?? 'en';

  let origin = '';
  if (req.headers['origin']) {
    origin = String(req.headers['origin']);
  } else if (req.headers['x-forwarded-proto'] && req.headers['host']) {
    origin = `${req.headers['x-forwarded-proto']}://${req.headers['host']}`;
  } else if (req.headers['host']) {
    origin = `${req.protocol}://${req.headers['host']}`;
  }

  return { token, timezone, language, req, origin };
}

export type Context = Awaited<ReturnType<typeof createContext>>;
const t = initTRPC.context<Context>().meta<OpenApiMeta>().create();

export type OpenApiMetaInfo = NonNullable<OpenApiMeta['openapi']>;

export const middleware = t.middleware;
export const router = t.router;

const prom = middleware(async (opts) => {
  const path = opts.path;
  const type = opts.type;

  const endRequest = promTrpcRequest.startTimer({
    route: path,
    type,
  });

  try {
    const res = await opts.next();

    endRequest({
      status: res.ok ? 'success' : 'error',
    });
    return res;
  } catch (err) {
    endRequest({
      status: 'error',
    });

    throw err;
  }
});

const rateLimit = middleware(async (opts) => {
  const policy = authRateLimitProcedures[opts.path];
  if (policy) {
    const retryAfter = await consumeAuthRateLimit(opts.ctx.req, policy);
    if (retryAfter) {
      throw new TRPCError({
        code: 'TOO_MANY_REQUESTS',
        message: authRateLimitMessage(retryAfter),
      });
    }
  }
  return opts.next();
});

export const publicProcedure = t.procedure.use(prom).use(rateLimit);

type AuthUser = {
  authMethod: 'apiKey' | 'jwt' | 'session';
  apiKeyId?: string;
  id: string;
  username?: string | null;
  role: string;
  apiKeyRole?: string | null;
  apiKeyWorkspaceId?: string | null;
};

export async function resolveAuthUser(ctx: Context): Promise<AuthUser | null> {
  // auth with token
  const token = ctx.token;

  if (token) {
    if (token.startsWith('sk_')) {
      // auth with api key
      let user: Awaited<ReturnType<typeof verifyUserApiKey>>;
      try {
        user = await verifyUserApiKey(token);
      } catch (err) {
        const status = (err as { status?: unknown })?.status;
        if (status === 401) {
          throw new TRPCError({
            code: 'UNAUTHORIZED',
            message: err instanceof Error ? err.message : 'Invalid API key.',
          });
        }
        throw err;
      }
      const apiKeyScope = {
        apiKeyRole: user.apiKeyRole ?? null,
        apiKeyWorkspaceId: user.apiKeyWorkspaceId ?? null,
      };

      return {
        authMethod: 'apiKey',
        apiKeyId: user.apiKeyId,
        id: user.id,
        username: user.username,
        role: resolveEffectiveSystemRole(user.role, apiKeyScope),
        ...apiKeyScope,
      };
    } else {
      // auth with jwt
      try {
        return { ...jwtVerify(token), authMethod: 'jwt' };
      } catch (err) {
        throw new TRPCError({ code: 'UNAUTHORIZED', message: 'TokenInvalid' });
      }
    }
  }

  // auth with session
  const req = ctx.req;
  const session = await getSession(req, authConfig);

  if (session?.user?.id) {
    return {
      authMethod: 'session',
      id: session.user.id,
      username: session.user.name,
      role: SYSTEM_ROLES.user,
    };
  }

  return null;
}

type AuthenticatedContext = Context & { user: AuthUser };

export function isDashboardSession(
  ctx: AuthenticatedContext,
  section: DashboardSection
) {
  return (
    ctx.user.authMethod === 'session' &&
    ctx.req.baseUrl === '/trpc' &&
    isDashboardRequest(ctx.req, section)
  );
}

export function requireDashboardSession(
  ctx: AuthenticatedContext,
  section: DashboardSection
) {
  if (!isDashboardSession(ctx, section)) {
    throw new TRPCError({
      code: 'FORBIDDEN',
      message: 'Use the signed-in Tianji dashboard to run or change code.',
    });
  }
}

const isUser = middleware(async (opts) => {
  const user = await resolveAuthUser(opts.ctx);
  if (user) {
    return opts.next({
      ctx: {
        user,
      },
    });
  }

  throw new TRPCError({ code: 'UNAUTHORIZED', message: 'No Token or Session' });
});

export const protectProedure = publicProcedure.use(isUser);

const isSystemAdmin = isUser.unstable_pipe(async (opts) => {
  const { ctx, input } = opts;

  if (ctx.user.role !== SYSTEM_ROLES.admin) {
    throw new TRPCError({ code: 'FORBIDDEN' });
  }

  return opts.next();
});

export const systemAdminProcedure = t.procedure.use(prom).use(isSystemAdmin);
export const workspaceProcedure = publicProcedure
  .input(
    z.object({
      workspaceId: z.cuid2(),
    })
  )
  .use(createWorkspacePermissionMiddleware([], true));

export const workspaceWriteProcedure = publicProcedure
  .input(z.object({ workspaceId: z.cuid2() }))
  .use(
    createWorkspacePermissionMiddleware(
      [ROLES.owner, ROLES.admin, ROLES.write],
      true
    )
  );

export const workspaceAdminProcedure = publicProcedure
  .input(
    z.object({
      workspaceId: z.cuid2(),
    })
  )
  .use(createWorkspacePermissionMiddleware([ROLES.owner, ROLES.admin], true));

export const workspaceOwnerProcedure = publicProcedure
  .input(
    z.object({
      workspaceId: z.cuid2(),
    })
  )
  .use(createWorkspacePermissionMiddleware([ROLES.owner], true));

/**
 * Create a trpc middleware which help user check workspace permission
 * NOTE: this middleware already include user auth, so we dont need use it under protectProedure which will trigger user auth twice.
 */
function createWorkspacePermissionMiddleware(
  roles: ROLES[] = [],
  auditMutations = false
) {
  return isUser.unstable_pipe(async (opts) => {
    const { ctx, input } = opts;

    const workspaceId = get(input, 'workspaceId', '');
    if (!workspaceId) {
      throw new TRPCError({
        code: 'INTERNAL_SERVER_ERROR',
        message: 'Payload required workspaceId',
      });
    }

    const userId = ctx.user.id;

    if (!userId) {
      throw new TRPCError({
        code: 'INTERNAL_SERVER_ERROR',
        message: 'ctx miss userId',
      });
    }

    if (!isApiKeyWorkspaceAuthorized(workspaceId, ctx.user)) {
      throw new TRPCError({
        code: 'FORBIDDEN',
        message: 'API key is not authorized for this workspace',
      });
    }

    const info = await getWorkspaceUser(workspaceId, userId);
    if (!info) {
      throw new TRPCError({
        code: 'FORBIDDEN',
        message: 'Is not workspace user',
      });
    }

    const effectiveRole = resolveScopedWorkspaceRole(
      workspaceId,
      info.role,
      ctx.user
    );
    if (roles.length && !roles.includes(effectiveRole as ROLES)) {
      throw new TRPCError({
        code: 'FORBIDDEN',
        message: `Workspace roles not has this permission, need ${roles}`,
      });
    }

    const result = await opts.next({ ctx: { workspaceRole: effectiveRole } });

    if (
      auditMutations &&
      result.ok &&
      opts.type === 'mutation' &&
      shouldAuditWorkspaceMutation(opts.path)
    ) {
      await createWorkspaceMutationAuditLog({
        workspaceId,
        path: opts.path,
        input: await opts.getRawInput(),
        actor: ctx.user,
      });
    }

    return result;
  });
}

function shouldAuditWorkspaceMutation(path: string) {
  return (
    !WORKSPACE_MUTATION_AUDIT_EXCLUDED_PATHS.has(path) &&
    !WORKSPACE_MUTATION_AUDIT_EXISTING_PATHS.has(path)
  );
}
