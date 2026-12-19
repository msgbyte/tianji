import { createHash, randomBytes } from 'node:crypto';
import { prisma } from './_client.js';
import bcryptjs from 'bcryptjs';
import {
  ROLES,
  SYSTEM_ROLES,
  getMaxWorkspaceRole,
  getUserApiKeyPrefix,
  isRoleAtMost,
  isValidWorkspaceRole,
} from '@tianji/shared';
import { jwtVerify } from '../middleware/auth.js';
import { TRPCError } from '@trpc/server';
import { Prisma } from '@prisma/client';
import { AdapterUser } from '@auth/core/adapters';
import { logger } from '../utils/logger.js';
import { promUserCounter } from '../utils/prometheus/client.js';
import { env } from '../utils/env.js';

// Precomputed cost-10 bcrypt hash used when a username is not found so
// authentication performs equivalent work regardless of account existence.
const DUMMY_PASSWORD_HASH =
  '$2a$10$SIyHbe7EOjJLUOdn3oGpCudB7ay4Gv72qzb.P.MKf6MKBXW9WHqO2';

async function hashPassword(password: string) {
  return await bcryptjs.hash(password, 10);
}

function comparePassword(password: string, hash: string): Promise<boolean> {
  return bcryptjs.compare(password, hash);
}

export async function getUserCount(): Promise<number> {
  const count = await prisma.user.count();

  return count;
}

export const createUserSelect = {
  id: true,
  username: true,
  nickname: true,
  avatar: true,
  email: true,
  emailVerified: true,
  role: true,
  createdAt: true,
  updatedAt: true,
  deletedAt: true,
  currentWorkspaceId: true,
  workspaces: {
    select: {
      role: true,
      workspace: {
        select: {
          id: true,
          name: true,
          settings: true,
          paused: true,
        },
      },
    },
  },
} satisfies Prisma.UserSelect;

/**
 * Create User
 */
export async function createAdminUser(username: string, password: string) {
  const count = await prisma.user.count();

  if (count > 0) {
    throw new Error(
      'Create Admin User Just Only allow in non people exist, you can Grant Privilege with admin user'
    );
  }

  const user = await prisma.$transaction(async (p) => {
    const newWorkspace = await p.workspace.create({
      data: {
        name: username,
      },
    });

    const user = await p.user.create({
      data: {
        username,
        password: await hashPassword(password),
        role: SYSTEM_ROLES.admin,
        workspaces: {
          create: [
            {
              role: ROLES.owner,
              workspaceId: newWorkspace.id,
            },
          ],
        },
        currentWorkspaceId: newWorkspace.id,
      },
      select: createUserSelect,
    });

    return user;
  });

  promUserCounter.inc();

  return user;
}

export async function createUser(username: string, password: string) {
  const existCount = await prisma.user.count({
    where: {
      username,
    },
  });

  if (existCount > 0) {
    throw new Error('User already exists');
  }

  const user = await prisma.$transaction(async (p) => {
    let workspaceId: string;
    let workspaceRole: ROLES;

    // Check if registerAutoJoinWorkspaceId is configured
    if (env.registerAutoJoinWorkspaceId) {
      // Verify the workspace exists
      const targetWorkspace = await p.workspace.findUnique({
        where: { id: env.registerAutoJoinWorkspaceId },
      });

      if (!targetWorkspace) {
        throw new Error('Auto-join workspace not found');
      }

      workspaceId = env.registerAutoJoinWorkspaceId;
      workspaceRole = ROLES.readOnly; // Default role for auto-joined users
    } else {
      // Create personal workspace as before
      const newWorkspace = await p.workspace.create({
        data: {
          name: username + "'s Personal Workspace",
        },
      });
      workspaceId = newWorkspace.id;
      workspaceRole = ROLES.owner;
    }

    const user = await p.user.create({
      data: {
        username,
        password: await hashPassword(password),
        role: SYSTEM_ROLES.user,
        workspaces: {
          create: [
            {
              role: workspaceRole,
              workspaceId: workspaceId,
            },
          ],
        },
        currentWorkspaceId: workspaceId,
      },
      select: createUserSelect,
    });

    return user;
  });

  promUserCounter.inc();

  return user;
}

