import net, { isIP } from 'node:net';
import { z } from 'zod';
import {
  createPool as createMysqlPool,
  Pool as MysqlPool,
  PoolOptions as MysqlPoolOptions,
  createConnection as createMysqlConnection,
  ConnectionOptions as MysqlConnectionOptions,
} from 'mysql2/promise';
import pg from 'pg';
import { env } from '../../../utils/env.js';
import { Prisma, WarehouseDatabaseTable } from '@prisma/client';
import { flatten, get, uniqBy } from 'lodash-es';
import { prisma } from '../../_client.js';
import {
  warehouseInsightsApplicationSchema,
  warehouseLongTableInsightsApplicationSchema,
  warehouseWideTableInsightsApplicationSchema,
} from '@tianji/shared';
import { getWorkspaceConfig } from '../../workspace/config.js';
import { INIT_WORKSPACE_ID } from '../../../utils/const.js';
import {
  assertSafeIpAddress,
  createSafeLookup,
  isPrivateNetworkAllowed,
  resolveSafeAddresses,
  SsrfBlockedError,
  type OutboundUrlOptions,
} from '../../../utils/ssrf.js';

export type WarehouseDriver = 'mysql' | 'postgresql';

/**
 * Detect driver from connection URL protocol
 */
export function detectDriverFromUrl(url: string): WarehouseDriver {
  try {
    const parsed = new URL(url);
    const protocol = parsed.protocol.replace(/:$/, '').toLowerCase();
    if (protocol === 'postgresql' || protocol === 'postgres') {
      return 'postgresql';
    }
    return 'mysql';
  } catch {
    return 'mysql';
  }
}

const PG_SCHEMA_REGEX = /^[A-Za-z_][A-Za-z0-9_]*$/;

/**
 * Extract schema from PostgreSQL connection URL
 * Defaults to 'public' if not specified or invalid
 */
export function extractSchemaFromUrl(url: string | URL): string {
  try {
    const parsed = typeof url === 'string' ? new URL(url) : url;
    const schema = parsed.searchParams.get('schema');
    if (schema && PG_SCHEMA_REGEX.test(schema)) {
      return schema;
    }
    return 'public';
  } catch {
    return 'public';
  }
}

