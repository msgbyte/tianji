import { createServer, type Server } from 'http';
import { EventEmitter, once } from 'events';
import type { LookupAddress } from 'node:dns';
import dns from 'node:dns/promises';
import { WebSocket, WebSocketServer } from 'ws';
import { afterEach, describe, expect, test, vi } from 'vitest';
import * as websocket from './index.js';
import { subscribeEventBus, workspaceEventBus } from './shared.js';
import { logger } from '../utils/logger.js';

vi.hoisted(() => vi.stubEnv('AI_GATEWAY_ALLOW_PRIVATE_URL', 'true'));

const aiGatewayMocks = vi.hoisted(() => ({
  resolveModelApiKey: vi.fn(),
  createPendingLog: vi.fn(),
  finishLog: vi.fn(),
  requestCounterInc: vi.fn(),
}));

const aiRouterMocks = vi.hoisted(() => ({
  resolveCandidates: vi.fn(),
  finishLog: vi.fn(),
  acquireAttempt: vi.fn(),
  releaseProbe: vi.fn(),
  recordSuccess: vi.fn(),
  recordFailure: vi.fn(),
}));

const userMocks = vi.hoisted(() => ({
  verifyApiKey: vi.fn(),
}));

const workspaceMocks = vi.hoisted(() => ({
  getWorkspaceUser: vi.fn(async (): Promise<{ role: string } | null> => ({
    role: 'owner',
  })),
}));

vi.mock('../model/aiGateway.js', () => ({
  buildAIGatewayForwardHeaders: (request: { headers: Record<string, unknown> }) =>
    request.headers['x-session-id']
      ? { 'x-session-id': String(request.headers['x-session-id']) }
      : {},
  openaiResponsesRequestSchema: {
    safeParse: (value: unknown) => {
      const event = value as Record<string, unknown>;
      return typeof event?.model === 'string' && 'input' in event
        ? { success: true, data: event }
        : { success: false };
    },
  },
  isAIGatewayUserAllowed: (
    gateway: { allowedUserIds?: readonly string[] | null } | null | undefined,
    userId: string
  ) =>
    !gateway?.allowedUserIds?.length ||
    gateway.allowedUserIds.includes(userId),
  resolveAIGatewayModelApiKey: aiGatewayMocks.resolveModelApiKey,
  createAIGatewayPendingLog: aiGatewayMocks.createPendingLog,
  finishOpenAIResponsesGatewayLog: aiGatewayMocks.finishLog,
  getOpenAIResponsesStreamDelta: (event: any) =>
    event.type === 'response.output_text.delta' ? event.delta : '',
}));

vi.mock('../utils/prometheus/client.js', () => ({
  promAIGatewayRequestCounter: {
    inc: aiGatewayMocks.requestCounterInc,
  },
}));

vi.mock('../model/aiRouter.js', () => ({
  AI_ROUTER_PROTOCOLS: {
    OPENAI_RESPONSES: 'openai-responses',
  },
  isAIRouterRetryableFailure: ({
    statusCode,
    errorType,
    retryableStatusCodes,
  }: {
    statusCode?: number;
    errorType?: string;
    retryableStatusCodes?: number[];
  }) =>
    errorType === 'network' ||
    errorType === 'timeout' ||
    [429, 500, 502, 503, 504, 529].includes(statusCode ?? 0) ||
    retryableStatusCodes?.includes(statusCode ?? 0) === true,
  resolveAIRouterResponsesWebSocketCandidates: aiRouterMocks.resolveCandidates,
  createAIRouterResponsesWebSocketLog: aiRouterMocks.finishLog,
  acquireAIRouterNodeCircuitAttempt: (...args: unknown[]) =>
    aiRouterMocks.acquireAttempt(...args) ?? {
      allowed: true,
      isProbe: false,
      cooldownUntil: null,
    },
  releaseAIRouterNodeCircuitProbe: aiRouterMocks.releaseProbe,
  recordAIRouterNodeCircuitSuccess: aiRouterMocks.recordSuccess,
  recordAIRouterNodeCircuitFailure: aiRouterMocks.recordFailure,
}));

vi.mock('../model/user.js', () => ({
  verifyUserApiKey: userMocks.verifyApiKey,
}));

vi.mock('../model/workspace.js', () => ({
  getWorkspaceUser: workspaceMocks.getWorkspaceUser,
}));

async function listen(server: Server) {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') {
    throw new Error('Expected a TCP server address');
  }

  return address.port;
}

afterEach(() => {
  vi.resetAllMocks();
  workspaceMocks.getWorkspaceUser.mockResolvedValue({ role: 'owner' });
});

