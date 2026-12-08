import { TRPCError } from '@trpc/server';
import { z } from 'zod';
import {
  publicProcedure,
  resolveAuthUser,
  router,
  workspaceAdminProcedure,
  workspaceProcedure,
} from '../trpc.js';
import {
  clearOfflineServerStatus,
  getServerStatusHistory,
  getServerMapFromCache,
} from '../../model/serverStatus.js';
import { OPENAPI_TAG } from '../../utils/const.js';
import { prisma } from '../../model/_client.js';
import { isApiKeyWorkspaceAuthorized } from '@tianji/shared';
import { getWorkspaceUser } from '../../model/workspace.js';
import type { ServerStatusInfo } from '../../../types/index.js';

function extractStatusPageServerConfig(body: unknown): Map<string, boolean> {
  const allowedServers = new Map<string, boolean>();
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return allowedServers;
  }

  const groups = (body as { groups?: unknown }).groups;
  if (!Array.isArray(groups)) {
    return allowedServers;
  }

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

      const { id, type, showDetail } = item as {
        id?: unknown;
        type?: unknown;
        showDetail?: unknown;
      };
      if (type !== 'server' || typeof id !== 'string' || !id) {
        continue;
      }

      const allowDetail = showDetail !== false;
      const existing = allowedServers.get(id);
      allowedServers.set(id, existing === true || allowDetail);
    }
  }

  return allowedServers;
}

function projectPublicServerStatus(
  info: ServerStatusInfo,
  showDetail: boolean
) {
  if (!showDetail) {
    return {
      workspaceId: info.workspaceId,
      name: info.name,
      hostname: '',
      timeout: info.timeout,
      updatedAt: info.updatedAt,
      payload: {},
    };
  }

  const payload = info.payload ?? ({} as ServerStatusInfo['payload']);

  return {
    workspaceId: info.workspaceId,
    name: info.name,
    hostname: '',
    timeout: info.timeout,
    updatedAt: info.updatedAt,
    payload: {
      ...(payload.country ? { country: payload.country } : {}),
      uptime: payload.uptime,
      load: payload.load,
      memory_total: payload.memory_total,
      memory_used: payload.memory_used,
      swap_total: payload.swap_total,
      swap_used: payload.swap_used,
      hdd_total: payload.hdd_total,
      hdd_used: payload.hdd_used,
      cpu: payload.cpu,
      network_tx: payload.network_tx,
      network_rx: payload.network_rx,
      network_in: payload.network_in,
      network_out: payload.network_out,
    },
  };
}

export const serverStatusRouter = router({
  clearOfflineServerStatus: workspaceAdminProcedure.mutation(
    async ({ input }) => {
      const workspaceId = input.workspaceId;

      return await clearOfflineServerStatus(workspaceId);
    }
  ),
  publicInfo: publicProcedure
    .meta({
      openapi: {
        tags: [OPENAPI_TAG.MONITOR],
        method: 'POST',
        path: '/serverStatus/publicInfo',
        protect: false,
        summary: 'Get server status',
      },
    })
    .input(
      z.object({
        workspaceId: z.string().cuid2(),
        serverNames: z.array(z.string()),
        slug: z.string().trim().min(1).optional(),
      })
    )
    .output(
      z.record(
        z.string(),
        z.object({
          workspaceId: z.string(),
          name: z.string(),
          hostname: z.string(),
          timeout: z.number().optional(),
          updatedAt: z.number(),
          payload: z.any(),
        })
      )
    )
    .query(async ({ input, ctx }) => {
      const { workspaceId, serverNames, slug } = input;

      if (slug) {
        const statusPage = await prisma.monitorStatusPage.findUnique({
          where: {
            slug,
          },
          select: {
            workspaceId: true,
            body: true,
          },
        });

        if (!statusPage || statusPage.workspaceId !== workspaceId) {
          throw new TRPCError({
            code: 'NOT_FOUND',
            message: 'Status page not found',
          });
        }

        const allowedServers = extractStatusPageServerConfig(statusPage.body);
        if (allowedServers.size === 0 || serverNames.length === 0) {
          return {};
        }

        const serverMap = await getServerMapFromCache(workspaceId);
        const filteredServerMap: Record<string, any> = {};

        for (const name of new Set(serverNames)) {
          const server = Object.prototype.hasOwnProperty.call(serverMap, name)
            ? serverMap[name]
            : undefined;
          if (!server) {
            continue;
          }

          const showDetail = allowedServers.get(name);
          if (showDetail === undefined) {
            continue;
          }

          filteredServerMap[name] = projectPublicServerStatus(
            server,
            showDetail
          );
        }

        return filteredServerMap;
      }

      const user = await resolveAuthUser(ctx);
      if (!user || !user.id) {
        throw new TRPCError({
          code: 'UNAUTHORIZED',
          message: 'No Token or Session',
        });
      }

      if (!isApiKeyWorkspaceAuthorized(workspaceId, user)) {
        throw new TRPCError({
          code: 'FORBIDDEN',
          message: 'API key is not authorized for this workspace',
        });
      }

      const workspaceUser = await getWorkspaceUser(workspaceId, user.id);
      if (!workspaceUser) {
        throw new TRPCError({
          code: 'FORBIDDEN',
          message: 'Is not workspace user',
        });
      }

      const serverMap = await getServerMapFromCache(workspaceId);

      // Filter only requested servers
      const filteredServerMap: Record<string, any> = {};
      for (const name of new Set(serverNames)) {
        const server = Object.prototype.hasOwnProperty.call(serverMap, name)
          ? serverMap[name]
          : undefined;
        if (server) {
          filteredServerMap[name] = server;
        }
      }

      return filteredServerMap;
    }),
  history: workspaceProcedure
    .input(
      z.object({
        workspaceId: z.string().cuid2(),
        name: z.string(),
      })
    )
    .output(
      z.array(
        z.object({
          workspaceId: z.string(),
          name: z.string(),
          hostname: z.string(),
          timeout: z.number().optional(),
          updatedAt: z.number(),
          payload: z.any(),
        })
      )
    )
    .query(async ({ input }) => {
      const { workspaceId, name } = input;
      return getServerStatusHistory(workspaceId, name);
    }),
});
