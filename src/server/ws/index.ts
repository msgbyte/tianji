import {
  getBoundGatewayBaseUrl,
  providerBaseUrls,
} from '../model/aiGateway/provider.js';
import {
  parseAIGatewayUrl,
  lookupAIGatewayAddress,
} from '../utils/aiGatewayUrl.js';
import { Server as SocketIOServer } from 'socket.io';
import { Server as HTTPServer, type IncomingMessage } from 'http';
import { createAdapter } from '@socket.io/redis-adapter';
import { WebSocket, WebSocketServer } from 'ws';
import type { Duplex } from 'node:stream';
import { jwtVerify } from '../middleware/auth.js';
import {
  bindSubscribeEventBusToSocketIO,
  cleanupSocketSubscriptions,
  emitSubscribeEventToSocketIO,
  socketEventBus,
  workspaceEventBus,
  type SubscribeEventMap,
} from './shared.js';
import { isCuid } from '../utils/common.js';
import { logger } from '../utils/logger.js';
import { redactUrlCredentials } from '../utils/url.js';
import { getAuthSession, UserAuthPayload } from '../model/auth.js';
import {
  isApiKeyWorkspaceAuthorized,
  resolveEffectiveSystemRole,
} from '@tianji/shared';
import { verifyUserApiKey } from '../model/user.js';
import { getWorkspaceUser } from '../model/workspace.js';
import { env } from '../utils/env.js';
import { Redis } from 'ioredis';
import {
  createAIGatewayPendingLog,
  buildAIGatewayForwardHeaders,
  finishOpenAIResponsesGatewayLog,
  getOpenAIResponsesStreamDelta,
  isAIGatewayUserAllowed,
  openaiResponsesRequestSchema,
  resolveAIGatewayModelApiKey,
} from '../model/aiGateway.js';
import {
  acquireAIRouterNodeCircuitAttempt,
  createAIRouterResponsesWebSocketLog,
  isAIRouterRetryableFailure,
  recordAIRouterNodeCircuitFailure,
  recordAIRouterNodeCircuitSuccess,
  releaseAIRouterNodeCircuitProbe,
  resolveAIRouterResponsesWebSocketCandidates,
  type AIRouterAttemptSummary,
  type AIRouterResponsesWebSocketCandidate,
} from '../model/aiRouter.js';
import { promAIGatewayRequestCounter } from '../utils/prometheus/client.js';

const OPENAI_RESPONSES_WEBSOCKET_BETA = 'responses_websockets=2026-02-06';
const RESPONSES_WEBSOCKET_MAX_PAYLOAD = 1024 * 1024;

function memberRoom(workspaceId: string, userId: string) {
  return `member:${workspaceId}:${userId}`;
}

type ResponsesWebSocketProvider = 'openai' | 'custom';

type AIResponsesPath =
  | {
      kind: 'gateway';
      workspaceId: string;
      gatewayId: string;
      provider: ResponsesWebSocketProvider;
    }
  | {
      kind: 'router';
      workspaceId: string;
      routerId: string;
      provider: ResponsesWebSocketProvider;
    };

export function parseAIResponsesPath(url: string): AIResponsesPath | null {
  try {
    const pathname = new URL(url, 'http://localhost').pathname;
    const gatewayMatch = pathname.match(
      /^\/api\/ai\/([^/]+)\/([^/]+)\/(openai|custom)\/v1\/responses\/?$/
    );
    if (gatewayMatch) {
      return {
        kind: 'gateway',
        workspaceId: decodeURIComponent(gatewayMatch[1]),
        gatewayId: decodeURIComponent(gatewayMatch[2]),
        provider: gatewayMatch[3] as ResponsesWebSocketProvider,
      };
    }

    const routerMatch = pathname.match(
      /^\/api\/ai-router\/([^/]+)\/([^/]+)\/(openai|custom)\/v1\/responses\/?$/
    );

    return routerMatch
      ? {
          kind: 'router',
          workspaceId: decodeURIComponent(routerMatch[1]),
          routerId: decodeURIComponent(routerMatch[2]),
          provider: routerMatch[3] as ResponsesWebSocketProvider,
        }
      : null;
  } catch {
    return null;
  }
}

type ResponsesWebSocketTarget = {
  workspaceId: string;
  gatewayId: string;
  userId: string | null;
  apiKeyId?: string | null;
  apiKeyPrefix?: string | null;
  apiKeyDescription?: string | null;
  upstreamUrl: string;
  useCustomBaseUrl?: boolean;
  modelApiKey: string;
  modelProvider: ResponsesWebSocketProvider;
  modelOverride?: string | null;
  customModelStrategy?: unknown;
  customModelInputPrice?: Parameters<
    typeof finishOpenAIResponsesGatewayLog
  >[0]['customModelInputPrice'];
  customModelOutputPrice?: Parameters<
    typeof finishOpenAIResponsesGatewayLog
  >[0]['customModelOutputPrice'];
  handshakeTimeout?: number;
  router?: {
    routerId: string;
    handshakeAttempts: AIRouterAttemptSummary[];
  };
};

