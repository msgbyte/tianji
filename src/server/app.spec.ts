import request from 'supertest';
import express from 'express';
import { once } from 'node:events';
import { request as httpRequest } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { app, shouldKeepRawBody } from './app.js';
import { prisma } from './model/_client.js';
import { customDomainManager } from './model/page/manager.js';
import { STATIC_PAGE_CSP, invalidateStaticPageCache } from './router/staticPage.js';
import { env } from './utils/env.js';
import { logger } from './utils/logger.js';
import * as rateLimit from './middleware/authRateLimit.js';
import { acquireWorkerHttp } from './middleware/workerLimit.js';

vi.mock('./model/_client.js', () => ({
  prisma: {
    $transaction: vi.fn((read) => read(prisma)),
    aIGateway: { findUnique: vi.fn() },
    functionWorker: { findUnique: vi.fn() },
    functionWorkerEnvironmentVariable: { findMany: vi.fn(async () => []) },
    functionWorkerModuleBinding: { findMany: vi.fn(async () => []) },
    functionWorkerExecution: { createMany: vi.fn(async () => ({ count: 1 })) },
    page: { findUnique: vi.fn() },
    userApiKey: { findUnique: vi.fn(), update: vi.fn(async () => ({})) },
    workspacesOnUsers: { findFirst: vi.fn() },
  },
}));
vi.mock('./cache/index.js', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  buildQueryWithCache: (_name: string, get: unknown) => ({
    get,
    del: vi.fn(),
    update: vi.fn(),
  }),
}));

vi.mock('./trpc/index.js', () => ({
  trpcExpressMiddleware: (_req: any, _res: any, next: any) => next(),
  trpcOpenapiDocument: {},
  trpcOpenapiHttpHandler: vi.fn(),
  trpcMetricsRoute: () => undefined,
}));
vi.mock('@auth/express', () => ({
  ExpressAuth: () => (_req: any, _res: any, next: any) => next(),
}));
vi.mock('./model/auth.js', () => ({ authConfig: {} }));
vi.mock('./model/page/manager.js', () => ({
  customDomainManager: { findPageDomain: vi.fn() },
}));

afterEach(() => vi.restoreAllMocks());
beforeEach(() => {
  vi.mocked(prisma.aIGateway.findUnique).mockResolvedValue({
    id: 'gateway',
    workspaceId: 'workspace',
    modelApiKey: 'upstream-secret',
  } as any);
  vi.mocked(prisma.userApiKey.findUnique).mockResolvedValue({
    user: { id: 'user' },
  } as any);
  vi.mocked(prisma.workspacesOnUsers.findFirst).mockResolvedValue(null);
});

test.each([
  ['post', 'custom/v1/chat/completions'],
  ['post', 'custom/v1/responses'],
  ['post', 'custom/v1/messages'],
  ['get', 'custom/v1/models'],
  ['get', 'anthropic/v1/models'],
])(
  'shared authorization preserves 401 and 403 on %s %s',
  async (method, path) => {
    const url = `/api/ai/workspace/gateway/${path}`;
    for (const status of [403, 401]) {
      if (status === 401)
        vi.mocked(prisma.userApiKey.findUnique).mockResolvedValue(null);
      const result = await request(app)
        [method as 'post'](url)
        .set('Authorization', 'Bearer caller-secret')
        .set('x-api-key', 'caller-secret')
        .send({
          model: 'model',
          messages: [{ role: 'user', content: 'Hola' }],
          input: 'Hola',
          max_tokens: 10,
        });
      expect(result.status).toBe(status);
      expect(result.text).not.toContain('caller-secret');
      expect(result.text).not.toContain('upstream-secret');
    }
  }
);

