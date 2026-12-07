import bcryptjs from 'bcryptjs';
import { TRPCError } from '@trpc/server';
import { beforeEach, describe, expect, test, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  userFindUnique: vi.fn(),
}));

vi.mock('./_client.js', () => ({
  prisma: {
    user: {
      findUnique: mocks.userFindUnique,
    },
  },
}));

vi.mock('../utils/prometheus/client.js', () => ({
  promUserCounter: { inc: vi.fn() },
}));

import { authUser } from './user.js';

describe('authUser credential verification', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    vi.clearAllMocks();
  });

  test('returns identical UNAUTHORIZED error and still compares password when username does not exist', async () => {
    const compareSpy = vi.spyOn(bcryptjs, 'compare');
    mocks.userFindUnique.mockResolvedValueOnce(null);

    await expect(
      authUser('nonexistent-user', 'wrong-password')
    ).rejects.toSatisfy(
      (err: unknown) =>
        err instanceof TRPCError &&
        err.code === 'UNAUTHORIZED' &&
        err.message === 'Invalid credentials'
    );
    expect(compareSpy).toHaveBeenCalledTimes(1);

    const passwordHash = await bcryptjs.hash('correct-password', 10);
    mocks.userFindUnique.mockResolvedValueOnce({
      id: 'user-1',
      username: 'admin',
      password: passwordHash,
      role: 'admin',
    });

    await expect(authUser('admin', 'wrong-password')).rejects.toSatisfy(
      (err: unknown) =>
        err instanceof TRPCError &&
        err.code === 'UNAUTHORIZED' &&
        err.message === 'Invalid credentials'
    );
    expect(compareSpy).toHaveBeenCalledTimes(2);

    mocks.userFindUnique.mockResolvedValueOnce({
      id: 'user-2',
      username: 'oauth-empty-pass',
      password: '',
      role: 'user',
    });

    await expect(
      authUser('oauth-empty-pass', 'wrong-password')
    ).rejects.toSatisfy(
      (err: unknown) =>
        err instanceof TRPCError &&
        err.code === 'UNAUTHORIZED' &&
        err.message === 'Invalid credentials'
    );
    expect(compareSpy).toHaveBeenCalledTimes(3);
    expect(compareSpy.mock.calls[2][1]).toMatch(/^\$2a\$10\$/);
  });

  test('returns authenticated user without password hash when credentials match', async () => {
    const passwordHash = await bcryptjs.hash('correct-password', 10);
    mocks.userFindUnique.mockResolvedValueOnce({
      id: 'user-1',
      username: 'admin',
      password: passwordHash,
      role: 'admin',
    });

    const authenticated = await authUser('admin', 'correct-password');
    expect(authenticated).toEqual({
      id: 'user-1',
      username: 'admin',
      role: 'admin',
    });
    expect('password' in authenticated).toBe(false);
  });
});
