import { randomBytes } from 'node:crypto';
import md5 from 'md5';
import { compact } from 'lodash-es';
import { getLLMContextWindow } from './llm.js';

const JWT_SECRET_PLACEHOLDERS = new Set([
  'replace-me-with-a-random-string',
  'replace-with-random-string',
]);

const jwtSecret =
  !process.env.JWT_SECRET || JWT_SECRET_PLACEHOLDERS.has(process.env.JWT_SECRET)
    ? randomBytes(32).toString('hex')
    : process.env.JWT_SECRET;

const isDev = process.env.NODE_ENV === 'development' || !process.env.NODE_ENV;
const configuredAuditLogRetentionDays = Number(
  process.env.AUDIT_LOG_RETENTION_DAYS
);
const cfImageConcurrency = Number(process.env.AI_GATEWAY_CF_IMAGE_CONCURRENCY);
const MAX_RETENTION_DAYS = 36500;
const analyticsEventRetentionDays = parsePositiveIntegerEnv(
  process.env.ANALYTICS_EVENT_RETENTION_DAYS,
  0,
  MAX_RETENTION_DAYS
);

export const env = {
  isProd: process.env.NODE_ENV === 'production',
  isDev,
  isTest: process.env.NODE_ENV === 'test',
  jwtSecret,
  port: Number(process.env.PORT || 12345),
  auth: {
    rateLimitEnabled: !checkEnvTrusty(process.env.DISABLE_AUTH_RATE),
    provider: compact([
      !checkEnvTrusty(process.env.DISABLE_ACCOUNT) && 'account',
      !!process.env.EMAIL_SERVER && 'email',
      !!process.env.AUTH_GITHUB_ID && 'github',
      !!process.env.AUTH_GOOGLE_ID && 'google',
      !!process.env.AUTH_CUSTOM_ID && 'custom',
    ]),
    restrict: {
      email: process.env.AUTH_RESTRICT_EMAIL, // for example: @example.com
    },
    secret: process.env.AUTH_SECRET || md5(jwtSecret),
    useSecureCookies:
      checkEnvTrusty(process.env.AUTH_USE_SECURE_COOKIES) || undefined,
    /**
     * @deprecated use `env.smtp` instead
     */
    email: {
      server: process.env.EMAIL_SERVER,
      from: process.env.EMAIL_FROM,
    },
    github: {
      clientId: process.env.AUTH_GITHUB_ID,
      clientSecret: process.env.AUTH_GITHUB_SECRET,
    },
    google: {
      clientId: process.env.AUTH_GOOGLE_ID,
      clientSecret: process.env.AUTH_GOOGLE_SECRET,
    },
    custom: {
      // Reference: https://authjs.dev/guides/configuring-oauth-providers
      name: process.env.AUTH_CUSTOM_NAME || 'Custom',
      icon: process.env.AUTH_CUSTOM_ICON,
      type: process.env.AUTH_CUSTOM_TYPE || 'oidc', // or oauth
      issuer: process.env.AUTH_CUSTOM_ISSUER,
      clientId: process.env.AUTH_CUSTOM_ID,
      clientSecret: process.env.AUTH_CUSTOM_SECRET,
      // Auth.js defaults to ['pkce'] alone; providers such as PocketID reject a request without state.
      checks: ['pkce', 'state'] as ('pkce' | 'state')[],
    },
  },
  publicUrl: process.env.PUBLIC_URL || undefined, // for example: https://app.tianji.com
  db: {
    url: process.env.DATABASE_URL,
    debug: checkEnvTrusty(process.env.DB_DEBUG),
    connectionLimit: parsePositiveIntegerEnv(
      process.env.PRISMA_CONNECTION_LIMIT,
      20,
      1000
    ),
    poolTimeout: parsePositiveIntegerEnv(
      process.env.PRISMA_POOL_TIMEOUT,
      20,
      600
    ),
    connectTimeout: parsePositiveIntegerEnv(
      process.env.PRISMA_CONNECT_TIMEOUT,
      15,
      600
    ),
    transactionOptions: {
      maxWait: Number(process.env.PRISMA_TRANSACTION_MAX_WAIT) || 2000,
      timeout: Number(process.env.PRISMA_TRANSACTION_TIMEOUT) || 5000,
    },
  },
  cache: {
    memoryOnly: checkEnvTrusty(process.env.CACHE_MEMORY_ONLY),
    redisUrl: process.env.REDIS_URL,
  },
  smtp: {
    enable: Boolean(process.env.EMAIL_SERVER && process.env.EMAIL_FROM),
    server: process.env.EMAIL_SERVER,
    from: process.env.EMAIL_FROM,
  },
  billing: {
    enable: checkEnvTrusty(process.env.ENABLE_BILLING),
    lemonSqueezy: {
      signatureSecret: process.env.LEMON_SQUEEZY_SIGNATURE_SECRET ?? '',
      apiKey: process.env.LEMON_SQUEEZY_API_KEY ?? '',
      storeId: process.env.LEMON_SQUEEZY_STORE_ID ?? '',
      tierVariantId: {
        free: process.env.LEMON_SQUEEZY_SUBSCRIPTION_FREE_ID ?? '',
        pro: process.env.LEMON_SQUEEZY_SUBSCRIPTION_PRO_ID ?? '',
        team: process.env.LEMON_SQUEEZY_SUBSCRIPTION_TEAM_ID ?? '',
      },
      credit: {
        packs: process.env.LEMON_SQUEEZY_CREDIT_PACKS,
        currency: process.env.LEMON_SQUEEZY_CREDIT_DEFAULT_CURRENCY ?? 'USD',
      },
    },
  },
  observability: {
    prometheus: {
      metricsPath: process.env.OBSERVABILITY_PROMETHEUS_METRICS_PATH, // default is /_prom/metrics
    },
    tianji: {
      baseUrl: process.env.OBSERVABILITY_TIANJI_BASE_URL,
      websiteId: process.env.OBSERVABILITY_TIANJI_WEBSITE_ID,
    },
  },
  openai: {
    // This only work on tianji internal usage, which call ai feature by tianji.
    // add `SHARED_` prefix to avoid exposing to other OpenAI instances.
    enable: Boolean(process.env.SHARED_OPENAI_API_KEY),
    baseUrl: process.env.SHARED_OPENAI_BASE_URL,
    apiKey: process.env.SHARED_OPENAI_API_KEY,
    modelName: process.env.SHARED_OPENAI_MODEL_NAME ?? 'gpt-4o',
    tokenCalcConcurrency: Number(
      process.env.SHARED_OPENAI_TOKEN_CALC_CONCURRENCY || '5'
    ),
    contextWindow: getLLMContextWindow(
      process.env.SHARED_OPENAI_MODEL_NAME ?? 'gpt-4o'
    ),
  },
  clickhouse: {
    enable: Boolean(process.env.CLICKHOUSE_URL),
    debug: checkEnvTrusty(process.env.CLICKHOUSE_DEBUG),
    url: process.env.CLICKHOUSE_URL,
    username: process.env.CLICKHOUSE_USER,
    password: process.env.CLICKHOUSE_PASSWORD,
    database: process.env.CLICKHOUSE_DATABASE,
    sync: {
      enable: !checkEnvTrusty(process.env.CLICKHOUSE_DISABLE_SYNC),
      batchSize:
        parseInt(process.env.CLICKHOUSE_SYNC_BATCH_SIZE || '10000') || 10000,
    },
    // Fallback configuration
    fallback: {
      enableFallback: checkEnvTrusty(
        process.env.CLICKHOUSE_ENABLE_FALLBACK ?? 'true'
      ),
      healthCheckInterval: parseInt(
        process.env.CLICKHOUSE_HEALTH_CHECK_INTERVAL || '30000'
      ),
      maxConsecutiveFailures: parseInt(
        process.env.CLICKHOUSE_MAX_CONSECUTIVE_FAILURES || '3'
      ),
      retryInterval: parseInt(process.env.CLICKHOUSE_RETRY_INTERVAL || '5000'),
    },
  },
  insights: {
    /**
     * @deprecated
     */
    warehouse: {
      enable: Boolean(process.env.INSIGHTS_WAREHOUSE_URL),
      url: process.env.INSIGHTS_WAREHOUSE_URL,
      applicationsJson: process.env.INSIGHTS_WAREHOUSE_APPLICATIONS_JSON,
      retention: {
        userApplicationId:
          process.env.INSIGHTS_WAREHOUSE_RETENTION_USER_APPLICATION_ID,
      },
    },
  },
  allowRegister: checkEnvTrusty(process.env.ALLOW_REGISTER),
  allowOpenapi: checkEnvTrusty(process.env.ALLOW_OPENAPI ?? 'true'),
  websiteId: process.env.WEBSITE_ID,
  sandbox: {
    useVM2: checkEnvTrusty(process.env.USE_VM2),
    memoryLimit: process.env.SANDBOX_MEMORY_LIMIT
      ? Number(process.env.SANDBOX_MEMORY_LIMIT)
      : 16, // unit: MB
    timeout: process.env.SANDBOX_TIMEOUT
      ? Number(process.env.SANDBOX_TIMEOUT)
      : 5000, // unit: ms
  },
  amapToken: process.env.AMAP_TOKEN,
  mapboxToken: process.env.MAPBOX_TOKEN,
  alphaMode: checkEnvTrusty(process.env.ALPHA_MODE),
  disableAnonymousTelemetry: checkEnvTrusty(
    process.env.DISABLE_ANONYMOUS_TELEMETRY
  ),
  customTrackerScriptName: process.env.CUSTOM_TRACKER_SCRIPT_NAME,
  disableAutoClear: checkEnvTrusty(process.env.DISABLE_AUTO_CLEAR), // disable auto clear old data cronjob
  auditLogRetentionDays:
    Number.isSafeInteger(configuredAuditLogRetentionDays) &&
    configuredAuditLogRetentionDays > 0
      ? configuredAuditLogRetentionDays
      : 30,
  // Retention window in days for WebsiteEvent and ApplicationEvent. 0 = disabled.
  analyticsEventRetentionDays,
  disableAccessLogs: checkEnvTrusty(process.env.DISABLE_ACCESS_LOGS), // disable show access logs
  verboseAccessLogs: checkEnvTrusty(process.env.VERBOSE_ACCESS_LOGS),
  debugAIFeature: checkEnvTrusty(process.env.DEBUG_AI_FEATURE), // debug ai feature
  debugInsights: checkEnvTrusty(process.env.DEBUG_INSIGHTS) || isDev, // debug insights
  enableFunctionWorker: checkEnvTrusty(process.env.ENABLE_FUNCTION_WORKER),
  enableFunctionWorkerTypescriptSupport: checkEnvTrusty(
    process.env.ENABLE_FUNCTION_WORKER_TYPESCRIPT_SUPPORT
  ),
  enableWorkerHttpRateLimit: checkEnvTrusty(
    process.env.ENABLE_WORKER_HTTP_RATE_LIMIT
  ),
  registerAutoJoinWorkspaceId: process.env.REGISTER_AUTO_JOIN_WORKSPACE_ID, // dangerous, its will make user auto join workspace rather than create own after register.
  aiGatewayAllowPrivateUrl: checkEnvTrusty(process.env.AI_GATEWAY_ALLOW_PRIVATE_URL),
  aiGatewayCfImageConcurrency:
    Number.isSafeInteger(cfImageConcurrency) && cfImageConcurrency > 0
      ? cfImageConcurrency
      : 8,
  aiGatewayLogClearDays: Number(process.env.AIGATEWAY_LOG_CLEAR_DAYS) || 0,
  aiGatewayPayloadClearDays:
    Number(process.env.AIGATEWAY_PAYLOAD_CLEAR_DAYS) || 0,
  workerExecutionClearDays:
    Number(process.env.WORKER_EXECUTION_CLEAR_DAYS) || 0,
  workerExecutionPayloadClearDays:
    Number(process.env.WORKER_EXECUTION_PAYLOAD_CLEAR_DAYS) || 0,
  workerExecutionRequestPayloadDisabledWorkerIds: parseEnvList(
    process.env.WORKER_EXECUTION_REQUEST_PAYLOAD_DISABLED_WORKER_IDS
  ),
  // Auto disable a monitor that has been continuously down for N days. 0 = disabled.
  autoDisableMonitorDays:
    Number(process.env.AUTO_DISABLE_MONITOR_DAYS) || 0,
};

export function checkEnvTrusty(env: string | undefined): boolean {
  return env === '1' || env === 'true';
}

export function parseEnvList(env: string | undefined): string[] {
  return compact((env ?? '').split(',').map((item) => item.trim()));
}

export function parsePositiveIntegerEnv(
  value: string | undefined,
  fallback: number,
  max = Number.MAX_SAFE_INTEGER
): number {
  const trimmed = value?.trim();
  if (!trimmed || !/^\d+$/.test(trimmed)) {
    return fallback;
  }

  const parsed = Number(trimmed);
  return Number.isSafeInteger(parsed) && parsed > 0 && parsed <= max
    ? parsed
    : fallback;
}
