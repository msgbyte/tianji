import 'express-async-errors';
import express from 'express';
import { request as httpRequest, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { once } from 'node:events';
import request from 'supertest';
import { GoogleGenAI } from '@google/genai';
import { Prisma } from '@prisma/client';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { aiGatewayRouter } from '../../router/aiGateway.js';
import { prisma } from '../_client.js';
import { checkQuotaAlert } from './quotaAlert.js';
import { AI_GATEWAY_STREAM_HEARTBEAT } from '../aiGateway.js';

vi.hoisted(() => vi.stubEnv('AI_GATEWAY_ALLOW_PRIVATE_URL', 'true'));

// Minimal SSE framing fixture from @google/genai 1.30.0 ApiClient.processStreamResponse,
// bundled with Gemini CLI 0.61.0. Preserve its anchored regex and EOF check.
// https://github.com/googleapis/js-genai/blob/v1.30.0/src/_api_client.ts
function parseLegacyGeminiStream(chunks: Uint8Array[]) {
  const decoder = new TextDecoder();
  const events: unknown[] = [];
  const responseLineRE = /^\s*data: (.*)(?:\n\n|\r\r|\r\n\r\n)/;
  let buffer = '';
  for (const chunk of chunks) {
    buffer += decoder.decode(chunk, { stream: true });
    let match = buffer.match(responseLineRE);
    while (match) {
      events.push(JSON.parse(match[1]));
      buffer = buffer.slice(match[0].length);
      match = buffer.match(responseLineRE);
    }
  }
  if (buffer.trim().length > 0) {
    throw new Error('Incomplete JSON segment at the end');
  }
  return events;
}

test.each([false, true])(
  'legacy Gemini parser ignores leading, middle and trailing heartbeats (bytewise: %s)',
  (bytewise) => {
    const events = [
      { candidates: [{ content: { parts: [{ text: 'Olé 🌍' }] } }] },
      {
        candidates: [
          {
            content: {
              parts: [
                { functionCall: { name: 'weather', args: { city: 'Madrid' } } },
              ],
            },
            finishReason: 'STOP',
          },
        ],
      },
    ];
    const encode = (heartbeat: string) =>
      new TextEncoder().encode(
        heartbeat +
          events
            .map((event) => `data: ${JSON.stringify(event)}\n\n`)
            .join(heartbeat) +
          heartbeat +
          heartbeat
      );
    const chunks = (bytes: Uint8Array) =>
      bytewise ? [...bytes].map((byte) => Uint8Array.of(byte)) : [bytes];
    expect(
      parseLegacyGeminiStream(chunks(encode(AI_GATEWAY_STREAM_HEARTBEAT)))
    ).toEqual(events);
    expect(() => parseLegacyGeminiStream(chunks(encode(': PING\n\n')))).toThrow(
      'Incomplete JSON segment at the end'
    );
    expect(() =>
      parseLegacyGeminiStream(
        chunks(new TextEncoder().encode('data: {"partial":'))
      )
    ).toThrow('Incomplete JSON segment at the end');
  }
);

vi.mock('../_client.js', () => ({
  prisma: {
    aIGateway: { findUnique: vi.fn() },
    aIGatewayLogs: { create: vi.fn(), update: vi.fn() },
    userApiKey: { findUnique: vi.fn(), update: vi.fn() },
    workspacesOnUsers: { findFirst: vi.fn() },
  },
}));
vi.mock('./quotaAlert.js', () => ({ checkQuotaAlert: vi.fn() }));
vi.mock('../../cache/index.js', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  buildQueryWithCache: (_name: string, get: unknown) => ({ get, del: vi.fn() }),
}));

const prefix = '/api/ai/workspace/gateway/custom';
const contents = [{ role: 'user', parts: [{ text: 'Hola' }] }];
const usageMetadata = {
  promptTokenCount: 100,
  candidatesTokenCount: 5,
  thoughtsTokenCount: 15,
  cachedContentTokenCount: 40,
  totalTokenCount: 120,
};
const response = {
  candidates: [
    {
      index: 0,
      content: { role: 'model', parts: [{ text: 'Hola' }] },
      finishReason: 'STOP',
    },
  ],
  usageMetadata,
};
let servers: Server[] = [];
let received: { url: string; body: any; headers: any }[] = [];
let relayHandler: express.RequestHandler;
let relayUrl: string;
let gateway: any;
const app = express();
app.use(express.json());
app.use('/api/ai', aiGatewayRouter);
app.use((_req, res) => {
  res.status(404).json({ error: { code: 404 } });
});
app.use(((err, _req, res, _next) => {
  res.status(err.status || 500).json({ error: { code: err.status || 500 } });
}) as express.ErrorRequestHandler);

async function listen(application: express.Express) {
  const server = application.listen(0, '127.0.0.1');
  servers.push(server);
  await once(server, 'listening');
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

function post(
  action = 'generateContent',
  body: any = { contents },
  model = 'relay/gemini',
  version = 'v1beta'
) {
  return request(app)
    .post(
      `${prefix}/${version}/models/${model}:${action}${action === 'streamGenerateContent' ? '?alt=sse' : ''}`
    )
    .set('x-goog-api-key', 'test-upstream-key')
    .send(body);
}

function redirectUpstream(baseUrl: string) {
  gateway.customModelBaseUrl = baseUrl;
  const fetch = globalThis.fetch;
  // Keep the real SDK and HTTP transport, but send the request to the local relay.
  vi.spyOn(globalThis, 'fetch').mockImplementation((input, init) => {
    const url = new URL(input instanceof Request ? input.url : input);
    expect(url.origin).toBe(new URL(baseUrl).origin);
    return fetch(new URL(url.pathname + url.search, relayUrl), init);
  });
}

beforeEach(async () => {
  vi.resetAllMocks();
  received = [];
  relayHandler = (_req, res) => {
    res.json(response);
  };
  const relay = express();
  relay.use(express.json());
  relay.use((req, res, next) => {
    received.push({ url: req.url, body: req.body, headers: req.headers });
    relayHandler(req, res, next);
  });
  relayUrl = await listen(relay);
  gateway = {
    id: 'gateway',
    workspaceId: 'workspace',
    customModelBaseUrl: `${relayUrl}/gemini`,
    customModelStrategy: { price: { input: 2, output: 6, cacheRead: 0.5 } },
  };
  vi.mocked(prisma.aIGateway.findUnique).mockResolvedValue(gateway);
  vi.mocked(prisma.aIGatewayLogs.create).mockResolvedValue({
    id: 'log',
  } as any);
  vi.mocked(prisma.aIGatewayLogs.update).mockResolvedValue({} as any);
  vi.mocked(prisma.userApiKey.findUnique).mockResolvedValue({
    user: { id: 'user' },
  } as any);
  vi.mocked(prisma.userApiKey.update).mockResolvedValue({} as any);
  vi.mocked(prisma.workspacesOnUsers.findFirst).mockResolvedValue({
    userId: 'user',
  } as any);
  vi.mocked(checkQuotaAlert).mockResolvedValue(undefined);
});

afterEach(async () => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  await Promise.all(
    servers.map(
      (server) =>
        new Promise<void>((resolve) => {
          server.close(() => resolve());
          server.closeAllConnections();
        })
    )
  );
  servers = [];
});