describe('AI Gateway Responses WebSocket', () => {
  test('matches gateway and AI Router Responses WebSocket paths', () => {
    const parsePath = websocket.parseAIResponsesPath;

    expect(
      parsePath('/api/ai/workspace_1/gateway_1/openai/v1/responses?trace=1')
    ).toEqual({
      kind: 'gateway',
      workspaceId: 'workspace_1',
      gatewayId: 'gateway_1',
      provider: 'openai',
    });
    expect(
      parsePath('/api/ai/workspace_1/gateway_1/custom/v1/responses')
    ).toEqual({
      kind: 'gateway',
      workspaceId: 'workspace_1',
      gatewayId: 'gateway_1',
      provider: 'custom',
    });
    expect(
      parsePath('/api/ai-router/workspace_1/router_1/openai/v1/responses')
    ).toEqual({
      kind: 'router',
      workspaceId: 'workspace_1',
      routerId: 'router_1',
      provider: 'openai',
    });
    expect(
      parsePath('/api/ai-router/workspace_1/router_1/custom/v1/responses')
    ).toEqual({
      kind: 'router',
      workspaceId: 'workspace_1',
      routerId: 'router_1',
      provider: 'custom',
    });
    expect(parsePath('/socket.io/?EIO=4&transport=websocket')).toBeNull();
  });

  test('leaves delayed non-Socket.IO upgrades for other listeners', async () => {
    vi.useFakeTimers();
    const httpServer = createServer();
    const nativeWss = new WebSocketServer({ noServer: true });
    let markUpgradeReceived!: () => void;
    const upgradeReceived = new Promise<void>((resolve) => {
      markUpgradeReceived = resolve;
    });

    httpServer.on('upgrade', (request, socket, head) => {
      markUpgradeReceived();
      setTimeout(() => {
        if (!socket.writable) {
          return;
        }

        nativeWss.handleUpgrade(request, socket, head, (client) => {
          nativeWss.emit('connection', client, request);
        });
      }, 1_500);
    });
    const socketio = websocket.initSocketio(httpServer, {
      redisUrl: null,
      attachToGlobalEventBus: false,
    });
    const port = await listen(httpServer);
    const client = new WebSocket(`ws://127.0.0.1:${port}/native`);
    const outcome = new Promise<'open' | 'error'>((resolve) => {
      client.once('open', () => resolve('open'));
      client.once('error', () => resolve('error'));
    });

    try {
      await upgradeReceived;
      await vi.advanceTimersByTimeAsync(1_500);

      expect(await outcome).toBe('open');
    } finally {
      client.terminate();
      for (const socket of nativeWss.clients) socket.terminate();
      await socketio.close();
      httpServer.close();
      vi.clearAllTimers();
      vi.useRealTimers();
    }
  });

  test.each([
    ['response.done', 'completed'],
    ['response.done', 'failed'],
    ['response.done', 'incomplete'],
    ['response.done', 'cancelled'],
    ['response.failed', 'failed'],
    ['response.incomplete', 'incomplete'],
  ])('proxies events and retains the %s response with status %s', async (type, status) => {
    const init = websocket.initAIGatewayResponsesWebSocket;

    aiGatewayMocks.resolveModelApiKey.mockResolvedValue({
      gatewayInfo: null,
      modelApiKey: 'upstream-key',
      userId: null,
    });
    aiGatewayMocks.createPendingLog.mockResolvedValue({ id: 'log_1' });
    aiGatewayMocks.finishLog.mockResolvedValue(undefined);

    const upstreamServer = createServer();
    const upstreamWss = new WebSocketServer({ server: upstreamServer });
    const upstreamPort = await listen(upstreamServer);
    let upstreamAuthorization: string | undefined;
    let upstreamSessionId: string | undefined;
    let upstreamPath: string | undefined;
    let upstreamPayload: unknown;

    upstreamWss.on('connection', (socket, request) => {
      upstreamAuthorization = request.headers.authorization;
      upstreamSessionId = request.headers['x-session-id'] as string | undefined;
      upstreamPath = request.url;
      socket.on('message', (data) => {
        upstreamPayload = JSON.parse(data.toString());
        socket.send(
          JSON.stringify({
            type: 'response.created',
            response: { id: 'resp_1', model: 'gpt-5-mini' },
          })
        );
        socket.send(
          JSON.stringify({
            type: 'response.output_text.delta',
            response_id: 'resp_other',
            delta: 'another response',
          })
        );
        socket.send(
          JSON.stringify({
            type: 'response.output_text.delta',
            delta: 'pong',
          })
        );
        socket.send(
          JSON.stringify({
            type,
            response: {
              id: 'resp_1',
              status,
              error:
                status === 'failed'
                  ? { code: 'server_error', message: 'Error' }
                  : null,
              incomplete_details:
                status === 'incomplete' ? { reason: 'content_filter' } : null,
              model: 'gpt-5-mini',
              usage: { input_tokens: 1, output_tokens: 1 },
              output: [],
            },
          })
        );
      });
    });

    const gatewayServer = createServer();
    const proxyWss = init(gatewayServer, `ws://127.0.0.1:${upstreamPort}/v1`);
    const gatewayPort = await listen(gatewayServer);
    const client = new WebSocket(
      `ws://127.0.0.1:${gatewayPort}/api/ai/workspace_1/gateway_1/openai/v1/responses`,
      {
        headers: {
          Authorization: 'Bearer gateway-key',
          'x-session-id': 'session-123',
        },
      }
    );

    try {
      await once(client, 'open');
      const received: unknown[] = [];
      const completed = new Promise<void>((resolve, reject) => {
        client.on('message', (data) => {
          const event = JSON.parse(data.toString());
          received.push(event);
          if (event.type === type) {
            resolve();
          }
        });
        client.once('error', reject);
      });

      client.send(
        JSON.stringify({
          type: 'response.create',
          model: 'gpt-5-mini',
          input: 'ping',
        })
      );
      await completed;

      await vi.waitFor(() => {
        expect(aiGatewayMocks.finishLog).toHaveBeenCalledWith(
          expect.objectContaining({
            log: { id: 'log_1' },
            outputContent: 'pong',
            response: expect.objectContaining({ id: 'resp_1', status }),
          })
        );
      });

      expect(upstreamAuthorization).toBe('Bearer upstream-key');
      expect(upstreamSessionId).toBe('session-123');
      expect(upstreamPath).toBe('/v1/responses');
      expect(upstreamPayload).toEqual({
        type: 'response.create',
        model: 'gpt-5-mini',
        input: 'ping',
      });
      expect(received.map((event: any) => event.type)).toEqual([
        'response.created',
        'response.output_text.delta',
        'response.output_text.delta',
        type,
      ]);
    } finally {
      client.terminate();
      for (const socket of upstreamWss.clients) socket.terminate();
      proxyWss.close();
      upstreamWss.close();
      gatewayServer.close();
      upstreamServer.close();
    }
  });

  test('rejects an overlapping response.create without forwarding it upstream', async () => {
    aiGatewayMocks.resolveModelApiKey.mockResolvedValue({
      gatewayInfo: null,
      modelApiKey: 'upstream-key',
      userId: null,
    });
    aiGatewayMocks.createPendingLog.mockResolvedValue({ id: 'log_overlap' });
    aiGatewayMocks.finishLog.mockResolvedValue(undefined);

    const upstreamServer = createServer();
    const upstreamWss = new WebSocketServer({ server: upstreamServer });
    const upstreamPort = await listen(upstreamServer);
    const upstreamMessages: unknown[] = [];
    let upstreamSocket: WebSocket | undefined;
    upstreamWss.on('connection', (socket) => {
      upstreamSocket = socket;
      socket.on('message', (data) => {
        upstreamMessages.push(JSON.parse(data.toString()));
      });
    });

    const gatewayServer = createServer();
    const proxyWss = websocket.initAIGatewayResponsesWebSocket(
      gatewayServer,
      `ws://127.0.0.1:${upstreamPort}/v1`
    );
    const gatewayPort = await listen(gatewayServer);
    const client = new WebSocket(
      `ws://127.0.0.1:${gatewayPort}/api/ai/workspace_1/gateway_1/openai/v1/responses`,
      { headers: { Authorization: 'Bearer gateway-key' } }
    );

    try {
      await once(client, 'open');
      client.send(
        JSON.stringify({
          type: 'response.create',
          model: 'gpt-5-mini',
          input: 'first',
        })
      );
      await vi.waitFor(() => expect(upstreamMessages).toHaveLength(1));

      const errorEvent = once(client, 'message');
      client.send(
        JSON.stringify({
          type: 'response.create',
          model: 'gpt-5-mini',
          input: 'second',
        })
      );

      expect(JSON.parse((await errorEvent)[0].toString())).toEqual(
        expect.objectContaining({
          type: 'error',
          error: expect.objectContaining({
            message: expect.stringContaining('already in progress'),
          }),
        })
      );
      expect(upstreamMessages).toHaveLength(1);
      expect(aiGatewayMocks.createPendingLog).toHaveBeenCalledTimes(1);
      expect(aiGatewayMocks.requestCounterInc.mock.calls).toEqual([
        [{ gatewayId: 'gateway_1', modelProvider: 'openai' }],
      ]);

      upstreamSocket?.send(
        JSON.stringify({
          type: 'response.done',
          response: { id: 'resp_overlap', status: 'completed' },
        })
      );
    } finally {
      client.terminate();
      upstreamSocket?.terminate();
      proxyWss.close();
      upstreamWss.close();
      gatewayServer.close();
      upstreamServer.close();
    }
  });

  test.each([
    {
      type: 'response.done',
      response: { id: 'resp_shutdown', status: 'completed' },
    },
    { type: 'error', code: 'server_error', message: 'Upstream failed' },
  ])('delivers $type and waits for its log while closing', async (terminal) => {
    aiGatewayMocks.resolveModelApiKey.mockResolvedValue({
      gatewayInfo: null,
      modelApiKey: 'upstream-key',
      userId: null,
    });
    aiGatewayMocks.createPendingLog.mockResolvedValue({ id: 'log_shutdown' });
    let finishLog: (() => void) | undefined;
    aiGatewayMocks.finishLog.mockReturnValue(
      new Promise<void>((resolve) => {
        finishLog = resolve;
      })
    );

    const upstreamServer = createServer();
    const upstreamWss = new WebSocketServer({ server: upstreamServer });
    const upstreamPort = await listen(upstreamServer);
    const upstreamReceived = new Promise<void>((resolve) => {
      upstreamWss.on('connection', (socket) => {
        socket.once('message', () => resolve());
      });
    });

    const gatewayServer = createServer();
    const proxyWss = websocket.initAIGatewayResponsesWebSocket(
      gatewayServer,
      `ws://127.0.0.1:${upstreamPort}/v1`
    );
    const gatewayPort = await listen(gatewayServer);
    const client = new WebSocket(
      `ws://127.0.0.1:${gatewayPort}/api/ai/workspace_1/gateway_1/openai/v1/responses`,
      { headers: { Authorization: 'Bearer gateway-key' } }
    );

    try {
      await once(client, 'open');
      client.send(
        JSON.stringify({
          type: 'response.create',
          model: 'gpt-5-mini',
          input: 'ping',
        })
      );
      await upstreamReceived;

      const received: string[] = [];
      client.on('message', (data) =>
        received.push(JSON.parse(data.toString()).type)
      );
      const disconnected = once(client, 'close');
      const idle = new WebSocket(client.url);
      await once(idle, 'open');
      const idleClosed = once(idle, 'close');
      let closed = false;
      const closing = proxyWss.close().then(() => {
        closed = true;
      });
      expect((await idleClosed)[0]).toBe(1001);
      const rejectedUpgrade = new WebSocket(client.url);
      const [upgradeError] = await once(rejectedUpgrade, 'error');
      expect(upgradeError.message).toContain('503');
      client.send(
        JSON.stringify({ type: 'response.create', model: 'gpt-5-mini' })
      );
      const [rejectedCreate] = await once(client, 'message');
      expect(JSON.parse(rejectedCreate.toString()).error.message).toMatch(
        /shutting down/i
      );
      const [upstream] = upstreamWss.clients;
      upstream.send(
        JSON.stringify({
          type: 'response.created',
          response: { id: 'resp_shutdown' },
        })
      );
      upstream.send(JSON.stringify(terminal));
      await vi.waitFor(() => {
        expect(aiGatewayMocks.finishLog).toHaveBeenCalledWith(
          expect.objectContaining({
            log: { id: 'log_shutdown' },
            error: terminal.type === 'error' ? terminal : undefined,
            response: terminal.response,
          })
        );
      });
      expect((await disconnected)[0]).toBe(1001);
      expect(received).toEqual(['error', 'response.created', terminal.type]);
      expect(closed).toBe(false);

      finishLog?.();
      await closing;
      expect(closed).toBe(true);
    } finally {
      finishLog?.();
      client.terminate();
      for (const socket of upstreamWss.clients) socket.terminate();
      proxyWss.close();
      upstreamWss.close();
      gatewayServer.close();
      upstreamServer.close();
    }
  });

  test('rejects the gateway upgrade when the upstream closes with its handshake', async () => {
    const upstreamWss = new WebSocketServer({ noServer: true });
    const upstreamServer = createServer();
    upstreamServer.on('upgrade', (request, socket, head) => {
      // Send the handshake and the close frame in the same write.
      socket.cork();
      upstreamWss.handleUpgrade(request, socket, head, (ws) => ws.close());
      socket.uncork();
    });
    const upstreamPort = await listen(upstreamServer);
    aiGatewayMocks.resolveModelApiKey.mockResolvedValue({ modelApiKey: 'test' });

    const server = createServer();
    const proxy = websocket.initAIGatewayResponsesWebSocket(
      server,
      `http://127.0.0.1:${upstreamPort}/v1`
    );
    const port = await listen(server);
    const client = new WebSocket(
      `ws://127.0.0.1:${port}/api/ai/workspace_1/gateway_1/openai/v1/responses`
    );
    try {
      await expect(once(client, 'open')).rejects.toThrow(
        'Unexpected server response: 502'
      );
    } finally {
      client.terminate();
      await proxy.close();
      upstreamWss.close();
      upstreamServer.close();
      server.close();
    }
  });

  test('rejects a custom upstream handshake when DNS returns a link-local address', async () => {
    const resolver: {
      lookup(host: string, options: { all: true }): Promise<LookupAddress[]>;
    } = dns;
    const lookup = vi.spyOn(resolver, 'lookup').mockResolvedValue([
      { address: '169.254.169.254', family: 4 },
    ]);
    aiGatewayMocks.resolveModelApiKey.mockResolvedValue({
      gatewayInfo: { customModelBaseUrl: 'http://localhost/v1' },
      modelApiKey: 'test',
      userId: null,
    });
    const server = createServer();
    const proxy = websocket.initAIGatewayResponsesWebSocket(server);
    const port = await listen(server);
    const client = new WebSocket(
      `ws://127.0.0.1:${port}/api/ai/workspace_1/gateway_1/custom/v1/responses`,
      { headers: { Authorization: 'Bearer gateway-key' } }
    );
    try {
      const [error] = await once(client, 'error');
      expect(error.message).toContain('502');
      expect(lookup).toHaveBeenCalledWith('localhost', { all: true });
    } finally {
      lookup.mockRestore();
      client.terminate();
      await proxy.close();
      server.close();
    }
  });

  test('rejects a stored link-local custom base URL with 400 before connecting', async () => {
    aiGatewayMocks.resolveModelApiKey.mockResolvedValue({
      gatewayInfo: { customModelBaseUrl: 'http://169.254.169.254/v1' },
      modelApiKey: 'test',
      userId: null,
    });
    const server = createServer();
    const proxy = websocket.initAIGatewayResponsesWebSocket(server);
    const port = await listen(server);
    const client = new WebSocket(
      `ws://127.0.0.1:${port}/api/ai/workspace_1/gateway_1/custom/v1/responses`,
      { headers: { Authorization: 'Bearer gateway-key' } }
    );
    try {
      const [error] = await once(client, 'error');
      expect(error.message).toContain('400');
    } finally {
      client.terminate();
      await proxy.close();
      server.close();
    }
  });

  test('does not follow a redirect during a custom upstream WebSocket handshake', async () => {
    const paths: string[] = [];
    const upstreamServer = createServer((req, res) => {
      paths.push(req.url ?? '');
      res.writeHead(302, { location: '/redirected' }).end();
    });
    const upstreamPort = await listen(upstreamServer);
    aiGatewayMocks.resolveModelApiKey.mockResolvedValue({
      gatewayInfo: { customModelBaseUrl: `http://127.0.0.1:${upstreamPort}/v1` },
      modelApiKey: 'test',
      userId: null,
    });
    const server = createServer();
    const proxy = websocket.initAIGatewayResponsesWebSocket(server);
    const port = await listen(server);
    const client = new WebSocket(
      `ws://127.0.0.1:${port}/api/ai/workspace_1/gateway_1/custom/v1/responses`,
      { headers: { Authorization: 'Bearer gateway-key' } }
    );
    try {
      const [error] = await once(client, 'error');
      expect(error.message).toContain('502');
      expect(paths).toEqual(['/v1/responses']);
    } finally {
      client.terminate();
      await proxy.close();
      server.close();
      upstreamServer.close();
    }
  });

  test('falls back to openAIBaseUrl without custom lookup when customModelBaseUrl is absent', async () => {
    const resolver: {
      lookup(host: string, options: { all: true }): Promise<LookupAddress[]>;
    } = dns;
    const lookup = vi.spyOn(resolver, 'lookup');
    const upstreamServer = createServer();
    const upstreamWss = new WebSocketServer({ server: upstreamServer });
    const upstreamPort = await listen(upstreamServer);
    aiGatewayMocks.resolveModelApiKey.mockResolvedValue({
      gatewayInfo: { customModelBaseUrl: null },
      modelApiKey: 'test',
      userId: null,
    });
    const server = createServer();
    const proxy = websocket.initAIGatewayResponsesWebSocket(
      server,
      `http://localhost:${upstreamPort}/v1`
    );
    const port = await listen(server);
    const client = new WebSocket(
      `ws://127.0.0.1:${port}/api/ai/workspace_1/gateway_1/custom/v1/responses`,
      { headers: { Authorization: 'Bearer gateway-key' } }
    );
    try {
      await once(client, 'open');
      expect(lookup).not.toHaveBeenCalled();
    } finally {
      lookup.mockRestore();
      client.terminate();
      for (const socket of upstreamWss.clients) socket.terminate();
      await proxy.close();
      upstreamWss.close();
      server.close();
      upstreamServer.close();
    }
  });

  test.each(['during', 'after'])('revokes access %s the Responses WebSocket handshake', async (timing) => {
    const upstream = createServer();
    const provider = new WebSocketServer({ server: upstream });
    const upstreamPort = await listen(upstream);
    aiGatewayMocks.resolveModelApiKey.mockResolvedValue({
      modelApiKey: 'test',
      userId: 'user_1',
    });
    const server = createServer();
    const proxy = websocket.initAIGatewayResponsesWebSocket(
      server,
      `http://127.0.0.1:${upstreamPort}/v1`
    );
    const port = await listen(server);
    const removeMember = () => {
      workspaceMocks.getWorkspaceUser.mockResolvedValue(null);
      workspaceEventBus.emit('memberRemoved', 'workspace_1', 'user_1');
    };
    if (timing === 'during') provider.once('connection', removeMember);
    const client = new WebSocket(
      `ws://127.0.0.1:${port}/api/ai/workspace_1/gateway_1/openai/v1/responses`,
      { headers: { Authorization: 'Bearer test' } }
    );
    try {
      if (timing === 'during') {
        await expect(once(client, 'open')).rejects.toThrow(
          'Unexpected server response: 403'
        );
      } else {
        await once(client, 'open');
        const closed = once(client, 'close');
        removeMember();
        await closed;
      }
      await vi.waitFor(() => expect(provider.clients.size).toBe(0));
    } finally {
      client.terminate();
      for (const socket of provider.clients) socket.terminate();
      await proxy.close();
      provider.close();
      server.close();
      upstream.close();
    }
  });

  test('uses a custom base URL and configured model for custom gateways', async () => {
    const init = websocket.initAIGatewayResponsesWebSocket;
    const upstreamServer = createServer();
    const upstreamWss = new WebSocketServer({ server: upstreamServer });
    const upstreamPort = await listen(upstreamServer);
    let upstreamPath: string | undefined;
    let upstreamPayload: any;

    upstreamWss.on('connection', (socket, request) => {
      upstreamPath = request.url;
      socket.on('message', (data) => {
        upstreamPayload = JSON.parse(data.toString());
        socket.send(
          JSON.stringify({
            type: 'response.completed',
            response: {
              id: 'resp_custom',
              model: 'configured-model',
              usage: { input_tokens: 2, output_tokens: 3 },
              output: [],
            },
          })
        );
      });
    });

    aiGatewayMocks.resolveModelApiKey.mockResolvedValue({
      gatewayInfo: {
        customModelBaseUrl: `http://127.0.0.1:${upstreamPort}/v1`,
        customModelName: 'configured-model',
        customModelInputPrice: 1,
        customModelOutputPrice: 2,
      },
      modelApiKey: 'custom-upstream-key',
      userId: 'user_1',
    });
    aiGatewayMocks.createPendingLog.mockResolvedValue({ id: 'log_custom' });
    aiGatewayMocks.finishLog.mockResolvedValue(undefined);

    const gatewayServer = createServer();
    const proxyWss = init(gatewayServer);
    const gatewayPort = await listen(gatewayServer);
    const client = new WebSocket(
      `ws://127.0.0.1:${gatewayPort}/api/ai/workspace_1/gateway_1/custom/v1/responses`,
      { headers: { Authorization: 'Bearer gateway-key' } }
    );

    try {
      await once(client, 'open');
      const completed = once(client, 'message');
      client.send(
        JSON.stringify({
          type: 'response.create',
          model: 'request-model',
          input: 'ping',
        })
      );
      await completed;

      await vi.waitFor(() => {
        expect(aiGatewayMocks.finishLog).toHaveBeenCalledWith(
          expect.objectContaining({
            log: { id: 'log_custom' },
            modelName: 'configured-model',
            modelProvider: 'custom',
            customModelInputPrice: 1,
            customModelOutputPrice: 2,
          })
        );
      });

      expect(upstreamPath).toBe('/v1/responses');
      expect(upstreamPayload).toEqual({
        type: 'response.create',
        model: 'configured-model',
        input: 'ping',
      });
      expect(aiGatewayMocks.createPendingLog).toHaveBeenCalledWith(
        expect.objectContaining({
          modelName: 'configured-model',
          modelProvider: 'custom',
        })
      );
    } finally {
      client.terminate();
      for (const socket of upstreamWss.clients) socket.terminate();
      proxyWss.close();
      upstreamWss.close();
      gatewayServer.close();
      upstreamServer.close();
    }
  });

  test('falls back during AI Router handshake and pins the successful node', async () => {
    const rejectedServer = createServer();
    rejectedServer.on('upgrade', (_request, socket) => {
      socket.write(
        'HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\n\r\n'
      );
      socket.destroy();
    });
    const rejectedPort = await listen(rejectedServer);

    const selectedServer = createServer();
    const selectedWss = new WebSocketServer({ server: selectedServer });
    const selectedPort = await listen(selectedServer);
    let selectedSocket: WebSocket | undefined;
    let selectedPayload: any;
    selectedWss.on('connection', (socket) => {
      selectedSocket = socket;
      socket.on('message', (data) => {
        selectedPayload = JSON.parse(data.toString());
        socket.send(
          JSON.stringify({
            type: 'response.completed',
            response: {
              id: 'resp_router',
              model: 'node-model',
              usage: { input_tokens: 1, output_tokens: 1 },
              output: [],
            },
          })
        );
      });
    });

    const unusedServer = createServer();
    const unusedWss = new WebSocketServer({ server: unusedServer });
    const unusedPort = await listen(unusedServer);
    let unusedConnections = 0;
    unusedWss.on('connection', () => {
      unusedConnections += 1;
    });

    userMocks.verifyApiKey.mockResolvedValue({ id: 'user_router' });
    aiRouterMocks.resolveCandidates.mockResolvedValue([
      {
        modelProvider: 'custom',
        node: {
          gatewayId: 'gateway_rejected',
          modelOverride: 'rejected-model',
          timeoutMs: 1_000,
          gateway: {
            id: 'gateway_rejected',
            zeroDataRetention: true,
            modelApiKey: 'rejected-key',
            customModelBaseUrl: `http://127.0.0.1:${rejectedPort}/v1`,
          },
        },
      },
      {
        modelProvider: 'custom',
        node: {
          gatewayId: 'gateway_selected',
          modelOverride: 'node-model',
          timeoutMs: 1_000,
          gateway: {
            id: 'gateway_selected',
            modelApiKey: 'selected-key',
            customModelBaseUrl: `http://127.0.0.1:${selectedPort}/v1`,
          },
        },
      },
      {
        modelProvider: 'custom',
        node: {
          gatewayId: 'gateway_unused',
          timeoutMs: 1_000,
          gateway: {
            id: 'gateway_unused',
            modelApiKey: 'unused-key',
            customModelBaseUrl: `http://127.0.0.1:${unusedPort}/v1`,
          },
        },
      },
    ]);
    aiGatewayMocks.createPendingLog.mockResolvedValue({ id: 'log_router' });
    aiGatewayMocks.finishLog.mockResolvedValue(undefined);
    aiRouterMocks.finishLog.mockResolvedValue(undefined);

    const gatewayServer = createServer();
    const proxyWss = websocket.initAIGatewayResponsesWebSocket(gatewayServer);
    const gatewayPort = await listen(gatewayServer);
    const client = new WebSocket(
      `ws://127.0.0.1:${gatewayPort}/api/ai-router/workspace_1/router_1/custom/v1/responses`,
      { headers: { Authorization: 'Bearer router-key' } }
    );

    try {
      await once(client, 'open');
      const completed = once(client, 'message');
      client.send(
        JSON.stringify({
          type: 'response.create',
          model: 'request-model',
          input: 'ping',
        })
      );
      await completed;

      await vi.waitFor(() => {
        expect(aiRouterMocks.finishLog).toHaveBeenCalledWith(
          expect.objectContaining({
            gatewayId: 'gateway_selected',
            gatewayLogId: 'log_router',
            success: true,
            handshakeAttempts: [
              expect.objectContaining({
                gatewayId: 'gateway_rejected',
                message: undefined,
              }),
            ],
          })
        );
      });

      expect(userMocks.verifyApiKey).toHaveBeenCalledWith('router-key');
      expect(aiRouterMocks.recordFailure).toHaveBeenCalledWith(
        expect.objectContaining({
          gatewayId: 'gateway_rejected',
          routerId: 'router_1',
        }),
        expect.objectContaining({
          errorMessage: undefined,
          isProbe: false,
          forcedFallback: false,
        })
      );
      expect(aiRouterMocks.recordSuccess).toHaveBeenCalledWith(
        expect.objectContaining({
          gatewayId: 'gateway_selected',
          routerId: 'router_1',
        })
      );
      expect(selectedPayload).toEqual({
        type: 'response.create',
        model: 'node-model',
        input: 'ping',
      });

      const clientClosed = once(client, 'close');
      selectedSocket?.close();
      await clientClosed;
      expect(unusedConnections).toBe(0);
    } finally {
      client.terminate();
      selectedSocket?.terminate();
      for (const socket of unusedWss.clients) socket.terminate();
      proxyWss.close();
      selectedWss.close();
      unusedWss.close();
      rejectedServer.close();
      selectedServer.close();
      unusedServer.close();
      gatewayServer.close();
    }
  });

  test.each([
    { gateways: ['primary', 'backup'], outcome: 'uses the backup' },
    { gateways: ['primary'], outcome: 'rejects the upgrade with 502' },
  ])(
    '$outcome when the upstream closes during the circuit write',
    async ({ gateways }) => {
      const upstreamServer = createServer();
      const upstreamWss = new WebSocketServer({ server: upstreamServer });
      const upstreamPort = await listen(upstreamServer);
      upstreamWss.on('connection', (socket, request) => {
        socket.on('message', () => socket.send(request.url ?? ''));
      });

      userMocks.verifyApiKey.mockResolvedValue({ id: 'user_router' });
      aiRouterMocks.finishLog.mockResolvedValue(undefined);
      aiRouterMocks.resolveCandidates.mockResolvedValue(
        gateways.map((id) => ({
          modelProvider: 'custom',
          node: {
            id,
            gatewayId: id,
            gateway: {
              modelApiKey: id,
              customModelBaseUrl: `http://127.0.0.1:${upstreamPort}/${id}`,
            },
          },
        }))
      );
      aiRouterMocks.recordSuccess.mockImplementationOnce(async () => {
        const [primary] = upstreamWss.clients;
        const closed = once(primary, 'close');
        primary.close();
        await closed;
      });

      const routerServer = createServer();
      const proxy = websocket.initAIGatewayResponsesWebSocket(routerServer);
      const routerPort = await listen(routerServer);
      const client = new WebSocket(
        `ws://127.0.0.1:${routerPort}/api/ai-router/workspace_1/router_1/custom/v1/responses`,
        { headers: { Authorization: 'Bearer router-key' } }
      );

      try {
        const opened = once(client, 'open');
        if (gateways.includes('backup')) {
          await opened;
          expect(aiRouterMocks.recordFailure).toHaveBeenCalledWith(
            expect.objectContaining({ id: 'primary' }),
            expect.anything()
          );
          const reply = once(client, 'message');
          client.send('{}');
          const [data] = await reply;
          expect(data.toString()).toBe('/backup/responses');
        } else {
          await expect(opened).rejects.toThrow('Unexpected server response: 502');
        }
      } finally {
        client.terminate();
        for (const socket of upstreamWss.clients) socket.terminate();
        await proxy.close();
        upstreamWss.close();
        upstreamServer.close();
        routerServer.close();
      }
    }
  );

  test('stops AI Router fallback after a non-retryable handshake rejection', async () => {
    const rejectedServer = createServer();
    rejectedServer.on('upgrade', (_request, socket) => {
      socket.write('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n');
      socket.destroy();
    });
    const rejectedPort = await listen(rejectedServer);

    const fallbackServer = createServer();
    const fallbackWss = new WebSocketServer({ server: fallbackServer });
    const fallbackPort = await listen(fallbackServer);
    let fallbackConnections = 0;
    fallbackWss.on('connection', () => {
      fallbackConnections += 1;
    });

    userMocks.verifyApiKey.mockResolvedValue({ id: 'user_router' });
    aiRouterMocks.resolveCandidates.mockResolvedValue([
      {
        modelProvider: 'custom',
        node: {
          gatewayId: 'gateway_rejected',
          timeoutMs: 1_000,
          retryableStatusCodes: [418],
          gateway: {
            id: 'gateway_rejected',
            modelApiKey: 'rejected-key',
            customModelBaseUrl: `http://127.0.0.1:${rejectedPort}/v1`,
          },
        },
      },
      {
        modelProvider: 'custom',
        node: {
          gatewayId: 'gateway_fallback',
          timeoutMs: 1_000,
          gateway: {
            id: 'gateway_fallback',
            modelApiKey: 'fallback-key',
            customModelBaseUrl: `http://127.0.0.1:${fallbackPort}/v1`,
          },
        },
      },
    ]);
    aiRouterMocks.finishLog.mockResolvedValue(undefined);

    const gatewayServer = createServer();
    const proxyWss = websocket.initAIGatewayResponsesWebSocket(gatewayServer);
    const gatewayPort = await listen(gatewayServer);
    const client = new WebSocket(
      `ws://127.0.0.1:${gatewayPort}/api/ai-router/workspace_1/router_1/custom/v1/responses`,
      { headers: { Authorization: 'Bearer router-key' } }
    );

    try {
      const outcome = await new Promise<'open' | 'error'>((resolve) => {
        client.once('open', () => resolve('open'));
        client.once('error', () => resolve('error'));
      });

      expect(outcome).toBe('error');
      expect(fallbackConnections).toBe(0);
      expect(aiRouterMocks.finishLog).toHaveBeenCalledWith(
        expect.objectContaining({
          workspaceId: 'workspace_1',
          routerId: 'router_1',
          success: false,
          handshakeAttempts: [
            expect.objectContaining({
              gatewayId: 'gateway_rejected',
              statusCode: 401,
              retryable: false,
            }),
          ],
        })
      );
    } finally {
      client.terminate();
      for (const socket of fallbackWss.clients) socket.terminate();
      proxyWss.close();
      fallbackWss.close();
      rejectedServer.close();
      fallbackServer.close();
      gatewayServer.close();
    }
  });

  test('logs failed AI Router handshakes after exhausting retryable candidates', async () => {
    const customRetryServer = createServer();
    customRetryServer.on('upgrade', (_request, socket) => {
      socket.write("HTTP/1.1 418 I'm a Teapot\r\nConnection: close\r\n\r\n");
      socket.destroy();
    });
    const customRetryPort = await listen(customRetryServer);

    const unavailableServer = createServer();
    unavailableServer.on('upgrade', (_request, socket) => {
      socket.write(
        'HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\n\r\n'
      );
      socket.destroy();
    });
    const unavailablePort = await listen(unavailableServer);

    userMocks.verifyApiKey.mockResolvedValue({ id: 'user_router' });
    aiRouterMocks.resolveCandidates.mockResolvedValue([
      {
        modelProvider: 'custom',
        node: {
          gatewayId: 'gateway_custom_retry',
          timeoutMs: 1_000,
          retryableStatusCodes: [418],
          gateway: {
            id: 'gateway_custom_retry',
            modelApiKey: 'custom-retry-key',
            customModelBaseUrl: `http://127.0.0.1:${customRetryPort}/v1`,
          },
        },
      },
      {
        modelProvider: 'custom',
        node: {
          gatewayId: 'gateway_unavailable',
          timeoutMs: 1_000,
          gateway: {
            id: 'gateway_unavailable',
            modelApiKey: 'unavailable-key',
            customModelBaseUrl: `http://127.0.0.1:${unavailablePort}/v1`,
          },
        },
      },
    ]);
    aiRouterMocks.finishLog.mockResolvedValue(undefined);

    const gatewayServer = createServer();
    const proxyWss = websocket.initAIGatewayResponsesWebSocket(gatewayServer);
    const gatewayPort = await listen(gatewayServer);
    const client = new WebSocket(
      `ws://127.0.0.1:${gatewayPort}/api/ai-router/workspace_1/router_1/custom/v1/responses`,
      { headers: { Authorization: 'Bearer router-key' } }
    );

    try {
      await once(client, 'error');
      expect(aiRouterMocks.finishLog).toHaveBeenCalledWith(
        expect.objectContaining({
          workspaceId: 'workspace_1',
          routerId: 'router_1',
          success: false,
          handshakeAttempts: [
            expect.objectContaining({
              gatewayId: 'gateway_custom_retry',
              statusCode: 418,
              retryable: true,
            }),
            expect.objectContaining({
              gatewayId: 'gateway_unavailable',
              statusCode: 503,
              retryable: true,
            }),
          ],
        })
      );
    } finally {
      client.terminate();
      proxyWss.close();
      customRetryServer.close();
      unavailableServer.close();
      gatewayServer.close();
    }
  });

  test('returns 403 Forbidden on direct gateway WebSocket when caller is denied by allowlist', async () => {
    aiGatewayMocks.resolveModelApiKey.mockRejectedValue(
      Object.assign(new Error('Gateway access denied.'), { status: 403 })
    );

    const gatewayServer = createServer();
    const proxyWss = websocket.initAIGatewayResponsesWebSocket(gatewayServer);
    const gatewayPort = await listen(gatewayServer);
    const client = new WebSocket(
      `ws://127.0.0.1:${gatewayPort}/api/ai/workspace_1/gateway_1/openai/v1/responses`,
      { headers: { Authorization: 'Bearer user-key' } }
    );

    try {
      const [, response] = await once(client, 'unexpected-response');
      expect(response.statusCode).toBe(403);
      response.resume();
    } finally {
      proxyWss.close();
      gatewayServer.close();
    }
  });

  test('enforces workspace membership and gateway allowlists on AI Router WebSocket upgrades', async () => {
    const allowedServer = createServer();
    const allowedWss = new WebSocketServer({ server: allowedServer });
    const allowedPort = await listen(allowedServer);
    let allowedConnected = 0;
    allowedWss.on('connection', () => {
      allowedConnected += 1;
    });

    const deniedServer = createServer();
    const deniedWss = new WebSocketServer({ server: deniedServer });
    const deniedPort = await listen(deniedServer);
    let deniedConnected = 0;
    deniedWss.on('connection', () => {
      deniedConnected += 1;
    });

    const gatewayServer = createServer();
    const proxyWss = websocket.initAIGatewayResponsesWebSocket(gatewayServer);
    const gatewayPort = await listen(gatewayServer);

    try {
      // Non-workspace member receives 403 before candidate resolution
      userMocks.verifyApiKey.mockResolvedValue({ id: 'outsider' });
      workspaceMocks.getWorkspaceUser.mockResolvedValueOnce(null);
      const nonMemberClient = new WebSocket(
        `ws://127.0.0.1:${gatewayPort}/api/ai-router/workspace_1/router_1/custom/v1/responses`,
        { headers: { Authorization: 'Bearer outsider-key' } }
      );
      const [, nonMemberRes] = await once(
        nonMemberClient,
        'unexpected-response'
      );
      expect(nonMemberRes.statusCode).toBe(403);
      nonMemberRes.resume();
      expect(aiRouterMocks.resolveCandidates).not.toHaveBeenCalled();

      // Workspace member excluded from all candidates receives 403
      userMocks.verifyApiKey.mockResolvedValue({ id: 'user_bob' });
      aiRouterMocks.resolveCandidates.mockResolvedValueOnce([
        {
          modelProvider: 'custom',
          node: {
            gatewayId: 'gateway_restricted',
            timeoutMs: 1_000,
            gateway: {
              id: 'gateway_restricted',
              modelApiKey: 'secret-key',
              allowedUserIds: ['user_alice'],
              customModelBaseUrl: `http://127.0.0.1:${deniedPort}/v1`,
            },
          },
        },
      ]);
      const deniedClient = new WebSocket(
        `ws://127.0.0.1:${gatewayPort}/api/ai-router/workspace_1/router_1/custom/v1/responses`,
        { headers: { Authorization: 'Bearer bob-key' } }
      );
      const [, deniedRes] = await once(deniedClient, 'unexpected-response');
      expect(deniedRes.statusCode).toBe(403);
      deniedRes.resume();
      expect(deniedConnected).toBe(0);

      // Workspace member skips restricted candidate and connects to allowed candidate
      userMocks.verifyApiKey.mockResolvedValue({ id: 'user_bob' });
      aiRouterMocks.resolveCandidates.mockResolvedValueOnce([
        {
          modelProvider: 'custom',
          node: {
            gatewayId: 'gateway_restricted',
            timeoutMs: 1_000,
            gateway: {
              id: 'gateway_restricted',
              modelApiKey: 'secret-key',
              allowedUserIds: ['user_alice'],
              customModelBaseUrl: `http://127.0.0.1:${deniedPort}/v1`,
            },
          },
        },
        {
          modelProvider: 'custom',
          node: {
            gatewayId: 'gateway_open',
            timeoutMs: 1_000,
            gateway: {
              id: 'gateway_open',
              modelApiKey: 'open-key',
              allowedUserIds: [],
              customModelBaseUrl: `http://127.0.0.1:${allowedPort}/v1`,
            },
          },
        },
      ]);
      const allowedClient = new WebSocket(
        `ws://127.0.0.1:${gatewayPort}/api/ai-router/workspace_1/router_1/custom/v1/responses`,
        { headers: { Authorization: 'Bearer bob-key' } }
      );
      await once(allowedClient, 'open');
      expect(deniedConnected).toBe(0);
      expect(allowedConnected).toBe(1);
      expect(aiRouterMocks.resolveCandidates).toHaveBeenLastCalledWith(
        expect.objectContaining({
          workspaceId: 'workspace_1',
          routerId: 'router_1',
          userId: 'user_bob',
        })
      );
      const closed = once(allowedClient, 'close');
      workspaceEventBus.emit('memberRemoved', 'workspace_1', 'user_bob');
      await closed;
    } finally {
      for (const socket of allowedWss.clients) socket.terminate();
      for (const socket of deniedWss.clients) socket.terminate();
      proxyWss.close();
      allowedWss.close();
      deniedWss.close();
      allowedServer.close();
      deniedServer.close();
      gatewayServer.close();
    }
  });
});

