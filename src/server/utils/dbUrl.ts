import { Prisma } from '@prisma/client';

export interface DatabaseUrlPoolDefaults {
  connectionLimit?: number;
  poolTimeout?: number;
  connectTimeout?: number;
}

const POSTGRES_PROTOCOLS = new Set(['postgres:', 'postgresql:']);

const DATABASE_UNAVAILABLE_PRISMA_CODES = new Set([
  'P1001', // Can't reach database server
  'P1002', // Database server was reached but timed out
  'P1008', // Operations timed out
  'P1017', // Server has closed the connection
  'P2024', // Timed out fetching a new connection from the connection pool
]);

/**
 * Ensures PostgreSQL connection strings have bounded Prisma pool and timeout
 * parameters when not explicitly configured, preventing high-core hosts from
 * triggering oversized default connection pools (num_cpus * 2 + 1).
 */
export function resolveDatabaseUrl(
  rawUrl: string | undefined,
  defaults: DatabaseUrlPoolDefaults = {}
): string | undefined {
  if (!rawUrl) {
    return undefined;
  }

  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return rawUrl;
  }

  if (!POSTGRES_PROTOCOLS.has(parsed.protocol)) {
    return rawUrl;
  }

  if (
    !parsed.searchParams.has('connection_limit') &&
    defaults.connectionLimit &&
    defaults.connectionLimit > 0
  ) {
    parsed.searchParams.set(
      'connection_limit',
      String(defaults.connectionLimit)
    );
  }

  if (
    !parsed.searchParams.has('pool_timeout') &&
    defaults.poolTimeout &&
    defaults.poolTimeout > 0
  ) {
    parsed.searchParams.set('pool_timeout', String(defaults.poolTimeout));
  }

  if (
    !parsed.searchParams.has('connect_timeout') &&
    defaults.connectTimeout &&
    defaults.connectTimeout > 0
  ) {
    parsed.searchParams.set('connect_timeout', String(defaults.connectTimeout));
  }

  return parsed.toString();
}

export function isPrismaError(error: unknown): boolean {
  return (
    error instanceof Prisma.PrismaClientKnownRequestError ||
    error instanceof Prisma.PrismaClientUnknownRequestError ||
    error instanceof Prisma.PrismaClientInitializationError ||
    error instanceof Prisma.PrismaClientRustPanicError ||
    error instanceof Prisma.PrismaClientValidationError
  );
}

export function isDatabaseUnavailableError(error: unknown): boolean {
  if (
    error instanceof Prisma.PrismaClientInitializationError ||
    error instanceof Prisma.PrismaClientRustPanicError
  ) {
    return true;
  }

  if (error instanceof Prisma.PrismaClientKnownRequestError) {
    return DATABASE_UNAVAILABLE_PRISMA_CODES.has(error.code);
  }

  if (error instanceof Prisma.PrismaClientUnknownRequestError) {
    const message = error.message || '';
    return (
      message.includes('57014') ||
      message.includes('53300') ||
      message.includes('statement timeout') ||
      message.includes('too many clients') ||
      message.includes('Connection terminated') ||
      message.includes("Can't reach database server")
    );
  }

  return false;
}