const INVALID_WAREHOUSE_IDENTIFIER_REGEX = /[`"?\0\r\n]/;

/**
 * Validate and quote a warehouse identifier as a double-quoted SQL identifier.
 * `executeQuery` turns `"` into MySQL backticks and mysql2 treats every `?`
 * as a placeholder, so these characters (plus control chars) could escape the
 * identifier or corrupt query parameterization.
 */
export function quoteWarehouseIdentifierText(name: string): string {
  if (!name || INVALID_WAREHOUSE_IDENTIFIER_REGEX.test(name)) {
    throw new Error(`Invalid warehouse identifier: ${name}`);
  }

  return `"${name}"`;
}

export function quoteWarehouseIdentifier(name: string): Prisma.Sql {
  return Prisma.raw(quoteWarehouseIdentifierText(name));
}

export function quoteWarehouseIdentifierPath(...parts: string[]): Prisma.Sql {
  if (parts.length === 0) {
    throw new Error('Warehouse identifier path must contain at least one part');
  }

  return Prisma.raw(parts.map(quoteWarehouseIdentifierText).join('.'));
}

export function quoteMysqlIdentifierText(name: string): string {
  if (!name || INVALID_WAREHOUSE_IDENTIFIER_REGEX.test(name)) {
    throw new Error(`Invalid warehouse identifier: ${name}`);
  }

  return `\`${name}\``;
}

/**
 * Validate a quoted or unquoted warehouse identifier path string (e.g.
 * `"events"."created_at"`, `"created_at"`, or `created_at`) and return a
 * safely quoted Prisma.Sql fragment.
 */
export function quoteWarehouseIdentifierReference(reference: string): Prisma.Sql {
  const trimmed = reference.trim();
  if (!trimmed) {
    throw new Error(`Invalid warehouse identifier: ${reference}`);
  }

  const rawParts = trimmed.split('.');
  const parts = rawParts.map((part) => {
    const segment = part.trim();
    if (segment.startsWith('"') && segment.endsWith('"') && segment.length >= 2) {
      return segment.slice(1, -1);
    }
    return segment;
  });

  return quoteWarehouseIdentifierPath(...parts);
}

const FORBIDDEN_WAREHOUSE_URI_PARAMS = new Set([
  // Socket / host override
  'host',
  'hostaddr',
  'socketpath',
  // PostgreSQL local file reads & startup option injection
  'sslcert',
  'sslkey',
  'sslrootcert',
  'sslcrl',
  'sslcrldir',
  'sslpassword',
  'passfile',
  'pgpassfile',
  'service',
  'options',
  'replication',
  // MySQL dangerous flags, stacked queries, and client/file hooks
  'flags',
  'multiplestatements',
  'localinfile',
  'infilestreamfactory',
  'authplugins',
  'localaddress',
  'stream',
  'queryformat',
  'typecast',
  'insecureauth',
]);

const mysqlDateTypes = z.array(z.enum(['DATE', 'DATETIME', 'TIMESTAMP']));
const MAX_MYSQL_CONNECTION_LIMIT = 100;

const SAFE_MYSQL_CHARSET_REGEX = /^[A-Za-z0-9_]+$/;
const SAFE_MYSQL_TIMEZONE_REGEX = /^(?:Z|local|[+-]\d{2}:\d{2})$/;
const DEFAULT_WAREHOUSE_CONNECT_TIMEOUT_MS = 10_000;
const DEFAULT_WAREHOUSE_ROLLBACK_TIMEOUT_MS = 5_000;

export type WarehouseSslOption =
  | { rejectUnauthorized: boolean; verifyIdentity?: boolean }
  | 'Amazon RDS';

export interface ParsedWarehouseConnectionConfig {
  driver: WarehouseDriver;
  host: string;
  port: number;
  user?: string;
  password?: string;
  database?: string;
  schema: string;
  ssl?: WarehouseSslOption | false;
  charset?: string;
  timezone?: string;
  supportBigNumbers?: boolean;
  bigNumberStrings?: boolean;
  decimalNumbers?: boolean;
  jsonStrings?: boolean;
  dateStrings?: MysqlConnectionOptions['dateStrings'];
  connectionLimit?: number;
}

function assertSafeWarehouseHostname(
  host: string,
  policy: OutboundUrlOptions = {}
): void {
  const cleanHost = host.trim().replace(/^\[|\]$/g, '');
  if (
    !cleanHost ||
    cleanHost.startsWith('/') ||
    cleanHost.includes('/') ||
    cleanHost.includes('\\') ||
    cleanHost.includes('\0')
  ) {
    throw new SsrfBlockedError('Invalid warehouse host.');
  }

  const allowPrivate = policy.allowPrivate ?? isPrivateNetworkAllowed();
  if (isIP(cleanHost)) {
    assertSafeIpAddress(cleanHost, allowPrivate);
    return;
  }

  if (!allowPrivate) {
    const normalized = cleanHost.toLowerCase().replace(/\.$/, '');
    if (
      !normalized.includes('.') ||
      /(^|\.)localhost$/i.test(normalized) ||
      /(^|\.)svc$|(^|\.)kubernetes\.default$|\.(cluster\.local|internal|local)$/i.test(
        normalized
      )
    ) {
      throw new SsrfBlockedError(
        'Warehouse host must resolve to a public IP address.'
      );
    }
  }
}

function parsePostgresSslOption(
  params: ReadonlyMap<string, string>
): { rejectUnauthorized: boolean } | false | undefined {
  const sslMode = params.get('sslmode')?.trim().toLowerCase();
  const sslParam = params.get('ssl')?.trim().toLowerCase();
  const useLibpqCompat =
    params.get('uselibpqcompat')?.trim().toLowerCase() === 'true';

  if (sslMode) {
    if (sslMode === 'disable') {
      return false;
    }
    if (sslMode === 'no-verify') {
      return { rejectUnauthorized: false };
    }
    if (sslMode === 'verify-ca' || sslMode === 'verify-full') {
      return { rejectUnauthorized: true };
    }
    if (
      sslMode === 'allow' ||
      sslMode === 'prefer' ||
      sslMode === 'require'
    ) {
      return { rejectUnauthorized: !useLibpqCompat };
    }
    throw new Error(`Unsupported PostgreSQL sslmode: ${sslMode}`);
  }

  if (sslParam) {
    if (sslParam === 'false' || sslParam === '0' || sslParam === 'disable') {
      return false;
    }
    if (sslParam === 'true' || sslParam === '1') {
      return { rejectUnauthorized: true };
    }
    if (sslParam === 'no-verify') {
      return { rejectUnauthorized: false };
    }
    throw new Error(`Unsupported PostgreSQL ssl parameter: ${sslParam}`);
  }

  return undefined;
}

function parseMysqlSslOption(
  params: ReadonlyMap<string, string>
): WarehouseSslOption | undefined {
  const sslParam = params.get('ssl')?.trim();
  const sslMode = params.get('sslmode')?.trim();
  if (sslParam !== undefined && sslMode !== undefined) {
    throw new Error('Specify only one MySQL ssl or sslmode option');
  }
  const rawValue = sslParam ?? sslMode;
  if (!rawValue) {
    return undefined;
  }

  const lower = rawValue.toLowerCase();
  if (
    lower === 'false' ||
    lower === '0' ||
    lower === 'disable' ||
    lower === 'disabled'
  ) {
    return undefined;
  }

  if (lower === 'amazon rds') {
    return 'Amazon RDS';
  }

  if (
    lower === 'verify_identity' ||
    lower === 'verify-identity' ||
    lower === 'verify_full' ||
    lower === 'verify-full'
  ) {
    return { rejectUnauthorized: true, verifyIdentity: true };
  }

  if (
    lower === 'true' ||
    lower === '1' ||
    lower === 'required' ||
    lower === 'require' ||
    lower === 'preferred' ||
    lower === 'prefer' ||
    lower === 'verify_ca' ||
    lower === 'verify-ca'
  ) {
    return { rejectUnauthorized: true };
  }

  if (lower === 'no-verify' || lower === 'skip-verify') {
    return { rejectUnauthorized: false };
  }

  if (rawValue.startsWith('{') && rawValue.endsWith('}')) {
    let parsedJson: unknown;
    try {
      parsedJson = JSON.parse(rawValue);
    } catch {
      throw new Error('Invalid MySQL ssl parameter');
    }
    if (
      !parsedJson ||
      typeof parsedJson !== 'object' ||
      Array.isArray(parsedJson)
    ) {
      throw new Error('Invalid MySQL ssl parameter');
    }
    const obj = parsedJson as Record<string, unknown>;
    for (const key of Object.keys(obj)) {
      if (key !== 'rejectUnauthorized' && key !== 'verifyIdentity') {
        throw new Error(`Forbidden MySQL ssl option: ${key}`);
      }
    }
    if (
      obj.rejectUnauthorized !== undefined &&
      typeof obj.rejectUnauthorized !== 'boolean'
    ) {
      throw new Error('Invalid MySQL ssl.rejectUnauthorized option');
    }
    if (
      obj.verifyIdentity !== undefined &&
      typeof obj.verifyIdentity !== 'boolean'
    ) {
      throw new Error('Invalid MySQL ssl.verifyIdentity option');
    }
    if (obj.verifyIdentity && obj.rejectUnauthorized === false) {
      throw new Error('MySQL verifyIdentity requires certificate verification');
    }
    return {
      rejectUnauthorized: obj.rejectUnauthorized ?? true,
      ...(obj.verifyIdentity !== undefined
        ? { verifyIdentity: obj.verifyIdentity }
        : {}),
    };
  }

  throw new Error('Unsupported MySQL ssl parameter');
}

function parseMysqlBoolean(value: string | undefined, name: string) {
  if (value === undefined) return undefined;
  if (value === 'true' || value === '1') return true;
  if (value === 'false' || value === '0') return false;
  throw new Error(`Invalid MySQL ${name} option`);
}

function parseMysqlDateStrings(value: string | undefined) {
  if (value?.trimStart().startsWith('[')) {
    try {
      return mysqlDateTypes.parse(JSON.parse(value));
    } catch {
      throw new Error('Invalid MySQL dateStrings option');
    }
  }
  return parseMysqlBoolean(value, 'dateStrings');
}

function parseMysqlConnectionLimit(value: string | undefined) {
  if (value === undefined) return undefined;
  const limit = Number(value);
  if (!/^[1-9]\d*$/.test(value) || limit > MAX_MYSQL_CONNECTION_LIMIT) {
    throw new Error('Invalid MySQL connectionLimit option');
  }
  return limit;
}

function decodeUriComponentSafely(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    throw new Error('Invalid percent-encoding in warehouse connection URI');
  }
}