type ResponsesLogState = {
  log: ReturnType<typeof createAIGatewayPendingLog>;
  modelName: string;
  input: unknown;
  startedAt: number;
  ttft: number;
  outputContent: string;
};

function sendResponsesWebSocketError(socket: WebSocket, error: unknown) {
  if (socket.readyState === WebSocket.OPEN) {
    socket.send(
      JSON.stringify({
        type: 'error',
        error: {
          type: 'server_error',
          message: error instanceof Error ? error.message : String(error),
        },
      })
    );
  }
}

function resolveResponsesWebSocketUrl(
  provider: ResponsesWebSocketProvider,
  customBaseUrl: string | null | undefined,
  openAIBaseUrl: string
) {
  const url = provider === 'custom' && customBaseUrl
    ? parseAIGatewayUrl(customBaseUrl)
    : new URL(openAIBaseUrl);
  if (url.protocol === 'https:') url.protocol = 'wss:';
  else if (url.protocol === 'http:') url.protocol = 'ws:';
  else if (url.protocol !== 'wss:' && url.protocol !== 'ws:') {
    throw new Error(
      `Unsupported Responses WebSocket URL protocol: ${url.protocol}`
    );
  }

  const pathname = url.pathname.replace(/\/+$/, '');
  url.pathname = pathname.endsWith('/responses')
    ? pathname
    : `${pathname}/responses`;
  return url.toString();
}

function assertResponsesWebSocketOpen(upstream: WebSocket) {
  if (upstream.readyState !== WebSocket.OPEN) {
    throw new Error('Upstream WebSocket closed before the client upgrade');
  }
}

async function connectResponsesWebSocketUpstream(
  target: ResponsesWebSocketTarget,
  request: IncomingMessage
) {
  const connected = await new Promise<WebSocket>((resolve, reject) => {
    const upstream = new WebSocket(target.upstreamUrl, {
      ...(target.useCustomBaseUrl && {
        lookup: lookupAIGatewayAddress,
        agent: false,
        followRedirects: false,
      }),
      headers: {
        Authorization: `Bearer ${target.modelApiKey}`,
        'OpenAI-Beta': OPENAI_RESPONSES_WEBSOCKET_BETA,
        ...buildAIGatewayForwardHeaders(request),
      },
      handshakeTimeout: target.handshakeTimeout ?? 30_000,
    });
    let settled = false;

    const fail = (error: Error) => {
      if (settled) return;
      settled = true;
      upstream.terminate();
      reject(error);
    };
    upstream.once('open', () => {
      if (settled) return;
      settled = true;
      resolve(upstream);
    });
    upstream.once('error', fail);
    upstream.once('unexpected-response', (_request, response) => {
      const error = Object.assign(
        new Error(`Upstream WebSocket rejected with ${response.statusCode}`),
        { statusCode: response.statusCode }
      );
      fail(error);
    });
    upstream.once('close', (code, reason) => {
      fail(
        new Error(
          `Upstream WebSocket closed during handshake (${code}${reason.length ? `: ${reason.toString()}` : ''})`
        )
      );
    });
  });
  assertResponsesWebSocketOpen(connected);
  return connected;
}

function buildAIRouterResponsesTarget(args: {
  workspaceId: string;
  userId: string;
  apiKeyId?: string | null;
  apiKeyPrefix?: string | null;
  apiKeyDescription?: string | null;
  candidate: AIRouterResponsesWebSocketCandidate;
  openAIBaseUrl: string;
  routerId: string;
  handshakeAttempts: AIRouterAttemptSummary[];
}): ResponsesWebSocketTarget {
  const { node, modelProvider } = args.candidate;
  const gateway = node.gateway;
  const modelApiKey = gateway?.modelApiKey?.trim();
  if (!gateway || !modelApiKey) {
    throw new Error(`AI Router gateway ${node.gatewayId} has no API key`);
  }

  return {
    workspaceId: args.workspaceId,
    gatewayId: node.gatewayId,
    userId: args.userId,
    apiKeyId: args.apiKeyId ?? null,
    apiKeyPrefix: args.apiKeyPrefix ?? null,
    apiKeyDescription: args.apiKeyDescription ?? null,
    upstreamUrl: resolveResponsesWebSocketUrl(
      modelProvider,
      gateway.customModelBaseUrl,
      getBoundGatewayBaseUrl(gateway, modelProvider) ?? args.openAIBaseUrl
    ),
    useCustomBaseUrl:
      modelProvider === 'custom' && Boolean(gateway.customModelBaseUrl),
    modelApiKey,
    modelProvider,
    modelOverride:
      modelProvider === 'custom' && gateway.customModelName
        ? gateway.customModelName
        : node.modelOverride,
    customModelStrategy: gateway.customModelStrategy,
    customModelInputPrice: gateway.customModelInputPrice,
    customModelOutputPrice: gateway.customModelOutputPrice,
    handshakeTimeout: node.timeoutMs ?? undefined,
    router: {
      routerId: args.routerId,
      handshakeAttempts: args.handshakeAttempts,
    },
  };
}