describe('Gemini native relay with the official SDK', () => {
  test('does not follow a redirect returned by a custom Gemini relay', async () => {
    relayHandler = (req, res) => {
      if (req.path === '/redirected') res.json(response);
      else res.redirect(307, relayUrl + '/redirected');
    };

    expect((await post()).status).toBe(502);
    expect(received.map(({ url }) => url)).toEqual([
      '/gemini/v1beta/models/relay/gemini:generateContent',
    ]);
  });

  test.each(['generateContent', 'streamGenerateContent', 'countTokens'])(
    'authenticates custom relay %s with the stored upstream key',
    async (action) => {
      redirectUpstream('https://relay.example/v1beta');
      gateway.modelApiKey = 'stored-upstream-key';
      relayHandler = (req, res) => {
        if (req.headers.authorization !== 'Bearer stored-upstream-key') {
          res.status(401).json({ error: { message: 'invalid api key' } });
        } else if (action === 'streamGenerateContent') {
          res
            .type('text/event-stream')
            .end(`data: ${JSON.stringify(response)}\n\n`);
        } else {
          res.json(action === 'countTokens' ? { totalTokens: 42 } : response);
        }
      };

      const result = await post(action)
        .set('x-goog-api-key', 'caller-secret-key')
        .set('Authorization', 'Bearer caller-secret-key')
        .set('x-session-id', 'test-session');

      expect(result.status).toBe(200);
      if (action === 'streamGenerateContent') {
        expect(result.text).toContain('Hola');
        expect(result.text).toContain('STOP');
      } else {
        expect(result.body).toEqual(
          action === 'countTokens' ? { totalTokens: 42 } : response
        );
      }
      expect(received).toHaveLength(1);
      expect(received[0].url).toBe(
        `/v1beta/models/relay/gemini:${action}${action === 'streamGenerateContent' ? '?alt=sse' : ''}`
      );
      expect(received[0].headers).toMatchObject({
        authorization: 'Bearer stored-upstream-key',
        'x-goog-api-key': 'stored-upstream-key',
        'x-session-id': 'test-session',
      });
      expect(JSON.stringify(received[0])).not.toContain('caller-secret-key');
    }
  );

  test.each([
    'https://relay.example/v1beta',
    'https://generativelanguage.googleapis.com.example/v1beta',
    'https://notgoogleapis.com/v1beta',
  ])('preserves BYOK for custom relay %s', async (baseUrl) => {
    redirectUpstream(baseUrl);
    expect((await post()).status).toBe(200);
    expect(received[0].headers).toMatchObject({
      authorization: 'Bearer test-upstream-key',
      'x-goog-api-key': 'test-upstream-key',
    });
    expect(prisma.userApiKey.findUnique).not.toHaveBeenCalled();
  });

  test.each([
    'https://generativelanguage.googleapis.com/v1beta',
    'https://generativelanguage.mtls.googleapis.com/v1beta',
  ])('preserves API key authentication for %s', async (baseUrl) => {
    redirectUpstream(baseUrl);
    expect((await post()).status).toBe(200);
    expect(received[0].headers['x-goog-api-key']).toBe('test-upstream-key');
    expect(received[0].headers.authorization).toBeUndefined();
  });

  test.each([401, 403])(
    'rejects unauthorized callers before contacting the upstream: %s',
    async (status) => {
      redirectUpstream('https://relay.example/v1beta');
      gateway.modelApiKey = 'stored-upstream-key';
      if (status === 401)
        vi.mocked(prisma.userApiKey.findUnique).mockResolvedValue(null);
      else
        vi.mocked(prisma.workspacesOnUsers.findFirst).mockResolvedValue(null);

      expect((await post()).status).toBe(status);
      expect(received).toHaveLength(0);
      expect(prisma.aIGatewayLogs.create).not.toHaveBeenCalled();
    }
  );

  test('redacts caller and stored keys from upstream errors and logs without retrying', async () => {
    redirectUpstream('https://relay.example/v1beta');
    gateway.modelApiKey = 'stored-upstream-key';
    relayHandler = (_req, res) => {
      res.status(401).json({
        error: { message: 'Invalid caller-secret-key or stored-upstream-key' },
      });
    };

    const result = await post().set('x-goog-api-key', 'caller-secret-key');
    expect(result.status).toBe(401);
    expect(received).toHaveLength(1);
    await vi.waitFor(() =>
      expect(prisma.aIGatewayLogs.update).toHaveBeenCalled()
    );
    const serialized = JSON.stringify({
      response: result.body,
      created: vi.mocked(prisma.aIGatewayLogs.create).mock.calls,
      updated: vi.mocked(prisma.aIGatewayLogs.update).mock.calls,
    });
    expect(serialized).not.toContain('caller-secret-key');
    expect(serialized).not.toContain('stored-upstream-key');
  });

  test('rejects generation responses from upstream countTokens', async () => {
    redirectUpstream('https://relay.example/v1beta');
    const result = await post('countTokens');
    expect(result.status).toBe(502);
    expect(result.body.error.message).toBe('Invalid Gemini token count.');
    expect(received).toHaveLength(1);
  });

  test.each(['', '/'])(
    'preserves OpenAI model discovery at /v1/models%s',
    async (suffix) => {
      gateway.customModelBaseUrl = `${relayUrl}/v1`;
      const models = {
        object: 'list',
        data: [
          { id: 'relay-model', object: 'model', created: 0, owned_by: 'relay' },
        ],
      };
      relayHandler = (_req, res) => {
        res.json(models);
      };

      const result = await request(app)
        .get(`${prefix}/v1/models${suffix}`)
        .set('Authorization', 'Bearer test-upstream-key');

      expect(result.status).toBe(200);
      expect(result.body).toEqual(models);
      expect(received).toHaveLength(1);
      expect(received[0].url).toBe('/v1/models');
    }
  );

  test.each([
    { promptTokenCount: 2147483648 },
    { candidatesTokenCount: 2147483647, thoughtsTokenCount: 1 },
    { cachedContentTokenCount: -1 },
    { thoughtsTokenCount: 1.5 },
    { promptTokenCount: '100' },
  ])('rejects usage that cannot be safely logged: %j', async (invalidUsage) => {
    relayHandler = (_req, res) => {
      res.json({ ...response, usageMetadata: invalidUsage });
    };
    expect((await post()).status).toBe(502);
    await vi.waitFor(() =>
      expect(prisma.aIGatewayLogs.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            status: 'Failed',
            inputToken: 0,
            outputToken: 0,
            responsePayload: expect.objectContaining({
              gateway: expect.objectContaining({ priceKnown: false }),
            }),
          }),
        })
      )
    );
    expect(checkQuotaAlert).not.toHaveBeenCalled();
  });
  test.each([false, true])(
    'preserves citations through a downstream SDK, stream=%s',
    async (stream) => {
      const citationSources = [
        {
          startIndex: 0,
          endIndex: 4,
          uri: 'https://example.com/source',
          license: 'CC-BY',
        },
      ];
      const native = {
        ...response,
        candidates: [
          { ...response.candidates[0], citationMetadata: { citationSources } },
        ],
      };
      relayHandler = (_req, res) => {
        if (stream)
          res
            .type('text/event-stream')
            .end(`data: ${JSON.stringify(native)}\n\n`);
        else res.json(native);
      };
      const wire = await post(
        stream ? 'streamGenerateContent' : 'generateContent'
      );
      const data = stream ? JSON.parse(wire.text.slice(6)) : wire.body;
      expect(data.candidates[0].citationMetadata).toEqual({ citationSources });
      const baseUrl = await listen(app);
      const ai = new GoogleGenAI({
        apiKey: 'test-upstream-key',
        httpOptions: { baseUrl: `${baseUrl}${prefix}` },
      });
      const params = { model: 'gemini', contents };
      if (stream) {
        for await (const chunk of await ai.models.generateContentStream(params))
          expect(chunk.candidates?.[0].citationMetadata?.citations).toEqual(
            citationSources
          );
      } else {
        expect(
          (await ai.models.generateContent(params)).candidates?.[0]
            .citationMetadata?.citations
        ).toEqual(citationSources);
      }
    }
  );
  test('enforces a total deadline even while native stream chunks keep arriving', async () => {
    let upstream: express.Response;
    relayHandler = (_req, res) => {
      upstream = res;
      res.type('text/event-stream');
    };
    const baseUrl = await listen(app);
    vi.useFakeTimers({
      toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'],
    });
    const ai = new GoogleGenAI({
      apiKey: 'test-upstream-key',
      httpOptions: {
        baseUrl: `${baseUrl}${prefix}`,
        retryOptions: { attempts: 1 },
      },
    });
    let seen = 0;
    const done = (async () => {
      for await (const _chunk of await ai.models.generateContentStream({
        model: 'gemini',
        contents,
      }))
        seen++;
    })().then(
      () => null,
      (error) => error
    );
    await vi.waitFor(() => expect(received).toHaveLength(1));
    for (let i = 1; i <= 10; i++) {
      upstream!.write(
        `data: ${JSON.stringify({ candidates: [{ content: { parts: [{ text: 'Partial' }] } }] })}\n\n`
      );
      await vi.waitFor(() => expect(seen).toBe(i));
      if (i < 10) await vi.advanceTimersByTimeAsync(60_000);
    }
    await vi.advanceTimersByTimeAsync(60_001);
    expect(await done).toBeInstanceOf(Error);
    vi.useRealTimers();
    await vi.waitFor(() =>
      expect(prisma.aIGatewayLogs.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            status: 'Failed',
            responsePayload: expect.objectContaining({
              error: expect.objectContaining({ code: 504 }),
            }),
          }),
        })
      )
    );
  });
  test.each(['broken-json', 'incomplete', 'error-event', 'invalid-usage'])(
    'reports %s streams as failures to an official SDK client',
    async (mode) => {
      relayHandler = (_req, res) => {
        res.type('text/event-stream');
        res.write(
          `data: ${JSON.stringify({ candidates: [{ index: 0, content: { parts: [{ text: 'Partial' }] } }], usageMetadata })}\n\n`
        );
        setTimeout(
          () =>
            res.end(
              mode === 'broken-json'
                ? 'data: {bad}\n\n'
                : mode === 'invalid-usage'
                  ? 'data: {"usageMetadata":{"promptTokenCount":2147483648}}\n\n'
                  : mode === 'error-event'
                    ? 'data: {"error":{"code":429,"status":"RESOURCE_EXHAUSTED","message":"Denied"}}\n\n'
                    : ''
            ),
          10
        );
      };
      const baseUrl = await listen(app);
      const ai = new GoogleGenAI({
        apiKey: 'test-upstream-key',
        httpOptions: {
          baseUrl: `${baseUrl}${prefix}`,
          retryOptions: { attempts: 1 },
        },
      });
      let chunks = 0;
      await expect(
        (async () => {
          for await (const _chunk of await ai.models.generateContentStream({
            model: 'gemini',
            contents,
          }))
            chunks++;
        })()
      ).rejects.toThrow();
      expect(chunks).toBe(1);
      await vi.waitFor(() =>
        expect(prisma.aIGatewayLogs.update).toHaveBeenCalledWith(
          expect.objectContaining({
            data: expect.objectContaining({
              status: 'Failed',
              inputToken: 100,
              outputToken: 20,
            }),
          })
        )
      );
      expect(checkQuotaAlert).toHaveBeenCalledWith(
        'workspace',
        'gateway',
        0.00026
      );
      expect(received).toHaveLength(1);
    }
  );

  test('treats safety blocking as a successful native terminal response', async () => {
    const blocked = { promptFeedback: { blockReason: 'SAFETY' } };
    relayHandler = (_req, res) => {
      res.type('text/event-stream').end(`data: ${JSON.stringify(blocked)}\n\n`);
    };
    expect((await post('streamGenerateContent')).text).toBe(
      `data: ${JSON.stringify(blocked)}\n\n`
    );
    await vi.waitFor(() =>
      expect(prisma.aIGatewayLogs.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            status: 'Success',
            responsePayload: expect.objectContaining({
              gateway: expect.objectContaining({
                usageSource: 'unknown',
                priceKnown: false,
              }),
            }),
          }),
        })
      )
    );
  });

  test('streams content and records usage with zero data retention', async () => {
    gateway.zeroDataRetention = true;
    vi.mocked(prisma.aIGatewayLogs.create).mockResolvedValue({
      id: 'log',
      requestPayload: null,
    } as any);
    const frame = `data: ${JSON.stringify(response)}\n\n`;
    relayHandler = (_req, res) => {
      res.type('text/event-stream').end(frame);
    };

    const wire = await post('streamGenerateContent');
    expect(
      parseLegacyGeminiStream([new TextEncoder().encode(wire.text)])
    ).toEqual([response]);
    expect(prisma.aIGatewayLogs.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        requestPayload: Prisma.JsonNull,
        responsePayload: Prisma.JsonNull,
      }),
    });
    await vi.waitFor(() =>
      expect(prisma.aIGatewayLogs.update).toHaveBeenCalledWith({
        where: { id: 'log' },
        data: expect.objectContaining({
          status: 'Success',
          inputToken: 100,
          outputToken: 20,
          finishReason: 'stop',
          responsePayload: Prisma.JsonNull,
        }),
      })
    );
  });

  test.each([false, true])(
    'aborts an idle upstream and finalizes the log, afterHeaders=%s',
    async (afterHeaders) => {
      let upstreamClosed = false;
      relayHandler = (_req, res) => {
        res.on('close', () => {
          upstreamClosed = true;
        });
        if (afterHeaders)
          res
            .type('text/event-stream')
            .write(
              `data: ${JSON.stringify({ candidates: [{ content: { parts: [{ text: 'Partial' }] } }] })}\n\n`
            );
      };
      vi.useFakeTimers({
        toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'],
      });
      const resultPromise = post('streamGenerateContent').then(
        (result) => result
      );
      await vi.waitFor(() => expect(received).toHaveLength(1));
      // Allow the real HTTP body reader to consume the first chunk before advancing timers.
      if (afterHeaders)
        await vi.waitFor(() =>
          expect(prisma.aIGatewayLogs.create).toHaveBeenCalled()
        );
      await vi.advanceTimersByTimeAsync(120_001);
      const result = await resultPromise;
      expect(result.status).toBe(afterHeaders ? 200 : 504);
      expect(result.text).toContain('DEADLINE_EXCEEDED');
      vi.useRealTimers();
      await vi.waitFor(() => expect(upstreamClosed).toBe(true));
      await vi.waitFor(() =>
        expect(prisma.aIGatewayLogs.update).toHaveBeenCalledWith(
          expect.objectContaining({
            data: expect.objectContaining({ status: 'Failed' }),
          })
        )
      );
    }
  );

  test('cancelling the downstream closes the upstream and finalizes one failed log', async () => {
    let upstreamClosed = false;
    relayHandler = (_req, res) => {
      res.on('close', () => {
        upstreamClosed = true;
      });
      res
        .type('text/event-stream')
        .write(
          `data: ${JSON.stringify({ candidates: [{ content: { parts: [{ text: 'Partial' }] } }], usageMetadata })}\n\n`
        );
    };
    const baseUrl = await listen(app);
    const controller = new AbortController();
    const response = await fetch(
      `${baseUrl}${prefix}/v1beta/models/gemini:streamGenerateContent?alt=sse`,
      {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-goog-api-key': 'test-upstream-key',
        },
        body: JSON.stringify({ contents }),
        signal: controller.signal,
      }
    );
    await response.body!.getReader().read();
    controller.abort();
    await vi.waitFor(() => expect(upstreamClosed).toBe(true));
    await vi.waitFor(() =>
      expect(prisma.aIGatewayLogs.update).toHaveBeenCalledTimes(1)
    );
    expect(
      vi.mocked(prisma.aIGatewayLogs.update).mock.calls[0][0].data
    ).toMatchObject({
      status: 'Failed',
      responsePayload: { error: { code: 499 } },
    });
  });
  test.each(['v1', 'v1beta'])(
    'preserves %s, base path, slash alias, response and usage',
    async (version) => {
      const res = await post(
        'generateContent',
        { contents },
        'relay/gemini',
        version
      );
      expect(res.status).toBe(200);
      expect(res.body).toEqual(response);
      expect(received).toHaveLength(1);
      expect(received[0].url).toBe(
        `/gemini/${version}/models/relay/gemini:generateContent`
      );
      expect(received[0].headers['x-goog-api-key']).toBe('test-upstream-key');
      expect(received[0].body.contents).toEqual(contents);
      await vi.waitFor(() =>
        expect(prisma.aIGatewayLogs.update).toHaveBeenCalled()
      );
      const log = vi.mocked(prisma.aIGatewayLogs.update).mock.calls[0][0].data;
      expect(log).toMatchObject({
        status: 'Success',
        inputToken: 100,
        outputToken: 20,
        cacheReadInputToken: 40,
      });
      expect(String(log.price)).toBe('0.00026');
    }
  );

  test.each([
    ['/v1beta', 'v1beta', '/v1beta'],
    ['/v1', 'v1', '/v1'],
    ['/gemini/v1beta/', 'v1', '/gemini/v1beta'],
    ['/gemini/v1', 'v1beta', '/gemini/v1'],
    ['/proxy%20path/gemini/v1beta', 'v1', '/proxy%20path/gemini/v1beta'],
  ])(
    'uses saved base path %s over incoming version %s without duplicating the version',
    async (basePath, version, expectedPath) => {
      gateway.customModelBaseUrl = `${relayUrl}${basePath}`;

      const result = await post(
        'generateContent',
        { contents },
        'relay/gemini',
        version
      );

      expect(result.status).toBe(200);
      expect(result.body).toEqual(response);
      expect(received).toHaveLength(1);
      expect(received[0].url).toBe(
        `${expectedPath}/models/relay/gemini:generateContent`
      );
      expect(gateway.customModelBaseUrl).toBe(`${relayUrl}${basePath}`);
    }
  );

  test('preserves tool IDs, signatures, schemas, thinking and all candidates', async () => {
    const parts = [
      {
        functionCall: { id: 'a', name: 'read', args: { path: 'a.txt' } },
        thoughtSignature: 'sig-a',
      },
      {
        functionCall: { id: 'b', name: 'read', args: { path: 'b.txt' } },
        thoughtSignature: 'sig-b',
      },
      { thoughtSignature: 'signature-only' },
    ];
    const body = {
      contents: [
        ...contents,
        { role: 'model', parts },
        {
          role: 'user',
          parts: [
            {
              functionResponse: {
                id: 'a',
                name: 'read',
                response: { output: 'uno' },
              },
            },
            {
              functionResponse: {
                id: 'b',
                name: 'read',
                response: { output: 'dos' },
              },
            },
          ],
        },
      ],
      systemInstruction: { parts: [{ text: 'Use local tools.' }] },
      tools: [
        {
          functionDeclarations: [
            {
              name: 'read',
              parametersJsonSchema: {
                type: 'object',
                properties: { path: { type: 'string' } },
                additionalProperties: false,
              },
            },
          ],
        },
      ],
      toolConfig: { functionCallingConfig: { mode: 'AUTO' } },
      generationConfig: {
        thinkingConfig: { thinkingBudget: 128, includeThoughts: true },
        candidateCount: 2,
        responseMimeType: 'text/plain',
      },
      safetySettings: [
        { category: 'HARM_CATEGORY_HATE_SPEECH', threshold: 'BLOCK_ONLY_HIGH' },
      ],
    };
    const nativeResponse = {
      ...response,
      candidates: [
        { index: 0, content: { role: 'model', parts }, finishReason: 'STOP' },
        {
          index: 1,
          content: { role: 'model', parts: [{ text: 'Otra' }] },
          finishReason: 'MAX_TOKENS',
        },
      ],
    };
    relayHandler = (_req, res) => {
      res.json(nativeResponse);
    };
    const result = await post('generateContent', body);
    expect(result.status).toBe(200);
    expect(result.body).toEqual(nativeResponse);
    expect(received[0].body).toEqual(body);
    expect(prisma.aIGatewayLogs.create).toHaveBeenCalledTimes(1);
  });

  test.each([false, true])(
    'counts the complete native request, nested=%s, without billing generation',
    async (nested) => {
      gateway.customModelBaseUrl = `${relayUrl}/gemini/v1beta`;
      gateway.customModelName = 'fixed/model';
      relayHandler = (_req, res) => {
        res.json({ totalTokens: 42 });
      };
      const generateContentRequest = {
        model: 'models/auxiliary',
        contents,
        systemInstruction: { parts: [{ text: 'System' }] },
        tools: [{ functionDeclarations: [{ name: 'read' }] }],
      };
      const body = nested ? { generateContentRequest } : { contents };
      const result = await post('countTokens', body, 'relay/gemini', 'v1');
      expect(result.status).toBe(200);
      expect(result.body).toEqual({ totalTokens: 42 });
      expect(received[0].url).toBe(
        '/gemini/v1beta/models/fixed/model:countTokens'
      );
      expect(received[0].body).toEqual(
        nested
          ? {
              generateContentRequest: {
                ...generateContentRequest,
                model: 'models/fixed/model',
              },
            }
          : body
      );
      await vi.waitFor(() =>
        expect(prisma.aIGatewayLogs.update).toHaveBeenCalled()
      );
      expect(
        String(
          vi.mocked(prisma.aIGatewayLogs.update).mock.calls[0][0].data.price
        )
      ).toBe('0');
    }
  );

  test.each([401, 403, 404, 429, 500, 503])(
    'preserves upstream %s before SSE headers with no retry',
    async (code) => {
      relayHandler = (_req, res) => {
        res.status(code).json({
          error: {
            code,
            status: 'UPSTREAM_ERROR',
            message: 'Denied test-upstream-key',
          },
        });
      };
      const result = await post('streamGenerateContent');
      expect(result.status).toBe(code);
      expect(result.headers['content-type']).toContain('application/json');
      expect(result.body.error.code).toBe(code);
      expect(result.text).not.toContain('test-upstream-key');
      expect(received).toHaveLength(1);
      await vi.waitFor(() =>
        expect(prisma.aIGatewayLogs.update).toHaveBeenCalledWith(
          expect.objectContaining({
            data: expect.objectContaining({ status: 'Failed' }),
          })
        )
      );
    }
  );

  test('streams chunks and tail metadata to an official SDK client', async () => {
    gateway.customModelBaseUrl = `${relayUrl}/gemini/v1beta`;
    const first = {
      candidates: [
        { index: 0, content: { role: 'model', parts: [{ text: 'Ho' }] } },
      ],
    };
    const tail = {
      ...response,
      candidates: [
        {
          index: 0,
          content: {
            role: 'model',
            parts: [{ thoughtSignature: 'tail-signature' }],
          },
          finishReason: 'STOP',
        },
      ],
    };
    relayHandler = (_req, res) => {
      res.type('text/event-stream');
      res.write(`data: ${JSON.stringify(first)}\n\n`);
      setTimeout(() => res.end(`data: ${JSON.stringify(tail)}\n\n`), 20);
    };
    const baseUrl = await listen(app);
    const ai = new GoogleGenAI({
      apiKey: 'test-upstream-key',
      httpOptions: { baseUrl: `${baseUrl}${prefix}`, apiVersion: 'v1' },
    });
    const chunks = [];
    for await (const chunk of await ai.models.generateContentStream({
      model: 'relay/gemini',
      contents,
      config: { automaticFunctionCalling: { disable: true } },
    })) {
      const { sdkHttpResponse: _headers, ...data } = chunk;
      chunks.push(data);
    }
    expect(chunks).toEqual([first, tail]);
    expect(received[0].url).toBe(
      '/gemini/v1beta/models/relay/gemini:streamGenerateContent?alt=sse'
    );
  });

  test.each([
    { contents, httpOptions: { baseUrl: 'https://invalid.example' } },
    {
      contents,
      generationConfig: {
        httpOptions: { headers: { 'x-goog-api-key': 'evil' } },
      },
    },
    { contents, config: { apiKey: 'evil' } },
    { contents, apiKey: 'evil' },
    { contents, baseUrl: 'https://invalid.example' },
    { contents, abortSignal: {} },
    { contents, automaticFunctionCalling: { disable: false } },
  ])(
    'rejects SDK or transport option fields without contacting upstream',
    async (body) => {
      expect((await post('generateContent', body)).status).toBe(400);
      expect(received).toHaveLength(0);
    }
  );
  test('passes through unknown top-level request body fields for generateContent and countTokens', async () => {
    const genRes = await post('generateContent', {
      contents,
      labels: { env: 'prod' },
      unknownField: true,
    });
    expect(genRes.status).toBe(200);
    expect(received[0].body).toMatchObject({
      contents,
      labels: { env: 'prod' },
      unknownField: true,
    });

    relayHandler = (_req, res) => {
      res.json({ totalTokens: 12 });
    };
    const countRes = await post('countTokens', {
      contents,
      customOption: 'keep-me',
    });
    expect(countRes.status).toBe(200);
    expect(received[1].body).toMatchObject({
      contents,
      customOption: 'keep-me',
    });
  });
  test('rejects SDK option fields on countTokens without contacting upstream', async () => {
    expect(
      (
        await post('countTokens', {
          contents,
          httpOptions: { baseUrl: 'https://invalid.example' },
        })
      ).status
    ).toBe(400);
    expect(received).toHaveLength(0);
  });
  test('rejects ambiguous count inputs', async () => {
    expect(
      (
        await post('countTokens', {
          contents,
          generateContentRequest: { contents },
        })
      ).status
    ).toBe(400);
  });
  test('rejects conflicting credentials and missing credentials', async () => {
    const conflict = await post().set('authorization', 'Bearer different-key');
    expect(conflict.body).toMatchObject({
      error: { code: 400, message: 'Conflicting API keys.' },
    });
    expect(conflict.status).toBe(400);
    expect(
      (
        await request(app)
          .post(`${prefix}/v1beta/models/gemini:generateContent`)
          .send({ contents })
      ).status
    ).toBe(401);
    expect(received).toHaveLength(0);
  });
  test.each([
    '',
    '%ZZ',
    'https%3A%2F%2Fevil.example',
    'm%3Fx=1',
    'm%252f..',
    'a//b',
  ])('rejects unsafe model %s', async (model) => {
    expect((await post('generateContent', { contents }, model)).status).toBe(
      400
    );
    expect(received).toHaveLength(0);
  });
  test('rejects traversal sent without client URL normalization', async () => {
    const url = new URL(await listen(app));
    const status = await new Promise<number | undefined>((resolve, reject) => {
      const req = httpRequest(
        {
          hostname: url.hostname,
          port: url.port,
          method: 'POST',
          path: `${prefix}/v1beta/models/a/%2e%2e/b:generateContent`,
          headers: {
            'content-type': 'application/json',
            'x-goog-api-key': 'test-upstream-key',
          },
        },
        (res) => {
          res.resume();
          resolve(res.statusCode);
        }
      );
      req.on('error', reject);
      req.end(JSON.stringify({ contents }));
    });
    expect(status).toBe(400);
    expect(received).toHaveLength(0);
  });
  test.each([
    undefined,
    'https://relay.example/%ZZ',
    'ftp://relay.example/v1beta',
    'https://user:secret@relay.example/v1beta',
    'https://relay.example/v1beta?key=secret',
    'https://relay.example/v1beta#fragment',
    'https://relay.example/v1/v1beta',
    'https://relay.example/v1beta/v1',
    'https://relay.example/%76%31beta/v1',
    'https://relay.example/v1beta/models/m:generateContent',
    'https://relay.example/v1/models',
    'http://169.254.169.254/v1beta',
  ])('rejects an invalid saved base URL: %s', async (baseUrl) => {
    gateway.customModelBaseUrl = baseUrl;
    expect((await post()).status).toBe(400);
    expect(received).toHaveLength(0);
    expect(prisma.aIGatewayLogs.create).not.toHaveBeenCalled();
  });
  test('returns 405 for known actions with the wrong method', async () => {
    expect(
      (
        await request(app).get(
          `${prefix}/v1beta/models/relay/gemini:generateContent`
        )
      ).status
    ).toBe(405);
  });
  test.each([
    ['STOP', 'stop'],
    ['MAX_TOKENS', 'length'],
    ['SAFETY', 'content_filter'],
  ] as const)(
    'records normalized finishReason=%s for Gemini candidate finishReason=%s',
    async (rawReason, expectedReason) => {
      relayHandler = (_req, res) => {
        res.json({
          candidates: [
            {
              index: 0,
              content: { role: 'model', parts: [{ text: 'Hola' }] },
              finishReason: rawReason,
            },
          ],
          usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 5 },
        });
      };

      expect((await post()).status).toBe(200);
      await vi.waitFor(() =>
        expect(prisma.aIGatewayLogs.update).toHaveBeenCalledWith(
          expect.objectContaining({
            data: expect.objectContaining({
              status: 'Success',
              finishReason: expectedReason,
            }),
          })
        )
      );
    }
  );
  test('keeps the lowest valid candidate finish reason across Gemini chunks', async () => {
    const chunks = [
      [{ index: 2, finishReason: 'STOP' }],
      [{ index: 1, finishReason: 'MAX_TOKENS' }],
      [
        { index: 1, finishReason: 'FINISH_REASON_UNSPECIFIED' },
        { index: 0, finishReason: 'FINISH_REASON_UNSPECIFIED' },
      ],
    ];
    relayHandler = (_req, res) => {
      res.type('text/event-stream');
      for (const candidates of chunks) {
        res.write(`data: ${JSON.stringify({ candidates })}\n\n`);
      }
      res.end();
    };

    expect((await post('streamGenerateContent')).status).toBe(200);
    await vi.waitFor(() =>
      expect(prisma.aIGatewayLogs.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ status: 'Success', finishReason: 'length' }),
        })
      )
    );
  });

  test('records finishReason=content_filter when Gemini blocks the prompt via promptFeedback', async () => {
    relayHandler = (_req, res) => {
      res.json({
        promptFeedback: { blockReason: 'SAFETY' },
        usageMetadata: { promptTokenCount: 10 },
      });
    };

    expect((await post()).status).toBe(200);
    await vi.waitFor(() =>
      expect(prisma.aIGatewayLogs.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            status: 'Success',
            finishReason: 'content_filter',
          }),
        })
      )
    );
  });
  test('records finishReason=null for Gemini countTokens', async () => {
    relayHandler = (_req, res) => {
      res.json({ totalTokens: 42 });
    };

    expect((await post('countTokens', { contents })).status).toBe(200);
    await vi.waitFor(() =>
      expect(prisma.aIGatewayLogs.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            status: 'Success',
            finishReason: null,
          }),
        })
      )
    );
  });
});

