import { ROLES } from '@tianji/shared';
import { createId } from '@paralleldrive/cuid2';
import { beforeEach, expect, test, vi } from 'vitest';
import { workspaceEventBus } from '../../ws/shared.js';

const mocks = vi.hoisted(() => ({
  getSession: vi.fn(),
  getWorkspaceUser: vi.fn(),
  verifyUserApiKey: vi.fn(),
  findUser: vi.fn(),
  findMember: vi.fn(),
  updateMember: vi.fn(),
  deleteMembers: vi.fn(),
  updateUsers: vi.fn(),
  joinWorkspace: vi.fn(),
  createInvitation: vi.fn(),
  sendInvitationEmail: vi.fn(),
  audit: vi.fn(),
  memberRemoved: vi.fn(),
}));

vi.mock('@auth/express', () => ({
  getSession: mocks.getSession,
}));
vi.mock('../../middleware/auth.js', () => ({
  jwtVerify: () => ({ id: 'actor-id', username: 'actor', role: 'user' }),
}));
vi.mock('../../model/auth.js', () => ({ authConfig: {} }));
vi.mock('../../model/user.js', () => ({
  createUserSelect: {},
  joinWorkspace: mocks.joinWorkspace,
  verifyUserApiKey: mocks.verifyUserApiKey,
}));
vi.mock('../../model/_client.js', () => {
  const db = {
    user: { findFirst: mocks.findUser, updateMany: mocks.updateUsers },
    workspacesOnUsers: {
      findUnique: mocks.findMember,
      update: mocks.updateMember,
      deleteMany: mocks.deleteMembers,
    },
    workspaceAuditLog: { create: mocks.audit },
  };
  return {
    prisma: { ...db, $transaction: (run: (tx: typeof db) => unknown) => run(db) },
  };
});
vi.mock('../../model/workspace.js', () => ({
  getWorkspaceUser: mocks.getWorkspaceUser,
  clearWorkspaceSettingsCache: vi.fn(),
  getWorkspaceServiceCount: vi.fn(),
}));
vi.mock('../../model/auditLog.js', () => ({
  createAuditLog: mocks.audit,
  createWorkspaceMutationAuditLog: mocks.audit,
}));
vi.mock('../../model/invitation.js', () => ({
  acceptInvitation: vi.fn(),
  createWorkspaceInvitation: mocks.createInvitation,
  sendInvitationEmail: mocks.sendInvitationEmail,
}));
vi.mock('../../model/serverStatus.js', () => ({ getServerCount: vi.fn() }));
vi.mock('../../model/monitor/index.js', () => ({ monitorManager: {} }));
vi.mock('../../model/workspace/config.js', () => ({
  getWorkspaceConfig: vi.fn(),
  setWorkspaceConfig: vi.fn(),
}));
vi.mock('../../model/billing/workspace.js', () => ({
  checkWorkspaceUsageAndUpdateStatus: vi.fn(),
}));
vi.mock('../../utils/prometheus/client.js', () => ({
  promTrpcRequest: { startTimer: () => vi.fn() },
  promWorkspaceCounter: { inc: vi.fn() },
}));

const { workspaceRouter } = await import('./workspace.js');
const { router } = await import('../trpc.js');
const caller = router({ workspace: workspaceRouter }).createCaller({
  token: 'test-token',
  timezone: 'utc',
  language: 'en',
  req: { protocol: 'https', get: () => 'example.com' } as any,
  origin: '',
}).workspace;

beforeEach(() => {
  vi.resetAllMocks();
  mocks.getSession.mockResolvedValue(null);
  mocks.getWorkspaceUser.mockResolvedValue({ role: ROLES.admin });
  mocks.createInvitation.mockResolvedValue({ id: 'invitation-id' });
  workspaceEventBus.on('memberRemoved', mocks.memberRemoved);
  return () => {
    workspaceEventBus.off('memberRemoved', mocks.memberRemoved);
  };
});