function bridgeAIGatewayResponsesWebSocket(
  args: ResponsesWebSocketTarget & {
    downstream: WebSocket;
    upstream: WebSocket;
    trackFinalization: (finalization: Promise<void>) => void;
  }
) {
  let active: { responseId?: string; log?: ResponsesLogState } | undefined;
  let draining = false;

  const closeIfIdle = () => {
    if (draining && !active && args.downstream.readyState === WebSocket.OPEN) {
      args.downstream.close(1001, 'Server shutting down');
    }
  };

  const finishResponse = (result: { response?: any; error?: unknown }) => {
    const state = active?.log;
    active = undefined;
    if (!state) return;

    const finalization = state.log
      .then(async (log) => {
        const success = result.error === undefined;
        const writes = await Promise.allSettled([
          finishOpenAIResponsesGatewayLog({
            log,
            workspaceId: args.workspaceId,
            gatewayId: args.gatewayId,
            modelName: state.modelName,
            modelProvider: args.modelProvider,
            customModelStrategy: args.customModelStrategy,
            customModelInputPrice: args.customModelInputPrice,
            customModelOutputPrice: args.customModelOutputPrice,
            input: state.input,
            startedAt: state.startedAt,
            ttft: state.ttft,
            outputContent: state.outputContent,
            ...result,
          }),
          args.router
            ? createAIRouterResponsesWebSocketLog({
                workspaceId: args.workspaceId,
                routerId: args.router.routerId,
                gatewayId: args.gatewayId,
                gatewayLogId: log.id,
                handshakeAttempts: args.router.handshakeAttempts,
                success,
                error: log.requestPayload === null ? undefined : result.error,
                duration: Date.now() - state.startedAt,
              })
            : Promise.resolve(),
        ]);
        for (const write of writes) {
          if (write.status === 'rejected') throw write.reason;
        }
      })
      .catch((error) => {
        logger.error('[AI Gateway] Failed to finish Responses WebSocket log', {
          error,
        });
      });
    args.trackFinalization(finalization);
  };

  args.downstream.on('message', (data, isBinary) => {
    if (isBinary) {
      args.downstream.close(1003, 'Responses WebSocket accepts JSON text');
      return;
    }

    const message = data.toString();
    let upstreamMessage = message;
    try {
      const event = JSON.parse(message);
      if (event?.type === 'response.create') {
        if (draining) {
          sendResponsesWebSocketError(
            args.downstream,
            new Error('Server shutting down')
          );
          return;
        }
        if (active) {
          sendResponsesWebSocketError(
            args.downstream,
            new Error('A response is already in progress on this WebSocket')
          );
          return;
        }

        // Even a create outside our logging schema is forwarded to the provider.
        active = {};
        const payload = openaiResponsesRequestSchema.safeParse(event);
        if (payload.success) {
          const modelName = args.modelOverride || payload.data.model;
          upstreamMessage = JSON.stringify({
            ...event,
            model: modelName,
          });
          active.log = {
            log: createAIGatewayPendingLog({
              workspaceId: args.workspaceId,
              gatewayId: args.gatewayId,
              modelName,
              modelProvider: args.modelProvider,
              stream: true,
              requestPayload: event,
              userId: args.userId,
              apiKeyId: args.apiKeyId ?? null,
              apiKeyPrefix: args.apiKeyPrefix ?? null,
              apiKeyDescription: args.apiKeyDescription ?? null,
            }),
            modelName,
            input: payload.data.input,
            startedAt: Date.now(),
            ttft: -1,
            outputContent: '',
          };
          // A long-running response may finish well after the log insert fails.
          void active.log.log.catch(() => {});

          promAIGatewayRequestCounter.inc({
            modelProvider: args.modelProvider,
            gatewayId: args.gatewayId,
          });
        }
      }
    } catch {
      // Forward invalid JSON so OpenAI returns the canonical protocol error.
    }

    if (args.upstream.readyState === WebSocket.OPEN) {
      args.upstream.send(upstreamMessage);
    } else {
      sendResponsesWebSocketError(
        args.downstream,
        new Error('Upstream WebSocket is not connected')
      );
      args.downstream.close(1011, 'Upstream WebSocket is not connected');
    }
  });

  args.upstream.on('message', (data, isBinary) => {
    if (args.downstream.readyState === WebSocket.OPEN) {
      args.downstream.send(data, { binary: isBinary });
    }

    if (isBinary) {
      return;
    }

    try {
      const event = JSON.parse(data.toString());
      if (!active) return;
      const responseId =
        typeof event.response?.id === 'string'
          ? event.response.id
          : typeof event.response_id === 'string'
            ? event.response_id
            : undefined;
      const failed =
        event.type === 'error' ||
        event.type === 'response.failed' ||
        event.type === 'response.incomplete' ||
        (event.type === 'response.done' &&
          ['failed', 'incomplete', 'cancelled'].includes(event.response?.status));
      const terminal =
        failed ||
        event.type === 'response.done' ||
        event.type === 'response.completed';
      if (active.responseId) {
        if (responseId && responseId !== active.responseId) return;
      } else if (event.type !== 'response.created' && !terminal) {
        return;
      }
      if (responseId) active.responseId = responseId;

      const state = active.log;
      if (state) {
        if (state.ttft === -1) {
          state.ttft = Date.now() - state.startedAt;
        }
        state.outputContent += getOpenAIResponsesStreamDelta(event);
      }

      if (terminal) {
        finishResponse({
          response: event.response,
          error: failed
            ? event.response?.error ??
              event.response?.incomplete_details ??
              event.error ??
              event
            : undefined,
        });
        closeIfIdle();
      }
    } catch {
      // The frame was already forwarded byte-for-byte to the client.
    }
  });

  args.downstream.on('close', () => {
    finishResponse({ error: new Error('Client closed the Responses WebSocket') });
    if (args.upstream.readyState === WebSocket.OPEN) {
      args.upstream.close();
    } else if (args.upstream.readyState === WebSocket.CONNECTING) {
      args.upstream.terminate();
    }
  });
  args.upstream.on('close', () => {
    finishResponse({
      error: new Error('Upstream closed the Responses WebSocket'),
    });
    if (args.downstream.readyState < WebSocket.CLOSING) {
      args.downstream.close();
    }
  });
  args.upstream.on('error', (error) => {
    logger.error('[AI Gateway] Responses WebSocket upstream error', error);
    sendResponsesWebSocketError(args.downstream, error);
    finishResponse({ error });
    if (args.downstream.readyState < WebSocket.CLOSING) {
      args.downstream.close(1011, 'Upstream WebSocket error');
    }
  });
  args.downstream.on('error', (error) => {
    logger.warn('[AI Gateway] Responses WebSocket client error', error);
  });
  return () => {
    draining = true;
    closeIfIdle();
  };
}

