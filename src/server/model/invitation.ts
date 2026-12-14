import { prisma } from './_client.js';
import { ROLES } from '@tianji/shared';
import { randomUUID } from 'crypto';
import { logger } from '../utils/logger.js';
import { sendEmail } from '../utils/smtp.js';
import { joinWorkspace } from './user.js';
import dayjs from 'dayjs';

/**
 * Create workspace invitation
 */
export async function createWorkspaceInvitation(
  workspaceId: string,
  inviterId: string,
  email: string,
  role: ROLES = ROLES.readOnly
) {
  // Generate unique invitation token
  const token = randomUUID();
  // Default 7-day validity period
  const expiresAt = dayjs().add(7, 'days').toDate();

  try {
    const invitation = await prisma.workspaceInvitation.create({
      data: {
        email,
        workspaceId,
        inviterId,
        role,
        token,
        expiresAt,
      },
      include: {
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

    return invitation;
  } catch (err) {
    logger.error('Failed to create workspace invitation', err);
    throw new Error('Failed to create invitation');
  }
}

/**
 * Send invitation email
 */
export async function sendInvitationEmail(
  invitationId: string,
  baseUrl: string
) {
  try {
    const invitation = await prisma.workspaceInvitation.findUnique({
      where: {
        id: invitationId,
      },
      include: {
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

    const inviterName =
      invitation.inviter.nickname || invitation.inviter.username;
    const invitationLink = `${baseUrl}/invitation/accept/${invitation.token}`;

    // Send invitation email
    await sendEmail({
      to: invitation.email,
      subject: `You are invited to join workspace ${invitation.workspace.name}`,
      body: `
        <p>Hello,</p>
        <p>${inviterName} invites you to join workspace "${invitation.workspace.name}".</p>
        <p>Please click the button below to accept the invitation:</p>
        <p>This invitation will expire on ${invitation.expiresAt.toLocaleDateString()}.</p>
      `,
      button: {
        url: invitationLink,
        title: 'Accept Invitation',
      },
    });

    return true;
  } catch (err) {
    logger.error('Failed to send invitation email', err);
    throw new Error('Failed to send invitation email');
  }
}

/**
 * Verify and accept invitation
 */
export async function acceptInvitation(token: string, userId: string) {
  try {
    const result = await prisma.$transaction(async (tx) => {
      const invitation = await tx.workspaceInvitation.findUnique({
        where: {
          token,
        },
      });

      if (!invitation) {
        throw new Error('Invitation does not exist');
      }

      if (invitation.status !== 'pending') {
        throw new Error('Invitation has been processed');
      }

      const now = new Date();
      if (invitation.expiresAt <= now) {
        return {
          expired: true as const,
          invitationId: invitation.id,
          checkedAt: now,
        };
      }

      const claimed = await tx.workspaceInvitation.updateMany({
        where: {
          id: invitation.id,
          status: 'pending',
          expiresAt: {
            gt: now,
          },
        },
        data: {
          status: 'accepted',
        },
      });

      if (claimed.count !== 1) {
        throw new Error('Invitation has been processed');
      }

      // Join workspace inside the same transaction so failures roll back the claim.
      await joinWorkspace(
        userId,
        invitation.workspaceId,
        invitation.role as ROLES,
        tx
      );

      return {
        expired: false as const,
        workspaceId: invitation.workspaceId,
        role: invitation.role,
      };
    });

    if (result.expired) {
      await prisma.workspaceInvitation.updateMany({
        where: {
          id: result.invitationId,
          status: 'pending',
          expiresAt: {
            lte: result.checkedAt,
          },
        },
        data: {
          status: 'expired',
        },
      });
      throw new Error('Invitation has expired');
    }

    return {
      workspaceId: result.workspaceId,
      role: result.role,
    };
  } catch (err) {
    logger.error('Failed to accept invitation', err);
    throw new Error(
      'Failed to accept invitation: ' +
        (err instanceof Error ? err.message : String(err))
    );
  }
}