function resolveWarehouseField(
  name: 'user' | 'password' | 'database',
  encoded: string,
  queryValue: string | undefined
): string | undefined {
  const value = encoded ? decodeUriComponentSafely(encoded) : undefined;
  if (value !== undefined && queryValue !== undefined && value !== queryValue) {
    throw new Error(`Conflicting warehouse ${name} values`);
  }
  const resolved = value ?? queryValue;
  if (resolved === '' || resolved?.includes('\0')) {
    throw new Error(`Invalid warehouse ${name}`);
  }
  return resolved;
}

/**
 * Strictly parse and validate a warehouse connection URI into an allowlisted
 * driver configuration object, rejecting unsafe hosts, Unix sockets, and
 * dangerous driver query parameters.
 */
export function parseWarehouseConnectionConfig(
  url: string,
  driver?: WarehouseDriver,
  policy: OutboundUrlOptions = {}
): ParsedWarehouseConnectionConfig {
  if (typeof url !== 'string' || !url.trim()) {
    throw new Error('Warehouse url is not set');
  }

  let parsed: URL;
  try {
    parsed = new URL(url.trim());
  } catch {
    throw new Error('Invalid warehouse connection URI');
  }

  const protocol = parsed.protocol.replace(/:$/, '').toLowerCase();
  const isPgProtocol = protocol === 'postgresql' || protocol === 'postgres';
  const isMysqlProtocol = protocol === 'mysql';

  if (!isPgProtocol && !isMysqlProtocol) {
    throw new Error(
      `Unsupported warehouse connection protocol: ${parsed.protocol}`
    );
  }

  const detectedDriver: WarehouseDriver = isPgProtocol ? 'postgresql' : 'mysql';
  if (driver && driver !== detectedDriver) {
    throw new Error(
      `Warehouse connection URI protocol "${protocol}" does not match driver "${driver}"`
    );
  }

  const params = new Map<string, string>();
  for (const [key, value] of parsed.searchParams) {
    const lower = key.toLowerCase();
    if (FORBIDDEN_WAREHOUSE_URI_PARAMS.has(lower.trim())) {
      throw new Error(
        `Forbidden warehouse connection URI parameter: "${key}"`
      );
    }
    const name = isMysqlProtocol && lower === 'ssl-mode' ? 'sslmode' : lower;
    if (params.has(name) && params.get(name) !== value) {
      throw new Error(`Conflicting warehouse URI parameter: ${name}`);
    }
    params.set(name, value);
  }

  const host = parsed.hostname.replace(/^\[|\]$/g, '');
  if (!host) {
    throw new Error('Warehouse connection URI must specify a host');
  }

  assertSafeWarehouseHostname(host, policy);

  const defaultPort = detectedDriver === 'postgresql' ? 5432 : 3306;
  const port = parsed.port ? Number(parsed.port) : defaultPort;
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error('Invalid warehouse connection port');
  }

  const user = resolveWarehouseField('user', parsed.username, params.get('user'));
  const password = resolveWarehouseField(
    'password',
    parsed.password,
    params.get('password')
  );
  const database = resolveWarehouseField(
    'database',
    parsed.pathname.replace(/^\//, ''),
    isMysqlProtocol ? params.get('database') : undefined
  );

  if (detectedDriver === 'postgresql') {
    const schema = extractSchemaFromUrl(parsed);
    const ssl = parsePostgresSslOption(params);
    return {
      driver: 'postgresql',
      host,
      port,
      user,
      password,
      database,
      schema,
      ssl,
    };
  }

  const ssl = parseMysqlSslOption(params);
  const charset = params.get('charset');
  // URLSearchParams decodes an unencoded '+' as a space.
  const timezone = params.get('timezone')?.replace(/^ /, '+');

  return {
    driver: 'mysql',
    host,
    port,
    user,
    password,
    database,
    schema: 'public',
    ssl,
    charset:
      charset && SAFE_MYSQL_CHARSET_REGEX.test(charset) ? charset : undefined,
    timezone:
      timezone && SAFE_MYSQL_TIMEZONE_REGEX.test(timezone) ? timezone : undefined,
    supportBigNumbers: parseMysqlBoolean(
      params.get('supportbignumbers'),
      'supportBigNumbers'
    ),
    bigNumberStrings: parseMysqlBoolean(
      params.get('bignumberstrings'),
      'bigNumberStrings'
    ),
    decimalNumbers: parseMysqlBoolean(
      params.get('decimalnumbers'),
      'decimalNumbers'
    ),
    jsonStrings: parseMysqlBoolean(params.get('jsonstrings'), 'jsonStrings'),
    dateStrings: parseMysqlDateStrings(params.get('datestrings')),
    connectionLimit: parseMysqlConnectionLimit(params.get('connectionlimit')),
  };
}