describe('Socket.IO workspace authorization and room broadcast', () => {
  const workspaceA = 'clnzoxcy10001vy2ohi4obbi0';
  const workspaceB = 'clnzoxcy20002vy2ohi4obbi1';

  class InMemoryRedisPubSubBroker {
    private readonly exactSubscribers = new Map<string, Set<InMemoryRedisClient>>();
    private readonly patternSubscribers = new Map<
      string,
      Set<InMemoryRedisClient>
    >();

    createClients() {
      const pubClient = new InMemoryRedisClient(this);
      const subClient = new InMemoryRedisClient(this);
      return { pubClient, subClient };
    }

    subscribe(client: InMemoryRedisClient, channel: string) {
      let set = this.exactSubscribers.get(channel);
      if (!set) {
        set = new Set();
        this.exactSubscribers.set(channel, set);
      }
      set.add(client);
    }

    unsubscribe(client: InMemoryRedisClient, channel: string) {
      this.exactSubscribers.get(channel)?.delete(client);
    }

    psubscribe(client: InMemoryRedisClient, pattern: string) {
      let set = this.patternSubscribers.get(pattern);
      if (!set) {
        set = new Set();
        this.patternSubscribers.set(pattern, set);
      }
      set.add(client);
    }

    punsubscribe(client: InMemoryRedisClient, pattern: string) {
      this.patternSubscribers.get(pattern)?.delete(client);
    }

    publish(channel: string, message: string | Buffer) {
      const channelBuf = Buffer.from(channel);
      const messageBuf = Buffer.isBuffer(message)
        ? message
        : Buffer.from(message);

      for (const subscriber of this.exactSubscribers.get(channel) ?? []) {
        subscriber.emit('messageBuffer', channelBuf, messageBuf);
      }

      for (const [pattern, subscribers] of this.patternSubscribers.entries()) {
        const prefix = pattern.endsWith('*') ? pattern.slice(0, -1) : pattern;
        const matched = pattern.endsWith('*')
          ? channel.startsWith(prefix)
          : channel === pattern;
        if (!matched) {
          continue;
        }

        const patternBuf = Buffer.from(pattern);
        for (const subscriber of subscribers) {
          subscriber.emit('pmessageBuffer', patternBuf, channelBuf, messageBuf);
        }
      }
    }
  }

  class InMemoryRedisClient extends EventEmitter {
    public readonly quit = vi.fn(async () => 'OK');
    private readonly exactChannels = new Set<string>();
    private readonly patterns = new Set<string>();

    constructor(private readonly broker: InMemoryRedisPubSubBroker) {
      super();
    }

    async publish(channel: string, message: string | Buffer) {
      this.broker.publish(channel, message);
      return 1;
    }

    async subscribe(channels: string | string[]) {
      const list = Array.isArray(channels) ? channels : [channels];
      for (const channel of list) {
        this.exactChannels.add(channel);
        this.broker.subscribe(this, channel);
      }
      return list.length;
    }

    async unsubscribe(channels?: string | string[]) {
      const list =
        channels === undefined
          ? Array.from(this.exactChannels)
          : Array.isArray(channels)
            ? channels
            : [channels];
      for (const channel of list) {
        this.exactChannels.delete(channel);
        this.broker.unsubscribe(this, channel);
      }
      return list.length;
    }

    async psubscribe(patterns: string | string[]) {
      const list = Array.isArray(patterns) ? patterns : [patterns];
      for (const pattern of list) {
        this.patterns.add(pattern);
        this.broker.psubscribe(this, pattern);
      }
      return list.length;
    }

    async punsubscribe(patterns?: string | string[]) {
      const list =
        patterns === undefined
          ? Array.from(this.patterns)
          : Array.isArray(patterns)
            ? patterns
            : [patterns];
      for (const pattern of list) {
        this.patterns.delete(pattern);
        this.broker.punsubscribe(this, pattern);
      }
      return list.length;
    }
  }

  interface Eio4Client {
    connectPacket: string;
    waitForClose: () => Promise<unknown>;
    emitWithAck: (event: string, payload: unknown) => Promise<unknown>;
    waitForEvent: (event: string, timeoutMs?: number) => Promise<unknown>;
    receivedEvents: Array<{ event: string; payload: unknown }>;
    close: () => void;
  }

  async function connectSocketIO(
    port: number,
    auth: Record<string, unknown>,
    namespace = '/'
  ): Promise<Eio4Client> {
    const ws = new WebSocket(
      `ws://127.0.0.1:${port}/socket.io/?EIO=4&transport=websocket`
    );
    const receivedEvents: Array<{ event: string; payload: unknown }> = [];
    const ackResolvers = new Map<number, (payload: unknown) => void>();
    const eventWaiters = new Map<string, Array<(payload: unknown) => void>>();
    let nextAckId = 1;

    const connectPacket = await new Promise<string>((resolve, reject) => {
      let connected = false;
      ws.on('message', (raw) => {
        const msg = raw.toString();
        if (msg === '2') {
          ws.send('3');
          return;
        }
        if (msg.startsWith('0')) {
          const prefix = namespace === '/' ? '40' : `40${namespace},`;
          ws.send(`${prefix}${JSON.stringify(auth)}`);
          return;
        }
        if (!connected && msg.startsWith('4')) {
          connected = true;
          resolve(msg);
          return;
        }
        if (msg.startsWith('43')) {
          const match = msg.match(/^43(\d+)(.*)$/);
          if (match) {
            const ackId = Number(match[1]);
            const resolver = ackResolvers.get(ackId);
            if (resolver) {
              ackResolvers.delete(ackId);
              resolver(match[2] ? JSON.parse(match[2]) : undefined);
            }
          }
          return;
        }
        if (msg.startsWith('42')) {
          const [event, payload] = JSON.parse(msg.slice(2));
          receivedEvents.push({ event, payload });
          const waiters = eventWaiters.get(event);
          if (waiters && waiters.length > 0) {
            const waiter = waiters.shift()!;
            waiter(payload);
          }
        }
      });
      ws.once('error', reject);
    });

    return {
      connectPacket,
      waitForClose: () => once(ws, 'close'),
      receivedEvents,
      emitWithAck: (event, payload) =>
        new Promise((resolve) => {
          const ackId = nextAckId++;
          ackResolvers.set(ackId, resolve);
          ws.send(`42${ackId}${JSON.stringify([event, payload])}`);
        }),
      waitForEvent: (event, timeoutMs = 2_000) => {
        const existingIndex = receivedEvents.findIndex(
          (entry) => entry.event === event
        );
        if (existingIndex !== -1) {
          return Promise.resolve(receivedEvents[existingIndex].payload);
        }

        return new Promise((resolve, reject) => {
          const timer = setTimeout(() => {
            reject(new Error(`Timed out waiting for event ${event}`));
          }, timeoutMs);
          const list = eventWaiters.get(event) ?? [];
          list.push((payload) => {
            clearTimeout(timer);
            resolve(payload);
          });
          eventWaiters.set(event, list);
        });
      },
      close: () => {
        ws.terminate();
      },
    };
  }

  test('rejects missing or invalid auth.workspaceId', async () => {
    const httpServer = createServer();
    const socketio = websocket.initSocketio(httpServer, {
      redisUrl: null,
      attachToGlobalEventBus: false,
    });
    const port = await listen(httpServer);

    try {
      const missingClient = await connectSocketIO(port, { token: 'sk_member' });
      expect(missingClient.connectPacket).toContain('44');
      expect(missingClient.connectPacket).toContain('Invalid workspaceId');
      missingClient.close();

      const invalidClient = await connectSocketIO(port, {
        workspaceId: 'not-a-cuid',
        token: 'sk_member',
      });
      expect(invalidClient.connectPacket).toContain('44');
      expect(invalidClient.connectPacket).toContain('Invalid workspaceId');
      invalidClient.close();
    } finally {
      await socketio.close();
      httpServer.close();
    }
  });

  test('rejects non-members connecting with auth.workspaceId', async () => {
    userMocks.verifyApiKey.mockResolvedValue({
      id: 'user_outsider',
      username: 'outsider',
      role: 'user',
    });
    workspaceMocks.getWorkspaceUser.mockResolvedValue(null);

    const httpServer = createServer();
    const socketio = websocket.initSocketio(httpServer, {
      redisUrl: null,
      attachToGlobalEventBus: false,
    });
    const port = await listen(httpServer);

    try {
      const client = await connectSocketIO(port, {
        workspaceId: workspaceA,
        token: 'sk_outsider',
      });
      expect(client.connectPacket).toContain('44');
      expect(client.connectPacket).toContain('Forbidden');
      expect(workspaceMocks.getWorkspaceUser).toHaveBeenCalledWith(
        workspaceA,
        'user_outsider'
      );
      client.close();
    } finally {
      await socketio.close();
      httpServer.close();
    }
  });

  test('rejects an in-flight handshake when the membership check becomes stale', async () => {
    userMocks.verifyApiKey.mockResolvedValue({
      id: 'user_a',
      username: 'member',
      role: 'user',
    });
    workspaceMocks.getWorkspaceUser
      .mockImplementationOnce(async () => {
        workspaceEventBus.emit('memberRemoved', workspaceA, 'user_a');
        return { role: 'readOnly' };
      })
      .mockResolvedValueOnce(null);
    const server = createServer();
    const socketio = websocket.initSocketio(server, { redisUrl: null });
    const port = await listen(server);
    try {
      const client = await connectSocketIO(port, {
        workspaceId: workspaceA,
        token: 'sk_member',
      });
      expect(client.connectPacket).toContain('Forbidden');
      client.close();
    } finally {
      await socketio.close();
      server.close();
    }
  });

  test('rejects legacy dynamic /<workspaceId> namespace connections', async () => {
    const httpServer = createServer();
    const socketio = websocket.initSocketio(httpServer, {
      redisUrl: null,
      attachToGlobalEventBus: false,
    });
    const port = await listen(httpServer);

    try {
      const client = await connectSocketIO(
        port,
        { workspaceId: workspaceA, token: 'sk_member' },
        `/${workspaceA}`
      );
      expect(client.connectPacket).toContain(`44/${workspaceA},`);
      expect(client.connectPacket).toContain('Invalid namespace');
      client.close();
    } finally {
      await socketio.close();
      httpServer.close();
    }
  });

  test('disconnects only the removed user in the affected workspace', async () => {
    userMocks.verifyApiKey.mockImplementation(async (token: string) => ({
      id: token === 'sk_a' ? 'user_a' : 'user_b',
      username: token,
      role: 'user',
    }));
    const server = createServer();
    const socketio = websocket.initSocketio(server, { redisUrl: null });
    const port = await listen(server);
    const clients: Eio4Client[] = [];
    try {
      for (const [workspaceId, token] of [
        [workspaceA, 'sk_a'],
        [workspaceB, 'sk_a'],
        [workspaceA, 'sk_b'],
      ]) {
        const client = await connectSocketIO(port, { workspaceId, token });
        clients.push(client);
        await client.emitWithAck('$subscribe', { name: 'onServerStatusUpdate' });
      }

      const closed = clients[0].waitForClose();
      workspaceEventBus.emit('memberRemoved', workspaceA, 'user_a');
      await closed;
      socketio.emitWorkspaceEvent('onServerStatusUpdate', workspaceA, {});
      socketio.emitWorkspaceEvent('onServerStatusUpdate', workspaceB, {});
      expect(await clients[1].waitForEvent('onServerStatusUpdate')).toEqual({});
      expect(await clients[2].waitForEvent('onServerStatusUpdate')).toEqual({});
      expect(clients[0].receivedEvents).toEqual([]);
    } finally {
      for (const client of clients) client.close();
      await socketio.close();
      server.close();
    }
  });

  test('broadcasts events via rooms with workspace isolation in single-node in-memory mode', async () => {
    userMocks.verifyApiKey.mockImplementation(async (token: string) => ({
      id: token === 'sk_a' ? 'user_a' : 'user_b',
      username: token,
      role: 'user',
    }));
    workspaceMocks.getWorkspaceUser.mockResolvedValue({ role: 'readOnly' });

    const httpServer = createServer();
    const socketio = websocket.initSocketio(httpServer, {
      redisUrl: null,
    });
    const port = await listen(httpServer);

    let clientA: Eio4Client | undefined;
    let clientB: Eio4Client | undefined;
    try {
      clientA = await connectSocketIO(port, {
        workspaceId: workspaceA,
        token: 'sk_a',
      });
      clientB = await connectSocketIO(port, {
        workspaceId: workspaceB,
        token: 'sk_b',
      });

      expect(clientA.connectPacket.startsWith('40')).toBe(true);
      expect(clientB.connectPacket.startsWith('40')).toBe(true);

      await clientA.emitWithAck('$subscribe', {
        name: 'onReceivePlaygroundWebhookRequest',
      });
      await clientB.emitWithAck('$subscribe', {
        name: 'onReceivePlaygroundWebhookRequest',
      });

      const receivedByA = clientA.waitForEvent(
        'onReceivePlaygroundWebhookRequest'
      );
      const webhookPayload = {
        id: 'req#1',
        headers: {},
        body: '{"ok":true}',
        method: 'POST',
        url: '/webhook/test',
        createdAt: 1700000000000,
      };
      subscribeEventBus.emit(
        'onReceivePlaygroundWebhookRequest',
        workspaceA,
        webhookPayload
      );

      expect(await receivedByA).toEqual(webhookPayload);
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(clientB.receivedEvents).toEqual([]);

      await clientA.emitWithAck('$unsubscribe', {
        name: 'onReceivePlaygroundWebhookRequest',
      });
      subscribeEventBus.emit('onReceivePlaygroundWebhookRequest', workspaceA, {
        ...webhookPayload,
        id: 'req#2',
      });
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(clientA.receivedEvents).toHaveLength(1);
    } finally {
      clientA?.close();
      clientB?.close();
      await socketio.close();
      httpServer.close();
    }
  });

  test('broadcasts events across nodes through @socket.io/redis-adapter', async () => {
    userMocks.verifyApiKey.mockImplementation(async (token: string) => ({
      id: token === 'sk_a' ? 'user_a' : 'user_b',
      username: token,
      role: 'user',
    }));
    workspaceMocks.getWorkspaceUser.mockResolvedValue({ role: 'readOnly' });

    const broker = new InMemoryRedisPubSubBroker();
    const createdClients: InMemoryRedisClient[] = [];
    const createRedisClients = () => {
      const pair = broker.createClients();
      createdClients.push(pair.pubClient, pair.subClient);
      return pair;
    };

    const serverA = createServer();
    const serverB = createServer();
    const nodeA = websocket.initSocketio(serverA, {
      redisUrl: 'redis://in-memory-test:6379',
      createRedisClients,
      attachToGlobalEventBus: false,
    });
    const nodeB = websocket.initSocketio(serverB, {
      redisUrl: 'redis://in-memory-test:6379',
      createRedisClients,
    });

    const portA = await listen(serverA);
    await listen(serverB);

    let clientOnNodeAWorkspaceA: Eio4Client | undefined;
    let clientOnNodeAWorkspaceB: Eio4Client | undefined;
    try {
      clientOnNodeAWorkspaceA = await connectSocketIO(portA, {
        workspaceId: workspaceA,
        token: 'sk_a',
      });
      clientOnNodeAWorkspaceB = await connectSocketIO(portA, {
        workspaceId: workspaceB,
        token: 'sk_b',
      });

      await clientOnNodeAWorkspaceA.emitWithAck('$subscribe', {
        name: 'onReceivePlaygroundWebhookRequest',
      });
      await clientOnNodeAWorkspaceB.emitWithAck('$subscribe', {
        name: 'onReceivePlaygroundWebhookRequest',
      });

      const received = clientOnNodeAWorkspaceA.waitForEvent(
        'onReceivePlaygroundWebhookRequest'
      );

      // Emit only on Node B; Node A must receive it through Redis adapter.
      const crossNodePayload = {
        id: 'req#cross-node',
        headers: {},
        body: '{"crossNode":true}',
        method: 'POST',
        url: '/webhook/cross-node',
        createdAt: 1700000001000,
      };
      nodeB.emitWorkspaceEvent(
        'onReceivePlaygroundWebhookRequest',
        workspaceA,
        crossNodePayload
      );

      expect(await received).toEqual(crossNodePayload);
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(clientOnNodeAWorkspaceB.receivedEvents).toEqual([]);

      // Only Node B handles local removals. Node A must receive this via Redis.
      const closed = clientOnNodeAWorkspaceA.waitForClose();
      workspaceEventBus.emit('memberRemoved', workspaceA, 'user_a');
      await closed;
      await clientOnNodeAWorkspaceB.emitWithAck('$unsubscribe', {
        name: 'onReceivePlaygroundWebhookRequest',
      });
    } finally {
      clientOnNodeAWorkspaceA?.close();
      clientOnNodeAWorkspaceB?.close();
      await Promise.all([nodeA.close(), nodeB.close()]);
      serverA.close();
      serverB.close();
    }

    expect(createdClients).toHaveLength(4);
    for (const client of createdClients) {
      expect(client.quit).toHaveBeenCalledTimes(1);
    }
  });

  test('redacts Redis credentials from Socket.IO adapter startup logs', async () => {
    const infoSpy = vi.spyOn(logger, 'info').mockImplementation(() => logger);
    const broker = new InMemoryRedisPubSubBroker();
    const createRedisClients = vi.fn(() => broker.createClients());
    const server = createServer();
    const rawRedisUrl = 'redis://default:topSecretPass@172.31.252.26:6379/2';

    const node = websocket.initSocketio(server, {
      redisUrl: rawRedisUrl,
      createRedisClients,
      attachToGlobalEventBus: false,
    });

    try {
      expect(createRedisClients).toHaveBeenCalledWith(rawRedisUrl);
      expect(infoSpy).toHaveBeenCalledWith(
        '[WebSocket] Setting up Redis adapter with URL:',
        'redis://default:***@172.31.252.26:6379/2'
      );
      for (const call of infoSpy.mock.calls) {
        expect(call.join(' ')).not.toContain('topSecretPass');
      }
    } finally {
      await node.close();
      server.close();
      infoSpy.mockRestore();
    }
  });
});