export function initAIGatewayResponsesWebSocket(
  httpServer: HTTPServer,
  openAIBaseUrl = providerBaseUrls.openai
) {
  const wss = new WebSocketServer({
    noServer: true,
    maxPayload: RESPONSES_WEBSOCKET_MAX_PAYLOAD,
  });
  let closing: Promise<void> | undefined;
  let removalVersion = 0;
  const sessions = new Map<
    WebSocket,
    { workspaceId: string; userId: string | null; drain: () => void }
  >();
  const disconnectMember = (workspaceId: string, userId: string) => {
    removalVersion++;
    for (const [socket, session] of sessions) {
      if (session.workspaceId === workspaceId && session.userId === userId) {
        socket.terminate();
      }
    }
  };
  workspaceEventBus.on('memberRemoved', disconnectMember);
  const handshakes = new Set<Duplex>();
  const rejectUpgrade = (socket: Duplex) => {
    socket.end(
      'HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\nContent-Length: 0\r\n\r\n'
    );
  };
  const pendingFinalizations = new Set<Promise<unknown>>();
  const trackFinalization = (finalization: Promise<unknown>) => {
    pendingFinalizations.add(finalization);
    return finalization.finally(() => pendingFinalizations.delete(finalization));
  };

  httpServer.on('upgrade', async (request, socket, head) => {
    const path = parseAIResponsesPath(request.url ?? '');
    if (!path) {
      return;
    }

    if (closing) {
      rejectUpgrade(socket);
      return;
    }
    handshakes.add(socket);
    let version = removalVersion;
    let upstream: WebSocket | undefined;
    try {
      const requestApiKey = String(request.headers.authorization ?? '').replace(
        /^Bearer\s+/i,
        ''
      );
      let target: ResponsesWebSocketTarget | undefined;

      if (path.kind === 'gateway') {
        let resolved: Awaited<ReturnType<typeof resolveAIGatewayModelApiKey>>;
        try {
          resolved = await resolveAIGatewayModelApiKey({
            workspaceId: path.workspaceId,
            gatewayId: path.gatewayId,
            requestApiKey,
            provider: path.provider,
          });
        } catch (error) {
          const status =
            typeof (error as { status?: unknown })?.status === 'number'
              ? (error as { status: number }).status
              : 401;
          const statusCode = status === 403 || status === 404 ? status : 401;
          throw Object.assign(
            new Error(
              statusCode === 403
                ? 'Forbidden'
                : statusCode === 404
                  ? 'Not Found'
                  : 'Unauthorized'
            ),
            {
              statusCode,
              cause: error,
            }
          );
        }

        if (closing || socket.destroyed) return;
        let upstreamUrl: string;
        try {
          upstreamUrl = resolveResponsesWebSocketUrl(
            path.provider,
            resolved.gatewayInfo?.customModelBaseUrl,
            resolved.boundBaseUrl ?? openAIBaseUrl
          );
        } catch (error) {
          throw Object.assign(
            new Error(
              error instanceof Error
                ? error.message
                : 'Invalid upstream WebSocket URL'
            ),
            {
              statusCode: 400,
              cause: error,
            }
          );
        }

        target = {
          workspaceId: path.workspaceId,
          gatewayId: path.gatewayId,
          userId: resolved.userId,
          apiKeyId: resolved.apiKeyId,
          apiKeyPrefix: resolved.apiKeyPrefix,
          apiKeyDescription: resolved.apiKeyDescription,
          upstreamUrl,
          useCustomBaseUrl:
            path.provider === 'custom' &&
            Boolean(resolved.gatewayInfo?.customModelBaseUrl),
          modelApiKey: resolved.modelApiKey,
          modelProvider: path.provider,
          modelOverride:
            path.provider === 'custom'
              ? resolved.gatewayInfo?.customModelName
              : undefined,
          customModelStrategy: resolved.gatewayInfo?.customModelStrategy,
          customModelInputPrice: resolved.gatewayInfo?.customModelInputPrice,
          customModelOutputPrice: resolved.gatewayInfo?.customModelOutputPrice,
        };

        try {
          upstream = await connectResponsesWebSocketUpstream(target, request);
        } catch (error) {
          throw Object.assign(new Error('Upstream WebSocket unavailable'), {
            statusCode: 502,
            cause: error,
          });
        }
      } else {
        let user: Awaited<ReturnType<typeof verifyUserApiKey>>;
        try {
          user = await verifyUserApiKey(requestApiKey);
        } catch (error) {
          throw Object.assign(new Error('Unauthorized'), {
            statusCode: 401,
            cause: error,
          });
        }
        if (
          !isApiKeyWorkspaceAuthorized(path.workspaceId, user) ||
          !(await getWorkspaceUser(path.workspaceId, user.id))
        ) {
          throw Object.assign(new Error('Forbidden'), {
            statusCode: 403,
          });
        }

        const startedAt = Date.now();
        const allCandidates = await resolveAIRouterResponsesWebSocketCandidates({
          ...path,
          userId: user.id,
        });
        const candidates = allCandidates.filter((candidate) =>
          isAIGatewayUserAllowed(candidate.node.gateway, user.id)
        );
        if (allCandidates.length > 0 && candidates.length === 0) {
          throw Object.assign(new Error('Forbidden'), {
            statusCode: 403,
          });
        }
        const handshakeAttempts: AIRouterAttemptSummary[] = [];
        const skippedCoolingCandidates: Array<{
          candidate: AIRouterResponsesWebSocketCandidate;
          cooldownUntil: number;
          index: number;
        }> = [];

        const attemptWebSocketCandidate = async (
          candidate: AIRouterResponsesWebSocketCandidate,
          options: { isProbe: boolean; forcedFallback: boolean }
        ): Promise<
          | {
              status: 'connected';
              target: ResponsesWebSocketTarget;
              upstream: WebSocket;
            }
          | { status: 'continue' | 'stop' }
        > => {
          const circuitNode = {
            ...candidate.node,
            routerId: candidate.node.routerId ?? path.routerId,
          };

          try {
            const candidateTarget = buildAIRouterResponsesTarget({
              workspaceId: path.workspaceId,
              userId: user.id,
              apiKeyId: user.apiKeyId ?? null,
              apiKeyPrefix: user.apiKeyPrefix ?? null,
              apiKeyDescription: user.apiKeyDescription ?? null,
              candidate,
              openAIBaseUrl,
              routerId: path.routerId,
              handshakeAttempts,
            });
            const candidateUpstream =
              await connectResponsesWebSocketUpstream(
                candidateTarget,
                request
              );
            await recordAIRouterNodeCircuitSuccess(circuitNode);
            assertResponsesWebSocketOpen(candidateUpstream);
            return {
              status: 'connected',
              target: candidateTarget,
              upstream: candidateUpstream,
            };
          } catch (error) {
            const statusCode =
              typeof (error as any)?.statusCode === 'number'
                ? (error as any).statusCode
                : undefined;
            const errorType = statusCode === undefined ? 'network' : undefined;
            const retryable = isAIRouterRetryableFailure({
              statusCode,
              errorType,
              retryableStatusCodes: candidate.node.retryableStatusCodes,
            });
            const message = candidate.node.gateway?.zeroDataRetention
              ? undefined
              : error instanceof Error
                ? error.message
                : String(error);

            if (retryable) {
              await recordAIRouterNodeCircuitFailure(circuitNode, {
                errorMessage: message,
                isProbe: options.isProbe,
                forcedFallback: options.forcedFallback,
              });
            } else if (options.isProbe) {
              await releaseAIRouterNodeCircuitProbe(circuitNode.id);
            }

            handshakeAttempts.push({
              gatewayId: candidate.node.gatewayId,
              statusCode,
              retryable,
              errorType,
              message,
            });
            return { status: retryable ? 'continue' : 'stop' };
          }
        };

        for (let index = 0; index < candidates.length; index += 1) {
          const candidate = candidates[index];
          if (closing || socket.destroyed) return;

          const forcedFallback = Boolean(candidate.forcedFallback);
          let isProbe = false;

          if (!forcedFallback) {
            const lease = await acquireAIRouterNodeCircuitAttempt({
              ...candidate.node,
              routerId: candidate.node.routerId ?? path.routerId,
            });

            if (closing || socket.destroyed) {
              if (lease.allowed && lease.isProbe) {
                await releaseAIRouterNodeCircuitProbe(candidate.node.id);
              }
              return;
            }

            if (!lease.allowed) {
              skippedCoolingCandidates.push({
                candidate,
                cooldownUntil: lease.cooldownUntil ?? Date.now(),
                index,
              });
              continue;
            }

            isProbe = lease.isProbe;
          }

          const outcome = await attemptWebSocketCandidate(candidate, {
            isProbe,
            forcedFallback,
          });

          if (outcome.status === 'connected') {
            target = outcome.target;
            upstream = outcome.upstream;
            break;
          }

          if (outcome.status === 'stop') {
            break;
          }
        }

        if (
          !target &&
          !upstream &&
          handshakeAttempts.length === 0 &&
          skippedCoolingCandidates.length > 0
        ) {
          const fallbackCandidates = [...skippedCoolingCandidates].sort(
            (a, b) =>
              a.cooldownUntil !== b.cooldownUntil
                ? a.cooldownUntil - b.cooldownUntil
                : a.index - b.index
          );

          for (const entry of fallbackCandidates) {
            if (closing || socket.destroyed) return;
            const outcome = await attemptWebSocketCandidate(entry.candidate, {
              isProbe: false,
              forcedFallback: true,
            });
            if (outcome.status === 'connected') {
              target = outcome.target;
              upstream = outcome.upstream;
              break;
            }
            if (outcome.status === 'stop') {
              break;
            }
          }
        }

        if (!target || !upstream) {
          if (closing || socket.destroyed) return;
          const error = Object.assign(
            new Error('No AI Router gateway accepted the WebSocket handshake'),
            { statusCode: 502 }
          );
          await trackFinalization(
            createAIRouterResponsesWebSocketLog({
              workspaceId: path.workspaceId,
              routerId: path.routerId,
              handshakeAttempts,
              success: false,
              error,
              duration: Date.now() - startedAt,
            })
          );
          throw error;
        }
      }

      const { workspaceId, userId } = target;
      // A slow upstream handshake can outlive the membership used to start it.
      while (userId && version !== removalVersion) {
        version = removalVersion;
        if (!(await getWorkspaceUser(workspaceId, userId))) {
          throw Object.assign(new Error('Forbidden'), { statusCode: 403 });
        }
        assertResponsesWebSocketOpen(upstream);
      }

      if (closing || socket.destroyed) {
        upstream.terminate();
        return;
      }

      const connectedUpstream = upstream;
      wss.handleUpgrade(request, socket, head, (downstream) => {
        wss.emit('connection', downstream, request);
        const drain = bridgeAIGatewayResponsesWebSocket({
          downstream,
          upstream: connectedUpstream,
          trackFinalization,
          ...target,
        });
        sessions.set(downstream, { workspaceId, userId, drain });
        downstream.once('close', () => sessions.delete(downstream));
      });
    } catch (error) {
      upstream?.terminate();
      if (closing || socket.destroyed) return;
      logger.warn('[AI Gateway] Responses WebSocket upgrade failed', {
        error,
      });
      const statusCode =
        typeof (error as any)?.statusCode === 'number'
          ? (error as any).statusCode
          : 500;
      const statusText =
        statusCode === 400
          ? 'Bad Request'
          : statusCode === 401
            ? 'Unauthorized'
            : statusCode === 403
              ? 'Forbidden'
              : statusCode === 404
                ? 'Not Found'
                : statusCode === 502
                  ? 'Bad Gateway'
                  : 'Internal Server Error';
      socket.write(
        `HTTP/1.1 ${statusCode} ${statusText}\r\nConnection: close\r\n\r\n`
      );
      socket.destroy();
    } finally {
      handshakes.delete(socket);
    }
  });

  return {
    close: () =>
      (closing ??= (async () => {
        for (const socket of handshakes) rejectUpgrade(socket);
        for (const session of sessions.values()) session.drain();
        await new Promise<void>((resolve, reject) => {
          wss.close((error) => (error ? reject(error) : resolve()));
        });
        workspaceEventBus.off('memberRemoved', disconnectMember);
        await Promise.allSettled(pendingFinalizations);
      })()),
  };
}

