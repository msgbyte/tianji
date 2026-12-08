import { ROLES, SYSTEM_ROLES } from '@tianji/shared';
import { beforeEach, describe, expect, test, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  verifyUserApiKey: vi.fn(),
  jwtVerify: vi.fn(),
  getSession: vi.fn(),
}));

vi.mock('../model/user.js', () => ({
  verifyUserApiKey: mocks.verifyUserApiKey,
}));
vi.mock('./auth.js', () => ({
  jwtVerify: mocks.jwtVerify,
}));
vi.mock('@auth/express', () => ({
  getSession: mocks.getSession,
}));
vi.mock('../model/auth.js', () => ({
  authConfig: {},
}));

const { auth } = await import('./authjs.js');

function createRes() {
  const res: any = {
    statusCode: 200,
    body: undefined,
    status(code: number) {
      this.statusCode = code;
      return this;
    },
    json(payload: unknown) {
      this.body = payload;
      return this;
    },
  };
  return res;
}

describe('auth express middleware', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  test('attaches API key scope and downgrades system role for scoped keys', async () => {
    mocks.verifyUserApiKey.mockResolvedValueOnce({
      id: 'user-1',
      username: 'alice',
      role: SYSTEM_ROLES.admin,
      apiKeyRole: ROLES.readOnly,
      apiKeyWorkspaceId: 'ws-1',
    });

    const req: any = {
      headers: { authorization: 'Bearer sk_scoped' },
    };
    const res = createRes();
    const next = vi.fn();

    await auth()(req, res, next);

    expect(next).toHaveBeenCalledOnce();
    expect(req.user).toEqual({
      id: 'user-1',
      username: 'alice',
      role: SYSTEM_ROLES.user,
      apiKeyRole: ROLES.readOnly,
      apiKeyWorkspaceId: 'ws-1',
    });
  });

  test('returns 401 for invalid or expired API keys instead of 500', async () => {
    mocks.verifyUserApiKey.mockRejectedValueOnce(
      Object.assign(new Error('Invalid API key.'), { status: 401 })
    );

    const req: any = {
      headers: { authorization: 'Bearer sk_invalid' },
    };
    const res = createRes();
    const next = vi.fn();

    await auth()(req, res, next);

    expect(next).not.toHaveBeenCalled();
    expect(res.statusCode).toBe(401);
    expect(res.body).toEqual({ message: 'Invalid API key.' });
  });
});