export async function createUserWithAuthjs(data: Omit<AdapterUser, 'id'>) {
  const existCount = await prisma.user.count({
    where: {
      email: data.email,
    },
  });

  if (existCount > 0) {
    throw new Error('User already exists');
  }

  const user = await prisma.$transaction(async (p) => {
    let workspaceId: string;
    let workspaceRole: ROLES;

    // Check if registerAutoJoinWorkspaceId is configured
    if (env.registerAutoJoinWorkspaceId) {
      // Verify the workspace exists
      const targetWorkspace = await p.workspace.findUnique({
        where: { id: env.registerAutoJoinWorkspaceId },
      });

      if (!targetWorkspace) {
        throw new Error('Auto-join workspace not found');
      }

      workspaceId = env.registerAutoJoinWorkspaceId;
      workspaceRole = ROLES.readOnly; // Default role for auto-joined users
    } else {
      // Create personal workspace as before
      const newWorkspace = await p.workspace.create({
        data: {
          name: data.name ?? data.email,
        },
      });
      workspaceId = newWorkspace.id;
      workspaceRole = ROLES.owner;
    }

    const user = await p.user.create({
      data: {
        username: data.email ?? data.name ?? '',
        nickname: data.name,
        password: await hashPassword(randomBytes(32).toString('hex')),
        email: data.email,
        emailVerified: data.emailVerified,
        role: SYSTEM_ROLES.user,
        avatar: data.image,
        workspaces: {
          create: [
            {
              role: workspaceRole,
              workspaceId: workspaceId,
            },
          ],
        },
        currentWorkspaceId: workspaceId,
      },
      select: createUserSelect,
    });

    return user;
  });

  return user;
}

export async function getUserInfo(userId: string) {
  const user = await prisma.user.findUnique({
    where: {
      id: userId,
    },
    select: createUserSelect,
  });

  return user;
}

export async function authUser(username: string, password: string) {
  const user = await prisma.user.findUnique({
    where: {
      username,
    },
    select: { ...createUserSelect, password: true },
  });

  const checkPassword = await comparePassword(
    password,
    user?.password || DUMMY_PASSWORD_HASH
  );
  if (!user || !checkPassword) {
    throw new TRPCError({
      code: 'UNAUTHORIZED',
      message: 'Invalid credentials',
    });
  }

  delete (user as any)['password'];

  return user;
}

export async function authUserWithToken(token: string) {
  const payload = jwtVerify(token);

  const id = payload.id;

  const user = await prisma.user.findUniqueOrThrow({
    where: {
      id,
    },
    select: createUserSelect,
  });

  return user;
}

export async function findUser(userId: string) {
  const user = await prisma.user.findUnique({
    where: {
      id: userId,
    },
    select: {
      id: true,
      username: true,
      role: true,
    },
  });

  return user;
}

export async function changeUserPassword(
  userId: string,
  oldPassword: string,
  newPassword: string
) {
  const user = await prisma.user.findUnique({
    where: {
      id: userId,
    },
  });

  if (!user) {
    throw new TRPCError({
      code: 'INTERNAL_SERVER_ERROR',
      message: 'user not found',
    });
  }

  const checkPassword = await comparePassword(oldPassword, user.password);
  if (!checkPassword) {
    throw new TRPCError({
      code: 'INTERNAL_SERVER_ERROR',
      message: 'old password not correct',
    });
  }

  return prisma.user.update({
    where: {
      id: userId,
    },
    data: {
      password: await hashPassword(newPassword),
    },
  });
}

/**
 * let user join workspace
 */