class SafeWarehousePgSocket extends net.Socket {
  private readonly policy: OutboundUrlOptions;

  constructor(policy: OutboundUrlOptions = {}) {
    super();
    this.policy = policy;
  }

  override connect(...args: any[]): this {
    const first = args[0];
    let port: number | undefined;
    let host: string | undefined;

    if (
      typeof first === 'number' ||
      (typeof first === 'string' && /^\d+$/.test(first))
    ) {
      port = Number(first);
      host = typeof args[1] === 'string' ? args[1] : undefined;
    } else if (first && typeof first === 'object' && !Array.isArray(first)) {
      if (first.path) {
        process.nextTick(() =>
          this.destroy(
            new SsrfBlockedError('Warehouse Unix domain sockets are not allowed.')
          )
        );
        return this;
      }
      port =
        typeof first.port === 'number' ? first.port : Number(first.port);
      host = typeof first.host === 'string' ? first.host : undefined;
    } else {
      process.nextTick(() =>
        this.destroy(
          new SsrfBlockedError('Warehouse Unix domain sockets are not allowed.')
        )
      );
      return this;
    }

    if (
      !host ||
      typeof port !== 'number' ||
      !Number.isInteger(port) ||
      port < 1 ||
      port > 65535
    ) {
      process.nextTick(() =>
        this.destroy(
          new SsrfBlockedError('Invalid warehouse target host or port.')
        )
      );
      return this;
    }

    try {
      assertSafeWarehouseHostname(host, this.policy);
    } catch (error) {
      process.nextTick(() => this.destroy(error as Error));
      return this;
    }

    const callback =
      typeof args[args.length - 1] === 'function'
        ? args[args.length - 1]
        : undefined;
    const connectOpts: net.TcpSocketConnectOpts = {
      host,
      port,
      lookup: createSafeLookup(this.policy),
    };
    return callback
      ? super.connect(connectOpts, callback)
      : super.connect(connectOpts);
  }
}

function createSafeMysqlStream(
  host: string,
  port: number,
  policy: OutboundUrlOptions = {}
): net.Socket {
  assertSafeWarehouseHostname(host, policy);
  const socket = net.connect({
    host,
    port,
    lookup: createSafeLookup(policy),
  });
  socket.setNoDelay(true);
  return socket;
}

function buildPgDriverConfig(
  config: ParsedWarehouseConnectionConfig,
  policy: OutboundUrlOptions = {}
): pg.PoolConfig {
  return {
    host: config.host,
    port: config.port,
    user: config.user,
    password: config.password,
    database: config.database,
    // pg reads PGSSLMODE only when ssl is unspecified.
    ...(config.ssl === false || typeof config.ssl === 'object'
      ? { ssl: config.ssl }
      : {}),
    connectionTimeoutMillis: DEFAULT_WAREHOUSE_CONNECT_TIMEOUT_MS,
    stream: () => new SafeWarehousePgSocket(policy),
  };
}

