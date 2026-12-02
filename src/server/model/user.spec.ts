import bcryptjs from 'bcryptjs';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { md5, sha256 } from '../utils/common.js';

const mocks = vi.hoisted(() => ({
  userCount: vi.fn(),
  userCreate: vi.fn(),
  workspaceCreate: vi.fn(),
  userApiKeyCreate: vi.fn(),
  transaction: vi.fn(),
}));

vi.mock('./_client.js', () => ({
  prisma: {
    user: {
      count: mocks.userCount,
      create: mocks.userCreate,
    },
    workspace: {
      create: mocks.workspaceCreate,
    },
    userApiKey: {
      create: mocks.userApiKeyCreate,
    },
    $transaction: mocks.transaction,
  },
}));

vi.mock('../utils/prometheus/client.js', () => ({
  promUserCounter: { inc: vi.fn() },
}));

import { createUserWithAuthjs, generateUserApiKey } from './user.js';

describe('user credential generation', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    vi.clearAllMocks();
    mocks.userApiKeyCreate.mockImplementation(async ({ data }) => data);
    mocks.userCount.mockResolvedValue(0);
    mocks.workspaceCreate.mockResolvedValue({ id: 'clnzoxcy10001vy2ohi4obbi0' });
    mocks.userCreate.mockImplementation(async ({ data }) => ({
      id: 'user-1',
      ...data,
    }));
    mocks.transaction.mockImplementation(async (fn) =>
      fn({
        workspace: {
          create: mocks.workspaceCreate,
          findUnique: vi.fn(),
        },
        user: {
          create: mocks.userCreate,
        },
      })
    );
  });

  test('generateUserApiKey uses CSPRNG entropy instead of Date.now()', async () => {
    const fixedNow = 1700000000000;
    vi.spyOn(Date, 'now').mockReturnValue(fixedNow);

    const key1 = await generateUserApiKey('user-1');
    const key2 = await generateUserApiKey('user-1');
    const predictableKey = `sk_${sha256(`user-1.${fixedNow}`)}`;

    expect(key1).toMatch(/^sk_[0-9a-f]{64}$/);
    expect(key2).toMatch(/^sk_[0-9a-f]{64}$/);
    expect(key1).not.toBe(predictableKey);
    expect(key2).not.toBe(predictableKey);
    expect(key1).not.toBe(key2);
  });

  test('createUserWithAuthjs does not derive password from Date.now()', async () => {
    const fixedNow = 1700000000000;
    vi.spyOn(Date, 'now').mockReturnValue(fixedNow);

    const created = await createUserWithAuthjs({
      email: 'oauth@example.com',
      emailVerified: new Date(fixedNow),
      name: 'OAuth User',
      image: null,
    });

    const storedHash = (created as any).password as string;
    expect(storedHash).toBeTruthy();
    const matchesPredictable = await bcryptjs.compare(
      md5(String(fixedNow)),
      storedHash
    );
    expect(matchesPredictable).toBe(false);
  });
});