interface SocketIORedisClient {
  status?: string;
  on(event: string, listener: (...args: any[]) => void): unknown;
  quit(): Promise<unknown>;
  disconnect?: () => unknown;
  duplicate?: () => SocketIORedisClient;
}

async function closeSocketIORedisClient(client: SocketIORedisClient) {
  if (
    typeof client.status === 'string' &&
    client.status !== 'ready' &&
    typeof client.disconnect === 'function'
  ) {
    client.disconnect();
    return;
  }

  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      client.quit(),
      new Promise<void>((resolve) => {
        timer = setTimeout(() => {
          client.disconnect?.();
          resolve();
        }, 3_000);
        timer.unref?.();
      }),
    ]);
  } finally {
    if (timer) {
      clearTimeout(timer);
    }
  }
}

export interface InitSocketioOptions {
  redisUrl?: string | null;
  createRedisClients?: (url: string) => {
    pubClient: SocketIORedisClient;
    subClient: SocketIORedisClient;
  };
  adapter?: Parameters<SocketIOServer['adapter']>[0];
  attachToGlobalEventBus?: boolean;
}

export interface SocketIOHandle {
  io: SocketIOServer;
  emitWorkspaceEvent: <K extends keyof SubscribeEventMap>(
    name: K,
    workspaceId: string,
    data: Parameters<SubscribeEventMap[K]>[1]
  ) => void;
  close: () => Promise<void>;
}