describe('Cloudflare /ai/run upstream adapter for Gemini gateway', () => {
  const cloudflarePath = '/client/v4/accounts/account-123/ai/run';

  beforeEach(() => {
    gateway.customModelBaseUrl = `${relayUrl}${cloudflarePath}`;
  });

  test.each([
    { suffix: '', enveloped: false },
    { suffix: '/', enveloped: true },
  ])(
    'translates generateContent to Cloudflare /ai/run (suffix="$suffix", enveloped=$enveloped) and logs usage and cost',
    async ({ suffix, enveloped }) => {
      gateway.customModelBaseUrl = `${relayUrl}${cloudflarePath}${suffix}`;
      gateway.modelApiKey = 'cf-secret-token';
      gateway.customModelStrategy = {
        price: { input: 2, output: 6, cacheRead: 0.5 },
        cloudflareGatewayId: 'prod-gateway',
      };
      const citationSources = [
        {
          startIndex: 0,
          endIndex: 4,
          uri: 'https://example.com/source',
          license: 'CC-BY',
        },
      ];
      const geminiPayload = {
        ...response,
        candidates: [
          {
            index: 0,
            content: {
              role: 'model',
              parts: [
                {
                  text: 'Hola desde Cloudflare',
                  thoughtSignature: 'sig-cf-1',
                },
              ],
            },
            finishReason: 'STOP',
            citationMetadata: { citationSources },
          },
        ],
        modelVersion: 'gemini-4-hydrogen',
      };
      relayHandler = (_req, res) => {
        res.json(
          enveloped
            ? {
                result: geminiPayload,
                success: true,
                errors: [],
                messages: [],
              }
            : geminiPayload
        );
      };

      const requestBody = {
        model: 'models/ignored-by-cloudflare-input',
        contents,
        systemInstruction: { parts: [{ text: 'Responde en espanol.' }] },
        generationConfig: {
          thinkingConfig: { thinkingLevel: 'HIGH' },
          temperature: 0.2,
        },
        tools: [{ functionDeclarations: [{ name: 'lookup' }] }],
        toolConfig: { functionCallingConfig: { mode: 'AUTO' } },
        safetySettings: [
          {
            category: 'HARM_CATEGORY_HATE_SPEECH',
            threshold: 'BLOCK_ONLY_HIGH',
          },
        ],
      };

      const result = await post(
        'generateContent',
        requestBody,
        'google/gemini-4-hydrogen'
      )
        .set('x-goog-api-key', 'caller-secret-key')
        .set('x-session-id', 'session-cf');

      expect(result.status).toBe(200);
      expect(result.body).toEqual(geminiPayload);
      expect(received).toHaveLength(1);
      expect(received[0].url).toBe(cloudflarePath);
      expect(received[0].headers).toMatchObject({
        authorization: 'Bearer cf-secret-token',
        'content-type': 'application/json',
        'x-session-id': 'session-cf',
        'cf-aig-gateway-id': 'prod-gateway',
      });
      expect(received[0].headers['x-goog-api-key']).toBeUndefined();
      expect(JSON.stringify(received[0])).not.toContain('caller-secret-key');
      const { model: _strippedModel, ...expectedInput } = requestBody;
      expect(received[0].body).toEqual({
        model: 'google/gemini-4-hydrogen',
        input: expectedInput,
      });

      await vi.waitFor(() =>
        expect(prisma.aIGatewayLogs.update).toHaveBeenCalled()
      );
      expect(
        vi.mocked(prisma.aIGatewayLogs.create).mock.calls[0][0].data
      ).toMatchObject({
        modelName: 'google/gemini-4-hydrogen',
        modelProvider: 'custom',
        stream: false,
        userId: 'user',
        requestPayload: {
          ...expectedInput,
          gateway: {
            protocol: 'gemini',
            action: 'generateContent',
            requestedModel: 'google/gemini-4-hydrogen',
            upstreamFormat: 'cloudflare-ai-run',
          },
        },
      });
      const updated = vi.mocked(prisma.aIGatewayLogs.update).mock.calls[0][0]
        .data;
      expect(updated).toMatchObject({
        status: 'Success',
        inputToken: 100,
        outputToken: 20,
        cacheReadInputToken: 40,
        responsePayload: {
          response: geminiPayload,
          usage: usageMetadata,
          gateway: {
            protocol: 'gemini',
            action: 'generateContent',
            requestedModel: 'google/gemini-4-hydrogen',
            upstreamFormat: 'cloudflare-ai-run',
            usageSource: 'upstream',
            priceKnown: true,
          },
        },
      });
      expect(String(updated.price)).toBe('0.00026');
      expect(checkQuotaAlert).toHaveBeenCalledWith(
        'workspace',
        'gateway',
        0.00026
      );
    }
  );

  test.each([
    {
      requested: 'gemini-4-hydrogen',
      customModelName: undefined,
      expected: 'google/gemini-4-hydrogen',
    },
    {
      requested: 'google/gemini-4-hydrogen',
      customModelName: undefined,
      expected: 'google/gemini-4-hydrogen',
    },
    {
      requested: 'custom/support-fast',
      customModelName: undefined,
      expected: 'custom/support-fast',
    },
    {
      requested: 'gemini-3.8-flash',
      customModelName: 'google/gemini-4-carbon',
      expected: 'google/gemini-4-carbon',
    },
    {
      requested: 'gemini-3.8-flash',
      customModelName: 'gemini-4-hydrogen',
      expected: 'google/gemini-4-hydrogen',
    },
    {
      requested: 'gemini-3.8-flash',
      customModelName: '@cf/google/gemma-4-26b-a4b-it',
      expected: '@cf/google/gemma-4-26b-a4b-it',
    },
  ])(
    'resolves Cloudflare model "$expected" from requested="$requested" and customModelName="$customModelName"',
    async ({ requested, customModelName, expected }) => {
      gateway.customModelName = customModelName;
      const result = await post('generateContent', { contents }, requested);

      expect(result.status).toBe(200);
      expect(received[0].body).toEqual({
        model: expected,
        input: { contents },
      });
      expect(
        vi.mocked(prisma.aIGatewayLogs.create).mock.calls[0][0].data
      ).toMatchObject({
        modelName: expected,
      });
    }
  );

  test('supports BYOK when the gateway has no stored key', async () => {
    gateway.modelApiKey = null;
    const result = await post(
      'generateContent',
      { contents },
      'google/gemini-4-hydrogen'
    );

    expect(result.status).toBe(200);
    expect(received[0].headers.authorization).toBe('Bearer test-upstream-key');
    expect(received[0].headers['x-goog-api-key']).toBeUndefined();
    expect(prisma.userApiKey.findUnique).not.toHaveBeenCalled();
  });

  test('wraps a Cloudflare JSON response into valid SSE for @google/genai generateContentStream', async () => {
    relayHandler = (_req, res) => {
      res.json({
        result: response,
        success: true,
        errors: [],
        messages: [],
      });
    };
    const baseUrl = await listen(app);
    const ai = new GoogleGenAI({
      apiKey: 'test-upstream-key',
      httpOptions: { baseUrl: `${baseUrl}${prefix}`, apiVersion: 'v1beta' },
    });

    const chunks = [];
    for await (const chunk of await ai.models.generateContentStream({
      model: 'gemini-4-hydrogen',
      contents,
      config: { automaticFunctionCalling: { disable: true } },
    })) {
      const { sdkHttpResponse: _headers, ...data } = chunk;
      chunks.push(data);
    }

    expect(chunks).toEqual([response]);
    expect(received).toHaveLength(1);
    expect(received[0].url).toBe(cloudflarePath);
    expect(received[0].body).toEqual({
      model: 'google/gemini-4-hydrogen',
      input: { contents, generationConfig: {} },
    });
    await vi.waitFor(() =>
      expect(prisma.aIGatewayLogs.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            status: 'Success',
            inputToken: 100,
            outputToken: 20,
          }),
        })
      )
    );
  });

  test('streams incremental Cloudflare SSE chunks and preserves tail usage and [DONE]', async () => {
    const first = {
      candidates: [
        { index: 0, content: { role: 'model', parts: [{ text: 'Ho' }] } },
      ],
    };
    const tail = {
      ...response,
      candidates: [
        {
          index: 0,
          content: {
            role: 'model',
            parts: [{ text: 'la', thoughtSignature: 'tail-cf-sig' }],
          },
          finishReason: 'STOP',
        },
      ],
    };
    relayHandler = (_req, res) => {
      res.type('text/event-stream');
      res.write(': keepalive\r\n\r\n');
      res.write(`data: ${JSON.stringify({ result: first, success: true })}\r`);
      setTimeout(() => {
        res.write('\n\r\n');
        res.write(`data: ${JSON.stringify(tail)}\n\n`);
        res.end('data: [DONE]\n\n');
      }, 15);
    };

    const baseUrl = await listen(app);
    const ai = new GoogleGenAI({
      apiKey: 'test-upstream-key',
      httpOptions: { baseUrl: `${baseUrl}${prefix}`, apiVersion: 'v1beta' },
    });
    const chunks = [];
    for await (const chunk of await ai.models.generateContentStream({
      model: 'google/gemini-4-hydrogen',
      contents,
      config: { automaticFunctionCalling: { disable: true } },
    })) {
      const { sdkHttpResponse: _headers, ...data } = chunk;
      chunks.push(data);
    }

    expect(chunks).toEqual([first, tail]);
    await vi.waitFor(() =>
      expect(prisma.aIGatewayLogs.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            status: 'Success',
            inputToken: 100,
            outputToken: 20,
            cacheReadInputToken: 40,
          }),
        })
      )
    );
  });

  test.each([
    'broken-json',
    'incomplete',
    'cloudflare-error-event',
    'invalid-usage',
  ])(
    'reports %s Cloudflare SSE streams as failures to an official SDK client',
    async (mode) => {
      relayHandler = (_req, res) => {
        res.type('text/event-stream');
        res.write(
          `data: ${JSON.stringify({ candidates: [{ index: 0, content: { parts: [{ text: 'Parcial' }] } }], usageMetadata })}\n\n`
        );
        setTimeout(() => {
          res.end(
            mode === 'broken-json'
              ? 'data: {bad}\n\n'
              : mode === 'invalid-usage'
                ? 'data: {"usageMetadata":{"promptTokenCount":2147483648}}\n\n'
                : mode === 'cloudflare-error-event'
                  ? 'data: {"success":false,"errors":[{"code":2018,"message":"Rate limit exceeded"}]}\n\n'
                  : ''
          );
        }, 10);
      };

      const baseUrl = await listen(app);
      const ai = new GoogleGenAI({
        apiKey: 'test-upstream-key',
        httpOptions: {
          baseUrl: `${baseUrl}${prefix}`,
          retryOptions: { attempts: 1 },
        },
      });
      let chunks = 0;
      await expect(
        (async () => {
          for await (const _chunk of await ai.models.generateContentStream({
            model: 'google/gemini-4-hydrogen',
            contents,
          }))
            chunks++;
        })()
      ).rejects.toThrow();
      expect(chunks).toBe(1);
      await vi.waitFor(() =>
        expect(prisma.aIGatewayLogs.update).toHaveBeenCalledWith(
          expect.objectContaining({
            data: expect.objectContaining({
              status: 'Failed',
              inputToken: 100,
              outputToken: 20,
            }),
          })
        )
      );
      expect(checkQuotaAlert).toHaveBeenCalledWith(
        'workspace',
        'gateway',
        0.00026
      );
    }
  );

  test('returns 501 UNIMPLEMENTED for countTokens without calling Cloudflare /ai/run', async () => {
    const result = await post(
      'countTokens',
      { contents },
      'google/gemini-4-hydrogen'
    );

    expect(result.status).toBe(501);
    expect(result.body).toEqual({
      error: {
        code: 501,
        status: 'UNIMPLEMENTED',
        message: 'countTokens is not supported for Cloudflare /ai/run upstreams.',
      },
    });
    expect(received).toHaveLength(0);
    expect(prisma.aIGatewayLogs.create).not.toHaveBeenCalled();
  });

  test.each([
    {
      httpStatus: 400,
      expectedStatus: 'INVALID_ARGUMENT',
      payload: {
        result: null,
        success: false,
        errors: [
          {
            code: 7003,
            message:
              'Model execution failed (User Input Error): Bad field with cf-secret-token and caller-secret-key',
          },
        ],
        messages: [],
      },
      expectedFragment: 'Model execution failed (User Input Error): Bad field',
    },
    {
      httpStatus: 402,
      expectedStatus: 'FAILED_PRECONDITION',
      payload: {
        result: null,
        success: false,
        errors: [
          {
            code: 2052,
            message: 'Insufficient unified billing balance for this request.',
          },
        ],
        messages: [],
      },
      expectedFragment: 'Insufficient unified billing balance',
    },
    {
      httpStatus: 429,
      expectedStatus: 'RESOURCE_EXHAUSTED',
      payload: {
        result: null,
        success: false,
        errors: [
          {
            code: 2018,
            message: 'Unified billing rate limit exceeded for this gateway.',
          },
        ],
        messages: [],
      },
      expectedFragment: 'Unified billing rate limit exceeded',
    },
  ])(
    'maps Cloudflare HTTP $httpStatus errors to Gemini errors and redacts secrets',
    async ({ httpStatus, expectedStatus, payload, expectedFragment }) => {
      gateway.modelApiKey = 'cf-secret-token';
      relayHandler = (_req, res) => {
        res.status(httpStatus).json(payload);
      };

      const result = await post(
        'streamGenerateContent',
        { contents },
        'google/gemini-4-hydrogen'
      ).set('x-goog-api-key', 'caller-secret-key');

      expect(result.status).toBe(httpStatus);
      expect(result.headers['content-type']).toContain('application/json');
      expect(result.body.error).toMatchObject({
        code: httpStatus,
        status: expectedStatus,
      });
      expect(result.body.error.message).toContain(expectedFragment);
      expect(received).toHaveLength(1);
      await vi.waitFor(() =>
        expect(prisma.aIGatewayLogs.update).toHaveBeenCalledWith(
          expect.objectContaining({
            data: expect.objectContaining({ status: 'Failed' }),
          })
        )
      );
      const serialized = JSON.stringify({
        response: result.body,
        updated: vi.mocked(prisma.aIGatewayLogs.update).mock.calls,
      });
      expect(serialized).not.toContain('cf-secret-token');
      expect(serialized).not.toContain('caller-secret-key');
    }
  );

  test('fails safely on HTTP 200 Cloudflare error envelopes and non-JSON upstream errors', async () => {
    relayHandler = (_req, res) => {
      res.status(200).json({
        result: null,
        success: false,
        errors: [{ code: 7003, message: 'Rejected by model' }],
        messages: [],
      });
    };
    const envelopeError = await post(
      'generateContent',
      { contents },
      'google/gemini-4-hydrogen'
    );
    expect(envelopeError.status).toBe(502);
    expect(envelopeError.body.error.message).toBe('Rejected by model');

    relayHandler = (_req, res) => {
      res.status(503).type('text/html').end('<html>raw upstream html</html>');
    };
    const htmlError = await post(
      'generateContent',
      { contents },
      'google/gemini-4-hydrogen'
    );
    expect(htmlError.status).toBe(503);
    expect(htmlError.body.error.message).toBe('Gemini upstream request failed.');
    expect(htmlError.text).not.toContain('raw upstream html');
  });

  test('does not follow redirects and rejects unsafe Cloudflare /ai/run base URLs', async () => {
    relayHandler = (req, res) => {
      if (req.path === '/redirected') res.json(response);
      else res.redirect(307, relayUrl + '/redirected');
    };
    expect(
      (await post('generateContent', { contents }, 'google/gemini-4-hydrogen'))
        .status
    ).toBe(502);
    expect(received.map(({ url }) => url)).toEqual([cloudflarePath]);

    received = [];
    for (const unsafeUrl of [
      'http://169.254.169.254/client/v4/accounts/acc/ai/run',
      'https://api.cloudflare.com/v1/ai/run',
      'https://api.cloudflare.com/client/v4/accounts/acc/ai/run?key=secret',
      'https://user:pass@api.cloudflare.com/client/v4/accounts/acc/ai/run',
    ]) {
      gateway.customModelBaseUrl = unsafeUrl;
      expect(
        (
          await post(
            'generateContent',
            { contents },
            'google/gemini-4-hydrogen'
          )
        ).status
      ).toBe(400);
    }
    expect(received).toHaveLength(0);
  });

  test('aborts an idle Cloudflare /ai/run request and finalizes the failed log', async () => {
    let upstreamClosed = false;
    relayHandler = (_req, res) => {
      res.on('close', () => {
        upstreamClosed = true;
      });
    };
    vi.useFakeTimers({
      toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'],
    });
    const resultPromise = post(
      'generateContent',
      { contents },
      'google/gemini-4-hydrogen'
    ).then((result) => result);
    await vi.waitFor(() => expect(received).toHaveLength(1));
    await vi.advanceTimersByTimeAsync(120_001);
    const result = await resultPromise;
    expect(result.status).toBe(504);
    expect(result.body.error.status).toBe('DEADLINE_EXCEEDED');
    vi.useRealTimers();
    await vi.waitFor(() => expect(upstreamClosed).toBe(true));
    await vi.waitFor(() =>
      expect(prisma.aIGatewayLogs.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ status: 'Failed' }),
        })
      )
    );
  });

  test('cancelling the downstream closes the Cloudflare /ai/run upstream and logs 499', async () => {
    let upstreamClosed = false;
    relayHandler = (_req, res) => {
      res.on('close', () => {
        upstreamClosed = true;
      });
      res
        .type('text/event-stream')
        .write(
          `data: ${JSON.stringify({ candidates: [{ content: { parts: [{ text: 'Parcial' }] } }], usageMetadata })}\n\n`
        );
    };
    const baseUrl = await listen(app);
    const controller = new AbortController();
    const res = await fetch(
      `${baseUrl}${prefix}/v1beta/models/google/gemini-4-hydrogen:streamGenerateContent?alt=sse`,
      {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-goog-api-key': 'test-upstream-key',
        },
        body: JSON.stringify({ contents }),
        signal: controller.signal,
      }
    );
    await res.body!.getReader().read();
    controller.abort();
    await vi.waitFor(() => expect(upstreamClosed).toBe(true));
    await vi.waitFor(() =>
      expect(prisma.aIGatewayLogs.update).toHaveBeenCalledTimes(1)
    );
    expect(
      vi.mocked(prisma.aIGatewayLogs.update).mock.calls[0][0].data
    ).toMatchObject({
      status: 'Failed',
      responsePayload: { error: { code: 499 } },
    });
  });

  test('preserves JSON-shaped Cloudflare error messages and errors-only envelopes', async () => {
    relayHandler = (_req, res) => {
      res.status(400).json({
        success: false,
        errors: [{ code: 7003, message: '{"detail":"Invalid field"}' }],
      });
    };
    const jsonMessageError = await post(
      'generateContent',
      { contents },
      'google/gemini-4-hydrogen'
    );
    expect(jsonMessageError.status).toBe(400);
    expect(jsonMessageError.body.error.message).toBe(
      '{"detail":"Invalid field"}'
    );

    relayHandler = (_req, res) => {
      res.status(200).json({
        errors: [{ code: 7003, message: 'Errors array without success flag' }],
      });
    };
    const errorsOnly = await post(
      'generateContent',
      { contents },
      'google/gemini-4-hydrogen'
    );
    expect(errorsOnly.status).toBe(502);
    expect(errorsOnly.body.error.message).toBe(
      'Errors array without success flag'
    );
  });

  test('resets idle timeout while Cloudflare SSE emits comment keepalives', async () => {
    let upstream: express.Response;
    relayHandler = (_req, res) => {
      upstream = res;
      res.type('text/event-stream');
      res.write(': keepalive\n\n');
    };
    vi.useFakeTimers({
      toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'],
    });
    const resultPromise = post(
      'streamGenerateContent',
      { contents },
      'google/gemini-4-hydrogen'
    ).then((result) => result);
    await vi.waitFor(() => expect(received).toHaveLength(1));

    await vi.advanceTimersByTimeAsync(90_000);
    await new Promise<void>((resolve) =>
      upstream!.write(': keepalive\n\n', () =>
        setImmediate(() => setImmediate(resolve))
      )
    );
    await vi.advanceTimersByTimeAsync(90_000);
    upstream!.end(`data: ${JSON.stringify(response)}\n\ndata: [DONE]\n\n`);

    const result = await resultPromise;
    expect(result.status).toBe(200);
    expect(result.text).toContain('Hola');
    vi.useRealTimers();
    await vi.waitFor(() =>
      expect(prisma.aIGatewayLogs.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ status: 'Success' }),
        })
      )
    );
  });
});
