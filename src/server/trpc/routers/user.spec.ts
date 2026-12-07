import { TRPCError } from '@trpc/server';
import { beforeEach, expect, test, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  authUser: vi.fn(),
  authUserWithToken: vi.fn(),
  createAuditLog: vi.fn(),
  createUser: vi.fn(),
  getUserCount: vi.fn(),
}));

vi.mock('../../model/user.js', () => ({
  authUser: mocks.authUser,
  authUserWithToken: mocks.authUserWithToken,
  changeUserPassword: vi.fn(),
  createAdminUser: vi.fn(),
  createUser: mocks.createUser,
  generateUserApiKey: vi.fn(),
  getUserCount: mocks.getUserCount,
  getUserInfo: vi.fn(),
  verifyUserApiKey: vi.fn(),
}));
vi.mock('../../middleware/auth.js', () => ({
  jwtSign: vi.fn(() => 'new-token'),
  jwtVerify: vi.fn(),
}));
vi.mock('../../model/auditLog.js', () => ({
  createAuditLog: mocks.createAuditLog,
}));
vi.mock('../../model/auth.js', () => ({ authConfig: {} }));
vi.mock('../../model/_client.js', () => ({ prisma: {} }));
vi.mock('../../model/workspace.js', () => ({ getWorkspaceUser: vi.fn() }));
vi.mock('../../utils/env.js', () => ({ env: { allowRegister: true } }));
vi.mock('../../utils/prometheus/client.js', () => ({
  promTrpcRequest: { startTimer: vi.fn(() => vi.fn()) },
}));

const { userRouter } = await import('./user.js');

beforeEach(() => {
  vi.clearAllMocks();
});

test('propagates UNAUTHORIZED without distinguishing account existence on user.login', async () => {
  mocks.authUser.mockRejectedValue(
    new TRPCError({
      code: 'UNAUTHORIZED',
      message: 'Invalid credentials',
    })
  );

  const caller = userRouter.createCaller({
    token: '',
    timezone: 'utc',
    language: 'en',
    req: {} as any,
    origin: '',
  });

  await expect(
    caller.login({ username: 'admin', password: 'wrong-password' })
  ).rejects.toMatchObject({
    code: 'UNAUTHORIZED',
    message: 'Invalid credentials',
  });
  expect(mocks.createAuditLog).not.toHaveBeenCalled();
});
