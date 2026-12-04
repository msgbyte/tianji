import { Prisma } from '@prisma/client';
import { describe, expect, test } from 'vitest';
import {
  isDatabaseUnavailableError,
  isPrismaError,
  resolveDatabaseUrl,
} from './dbUrl.js';

describe('resolveDatabaseUrl', () => {
  test('returns undefined when raw URL is missing', () => {
    expect(resolveDatabaseUrl(undefined, { connectionLimit: 20 })).toBeUndefined();
    expect(resolveDatabaseUrl('', { connectionLimit: 20 })).toBeUndefined();
  });

  test('appends default pool and timeout params while preserving existing query params', () => {
    const resolved = resolveDatabaseUrl(
      'postgresql://user:p%40ss@db.example.com:5432/tianji?schema=public&sslmode=require',
      {
        connectionLimit: 20,
        poolTimeout: 20,
        connectTimeout: 15,
      }
    );

    expect(resolved).toBeDefined();
    const parsed = new URL(resolved!);
    expect(parsed.username).toBe('user');
    expect(parsed.password).toBe('p%40ss');
    expect(parsed.searchParams.get('schema')).toBe('public');
    expect(parsed.searchParams.get('sslmode')).toBe('require');
    expect(parsed.searchParams.get('connection_limit')).toBe('20');
    expect(parsed.searchParams.get('pool_timeout')).toBe('20');
    expect(parsed.searchParams.get('connect_timeout')).toBe('15');
  });

  test('does not override explicit pool or timeout params already in DATABASE_URL', () => {
    const resolved = resolveDatabaseUrl(
      'postgres://user:pass@db.example.com:5432/tianji?connection_limit=50&pool_timeout=5&connect_timeout=8&pgbouncer=true',
      {
        connectionLimit: 20,
        poolTimeout: 20,
        connectTimeout: 15,
      }
    );

    const parsed = new URL(resolved!);
    expect(parsed.searchParams.get('connection_limit')).toBe('50');
    expect(parsed.searchParams.get('pool_timeout')).toBe('5');
    expect(parsed.searchParams.get('connect_timeout')).toBe('8');
    expect(parsed.searchParams.get('pgbouncer')).toBe('true');
  });

  test('returns non-postgres or malformed URLs unchanged', () => {
    expect(
      resolveDatabaseUrl('mysql://user:pass@localhost:3306/db', {
        connectionLimit: 20,
      })
    ).toBe('mysql://user:pass@localhost:3306/db');
    expect(
      resolveDatabaseUrl('not-a-valid-url', { connectionLimit: 20 })
    ).toBe('not-a-valid-url');
  });
});

describe('database error classification', () => {
  test.each(['P2024', 'P1001', 'P1002', 'P1008', 'P1017'])(
    'treats Prisma %s as database unavailable',
    (code) => {
      const error = new Prisma.PrismaClientKnownRequestError(
        'Database failure',
        {
          code,
          clientVersion: Prisma.prismaVersion.client,
        }
      );
      expect(isDatabaseUnavailableError(error)).toBe(true);
      expect(isPrismaError(error)).toBe(true);
    }
  );

  test('treats initialization, rust panic, and Postgres timeout errors as unavailable', () => {
    const initError = new Prisma.PrismaClientInitializationError(
      "Can't reach database server",
      Prisma.prismaVersion.client
    );
    const timeoutError = new Prisma.PrismaClientUnknownRequestError(
      'PostgresError { code: "57014", message: "canceling statement due to statement timeout" }',
      { clientVersion: Prisma.prismaVersion.client }
    );

    expect(isDatabaseUnavailableError(initError)).toBe(true);
    expect(isDatabaseUnavailableError(timeoutError)).toBe(true);
    expect(isPrismaError(initError)).toBe(true);
    expect(isPrismaError(timeoutError)).toBe(true);
  });

  test('does not misclassify constraint or client validation errors as unavailable', () => {
    const uniqueConflict = new Prisma.PrismaClientKnownRequestError(
      'Unique constraint failed',
      {
        code: 'P2002',
        clientVersion: Prisma.prismaVersion.client,
      }
    );
    const clientError = new Error('Invalid website ID.');

    expect(isDatabaseUnavailableError(uniqueConflict)).toBe(false);
    expect(isPrismaError(uniqueConflict)).toBe(true);
    expect(isDatabaseUnavailableError(clientError)).toBe(false);
    expect(isPrismaError(clientError)).toBe(false);
  });
});