export function initSocketio(
  httpServer: HTTPServer,
  options: InitSocketioOptions = {}
): SocketIOHandle {
  const io = new SocketIOServer(httpServer, {
    transports: ['websocket'],
    serveClient: false,
    destroyUpgradeTimeout: 35_000,
    cors: {
      origin: '*',
      methods: ['GET', 'POST'],
    },
  });

  let pubClient: SocketIORedisClient | undefined;
  let subClient: SocketIORedisClient | undefined;
  const redisUrl =
    options.redisUrl === undefined ? env.cache.redisUrl : options.redisUrl;

  if (options.adapter) {
    io.adapter(options.adapter);
  } else if (redisUrl) {
    // Setup Redis adapter if Redis URL is configured; otherwise fall back to
    // Socket.IO's built-in in-memory adapter.
    try {
      logger.info(
        '[WebSocket] Setting up Redis adapter with URL:',
        redactUrlCredentials(redisUrl)
      );

      if (options.createRedisClients) {
        const clients = options.createRedisClients(redisUrl);
        pubClient = clients.pubClient;
        subClient = clients.subClient;
      } else {
        const client = new Redis(redisUrl);
        pubClient = client;
        subClient = client.duplicate();
      }

      // Handle Redis connection events
      pubClient.on('error', (err: Error) => {
        logger.error('[WebSocket] Redis pub client error:', err);
      });

      subClient.on('error', (err: Error) => {
        logger.error('[WebSocket] Redis sub client error:', err);
      });

      pubClient.on('connect', () => {
        logger.info('[WebSocket] Redis pub client connected');
      });

      subClient.on('connect', () => {
        logger.info('[WebSocket] Redis sub client connected');
      });

      pubClient.on('close', () => {
        logger.warn('[WebSocket] Redis pub client disconnected');
      });

      subClient.on('close', () => {
        logger.warn('[WebSocket] Redis sub client disconnected');
      });

      io.adapter(createAdapter(pubClient as any, subClient as any));
      logger.info('[WebSocket] Redis adapter configured successfully');
    } catch (error) {
      logger.error('[WebSocket] Failed to setup Redis adapter:', error);
      logger.warn('[WebSocket] Falling back to in-memory adapter');
      const failedClients = [pubClient, subClient].filter(
        (client): client is SocketIORedisClient => Boolean(client)
      );
      pubClient = undefined;
      subClient = undefined;
      void Promise.allSettled(
        failedClients.map((client) => closeSocketIORedisClient(client))
      );
    }
  } else {
    logger.info('[WebSocket] No Redis URL configured, using in-memory adapter');
  }

  let removalVersion = 0;
  io.use(async (socket, next) => {
    // Auth
    try {
      const workspaceId = socket.handshake.auth?.['workspaceId'];
      if (typeof workspaceId !== 'string' || !isCuid(workspaceId)) {
        throw new Error('Invalid workspaceId');
      }

      const token = socket.handshake.auth?.['token'];
      let user: UserAuthPayload;

      if (token !== undefined && token !== null && token !== '') {
        if (typeof token !== 'string') {
          throw new Error('Invalid token');
        }

        if (token.startsWith('sk_')) {
          // auth with api key
          const _user = await verifyUserApiKey(token);
          const apiKeyScope = {
            apiKeyRole: _user.apiKeyRole ?? null,
            apiKeyWorkspaceId: _user.apiKeyWorkspaceId ?? null,
          };

          user = {
            id: _user.id,
            username: _user.username,
            role: resolveEffectiveSystemRole(_user.role, apiKeyScope),
            ...apiKeyScope,
          };
        } else {
          user = jwtVerify(token);
          logger.info(
            '[WebSocket] Authenticated via JWT:',
            user.id,
            user.username
          );
        }
      } else {
        const session = await getAuthSession(
          socket.request,
          socket.handshake.secure
        );
        if (!session) {
          throw new Error('Can not get user info.');
        }

        user = {
          id: session.user.id,
          username: session.user.name,
          role: session.user.role,
        };
        logger.info(
          '[WebSocket] Authenticated via Session:',
          user.id,
          user.username
        );
      }

      if (!user.id || !isApiKeyWorkspaceAuthorized(workspaceId, user)) {
        throw new Error('Forbidden');
      }
      let version: number;
      do {
        version = removalVersion;
        if (!(await getWorkspaceUser(workspaceId, user.id))) {
          throw new Error('Forbidden');
        }
      } while (version !== removalVersion);

      socket.data.user = user;
      socket.data.token = token;
      socket.data.workspaceId = workspaceId;

      next();
    } catch (err: any) {
      logger.error('[Socket] Authenticated throw error:', err);
      next(err);
    }
  });

  io.on('connection', (socket) => {
    if (!socket.data.user) {
      return;
    }
    socket.join(memberRoom(socket.data.workspaceId, socket.data.user.id));

    socket.onAny((eventName, eventData, callback) => {
      socketEventBus.emit(eventName, eventData, socket, callback);
    });

    socket.on('disconnect', () => {
      cleanupSocketSubscriptions(socket);
    });
  });

  const disconnectMember = (
    workspaceId: string,
    userId: string,
    source?: 'remote'
  ) => {
    if (source !== 'remote' && options.attachToGlobalEventBus === false) return;
    removalVersion++;
    io.local.in(memberRoom(workspaceId, userId)).disconnectSockets(true);
    if (pubClient && source !== 'remote') {
      io.serverSideEmit('workspaceMemberRemoved', workspaceId, userId);
    }
  };
  io.on('workspaceMemberRemoved', (workspaceId: string, userId: string) => {
    workspaceEventBus.emit('memberRemoved', workspaceId, userId, 'remote');
  });
  workspaceEventBus.on('memberRemoved', disconnectMember);

  const unbindEventBus =
    options.attachToGlobalEventBus === false
      ? () => {}
      : bindSubscribeEventBusToSocketIO(io);

  let closing: Promise<void> | undefined;

  return {
    io,
    emitWorkspaceEvent: (name, workspaceId, data) => {
      emitSubscribeEventToSocketIO(io, name, workspaceId, data);
    },
    close: () =>
      (closing ??= (async () => {
        unbindEventBus();
        workspaceEventBus.off('memberRemoved', disconnectMember);
        await io.close();
        const clients = [pubClient, subClient].filter(
          (client): client is SocketIORedisClient => Boolean(client)
        );
        pubClient = undefined;
        subClient = undefined;
        const results = await Promise.allSettled(
          clients.map((client) => closeSocketIORedisClient(client))
        );
        for (const result of results) {
          if (result.status === 'rejected') {
            logger.error(
              '[WebSocket] Failed to close Redis adapter client:',
              result.reason
            );
          }
        }
      })()),
  };
}