test.each([
  ['post', 'custom/v1/chat/completions'],
  ['post', 'custom/v1/responses'],
  ['post', 'custom/v1/messages'],
  ['get', 'custom/v1/models'],
  ['get', 'anthropic/v1/models'],
  ['post', 'custom/v1/images/generations'],
  ['post', 'custom/v1beta/models/gemini-2.5-flash:generateContent'],
])(
  'returns 403 when workspace member is excluded by allowedUserIds on %s %s',
  async (method, path) => {
    vi.mocked(prisma.aIGateway.findUnique).mockResolvedValue({
      id: 'gateway',
      workspaceId: 'workspace',
      modelApiKey: 'upstream-secret',
      allowedUserIds: ['allowed-user'],
    } as any);
    vi.mocked(prisma.workspacesOnUsers.findFirst).mockResolvedValue({
      userId: 'user',
    } as any);

    const result = await request(app)
      [method as 'post'](`/api/ai/workspace/gateway/${path}`)
      .set('Authorization', 'Bearer caller-secret')
      .set('x-api-key', 'caller-secret')
      .set('x-goog-api-key', 'caller-secret')
      .send(
        path.includes(':generateContent')
          ? { contents: [{ role: 'user', parts: [{ text: 'Hola' }] }] }
          : {
              model: 'model',
              messages: [{ role: 'user', content: 'Hola' }],
              input: 'Hola',
              max_tokens: 10,
              prompt: 'Hola',
            }
      );

    expect(result.status).toBe(403);
    expect(result.text).not.toContain('caller-secret');
    expect(result.text).not.toContain('upstream-secret');
  }
);

test('returns 403 when a workspace-scoped API key targets a different workspace AI Gateway', async () => {
  vi.mocked(prisma.userApiKey.findUnique).mockResolvedValue({
    user: { id: 'user' },
    role: 'write',
    workspaceId: 'other-workspace',
  } as any);
  vi.mocked(prisma.workspacesOnUsers.findFirst).mockResolvedValue({
    userId: 'user',
    role: 'owner',
  } as any);

  const result = await request(app)
    .post('/api/ai/workspace/gateway/custom/v1/chat/completions')
    .set('Authorization', 'Bearer caller-secret')
    .send({
      model: 'model',
      messages: [{ role: 'user', content: 'Hola' }],
    });

  expect(result.status).toBe(403);
  expect(result.text).not.toContain('caller-secret');
  expect(result.text).not.toContain('upstream-secret');
});

