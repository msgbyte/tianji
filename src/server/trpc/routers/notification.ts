import { ROLES, resolveScopedWorkspaceRole } from '@tianji/shared';
import {
  router,
  workspaceAdminProcedure,
  workspaceProcedure,
  workspaceWriteProcedure,
} from '../trpc.js';
import { z } from 'zod';
import { prisma } from '../../model/_client.js';
import { getWorkspaceUser } from '../../model/workspace.js';
import { sendNotification } from '../../model/notification/index.js';
import { token } from '../../model/notification/token/index.js';

const SENSITIVE_NOTIFICATION_KEY_PATTERN =
  /password|passwd|secret|token|key|webhook|url|auth|credential|cookie|header/i;

function canViewNotificationSecrets(role?: string): boolean {
  return role === ROLES.owner || role === ROLES.admin || role === ROLES.write;
}

function redactNotificationPayload(payload: unknown): any {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return payload;
  }

  return Object.fromEntries(
    Object.entries(payload as Record<string, unknown>).map(([key, value]) => {
      if (SENSITIVE_NOTIFICATION_KEY_PATTERN.test(key)) {
        return [key, value ? '[REDACTED]' : value];
      }

      if (value && typeof value === 'object' && !Array.isArray(value)) {
        return [key, redactNotificationPayload(value)];
      }

      return [key, value];
    })
  );
}

export const notificationRouter = router({
  all: workspaceProcedure.query(async ({ input, ctx }) => {
    const workspaceId = input.workspaceId;
    const workspaceUser = await getWorkspaceUser(workspaceId, ctx.user.id);
    const effectiveRole = resolveScopedWorkspaceRole(
      workspaceId,
      workspaceUser?.role,
      ctx.user
    );
    const notifications = await prisma.notification.findMany({
      where: {
        workspaceId,
      },
    });

    if (canViewNotificationSecrets(effectiveRole ?? undefined)) {
      return notifications;
    }

    return notifications.map((item) => ({
      ...item,
      payload: redactNotificationPayload(item.payload),
    }));
  }),
  test: workspaceWriteProcedure
    .input(
      z.object({
        id: z.string().optional(),
        name: z.string(),
        type: z.string(),
        payload: z.object({}).passthrough(),
      })
    )
    .mutation(async ({ input }) => {
      await sendNotification(input, `${input.name} Notification Testing`, [
        token.title('Tianji: Insight into everything', 2),
        token.text(`This is Notification Testing from ${input.name}`),
        token.newline(),
        token.image('https://tianji.dev/img/social-card.png'),
      ]);
    }),
  upsert: workspaceWriteProcedure
    .input(
      z.object({
        id: z.string().optional(),
        name: z.string(),
        type: z.string(),
        payload: z.any(),
      })
    )
    .mutation(async ({ input }) => {
      const { workspaceId, id, name, type, payload } = input;

      if (id) {
        // update
        return await prisma.notification.update({
          data: {
            name,
            type,
            payload,
          },
          where: {
            workspaceId,
            id,
          },
        });
      } else {
        // create
        return await prisma.notification.create({
          data: {
            workspaceId,
            name,
            type,
            payload,
          },
        });
      }
    }),
  delete: workspaceAdminProcedure
    .input(
      z.object({
        id: z.string(),
      })
    )
    .mutation(async ({ input }) => {
      const { id, workspaceId } = input;

      return await prisma.notification.delete({
        where: {
          workspaceId,
          id,
        },
      });
    }),
});
