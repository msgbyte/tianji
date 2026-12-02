import { z } from 'zod';
import {
  OpenApiMetaInfo,
  router,
  workspaceAdminProcedure,
} from '../trpc.js';
import { OPENAPI_TAG } from '../../utils/const.js';
import { WorkspaceAuditLogModelSchema } from '../../prisma/zod/index.js';
import { prisma } from '../../model/_client.js';
import { fetchDataByCursor } from '../../utils/prisma.js';
import { OpenApiMeta } from 'trpc-to-openapi';

export const auditLogRouter = router({
  fetchByCursor: workspaceAdminProcedure
    .meta(
      buildAuditLogOpenapi({
        method: 'GET',
        path: '/fetchByCursor',
        summary: 'Fetch audit log',
        description: 'Fetch workspace audit log',
      })
    )
    .input(
      z.object({
        limit: z.number().min(1).max(100).default(50),
        cursor: z.string().optional(),
      })
    )
    .output(
      z.object({
        items: z.array(WorkspaceAuditLogModelSchema),
        nextCursor: z.string().optional(),
      })
    )
    .query(async ({ input }) => {
      const { workspaceId, cursor, limit } = input;

      const { items, nextCursor } = await fetchDataByCursor(
        prisma.workspaceAuditLog,
        {
          where: {
            workspaceId,
          },
          limit,
          cursor,
        }
      );

      return {
        items,
        nextCursor,
      };
    }),
});

function buildAuditLogOpenapi(meta: OpenApiMetaInfo): OpenApiMeta {
  return {
    openapi: {
      tags: [OPENAPI_TAG.AUDIT_LOG],
      protect: true,
      ...meta,
      path: `/audit${meta.path}`,
    },
  };
}
