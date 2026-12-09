import { afterEach, describe, expect, test, vi } from 'vitest';
import jwt from 'jsonwebtoken';

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
});

describe('DISABLE_AUTH_RATE', () => {
  test.each([
    [undefined, true],
    ['', true],
    ['true', false],
    ['false', true],
    ['1', false],
    ['0', true],
  ])('uses %s to set rateLimitEnabled=%s', async (value, expected) => {
    vi.stubEnv('DISABLE_AUTH_RATE', value);
    vi.resetModules();

    const { env } = await import('./env.js');

    expect(env.auth.rateLimitEnabled).toBe(expected);
  });
});

describe('JWT_SECRET', () => {
  test.each([
    'replace-me-with-a-random-string',
    'replace-with-random-string',
  ])(
    'rejects tokens signed with the example placeholder %s',
    async (placeholder) => {
      vi.stubEnv('JWT_SECRET', placeholder);
      vi.resetModules();

      const { env } = await import('./env.js');
      const token = jwt.sign({ id: 'test-user' }, placeholder);

      expect(() => jwt.verify(token, env.jwtSecret)).toThrow(
        'invalid signature'
      );
      expect(env.jwtSecret).toMatch(/^[a-f0-9]{64}$/);
    }
  );

  test.each([undefined, ''])(
    'generates a new secret on startup when configured as %s',
    async (value) => {
      vi.stubEnv('JWT_SECRET', value);
      vi.resetModules();

      const { env } = await import('./env.js');
      const token = jwt.sign({ id: 'test-user' }, env.jwtSecret);

      expect(env.jwtSecret).toMatch(/^[a-f0-9]{64}$/);
      expect(jwt.verify(token, env.jwtSecret)).toMatchObject({
        id: 'test-user',
      });

      vi.resetModules();
      const { env: restartedEnv } = await import('./env.js');

      expect(restartedEnv.jwtSecret).not.toBe(env.jwtSecret);
    }
  );

  test('preserves a custom secret exactly', async () => {
    const secret = ' custom-deployment-secret ';
    vi.stubEnv('JWT_SECRET', secret);
    vi.resetModules();

    const { env } = await import('./env.js');

    expect(env.jwtSecret).toBe(secret);
  });
});

describe('AUDIT_LOG_RETENTION_DAYS', () => {
  test('defaults to 30 days', async () => {
    vi.stubEnv('AUDIT_LOG_RETENTION_DAYS', '');
    vi.resetModules();

    const { env } = await import('./env.js');

    expect(env.auditLogRetentionDays).toBe(30);
  });

  test('accepts a positive integer', async () => {
    vi.stubEnv('AUDIT_LOG_RETENTION_DAYS', '45');
    vi.resetModules();

    const { env } = await import('./env.js');

    expect(env.auditLogRetentionDays).toBe(45);
  });

  test.each(['0', '-1', '1.5', 'invalid'])(
    'falls back to 30 days for invalid value %s',
    async (value) => {
      vi.stubEnv('AUDIT_LOG_RETENTION_DAYS', value);
      vi.resetModules();

      const { env } = await import('./env.js');

      expect(env.auditLogRetentionDays).toBe(30);
    }
  );
});

describe('ANALYTICS_EVENT_RETENTION_DAYS', () => {
  test.each([undefined, '', '   '])(
    'defaults to disabled (0) for empty value %s',
    async (value) => {
      vi.stubEnv('ANALYTICS_EVENT_RETENTION_DAYS', value);
      vi.resetModules();

      const { env } = await import('./env.js');

      expect(env.analyticsEventRetentionDays).toBe(0);
    }
  );

  test.each([
    ['30', 30],
    [' 90 ', 90],
    ['36500', 36500],
  ])('accepts positive integer %s', async (value, expected) => {
    vi.stubEnv('ANALYTICS_EVENT_RETENTION_DAYS', value);
    vi.resetModules();

    const { env } = await import('./env.js');

    expect(env.analyticsEventRetentionDays).toBe(expected);
  });

  test.each([
    '0',
    '-1',
    '1.5',
    '1e2',
    '30d',
    'invalid',
    '36501',
    '999999999',
    '9007199254740992',
  ])('falls back to disabled (0) for invalid value %s', async (value) => {
      vi.stubEnv('ANALYTICS_EVENT_RETENTION_DAYS', value);
      vi.resetModules();

      const { env } = await import('./env.js');

      expect(env.analyticsEventRetentionDays).toBe(0);
    }
  );
});