function buildMysqlDriverConfig(
  config: ParsedWarehouseConnectionConfig,
  policy: OutboundUrlOptions = {}
): MysqlPoolOptions & MysqlConnectionOptions {
  return {
    host: config.host,
    port: config.port,
    user: config.user,
    password: config.password,
    database: config.database,
    ...(config.ssl ? { ssl: config.ssl } : {}),
    ...(config.charset ? { charset: config.charset } : {}),
    ...(config.timezone ? { timezone: config.timezone } : {}),
    supportBigNumbers: config.supportBigNumbers,
    bigNumberStrings: config.bigNumberStrings,
    decimalNumbers: config.decimalNumbers,
    jsonStrings: config.jsonStrings,
    dateStrings: config.dateStrings,
    connectionLimit: config.connectionLimit,
    multipleStatements: false,
    flags: ['-MULTI_STATEMENTS', '-LOCAL_FILES'],
    connectTimeout: DEFAULT_WAREHOUSE_CONNECT_TIMEOUT_MS,
    stream: () => createSafeMysqlStream(config.host, config.port, policy),
  };
}

/**
 * Strip forbidden parameters (such as `multipleStatements`, `flags`, and
 * `socketPath`) from a MySQL connection URI.
 */
export function sanitizeMysqlConnectionUri(url: string): string {
  try {
    const parsed = new URL(url);
    for (const key of Array.from(parsed.searchParams.keys())) {
      if (FORBIDDEN_WAREHOUSE_URI_PARAMS.has(key.toLowerCase())) {
        parsed.searchParams.delete(key);
      }
    }
    return parsed.toString();
  } catch {
    return url;
  }
}

export interface WarehouseTableMeta {
  tableName: string;
  ddl: string;
}

// MySQL date formats for different time units
export const MYSQL_DATE_FORMATS = {
  minute: '%Y-%m-%d %H:%i:00',
  hour: '%Y-%m-%d %H:00:00',
  day: '%Y-%m-%d',
  month: '%Y-%m-01',
  year: '%Y-01-01',
} as const;

// PostgreSQL date formats for different time units
export const POSTGRESQL_DATE_FORMATS = {
  minute: 'YYYY-MM-DD HH24:MI:00',
  hour: 'YYYY-MM-DD HH24:00:00',
  day: 'YYYY-MM-DD',
  month: 'YYYY-MM-01',
  year: 'YYYY-01-01',
} as const;

export const dateTypeSchema = z.enum([
  'timestamp', // for example: 1739203200
  'timestampMs', // for example: 1739203200000
  'date', // for example: 2025-08-01
  'datetime', // for example: 2025-08-01 00:00:00
]);

export type WarehouseInsightsApplication = z.infer<
  typeof warehouseInsightsApplicationSchema
>;

export type WarehouseLongTableInsightsApplication = z.infer<
  typeof warehouseLongTableInsightsApplicationSchema
>;

export type WarehouseWideTableInsightsApplication = z.infer<
  typeof warehouseWideTableInsightsApplicationSchema
>;

// Cache for warehouse applications to reduce repeated database queries
const warehouseApplicationsCache = new Map<
  string,
  {
    applications: WarehouseInsightsApplication[];
    timestamp: number;
  }
>();

const CACHE_TTL = 5 * 60 * 1000; // 5 minutes

export async function getWarehouseApplications(
  workspaceId: string
): Promise<WarehouseInsightsApplication[]> {
  // Check cache first
  const cached = warehouseApplicationsCache.get(workspaceId);
  const now = Date.now();

  if (cached && now - cached.timestamp < CACHE_TTL) {
    return cached.applications;
  }

  let applications: WarehouseInsightsApplication[];

  if (
    workspaceId === INIT_WORKSPACE_ID &&
    env.insights.warehouse.applicationsJson
  ) {
    applications = warehouseInsightsApplicationSchema
      .array()
      .parse(JSON.parse(env.insights.warehouse.applicationsJson || '[]'));
  } else {
    const config = await getWorkspaceConfig(workspaceId, 'warehouse');
    if (!config) {
      return [];
    }

    const enable = get(config, 'enabled', true);
    if (!enable) {
      return [];
    }

    const defaultDatabaseUrl = get(config, 'defaultDatabaseUrl', undefined);

    applications = get(config, 'applications', []).map(
      (app: WarehouseInsightsApplication) => ({
        ...app,
        databaseUrl: app.databaseUrl || defaultDatabaseUrl,
      })
    );
  }

  // Cache the result
  warehouseApplicationsCache.set(workspaceId, {
    applications,
    timestamp: now,
  });

  return applications;
}

export function findWarehouseApplication(
  workspaceId: string,
  name: string
): Promise<WarehouseInsightsApplication | undefined> {
  return getWarehouseApplications(workspaceId).then((apps) =>
    apps.find((app) => app.name === name)
  );
}

// Helper function to clear cache when warehouse config is updated
export function clearWarehouseApplicationsCache(workspaceId?: string): void {
  if (workspaceId) {
    warehouseApplicationsCache.delete(workspaceId);
  } else {
    warehouseApplicationsCache.clear();
  }
}

// Connection pool types
export type WarehouseConnection =
  | { driver: 'mysql'; pool: MysqlPool }
  | { driver: 'postgresql'; pool: pg.Pool; schema: string };

