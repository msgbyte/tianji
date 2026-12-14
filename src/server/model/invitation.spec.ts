import { ROLES } from '@tianji/shared';
import { beforeEach, describe, expect, test, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  transaction: vi.fn(),
  topLevelUpdateMany: vi.fn(),
  topLevelUserUpdate: vi.fn(),
  txInvitationFindUnique: vi.fn(),
  txInvitationUpdateMany: vi.fn(),
  txUserUpdate: vi.fn(),
  loggerError: vi.fn(),
}));

vi.mock('./_client.js', () => ({
  prisma: {
    $transaction: mocks.transaction,
    workspaceInvitation: {
      updateMany: mocks.topLevelUpdateMany,
    },
    user: {
      update: mocks.topLevelUserUpdate,
    },
  },
}));

vi.mock('../utils/logger.js', () => ({
  logger: {
    error: mocks.loggerError,
  },
}));

vi.mock('../utils/smtp.js', () => ({
  sendEmail: vi.fn(),
}));

vi.mock('../utils/prometheus/client.js', () => ({
  promUserCounter: { inc: vi.fn() },
}));

const { acceptInvitation } = await import('./invitation.js');

describe('acceptInvitation', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.txUserUpdate.mockResolvedValue({});
    mocks.topLevelUpdateMany.mockResolvedValue({ count: 1 });
    mocks.transaction.mockImplementation(async (fn) =>
      fn({
        workspaceInvitation: {
          findUnique: mocks.txInvitationFindUnique,
          updateMany: mocks.txInvitationUpdateMany,
        },
        user: {
          update: mocks.txUserUpdate,
        },
      })
    );
  });

  test('atomically claims a pending invitation and joins the workspace in the same transaction', async () => {
    const expiresAt = new Date(Date.now() + 60_000);
    mocks.txInvitationFindUnique.mockResolvedValue({
      id: 'inv-1',
      token: 'token-1',
      workspaceId: 'ws-1',
      role: ROLES.admin,
      status: 'pending',
      expiresAt,
    });
    mocks.txInvitationUpdateMany.mockResolvedValue({ count: 1 });

    const result = await acceptInvitation('token-1', 'user-1');

    expect(result).toEqual({
      workspaceId: 'ws-1',
      role: ROLES.admin,
    });
    expect(mocks.transaction).toHaveBeenCalledTimes(1);
    expect(mocks.txInvitationUpdateMany).toHaveBeenCalledWith({
      where: {
        id: 'inv-1',
        status: 'pending',
        expiresAt: {
          gt: expect.any(Date),
        },
      },
      data: {
        status: 'accepted',
      },
    });
    expect(mocks.txUserUpdate).toHaveBeenCalledWith({
      where: {
        id: 'user-1',
      },
      data: {
        workspaces: {
          connectOrCreate: {
            where: {
              userId_workspaceId: {
                userId: 'user-1',
                workspaceId: 'ws-1',
              },
            },
            create: {
              workspaceId: 'ws-1',
              role: ROLES.admin,
            },
          },
        },
      },
    });
    expect(mocks.topLevelUserUpdate).not.toHaveBeenCalled();
  });

  test('rejects when invitation does not exist', async () => {
    mocks.txInvitationFindUnique.mockResolvedValue(null);

    await expect(acceptInvitation('missing-token', 'user-1')).rejects.toThrow(
      'Failed to accept invitation: Invitation does not exist'
    );
    expect(mocks.txInvitationUpdateMany).not.toHaveBeenCalled();
    expect(mocks.txUserUpdate).not.toHaveBeenCalled();
  });

  test('rejects duplicate acceptance when invitation status is no longer pending', async () => {
    mocks.txInvitationFindUnique.mockResolvedValue({
      id: 'inv-2',
      token: 'token-2',
      workspaceId: 'ws-1',
      role: ROLES.write,
      status: 'accepted',
      expiresAt: new Date(Date.now() + 60_000),
    });

    await expect(acceptInvitation('token-2', 'user-2')).rejects.toThrow(
      'Failed to accept invitation: Invitation has been processed'
    );
    expect(mocks.txInvitationUpdateMany).not.toHaveBeenCalled();
    expect(mocks.txUserUpdate).not.toHaveBeenCalled();
  });

  test('marks expired invitation as expired and rejects without joining workspace', async () => {
    mocks.txInvitationFindUnique.mockResolvedValue({
      id: 'inv-3',
      token: 'token-3',
      workspaceId: 'ws-1',
      role: ROLES.readOnly,
      status: 'pending',
      expiresAt: new Date(Date.now() - 1_000),
    });

    await expect(acceptInvitation('token-3', 'user-3')).rejects.toThrow(
      'Failed to accept invitation: Invitation has expired'
    );
    expect(mocks.txInvitationUpdateMany).not.toHaveBeenCalled();
    expect(mocks.txUserUpdate).not.toHaveBeenCalled();
    expect(mocks.topLevelUpdateMany).toHaveBeenCalledWith({
      where: {
        id: 'inv-3',
        status: 'pending',
        expiresAt: {
          lte: expect.any(Date),
        },
      },
      data: {
        status: 'expired',
      },
    });
  });

  test('captures expiry cutoff after invitation lookup so expiration during lookup is rejected', async () => {
    vi.useFakeTimers();
    try {
      const startTime = new Date('2026-06-01T00:00:00.000Z');
      vi.setSystemTime(startTime);

      const expiresAt = new Date('2026-06-01T00:00:00.500Z');
      mocks.txInvitationFindUnique.mockImplementationOnce(async () => {
        vi.advanceTimersByTime(1_000);
        return {
          id: 'inv-crossing',
          token: 'token-crossing',
          workspaceId: 'ws-1',
          role: ROLES.admin,
          status: 'pending',
          expiresAt,
        };
      });

      await expect(
        acceptInvitation('token-crossing', 'user-crossing')
      ).rejects.toThrow('Failed to accept invitation: Invitation has expired');

      expect(mocks.txInvitationUpdateMany).not.toHaveBeenCalled();
      expect(mocks.txUserUpdate).not.toHaveBeenCalled();
      expect(mocks.topLevelUpdateMany).toHaveBeenCalledWith({
        where: {
          id: 'inv-crossing',
          status: 'pending',
          expiresAt: {
            lte: new Date('2026-06-01T00:00:01.000Z'),
          },
        },
        data: {
          status: 'expired',
        },
      });
    } finally {
      vi.useRealTimers();
    }
  });

  test('aborts when conditional claim returns count 0 due to concurrent consumption', async () => {
    mocks.txInvitationFindUnique.mockResolvedValue({
      id: 'inv-4',
      token: 'token-4',
      workspaceId: 'ws-1',
      role: ROLES.admin,
      status: 'pending',
      expiresAt: new Date(Date.now() + 60_000),
    });
    mocks.txInvitationUpdateMany.mockResolvedValue({ count: 0 });

    await expect(acceptInvitation('token-4', 'user-4')).rejects.toThrow(
      'Failed to accept invitation: Invitation has been processed'
    );
    expect(mocks.txUserUpdate).not.toHaveBeenCalled();
  });

  test('allows only one caller to succeed when two requests race on the same pending invitation', async () => {
    const invitationRow = {
      id: 'inv-race',
      token: 'token-race',
      workspaceId: 'ws-1',
      role: ROLES.admin,
      status: 'pending',
      expiresAt: new Date(Date.now() + 60_000),
    };
    const joinedUsers: string[] = [];

    mocks.transaction.mockImplementation(async (fn) => {
      let claimedInTx = false;
      const snapshotStatus = invitationRow.status;

      try {
        return await fn({
          workspaceInvitation: {
            findUnique: async () => ({ ...invitationRow }),
            updateMany: async ({ where, data }: any) => {
              if (
                invitationRow.id === where.id &&
                invitationRow.status === where.status &&
                invitationRow.expiresAt > where.expiresAt.gt
              ) {
                invitationRow.status = data.status;
                claimedInTx = true;
                return { count: 1 };
              }
              return { count: 0 };
            },
          },
          user: {
            update: async ({ where }: any) => {
              joinedUsers.push(where.id);
              return {};
            },
          },
        });
      } catch (err) {
        if (claimedInTx) {
          invitationRow.status = snapshotStatus;
        }
        throw err;
      }
    });

    const results = await Promise.allSettled([
      acceptInvitation('token-race', 'user-a'),
      acceptInvitation('token-race', 'user-b'),
    ]);

    const fulfilled = results.filter((r) => r.status === 'fulfilled');
    const rejected = results.filter((r) => r.status === 'rejected');

    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    expect(joinedUsers).toHaveLength(1);
    expect(invitationRow.status).toBe('accepted');
  });

  test('propagates joinWorkspace failure inside the transaction so the invitation claim rolls back', async () => {
    mocks.txInvitationFindUnique.mockResolvedValue({
      id: 'inv-5',
      token: 'token-5',
      workspaceId: 'ws-1',
      role: ROLES.admin,
      status: 'pending',
      expiresAt: new Date(Date.now() + 60_000),
    });
    mocks.txInvitationUpdateMany.mockResolvedValue({ count: 1 });
    mocks.txUserUpdate.mockRejectedValue(new Error('DB write error'));

    await expect(acceptInvitation('token-5', 'user-5')).rejects.toThrow(
      'Failed to accept invitation: Join Workspace Failed.'
    );
    expect(mocks.txInvitationUpdateMany).toHaveBeenCalledTimes(1);
    expect(mocks.topLevelUserUpdate).not.toHaveBeenCalled();
  });
});