describe('public Worker HTTP execution', () => {
  const url = '/api/worker/workspace/worker';
  const saved = {
    id: 'worker',
    workspaceId: 'workspace',
    creatorId: null,
    ownerId: null,
    name: 'Webhook',
    description: null,
    revision: 1,
    enableCron: false,
    cronExpression: null,
    createdAt: new Date('2026-12-01'),
    visibility: 'Public' as const,
    httpPublishedAt: new Date('2026-12-28T08:00:00Z'),
    updatedAt: new Date('2026-12-28T08:00:00Z'),
    active: true,
    code: `export default { fetch(payload, context) {
      return { payload, type: context.type, request: context.request };
    } };`,
  };
  const findWorker = vi.mocked(prisma.functionWorker.findUnique);
  const enabled = env.enableFunctionWorker;
  const httpRateLimitEnabled = env.enableWorkerHttpRateLimit;
  const redis = env.cache.redisUrl;

  beforeEach(() => {
    env.enableFunctionWorker = true;
    env.enableWorkerHttpRateLimit = false;
    env.cache.redisUrl = undefined;
    findWorker.mockReset().mockResolvedValue(saved);
    vi.mocked(prisma.functionWorkerEnvironmentVariable.findMany).mockClear();
  });

  afterEach(() => {
    env.enableFunctionWorker = enabled;
    env.enableWorkerHttpRateLimit = httpRateLimitEnabled;
    env.cache.redisUrl = redis;
  });

  test.each(['get', 'post', 'put', 'patch', 'delete'] as const)(
    'executes saved code on anonymous %s with HTTP context',
    async (method) => {
      const result = await request(app)
        [method](`${url}?name=query`)
        .set('x-event-type', 'ping')
        .expect(200);
      expect(result.body).toMatchObject({
        payload: { name: 'query' },
        type: 'http',
        request: {
          method: method.toUpperCase(),
          url: '/workspace/worker?name=query',
          headers: { 'x-event-type': 'ping' },
        },
      });
    }
  );

  test('executes HEAD but answers CORS preflight without invoking the Worker', async () => {
    await request(app).options(url).expect(204);
    expect(findWorker).not.toHaveBeenCalled();
    findWorker.mockResolvedValue({
      ...saved,
      code: 'function fetch(input, ctx) { return ctx.request.method; }',
    });
    await request(app).head(url).expect(200).expect('Content-Length', '4');
  });

  test('applies the HTTP quota to the configured client IP behind a proxy when enabled', async () => {
    env.enableWorkerHttpRateLimit = true;
    const ip = '192.0.2.120';
    const leases = await Promise.all(
      Array.from({ length: 5 }, (_, i) =>
        acquireWorkerHttp(ip, 'workspace', String(i))
      )
    );
    vi.stubEnv('CLIENT_IP_HEADER', 'X-Real-IP');
    try {
      await request(app)
        .get(url)
        .set('X-Real-IP', ip)
        .set('X-Forwarded-For', '192.0.2.121')
        .expect(429);
      await request(app).get(url).set('X-Real-IP', '192.0.2.121').expect(200);
    } finally {
      vi.unstubAllEnvs();
      await Promise.all(leases.map((release) => release()));
    }
  });

  test('does not enforce HTTP rate or concurrency limits by default', async () => {
    const ip = '192.0.2.125';
    vi.spyOn(rateLimit, 'getRateLimitIp').mockReturnValue(ip);
    const leases = await Promise.all(
      Array.from({ length: 5 }, (_, i) =>
        acquireWorkerHttp(ip, 'workspace', String(i))
      )
    );
    try {
      await request(app).get(url).expect(200);
    } finally {
      await Promise.all(leases.map((release) => release()));
    }
  });

  test('merges body over query, strips cookie/proxy headers, and forwards webhook auth headers', async () => {
    const payload = {
      name: 'body',
      type: 'test',
      workspaceId: 'other',
      workerId: 'other',
      code: 'function fetch() { return 42; }',
    };
    const result = await request(app)
      .post(`${url}?name=query&action=ping`)
      .set('Cookie', 'session=cookie-secret')
      .set('Authorization', 'Bearer webhook-oidc-token')
      .set('Proxy-Authorization', 'Basic proxy-secret')
      .set('X-Api-Key', 'webhook-api-key')
      .set('X-Hub-Signature-256', 'event-signature')
      .send(payload)
      .expect(200);
    expect(result.body.payload).toEqual({ ...payload, action: 'ping' });
    expect(result.body.type).toBe('http');
    expect(result.body.request.headers).toMatchObject({
      authorization: 'Bearer webhook-oidc-token',
      'x-api-key': 'webhook-api-key',
      'x-hub-signature-256': 'event-signature',
    });
    expect(result.body.request.headers).not.toHaveProperty('cookie');
    expect(result.body.request.headers).not.toHaveProperty(
      'proxy-authorization'
    );
    expect(result.text).not.toContain('cookie-secret');
    expect(result.text).not.toContain('proxy-secret');
    expect(findWorker).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { workspaceId: 'workspace', id: 'worker' },
      })
    );
    expect(
      prisma.functionWorkerEnvironmentVariable.findMany
    ).toHaveBeenCalledWith(
      expect.objectContaining({ where: { workerId: 'worker' } })
    );
  });

  test('returns only the saved result and serves untrusted strings as plain text', async () => {
    findWorker.mockResolvedValue({
      ...saved,
      code: 'async function fetch(input) { return input.value; }',
    });
    for (const value of ['<b>plain</b>', 42]) {
      const res = await request(app).post(url).send({ value }).expect(200);
      expect(res.text).toBe(String(value));
      expect(res.type).toBe('text/plain');
    }
  });

  test('denies private, inactive and missing Workers before loading secrets', async () => {
    findWorker
      .mockResolvedValueOnce({ ...saved, visibility: 'Private' })
      .mockResolvedValueOnce({ ...saved, active: false })
      .mockResolvedValueOnce(null);
    await request(app).post(url).set('Authorization', 'Bearer key').expect(403);
    await request(app).post(url).expect(400);
    await request(app).post('/api/worker/other/worker').expect(404);
    expect(
      prisma.functionWorkerEnvironmentVariable.findMany
    ).not.toHaveBeenCalled();
  });

  test('executes legacy public Workers without httpPublishedAt and denies calls after revocation', async () => {
    findWorker.mockResolvedValue({
      ...saved,
      visibility: 'Public',
      httpPublishedAt: null,
      updatedAt: new Date('2025-12-01'),
    });
    await request(app).get(url).expect(200);
    findWorker.mockResolvedValue({
      ...saved,
      visibility: 'Private',
      httpPublishedAt: null,
    });
    await request(app).get(url).expect(403);
  });

  test('denies a revocation during admission before reading any new secrets', async () => {
    findWorker.mockResolvedValueOnce(saved).mockResolvedValue({
      ...saved,
      visibility: 'Private',
      httpPublishedAt: null,
    });
    await request(app).get(url).expect(403);
    expect(
      prisma.functionWorkerEnvironmentVariable.findMany
    ).not.toHaveBeenCalled();
  });

  test('accepts multi-MiB JSON up to 10 MiB and rejects oversized JSON and disabled Workers without fetching code', async () => {
    await request(app)
      .post(url)
      .send({ data: 'x'.repeat(10 * 1024 * 1024) })
      .expect(413);
    env.enableFunctionWorker = false;
    await request(app).get(url).expect(404);
    expect(findWorker).not.toHaveBeenCalled();

    env.enableFunctionWorker = true;
    findWorker.mockResolvedValue({ ...saved, visibility: 'Private' });
    await request(app)
      .post(url)
      .send({ data: 'x'.repeat(2 * 1024 * 1024) })
      .expect(403);
    expect(findWorker).toHaveBeenCalledOnce();
  });

  test('runs code, secrets and pinned modules from the same published snapshot', async () => {
    const bindings = [
      {
        id: 'binding',
        workerId: 'worker',
        moduleId: 'module',
        moduleRevisionId: 'revision',
        createdAt: saved.createdAt,
        updatedAt: saved.updatedAt,
        importAlias: '@shared/handler',
        moduleRevision: {
          compiledCode: `export function handle(input, ctx) {
            return [input.event, ctx.type, ctx.request.method, ctx.env.NAME];
          }`,
        },
      },
    ];
    const snapshot = {
      functionWorker: {
        findUnique: async () => ({
          ...saved,
          code: `import { handle } from '@shared/handler'; export default { fetch: handle };`,
        }),
      },
      functionWorkerModuleBinding: { findMany: async () => bindings },
      functionWorkerEnvironmentVariable: {
        findMany: async () => [
          { key: 'NAME', type: 'Secret', value: 'saved-name' },
        ],
      },
    };
    vi.mocked(prisma.$transaction).mockImplementationOnce(
      async (read, options) => {
        expect(options?.isolationLevel).toBe('RepeatableRead');
        return read(snapshot as unknown as typeof prisma);
      }
    );
    const result = await request(app)
      .post(url)
      .send({ event: 'order' })
      .expect(200);
    expect(result.body).toEqual(['order', 'http', 'POST', '[secret]']);
  });

  test('blocks private network requests in published code even when trusted jobs can use them', async () => {
    vi.stubEnv('ALLOW_PRIVATE_NETWORK_REQUESTS', 'true');
    try {
      findWorker.mockResolvedValue({
        ...saved,
        code: `async function fetch() {
          try { await request({ url: 'http://127.0.0.1/' }); }
          catch (error) { return error.message.includes('public IP address'); }
          return false;
        }`,
      });
      const result = await request(app).get(url).expect(200);
      expect(result.body).toBe(true);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  test('refuses HTTP execution when rate limiting is enabled and slots are full or admission is unavailable', async () => {
    env.enableWorkerHttpRateLimit = true;
    const ip = '192.0.2.37';
    vi.spyOn(rateLimit, 'getRateLimitIp').mockReturnValue(ip);
    const leases = await Promise.all(
      Array.from({ length: 5 }, (_, i) =>
        acquireWorkerHttp(ip, 'workspace', String(i))
      )
    );
    try {
      await request(app).get(url).expect(429);
    } finally {
      await Promise.all(leases.map((release) => release()));
    }
    env.cache.redisUrl = 'redis://localhost';
    vi.spyOn(rateLimit, 'getRateLimitRedisClient').mockRejectedValue(
      new Error('unavailable')
    );
    await request(app).get(url).expect(503);
    expect(
      prisma.functionWorkerEnvironmentVariable.findMany
    ).not.toHaveBeenCalled();
  });

  test('does not expose script or storage failures in public responses', async () => {
    vi.spyOn(logger, 'error').mockReturnValue(logger);
    findWorker
      .mockRejectedValueOnce(new Error('internal-host'))
      .mockResolvedValue({
        ...saved,
        code: 'function fetch() { throw new Error("internal-host"); }',
      });
    for (let i = 0; i < 2; i++) {
      const res = await request(app).get(url).expect(500);
      expect(res.body).toEqual({
        success: false,
        error: 'Internal server error during worker execution',
      });
    }
  });
});

test.each(['GET', 'POST', 'PUT', 'OPTIONS'])(
  'unknown API %s returns JSON 404, not the SPA',
  async (method) => {
    const result = await request(app)
      [
        method.toLowerCase() as 'get'
      ]('/api/ai/workspace/gateway/custom/v1beta/files')
      .set('Accept', 'text/html')
      .timeout(1000);
    // CORS handles OPTIONS itself.
    expect(result.status).toBe(method === 'OPTIONS' ? 204 : 404);
    if (method !== 'OPTIONS') {
      expect(result.headers['content-type']).toContain('application/json');
      expect(result.body).toEqual({ message: 'API endpoint not found.' });
    }
  }
);
test.each([
  '/api/unknown-path',
  '/api/ai/workspace/gateway/openai/v1/unknown-path',
])('unknown non-Gemini API %s returns a generic JSON 404', async (path) => {
  const result = await request(app).get(path).set('Accept', 'text/html');
  expect(result.status).toBe(404);
  expect(result.headers['content-type']).toContain('application/json');
  expect(result.body).toEqual({ message: 'API endpoint not found.' });
});
test('unknown Gemini action preserves the native 404 envelope', async () => {
  const result = await request(app)
    .post('/api/ai/workspace/gateway/custom/v1beta/models/model:unknownAction')
    .send({});
  expect(result.status).toBe(404);
  expect(result.headers['content-type']).toContain('application/json');
  expect(result.body).toEqual({
    error: {
      code: 404,
      status: 'NOT_FOUND',
      message: 'Gemini endpoint not found.',
    },
  });
});
test.each(['post', 'put', 'delete'])(
  'unknown non-API %s also ends',
  async (method) => {
    expect(
      (await request(app)[method as 'post']('/unknown-path').timeout(1000))
        .status
    ).toBe(404);
  }
);
test('preserves the frontend HTML GET fallback', async () => {
  const sendFile = vi
    .spyOn(express.response, 'sendFile')
    .mockImplementation(function (this: express.Response) {
      this.type('html').send('<html>SPA</html>');
      return this;
    });
  const result = await request(app)
    .get('/ai-gateway/example')
    .set('Accept', 'text/html');
  expect(result.status).toBe(200);
  expect(sendFile).toHaveBeenCalledWith(
    expect.stringContaining('public/index.html')
  );
});
test.each(['{bad', '{"contents":'])(
  'malformed JSON has a Gemini 400 envelope',
  async (body) => {
    const result = await request(app)
      .post(
        '/api/ai/workspace/gateway/custom/v1beta/models/model:generateContent'
      )
      .type('json')
      .send(body);
    expect(result.status).toBe(400);
    expect(result.body).toMatchObject({
      error: { code: 400, status: 'INVALID_ARGUMENT' },
    });
  }
);

test('aborted JSON requests log upload duration, endpoint and byte counts without secrets', async () => {
  const log = vi.spyOn(logger, 'error').mockReturnValue(logger);
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const client = httpRequest({
    host: '127.0.0.1',
    port: (server.address() as AddressInfo).port,
    method: 'POST',
    path: '/api/worker/workspace/worker?token=query-secret',
    headers: {
      'content-type': 'application/json',
      'content-length': '100',
      authorization: 'Bearer header-secret',
    },
  });
  client.on('error', () => {});
  server.once('request', (req) => {
    req.once('data', () => setTimeout(() => client.destroy(), 100));
  });

  try {
    const startedAt = performance.now();
    client.write('{"secret":"body-secret"');
    await vi.waitFor(() => expect(log).toHaveBeenCalled());
    const output = String(log.mock.calls[0][0]);
    expect(output).toContain('[express]');
    expect(output).toContain('/api/worker/workspace/worker');
    const entry = JSON.parse(output.slice('[express] '.length));
    expect(entry).toMatchObject({
      message: 'request aborted',
      method: 'POST',
      path: '/api/worker/workspace/worker',
      status: 400,
      type: 'request.aborted',
      code: 'ECONNABORTED',
      received: Buffer.byteLength('{"secret":"body-secret"'),
      expected: 100,
    });
    expect(entry.durationMs).toBeGreaterThanOrEqual(75);
    expect(entry.durationMs).toBeLessThanOrEqual(
      Math.ceil(performance.now() - startedAt)
    );
    expect(output).not.toContain('secret');
  } finally {
    client.destroy();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test.each([
  ['/api/website/batch', '/api/website/batch'],
  ['/api/push/path-secret', '/api/push/:pushToken'],
  ['/API/PUSH/path-secret', '/api/push/:pushToken'],
  [
    '/api/ai/workspace/gateway/custom/v1beta/models/model:generateContent',
    '/api/ai/workspace/gateway/custom/v1beta/models/model:generateContent',
  ],
])('parser errors on %s log the endpoint without payload excerpts', async (path, loggedPath) => {
  const log = vi.spyOn(logger, 'error').mockReturnValue(logger);
  const result = await request(app)
    .post(`${path}?token=query-secret`)
    .type('json')
    .send('{"secret":"body-secret" invalid}');
  expect(result.status).toBe(400);
  expect(log).toHaveBeenCalledTimes(1);
  const output = String(log.mock.calls[0][0]);
  expect(JSON.parse(output.slice('[express] '.length))).toMatchObject({
    message: 'Invalid JSON body.',
    method: 'POST',
    path: loggedPath,
    status: 400,
    type: 'entity.parse.failed',
  });
  expect(output).not.toContain('secret');
});

test('retains rawBody only for billing and ai routes', () => {
  expect(
    shouldKeepRawBody({ originalUrl: '/api/billing/webhook', url: '/api/billing/webhook' })
  ).toBe(true);
  expect(
    shouldKeepRawBody({
      originalUrl: '/API/AI/workspace/gateway/custom/v1/images/edits?x=1',
      url: '/API/AI/workspace/gateway/custom/v1/images/edits?x=1',
    })
  ).toBe(true);
  expect(
    shouldKeepRawBody({
      originalUrl: '/api/worker/workspace/worker',
      url: '/api/worker/workspace/worker',
    })
  ).toBe(false);
  expect(
    shouldKeepRawBody({
      originalUrl: '/api/website/batch',
      url: '/api/website/batch',
    })
  ).toBe(false);
  expect(
    shouldKeepRawBody({
      originalUrl: '/api/ai-router/workspace/router/openai/v1/chat/completions',
      url: '/api/ai-router/workspace/router/openai/v1/chat/completions',
    })
  ).toBe(false);
});

test('customDomain middleware skips primary PUBLIC_URL host and invalid hosts', async () => {
  const originalPublicUrl = env.publicUrl;
  env.publicUrl = 'https://app.tianji.example.com';

  const sendFile = vi
    .spyOn(express.response, 'sendFile')
    .mockImplementation(function (this: express.Response) {
      this.type('html').send('<html>SPA</html>');
      return this;
    });

  vi.mocked(customDomainManager.findPageDomain).mockResolvedValue({
    type: 'static',
    html: 'Wrong host',
  });

  try {
    for (const host of [
      'app.tianji.example.com',
      'APP.TIANJI.EXAMPLE.COM.',
      'tianji:12345',
      'localhost:12345',
      '127.0.0.1:12345',
    ]) {
      vi.mocked(customDomainManager.findPageDomain).mockClear();
      const result = await request(app)
        .get('/dashboard')
        .set('Host', host)
        .set('Accept', 'text/html');

      expect(result.status).toBe(200);
      expect(result.text).toBe('<html>SPA</html>');
      expect(result.headers['content-security-policy']).toBeUndefined();
      expect(customDomainManager.findPageDomain).not.toHaveBeenCalled();
    }
    for (const headers of [
      { host: 'tianji:12345', 'x-forwarded-proto': 'https' },
      { host: 'tianji:12345', 'x-forwarded-host': 'app.tianji.example.com' },
      { host: 'app.tianji.example.com', 'x-forwarded-host': 'intranet' },
    ]) {
      const result = await request(app)
        .get('/dashboard')
        .set(headers)
        .set('Accept', 'text/html')
        .expect(200);
      expect(result.text).toBe('<html>SPA</html>');
    }
    expect(customDomainManager.findPageDomain).not.toHaveBeenCalled();
    expect(sendFile).toHaveBeenCalled();
  } finally {
    env.publicUrl = originalPublicUrl;
    vi.mocked(customDomainManager.findPageDomain).mockReset();
  }
});

test.each([undefined, '*/*', 'text/*'])(
  'custom domain takes priority over deep links and direct slugs with Accept %j',
  async (accept) => {
    const lookup = vi.mocked(customDomainManager.findPageDomain);
    lookup.mockResolvedValue({ type: 'static', html: '<p>Bound page</p>' });
    try {
      for (const path of ['/guide/v1.2', '/p/other-page']) {
        const visit = request(app).get(path).set('Host', 'docs.customer.com');
        if (accept) visit.set('Accept', accept);
        const result = await visit.expect(200);
        expect(result.text).toBe('<p>Bound page</p>');
        expect(result.get('Content-Security-Policy')).toBe(STATIC_PAGE_CSP);
        expect(result.get('Cache-Control')).toBe('no-store');
        expect(result.get('Vary')?.split(/,\s*/)).toEqual(
          expect.arrayContaining(['Accept', 'X-Forwarded-Host'])
        );
      }
    } finally {
      lookup.mockReset();
    }
  }
);

test('non-HTML requests bypass custom domains and vary the fallback by Accept', async () => {
  const lookup = vi.mocked(customDomainManager.findPageDomain).mockClear();
  const result = await request(app)
    .get('/p/another-page')
    .set('Host', 'docs.customer.com')
    .set('Accept', 'application/json')
    .expect(404);
  expect(result.get('Vary')?.split(/,\s*/)).toContain('Accept');
  expect(lookup).not.toHaveBeenCalled();
});

test('serves current domain content after a remote rename, rebind and unbind', async () => {
  const lookup = vi.mocked(customDomainManager.findPageDomain);
  lookup
    .mockResolvedValueOnce({ type: 'status', slug: 'first' })
    .mockResolvedValueOnce({ type: 'status', slug: 'renamed' })
    .mockResolvedValueOnce({ type: 'static', html: 'Reassigned' })
    .mockResolvedValueOnce(null);
  vi.spyOn(express.response, 'sendFile').mockImplementation(function (
    this: express.Response
  ) {
    this.type('html').send('<html>SPA</html>');
    return this;
  });
  const visit = () =>
    request(app)
      .get('/dashboard')
      .set('Host', 'reassigned.customer.example.com')
      .set('Accept', 'text/html')
      .expect(200);
  expect((await visit()).text).toContain('src="/status/first"');
  expect((await visit()).text).toContain('src="/status/renamed"');
  const reassigned = await visit();
  expect(reassigned.text).toBe('Reassigned');
  expect(reassigned.get('Cache-Control')).toBe('no-store');
  expect((await visit()).text).toBe('<html>SPA</html>');
});

test('customDomain middleware isolates static pages with CSP sandbox and preserves status pages', async () => {
  const originalPublicUrl = env.publicUrl;
  env.publicUrl = 'https://app.tianji.example.com';

  try {
    vi.mocked(customDomainManager.findPageDomain).mockResolvedValue({
      type: 'static',
      html: '<html><body><script>alert(1)</script>Hola</body></html>',
    });

    const staticRes = await request(app)
      .get('/')
      .set('Host', 'docs.customer.example.com')
      .set('Accept', 'text/html');

    expect(staticRes.status).toBe(200);
    expect(staticRes.text).toContain('Hola');
    const internal = await request(app)
      .get('/')
      .set('Host', 'tianji:12345')
      .set('X-Forwarded-Host', 'docs.corp1')
      .set('Accept', 'text/html')
      .expect(200);
    expect(internal.text).toContain('Hola');
    expect(internal.get('Content-Security-Policy')).toBe(STATIC_PAGE_CSP);
    expect(staticRes.headers['content-security-policy']).toBe(STATIC_PAGE_CSP);
    expect(staticRes.headers['content-security-policy']).toContain('sandbox');
    expect(staticRes.headers['content-security-policy']).not.toContain(
      'allow-same-origin'
    );
    expect(staticRes.headers['x-content-type-options']).toBe('nosniff');
    expect(staticRes.headers['referrer-policy']).toBe('no-referrer');

    vi.mocked(customDomainManager.findPageDomain).mockResolvedValue({
      slug: 'service-status',
      type: 'status',
    });

    const statusRes = await request(app)
      .get('/')
      .set('Host', 'status.customer.example.com')
      .set('Accept', 'text/html');

    expect(statusRes.status).toBe(200);
    expect(statusRes.text).toContain('/status/service-status');
    const internalStatus = await request(app)
      .get('/')
      .set('Host', 'tianji:12345')
      .set('X-Forwarded-Host', 'intranet:8080')
      .set('Accept', 'text/html')
      .expect(200);
    expect(internalStatus.text).toContain('src="/status/service-status"');

    vi.spyOn(express.response, 'sendFile').mockImplementation(function (
      this: express.Response
    ) {
      this.type('html').send('<html>SPA</html>');
      return this;
    });
    const frame = await request(app)
      .get('/status/service-status')
      .set('Host', 'tianji:12345')
      .set('X-Forwarded-Host', 'intranet:8080')
      .set('Accept', 'text/html')
      .expect(200);
    expect(frame.text).toBe('<html>SPA</html>');
    expect(frame.get('Cache-Control')).toBe('no-store');
    const otherStatus = await request(app)
      .get('/status/different')
      .set('Host', 'status.customer.example.com')
      .set('Accept', '*/*')
      .expect(200);
    expect(otherStatus.text).toContain('src="/status/service-status"');

    vi.mocked(customDomainManager.findPageDomain).mockClear();
    for (const path of [
      '/assets/missing-module.js',
      '/assets/nested/styles.css',
      '/locales/missing/translation.json',
      '/favicon.ico',
    ]) {
      const asset = await request(app)
        .get(path)
        .set('Host', 'tianji:12345')
        .set('X-Forwarded-Host', 'intranet:8080')
        .set('Accept', '*/*');
      expect(asset.text ?? '').not.toContain('<iframe');
    }
    expect(customDomainManager.findPageDomain).not.toHaveBeenCalled();
    expect(statusRes.headers['content-security-policy']).toBeUndefined();
  } finally {
    env.publicUrl = originalPublicUrl;
    vi.mocked(customDomainManager.findPageDomain).mockReset();
  }
});

test('GET /p/:slug applies static page CSP sandbox headers', async () => {
  await invalidateStaticPageCache('direct-static');
  vi.mocked(prisma.page.findUnique).mockResolvedValue({
    id: 'page-direct',
    slug: 'direct-static',
    type: 'static',
    payload: { html: '<h1>Static Page</h1>' },
  } as any);

  try {
    const res = await request(app)
      .get('/p/direct-static')
      .set('Accept', 'text/html');

    expect(res.status).toBe(200);
    expect(res.text).toBe('<h1>Static Page</h1>');
    expect(res.headers['content-security-policy']).toBe(STATIC_PAGE_CSP);
    expect(res.headers['content-security-policy']).toContain('sandbox');
    expect(res.headers['content-security-policy']).not.toContain(
      'allow-same-origin'
    );
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['referrer-policy']).toBe('no-referrer');
  } finally {
    await invalidateStaticPageCache('direct-static');
  }
});