const mysqlConnections = new Map<string, MysqlPool>();
const pgConnections = new Map<string, pg.Pool>();

export function getWarehouseConnection(
  url: string,
  driver?: WarehouseDriver
): WarehouseConnection {
  if (!url) {
    throw new Error('Warehouse url is not set');
  }

  const parsedConfig = parseWarehouseConnectionConfig(url, driver);

  if (parsedConfig.driver === 'postgresql') {
    let pool = pgConnections.get(url);
    if (!pool) {
      pool = new pg.Pool(buildPgDriverConfig(parsedConfig));
      pgConnections.set(url, pool);
    }
    return { driver: 'postgresql', pool, schema: parsedConfig.schema };
  }

  // Default to MySQL with allowlisted options and stacked queries disabled
  let pool = mysqlConnections.get(url);
  if (!pool) {
    pool = createMysqlPool(buildMysqlDriverConfig(parsedConfig));
    mysqlConnections.set(url, pool);
  }
  return { driver: 'mysql', pool };
}

export const DEFAULT_WAREHOUSE_QUERY_TIMEOUT_MS = 30_000;

function isMysqlTimeoutError(error: unknown): boolean {
  if (!error || typeof error !== 'object') {
    return false;
  }
  const err = error as { code?: unknown; errno?: unknown; message?: unknown };
  return (
    err.code === 'PROTOCOL_SEQUENCE_TIMEOUT' ||
    err.code === 'ETIMEDOUT' ||
    err.errno === 'PROTOCOL_SEQUENCE_TIMEOUT' ||
    (typeof err.message === 'string' &&
      /Query inactivity timeout/i.test(err.message))
  );
}

function destroyMysqlConnection(conn: {
  destroy?: () => void;
  release: () => void;
}): void {
  if (typeof conn.destroy === 'function') {
    conn.destroy();
  } else {
    conn.release();
  }
}

/**
 * Execute a single validated SELECT query inside an explicit database read-only
 * transaction and always ROLLBACK before releasing the borrowed connection.
 */
export async function executeWarehouseReadOnlyQuery(
  connection: WarehouseConnection,
  sql: string,
  options: { timeoutMs?: number } = {}
): Promise<{
  columns: { name: string; type: string }[];
  rows: any[];
}> {
  const timeoutMs = options.timeoutMs ?? DEFAULT_WAREHOUSE_QUERY_TIMEOUT_MS;

  if (connection.driver === 'postgresql') {
    const client = await connection.pool.connect();
    let destroyClient = false;
    try {
      await client.query('BEGIN TRANSACTION READ ONLY');
      if (Number.isSafeInteger(timeoutMs) && timeoutMs > 0) {
        await client.query(`SET LOCAL statement_timeout = ${timeoutMs}`);
      }
      // Pin unqualified names to the synchronized schema without startup options
      // or session state that can leak across transactions in a pooler.
      await client.query(
        `SET LOCAL search_path = ${quoteWarehouseIdentifierText(connection.schema)}`
      );
      // Extended query protocol forbids multi-statement strings at the PG wire level.
      const result = await client.query({
        text: sql,
        queryMode: 'extended',
      } as pg.QueryConfig);
      const columns = (result.fields ?? []).map((field) => ({
        name: field.name,
        type: getPostgresqlFieldType(field.dataTypeID),
      }));
      return {
        columns,
        rows: result.rows ?? [],
      };
    } finally {
      try {
        await client.query('ROLLBACK');
      } catch {
        destroyClient = true;
      } finally {
        if (destroyClient) {
          client.release(true);
        } else {
          client.release();
        }
      }
    }
  }

  const conn = await connection.pool.getConnection();
  let shouldDestroyConn = false;
  try {
    await conn.query('START TRANSACTION READ ONLY');
    const queryConfig =
      Number.isSafeInteger(timeoutMs) && timeoutMs > 0
        ? { sql, timeout: timeoutMs }
        : { sql };
    const [rows, fields] = await conn.query(queryConfig);
    const rowsArray = Array.isArray(rows) ? rows : [];
    const columns = (Array.isArray(fields) ? fields : []).map((field) => ({
      name: field.name,
      type: getMysqlFieldType(field.type ?? -1),
    }));
    return {
      columns,
      rows: rowsArray,
    };
  } catch (error) {
    if (isMysqlTimeoutError(error)) {
      shouldDestroyConn = true;
    }
    throw error;
  } finally {
    if (shouldDestroyConn) {
      destroyMysqlConnection(conn);
    } else {
      try {
        await conn.query({
          sql: 'ROLLBACK',
          timeout: DEFAULT_WAREHOUSE_ROLLBACK_TIMEOUT_MS,
        });
      } catch {
        shouldDestroyConn = true;
      } finally {
        if (shouldDestroyConn) {
          destroyMysqlConnection(conn);
        } else {
          conn.release();
        }
      }
    }
  }
}

/**
 * Ping the warehouse connection by URL (or default env url).
 * Validates the URI and target IP addresses before connecting.
 * Returns true if the connection is healthy.
 */
