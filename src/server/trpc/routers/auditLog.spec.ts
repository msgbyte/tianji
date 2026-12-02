import { ROLES } from '@tianji/shared';
import { beforeEach, describe, expect, test, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  jwtVerify: vi.fn(),
  getWorkspaceUser: vi.fn(),
  fetchDataByCursor: vi.fn(),
}));

vi.mock('../../middleware/auth.js', () => ({
  jwtVerify: mocks.jwtVerify,
}));
vi.mock('../../model/auth.js', () => ({ authConfig: {} }));
vi.mock('../../model/user.js', () => ({ verifyUserApiKey: vi.fn() }));
vi.mock('../../model/workspace.js', () => ({
  getWorkspaceUser: mocks.getWorkspaceUser,
}));
vi.mock('../../model/auditLog.js', () => ({
  createWorkspaceMutationAuditLog: vi.fn(),
}));
vi.mock('../../model/_client.js', () => ({
  prisma: { workspaceAuditLog: {} },
}));
vi.mock('../../utils/prisma.js', () => ({
  fetchDataByCursor: mocks.fetchDataByCursor,
}));
vi.mock('../../utils/prometheus/client.js', () => ({
  promTrpcRequest: { startTimer: vi.fn(() => vi.fn()) },
}));

const { auditLogRouter } = await import('./auditLog.js');

const workspaceId = 'clnzoxcy10001vy2ohi4obbi0';

function createCaller() {
  return auditLogRouter.createCaller({
    token: 'valid-jwt',
    timezone: 'utc',
    language: 'en',
    req: {} as any,
    origin: '',
  });
}

describe('auditLogRouter.fetchByCursor', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.jwtVerify.mockReturnValue({
      id: 'user-1',
      username: 'member',
      role: 'user',
    });
    mocks.fetchDataByCursor.mockResolvedValue({
      items: [],
      nextCursor: undefined,
    });
  });

  test.each([null, { role: ROLES.readOnly }, { role: ROLES.write }])(
    'rejects non-admin workspace role %o with FORBIDDEN',
    async (membership) => {
      mocks.getWorkspaceUser.mockResolvedValue(membership);

      await expect(
        createCaller().fetchByCursor({ workspaceId })
      ).rejects.toMatchObject({ code: 'FORBIDDEN' });
      expect(mocks.fetchDataByCursor).not.toHaveBeenCalled();
    }
  );

  test.each([ROLES.admin, ROLES.owner])(
    'allows %s workspace role to fetch audit logs',
    async (role) => {
      mocks.getWorkspaceUser.mockResolvedValue({ role });

      const result = await createCaller().fetchByCursor({ workspaceId });

      expect(result).toEqual({ items: [], nextCursor: undefined });
      expect(mocks.fetchDataByCursor).toHaveBeenCalledTimes(1);
    }
  );
});