test.each([true, false])(
  'invites a write member (existing user: %s)',
  async (existing) => {
    const workspaceId = createId();
    const emailOrId = 'member@example.com';
    mocks.findUser.mockResolvedValue(existing ? { id: 'member-id' } : null);

    await caller.invite({ workspaceId, emailOrId, role: ROLES.write });

    if (existing) {
      expect(mocks.joinWorkspace).toHaveBeenCalledWith(
        'member-id',
        workspaceId,
        ROLES.write
      );
    } else {
      expect(mocks.createInvitation).toHaveBeenCalledWith(
        workspaceId,
        'actor-id',
        emailOrId,
        ROLES.write
      );
      expect(mocks.sendInvitationEmail).toHaveBeenCalledWith(
        'invitation-id',
        'https://example.com'
      );
    }
    expect(mocks.audit).toHaveBeenCalledOnce();
  }
);

test.each([ROLES.readOnly, ROLES.write])(
  '%s cannot invite or change member roles',
  async (role) => {
    mocks.getWorkspaceUser.mockResolvedValue({ role });
    const workspaceId = createId();
    await expect(
      caller.invite({
        workspaceId,
        emailOrId: 'member@example.com',
        role: ROLES.write,
      })
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(
      caller.updateMemberRole({
        workspaceId,
        userId: 'member-id',
        role: ROLES.admin,
      })
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect(mocks.joinWorkspace).not.toHaveBeenCalled();
    expect(mocks.createInvitation).not.toHaveBeenCalled();
    expect(mocks.updateMember).not.toHaveBeenCalled();
    expect(mocks.audit).not.toHaveBeenCalled();
  }
);

test('an owner can assign the write role to an existing member', async () => {
  const workspaceId = createId();
  mocks.getWorkspaceUser.mockResolvedValue({ role: ROLES.owner });
  mocks.findMember.mockResolvedValue({ role: ROLES.readOnly });
  await caller.updateMemberRole({
    workspaceId,
    userId: 'member-id',
    role: ROLES.write,
  });
  expect(mocks.updateMember).toHaveBeenCalledWith({
    where: { userId_workspaceId: { userId: 'member-id', workspaceId } },
    data: { role: ROLES.write },
  });
  expect(mocks.audit).toHaveBeenCalledOnce();
});

test('an owner removes only the selected membership and records one audit entry', async () => {
  const workspaceId = createId();
  const targetUserId = createId();
  mocks.getWorkspaceUser.mockResolvedValue({ role: ROLES.owner });
  mocks.deleteMembers.mockResolvedValue({ count: 1 });

  await expect(caller.kick({ workspaceId, targetUserId })).resolves.toEqual({
    userId: targetUserId,
  });

  expect(mocks.deleteMembers).toHaveBeenCalledWith({
    where: { workspaceId, userId: targetUserId, role: { not: ROLES.owner } },
  });
  expect(mocks.updateUsers).toHaveBeenCalledWith({
    where: { id: targetUserId, currentWorkspaceId: workspaceId },
    data: { currentWorkspaceId: null },
  });
  expect(mocks.audit).toHaveBeenCalledOnce();
  expect(mocks.audit).toHaveBeenCalledWith({
    data: {
      workspaceId,
      relatedId: targetUserId,
      relatedType: 'User',
      content: expect.stringContaining('actor-id'),
    },
  });
  expect(mocks.memberRemoved).toHaveBeenCalledOnce();
  expect(mocks.memberRemoved).toHaveBeenCalledWith(workspaceId, targetUserId);
});

test('keeps member sessions active when the removal transaction fails', async () => {
  mocks.getWorkspaceUser.mockResolvedValue({ role: ROLES.owner });
  mocks.deleteMembers.mockResolvedValue({ count: 1 });
  mocks.audit.mockRejectedValueOnce(new Error('Audit write failed'));

  await expect(
    caller.kick({ workspaceId: createId(), targetUserId: createId() })
  ).rejects.toThrow('Audit write failed');
  expect(mocks.memberRemoved).not.toHaveBeenCalled();
});

test.each([ROLES.admin, ROLES.write, ROLES.readOnly])(
  '%s cannot remove a member',
  async (role) => {
    mocks.getWorkspaceUser.mockResolvedValue({ role });
    await expect(
      caller.kick({ workspaceId: createId(), targetUserId: createId() })
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect(mocks.deleteMembers).not.toHaveBeenCalled();
    expect(mocks.audit).not.toHaveBeenCalled();
  }
);

test('an owner cannot remove themselves', async () => {
  mocks.getWorkspaceUser.mockResolvedValue({ role: ROLES.owner });
  await expect(
    caller.kick({ workspaceId: createId(), targetUserId: 'actor-id' })
  ).rejects.toMatchObject({ code: 'FORBIDDEN' });
  expect(mocks.deleteMembers).not.toHaveBeenCalled();
  expect(mocks.audit).not.toHaveBeenCalled();
});

test.each([
  [{ role: ROLES.owner }, 'FORBIDDEN'],
  [null, 'NOT_FOUND'],
] as const)('rejects removal of %j with %s', async (member, code) => {
  mocks.getWorkspaceUser.mockResolvedValue({ role: ROLES.owner });
  mocks.deleteMembers.mockResolvedValue({ count: 0 });
  mocks.findMember.mockResolvedValue(member);
  await expect(
    caller.kick({ workspaceId: createId(), targetUserId: createId() })
  ).rejects.toMatchObject({ code });
  expect(mocks.updateUsers).not.toHaveBeenCalled();
  expect(mocks.audit).not.toHaveBeenCalled();
  expect(mocks.memberRemoved).not.toHaveBeenCalled();
});

test('trims whitespace when inviting an existing user by User ID', async () => {
  const workspaceId = createId();
  const targetUserId = createId();
  mocks.findUser.mockResolvedValue({ id: targetUserId });
  mocks.findMember.mockResolvedValue(null);

  await caller.invite({
    workspaceId,
    emailOrId: `  ${targetUserId}  `,
    role: ROLES.write,
  });

  expect(mocks.findUser).toHaveBeenCalledWith({
    where: {
      OR: [{ email: targetUserId }, { id: targetUserId }],
    },
  });
  expect(mocks.joinWorkspace).toHaveBeenCalledWith(
    targetUserId,
    workspaceId,
    ROLES.write
  );
  expect(mocks.audit).toHaveBeenCalledOnce();
});

test('rejects inviting a user who is already a workspace member', async () => {
  const workspaceId = createId();
  const targetUserId = createId();
  mocks.findUser.mockResolvedValue({ id: targetUserId });
  mocks.findMember.mockResolvedValue({ role: ROLES.readOnly });

  await expect(
    caller.invite({
      workspaceId,
      emailOrId: targetUserId,
      role: ROLES.write,
    })
  ).rejects.toMatchObject({
    code: 'CONFLICT',
    message: 'This user is already a member of this workspace',
  });

  expect(mocks.joinWorkspace).not.toHaveBeenCalled();
  expect(mocks.audit).not.toHaveBeenCalled();
});

test('rejects whitespace-only emailOrId', async () => {
  const workspaceId = createId();

  await expect(
    caller.invite({
      workspaceId,
      emailOrId: '   ',
      role: ROLES.readOnly,
    })
  ).rejects.toMatchObject({ code: 'BAD_REQUEST' });

  expect(mocks.findUser).not.toHaveBeenCalled();
  expect(mocks.joinWorkspace).not.toHaveBeenCalled();
});

test('non-owner admin cannot invite a member with the admin role', async () => {
  const workspaceId = createId();
  mocks.getWorkspaceUser.mockResolvedValue({ role: ROLES.admin });
  mocks.findMember.mockResolvedValue({ role: ROLES.admin });

  await expect(
    caller.invite({
      workspaceId,
      emailOrId: createId(),
      role: ROLES.admin,
    })
  ).rejects.toMatchObject({
    code: 'FORBIDDEN',
    message: 'You do not have permission to invite members to this workspace',
  });

  expect(mocks.findUser).not.toHaveBeenCalled();
  expect(mocks.joinWorkspace).not.toHaveBeenCalled();
  expect(mocks.audit).not.toHaveBeenCalled();
});

test('owner using an admin API key cannot invite another admin', async () => {
  const workspaceId = createId();
  mocks.getWorkspaceUser.mockResolvedValue({ role: ROLES.owner });
  mocks.findMember.mockResolvedValue({ role: ROLES.owner });
  mocks.verifyUserApiKey.mockResolvedValueOnce({
    id: 'actor-id',
    username: 'actor',
    role: 'admin',
    apiKeyRole: ROLES.admin,
    apiKeyWorkspaceId: null,
  });

  const apiKeyCaller = router({ workspace: workspaceRouter }).createCaller({
    token: 'sk_admin_key',
    timezone: 'utc',
    language: 'en',
    req: {} as any,
    origin: '',
  }).workspace;

  await expect(
    apiKeyCaller.invite({
      workspaceId,
      emailOrId: createId(),
      role: ROLES.admin,
    })
  ).rejects.toMatchObject({ code: 'FORBIDDEN' });
});

test('readOnly or workspace-scoped API keys cannot perform account-level workspace mutations', async () => {
  mocks.verifyUserApiKey.mockResolvedValueOnce({
    id: 'actor-id',
    username: 'actor',
    role: 'admin',
    apiKeyRole: ROLES.readOnly,
    apiKeyWorkspaceId: null,
  });
  const readOnlyCaller = router({ workspace: workspaceRouter }).createCaller({
    token: 'sk_ro_key',
    timezone: 'utc',
    language: 'en',
    req: {} as any,
    origin: '',
  }).workspace;
  await expect(
    readOnlyCaller.create({ name: 'New Workspace' })
  ).rejects.toMatchObject({ code: 'FORBIDDEN' });

  mocks.verifyUserApiKey.mockResolvedValueOnce({
    id: 'actor-id',
    username: 'actor',
    role: 'admin',
    apiKeyRole: ROLES.owner,
    apiKeyWorkspaceId: createId(),
  });
  const scopedCaller = router({ workspace: workspaceRouter }).createCaller({
    token: 'sk_ws_key',
    timezone: 'utc',
    language: 'en',
    req: {} as any,
    origin: '',
  }).workspace;
  await expect(
    scopedCaller.switch({ workspaceId: createId() })
  ).rejects.toMatchObject({ code: 'FORBIDDEN' });
});

test('getUserWorkspaceRole rejects unauthenticated and cross-workspace callers and allows workspace members', async () => {
  const workspaceId = createId();
  const otherWorkspaceId = createId();
  const targetUserId = createId();

  const anonCaller = router({ workspace: workspaceRouter }).createCaller({
    token: '',
    timezone: 'utc',
    language: 'en',
    req: {} as any,
    origin: '',
  }).workspace;

  await expect(
    anonCaller.getUserWorkspaceRole({ workspaceId, userId: targetUserId })
  ).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
  expect(mocks.findMember).not.toHaveBeenCalled();

  mocks.getWorkspaceUser.mockResolvedValueOnce(null);
  await expect(
    caller.getUserWorkspaceRole({ workspaceId, userId: targetUserId })
  ).rejects.toMatchObject({ code: 'FORBIDDEN' });
  expect(mocks.findMember).not.toHaveBeenCalled();

  mocks.verifyUserApiKey.mockResolvedValueOnce({
    id: 'actor-id',
    username: 'actor',
    role: 'user',
    apiKeyRole: ROLES.readOnly,
    apiKeyWorkspaceId: otherWorkspaceId,
  });
  const scopedKeyCaller = router({ workspace: workspaceRouter }).createCaller({
    token: 'sk_other_workspace_key',
    timezone: 'utc',
    language: 'en',
    req: {} as any,
    origin: '',
  }).workspace;

  await expect(
    scopedKeyCaller.getUserWorkspaceRole({ workspaceId, userId: targetUserId })
  ).rejects.toMatchObject({ code: 'FORBIDDEN' });
  expect(mocks.findMember).not.toHaveBeenCalled();

  mocks.getWorkspaceUser.mockResolvedValueOnce({ role: ROLES.readOnly });
  mocks.findMember.mockResolvedValueOnce({ role: ROLES.write });
  await expect(
    caller.getUserWorkspaceRole({ workspaceId, userId: targetUserId })
  ).resolves.toBe(ROLES.write);

  mocks.getWorkspaceUser.mockResolvedValueOnce({ role: ROLES.readOnly });
  mocks.findMember.mockResolvedValueOnce(null);
  await expect(
    caller.getUserWorkspaceRole({ workspaceId, userId: targetUserId })
  ).resolves.toBeNull();
});