export async function pingWarehouse(
  url = env.insights.warehouse.url,
  driver?: WarehouseDriver
): Promise<boolean> {
  if (!url) return false;

  const parsedConfig = parseWarehouseConnectionConfig(url, driver);
  await resolveSafeAddresses(parsedConfig.host);

  if (parsedConfig.driver === 'postgresql') {
    const client = new pg.Client(buildPgDriverConfig(parsedConfig));
    try {
      await client.connect();
      await client.query('SELECT 1');
      return true;
    } catch (error) {
      if (error instanceof SsrfBlockedError) {
        throw error;
      }
      return false;
    } finally {
      try {
        await client.end();
      } catch {}
    }
  }

  // MySQL
  let conn: Awaited<ReturnType<typeof createMysqlConnection>> | undefined;
  try {
    conn = await createMysqlConnection(buildMysqlDriverConfig(parsedConfig));
    await conn.query({
      sql: 'SELECT 1',
      timeout: DEFAULT_WAREHOUSE_CONNECT_TIMEOUT_MS,
    });
    return true;
  } catch (error) {
    if (conn && isMysqlTimeoutError(error)) {
      // mysql2 queues end() behind the query even after its callback timed out.
      conn.destroy();
      conn = undefined;
    }
    if (error instanceof SsrfBlockedError) {
      throw error;
    }
    return false;
  } finally {
    try {
      await conn?.end();
    } catch {}
  }
}

const cachedWarehouseTables = new Map<string, WarehouseTableMeta[]>();

export function clearWarehouseTablesCache(url?: string): void {
  if (url) {
    cachedWarehouseTables.delete(url);
  } else {
    cachedWarehouseTables.clear();
  }
}

async function closeWarehousePool(pool: MysqlPool | pg.Pool): Promise<void> {
  try {
    await pool.end();
  } catch {}
}

export async function disposeWarehouseConnection(url?: string): Promise<void> {
  if (url) {
    const mysqlPool = mysqlConnections.get(url);
    const pgPool = pgConnections.get(url);

    mysqlConnections.delete(url);
    pgConnections.delete(url);
    clearWarehouseTablesCache(url);

    await Promise.all([
      mysqlPool ? closeWarehousePool(mysqlPool) : Promise.resolve(),
      pgPool ? closeWarehousePool(pgPool) : Promise.resolve(),
    ]);
    return;
  }

  const pools = [
    ...Array.from(mysqlConnections.values()),
    ...Array.from(pgConnections.values()),
  ];

  mysqlConnections.clear();
  pgConnections.clear();
  clearWarehouseTablesCache();

  await Promise.all(pools.map((pool) => closeWarehousePool(pool)));
}

async function getMysqlTables(pool: MysqlPool): Promise<WarehouseTableMeta[]> {
  const [res, fields] = await pool.query(
    `SHOW TABLES WHERE Table_type = 'BASE TABLE';`
  );

  if (fields.length > 1) {
    throw new Error('Multiple tables found, not supported yet.');
  }

  const tableNames = Array.from<Record<string, string>>(res as any).map(
    (row) => row[fields[0].name]
  );

  const tables = await Promise.all<WarehouseTableMeta>(
    tableNames.map(async (table) => {
      const [res] = await pool.query(
        `SHOW CREATE TABLE \`${table.replaceAll('`', '``')}\``
      );

      const tableName = get(res, [0, 'Table']);
      const ddl = get(res, [0, 'Create Table']);

      return {
        tableName: tableName as string,
        ddl: ddl as string,
      };
    })
  );

  return tables;
}

async function getPostgresqlTables(
  pool: pg.Pool,
  schema: string = 'public'
): Promise<WarehouseTableMeta[]> {
  // Get table names from information_schema
  const tablesResult = await pool.query(
    `
    SELECT table_name
    FROM information_schema.tables
    WHERE table_schema = $1
      AND table_type = 'BASE TABLE'
    ORDER BY table_name;
  `,
    [schema]
  );

  const tableNames = tablesResult.rows.map(
    (row: { table_name: string }) => row.table_name
  );

  const tables = await Promise.all<WarehouseTableMeta>(
    tableNames.map(async (tableName) => {
      // Generate DDL-like structure for PostgreSQL
      const columnsResult = await pool.query(
        `
        SELECT
          column_name,
          data_type,
          character_maximum_length,
          is_nullable,
          column_default
        FROM information_schema.columns
        WHERE table_schema = $1 AND table_name = $2
        ORDER BY ordinal_position;
      `,
        [schema, tableName]
      );

      // Build a DDL-like string from column info
      const columns = columnsResult.rows
        .map((col: any) => {
          let colDef = `  "${col.column_name}" ${col.data_type.toUpperCase()}`;
          if (col.character_maximum_length) {
            colDef += `(${col.character_maximum_length})`;
          }
          if (col.is_nullable === 'NO') {
            colDef += ' NOT NULL';
          }
          if (col.column_default) {
            colDef += ` DEFAULT ${col.column_default}`;
          }
          return colDef;
        })
        .join(',\n');

      const ddl = `CREATE TABLE "${schema}"."${tableName}" (\n${columns}\n);`;

      return {
        tableName,
        ddl,
      };
    })
  );

  return tables;
}