export async function joinWorkspace(
  userId: string,
  workspaceId: string,
  role: ROLES = ROLES.readOnly,
  db: Prisma.TransactionClient | typeof prisma = prisma
) {
  try {
    await db.user.update({
      where: {
        id: userId,
      },
      data: {
        workspaces: {
          connectOrCreate: {
            where: {
              userId_workspaceId: {
                userId: userId,
                workspaceId: workspaceId,
              },
            },
            create: {
              workspaceId: workspaceId,
              role,
            },
          },
        },
      },
    });
  } catch (err) {
    logger.error(err);
    throw new Error('Join Workspace Failed.');
  }
}

/**
 * Ensure the user is allowed to grant the requested API key permission and workspace scope.
 * The assigned permission must not exceed the user's own workspace role.
 */
export async function assertUserCanAssignApiKeyScope(
  userId: string,
  role: ROLES | null,
  workspaceId: string | null
) {
  if (workspaceId !== null) {
    const membership = await prisma.workspacesOnUsers.findFirst({
      where: {
        userId,
        workspaceId,
      },
      select: {
        role: true,
      },
    });

    if (!membership) {
      throw new TRPCError({
        code: 'FORBIDDEN',
        message: 'You are not a member of the selected workspace',
      });
    }

    if (
      role !== null &&
      (!isValidWorkspaceRole(membership.role) ||
        !isRoleAtMost(role, membership.role))
    ) {
      throw new TRPCError({
        code: 'FORBIDDEN',
        message:
          'API key permission cannot exceed your role in the selected workspace',
      });
    }

    return;
  }

  if (role === null) {
    return;
  }

  const memberships = await prisma.workspacesOnUsers.findMany({
    where: {
      userId,
    },
    select: {
      role: true,
    },
  });

  const maxRole =
    getMaxWorkspaceRole(memberships.map((membership) => membership.role)) ??
    ROLES.readOnly;

  if (!isRoleAtMost(role, maxRole)) {
    throw new TRPCError({
      code: 'FORBIDDEN',
      message: 'API key permission cannot exceed your highest workspace role',
    });
  }
}

export interface GenerateUserApiKeyOptions {
  expiredAt?: Date | null;
  description?: string | null;
  role?: ROLES;
  workspaceId?: string | null;
}

/**
 * Generate User Api Key, for user to call api
 */
export async function generateUserApiKey(
  userId: string,
  options?: GenerateUserApiKeyOptions
) {
  const apiKey = `sk_${randomBytes(32).toString('hex')}`;

  const result = await prisma.userApiKey.create({
    data: {
      apiKey,
      userId,
      expiredAt: options?.expiredAt ?? undefined,
      description: options?.description ?? undefined,
      role: options?.role ?? ROLES.readOnly,
      workspaceId: options?.workspaceId ?? null,
    },
  });

  return result.apiKey;
}

export { getUserApiKeyPrefix };

/**
 * Derive a deterministic, non-secret identifier from an API key.
 */
export function getUserApiKeyId(apiKey: string): string {
  return `key_${createHash('sha256').update(apiKey).digest('hex').slice(0, 16)}`;
}

/**
 * Verify User Api Key
 */
export async function verifyUserApiKey(apiKey: string) {
  const result = await prisma.userApiKey.findUnique({
    where: {
      apiKey,
    },
    select: {
      user: true,
      description: true,
      expiredAt: true,
      role: true,
      workspaceId: true,
    },
  });

  if (result?.expiredAt && result.expiredAt.valueOf() < Date.now()) {
    throw Object.assign(new Error('API key has expired.'), { status: 401 });
  }

  if (!result) {
    throw Object.assign(new Error('Invalid API key.'), { status: 401 });
  }

  prisma.userApiKey
    .update({
      where: {
        apiKey,
      },
      data: {
        usage: {
          increment: 1,
        },
      },
    })
    .catch((err) => {
      logger.error('Failed to update API key usage', err);
    });

  return {
    ...result.user,
    apiKeyRole: result.role ?? null,
    apiKeyWorkspaceId: result.workspaceId ?? null,
    apiKeyId: getUserApiKeyId(apiKey),
    apiKeyPrefix: getUserApiKeyPrefix(apiKey),
    apiKeyDescription: result.description?.trim() || null,
  };
}