export async function getWarehouseTables(
  url = env.insights.warehouse.url,
  driver?: WarehouseDriver
): Promise<WarehouseTableMeta[]> {
  if (!url) {
    throw new Error('Warehouse url is not set');
  }

  if (cachedWarehouseTables.has(url)) {
    return cachedWarehouseTables.get(url)!;
  }

  const connection = getWarehouseConnection(url, driver);

  let tables: WarehouseTableMeta[];
  if (connection.driver === 'postgresql') {
    tables = await getPostgresqlTables(connection.pool, connection.schema);
  } else {
    tables = await getMysqlTables(connection.pool);
  }

  cachedWarehouseTables.set(url, tables);

  return tables;
}

export async function getWarehouseTable(
  tableName: string,
  url = env.insights.warehouse.url,
  driver?: WarehouseDriver
): Promise<WarehouseTableMeta | undefined> {
  const tables = await getWarehouseTables(url, driver);
  return tables.find((table) => table.tableName === tableName);
}

async function getWarehouseScopeDatabase(
  workspaceId: string,
  databaseId: string
): Promise<WarehouseDatabaseTable[]> {
  return await prisma.warehouseDatabaseTable.findMany({
    where: {
      workspaceId: workspaceId,
      databaseId: databaseId,
    },
  });
}

async function getWarehouseScopeDatabaseTable(
  workspaceId: string,
  tableId: string
): Promise<WarehouseDatabaseTable | null> {
  return await prisma.warehouseDatabaseTable.findFirst({
    where: {
      workspaceId: workspaceId,
      id: tableId,
    },
  });
}

export async function getWarehouseScopes(
  workspaceId: string,
  scopes: Array<{ type: 'database' | 'table'; id: string; name: string }>
): Promise<WarehouseDatabaseTable[]> {
  const tables = flatten(
    await Promise.all(
      scopes.map(async (scope) => {
        if (scope.type === 'database') {
          const tables = await getWarehouseScopeDatabase(workspaceId, scope.id);
          return tables;
        }

        if (scope.type === 'table') {
          const table = await getWarehouseScopeDatabaseTable(
            workspaceId,
            scope.id
          );
          if (table) {
            return [table];
          }

          return [];
        }

        return [];
      })
    )
  );

  return uniqBy(tables, 'id');
}

export function getMysqlFieldType(type: number): string {
  // MySQL field type mapping
  // Reference: https://dev.mysql.com/doc/dev/mysql-server/latest/field__types_8h.html
  const typeMap: Record<number, string> = {
    0: 'DECIMAL',
    1: 'TINY',
    2: 'SHORT',
    3: 'LONG',
    4: 'FLOAT',
    5: 'DOUBLE',
    6: 'NULL',
    7: 'TIMESTAMP',
    8: 'LONGLONG',
    9: 'INT24',
    10: 'DATE',
    11: 'TIME',
    12: 'DATETIME',
    13: 'YEAR',
    14: 'NEWDATE',
    15: 'VARCHAR',
    16: 'BIT',
    245: 'JSON',
    246: 'NEWDECIMAL',
    247: 'ENUM',
    248: 'SET',
    249: 'TINY_BLOB',
    250: 'MEDIUM_BLOB',
    251: 'LONG_BLOB',
    252: 'BLOB',
    253: 'VAR_STRING',
    254: 'STRING',
    255: 'GEOMETRY',
  };

  return typeMap[type] || 'UNKNOWN';
}

export function getPostgresqlFieldType(typeOid: number): string {
  // PostgreSQL OID type mapping
  // Reference: https://www.postgresql.org/docs/current/catalog-pg-type.html
  const typeMap: Record<number, string> = {
    16: 'BOOLEAN',
    17: 'BYTEA',
    18: 'CHAR',
    19: 'NAME',
    20: 'BIGINT',
    21: 'SMALLINT',
    23: 'INTEGER',
    25: 'TEXT',
    26: 'OID',
    700: 'REAL',
    701: 'DOUBLE PRECISION',
    790: 'MONEY',
    1042: 'CHAR',
    1043: 'VARCHAR',
    1082: 'DATE',
    1083: 'TIME',
    1114: 'TIMESTAMP',
    1184: 'TIMESTAMPTZ',
    1186: 'INTERVAL',
    1266: 'TIMETZ',
    1560: 'BIT',
    1562: 'VARBIT',
    1700: 'NUMERIC',
    2950: 'UUID',
    3802: 'JSONB',
    114: 'JSON',
    142: 'XML',
    600: 'POINT',
    601: 'LSEG',
    602: 'PATH',
    603: 'BOX',
    604: 'POLYGON',
    628: 'LINE',
    718: 'CIRCLE',
    869: 'INET',
    650: 'CIDR',
    829: 'MACADDR',
    774: 'MACADDR8',
    1000: 'BOOLEAN[]',
    1005: 'SMALLINT[]',
    1007: 'INTEGER[]',
    1009: 'TEXT[]',
    1016: 'BIGINT[]',
    1021: 'REAL[]',
    1022: 'DOUBLE PRECISION[]',
    1231: 'NUMERIC[]',
  };

  return typeMap[typeOid] || 'UNKNOWN';
}

/**
 * Get field type for both MySQL and PostgreSQL
 * @deprecated Use getMysqlFieldType or getPostgresqlFieldType directly
 */
export function getFieldType(type: number): string {
  return getMysqlFieldType(type);
}
