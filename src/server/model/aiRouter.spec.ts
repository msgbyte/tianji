import { AIGatewayLogsStatus, AIRouterLogsStatus } from '@prisma/client';
import { EventEmitter } from 'node:events';
import OpenAI from 'openai';
import { afterEach, describe, expect, test, vi } from 'vitest';
import {
  AIGatewayAuthError,
  AI_GATEWAY_STREAM_HEARTBEAT,
} from './aiGateway.js';
import * as quotaAlert from './aiGateway/quotaAlert.js';
import { AIRouterLogsModelSchema } from '../prisma/zod/index.js';
import {
  AI_ROUTER_GATEWAY_ID_HEADER,
  AI_ROUTER_LOG_ID_HEADER,
  AI_ROUTER_METADATA_REQUEST_HEADER,
  AI_ROUTER_PROTOCOLS,
  AIRouterCircuitBreaker,
  applyAIRouterModelOverride,
  buildAIRouterAnthropicMessagesHandler,
  buildAIRouterOpenAIChatHandler,
  buildAIRouterOpenAIModelsHandler,
  buildAIRouterOpenAIResponsesHandler,
  buildBufferedAIGatewayAttemptResult,
  createAIRouterResponsesWebSocketLog,
  createAIRouterAttemptRequest,
  getAIRouterNodeCircuitStatuses,
  getAIRouterProtocolForPath,
  inspectAIRouterBufferedResponseContent,
  isAIGatewayEligibleForAIRouter,
  isAIRouterMetadataEnabled,
  isAIRouterNodeEligibleForProtocol,
  isAIRouterRetryableFailure,
  resetAIRouterCircuitBreaker,
  resolveAIRouterGatewayHandlerConfig,
  resolveAIRouterResponsesWebSocketCandidates,
  runAIRouterAttempts,
  runAIRouterModelsDiscovery,
  selectAIRouterTierAttemptNodes,
  selectEligibleAIRouterNodes,
} from './aiRouter.js';
import { aiRouterRouter } from '../router/aiRouter.js';
import { prisma } from './_client.js';
import { buildCursorResponseSchema } from '../utils/schema.js';

afterEach(async () => {
  await resetAIRouterCircuitBreaker();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

test('excludes nodes that would send a stored provider key to another destination', () => {
  const gateway = {
    modelApiKey: 'fixture-key',
    providerConnection: { provider: 'deepseek' },
  };
  const node = { gateway, enabled: true, order: 0 };
  expect(
    isAIRouterNodeEligibleForProtocol(
      { ...node, provider: 'openai' },
      'openai-chat'
    )
  ).toBe(false);
  expect(
    isAIRouterNodeEligibleForProtocol(
      { ...node, provider: 'deepseek' },
      'openai-chat'
    )
  ).toBe(true);
});

describe('AI Router protocol helpers', () => {
  test('exports stable protocol identifiers', () => {
    expect(AI_ROUTER_PROTOCOLS).toEqual({
      OPENAI_CHAT: 'openai-chat',
      OPENAI_RESPONSES: 'openai-responses',
      ANTHROPIC_MESSAGES: 'anthropic-messages',
    });
  });

  test('maps supported runtime paths to protocols', () => {
    expect(getAIRouterProtocolForPath('openai', 'chat/completions')).toBe(
      AI_ROUTER_PROTOCOLS.OPENAI_CHAT
    );
    expect(getAIRouterProtocolForPath('deepseek', 'chat/completions')).toBe(
      AI_ROUTER_PROTOCOLS.OPENAI_CHAT
    );
    expect(getAIRouterProtocolForPath('anthropic', 'chat/completions')).toBe(
      AI_ROUTER_PROTOCOLS.OPENAI_CHAT
    );
    expect(getAIRouterProtocolForPath('openrouter', 'chat/completions')).toBe(
      AI_ROUTER_PROTOCOLS.OPENAI_CHAT
    );
    expect(getAIRouterProtocolForPath('openai', 'responses')).toBe(
      AI_ROUTER_PROTOCOLS.OPENAI_RESPONSES
    );
    expect(getAIRouterProtocolForPath('anthropic', 'messages')).toBe(
      AI_ROUTER_PROTOCOLS.ANTHROPIC_MESSAGES
    );
    expect(getAIRouterProtocolForPath('openrouter', 'messages')).toBe(
      AI_ROUTER_PROTOCOLS.ANTHROPIC_MESSAGES
    );
  });

  test('maps custom runtime paths to all supported protocols', () => {
    expect(getAIRouterProtocolForPath('custom', 'chat/completions')).toBe(
      AI_ROUTER_PROTOCOLS.OPENAI_CHAT
    );
    expect(getAIRouterProtocolForPath('custom', 'responses')).toBe(
      AI_ROUTER_PROTOCOLS.OPENAI_RESPONSES
    );
    expect(getAIRouterProtocolForPath('custom', 'messages')).toBe(
      AI_ROUTER_PROTOCOLS.ANTHROPIC_MESSAGES
    );
  });

  test('returns null for unsupported endpoint combinations', () => {
    expect(getAIRouterProtocolForPath('deepseek', 'responses')).toBeNull();
    expect(getAIRouterProtocolForPath('openai', 'messages')).toBeNull();
    expect(getAIRouterProtocolForPath('deepseek', 'messages')).toBeNull();
    expect(getAIRouterProtocolForPath('anthropic', 'responses')).toBeNull();
  });
});

describe('AI Router model override helpers', () => {
  test('applies model override without mutating original payload', () => {
    const messages = [{ role: 'user', content: 'hello' }];
    const payload = { model: 'gpt-4o-mini', messages };

    const next = applyAIRouterModelOverride(payload, 'deepseek-chat');

    expect(next).toEqual({
      model: 'deepseek-chat',
      messages,
    });
    expect(next).not.toBe(payload);
    expect(next.messages).toBe(messages);
    expect(payload).toEqual({
      model: 'gpt-4o-mini',
      messages,
    });
  });

  test('returns a shallow copy when model override is empty or null', () => {
    const payload = { model: 'gpt-4o-mini', input: 'hello' };

    const emptyOverride = applyAIRouterModelOverride(payload, '');
    const nullOverride = applyAIRouterModelOverride(payload, null);

    expect(emptyOverride).toEqual(payload);
    expect(emptyOverride).not.toBe(payload);
    expect(nullOverride).toEqual(payload);
    expect(nullOverride).not.toBe(payload);
  });
});

describe('AI Router eligibility helpers', () => {
  test('selects enabled nodes by node provider without gateway router metadata', () => {
    const nodes = selectEligibleAIRouterNodes(
      [
        {
          id: 'openai-route',
          enabled: true,
          order: 2,
          provider: 'openai',
          gateway: {
            id: 'gw-openai',
            modelApiKey: 'sk-openai',
          },
        },
        {
          id: 'openrouter-route',
          enabled: true,
          order: 3,
          provider: 'openrouter',
          gateway: {
            id: 'gw-openrouter',
            modelApiKey: 'sk-openrouter',
          },
        },
        {
          id: 'messages-only-route',
          enabled: true,
          order: 1,
          provider: 'anthropic',
          gateway: {
            id: 'gw-anthropic',
            modelApiKey: 'sk-anthropic',
          },
        },
        {
          id: 'custom-route',
          enabled: true,
          order: 0,
          provider: 'custom',
          gateway: {
            id: 'gw-custom',
            modelApiKey: 'sk-custom',
          },
        },
      ],
      AI_ROUTER_PROTOCOLS.OPENAI_RESPONSES
    );

    expect(nodes.map((node) => node.id)).toEqual([
      'custom-route',
      'openai-route',
    ]);
  });

  test('selects enabled nodes by gateway protocol capability without node protocol lanes', () => {
    const nodes = selectEligibleAIRouterNodes(
      [
        {
          id: 'second',
          enabled: true,
          order: 20,
          gateway: {
            id: 'gw-second',
            modelApiKey: 'sk-second',
            modelProvider: 'openai',
            modelProtocols: ['openai-chat'],
          },
        },
        {
          id: 'anthropic-only',
          enabled: true,
          order: 5,
          gateway: {
            id: 'gw-anthropic-only',
            modelApiKey: 'sk-anthropic',
            modelProvider: 'anthropic',
            modelProtocols: ['anthropic-messages'],
          },
        },
        {
          id: 'first',
          enabled: true,
          order: 10,
          gateway: {
            id: 'gw-first',
            modelApiKey: 'sk-first',
            modelProvider: 'custom',
            modelProtocols: ['openai-chat', 'anthropic-messages'],
          },
        },
      ],
      'openai-chat'
    );

    expect(nodes.map((node) => node.id)).toEqual(['first', 'second']);
  });

  test('keeps only enabled nodes whose gateway can serve the protocol sorted by order', () => {
    const nodes = selectEligibleAIRouterNodes(
      [
        {
          id: 'second',
          enabled: true,
          protocol: 'openai-chat',
          order: 20,
          gateway: {
            id: 'gw-second',
            modelApiKey: 'sk-second',
            modelProvider: 'openai',
            modelProtocols: ['openai-chat'],
          },
        },
        {
          id: 'disabled',
          enabled: false,
          protocol: 'openai-chat',
          order: 1,
          gateway: {
            id: 'gw-disabled',
            modelApiKey: 'sk-disabled',
            modelProvider: 'openai',
            modelProtocols: ['openai-chat'],
          },
        },
        {
          id: 'missing-gateway',
          enabled: true,
          protocol: 'openai-chat',
          order: 2,
          gateway: null,
        },
        {
          id: 'missing-api-key',
          enabled: true,
          protocol: 'openai-chat',
          order: 3,
          gateway: {
            id: 'gw-no-key',
            modelApiKey: null,
            modelProvider: 'openai',
            modelProtocols: ['openai-chat'],
          },
        },
        {
          id: 'missing-provider',
          enabled: true,
          protocol: 'openai-chat',
          order: 4,
          gateway: {
            id: 'gw-no-provider',
            modelApiKey: 'sk-no-provider',
            modelProvider: null,
            modelProtocols: ['openai-chat'],
          },
        },
        {
          id: 'node-protocol-mismatch',
          enabled: true,
          protocol: 'anthropic-messages',
          order: 5,
          gateway: {
            id: 'gw-node-mismatch',
            modelApiKey: 'sk-node-mismatch',
            modelProvider: 'anthropic',
            modelProtocols: ['anthropic-messages'],
          },
        },
        {
          id: 'gateway-protocol-mismatch',
          enabled: true,
          protocol: 'openai-chat',
          order: 6,
          gateway: {
            id: 'gw-protocol-mismatch',
            modelApiKey: 'sk-protocol-mismatch',
            modelProvider: 'openai',
            modelProtocols: ['anthropic-messages'],
          },
        },
        {
          id: 'blank-api-key',
          enabled: true,
          protocol: 'openai-chat',
          order: 7,
          gateway: {
            id: 'gw-blank-key',
            modelApiKey: '   ',
            modelProvider: 'openai',
            modelProtocols: ['openai-chat'],
          },
        },
        {
          id: 'blank-provider',
          enabled: true,
          protocol: 'openai-chat',
          order: 8,
          gateway: {
            id: 'gw-blank-provider',
            modelApiKey: 'sk-blank-provider',
            modelProvider: '   ',
            modelProtocols: ['openai-chat'],
          },
        },
        {
          id: 'first',
          enabled: true,
          protocol: 'openai-chat',
          order: 10,
          gateway: {
            id: 'gw-first',
            modelApiKey: 'sk-first',
            modelProvider: 'custom',
            modelProtocols: ['openai-chat', 'anthropic-messages'],
          },
        },
      ],
      'openai-chat'
    );

    expect(nodes.map((node) => node.id)).toEqual(['first', 'second']);
  });

  test('orders eligible tier nodes by weighted random without replacement', () => {
    const nodes = selectAIRouterTierAttemptNodes(
      [
        {
          id: 'small',
          enabled: true,
          order: 0,
          weight: 1,
          gateway: {
            id: 'gw-small',
            modelApiKey: 'sk-small',
            modelProvider: 'openai',
            modelProtocols: ['openai-chat'],
          },
        },
        {
          id: 'large',
          enabled: true,
          order: 1,
          weight: 9,
          gateway: {
            id: 'gw-large',
            modelApiKey: 'sk-large',
            modelProvider: 'openai',
            modelProtocols: ['openai-chat'],
          },
        },
        {
          id: 'incompatible',
          enabled: true,
          order: 2,
          weight: 100,
          gateway: {
            id: 'gw-incompatible',
            modelApiKey: 'sk-incompatible',
            modelProvider: 'anthropic',
            modelProtocols: ['anthropic-messages'],
          },
        },
      ],
      AI_ROUTER_PROTOCOLS.OPENAI_CHAT,
      () => 0.5
    );

    expect(nodes.map((node) => node.id)).toEqual(['large', 'small']);
  });
});

describe('AI Router Responses WebSocket helpers', () => {
  test('orders eligible candidates by tier and filters unsupported providers', async () => {
    vi.spyOn(prisma.aIRouter, 'findFirst').mockResolvedValue({
      id: 'router_1',
      tiers: [
        {
          id: 'tier_2',
          order: 2,
          nodes: [
            {
              id: 'node_custom',
              gatewayId: 'gateway_custom',
              enabled: true,
              order: 1,
              provider: 'custom',
              weight: 1,
              gateway: { id: 'gateway_custom', modelApiKey: 'custom-key' },
            },
          ],
        },
        {
          id: 'tier_1',
          order: 1,
          nodes: [
            {
              id: 'node_anthropic',
              gatewayId: 'gateway_anthropic',
              enabled: true,
              order: 1,
              provider: 'anthropic',
              weight: 1,
              gateway: {
                id: 'gateway_anthropic',
                modelApiKey: 'anthropic-key',
              },
            },
            {
              id: 'node_openai',
              gatewayId: 'gateway_openai',
              enabled: true,
              order: 2,
              provider: 'openai',
              weight: 1,
              gateway: { id: 'gateway_openai', modelApiKey: 'openai-key' },
            },
          ],
        },
      ],
    } as any);

    const candidates = await resolveAIRouterResponsesWebSocketCandidates({
      workspaceId: 'workspace_1',
      routerId: 'router_1',
      random: () => 0,
    });

    expect(candidates.map(({ node }) => node.gatewayId)).toEqual([
      'gateway_openai',
      'gateway_custom',
    ]);
  });

  test('writes a partial router log linked to the selected gateway log', async () => {
    const create = vi
      .spyOn(prisma.aIRouterLogs, 'create')
      .mockResolvedValue({ id: 'router_log_1' } as any);

    await createAIRouterResponsesWebSocketLog({
      workspaceId: 'workspace_1',
      routerId: 'router_1',
      gatewayId: 'gateway_2',
      gatewayLogId: 'gateway_log_2',
      handshakeAttempts: [
        {
          gatewayId: 'gateway_1',
          retryable: true,
          errorType: 'network',
          message: 'connection refused',
        },
      ],
      success: false,
      error: new Error('upstream closed'),
      duration: 12.4,
    });

    expect(create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        status: AIRouterLogsStatus.Partial,
        finalGatewayId: 'gateway_2',
        finalGatewayLogId: 'gateway_log_2',
        attemptGatewayIds: ['gateway_1', 'gateway_2'],
        attemptGatewayLogIds: ['gateway_log_2'],
        attemptCount: 2,
        duration: 12,
      }),
    });
  });

  test('writes a failed router log when every WebSocket handshake fails', async () => {
    const create = vi
      .spyOn(prisma.aIRouterLogs, 'create')
      .mockResolvedValue({ id: 'router_log_1' } as any);
    const handshakeAttempts = [
      {
        gatewayId: 'gateway_1',
        statusCode: 418,
        retryable: true,
        message: 'teapot',
      },
      {
        gatewayId: 'gateway_2',
        statusCode: 503,
        retryable: true,
        message: 'unavailable',
      },
    ];

    await createAIRouterResponsesWebSocketLog({
      workspaceId: 'workspace_1',
      routerId: 'router_1',
      handshakeAttempts,
      success: false,
      error: new Error('all handshakes failed'),
      duration: 8.7,
    });

    expect(create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        status: AIRouterLogsStatus.Failed,
        finalGatewayId: 'gateway_2',
        attemptGatewayIds: ['gateway_1', 'gateway_2'],
        attemptGatewayLogIds: [],
        attemptCount: 2,
        duration: 9,
      }),
    });
  });
});

describe('AI Router gateway eligibility helpers', () => {
  test('accepts a gateway with credentials', () => {
    expect(
      isAIGatewayEligibleForAIRouter({
        modelApiKey: 'sk-test',
      })
    ).toBe(true);
  });

  test.each([null, '', '   '])(
    'rejects gateway when modelApiKey is %s',
    (modelApiKey) => {
      expect(
        isAIGatewayEligibleForAIRouter({
          modelApiKey,
        })
      ).toBe(false);
    }
  );
});

describe('AI Router node provider eligibility helpers', () => {
  test.each([null, '', '   '])(
    'rejects node when provider is %s',
    (provider) => {
      expect(
        isAIRouterNodeEligibleForProtocol(
          {
            enabled: true,
            order: 0,
            provider,
            gateway: {
              modelApiKey: 'sk-test',
            },
          },
          AI_ROUTER_PROTOCOLS.OPENAI_CHAT
        )
      ).toBe(false);
    }
  );

  test('checks node provider compatibility separately from gateway credentials', () => {
    expect(
      isAIRouterNodeEligibleForProtocol(
        {
          enabled: true,
          order: 0,
          provider: 'openai',
          gateway: {
            modelApiKey: 'sk-test',
          },
        },
        AI_ROUTER_PROTOCOLS.OPENAI_RESPONSES
      )
    ).toBe(true);

    expect(
      isAIRouterNodeEligibleForProtocol(
        {
          enabled: true,
          order: 0,
          provider: 'openrouter',
          gateway: {
            modelApiKey: 'sk-test',
          },
        },
        AI_ROUTER_PROTOCOLS.OPENAI_RESPONSES
      )
    ).toBe(false);

    expect(
      isAIRouterNodeEligibleForProtocol(
        {
          enabled: true,
          order: 0,
          provider: 'openai',
          gateway: {
            modelApiKey: 'sk-test',
          },
        },
        'unknown-protocol'
      )
    ).toBe(false);
  });

  test('rejects disabled nodes and nodes without gateway credentials', () => {
    expect(
      isAIRouterNodeEligibleForProtocol(
        {
          enabled: false,
          order: 0,
          provider: 'openai',
          gateway: {
            modelApiKey: 'sk-test',
          },
        },
        AI_ROUTER_PROTOCOLS.OPENAI_CHAT
      )
    ).toBe(false);

    expect(
      isAIRouterNodeEligibleForProtocol(
        {
          enabled: true,
          order: 0,
          provider: 'openai',
          gateway: {
            modelApiKey: null,
          },
        },
        AI_ROUTER_PROTOCOLS.OPENAI_CHAT
      )
    ).toBe(false);

    expect(
      isAIRouterNodeEligibleForProtocol(
        {
          enabled: true,
          order: 0,
          provider: 'openai',
          gateway: null,
        },
        AI_ROUTER_PROTOCOLS.OPENAI_CHAT
      )
    ).toBe(false);
  });
});

describe('AI Router legacy gateway metadata compatibility', () => {
  test('can read provider and protocol from older gateway-backed nodes', () => {
    expect(
      isAIRouterNodeEligibleForProtocol(
        {
          enabled: true,
          order: 0,
          gateway: {
            modelApiKey: 'sk-test',
            modelProvider: 'openai',
            modelProtocols: [AI_ROUTER_PROTOCOLS.OPENAI_CHAT],
          },
        } as any,
        AI_ROUTER_PROTOCOLS.OPENAI_CHAT
      )
    ).toBe(true);

    expect(
      isAIRouterNodeEligibleForProtocol(
        {
          enabled: true,
          order: 0,
          gateway: {
            modelApiKey: 'sk-test',
            modelProvider: 'openai',
            modelProtocols: [AI_ROUTER_PROTOCOLS.ANTHROPIC_MESSAGES],
          },
        } as any,
        AI_ROUTER_PROTOCOLS.OPENAI_CHAT
      )
    ).toBe(false);
  });
});

describe('AI Router retry helpers', () => {
  test('treats default transient failures as retryable', () => {
    expect(isAIRouterRetryableFailure({ statusCode: 429 })).toBe(true);
    expect(isAIRouterRetryableFailure({ statusCode: 500 })).toBe(true);
    expect(isAIRouterRetryableFailure({ statusCode: 502 })).toBe(true);
    expect(isAIRouterRetryableFailure({ statusCode: 503 })).toBe(true);
    expect(isAIRouterRetryableFailure({ statusCode: 504 })).toBe(true);
    expect(isAIRouterRetryableFailure({ statusCode: 529 })).toBe(true);
    expect(isAIRouterRetryableFailure({ errorType: 'network' })).toBe(true);
    expect(isAIRouterRetryableFailure({ errorType: 'timeout' })).toBe(true);
  });

  test('does not retry default client and auth failures', () => {
    expect(isAIRouterRetryableFailure({ statusCode: 400 })).toBe(false);
    expect(isAIRouterRetryableFailure({ statusCode: 401 })).toBe(false);
    expect(isAIRouterRetryableFailure({ statusCode: 403 })).toBe(false);
    expect(isAIRouterRetryableFailure({ statusCode: 404 })).toBe(false);
    expect(isAIRouterRetryableFailure({ statusCode: 422 })).toBe(false);
  });

  test('adds node-specific retryable status codes without removing defaults', () => {
    expect(
      isAIRouterRetryableFailure({
        statusCode: 418,
        retryableStatusCodes: [418],
      })
    ).toBe(true);
    expect(
      isAIRouterRetryableFailure({
        statusCode: 503,
        retryableStatusCodes: [418],
      })
    ).toBe(true);
  });
});

describe('AI Router buffered attempt mapping', () => {
  test.each(Object.values(AI_ROUTER_PROTOCOLS))(
    'ignores heartbeat-only output for %s failures and opted-in empty results',
    (protocol) => {
      const response = {
        statusCode: 200,
        headers: { 'content-type': 'text/event-stream' },
        chunks: [Buffer.from('\n\n'), Buffer.from('\n\n')],
        wroteBody: true,
        bodyStartedBeforeFailure: false,
        ended: true,
      };
      const args = { protocol, gatewayId: 'gw1', response };
      expect(
        buildBufferedAIGatewayAttemptResult({ ...args, failOnEmptyContent: true })
      ).toMatchObject({
        ok: false,
        committed: false,
        failure: { errorType: 'empty_content' },
      });
      expect(
        buildBufferedAIGatewayAttemptResult({
          ...args,
          failOnEmptyContent: false,
        })
      ).toMatchObject({ ok: true });
      expect(
        buildBufferedAIGatewayAttemptResult({
          ...args,
          response: { ...response, ended: false },
          error: new Error('upstream disconnected'),
        })
      ).toMatchObject({ ok: false, committed: false });
      expect(
        buildBufferedAIGatewayAttemptResult({
          ...args,
          failOnEmptyContent: false,
          response: { ...response, ended: false },
        })
      ).toMatchObject({ ok: false, committed: false, statusCode: 500 });
    }
  );

  test.each([
    [
      AI_ROUTER_PROTOCOLS.OPENAI_CHAT,
      {
        choices: [
          {
            delta: {
              tool_calls: [
                {
                  id: 'call_1',
                  type: 'function',
                  function: { name: 'weather', arguments: '{"city":"Madrid"}' },
                },
              ],
            },
          },
        ],
      },
    ],
    [
      AI_ROUTER_PROTOCOLS.OPENAI_RESPONSES,
      {
        type: 'response.output_item.added',
        item: {
          type: 'function_call',
          name: 'weather',
          arguments: '{"city":"Madrid"}',
        },
      },
    ],
    [
      AI_ROUTER_PROTOCOLS.ANTHROPIC_MESSAGES,
      {
        type: 'content_block_start',
        content_block: {
          type: 'tool_use',
          id: 'call_1',
          name: 'weather',
          input: { city: 'Madrid' },
        },
      },
    ],
  ] as const)(
    'preserves %s tool-only results with surrounding heartbeats',
    (protocol, event) => {
      const response = {
        statusCode: 200,
        headers: { 'content-type': 'text/event-stream' },
        chunks: [Buffer.from(`data: ${JSON.stringify(event)}\n\n`)],
        wroteBody: true,
        bodyStartedBeforeFailure: false,
        ended: true,
      };
      const withHeartbeat = {
        ...response,
        chunks: [Buffer.from('\n\n'), ...response.chunks, Buffer.from('\n\n')],
      };
      expect(
        inspectAIRouterBufferedResponseContent(protocol, withHeartbeat)
      ).toEqual(inspectAIRouterBufferedResponseContent(protocol, response));
      expect(
        buildBufferedAIGatewayAttemptResult({
          protocol,
          failOnEmptyContent: true,
          gatewayId: 'gw1',
          response: withHeartbeat,
        })
      ).toMatchObject({ ok: true, committed: true });
    }
  );

  test('converts opted-in empty content into an uncommitted retryable failure', () => {
    const result = buildBufferedAIGatewayAttemptResult({
      protocol: AI_ROUTER_PROTOCOLS.OPENAI_CHAT,
      failOnEmptyContent: true,
      gatewayId: 'gw-empty',
      logId: 'log-empty',
      response: {
        statusCode: 200,
        headers: {
          'content-type': 'application/json',
        },
        chunks: [Buffer.from('{"choices":[{"message":{"content":""}}]}')],
        jsonBody: {
          choices: [{ message: { role: 'assistant', content: '' } }],
        },
        wroteBody: true,
        bodyStartedBeforeFailure: false,
        ended: true,
      },
    });

    expect(result).toMatchObject({
      ok: false,
      committed: false,
      gatewayId: 'gw-empty',
      logId: 'log-empty',
      statusCode: 502,
      failure: {
        message: 'AI Router gateway returned empty content',
        errorType: 'empty_content',
      },
    });
  });

  test('allows empty content when failOnEmptyContent is disabled', () => {
    const result = buildBufferedAIGatewayAttemptResult({
      protocol: AI_ROUTER_PROTOCOLS.OPENAI_CHAT,
      failOnEmptyContent: false,
      gatewayId: 'gw-empty',
      response: {
        statusCode: 200,
        headers: {
          'content-type': 'application/json',
        },
        chunks: [Buffer.from('{"choices":[{"message":{"content":""}}]}')],
        jsonBody: {
          choices: [{ message: { role: 'assistant', content: '' } }],
        },
        wroteBody: true,
        bodyStartedBeforeFailure: false,
        ended: true,
      },
    });

    expect(result).toMatchObject({
      ok: true,
      committed: true,
      gatewayId: 'gw-empty',
      statusCode: 200,
    });
  });

  test('converts buffered stream error payload into an uncommitted retryable failure', () => {
    const result = buildBufferedAIGatewayAttemptResult({
      protocol: AI_ROUTER_PROTOCOLS.OPENAI_CHAT,
      failOnEmptyContent: true,
      gatewayId: 'gw-stream-error',
      logId: 'log-stream-error',
      response: {
        statusCode: 200,
        headers: {
          'content-type': 'text/event-stream',
        },
        chunks: [
          Buffer.from(AI_GATEWAY_STREAM_HEARTBEAT),
          Buffer.from(
            'data: {"error":{"message":"LLM returned empty response from stream","type":"server_error"}}\n\n'
          ),
          Buffer.from('data: [DONE]\n\n'),
        ],
        wroteBody: true,
        bodyStartedBeforeFailure: false,
        ended: true,
      },
    });

    expect(result).toMatchObject({
      ok: false,
      committed: false,
      gatewayId: 'gw-stream-error',
      logId: 'log-stream-error',
      statusCode: 502,
      failure: {
        message: 'LLM returned empty response from stream',
        errorType: 'upstream',
      },
    });
  });

  test('detects empty OpenAI chat content while allowing tool calls', () => {
    expect(
      inspectAIRouterBufferedResponseContent(
        AI_ROUTER_PROTOCOLS.OPENAI_CHAT,
        {
          statusCode: 200,
          headers: { 'content-type': 'application/json' },
          chunks: [],
          jsonBody: {
            choices: [{ message: { role: 'assistant', content: '   ' } }],
          },
          wroteBody: true,
          bodyStartedBeforeFailure: false,
          ended: true,
        }
      )
    ).toEqual({ parsed: true, empty: true, hasToolWork: false, text: '' });

    expect(
      inspectAIRouterBufferedResponseContent(
        AI_ROUTER_PROTOCOLS.OPENAI_CHAT,
        {
          statusCode: 200,
          headers: { 'content-type': 'application/json' },
          chunks: [],
          jsonBody: {
            choices: [
              {
                message: {
                  role: 'assistant',
                  content: '',
                  tool_calls: [{ id: 'call_1', type: 'function' }],
                },
              },
            ],
          },
          wroteBody: true,
          bodyStartedBeforeFailure: false,
          ended: true,
        }
      )
    ).toEqual({ parsed: true, empty: false, hasToolWork: true, text: '' });
  });

  test('does not treat empty OpenAI chat tool call arrays as tool work', () => {
    expect(
      inspectAIRouterBufferedResponseContent(
        AI_ROUTER_PROTOCOLS.OPENAI_CHAT,
        {
          statusCode: 200,
          headers: { 'content-type': 'application/json' },
          chunks: [],
          jsonBody: {
            choices: [
              {
                message: {
                  role: 'assistant',
                  content: '',
                  tool_calls: [],
                },
              },
            ],
          },
          wroteBody: true,
          bodyStartedBeforeFailure: false,
          ended: true,
        }
      )
    ).toEqual({ parsed: true, empty: true, hasToolWork: false, text: '' });

    expect(
      inspectAIRouterBufferedResponseContent(
        AI_ROUTER_PROTOCOLS.OPENAI_CHAT,
        {
          statusCode: 200,
          headers: { 'content-type': 'text/event-stream' },
          chunks: [
            Buffer.from(
              'data: {"choices":[{"delta":{"content":"","tool_calls":[]}}]}\n\n'
            ),
          ],
          wroteBody: true,
          bodyStartedBeforeFailure: false,
          ended: true,
        }
      )
    ).toEqual({ parsed: true, empty: true, hasToolWork: false, text: '' });
  });

  test('detects empty OpenAI responses and Anthropic message content', () => {
    expect(
      inspectAIRouterBufferedResponseContent(
        AI_ROUTER_PROTOCOLS.OPENAI_RESPONSES,
        {
          statusCode: 200,
          headers: { 'content-type': 'application/json' },
          chunks: [],
          jsonBody: {
            output_text: '',
            output: [
              {
                type: 'message',
                content: [{ type: 'output_text', text: '' }],
              },
            ],
          },
          wroteBody: true,
          bodyStartedBeforeFailure: false,
          ended: true,
        }
      )
    ).toMatchObject({ parsed: true, empty: true });

    expect(
      inspectAIRouterBufferedResponseContent(
        AI_ROUTER_PROTOCOLS.ANTHROPIC_MESSAGES,
        {
          statusCode: 200,
          headers: { 'content-type': 'application/json' },
          chunks: [],
          jsonBody: {
            content: [{ type: 'text', text: '   ' }],
          },
          wroteBody: true,
          bodyStartedBeforeFailure: false,
          ended: true,
        }
      )
    ).toMatchObject({ parsed: true, empty: true });
  });

  test('treats protocol payloads without recognized content as unparsed', () => {
    const unparsed = {
      parsed: false,
      empty: false,
      hasToolWork: false,
      text: '',
    };

    expect(
      inspectAIRouterBufferedResponseContent(
        AI_ROUTER_PROTOCOLS.OPENAI_CHAT,
        {
          statusCode: 200,
          headers: { 'content-type': 'application/json' },
          chunks: [],
          jsonBody: {
            choices: [{ message: { role: 'assistant' } }],
          },
          wroteBody: true,
          bodyStartedBeforeFailure: false,
          ended: true,
        }
      )
    ).toEqual(unparsed);

    expect(
      inspectAIRouterBufferedResponseContent(
        AI_ROUTER_PROTOCOLS.OPENAI_RESPONSES,
        {
          statusCode: 200,
          headers: { 'content-type': 'application/json' },
          chunks: [],
          jsonBody: {
            output: [
              {
                type: 'message',
                content: [{ type: 'unknown' }],
              },
            ],
          },
          wroteBody: true,
          bodyStartedBeforeFailure: false,
          ended: true,
        }
      )
    ).toEqual(unparsed);

    expect(
      inspectAIRouterBufferedResponseContent(
        AI_ROUTER_PROTOCOLS.ANTHROPIC_MESSAGES,
        {
          statusCode: 200,
          headers: { 'content-type': 'application/json' },
          chunks: [],
          jsonBody: {
            content: [{ type: 'image', source: {} }],
          },
          wroteBody: true,
          bodyStartedBeforeFailure: false,
          ended: true,
        }
      )
    ).toEqual(unparsed);
  });

  test('detects OpenAI responses added output item tool work', () => {
    expect(
      inspectAIRouterBufferedResponseContent(
        AI_ROUTER_PROTOCOLS.OPENAI_RESPONSES,
        {
          statusCode: 200,
          headers: { 'content-type': 'text/event-stream' },
          chunks: [
            Buffer.from(
              'data: {"type":"response.output_item.added","item":{"type":"function_call"}}\n\n'
            ),
          ],
          wroteBody: true,
          bodyStartedBeforeFailure: false,
          ended: true,
        }
      )
    ).toEqual({ parsed: true, empty: false, hasToolWork: true, text: '' });
  });

  test('detects OpenAI responses file search tool work', () => {
    expect(
      inspectAIRouterBufferedResponseContent(
        AI_ROUTER_PROTOCOLS.OPENAI_RESPONSES,
        {
          statusCode: 200,
          headers: { 'content-type': 'application/json' },
          chunks: [],
          jsonBody: {
            output: [{ type: 'file_search_call' }],
          },
          wroteBody: true,
          bodyStartedBeforeFailure: false,
          ended: true,
        }
      )
    ).toEqual({ parsed: true, empty: false, hasToolWork: true, text: '' });

    expect(
      inspectAIRouterBufferedResponseContent(
        AI_ROUTER_PROTOCOLS.OPENAI_RESPONSES,
        {
          statusCode: 200,
          headers: { 'content-type': 'text/event-stream' },
          chunks: [
            Buffer.from(
              'data: {"type":"response.output_item.added","item":{"type":"file_search_call"}}\n\n'
            ),
          ],
          wroteBody: true,
          bodyStartedBeforeFailure: false,
          ended: true,
        }
      )
    ).toEqual({ parsed: true, empty: false, hasToolWork: true, text: '' });
  });

  test('reads OpenAI chat SSE content from all choices', () => {
    expect(
      inspectAIRouterBufferedResponseContent(
        AI_ROUTER_PROTOCOLS.OPENAI_CHAT,
        {
          statusCode: 200,
          headers: { 'content-type': 'text/event-stream' },
          chunks: [
            Buffer.from(
              'data: {"choices":[{"delta":{}},{"delta":{"content":"hello"}}]}\n\n'
            ),
          ],
          wroteBody: true,
          bodyStartedBeforeFailure: false,
          ended: true,
        }
      )
    ).toEqual({
      parsed: true,
      empty: false,
      hasToolWork: false,
      text: 'hello',
    });
  });

  test('preserves non-retryable 4xx statuses as uncommitted failures', () => {
    const result = buildBufferedAIGatewayAttemptResult({
      gatewayId: 'gw1',
      logId: 'log1',
      response: {
        statusCode: 401,
        headers: {
          'content-type': 'application/json',
        },
        chunks: [Buffer.from('{"error":{"message":"unauthorized"}}')],
        jsonBody: {
          error: {
            message: 'unauthorized',
          },
        },
        wroteBody: true,
        bodyStartedBeforeFailure: false,
        ended: true,
      },
    });

    expect(result).toMatchObject({
      ok: false,
      committed: false,
      gatewayId: 'gw1',
      logId: 'log1',
      statusCode: 401,
      failure: {
        message: 'unauthorized',
        errorType: 'upstream',
      },
    });
    expect(isAIRouterRetryableFailure({ statusCode: result.statusCode })).toBe(
      false
    );
  });

  test('marks buffered partial output failures as committed', () => {
    const result = buildBufferedAIGatewayAttemptResult({
      gatewayId: 'gw1',
      logId: 'log1',
      response: {
        statusCode: 500,
        headers: {
          'content-type': 'text/event-stream',
        },
        chunks: [Buffer.from('data: {"delta":"hello"}\n\n')],
        wroteBody: true,
        bodyStartedBeforeFailure: true,
        ended: true,
      },
    });

    expect(result).toMatchObject({
      ok: false,
      committed: true,
      gatewayId: 'gw1',
      logId: 'log1',
      statusCode: 500,
      failure: {
        errorType: 'upstream',
      },
    });
  });

  test('marks unfinished buffered output as committed failure', () => {
    const result = buildBufferedAIGatewayAttemptResult({
      gatewayId: 'gw1',
      response: {
        statusCode: 200,
        headers: {
          'content-type': 'text/event-stream',
        },
        chunks: [Buffer.from('data: {"delta":"hello"}\n\n')],
        wroteBody: true,
        bodyStartedBeforeFailure: false,
        ended: false,
      },
    });

    expect(result).toMatchObject({
      ok: false,
      committed: true,
      gatewayId: 'gw1',
      statusCode: 500,
      failure: {
        message: 'AI Gateway attempt ended after partial output',
        errorType: 'upstream',
      },
    });
  });
});

describe('AI Router gateway provider dispatch', () => {
  test('resolves OpenAI-compatible chat handlers from node gateway provider', () => {
    expect(
      resolveAIRouterGatewayHandlerConfig({
        protocol: AI_ROUTER_PROTOCOLS.OPENAI_CHAT,
        modelProvider: 'openai',
      })
    ).toMatchObject({
      builder: 'openai-chat',
      options: {
        modelProvider: 'openai',
      },
    });
    expect(
      resolveAIRouterGatewayHandlerConfig({
        protocol: AI_ROUTER_PROTOCOLS.OPENAI_CHAT,
        modelProvider: 'deepseek',
      })
    ).toMatchObject({
      builder: 'openai-chat',
      options: {
        baseUrl: 'https://api.deepseek.com',
        modelProvider: 'deepseek',
      },
    });
    expect(
      resolveAIRouterGatewayHandlerConfig({
        protocol: AI_ROUTER_PROTOCOLS.OPENAI_CHAT,
        modelProvider: 'anthropic',
      })
    ).toMatchObject({
      builder: 'openai-chat',
      options: {
        baseUrl: 'https://api.anthropic.com/v1/',
        modelProvider: 'anthropic',
      },
    });
    expect(
      resolveAIRouterGatewayHandlerConfig({
        protocol: AI_ROUTER_PROTOCOLS.OPENAI_CHAT,
        modelProvider: 'custom',
      })
    ).toMatchObject({
      builder: 'openai-chat',
      options: {
        isCustomRoute: true,
      },
    });
  });

  test('resolves OpenRouter headers for chat and messages attempts', () => {
    const chatConfig = resolveAIRouterGatewayHandlerConfig({
      protocol: AI_ROUTER_PROTOCOLS.OPENAI_CHAT,
      modelProvider: 'openrouter',
    });
    const messagesConfig = resolveAIRouterGatewayHandlerConfig({
      protocol: AI_ROUTER_PROTOCOLS.ANTHROPIC_MESSAGES,
      modelProvider: 'openrouter',
    });
    const req = {
      headers: {},
    } as any;
    const lowercaseHeaderReq = {
      headers: {
        'http-referer': 'https://example.com/app',
        'x-title': 'Example App',
        'x-session-id': 'session-123',
      },
    } as any;

    expect(chatConfig).toMatchObject({
      builder: 'openai-chat',
      options: {
        baseUrl: 'https://openrouter.ai/api/v1',
        modelProvider: 'openrouter',
      },
    });
    expect(chatConfig?.options.header?.(req)).toEqual({
      'HTTP-Referer': 'https://tianji.dev/',
      'X-Title': 'Tianji',
    });
    expect(chatConfig?.options.header?.(lowercaseHeaderReq)).toEqual({
      'HTTP-Referer': 'https://example.com/app',
      'X-Title': 'Example App',
      'x-session-id': 'session-123',
    });
    expect(messagesConfig).toMatchObject({
      builder: 'anthropic-messages',
      options: {
        baseUrl: 'https://openrouter.ai/api/v1',
        modelProvider: 'openrouter',
      },
    });
    expect(messagesConfig?.options.header?.(req)).toEqual({
      'HTTP-Referer': 'https://tianji.dev/',
      'X-Title': 'Tianji',
    });
    expect(messagesConfig?.options.header?.(lowercaseHeaderReq)).toEqual({
      'HTTP-Referer': 'https://example.com/app',
      'X-Title': 'Example App',
      'x-session-id': 'session-123',
    });
  });

  test('resolves only providers compatible with the protocol lane', () => {
    expect(
      resolveAIRouterGatewayHandlerConfig({
        protocol: AI_ROUTER_PROTOCOLS.OPENAI_RESPONSES,
        modelProvider: 'openai',
      })
    ).toMatchObject({
      builder: 'openai-responses',
      options: {
        modelProvider: 'openai',
      },
    });
    expect(
      resolveAIRouterGatewayHandlerConfig({
        protocol: AI_ROUTER_PROTOCOLS.OPENAI_RESPONSES,
        modelProvider: 'custom',
      })
    ).toMatchObject({
      builder: 'openai-responses',
      options: {
        isCustomRoute: true,
      },
    });
    expect(
      resolveAIRouterGatewayHandlerConfig({
        protocol: AI_ROUTER_PROTOCOLS.ANTHROPIC_MESSAGES,
        modelProvider: 'anthropic',
      })
    ).toMatchObject({
      builder: 'anthropic-messages',
      options: {
        baseUrl: 'https://api.anthropic.com/v1',
        modelProvider: 'anthropic',
      },
    });
    expect(
      resolveAIRouterGatewayHandlerConfig({
        protocol: AI_ROUTER_PROTOCOLS.OPENAI_RESPONSES,
        modelProvider: 'deepseek',
      })
    ).toBeNull();
    expect(
      resolveAIRouterGatewayHandlerConfig({
        protocol: AI_ROUTER_PROTOCOLS.ANTHROPIC_MESSAGES,
        modelProvider: 'openai',
      })
    ).toBeNull();
  });
});

describe('AI Router attempt request isolation', () => {
  test('creates per-attempt request metadata without mutating the shared request', async () => {
    const sharedReq = {
      params: {
        workspaceId: 'workspace1',
        routerId: 'router1',
      },
      body: {
        model: 'shared-model',
      },
      headers: {},
      __onAIGatewayLogCreated: () => {
        throw new Error('shared callback should not receive attempt logs');
      },
      __aiGatewayLogPromise: Promise.resolve({ id: 'shared-log' } as any),
    } as any;
    const node = {
      id: 'node1',
      gatewayId: 'gw1',
      enabled: true,
      protocol: AI_ROUTER_PROTOCOLS.OPENAI_CHAT,
      order: 1,
      modelOverride: null,
      timeoutMs: 1,
      retryableStatusCodes: [],
      gateway: {
        id: 'gw1',
        modelApiKey: 'sk-test',
        modelProvider: 'openai',
        modelProtocols: [AI_ROUTER_PROTOCOLS.OPENAI_CHAT],
      },
    };

    const first = createAIRouterAttemptRequest({
      req: sharedReq,
      node,
      payload: {
        model: 'first-model',
      },
    });
    const second = createAIRouterAttemptRequest({
      req: sharedReq,
      node: {
        ...node,
        id: 'node2',
        gatewayId: 'gw2',
      },
      payload: {
        model: 'second-model',
      },
    });

    first.attemptReq.__onAIGatewayLogCreated?.({ id: 'late-log1' } as any);
    second.attemptReq.__onAIGatewayLogCreated?.({ id: 'late-log2' } as any);

    expect(first.attemptReq).not.toBe(sharedReq);
    expect(second.attemptReq).not.toBe(sharedReq);
    expect(second.attemptReq).not.toBe(first.attemptReq);
    expect(first.attemptReq.params.gatewayId).toBe('gw1');
    expect(second.attemptReq.params.gatewayId).toBe('gw2');
    expect(first.attemptReq.body.model).toBe('first-model');
    expect(second.attemptReq.body.model).toBe('second-model');
    expect(sharedReq.params).toEqual({
      workspaceId: 'workspace1',
      routerId: 'router1',
    });
    expect(sharedReq.body).toEqual({
      model: 'shared-model',
    });
    await expect(first.getGatewayLog()).resolves.toEqual({ id: 'late-log1' });
    await expect(second.getGatewayLog()).resolves.toEqual({ id: 'late-log2' });
    await expect(sharedReq.__aiGatewayLogPromise).resolves.toEqual({
      id: 'shared-log',
    });
  });
});

describe('aiRouterRouter routes', () => {
  function getRoutePaths(method: 'get' | 'post') {
    return (aiRouterRouter.stack as any[])
      .map((layer) => layer.route)
      .filter((route) => route?.methods?.[method])
      .map((route) => route.path);
  }

  function getPostRoutePaths() {
    return getRoutePaths('post');
  }

  test('registers mirrored runtime paths', () => {
    const paths = getPostRoutePaths();

    expect(paths).toContain(
      '/:workspaceId/:routerId/openai/v1/chat/completions'
    );
    expect(paths).toContain('/:workspaceId/:routerId/openai/v1/responses');
    expect(paths).toContain(
      '/:workspaceId/:routerId/deepseek/v1/chat/completions'
    );
    expect(paths).toContain(
      '/:workspaceId/:routerId/anthropic/v1/chat/completions'
    );
    expect(paths).toContain('/:workspaceId/:routerId/anthropic/v1/messages');
    expect(paths).toContain(
      '/:workspaceId/:routerId/openrouter/v1/chat/completions'
    );
    expect(paths).toContain('/:workspaceId/:routerId/openrouter/v1/messages');
    expect(paths).toContain(
      '/:workspaceId/:routerId/custom/v1/chat/completions'
    );
    expect(paths).toContain('/:workspaceId/:routerId/custom/v1/messages');
    expect(paths).toContain('/:workspaceId/:routerId/custom/v1/responses');
  });

  test('registers mirrored models paths', () => {
    const paths = getRoutePaths('get');

    expect(paths).toContain('/:workspaceId/:routerId/openai/v1/models');
    expect(paths).toContain('/:workspaceId/:routerId/deepseek/v1/models');
    expect(paths).toContain('/:workspaceId/:routerId/anthropic/v1/models');
    expect(paths).toContain('/:workspaceId/:routerId/openrouter/v1/models');
    expect(paths).toContain('/:workspaceId/:routerId/custom/v1/models');
  });

  test('writes a failed router log when runtime payload validation fails', async () => {
    vi.spyOn(prisma.aIRouter, 'findFirst').mockResolvedValue({
      id: 'router1',
    } as any);
    const createLog = vi
      .spyOn(prisma.aIRouterLogs, 'create')
      .mockResolvedValue({
        id: 'router-log1',
      } as any);

    const handler = buildAIRouterOpenAIChatHandler();
    const req = {
      params: {
        workspaceId: 'workspace1',
        routerId: 'router1',
      },
      body: {
        model: 'gpt-4o-mini',
      },
    } as any;
    const res = {
      status: vi.fn(),
      json: vi.fn(),
    } as any;
    res.status.mockReturnValue(res);

    await handler(req, res, vi.fn());

    expect(res.status).toHaveBeenCalledWith(400);
    expect(createLog).toHaveBeenCalledWith({
      data: expect.objectContaining({
        workspaceId: 'workspace1',
        routerId: 'router1',
        protocol: AI_ROUTER_PROTOCOLS.OPENAI_CHAT,
        status: AIRouterLogsStatus.Failed,
        attemptGatewayIds: [],
        attemptGatewayLogIds: [],
        attemptCount: 0,
      }),
    });
    expect(createLog.mock.calls[0][0].data.attemptErrors).toEqual([
      expect.objectContaining({
        statusCode: 400,
        retryable: false,
        errorType: 'validation',
      }),
    ]);
  });

  test('passes empty content route settings through buffered runtime attempts', async () => {
    vi.spyOn(prisma.aIRouter, 'findFirst').mockResolvedValue({
      id: 'router-empty-runtime',
      nodes: [
        {
          id: 'node-empty',
          gatewayId: 'gw-empty-runtime',
          provider: 'anthropic',
          enabled: true,
          order: 0,
          weight: 100,
          modelOverride: null,
          timeoutMs: 30000,
          retryableStatusCodes: [],
          failOnEmptyContent: true,
          gateway: {
            id: 'gw-empty-runtime',
            modelApiKey: 'sk-empty-runtime',
          },
        },
        {
          id: 'node-good',
          gatewayId: 'gw-good-runtime',
          provider: 'anthropic',
          enabled: true,
          order: 1,
          weight: 0,
          modelOverride: null,
          timeoutMs: 30000,
          retryableStatusCodes: [],
          failOnEmptyContent: true,
          gateway: {
            id: 'gw-good-runtime',
            modelApiKey: 'sk-good-runtime',
          },
        },
      ],
    } as any);
    vi.spyOn(prisma.aIGateway, 'findUnique').mockImplementation((async ({
      where,
    }: any) => ({
      id: where.id,
      workspaceId: 'workspace-empty-runtime',
      modelApiKey:
        where.id === 'gw-empty-runtime'
          ? 'sk-empty-runtime'
          : 'sk-good-runtime',
    })) as any);
    vi.spyOn(prisma.userApiKey, 'findUnique').mockResolvedValue({
      user: { id: 'user-empty-runtime' },
    } as any);
    vi.spyOn(prisma.userApiKey, 'update').mockResolvedValue({} as any);
    vi.spyOn(prisma.workspacesOnUsers, 'findFirst').mockResolvedValue({
      userId: 'user-empty-runtime',
    } as any);
    const quotaAlertFindFirst = vi
      .spyOn(prisma.aIGatewayQuotaAlert, 'findFirst')
      .mockResolvedValue(null);
    let gatewayLogSeq = 0;
    vi.spyOn(prisma.aIGatewayLogs, 'create').mockImplementation(
      (async ({ data }: any) =>
        ({
          id: `gateway-log-${++gatewayLogSeq}`,
          ...data,
        }) as any) as any
    );
    vi.spyOn(prisma.aIGatewayLogs, 'update').mockResolvedValue({} as any);
    const createRouterLog = vi
      .spyOn(prisma.aIRouterLogs, 'create')
      .mockImplementation((async ({ data }: any) => ({
        id: 'router-log-empty-runtime',
        ...data,
      })) as any);
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            content: [{ type: 'text', text: '' }],
          }),
          {
            status: 200,
            headers: {
              'content-type': 'application/json',
            },
          }
        )
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            content: [{ type: 'text', text: 'done' }],
          }),
          {
            status: 200,
            headers: {
              'content-type': 'application/json',
            },
          }
        )
      );
    vi.stubGlobal('fetch', fetchMock);

    const handler = buildAIRouterAnthropicMessagesHandler();
    const writes: Buffer[] = [];
    const res = {
      headersSent: false,
      writableEnded: false,
      destroyed: false,
      status: vi.fn(),
      setHeader: vi.fn(),
      write: vi.fn((chunk: Buffer) => {
        writes.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
        res.headersSent = true;
        return true;
      }),
      end: vi.fn(() => {
        res.headersSent = true;
        res.writableEnded = true;
        return res;
      }),
      json: vi.fn(),
    };
    res.status.mockReturnValue(res);

    await handler(
      {
        params: {
          workspaceId: 'workspace-empty-runtime',
          routerId: 'router-empty-runtime',
        },
        headers: {
          'x-api-key': 'sk-request',
        },
        body: {
          model: 'claude-3-5-haiku-latest',
          max_tokens: 128,
          messages: [{ role: 'user', content: 'hello' }],
        },
      } as any,
      res as any,
      vi.fn()
    );

    expect(fetchMock).toHaveBeenCalledTimes(2);
    await vi.waitFor(() =>
      expect(quotaAlertFindFirst).toHaveBeenCalledTimes(2)
    );
    expect(Buffer.concat(writes).toString('utf8')).toContain(
      '"text":"done"'
    );
    expect(createRouterLog.mock.calls[0][0].data).toMatchObject({
      status: AIRouterLogsStatus.Success,
      finalGatewayId: 'gw-good-runtime',
      finalGatewayLogId: 'gateway-log-2',
      attemptGatewayIds: ['gw-empty-runtime', 'gw-good-runtime'],
      attemptGatewayLogIds: ['gateway-log-1', 'gateway-log-2'],
      attemptCount: 2,
    });
    expect(createRouterLog.mock.calls[0][0].data.attemptErrors).toEqual([
      {
        gatewayId: 'gw-empty-runtime',
        gatewayLogId: 'gateway-log-1',
        statusCode: 502,
        retryable: true,
        errorType: 'empty_content',
        message: 'AI Router gateway returned empty content',
      },
      {
        gatewayId: 'gw-good-runtime',
        gatewayLogId: 'gateway-log-2',
        statusCode: 200,
        retryable: false,
      },
    ]);
  });

  test('returns router_failed when exhausted empty content has a buffered response', async () => {
    const runAttempts = vi.fn(async () => ({
      result: null,
      finalResult: {
        ok: false,
        committed: false,
        gatewayId: 'gw-empty',
        statusCode: 502,
        failure: {
          message: 'AI Router gateway returned empty content',
          errorType: 'empty_content',
        },
        response: {
          statusCode: 200,
          headers: {
            'content-type': 'application/json',
          },
          chunks: [
            Buffer.from('{"choices":[{"message":{"content":""}}]}'),
          ],
          jsonBody: {
            choices: [{ message: { content: '' } }],
          },
          wroteBody: true,
          bodyStartedBeforeFailure: false,
          ended: true,
        },
      },
      attempts: [
        {
          gatewayId: 'gw-empty',
          statusCode: 502,
          retryable: true,
          errorType: 'empty_content',
          message: 'AI Router gateway returned empty content',
        },
      ],
      log: {
        id: 'router-log1',
      },
    }));
    const res = {
      headersSent: false,
      status: vi.fn(),
      json: vi.fn(),
      setHeader: vi.fn(),
      write: vi.fn(),
      end: vi.fn(),
    };
    res.status.mockReturnValue(res);

    const handler = buildAIRouterOpenAIChatHandler({ runAttempts } as any);
    await handler(
      {
        params: {
          workspaceId: 'workspace1',
          routerId: 'router1',
        },
        body: {
          model: 'gpt-4o-mini',
          messages: [{ role: 'user', content: 'hello' }],
        },
      } as any,
      res as any,
      vi.fn()
    );

    expect(res.status).toHaveBeenCalledWith(502);
    expect(res.json).toHaveBeenCalledWith({
      error: {
        message: 'AI Router gateway returned empty content',
        type: 'router_failed',
      },
    });
    expect(res.write).not.toHaveBeenCalled();
    expect(res.end).not.toHaveBeenCalled();
  });

  test('streams router_failed when exhausted empty content has a buffered response', async () => {
    const runAttempts = vi.fn(async () => ({
      result: null,
      finalResult: {
        ok: false,
        committed: false,
        gatewayId: 'gw-empty',
        statusCode: 502,
        failure: {
          message: 'AI Router gateway returned empty content',
          errorType: 'empty_content',
        },
        response: {
          statusCode: 200,
          headers: {
            'content-type': 'application/json',
          },
          chunks: [
            Buffer.from('{"choices":[{"message":{"content":""}}]}'),
          ],
          jsonBody: {
            choices: [{ message: { content: '' } }],
          },
          wroteBody: true,
          bodyStartedBeforeFailure: false,
          ended: true,
        },
      },
      attempts: [
        {
          gatewayId: 'gw-empty',
          statusCode: 502,
          retryable: true,
          errorType: 'empty_content',
          message: 'AI Router gateway returned empty content',
        },
      ],
      log: {
        id: 'router-log1',
      },
    }));
    const writes: string[] = [];
    const res = {
      headersSent: false,
      writableEnded: false,
      destroyed: false,
      setHeader: vi.fn(),
      write: vi.fn((chunk: string) => {
        writes.push(chunk);
        res.headersSent = true;
        return true;
      }),
      flush: vi.fn(),
      status: vi.fn(),
      json: vi.fn(),
      end: vi.fn(() => {
        res.headersSent = true;
        res.writableEnded = true;
        return res;
      }),
    };
    res.status.mockReturnValue(res);

    const handler = buildAIRouterOpenAIChatHandler({ runAttempts } as any);
    await handler(
      {
        params: {
          workspaceId: 'workspace1',
          routerId: 'router1',
        },
        body: {
          model: 'gpt-4o-mini',
          messages: [{ role: 'user', content: 'hello' }],
          stream: true,
        },
      } as any,
      res as any,
      vi.fn()
    );

    expect(writes).toContain(
      'data: {"error":{"message":"AI Router gateway returned empty content","type":"router_failed"}}\n\n'
    );
    expect(writes.join('')).not.toContain(
      '{"choices":[{"message":{"content":""}}]}'
    );
    expect(res.status).not.toHaveBeenCalled();
    expect(res.json).not.toHaveBeenCalled();
    expect(res.end).toHaveBeenCalledTimes(1);
  });

  test.each([false, true])(
    'fails over after a truncated heartbeat-only stream with failOnEmptyContent=%s',
    async (failOnEmptyContent) => {
      vi.spyOn(console, 'error').mockImplementation(() => {});
      const checkQuotaAlert = vi
        .spyOn(quotaAlert, 'checkQuotaAlert')
        .mockResolvedValue();
      vi.spyOn(prisma.aIRouter, 'findFirst').mockResolvedValue({
        id: 'router-heartbeat',
        tiers: ['gw-truncated', 'gw-good'].map((gatewayId, order) => ({
          id: `tier-${order}`,
          order,
          nodes: [
            {
              id: `node-${order}`,
              gatewayId,
              provider: 'anthropic',
              enabled: true,
              order: 0,
              weight: 100,
              failOnEmptyContent,
              gateway: { id: gatewayId, modelApiKey: 'sk-test' },
            },
          ],
        })),
      } as any);
      const createRouterLog = vi
        .spyOn(prisma.aIRouterLogs, 'create')
        .mockResolvedValue({ id: 'router-log-heartbeat' } as any);
      vi.spyOn(prisma.aIGateway, 'findUnique').mockResolvedValue({
        workspaceId: 'workspace-heartbeat',
      } as any);
      vi.spyOn(prisma.aIGatewayLogs, 'create').mockResolvedValue({
        id: 'log-heartbeat',
      } as any);
      const updateGatewayLog = vi
        .spyOn(prisma.aIGatewayLogs, 'update')
        .mockResolvedValue({} as any);
      const upstream = vi
        .fn()
        .mockResolvedValueOnce(
          new Response(
            new ReadableStream({
              start(controller) {
                // An incomplete UTF-8 BOM leaves no decoded business output.
                controller.enqueue(Uint8Array.of(0xef, 0xbb));
                controller.close();
              },
            })
          )
        )
        .mockResolvedValueOnce(
          new Response(
            'event: content_block_delta\ndata: {"type":"content_block_delta","delta":{"type":"text_delta","text":"Hola"}}\n\n' +
              'event: message_stop\ndata: {"type":"message_stop"}\n\n'
          )
        );
      vi.stubGlobal('fetch', upstream);
      const writes: string[] = [];
      const res = {
        headersSent: false,
        writableEnded: false,
        setHeader: vi.fn(),
        flush: vi.fn(),
        write(chunk: string) {
          writes.push(String(chunk));
          res.headersSent = true;
          return true;
        },
        end: vi.fn(() => {
          res.writableEnded = true;
        }),
      };

      await buildAIRouterAnthropicMessagesHandler()(
        {
          params: {
            workspaceId: 'workspace-heartbeat',
            routerId: 'router-heartbeat',
          },
          headers: { 'x-api-key': 'sk-test' },
          body: {
            model: 'claude-test',
            messages: [{ role: 'user', content: 'Hola' }],
            max_tokens: 16,
            stream: true,
          },
        } as any,
        res as any,
        vi.fn()
      );

      expect(updateGatewayLog).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ status: AIGatewayLogsStatus.Failed }),
        })
      );
      expect(createRouterLog).toHaveBeenCalledWith({
        data: expect.objectContaining({
          status: AIRouterLogsStatus.Success,
          finalGatewayId: 'gw-good',
          attemptGatewayIds: ['gw-truncated', 'gw-good'],
          attemptErrors: [
            expect.objectContaining({ statusCode: 500, retryable: true }),
            expect.objectContaining({ statusCode: 200, retryable: false }),
          ],
        }),
      });
      expect(upstream).toHaveBeenCalledTimes(2);
      expect(writes.join('')).toContain('"text":"Hola"');
      expect(writes.join('')).not.toContain('event: error');
      expect(res.end).toHaveBeenCalledOnce();
      await vi.waitFor(() => expect(checkQuotaAlert).toHaveBeenCalledOnce());
    }
  );

  test('releases both outer and buffered heartbeat timers when an attempt times out', async () => {
    vi.useFakeTimers();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(prisma.aIGateway, 'findUnique').mockResolvedValue({
      id: 'gw-heartbeat-timeout',
      workspaceId: 'workspace-heartbeat',
    } as any);
    vi.spyOn(prisma.aIGatewayLogs, 'create').mockResolvedValue({
      id: 'log-heartbeat',
    } as any);
    vi.spyOn(prisma.aIGatewayLogs, 'update').mockResolvedValue({} as any);
    let rejectFetch!: (error: Error) => void;
    const fetchMock = vi.fn(
      () =>
        new Promise<Response>((_, reject) => {
          rejectFetch = reject;
        })
    );
    vi.stubGlobal('fetch', fetchMock);
    let attempt: any;
    const runAttempts = vi.fn(async ({ executeAttempt, requestPayload }: any) => {
      attempt = await executeAttempt({
        node: {
          id: 'node-heartbeat',
          gatewayId: 'gw-heartbeat-timeout',
          provider: 'anthropic',
          timeoutMs: 60_000,
          failOnEmptyContent: true,
          gateway: { id: 'gw-heartbeat-timeout' },
        },
        payload: requestPayload,
      });
      return {
        result: null,
        finalResult: attempt,
        attempts: [
          { statusCode: attempt.statusCode, message: attempt.failure?.message },
        ],
        log: {},
      };
    });
    const writes: string[] = [];
    const res = {
      headersSent: false,
      writableEnded: false,
      setHeader: vi.fn(),
      flush: vi.fn(),
      write: vi.fn((chunk: string) => {
        writes.push(String(chunk));
        res.headersSent = true;
        return true;
      }),
      end: vi.fn(() => {
        res.writableEnded = true;
      }),
    };
    const done = buildAIRouterAnthropicMessagesHandler({ runAttempts } as any)(
      {
        params: {
          workspaceId: 'workspace-heartbeat',
          routerId: 'router-heartbeat',
        },
        headers: { 'x-api-key': 'sk-test' },
        body: {
          model: 'claude-test',
          messages: [{ role: 'user', content: 'Hola' }],
          max_tokens: 16,
          stream: true,
        },
      } as any,
      res as any,
      vi.fn()
    );
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledOnce());
    await vi.advanceTimersByTimeAsync(60_000);
    await done;
    expect(attempt).toMatchObject({
      ok: false,
      committed: false,
      statusCode: 504,
      failure: { errorType: 'timeout' },
    });
    expect(writes.slice(0, 3)).toEqual(['\n\n', '\n\n', '\n\n']);
    expect(res.end).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
    const count = writes.length;
    rejectFetch(new Error('late upstream failure'));
    await vi.advanceTimersByTimeAsync(50_000);
    expect(writes).toHaveLength(count);
    expect(vi.getTimerCount()).toBe(0);
  });

  test('replays buffered business events and heartbeats in order after waiting', async () => {
    vi.useFakeTimers();
    const chunks = [
      '\n\n',
      'data: {"choices":[{"delta":{"content":"Hola"}}]}\n\n',
      '\n\n',
      'data: [DONE]\n\n',
    ];
    const runAttempts = vi.fn(async () => {
      await new Promise((resolve) => setTimeout(resolve, 60_000));
      return {
        result: {
          ok: true,
          committed: true,
          response: {
            statusCode: 200,
            headers: { 'content-type': 'text/event-stream' },
            chunks: chunks.map((chunk) => Buffer.from(chunk)),
            wroteBody: true,
            ended: true,
          },
        },
        attempts: [],
      };
    });
    const writes: string[] = [];
    const res = {
      headersSent: false,
      writableEnded: false,
      setHeader: vi.fn(),
      flush: vi.fn(),
      write: vi.fn((chunk: string | Buffer) => {
        writes.push(String(chunk));
        res.headersSent = true;
        return true;
      }),
      end: vi.fn(() => {
        res.writableEnded = true;
      }),
    };
    const done = buildAIRouterOpenAIChatHandler({ runAttempts } as any)(
      {
        params: { workspaceId: 'workspace1', routerId: 'router1' },
        body: {
          model: 'gpt-test',
          messages: [{ role: 'user', content: 'Hola' }],
          stream: true,
        },
      } as any,
      res as any,
      vi.fn()
    );
    await vi.advanceTimersByTimeAsync(60_000);
    await done;
    expect(writes).toEqual(['\n\n', '\n\n', '\n\n', ...chunks]);
    expect(res.end).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
  });

  test('streams heartbeats while router attempts are still buffered', async () => {
    vi.useFakeTimers();
    vi.spyOn(prisma.aIRouter, 'findFirst').mockResolvedValue(null);
    const runAttempts = vi.fn(
      () =>
        new Promise<Awaited<ReturnType<typeof runAIRouterAttempts>>>(
          () => {}
        )
    );
    const writes: string[] = [];
    const res = {
      headersSent: false,
      writableEnded: false,
      destroyed: false,
      setHeader: vi.fn(),
      write: vi.fn((chunk: string) => {
        writes.push(chunk);
        res.headersSent = true;
        return true;
      }),
      flush: vi.fn(),
      status: vi.fn(),
      json: vi.fn(),
      end: vi.fn(),
    };
    res.status.mockReturnValue(res);

    const handler = buildAIRouterOpenAIChatHandler({ runAttempts } as any);
    void handler(
      {
        params: {
          workspaceId: 'workspace1',
          routerId: 'router1',
        },
        body: {
          model: 'gpt-4o-mini',
          messages: [{ role: 'user', content: 'hello' }],
          stream: true,
        },
      } as any,
      res as any,
      vi.fn()
    );

    await vi.waitFor(() => expect(runAttempts).toHaveBeenCalledTimes(1));
    expect(writes[0]).toBe(AI_GATEWAY_STREAM_HEARTBEAT);
    expect(res.flush).toHaveBeenCalledTimes(1);
    expect(res.status).not.toHaveBeenCalled();
    expect(res.json).not.toHaveBeenCalled();
    res.destroyed = true;
    await vi.advanceTimersByTimeAsync(25_000);
    expect(vi.getTimerCount()).toBe(0);
  });

  test('returns a streaming error when buffered router attempts fail after keepalive committed headers', async () => {
    vi.spyOn(prisma.aIRouter, 'findFirst').mockResolvedValue(null);
    const runAttempts = vi.fn(async () => ({
      result: null,
      finalResult: {
        ok: false,
        committed: false,
        gatewayId: 'gw1',
        statusCode: 504,
        failure: {
          message: 'AI Router gateway attempt timed out after 120000ms',
          errorType: 'timeout',
        },
      },
      log: {
        id: 'router-log1',
      },
      attempts: [
        {
          gatewayId: 'gw1',
          statusCode: 504,
          retryable: true,
          errorType: 'timeout',
          message: 'AI Router gateway attempt timed out after 120000ms',
        },
      ],
    }));
    const writes: string[] = [];
    const res = {
      headersSent: false,
      writableEnded: false,
      destroyed: false,
      setHeader: vi.fn(),
      write: vi.fn((chunk: string) => {
        writes.push(chunk);
        res.headersSent = true;
        return true;
      }),
      flush: vi.fn(),
      status: vi.fn(),
      json: vi.fn(),
      end: vi.fn(() => {
        res.headersSent = true;
        res.writableEnded = true;
        return res;
      }),
    };
    res.status.mockReturnValue(res);

    const handler = buildAIRouterOpenAIChatHandler({ runAttempts } as any);
    await handler(
      {
        params: {
          workspaceId: 'workspace1',
          routerId: 'router1',
        },
        body: {
          model: 'gpt-4o-mini',
          messages: [{ role: 'user', content: 'hello' }],
          stream: true,
        },
      } as any,
      res as any,
      vi.fn()
    );

    expect(writes[0]).toBe(AI_GATEWAY_STREAM_HEARTBEAT);
    expect(writes).toContain(
      'data: {"error":{"message":"AI Router gateway attempt timed out after 120000ms","type":"router_failed"}}\n\n'
    );
    expect(writes).toContain('data: [DONE]\n\n');
    expect(res.status).not.toHaveBeenCalled();
    expect(res.json).not.toHaveBeenCalled();
    expect(res.end).toHaveBeenCalledTimes(1);
  });

  test('returns a streaming server error when router execution throws after keepalive committed headers', async () => {
    const runAttempts = vi.fn(async () => {
      throw new Error('database unavailable');
    });
    const writes: string[] = [];
    const next = vi.fn();
    const res = {
      headersSent: false,
      writableEnded: false,
      destroyed: false,
      setHeader: vi.fn(),
      write: vi.fn((chunk: string) => {
        writes.push(chunk);
        res.headersSent = true;
        return true;
      }),
      flush: vi.fn(),
      status: vi.fn(),
      json: vi.fn(),
      end: vi.fn(() => {
        res.headersSent = true;
        res.writableEnded = true;
        return res;
      }),
    };
    res.status.mockReturnValue(res);

    const handler = buildAIRouterOpenAIChatHandler({ runAttempts } as any);
    await handler(
      {
        params: {
          workspaceId: 'workspace1',
          routerId: 'router1',
        },
        body: {
          model: 'gpt-4o-mini',
          messages: [{ role: 'user', content: 'hello' }],
          stream: true,
        },
      } as any,
      res as any,
      next
    );

    expect(writes[0]).toBe(AI_GATEWAY_STREAM_HEARTBEAT);
    expect(writes).toContain(
      'data: {"error":{"message":"database unavailable","type":"server_error"}}\n\n'
    );
    expect(writes).toContain('data: [DONE]\n\n');
    expect(next).not.toHaveBeenCalled();
    expect(res.status).not.toHaveBeenCalled();
    expect(res.json).not.toHaveBeenCalled();
    expect(res.end).toHaveBeenCalledTimes(1);
  });
});

describe('AI Router logs output schema', () => {
  test('accepts attempt error arrays returned from router logs', () => {
    const schema = buildCursorResponseSchema(AIRouterLogsModelSchema);

    const result = schema.safeParse({
      items: [
        {
          id: 'cmqf8x7n628ynpvll25aflog1',
          workspaceId: 'cm3pzndpk0001thybosby3rhz',
          routerId: 'cmqf8x7n628ynpvll25afeneq',
          protocol: AI_ROUTER_PROTOCOLS.ANTHROPIC_MESSAGES,
          status: AIRouterLogsStatus.Success,
          finalGatewayId: 'cmqf8x7n628ynpvll25afgw1',
          finalGatewayLogId: 'cmqf8x7n628ynpvll25afgl1',
          attemptGatewayIds: ['cmqf8x7n628ynpvll25afgw1'],
          attemptGatewayLogIds: ['cmqf8x7n628ynpvll25afgl1'],
          attemptErrors: [
            {
              gatewayId: 'cmqf8x7n628ynpvll25afgw1',
              gatewayLogId: 'cmqf8x7n628ynpvll25afgl1',
              statusCode: 200,
              retryable: false,
            },
          ],
          attemptCount: 1,
          duration: 123,
          createdAt: new Date('2026-06-28T00:00:00.000Z'),
        },
      ],
    });

    expect(result.success).toBe(true);
  });
});

describe('AI Router models discovery', () => {
  test('aggregates and deduplicates models from eligible nodes in tier order', async () => {
    const calledGatewayIds: string[] = [];

    const result = await runAIRouterModelsDiscovery({
      workspaceId: 'workspace1',
      routerId: 'router1',
      protocol: AI_ROUTER_PROTOCOLS.OPENAI_CHAT,
      loadRouter: async () => ({
        id: 'router1',
        tiers: [
          {
            id: 'tier1',
            order: 0,
            nodes: [
              {
                id: 'node-openai',
                gatewayId: 'gw-openai',
                provider: 'openai',
                enabled: true,
                order: 0,
                weight: 100,
                modelOverride: null,
                timeoutMs: 30000,
                retryableStatusCodes: [],
                gateway: {
                  id: 'gw-openai',
                  modelApiKey: 'sk-openai',
                },
              },
              {
                id: 'node-disabled',
                gatewayId: 'gw-disabled',
                provider: 'openai',
                enabled: false,
                order: 1,
                weight: 100,
                modelOverride: null,
                timeoutMs: 30000,
                retryableStatusCodes: [],
                gateway: {
                  id: 'gw-disabled',
                  modelApiKey: 'sk-disabled',
                },
              },
            ],
          },
          {
            id: 'tier2',
            order: 1,
            nodes: [
              {
                id: 'node-custom',
                gatewayId: 'gw-custom',
                provider: 'custom',
                enabled: true,
                order: 0,
                weight: 100,
                modelOverride: null,
                timeoutMs: 30000,
                retryableStatusCodes: [],
                gateway: {
                  id: 'gw-custom',
                  modelApiKey: 'sk-custom',
                },
              },
            ],
          },
        ],
      }),
      listModels: async ({ node }) => {
        calledGatewayIds.push(node.gatewayId);

        if (node.gatewayId === 'gw-openai') {
          return [
            { id: 'gpt-4o', object: 'model' },
            { id: 'shared-model', object: 'model' },
          ];
        }

        return [
          { id: 'shared-model', object: 'model', owned_by: 'custom' },
          { id: 'custom-model', object: 'model' },
        ];
      },
    });

    expect(calledGatewayIds).toEqual(['gw-openai', 'gw-custom']);
    expect(result.models).toEqual([
      { id: 'gpt-4o', object: 'model' },
      { id: 'shared-model', object: 'model' },
      { id: 'custom-model', object: 'model' },
    ]);
    expect(result.failures).toEqual([]);
  });

  test('keeps available models when one eligible gateway fails discovery', async () => {
    const result = await runAIRouterModelsDiscovery({
      workspaceId: 'workspace1',
      routerId: 'router1',
      protocol: AI_ROUTER_PROTOCOLS.OPENAI_CHAT,
      loadRouter: async () => ({
        id: 'router1',
        nodes: [
          {
            id: 'node-bad',
            gatewayId: 'gw-bad',
            provider: 'openai',
            enabled: true,
            order: 0,
            weight: 100,
            modelOverride: null,
            timeoutMs: 30000,
            retryableStatusCodes: [],
            gateway: {
              id: 'gw-bad',
              modelApiKey: 'sk-bad',
            },
          },
          {
            id: 'node-good',
            gatewayId: 'gw-good',
            provider: 'custom',
            enabled: true,
            order: 1,
            weight: 100,
            modelOverride: null,
            timeoutMs: 30000,
            retryableStatusCodes: [],
            gateway: {
              id: 'gw-good',
              modelApiKey: 'sk-good',
            },
          },
        ],
      }),
      listModels: async ({ node }) => {
        if (node.gatewayId === 'gw-bad') {
          throw new Error('models unavailable');
        }

        return [{ id: 'fallback-model', object: 'model' }];
      },
    });

    expect(result.models).toEqual([{ id: 'fallback-model', object: 'model' }]);
    expect(result.failures).toEqual([
      {
        gatewayId: 'gw-bad',
        message: 'models unavailable',
      },
    ]);
  });
});

describe('AI Router orchestration', () => {
  test.each([false, true])(
    'fails over and logs empty_content with heartbeat enabled: %s',
    async (heartbeat) => {
      const attemptedGatewayIds: string[] = [];
      const createdLogs: any[] = [];

      const result = await runAIRouterAttempts({
        workspaceId: 'workspace1',
        routerId: 'router1',
        protocol: AI_ROUTER_PROTOCOLS.OPENAI_CHAT,
        requestPayload: {
          model: 'original-model',
          messages: [{ role: 'user', content: 'hello' }],
          stream: true,
        },
        loadRouter: async () => ({
          id: 'router1',
          nodes: [
            {
              id: 'node-empty',
              gatewayId: 'gw-empty',
              provider: 'openai',
              enabled: true,
              order: 0,
              weight: 100,
              modelOverride: null,
              timeoutMs: 30000,
              retryableStatusCodes: [],
              failOnEmptyContent: true,
              gateway: {
                id: 'gw-empty',
                modelApiKey: 'sk-empty',
              },
            },
            {
              id: 'node-good',
              gatewayId: 'gw-good',
              provider: 'openai',
              enabled: true,
              order: 1,
              weight: 100,
              modelOverride: null,
              timeoutMs: 30000,
              retryableStatusCodes: [],
              failOnEmptyContent: true,
              gateway: {
                id: 'gw-good',
                modelApiKey: 'sk-good',
              },
            },
          ],
        }),
        executeAttempt: async ({ node }) => {
          attemptedGatewayIds.push(node.gatewayId);

          if (node.gatewayId === 'gw-empty') {
            return buildBufferedAIGatewayAttemptResult({
              protocol: AI_ROUTER_PROTOCOLS.OPENAI_CHAT,
              failOnEmptyContent: node.failOnEmptyContent,
              gatewayId: 'gw-empty',
              logId: 'log-empty',
              response: {
                statusCode: 200,
                headers: { 'content-type': 'text/event-stream' },
                chunks: heartbeat ? [Buffer.from('\n\n')] : [],
                wroteBody: heartbeat,
                bodyStartedBeforeFailure: false,
                ended: true,
              },
            });
          }

          return {
            ok: true,
            committed: true,
            gatewayId: 'gw-good',
            statusCode: 200,
            logId: 'log-good',
          };
        },
        createLog: async (data) => {
          createdLogs.push(data);
          return {
            id: 'router-log1',
            ...data,
          };
        },
        now: () => 1000,
        random: () => 0,
      });

      expect(attemptedGatewayIds).toEqual(['gw-empty', 'gw-good']);
      expect(result.result).toMatchObject({
        ok: true,
        gatewayId: 'gw-good',
      });
      expect(createdLogs[0]).toMatchObject({
        status: AIRouterLogsStatus.Success,
        finalGatewayId: 'gw-good',
        finalGatewayLogId: 'log-good',
        attemptGatewayIds: ['gw-empty', 'gw-good'],
        attemptGatewayLogIds: ['log-empty', 'log-good'],
        attemptCount: 2,
      });
      expect(createdLogs[0].attemptErrors).toEqual([
        {
          gatewayId: 'gw-empty',
          gatewayLogId: 'log-empty',
          statusCode: 502,
          retryable: true,
          errorType: 'empty_content',
          message: 'AI Router gateway returned empty content',
        },
        {
          gatewayId: 'gw-good',
          gatewayLogId: 'log-good',
          statusCode: 200,
          retryable: false,
        },
      ]);
    }
  );

  test('stops failover and writes Partial when an attempt has committed output', async () => {
    const attemptedGatewayIds: string[] = [];
    const createdLogs: any[] = [];

    const result = await runAIRouterAttempts({
      workspaceId: 'workspace1',
      routerId: 'router1',
      protocol: AI_ROUTER_PROTOCOLS.OPENAI_CHAT,
      requestPayload: {
        model: 'original-model',
        messages: [{ role: 'user', content: 'hello' }],
      },
      loadRouter: async () => ({
        id: 'router1',
        nodes: [
          {
            id: 'node1',
            gatewayId: 'gw1',
            enabled: true,
            protocol: AI_ROUTER_PROTOCOLS.OPENAI_CHAT,
            order: 1,
            modelOverride: null,
            timeoutMs: 30000,
            retryableStatusCodes: [],
            gateway: {
              id: 'gw1',
              modelApiKey: 'sk-first',
              modelProvider: 'openai',
              modelProtocols: [AI_ROUTER_PROTOCOLS.OPENAI_CHAT],
            },
          },
          {
            id: 'node2',
            gatewayId: 'gw2',
            enabled: true,
            protocol: AI_ROUTER_PROTOCOLS.OPENAI_CHAT,
            order: 2,
            modelOverride: null,
            timeoutMs: 30000,
            retryableStatusCodes: [],
            gateway: {
              id: 'gw2',
              modelApiKey: 'sk-second',
              modelProvider: 'openai',
              modelProtocols: [AI_ROUTER_PROTOCOLS.OPENAI_CHAT],
            },
          },
        ],
      }),
      executeAttempt: async ({ node }) => {
        attemptedGatewayIds.push(node.gatewayId);

        return {
          ok: false,
          committed: true,
          gatewayId: node.gatewayId,
          statusCode: 500,
          logId: 'log1',
          failure: {
            message: 'stream failed after chunks',
            errorType: 'upstream',
          },
        };
      },
      createLog: async (data) => {
        createdLogs.push(data);
        return {
          id: 'router-log1',
          ...data,
        };
      },
      now: () => 1000,
      random: () => 0,
    });

    expect(attemptedGatewayIds).toEqual(['gw1']);
    expect(createdLogs).toHaveLength(1);
    expect(createdLogs[0]).toMatchObject({
      status: AIRouterLogsStatus.Partial,
      finalGatewayId: 'gw1',
      finalGatewayLogId: 'log1',
      attemptGatewayIds: ['gw1'],
      attemptGatewayLogIds: ['log1'],
      attemptCount: 1,
    });
    expect(result.result).toMatchObject({
      ok: false,
      committed: true,
      gatewayId: 'gw1',
    });
  });

  test('writes a failed router log without executing when no nodes are eligible', async () => {
    const createdLogs: any[] = [];

    const result = await runAIRouterAttempts({
      workspaceId: 'workspace1',
      routerId: 'router1',
      protocol: AI_ROUTER_PROTOCOLS.OPENAI_CHAT,
      requestPayload: {
        model: 'original-model',
        messages: [{ role: 'user', content: 'hello' }],
      },
      loadRouter: async () => ({
        id: 'router1',
        nodes: [
          {
            id: 'node1',
            gatewayId: 'gw1',
            enabled: false,
            protocol: AI_ROUTER_PROTOCOLS.OPENAI_CHAT,
            order: 1,
            modelOverride: null,
            timeoutMs: 30000,
            retryableStatusCodes: [],
            gateway: {
              id: 'gw1',
              modelApiKey: 'sk-first',
              modelProvider: 'openai',
              modelProtocols: [AI_ROUTER_PROTOCOLS.OPENAI_CHAT],
            },
          },
        ],
      }),
      executeAttempt: async () => {
        throw new Error('executor should not run');
      },
      createLog: async (data) => {
        createdLogs.push(data);
        return {
          id: 'router-log1',
          ...data,
        };
      },
      now: () => 1000,
    });

    expect(result.result).toBeNull();
    expect(result.attempts).toEqual([]);
    expect(createdLogs).toEqual([
      {
        workspaceId: 'workspace1',
        routerId: 'router1',
        protocol: AI_ROUTER_PROTOCOLS.OPENAI_CHAT,
        status: AIRouterLogsStatus.Failed,
        finalGatewayId: undefined,
        finalGatewayLogId: undefined,
        attemptGatewayIds: [],
        attemptGatewayLogIds: [],
        attemptErrors: [],
        attemptCount: 0,
        duration: 0,
      },
    ]);
  });

  test.each([false, true])('fails over and respects gateway zero data retention (%s) in the router log', async (zeroDataRetention) => {
    const attemptedGatewayIds: string[] = [];
    const payloadModels: unknown[] = [];
    const createdLogs: any[] = [];

    const result = await runAIRouterAttempts({
      workspaceId: 'workspace1',
      routerId: 'router1',
      protocol: AI_ROUTER_PROTOCOLS.OPENAI_CHAT,
      requestPayload: {
        model: 'original-model',
        messages: [{ role: 'user', content: 'hello' }],
      },
      loadRouter: async () => ({
        id: 'router1',
        nodes: [
          {
            id: 'node1',
            gatewayId: 'gw1',
            enabled: true,
            protocol: AI_ROUTER_PROTOCOLS.OPENAI_CHAT,
            order: 1,
            modelOverride: 'first-model',
            timeoutMs: 30000,
            retryableStatusCodes: [],
            gateway: {
              id: 'gw1',
              modelApiKey: 'sk-first',
              zeroDataRetention,
              modelProvider: 'openai',
              modelProtocols: [AI_ROUTER_PROTOCOLS.OPENAI_CHAT],
            },
          },
          {
            id: 'node2',
            gatewayId: 'gw2',
            enabled: true,
            protocol: AI_ROUTER_PROTOCOLS.OPENAI_CHAT,
            order: 2,
            modelOverride: 'second-model',
            timeoutMs: 30000,
            retryableStatusCodes: [],
            gateway: {
              id: 'gw2',
              modelApiKey: 'sk-second',
              modelProvider: 'openai',
              modelProtocols: [AI_ROUTER_PROTOCOLS.OPENAI_CHAT],
            },
          },
        ],
      }),
      executeAttempt: async ({ node, payload }) => {
        attemptedGatewayIds.push(node.gatewayId);
        payloadModels.push(payload.model);

        if (node.gatewayId === 'gw1') {
          return {
            ok: false,
            committed: false,
            gatewayId: 'gw1',
            statusCode: 429,
            logId: 'log1',
            failure: {
              message: 'rate limited',
              errorType: 'upstream',
            },
          };
        }

        return {
          ok: true,
          committed: true,
          gatewayId: 'gw2',
          statusCode: 200,
          logId: 'log2',
        };
      },
      createLog: async (data) => {
        createdLogs.push(data);
        return {
          id: 'router-log1',
          ...data,
        };
      },
      now: (() => {
        let current = 1000;
        return () => {
          current += 25;
          return current;
        };
      })(),
      random: () => 0,
    });

    expect(attemptedGatewayIds).toEqual(['gw1', 'gw2']);
    expect(payloadModels).toEqual(['first-model', 'second-model']);
    expect(createdLogs).toHaveLength(1);
    expect(createdLogs[0]).toMatchObject({
      workspaceId: 'workspace1',
      routerId: 'router1',
      protocol: AI_ROUTER_PROTOCOLS.OPENAI_CHAT,
      status: AIRouterLogsStatus.Success,
      finalGatewayId: 'gw2',
      finalGatewayLogId: 'log2',
      attemptGatewayIds: ['gw1', 'gw2'],
      attemptGatewayLogIds: ['log1', 'log2'],
      attemptCount: 2,
    });
    expect(createdLogs[0].attemptErrors).toEqual([
      {
        gatewayId: 'gw1',
        gatewayLogId: 'log1',
        statusCode: 429,
        retryable: true,
        errorType: 'upstream',
        message: zeroDataRetention ? undefined : 'rate limited',
      },
      {
        gatewayId: 'gw2',
        gatewayLogId: 'log2',
        statusCode: 200,
        retryable: false,
      },
    ]);
    expect(result.log).toMatchObject({
      status: AIRouterLogsStatus.Success,
      attemptCount: 2,
    });
    expect(result.result).toMatchObject({
      ok: true,
      gatewayId: 'gw2',
      logId: 'log2',
    });
  });

  test('uses weighted tier ordering before falling through to the next tier', async () => {
    const attemptedGatewayIds: string[] = [];

    const result = await runAIRouterAttempts({
      workspaceId: 'workspace1',
      routerId: 'router1',
      protocol: AI_ROUTER_PROTOCOLS.OPENAI_CHAT,
      requestPayload: {
        model: 'original-model',
        messages: [{ role: 'user', content: 'hello' }],
      },
      loadRouter: async () => ({
        id: 'router1',
        tiers: [
          {
            id: 'tier1',
            order: 0,
            nodes: [
              {
                id: 'node-small',
                gatewayId: 'gw-small',
                enabled: true,
                order: 0,
                weight: 1,
                modelOverride: null,
                timeoutMs: 30000,
                retryableStatusCodes: [],
                gateway: {
                  id: 'gw-small',
                  modelApiKey: 'sk-small',
                  modelProvider: 'openai',
                  modelProtocols: [AI_ROUTER_PROTOCOLS.OPENAI_CHAT],
                },
              },
              {
                id: 'node-large',
                gatewayId: 'gw-large',
                enabled: true,
                order: 1,
                weight: 9,
                modelOverride: null,
                timeoutMs: 30000,
                retryableStatusCodes: [],
                gateway: {
                  id: 'gw-large',
                  modelApiKey: 'sk-large',
                  modelProvider: 'openai',
                  modelProtocols: [AI_ROUTER_PROTOCOLS.OPENAI_CHAT],
                },
              },
            ],
          },
          {
            id: 'tier2',
            order: 1,
            nodes: [
              {
                id: 'node-backup',
                gatewayId: 'gw-backup',
                enabled: true,
                order: 0,
                weight: 100,
                modelOverride: null,
                timeoutMs: 30000,
                retryableStatusCodes: [],
                gateway: {
                  id: 'gw-backup',
                  modelApiKey: 'sk-backup',
                  modelProvider: 'openai',
                  modelProtocols: [AI_ROUTER_PROTOCOLS.OPENAI_CHAT],
                },
              },
            ],
          },
        ],
      }),
      executeAttempt: async ({ node }) => {
        attemptedGatewayIds.push(node.gatewayId);

        if (node.gatewayId === 'gw-backup') {
          return {
            ok: true,
            committed: true,
            gatewayId: node.gatewayId,
            statusCode: 200,
            logId: 'log-backup',
          };
        }

        return {
          ok: false,
          committed: false,
          gatewayId: node.gatewayId,
          statusCode: 429,
          logId: `log-${node.gatewayId}`,
          failure: {
            message: 'rate limited',
            errorType: 'upstream',
          },
        };
      },
      createLog: async (data) => ({
        id: 'router-log1',
        ...data,
      }),
      now: () => 1000,
      random: () => 0.5,
    });

    expect(attemptedGatewayIds).toEqual([
      'gw-large',
      'gw-small',
      'gw-backup',
    ]);
    expect(result.result).toMatchObject({
      ok: true,
      gatewayId: 'gw-backup',
      logId: 'log-backup',
    });
  });

  test('skips tier 1 directly to tier 2 after consecutive retryable failures open the circuit, then recovers on half-open probe', async () => {
    const circuitBreaker = new AIRouterCircuitBreaker();
    let currentTime = 1_000;
    let tier1ShouldSucceed = false;

    const createTwoTierRouter = () => ({
      id: 'router_cb_1',
      tiers: [
        {
          id: 'tier_1',
          order: 0,
          nodes: [
            {
              id: 'node_t1',
              gatewayId: 'gw_t1',
              provider: 'openai',
              enabled: true,
              order: 0,
              weight: 100,
              circuitFailureThreshold: 3,
              circuitCooldownMs: 60_000,
              gateway: { id: 'gw_t1', modelApiKey: 'sk-t1' },
            },
          ],
        },
        {
          id: 'tier_2',
          order: 1,
          nodes: [
            {
              id: 'node_t2',
              gatewayId: 'gw_t2',
              provider: 'openai',
              enabled: true,
              order: 0,
              weight: 100,
              circuitFailureThreshold: 3,
              circuitCooldownMs: 60_000,
              gateway: { id: 'gw_t2', modelApiKey: 'sk-t2' },
            },
          ],
        },
      ],
    });

    const runOnce = async () => {
      const attempted: string[] = [];
      const outcome = await runAIRouterAttempts({
        workspaceId: 'ws_1',
        routerId: 'router_cb_1',
        protocol: AI_ROUTER_PROTOCOLS.OPENAI_CHAT,
        requestPayload: { model: 'gpt-4o-mini', messages: [] },
        circuitBreaker,
        now: () => currentTime,
        random: () => 0,
        loadRouter: async () => createTwoTierRouter(),
        createLog: async (data) => data,
        executeAttempt: async ({ node }) => {
          attempted.push(node.gatewayId);

          if (node.gatewayId === 'gw_t1' && !tier1ShouldSucceed) {
            return {
              ok: false,
              committed: false,
              gatewayId: node.gatewayId,
              statusCode: 503,
              failure: {
                message: 'tier 1 overloaded',
                errorType: 'upstream',
              },
            };
          }

          return {
            ok: true,
            committed: true,
            gatewayId: node.gatewayId,
            statusCode: 200,
          };
        },
      });

      return { attempted, outcome };
    };

    // First 3 requests fail on tier 1 and fall over to tier 2.
    for (let i = 0; i < 3; i += 1) {
      currentTime += 1_000;
      const { attempted, outcome } = await runOnce();
      expect(attempted).toEqual(['gw_t1', 'gw_t2']);
      expect(outcome.result?.gatewayId).toBe('gw_t2');
    }

    // 4th request during cooldown skips tier 1 completely and goes straight to tier 2.
    currentTime += 10_000;
    const duringCooldown = await runOnce();
    expect(duringCooldown.attempted).toEqual(['gw_t2']);
    expect(duringCooldown.outcome.attempts).toHaveLength(1);
    expect(duringCooldown.outcome.result?.gatewayId).toBe('gw_t2');

    // After cooldown expires (3_000 + 1_000 = 4_000 openedAt, cooldownUntil = 64_000),
    // half-open probe fails and re-opens cooldown immediately.
    currentTime = 64_000;
    const failedProbe = await runOnce();
    expect(failedProbe.attempted).toEqual(['gw_t1', 'gw_t2']);

    currentTime = 70_000;
    const afterFailedProbe = await runOnce();
    expect(afterFailedProbe.attempted).toEqual(['gw_t2']);

    // After the second cooldown expires (64_000 + 60_000 = 124_000),
    // half-open probe succeeds and closes the circuit.
    tier1ShouldSucceed = true;
    currentTime = 124_000;
    const recoveredProbe = await runOnce();
    expect(recoveredProbe.attempted).toEqual(['gw_t1']);
    expect(recoveredProbe.outcome.result?.gatewayId).toBe('gw_t1');

    // Subsequent requests keep using tier 1.
    currentTime = 125_000;
    const afterRecovery = await runOnce();
    expect(afterRecovery.attempted).toEqual(['gw_t1']);
  });

  test('routes concurrent requests to tier 2 while a single half-open probe is in flight on tier 1', async () => {
    const circuitBreaker = new AIRouterCircuitBreaker();
    let currentTime = 1_000;
    let releaseProbeAttempt!: () => void;
    const probeStarted = new Promise<void>((resolve) => {
      releaseProbeAttempt = resolve;
    });
    let finishProbe!: (result: {
      ok: boolean;
      committed: boolean;
      gatewayId: string;
      statusCode: number;
    }) => void;

    const router = {
      id: 'router_probe_1',
      tiers: [
        {
          id: 'tier_1',
          order: 0,
          nodes: [
            {
              id: 'node_t1',
              gatewayId: 'gw_t1',
              provider: 'openai',
              enabled: true,
              order: 0,
              weight: 100,
              circuitFailureThreshold: 1,
              circuitCooldownMs: 30_000,
              gateway: { id: 'gw_t1', modelApiKey: 'sk-t1' },
            },
          ],
        },
        {
          id: 'tier_2',
          order: 1,
          nodes: [
            {
              id: 'node_t2',
              gatewayId: 'gw_t2',
              provider: 'openai',
              enabled: true,
              order: 0,
              weight: 100,
              circuitFailureThreshold: 1,
              circuitCooldownMs: 30_000,
              gateway: { id: 'gw_t2', modelApiKey: 'sk-t2' },
            },
          ],
        },
      ],
    };

    // Open tier 1 circuit.
    await circuitBreaker.recordFailure(router.tiers[0].nodes[0], {
      now: currentTime,
      errorMessage: '503',
    });

    // Advance to cooldown expiry.
    currentTime = 31_000;
    const firstAttempted: string[] = [];
    const secondAttempted: string[] = [];

    const firstRequest = runAIRouterAttempts({
      workspaceId: 'ws_1',
      routerId: 'router_probe_1',
      protocol: AI_ROUTER_PROTOCOLS.OPENAI_CHAT,
      requestPayload: { model: 'gpt-4o-mini', messages: [] },
      circuitBreaker,
      now: () => currentTime,
      random: () => 0,
      loadRouter: async () => router,
      createLog: async (data) => data,
      executeAttempt: async ({ node }) => {
        firstAttempted.push(node.gatewayId);
        releaseProbeAttempt();
        return new Promise((resolve) => {
          finishProbe = resolve;
        });
      },
    });

    await probeStarted;

    // Concurrent request sees probeInFlight on tier 1 and routes directly to tier 2.
    const secondOutcome = await runAIRouterAttempts({
      workspaceId: 'ws_1',
      routerId: 'router_probe_1',
      protocol: AI_ROUTER_PROTOCOLS.OPENAI_CHAT,
      requestPayload: { model: 'gpt-4o-mini', messages: [] },
      circuitBreaker,
      now: () => currentTime,
      random: () => 0,
      loadRouter: async () => router,
      createLog: async (data) => data,
      executeAttempt: async ({ node }) => {
        secondAttempted.push(node.gatewayId);
        return {
          ok: true,
          committed: true,
          gatewayId: node.gatewayId,
          statusCode: 200,
        };
      },
    });

    expect(secondAttempted).toEqual(['gw_t2']);
    expect(secondOutcome.result?.gatewayId).toBe('gw_t2');

    finishProbe({
      ok: true,
      committed: true,
      gatewayId: 'gw_t1',
      statusCode: 200,
    });
    const firstOutcome = await firstRequest;
    expect(firstAttempted).toEqual(['gw_t1']);
    expect(firstOutcome.result?.gatewayId).toBe('gw_t1');
  });

  test('does not trip circuit on non-retryable errors and releases half-open probe on 400', async () => {
    const circuitBreaker = new AIRouterCircuitBreaker();
    let currentTime = 1_000;
    const tier1Node = {
      id: 'node_400',
      gatewayId: 'gw_t1',
      provider: 'openai',
      enabled: true,
      order: 0,
      weight: 100,
      circuitFailureThreshold: 1,
      circuitCooldownMs: 60_000,
      gateway: { id: 'gw_t1', modelApiKey: 'sk-t1' },
    };

    const runWithStatus = (statusCode: number) =>
      runAIRouterAttempts({
        workspaceId: 'ws_1',
        routerId: 'router_400',
        protocol: AI_ROUTER_PROTOCOLS.OPENAI_CHAT,
        requestPayload: { model: 'gpt-4o-mini', messages: [] },
        circuitBreaker,
        now: () => currentTime,
        loadRouter: async () => ({
          id: 'router_400',
          tiers: [{ id: 'tier_1', order: 0, nodes: [tier1Node] }],
        }),
        createLog: async (data) => data,
        executeAttempt: async ({ node }) => ({
          ok: statusCode < 400,
          committed: statusCode < 400,
          gatewayId: node.gatewayId,
          statusCode,
          failure:
            statusCode >= 400
              ? { message: `HTTP ${statusCode}`, errorType: 'upstream' }
              : undefined,
        }),
      });

    await runWithStatus(400);
    expect((await circuitBreaker.getStatus(tier1Node, currentTime)).state).toBe(
      'closed'
    );

    // Trip via retryable 503, wait for half-open, then hit 400 on probe.
    await runWithStatus(503);
    expect((await circuitBreaker.getStatus(tier1Node, currentTime)).state).toBe(
      'open'
    );

    currentTime += 60_000;
    await runWithStatus(400);

    // Probe lock must be released and circuit remains half-open for the next request.
    expect(await circuitBreaker.getStatus(tier1Node, currentTime)).toMatchObject({
      state: 'half-open',
      probeInFlight: false,
    });
  });

  test('falls back to the node with the earliest cooldown expiration when all tiers are cooling down', async () => {
    const circuitBreaker = new AIRouterCircuitBreaker();
    const tier1Node = {
      id: 'node_t1_late',
      gatewayId: 'gw_t1',
      provider: 'openai',
      enabled: true,
      order: 0,
      weight: 100,
      circuitFailureThreshold: 1,
      circuitCooldownMs: 60_000,
      gateway: { id: 'gw_t1', modelApiKey: 'sk-t1' },
    };
    const tier2Node = {
      id: 'node_t2_early',
      gatewayId: 'gw_t2',
      provider: 'openai',
      enabled: true,
      order: 0,
      weight: 100,
      circuitFailureThreshold: 1,
      circuitCooldownMs: 60_000,
      gateway: { id: 'gw_t2', modelApiKey: 'sk-t2' },
    };

    // Tier 2 opened earlier (cooldownUntil = 61_000) than Tier 1 (cooldownUntil = 80_000).
    await circuitBreaker.recordFailure(tier2Node, {
      now: 1_000,
      errorMessage: '503',
    });
    await circuitBreaker.recordFailure(tier1Node, {
      now: 20_000,
      errorMessage: '503',
    });

    const attempted: string[] = [];
    const outcome = await runAIRouterAttempts({
      workspaceId: 'ws_1',
      routerId: 'router_all_cooling',
      protocol: AI_ROUTER_PROTOCOLS.OPENAI_CHAT,
      requestPayload: { model: 'gpt-4o-mini', messages: [] },
      circuitBreaker,
      now: () => 25_000,
      loadRouter: async () => ({
        id: 'router_all_cooling',
        tiers: [
          { id: 'tier_1', order: 0, nodes: [tier1Node] },
          { id: 'tier_2', order: 1, nodes: [tier2Node] },
        ],
      }),
      createLog: async (data) => data,
      executeAttempt: async ({ node }) => {
        attempted.push(node.gatewayId);
        return {
          ok: true,
          committed: true,
          gatewayId: node.gatewayId,
          statusCode: 200,
        };
      },
    });

    expect(attempted).toEqual(['gw_t2']);
    expect(outcome.result?.ok).toBe(true);
    expect((await circuitBreaker.getStatus(tier2Node, 25_000)).state).toBe(
      'closed'
    );
    expect((await circuitBreaker.getStatus(tier1Node, 25_000)).state).toBe(
      'open'
    );
  });

  test('skips cooling tier 1 WebSocket candidate and falls back to earliest expiring node when all are cooling', async () => {
    const circuitBreaker = new AIRouterCircuitBreaker();
    const tier1Node = {
      id: 'ws_node_t1',
      gatewayId: 'gw_ws_t1',
      enabled: true,
      order: 0,
      provider: 'openai',
      weight: 100,
      circuitFailureThreshold: 1,
      circuitCooldownMs: 60_000,
      gateway: { id: 'gw_ws_t1', modelApiKey: 'sk-1' },
    };
    const tier2Node = {
      id: 'ws_node_t2',
      gatewayId: 'gw_ws_t2',
      enabled: true,
      order: 0,
      provider: 'custom',
      weight: 100,
      circuitFailureThreshold: 1,
      circuitCooldownMs: 60_000,
      gateway: { id: 'gw_ws_t2', modelApiKey: 'sk-2' },
    };

    vi.spyOn(prisma.aIRouter, 'findFirst').mockResolvedValue({
      id: 'router_ws_cb',
      tiers: [
        { id: 'tier_1', order: 0, nodes: [tier1Node] },
        { id: 'tier_2', order: 1, nodes: [tier2Node] },
      ],
    } as any);

    // Open tier 1 only -> skips tier 1 directly to tier 2.
    await circuitBreaker.recordFailure(tier1Node, { now: 10_000 });
    const skippingTier1 = await resolveAIRouterResponsesWebSocketCandidates({
      workspaceId: 'ws_1',
      routerId: 'router_ws_cb',
      now: () => 15_000,
      circuitBreaker,
    });

    expect(skippingTier1.map((c) => c.node.gatewayId)).toEqual(['gw_ws_t2']);
    expect(skippingTier1[0].forcedFallback).toBeUndefined();

    // Open tier 2 even later -> all cooling, fallback puts tier 1 (earliest cooldown) first.
    await circuitBreaker.recordFailure(tier2Node, { now: 20_000 });
    const allCooling = await resolveAIRouterResponsesWebSocketCandidates({
      workspaceId: 'ws_1',
      routerId: 'router_ws_cb',
      now: () => 25_000,
      circuitBreaker,
    });

    expect(allCooling.map((c) => c.node.gatewayId)).toEqual([
      'gw_ws_t1',
      'gw_ws_t2',
    ]);
    expect(allCooling.every((c) => c.forcedFallback)).toBe(true);
  });
});

describe('AI Router live streaming', () => {
  function createControllableSSEStream() {
    const encoder = new TextEncoder();
    let controller!: ReadableStreamDefaultController<Uint8Array>;
    const body = new ReadableStream<Uint8Array>({
      start(ctrl) {
        controller = ctrl;
      },
    });
    const response = new Response(body, {
      status: 200,
      headers: {
        'content-type': 'text/event-stream',
      },
    });

    return {
      response,
      push(text: string) {
        controller.enqueue(encoder.encode(text));
      },
      close() {
        controller.close();
      },
      error(cause: unknown) {
        controller.error(cause);
      },
    };
  }

  function createMockStreamRes() {
    const emitter = new EventEmitter();
    const writes: string[] = [];
    const res: EventEmitter & {
      headersSent: boolean;
      writableEnded: boolean;
      destroyed: boolean;
      statusCode: number;
      setHeader: ReturnType<typeof vi.fn>;
      flushHeaders: ReturnType<typeof vi.fn>;
      flush: ReturnType<typeof vi.fn>;
      status: ReturnType<typeof vi.fn>;
      json: ReturnType<typeof vi.fn>;
      write: ReturnType<typeof vi.fn>;
      end: ReturnType<typeof vi.fn>;
      destroy: ReturnType<typeof vi.fn>;
    } = Object.assign(emitter, {
      headersSent: false,
      writableEnded: false,
      destroyed: false,
      statusCode: 200,
      setHeader: vi.fn(),
      flushHeaders: vi.fn(() => {
        res.headersSent = true;
      }),
      flush: vi.fn(),
      status: vi.fn((code: number) => {
        res.statusCode = code;
        return res;
      }),
      json: vi.fn(),
      write: vi.fn((chunk: string | Buffer) => {
        writes.push(
          Buffer.isBuffer(chunk) ? chunk.toString('utf8') : String(chunk)
        );
        res.headersSent = true;
        return true;
      }),
      end: vi.fn((chunk?: string | Buffer) => {
        if (chunk !== undefined) {
          res.write(chunk);
        }
        res.headersSent = true;
        res.writableEnded = true;
        res.emit('finish');
        return res;
      }),
      destroy: vi.fn(() => {
        if (!res.destroyed) {
          res.destroyed = true;
          res.emit('close');
        }
        return res;
      }),
    });

    return { res, writes };
  }

  function setupGatewayMocks(args: {
    workspaceId: string;
    routerId: string;
    tiers: Array<{
      id: string;
      order: number;
      nodes: Array<{
        id: string;
        gatewayId: string;
        provider: string;
        timeoutMs?: number;
        failOnEmptyContent?: boolean;
        circuitFailureThreshold?: number;
        circuitCooldownMs?: number;
      }>;
    }>;
  }) {
    vi.spyOn(quotaAlert, 'checkQuotaAlert').mockResolvedValue();
    vi.spyOn(prisma.aIRouter, 'findFirst').mockResolvedValue({
      id: args.routerId,
      tiers: args.tiers.map((tier) => ({
        ...tier,
        nodes: tier.nodes.map((node, index) => ({
          enabled: true,
          order: index,
          weight: 100,
          modelOverride: null,
          timeoutMs: 30_000,
          retryableStatusCodes: [],
          failOnEmptyContent: false,
          ...node,
          gateway: {
            id: node.gatewayId,
            modelApiKey: `sk-${node.gatewayId}`,
          },
        })),
      })),
    } as any);
    vi.spyOn(prisma.aIGateway, 'findUnique').mockImplementation((async ({
      where,
    }: any) => ({
      id: where.id,
      workspaceId: args.workspaceId,
      modelApiKey: `sk-${where.id}`,
    })) as any);
    vi.spyOn(prisma.userApiKey, 'findUnique').mockResolvedValue({
      user: { id: `user-${args.workspaceId}` },
    } as any);
    vi.spyOn(prisma.userApiKey, 'update').mockResolvedValue({} as any);
    vi.spyOn(prisma.workspacesOnUsers, 'findFirst').mockResolvedValue({
      userId: `user-${args.workspaceId}`,
    } as any);

    let gatewayLogSeq = 0;
    vi.spyOn(prisma.aIGatewayLogs, 'create').mockImplementation((async ({
      data,
    }: any) => ({
      id: `gw-log-${++gatewayLogSeq}`,
      ...data,
    })) as any);
    const updateGatewayLog = vi
      .spyOn(prisma.aIGatewayLogs, 'update')
      .mockResolvedValue({} as any);
    const createRouterLog = vi
      .spyOn(prisma.aIRouterLogs, 'create')
      .mockImplementation((async ({ data }: any) => ({
        id: `router-log-${args.routerId}`,
        ...data,
      })) as any);

    return { createRouterLog, updateGatewayLog };
  }

  test('streams OpenAI chat chunks live after the first valid output delta', async () => {
    const { createRouterLog } = setupGatewayMocks({
      workspaceId: 'ws-live-openai-chat',
      routerId: 'router-live-openai-chat',
      tiers: [
        {
          id: 'tier-1',
          order: 0,
          nodes: [
            {
              id: 'node-openai-1',
              gatewayId: 'gw-live-openai-1',
              provider: 'openai',
            },
          ],
        },
      ],
    });
    const upstreamStream = createControllableSSEStream();
    vi.spyOn(OpenAI.prototype as any, 'fetchWithTimeout').mockResolvedValue(
      upstreamStream.response
    );

    const { res, writes } = createMockStreamRes();
    const handler = buildAIRouterOpenAIChatHandler();
    const handlerPromise = handler(
      {
        params: {
          workspaceId: 'ws-live-openai-chat',
          routerId: 'router-live-openai-chat',
        },
        headers: {
          authorization: 'Bearer tianji-key',
        },
        body: {
          model: 'gpt-4o-mini',
          messages: [{ role: 'user', content: 'Hola' }],
          stream: true,
        },
      } as any,
      res as any,
      vi.fn()
    );

    // Role-only opening chunk stays buffered before commit.
    upstreamStream.push(
      'data: {"id":"chatcmpl-1","object":"chat.completion.chunk","created":1,"model":"gpt-4o-mini","choices":[{"index":0,"delta":{"role":"assistant","content":""},"finish_reason":null}]}\n\n'
    );
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(writes).toEqual([AI_GATEWAY_STREAM_HEARTBEAT]);

    // First real content delta commits immediately and flushes prefix + chunk.
    upstreamStream.push(
      'data: {"id":"chatcmpl-1","object":"chat.completion.chunk","created":1,"model":"gpt-4o-mini","choices":[{"index":0,"delta":{"content":"Hola"},"finish_reason":null}]}\n\n'
    );
    await vi.waitFor(() => {
      expect(writes.join('')).toContain('"content":"Hola"');
    });
    expect(writes.join('')).toContain('"role":"assistant"');
    expect(res.end).not.toHaveBeenCalled();
    expect(res.flush).toHaveBeenCalled();
    // Inner initial heartbeat should not duplicate the outer initial heartbeat.
    expect(writes.filter((item) => item === AI_GATEWAY_STREAM_HEARTBEAT)).toHaveLength(
      1
    );

    // Subsequent chunks stream incrementally before the stream finishes.
    upstreamStream.push(
      'data: {"id":"chatcmpl-1","object":"chat.completion.chunk","created":1,"model":"gpt-4o-mini","choices":[{"index":0,"delta":{"content":" mundo"},"finish_reason":"stop"}]}\n\n'
    );
    await vi.waitFor(() => {
      expect(writes.join('')).toContain('"content":" mundo"');
    });
    expect(res.end).not.toHaveBeenCalled();

    upstreamStream.push('data: [DONE]\n\n');
    upstreamStream.close();
    await handlerPromise;

    expect(writes.join('')).toContain('data: [DONE]\n\n');
    expect(res.end).toHaveBeenCalledTimes(1);
    expect(createRouterLog).toHaveBeenCalledWith({
      data: expect.objectContaining({
        status: AIRouterLogsStatus.Success,
        finalGatewayId: 'gw-live-openai-1',
        attemptCount: 1,
      }),
    });
  });

  test('streams Anthropic messages live across split raw SSE chunks', async () => {
    const { createRouterLog } = setupGatewayMocks({
      workspaceId: 'ws-live-anthropic',
      routerId: 'router-live-anthropic',
      tiers: [
        {
          id: 'tier-1',
          order: 0,
          nodes: [
            {
              id: 'node-anthropic-1',
              gatewayId: 'gw-live-anthropic-1',
              provider: 'anthropic',
            },
          ],
        },
      ],
    });
    const upstreamStream = createControllableSSEStream();
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(upstreamStream.response));

    const { res, writes } = createMockStreamRes();
    const handler = buildAIRouterAnthropicMessagesHandler();
    const handlerPromise = handler(
      {
        params: {
          workspaceId: 'ws-live-anthropic',
          routerId: 'router-live-anthropic',
        },
        headers: {
          'x-api-key': 'tianji-key',
        },
        body: {
          model: 'claude-3-5-haiku-latest',
          max_tokens: 64,
          messages: [{ role: 'user', content: 'Hola' }],
          stream: true,
        },
      } as any,
      res as any,
      vi.fn()
    );

    upstreamStream.push(
      'event: message_start\ndata: {"type":"message_start","message":{"id":"msg_1","model":"claude-3-5-haiku-latest"}}\n\n'
    );
    upstreamStream.push(
      'event: content_block_delta\ndata: {"type":"content_block_delta","delta":{"type":"text_delta",'
    );
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(writes).toEqual([AI_GATEWAY_STREAM_HEARTBEAT]);

    // Completing the split JSON line commits and flushes exact raw prefix bytes.
    upstreamStream.push('"text":"Buenos"}}\n\n');
    await vi.waitFor(() => {
      expect(writes.join('')).toContain('"text":"Buenos"');
    });
    expect(writes.join('')).toContain('event: message_start');
    expect(res.end).not.toHaveBeenCalled();

    upstreamStream.push(
      'event: content_block_delta\ndata: {"type":"content_block_delta","delta":{"type":"text_delta","text":" dias"}}\n\n'
    );
    await vi.waitFor(() => {
      expect(writes.join('')).toContain('"text":" dias"');
    });
    expect(res.end).not.toHaveBeenCalled();

    upstreamStream.push('event: message_stop\ndata: {"type":"message_stop"}\n\n');
    upstreamStream.close();
    await handlerPromise;

    expect(writes.join('')).toContain('event: message_stop');
    expect(res.end).toHaveBeenCalledTimes(1);
    expect(createRouterLog).toHaveBeenCalledWith({
      data: expect.objectContaining({
        status: AIRouterLogsStatus.Success,
        finalGatewayId: 'gw-live-anthropic-1',
        attemptCount: 1,
      }),
    });
  });

  test('streams OpenAI responses events live once output text starts', async () => {
    const { createRouterLog } = setupGatewayMocks({
      workspaceId: 'ws-live-responses',
      routerId: 'router-live-responses',
      tiers: [
        {
          id: 'tier-1',
          order: 0,
          nodes: [
            {
              id: 'node-responses-1',
              gatewayId: 'gw-live-responses-1',
              provider: 'openai',
            },
          ],
        },
      ],
    });
    const upstreamStream = createControllableSSEStream();
    vi.spyOn(OpenAI.prototype as any, 'fetchWithTimeout').mockResolvedValue(
      upstreamStream.response
    );

    const { res, writes } = createMockStreamRes();
    const handler = buildAIRouterOpenAIResponsesHandler();
    const handlerPromise = handler(
      {
        params: {
          workspaceId: 'ws-live-responses',
          routerId: 'router-live-responses',
        },
        headers: {
          authorization: 'Bearer tianji-key',
        },
        body: {
          model: 'gpt-4o-mini',
          input: 'Hola',
          stream: true,
        },
      } as any,
      res as any,
      vi.fn()
    );

    upstreamStream.push(
      'data: {"type":"response.created","response":{"id":"resp_1","status":"in_progress"}}\n\n'
    );
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(writes).toEqual([AI_GATEWAY_STREAM_HEARTBEAT]);

    upstreamStream.push(
      'data: {"type":"response.output_text.delta","delta":"Uno"}\n\n'
    );
    await vi.waitFor(() => {
      expect(writes.join('')).toContain('"delta":"Uno"');
    });
    expect(writes.join('')).toContain('"type":"response.created"');
    expect(res.end).not.toHaveBeenCalled();

    upstreamStream.push(
      'data: {"type":"response.output_text.delta","delta":" dos"}\n\n'
    );
    upstreamStream.push(
      'data: {"type":"response.completed","response":{"id":"resp_1","status":"completed","output_text":"Uno dos"}}\n\n'
    );
    upstreamStream.push('data: [DONE]\n\n');
    upstreamStream.close();
    await handlerPromise;

    expect(writes.join('')).toContain('"delta":" dos"');
    expect(res.end).toHaveBeenCalledTimes(1);
    expect(createRouterLog).toHaveBeenCalledWith({
      data: expect.objectContaining({
        status: AIRouterLogsStatus.Success,
        finalGatewayId: 'gw-live-responses-1',
      }),
    });
  });

  test('fails over before commit when tier 1 returns an SSE error after an empty role chunk', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const { createRouterLog } = setupGatewayMocks({
      workspaceId: 'ws-live-failover-error',
      routerId: 'router-live-failover-error',
      tiers: [
        {
          id: 'tier-1',
          order: 0,
          nodes: [
            {
              id: 'node-err-1',
              gatewayId: 'gw-err-1',
              provider: 'openai',
            },
          ],
        },
        {
          id: 'tier-2',
          order: 1,
          nodes: [
            {
              id: 'node-ok-2',
              gatewayId: 'gw-ok-2',
              provider: 'openai',
            },
          ],
        },
      ],
    });
    const backupStream = createControllableSSEStream();
    const fetchMock = vi
      .spyOn(OpenAI.prototype as any, 'fetchWithTimeout')
      .mockResolvedValueOnce(
        new Response(
          'data: {"id":"c1","object":"chat.completion.chunk","created":1,"model":"gpt-4o-mini","choices":[{"index":0,"delta":{"role":"assistant","content":""}}]}\n\n' +
            'data: {"error":{"message":"upstream overloaded"}}\n\n' +
            'data: [DONE]\n\n',
          {
            status: 200,
            headers: { 'content-type': 'text/event-stream' },
          }
        )
      )
      .mockResolvedValueOnce(backupStream.response);

    const { res, writes } = createMockStreamRes();
    const handler = buildAIRouterOpenAIChatHandler();
    const handlerPromise = handler(
      {
        params: {
          workspaceId: 'ws-live-failover-error',
          routerId: 'router-live-failover-error',
        },
        headers: {
          authorization: 'Bearer tianji-key',
        },
        body: {
          model: 'gpt-4o-mini',
          messages: [{ role: 'user', content: 'Hola' }],
          stream: true,
        },
      } as any,
      res as any,
      vi.fn()
    );

    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    expect(writes).toEqual([AI_GATEWAY_STREAM_HEARTBEAT]);

    backupStream.push(
      'data: {"id":"c2","object":"chat.completion.chunk","created":1,"model":"gpt-4o-mini","choices":[{"index":0,"delta":{"content":"Recuperado"}}]}\n\n'
    );
    await vi.waitFor(() => {
      expect(writes.join('')).toContain('"content":"Recuperado"');
    });
    expect(writes.join('')).not.toContain('upstream overloaded');
    expect(res.end).not.toHaveBeenCalled();

    backupStream.push('data: [DONE]\n\n');
    backupStream.close();
    await handlerPromise;

    expect(res.end).toHaveBeenCalledTimes(1);
    expect(createRouterLog).toHaveBeenCalledWith({
      data: expect.objectContaining({
        status: AIRouterLogsStatus.Success,
        finalGatewayId: 'gw-ok-2',
        attemptGatewayIds: ['gw-err-1', 'gw-ok-2'],
        attemptCount: 2,
      }),
    });
  });

  test('preserves failOnEmptyContent failover on streaming and commits live on first non-whitespace token', async () => {
    const { createRouterLog } = setupGatewayMocks({
      workspaceId: 'ws-live-empty-failover',
      routerId: 'router-live-empty-failover',
      tiers: [
        {
          id: 'tier-1',
          order: 0,
          nodes: [
            {
              id: 'node-empty-1',
              gatewayId: 'gw-empty-1',
              provider: 'openai',
              failOnEmptyContent: true,
            },
          ],
        },
        {
          id: 'tier-2',
          order: 1,
          nodes: [
            {
              id: 'node-nonempty-2',
              gatewayId: 'gw-nonempty-2',
              provider: 'openai',
              failOnEmptyContent: true,
            },
          ],
        },
      ],
    });
    const backupStream = createControllableSSEStream();
    const fetchMock = vi
      .spyOn(OpenAI.prototype as any, 'fetchWithTimeout')
      .mockResolvedValueOnce(
        new Response(
          'data: {"id":"c1","object":"chat.completion.chunk","created":1,"model":"gpt-4o-mini","choices":[{"index":0,"delta":{"role":"assistant","content":""}}]}\n\n' +
            'data: {"id":"c1","object":"chat.completion.chunk","created":1,"model":"gpt-4o-mini","choices":[{"index":0,"delta":{"content":"   \\n"}}]}\n\n' +
            'data: [DONE]\n\n',
          {
            status: 200,
            headers: { 'content-type': 'text/event-stream' },
          }
        )
      )
      .mockResolvedValueOnce(backupStream.response);

    const { res, writes } = createMockStreamRes();
    const handler = buildAIRouterOpenAIChatHandler();
    const handlerPromise = handler(
      {
        params: {
          workspaceId: 'ws-live-empty-failover',
          routerId: 'router-live-empty-failover',
        },
        headers: {
          authorization: 'Bearer tianji-key',
        },
        body: {
          model: 'gpt-4o-mini',
          messages: [{ role: 'user', content: 'Hola' }],
          stream: true,
        },
      } as any,
      res as any,
      vi.fn()
    );

    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));

    // Leading whitespace stays buffered while failOnEmptyContent is enabled.
    backupStream.push(
      'data: {"id":"c2","object":"chat.completion.chunk","created":1,"model":"gpt-4o-mini","choices":[{"index":0,"delta":{"content":" "}}]}\n\n'
    );
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(writes).toEqual([AI_GATEWAY_STREAM_HEARTBEAT]);

    // First non-whitespace token commits immediately and preserves the leading space chunk.
    backupStream.push(
      'data: {"id":"c2","object":"chat.completion.chunk","created":1,"model":"gpt-4o-mini","choices":[{"index":0,"delta":{"content":"Listo"}}]}\n\n'
    );
    await vi.waitFor(() => {
      expect(writes.join('')).toContain('"content":"Listo"');
    });
    expect(writes.join('')).toContain('"content":" "');
    expect(res.end).not.toHaveBeenCalled();

    backupStream.push(
      'data: {"id":"c2","object":"chat.completion.chunk","created":1,"model":"gpt-4o-mini","choices":[{"index":0,"delta":{"content":"!"}}]}\n\n'
    );
    backupStream.push('data: [DONE]\n\n');
    backupStream.close();
    await handlerPromise;

    expect(writes.join('')).toContain('"content":"!"');
    expect(res.end).toHaveBeenCalledTimes(1);
    expect(createRouterLog).toHaveBeenCalledWith({
      data: expect.objectContaining({
        status: AIRouterLogsStatus.Success,
        finalGatewayId: 'gw-nonempty-2',
        attemptGatewayIds: ['gw-empty-1', 'gw-nonempty-2'],
        attemptCount: 2,
      }),
    });
  });

  test('replays a completed empty stream when failOnEmptyContent is disabled', async () => {
    setupGatewayMocks({
      workspaceId: 'ws-live-empty-allowed',
      routerId: 'router-live-empty-allowed',
      tiers: [
        {
          id: 'tier-1',
          order: 0,
          nodes: [
            {
              id: 'node-empty-ok',
              gatewayId: 'gw-empty-ok',
              provider: 'openai',
              failOnEmptyContent: false,
            },
          ],
        },
      ],
    });
    vi.spyOn(OpenAI.prototype as any, 'fetchWithTimeout').mockResolvedValue(
      new Response(
        'data: {"id":"c1","object":"chat.completion.chunk","created":1,"model":"gpt-4o-mini","choices":[{"index":0,"delta":{"role":"assistant","content":""},"finish_reason":"stop"}]}\n\n' +
          'data: [DONE]\n\n',
        {
          status: 200,
          headers: { 'content-type': 'text/event-stream' },
        }
      )
    );

    const { res, writes } = createMockStreamRes();
    await buildAIRouterOpenAIChatHandler()(
      {
        params: {
          workspaceId: 'ws-live-empty-allowed',
          routerId: 'router-live-empty-allowed',
        },
        headers: {
          authorization: 'Bearer tianji-key',
        },
        body: {
          model: 'gpt-4o-mini',
          messages: [{ role: 'user', content: 'Hola' }],
          stream: true,
        },
      } as any,
      res as any,
      vi.fn()
    );

    expect(writes.join('')).toContain('"role":"assistant"');
    expect(writes.join('')).toContain('data: [DONE]\n\n');
    expect(res.end).toHaveBeenCalledTimes(1);
  });

  test('cancels pre-commit timeout once live streaming starts and keeps inner keepalive working', async () => {
    vi.useFakeTimers();
    const { createRouterLog } = setupGatewayMocks({
      workspaceId: 'ws-live-timeout-cancel',
      routerId: 'router-live-timeout-cancel',
      tiers: [
        {
          id: 'tier-1',
          order: 0,
          nodes: [
            {
              id: 'node-long-stream',
              gatewayId: 'gw-long-stream',
              provider: 'anthropic',
              timeoutMs: 10_000,
            },
          ],
        },
      ],
    });
    const upstreamStream = createControllableSSEStream();
    const fetchMock = vi.fn().mockResolvedValue(upstreamStream.response);
    vi.stubGlobal('fetch', fetchMock);

    const { res, writes } = createMockStreamRes();
    const handlerPromise = buildAIRouterAnthropicMessagesHandler()(
      {
        params: {
          workspaceId: 'ws-live-timeout-cancel',
          routerId: 'router-live-timeout-cancel',
        },
        headers: {
          'x-api-key': 'tianji-key',
        },
        body: {
          model: 'claude-3-5-haiku-latest',
          max_tokens: 64,
          messages: [{ role: 'user', content: 'Hola' }],
          stream: true,
        },
      } as any,
      res as any,
      vi.fn()
    );

    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledOnce());

    await vi.advanceTimersByTimeAsync(1_000);
    upstreamStream.push(
      'event: content_block_delta\ndata: {"type":"content_block_delta","delta":{"type":"text_delta","text":"Inicio"}}\n\n'
    );
    await vi.waitFor(() => {
      expect(writes.join('')).toContain('"text":"Inicio"');
    });

    // Advance well past the 10s pre-commit timeout; stream must remain alive
    // and only the inner keepalive (not the stopped outer one) should tick.
    await vi.advanceTimersByTimeAsync(30_000);
    expect(res.end).not.toHaveBeenCalled();
    expect(
      writes.filter((item) => item === AI_GATEWAY_STREAM_HEARTBEAT)
    ).toHaveLength(2);

    upstreamStream.push(
      'event: content_block_delta\ndata: {"type":"content_block_delta","delta":{"type":"text_delta","text":" fin"}}\n\n' +
        'event: message_stop\ndata: {"type":"message_stop"}\n\n'
    );
    upstreamStream.close();
    await handlerPromise;

    expect(writes.join('')).toContain('"text":" fin"');
    expect(res.end).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
    expect(createRouterLog).toHaveBeenCalledWith({
      data: expect.objectContaining({
        status: AIRouterLogsStatus.Success,
        finalGatewayId: 'gw-long-stream',
      }),
    });
  });

  test('stops failover and logs Partial when an upstream stream errors after commit', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const { createRouterLog } = setupGatewayMocks({
      workspaceId: 'ws-live-midstream-error',
      routerId: 'router-live-midstream-error',
      tiers: [
        {
          id: 'tier-1',
          order: 0,
          nodes: [
            {
              id: 'node-mid-1',
              gatewayId: 'gw-mid-1',
              provider: 'openai',
              circuitFailureThreshold: 1,
              circuitCooldownMs: 60_000,
            },
          ],
        },
        {
          id: 'tier-2',
          order: 1,
          nodes: [
            {
              id: 'node-mid-2',
              gatewayId: 'gw-mid-2',
              provider: 'openai',
            },
          ],
        },
      ],
    });
    const upstreamStream = createControllableSSEStream();
    const fetchMock = vi
      .spyOn(OpenAI.prototype as any, 'fetchWithTimeout')
      .mockResolvedValue(upstreamStream.response);

    const { res, writes } = createMockStreamRes();
    const handlerPromise = buildAIRouterOpenAIChatHandler()(
      {
        params: {
          workspaceId: 'ws-live-midstream-error',
          routerId: 'router-live-midstream-error',
        },
        headers: {
          authorization: 'Bearer tianji-key',
        },
        body: {
          model: 'gpt-4o-mini',
          messages: [{ role: 'user', content: 'Hola' }],
          stream: true,
        },
      } as any,
      res as any,
      vi.fn()
    );

    upstreamStream.push(
      'data: {"id":"c1","object":"chat.completion.chunk","created":1,"model":"gpt-4o-mini","choices":[{"index":0,"delta":{"content":"Parte 1"}}]}\n\n'
    );
    await vi.waitFor(() => {
      expect(writes.join('')).toContain('"content":"Parte 1"');
    });

    upstreamStream.error(new Error('upstream connection dropped'));
    await handlerPromise;

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(writes.join('')).toContain('upstream connection dropped');
    expect(res.end).toHaveBeenCalledTimes(1);
    expect(createRouterLog).toHaveBeenCalledWith({
      data: expect.objectContaining({
        status: AIRouterLogsStatus.Partial,
        finalGatewayId: 'gw-mid-1',
        attemptGatewayIds: ['gw-mid-1'],
        attemptCount: 1,
      }),
    });

    const [status] = await getAIRouterNodeCircuitStatuses([
      {
        id: 'node-mid-1',
        routerId: 'router-live-midstream-error',
        circuitFailureThreshold: 1,
        circuitCooldownMs: 60_000,
      },
    ]);
    expect(status.state).toBe('open');
  });

  test('stops failover without tripping the circuit when the client disconnects before commit', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const { createRouterLog } = setupGatewayMocks({
      workspaceId: 'ws-live-client-abort',
      routerId: 'router-live-client-abort',
      tiers: [
        {
          id: 'tier-1',
          order: 0,
          nodes: [
            {
              id: 'node-abort-1',
              gatewayId: 'gw-abort-1',
              provider: 'anthropic',
              circuitFailureThreshold: 1,
              circuitCooldownMs: 60_000,
            },
          ],
        },
        {
          id: 'tier-2',
          order: 1,
          nodes: [
            {
              id: 'node-abort-2',
              gatewayId: 'gw-abort-2',
              provider: 'anthropic',
            },
          ],
        },
      ],
    });
    const upstreamStream = createControllableSSEStream();
    const fetchMock = vi.fn().mockResolvedValue(upstreamStream.response);
    vi.stubGlobal('fetch', fetchMock);

    const { res } = createMockStreamRes();
    const handlerPromise = buildAIRouterAnthropicMessagesHandler()(
      {
        params: {
          workspaceId: 'ws-live-client-abort',
          routerId: 'router-live-client-abort',
        },
        headers: {
          'x-api-key': 'tianji-key',
        },
        body: {
          model: 'claude-3-5-haiku-latest',
          max_tokens: 64,
          messages: [{ role: 'user', content: 'Hola' }],
          stream: true,
        },
      } as any,
      res as any,
      vi.fn()
    );

    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledOnce());
    const signal = fetchMock.mock.calls[0]?.[1]?.signal as
      | AbortSignal
      | undefined;
    expect(signal).toBeInstanceOf(AbortSignal);
    expect(signal?.aborted).toBe(false);

    // Destroying the client response must abort the upstream stream and settle
    // the router handler without waiting for the upstream to close on its own.
    res.destroy();
    await handlerPromise;

    expect(signal?.aborted).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(createRouterLog).toHaveBeenCalledWith({
      data: expect.objectContaining({
        status: AIRouterLogsStatus.Failed,
        attemptGatewayIds: ['gw-abort-1'],
        attemptCount: 1,
      }),
    });

    const [status] = await getAIRouterNodeCircuitStatuses([
      {
        id: 'node-abort-1',
        routerId: 'router-live-client-abort',
        circuitFailureThreshold: 1,
        circuitCooldownMs: 60_000,
      },
    ]);
    expect(status.state).toBe('closed');
    expect(status.consecutiveFailures).toBe(0);
  });

  test('destroys client response without failover when an Anthropic stream breaks mid-event after commit', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const { createRouterLog } = setupGatewayMocks({
      workspaceId: 'ws-live-anthropic-mid-event',
      routerId: 'router-live-anthropic-mid-event',
      tiers: [
        {
          id: 'tier-1',
          order: 0,
          nodes: [
            {
              id: 'node-anth-mid-1',
              gatewayId: 'gw-anth-mid-1',
              provider: 'anthropic',
            },
          ],
        },
        {
          id: 'tier-2',
          order: 1,
          nodes: [
            {
              id: 'node-anth-mid-2',
              gatewayId: 'gw-anth-mid-2',
              provider: 'anthropic',
            },
          ],
        },
      ],
    });
    const upstreamStream = createControllableSSEStream();
    const fetchMock = vi.fn().mockResolvedValue(upstreamStream.response);
    vi.stubGlobal('fetch', fetchMock);

    const { res, writes } = createMockStreamRes();
    const handlerPromise = buildAIRouterAnthropicMessagesHandler()(
      {
        params: {
          workspaceId: 'ws-live-anthropic-mid-event',
          routerId: 'router-live-anthropic-mid-event',
        },
        headers: {
          'x-api-key': 'tianji-key',
        },
        body: {
          model: 'claude-3-5-haiku-latest',
          max_tokens: 64,
          messages: [{ role: 'user', content: 'Hola' }],
          stream: true,
        },
      } as any,
      res as any,
      vi.fn()
    );

    upstreamStream.push(
      'event: content_block_delta\ndata: {"type":"content_block_delta","delta":{"type":"text_delta","text":"Hola"}}\n\n'
    );
    await vi.waitFor(() => {
      expect(writes.join('')).toContain('"text":"Hola"');
    });

    // End in the middle of the next SSE frame so Anthropic handler must destroy res.
    upstreamStream.push(
      'event: content_block_delta\ndata: {"type":"content_block_delta","delta":{"text":"cut'
    );
    upstreamStream.close();
    await handlerPromise;

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(res.destroy).toHaveBeenCalledTimes(1);
    expect(res.end).not.toHaveBeenCalled();
    expect(writes.join('')).not.toContain('event: error');
    expect(createRouterLog).toHaveBeenCalledWith({
      data: expect.objectContaining({
        status: AIRouterLogsStatus.Partial,
        finalGatewayId: 'gw-anth-mid-1',
        attemptCount: 1,
      }),
    });
  });

  test.each([false, true])(
    'handles reasoning deltas live based on failOnEmptyContent=%s',
    async (failOnEmptyContent) => {
      const workspaceId = `ws-live-reasoning-${failOnEmptyContent}`;
      const routerId = `router-live-reasoning-${failOnEmptyContent}`;
      const { updateGatewayLog } = setupGatewayMocks({
        workspaceId,
        routerId,
        tiers: [
          {
            id: 'tier-1',
            order: 0,
            nodes: [
              {
                id: `node-reasoning-${failOnEmptyContent}`,
                gatewayId: `gw-reasoning-${failOnEmptyContent}`,
                provider: 'openai',
                failOnEmptyContent,
              },
            ],
          },
        ],
      });
      const upstreamStream = createControllableSSEStream();
      vi.spyOn(OpenAI.prototype as any, 'fetchWithTimeout').mockResolvedValue(
        upstreamStream.response
      );

      const { res, writes } = createMockStreamRes();
      const handlerPromise = buildAIRouterOpenAIChatHandler()(
        {
          params: { workspaceId, routerId },
          headers: { authorization: 'Bearer tianji-key' },
          body: {
            model: 'deepseek-reasoner',
            messages: [{ role: 'user', content: 'Hola' }],
            stream: true,
          },
        } as any,
        res as any,
        vi.fn()
      );

      upstreamStream.push(
        'data: {"id":"c1","object":"chat.completion.chunk","created":1,"model":"deepseek-reasoner","choices":[{"index":0,"delta":{"reasoning_content":"pensando"}}]}\n\n'
      );

      if (failOnEmptyContent) {
        await new Promise((resolve) => setTimeout(resolve, 20));
        expect(writes).toEqual([AI_GATEWAY_STREAM_HEARTBEAT]);

        upstreamStream.push(
          'data: {"id":"c1","object":"chat.completion.chunk","created":1,"model":"deepseek-reasoner","choices":[{"index":0,"delta":{"content":"Respuesta"}}]}\n\n'
        );
        await vi.waitFor(() => {
          expect(writes.join('')).toContain('"content":"Respuesta"');
        });
        expect(writes.join('')).toContain('"reasoning_content":"pensando"');
      } else {
        await vi.waitFor(() => {
          expect(writes.join('')).toContain('"reasoning_content":"pensando"');
        });
        expect(res.end).not.toHaveBeenCalled();

        upstreamStream.push(
          'data: {"id":"c1","object":"chat.completion.chunk","created":1,"model":"deepseek-reasoner","choices":[{"index":0,"delta":{"content":"Respuesta"}}]}\n\n'
        );
      }

      upstreamStream.push('data: [DONE]\n\n');
      upstreamStream.close();
      await handlerPromise;

      expect(writes.join('')).toContain('"content":"Respuesta"');
      expect(res.end).toHaveBeenCalledTimes(1);
      await vi.waitFor(() => expect(updateGatewayLog).toHaveBeenCalledTimes(1));
    }
  );

  test('does not fail over or trip the circuit on non-retryable streaming HTTP 400 errors', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const { createRouterLog, updateGatewayLog } = setupGatewayMocks({
      workspaceId: 'ws-live-stream-400',
      routerId: 'router-live-stream-400',
      tiers: [
        {
          id: 'tier-1',
          order: 0,
          nodes: [
            {
              id: 'node-400-1',
              gatewayId: 'gw-400-1',
              provider: 'openai',
              circuitFailureThreshold: 1,
              circuitCooldownMs: 60_000,
            },
          ],
        },
        {
          id: 'tier-2',
          order: 1,
          nodes: [
            {
              id: 'node-400-2',
              gatewayId: 'gw-400-2',
              provider: 'openai',
            },
          ],
        },
      ],
    });
    const fetchMock = vi
      .spyOn(OpenAI.prototype as any, 'fetchWithTimeout')
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            error: {
              message: 'context length exceeded',
              type: 'invalid_request_error',
            },
          }),
          {
            status: 400,
            headers: { 'content-type': 'application/json' },
          }
        )
      );

    const { res, writes } = createMockStreamRes();
    await buildAIRouterOpenAIChatHandler()(
      {
        params: {
          workspaceId: 'ws-live-stream-400',
          routerId: 'router-live-stream-400',
        },
        headers: {
          authorization: 'Bearer tianji-key',
        },
        body: {
          model: 'gpt-4o-mini',
          messages: [{ role: 'user', content: 'Hola' }],
          stream: true,
        },
      } as any,
      res as any,
      vi.fn()
    );

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(writes.join('')).toContain('context length exceeded');
    expect(res.end).toHaveBeenCalledTimes(1);
    expect(createRouterLog).toHaveBeenCalledWith({
      data: expect.objectContaining({
        status: AIRouterLogsStatus.Failed,
        finalGatewayId: 'gw-400-1',
        attemptCount: 1,
        attemptErrors: [
          expect.objectContaining({
            gatewayId: 'gw-400-1',
            statusCode: 400,
            retryable: false,
          }),
        ],
      }),
    });

    const [status] = await getAIRouterNodeCircuitStatuses([
      {
        id: 'node-400-1',
        routerId: 'router-live-stream-400',
        circuitFailureThreshold: 1,
        circuitCooldownMs: 60_000,
      },
    ]);
    expect(status.state).toBe('closed');
    expect(status.consecutiveFailures).toBe(0);
    await vi.waitFor(() => expect(updateGatewayLog).toHaveBeenCalledTimes(1));
  });

  test('fails over and records circuit failure on retryable streaming HTTP 429 errors', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const { createRouterLog, updateGatewayLog } = setupGatewayMocks({
      workspaceId: 'ws-live-stream-429',
      routerId: 'router-live-stream-429',
      tiers: [
        {
          id: 'tier-1',
          order: 0,
          nodes: [
            {
              id: 'node-429-1',
              gatewayId: 'gw-429-1',
              provider: 'anthropic',
              circuitFailureThreshold: 1,
              circuitCooldownMs: 60_000,
            },
          ],
        },
        {
          id: 'tier-2',
          order: 1,
          nodes: [
            {
              id: 'node-429-2',
              gatewayId: 'gw-429-2',
              provider: 'anthropic',
            },
          ],
        },
      ],
    });
    const backupStream = createControllableSSEStream();
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            type: 'error',
            error: { type: 'rate_limit_error', message: 'rate limited' },
          }),
          {
            status: 429,
            headers: { 'content-type': 'application/json' },
          }
        )
      )
      .mockResolvedValueOnce(backupStream.response);
    vi.stubGlobal('fetch', fetchMock);

    const { res, writes } = createMockStreamRes();
    const handlerPromise = buildAIRouterAnthropicMessagesHandler()(
      {
        params: {
          workspaceId: 'ws-live-stream-429',
          routerId: 'router-live-stream-429',
        },
        headers: {
          'x-api-key': 'tianji-key',
        },
        body: {
          model: 'claude-3-5-haiku-latest',
          max_tokens: 64,
          messages: [{ role: 'user', content: 'Hola' }],
          stream: true,
        },
      } as any,
      res as any,
      vi.fn()
    );

    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));

    backupStream.push(
      'event: content_block_delta\ndata: {"type":"content_block_delta","delta":{"type":"text_delta","text":"Respaldo"}}\n\n' +
        'event: message_stop\ndata: {"type":"message_stop"}\n\n'
    );
    backupStream.close();
    await handlerPromise;

    expect(writes.join('')).toContain('"text":"Respaldo"');
    expect(res.end).toHaveBeenCalledTimes(1);
    expect(createRouterLog).toHaveBeenCalledWith({
      data: expect.objectContaining({
        status: AIRouterLogsStatus.Success,
        finalGatewayId: 'gw-429-2',
        attemptCount: 2,
        attemptErrors: [
          expect.objectContaining({
            gatewayId: 'gw-429-1',
            statusCode: 429,
            retryable: true,
          }),
          expect.objectContaining({
            gatewayId: 'gw-429-2',
            statusCode: 200,
            retryable: false,
          }),
        ],
      }),
    });

    const [status] = await getAIRouterNodeCircuitStatuses([
      {
        id: 'node-429-1',
        routerId: 'router-live-stream-429',
        circuitFailureThreshold: 1,
        circuitCooldownMs: 60_000,
      },
    ]);
    expect(status.state).toBe('open');
    await vi.waitFor(() => expect(updateGatewayLog).toHaveBeenCalledTimes(2));
  });

  test('aborts the upstream request signal on pre-commit timeout and fails over cleanly', async () => {
    vi.useFakeTimers();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const { createRouterLog } = setupGatewayMocks({
      workspaceId: 'ws-live-timeout-abort',
      routerId: 'router-live-timeout-abort',
      tiers: [
        {
          id: 'tier-1',
          order: 0,
          nodes: [
            {
              id: 'node-slow-1',
              gatewayId: 'gw-slow-1',
              provider: 'anthropic',
              timeoutMs: 5_000,
            },
          ],
        },
        {
          id: 'tier-2',
          order: 1,
          nodes: [
            {
              id: 'node-fast-2',
              gatewayId: 'gw-fast-2',
              provider: 'anthropic',
            },
          ],
        },
      ],
    });
    let firstSignal: AbortSignal | undefined;
    const fetchMock = vi
      .fn()
      .mockImplementationOnce(
        (_url: string, init?: RequestInit) =>
          new Promise<Response>((_resolve, reject) => {
            firstSignal = init?.signal ?? undefined;
            firstSignal?.addEventListener('abort', () => {
              reject(firstSignal?.reason ?? new Error('aborted'));
            });
          })
      )
      .mockResolvedValueOnce(
        new Response(
          'event: content_block_delta\ndata: {"type":"content_block_delta","delta":{"type":"text_delta","text":"Rapido"}}\n\n' +
            'event: message_stop\ndata: {"type":"message_stop"}\n\n',
          {
            status: 200,
            headers: { 'content-type': 'text/event-stream' },
          }
        )
      );
    vi.stubGlobal('fetch', fetchMock);

    const { res, writes } = createMockStreamRes();
    const handlerPromise = buildAIRouterAnthropicMessagesHandler()(
      {
        params: {
          workspaceId: 'ws-live-timeout-abort',
          routerId: 'router-live-timeout-abort',
        },
        headers: {
          'x-api-key': 'tianji-key',
        },
        body: {
          model: 'claude-3-5-haiku-latest',
          max_tokens: 64,
          messages: [{ role: 'user', content: 'Hola' }],
          stream: true,
        },
      } as any,
      res as any,
      vi.fn()
    );

    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    expect(firstSignal?.aborted).toBe(false);

    await vi.advanceTimersByTimeAsync(5_000);
    await handlerPromise;

    expect(firstSignal?.aborted).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(writes.join('')).toContain('"text":"Rapido"');
    expect(res.end).toHaveBeenCalledTimes(1);
    const writesAfterEnd = writes.length;
    await vi.advanceTimersByTimeAsync(50_000);
    expect(writes).toHaveLength(writesAfterEnd);
    expect(vi.getTimerCount()).toBe(0);
    expect(createRouterLog).toHaveBeenCalledWith({
      data: expect.objectContaining({
        status: AIRouterLogsStatus.Success,
        finalGatewayId: 'gw-fast-2',
        attemptCount: 2,
      }),
    });
  });

  test('gates the single router keepalive at Anthropic event boundaries after commit', async () => {
    vi.useFakeTimers();
    const { updateGatewayLog } = setupGatewayMocks({
      workspaceId: 'ws-live-anthropic-boundary-ping',
      routerId: 'router-live-anthropic-boundary-ping',
      tiers: [
        {
          id: 'tier-1',
          order: 0,
          nodes: [
            {
              id: 'node-boundary-1',
              gatewayId: 'gw-boundary-1',
              provider: 'anthropic',
            },
          ],
        },
      ],
    });
    const upstreamStream = createControllableSSEStream();
    const fetchMock = vi.fn().mockResolvedValue(upstreamStream.response);
    vi.stubGlobal('fetch', fetchMock);

    const { res, writes } = createMockStreamRes();
    const handlerPromise = buildAIRouterAnthropicMessagesHandler()(
      {
        params: {
          workspaceId: 'ws-live-anthropic-boundary-ping',
          routerId: 'router-live-anthropic-boundary-ping',
        },
        headers: {
          'x-api-key': 'tianji-key',
        },
        body: {
          model: 'claude-3-5-haiku-latest',
          max_tokens: 64,
          messages: [{ role: 'user', content: 'Hola' }],
          stream: true,
        },
      } as any,
      res as any,
      vi.fn()
    );

    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledOnce());

    // Commit on first complete event, then pause mid-event across a 25s heartbeat tick.
    upstreamStream.push(
      'event: content_block_delta\ndata: {"type":"content_block_delta","delta":{"type":"text_delta","text":"Uno"}}\n\n'
    );
    await vi.waitFor(() => {
      expect(writes.join('')).toContain('"text":"Uno"');
    });

    upstreamStream.push(
      'event: content_block_delta\ndata: {"type":"content_block_delta","delta":{"type":"text_delta",'
    );
    await vi.advanceTimersByTimeAsync(25_000);

    // Mid-event tick must NOT inject a heartbeat into the unfinished SSE frame.
    expect(
      writes.filter((item) => item === AI_GATEWAY_STREAM_HEARTBEAT)
    ).toHaveLength(1);

    // Complete the event and advance another 25s -> heartbeat resumes safely.
    upstreamStream.push('"text":"Dos"}}\n\n');
    await vi.advanceTimersByTimeAsync(25_000);
    expect(
      writes.filter((item) => item === AI_GATEWAY_STREAM_HEARTBEAT)
    ).toHaveLength(2);

    upstreamStream.push('event: message_stop\ndata: {"type":"message_stop"}\n\n');
    upstreamStream.close();
    await handlerPromise;

    expect(writes.join('')).toContain('"text":"Dos"');
    expect(res.end).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
    await vi.waitFor(() => expect(updateGatewayLog).toHaveBeenCalledTimes(1));
  });

  test('aborts the upstream stream and logs Partial when the client disconnects after commit', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const { createRouterLog } = setupGatewayMocks({
      workspaceId: 'ws-live-client-abort-post-commit',
      routerId: 'router-live-client-abort-post-commit',
      tiers: [
        {
          id: 'tier-1',
          order: 0,
          nodes: [
            {
              id: 'node-post-abort-1',
              gatewayId: 'gw-post-abort-1',
              provider: 'anthropic',
              circuitFailureThreshold: 1,
              circuitCooldownMs: 60_000,
            },
          ],
        },
      ],
    });
    const upstreamStream = createControllableSSEStream();
    const fetchMock = vi.fn().mockResolvedValue(upstreamStream.response);
    vi.stubGlobal('fetch', fetchMock);

    const { res, writes } = createMockStreamRes();
    const handlerPromise = buildAIRouterAnthropicMessagesHandler()(
      {
        params: {
          workspaceId: 'ws-live-client-abort-post-commit',
          routerId: 'router-live-client-abort-post-commit',
        },
        headers: {
          'x-api-key': 'tianji-key',
        },
        body: {
          model: 'claude-3-5-haiku-latest',
          max_tokens: 64,
          messages: [{ role: 'user', content: 'Hola' }],
          stream: true,
        },
      } as any,
      res as any,
      vi.fn()
    );

    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledOnce());
    const signal = fetchMock.mock.calls[0]?.[1]?.signal as
      | AbortSignal
      | undefined;

    upstreamStream.push(
      'event: content_block_delta\ndata: {"type":"content_block_delta","delta":{"type":"text_delta","text":"Mitad"}}\n\n'
    );
    await vi.waitFor(() => {
      expect(writes.join('')).toContain('"text":"Mitad"');
    });

    res.destroy();
    await handlerPromise;

    expect(signal?.aborted).toBe(true);
    expect(createRouterLog).toHaveBeenCalledWith({
      data: expect.objectContaining({
        status: AIRouterLogsStatus.Partial,
        finalGatewayId: 'gw-post-abort-1',
        attemptCount: 1,
      }),
    });

    const [status] = await getAIRouterNodeCircuitStatuses([
      {
        id: 'node-post-abort-1',
        routerId: 'router-live-client-abort-post-commit',
        circuitFailureThreshold: 1,
        circuitCooldownMs: 60_000,
      },
    ]);
    expect(status.state).toBe('closed');
    expect(status.consecutiveFailures).toBe(0);
  });
});

describe('AI Router gateway allowed users enforcement', () => {
  test('filters unauthorized restricted gateways during HTTP routing and rejects with 403 when none remain', async () => {
    const attemptedGatewayIds: string[] = [];
    const loadRouter = async () => ({
      id: 'router-allowlist',
      tiers: [
        {
          id: 'tier-1',
          order: 0,
          nodes: [
            {
              id: 'node-alice',
              gatewayId: 'gw-alice',
              provider: 'openai',
              enabled: true,
              order: 0,
              weight: 100,
              modelOverride: null,
              timeoutMs: 30000,
              retryableStatusCodes: [403],
              gateway: {
                id: 'gw-alice',
                modelApiKey: 'sk-alice',
                allowedUserIds: ['user_alice'],
              },
            },
          ],
        },
        {
          id: 'tier-2',
          order: 1,
          nodes: [
            {
              id: 'node-open',
              gatewayId: 'gw-open',
              provider: 'openai',
              enabled: true,
              order: 0,
              weight: 100,
              modelOverride: null,
              timeoutMs: 30000,
              retryableStatusCodes: [],
              gateway: {
                id: 'gw-open',
                modelApiKey: 'sk-open',
                allowedUserIds: [],
              },
            },
          ],
        },
      ],
    });

    const outcome = await runAIRouterAttempts({
      workspaceId: 'ws-allowlist',
      routerId: 'router-allowlist',
      protocol: AI_ROUTER_PROTOCOLS.OPENAI_CHAT,
      requestPayload: {
        model: 'gpt-4o-mini',
        messages: [{ role: 'user', content: 'Hola' }],
      },
      callerUserId: 'user_bob',
      loadRouter,
      createLog: async (data) => data,
      executeAttempt: async ({ node }) => {
        attemptedGatewayIds.push(node.gatewayId);
        return {
          ok: true,
          committed: true,
          gatewayId: node.gatewayId,
          statusCode: 200,
        };
      },
    });

    expect(outcome.result?.ok).toBe(true);
    expect(attemptedGatewayIds).toEqual(['gw-open']);

    await expect(
      runAIRouterAttempts({
        workspaceId: 'ws-allowlist',
        routerId: 'router-allowlist-strict',
        protocol: AI_ROUTER_PROTOCOLS.OPENAI_CHAT,
        requestPayload: {
          model: 'gpt-4o-mini',
          messages: [{ role: 'user', content: 'Hola' }],
        },
        callerUserId: 'user_bob',
        loadRouter: async () => ({
          id: 'router-allowlist-strict',
          tiers: [
            {
              id: 'tier-1',
              order: 0,
              nodes: [
                {
                  id: 'node-only-alice',
                  gatewayId: 'gw-alice',
                  provider: 'openai',
                  enabled: true,
                  order: 0,
                  weight: 100,
                  modelOverride: null,
                  timeoutMs: 30000,
                  retryableStatusCodes: [403],
                  gateway: {
                    id: 'gw-alice',
                    modelApiKey: 'sk-alice',
                    allowedUserIds: ['user_alice'],
                  },
                },
              ],
            },
          ],
        }),
        createLog: async (data) => data,
        executeAttempt: async () => {
          throw new Error('should not execute unauthorized gateway');
        },
      })
    ).rejects.toMatchObject({
      statusCode: 403,
      type: 'forbidden',
      message: 'Gateway access denied.',
    });
  });

  test('does not retry or trip circuit breaker on local gateway auth errors even when 403 is retryable', async () => {
    const breaker = new AIRouterCircuitBreaker();
    const attemptedGatewayIds: string[] = [];

    const outcome = await runAIRouterAttempts({
      workspaceId: 'ws-auth-nonretry',
      routerId: 'router-auth-nonretry',
      protocol: AI_ROUTER_PROTOCOLS.OPENAI_CHAT,
      requestPayload: {
        model: 'gpt-4o-mini',
        messages: [{ role: 'user', content: 'Hola' }],
      },
      random: () => 0,
      circuitBreaker: breaker,
      loadRouter: async () => ({
        id: 'router-auth-nonretry',
        tiers: [
          {
            id: 'tier-1',
            order: 0,
            nodes: [
              {
                id: 'node-1',
                gatewayId: 'gw-1',
                provider: 'openai',
                enabled: true,
                order: 0,
                weight: 100,
                modelOverride: null,
                timeoutMs: 30000,
                retryableStatusCodes: [403],
                circuitFailureThreshold: 1,
                circuitCooldownMs: 60_000,
                gateway: {
                  id: 'gw-1',
                  modelApiKey: 'sk-1',
                  allowedUserIds: [],
                },
              },
              {
                id: 'node-2',
                gatewayId: 'gw-2',
                provider: 'openai',
                enabled: true,
                order: 1,
                weight: 100,
                modelOverride: null,
                timeoutMs: 30000,
                retryableStatusCodes: [],
                gateway: {
                  id: 'gw-2',
                  modelApiKey: 'sk-2',
                  allowedUserIds: [],
                },
              },
            ],
          },
        ],
      }),
      createLog: async (data) => data,
      executeAttempt: async ({ node }) => {
        attemptedGatewayIds.push(node.gatewayId);
        return buildBufferedAIGatewayAttemptResult({
          gatewayId: node.gatewayId,
          error: new AIGatewayAuthError(403, 'Gateway access denied.'),
        });
      },
    });

    expect(attemptedGatewayIds).toEqual(['gw-1']);
    expect(outcome.result?.statusCode).toBe(403);
    expect(outcome.attempts[0]?.retryable).toBe(false);
    const [status] = await breaker.getStatuses([
      {
        id: 'node-1',
        routerId: 'router-auth-nonretry',
        circuitFailureThreshold: 1,
        circuitCooldownMs: 60_000,
      },
    ]);
    expect(status.state).toBe('closed');
    expect(status.consecutiveFailures).toBe(0);
  });

  test('enforces gateway allowlists in models discovery and returns 403 when all nodes deny the caller', async () => {
    vi.spyOn(prisma.userApiKey, 'findUnique').mockResolvedValue({
      user: { id: 'user_bob' },
    } as any);
    vi.spyOn(prisma.userApiKey, 'update').mockResolvedValue({} as any);
    vi.spyOn(prisma.workspacesOnUsers, 'findFirst').mockResolvedValue({
      userId: 'user_bob',
    } as any);
    vi.spyOn(prisma.aIRouter, 'findFirst')
      .mockResolvedValueOnce({
        id: 'router-models',
        workspaceId: 'ws-models',
        enabled: true,
        tiers: [
          {
            id: 'tier-1',
            order: 0,
            nodes: [
              {
                id: 'node-denied',
                gatewayId: 'gw-denied',
                provider: 'openai',
                enabled: true,
                order: 0,
                weight: 100,
                gateway: {
                  id: 'gw-denied',
                  modelApiKey: 'sk-denied',
                  allowedUserIds: ['user_alice'],
                },
              },
              {
                id: 'node-allowed',
                gatewayId: 'gw-allowed',
                provider: 'openai',
                enabled: true,
                order: 1,
                weight: 100,
                gateway: {
                  id: 'gw-allowed',
                  modelApiKey: 'sk-allowed',
                  allowedUserIds: ['user_bob'],
                },
              },
            ],
          },
        ],
      } as any)
      .mockResolvedValueOnce({
        id: 'router-models',
        workspaceId: 'ws-models',
        enabled: true,
        tiers: [
          {
            id: 'tier-1',
            order: 0,
            nodes: [
              {
                id: 'node-denied',
                gatewayId: 'gw-denied',
                provider: 'openai',
                enabled: true,
                order: 0,
                weight: 100,
                gateway: {
                  id: 'gw-denied',
                  modelApiKey: 'sk-denied',
                  allowedUserIds: ['user_alice'],
                },
              },
            ],
          },
        ],
      } as any);

    const listSpy = vi
      .spyOn(OpenAI.Models.prototype, 'list')
      .mockResolvedValue({
        data: [{ id: 'gpt-4o-mini', object: 'model' }],
      } as any);

    const handler = buildAIRouterOpenAIModelsHandler();
    const res1 = {
      statusCode: 200,
      body: undefined as unknown,
      status(code: number) {
        this.statusCode = code;
        return this;
      },
      json(payload: unknown) {
        this.body = payload;
        return this;
      },
    };

    await handler(
      {
        params: { workspaceId: 'ws-models', routerId: 'router-models' },
        headers: { authorization: 'Bearer bob-key' },
        query: {},
      } as any,
      res1 as any,
      vi.fn()
    );

    expect(res1.statusCode).toBe(200);
    expect(listSpy).toHaveBeenCalledTimes(1);
    expect(res1.body).toEqual({
      object: 'list',
      data: [{ id: 'gpt-4o-mini', object: 'model' }],
    });

    const res2 = {
      statusCode: 200,
      body: undefined as unknown,
      status(code: number) {
        this.statusCode = code;
        return this;
      },
      json(payload: unknown) {
        this.body = payload;
        return this;
      },
    };

    await handler(
      {
        params: { workspaceId: 'ws-models', routerId: 'router-models' },
        headers: { authorization: 'Bearer bob-key' },
        query: {},
      } as any,
      res2 as any,
      vi.fn()
    );

    expect(res2.statusCode).toBe(403);
    expect(res2.body).toEqual({
      error: {
        message: 'Gateway access denied.',
        type: 'forbidden',
      },
    });
  });

  test('filters WebSocket candidates by userId and throws 403 when all candidates deny the user', async () => {
    vi.spyOn(prisma.aIRouter, 'findFirst')
      .mockResolvedValueOnce({
        id: 'router-ws',
        workspaceId: 'ws-ws',
        enabled: true,
        tiers: [
          {
            id: 'tier-1',
            order: 0,
            nodes: [
              {
                id: 'node-alice',
                gatewayId: 'gw-alice',
                provider: 'openai',
                enabled: true,
                order: 0,
                weight: 100,
                gateway: {
                  id: 'gw-alice',
                  modelApiKey: 'sk-alice',
                  allowedUserIds: ['user_alice'],
                },
              },
              {
                id: 'node-open',
                gatewayId: 'gw-open',
                provider: 'openai',
                enabled: true,
                order: 1,
                weight: 100,
                gateway: {
                  id: 'gw-open',
                  modelApiKey: 'sk-open',
                  allowedUserIds: [],
                },
              },
            ],
          },
        ],
      } as any)
      .mockResolvedValueOnce({
        id: 'router-ws',
        workspaceId: 'ws-ws',
        enabled: true,
        tiers: [
          {
            id: 'tier-1',
            order: 0,
            nodes: [
              {
                id: 'node-alice',
                gatewayId: 'gw-alice',
                provider: 'openai',
                enabled: true,
                order: 0,
                weight: 100,
                gateway: {
                  id: 'gw-alice',
                  modelApiKey: 'sk-alice',
                  allowedUserIds: ['user_alice'],
                },
              },
            ],
          },
        ],
      } as any);

    const candidates = await resolveAIRouterResponsesWebSocketCandidates({
      workspaceId: 'ws-ws',
      routerId: 'router-ws',
      userId: 'user_bob',
    });
    expect(candidates.map((c) => c.node.gatewayId)).toEqual(['gw-open']);

    await expect(
      resolveAIRouterResponsesWebSocketCandidates({
        workspaceId: 'ws-ws',
        routerId: 'router-ws',
        userId: 'user_bob',
      })
    ).rejects.toMatchObject({
      statusCode: 403,
      type: 'forbidden',
      message: 'Gateway access denied.',
    });
  });
});

describe('AI Router response headers and metadata', () => {
  function createControllableSSEStream() {
    const encoder = new TextEncoder();
    let controller!: ReadableStreamDefaultController<Uint8Array>;
    const body = new ReadableStream<Uint8Array>({
      start(ctrl) {
        controller = ctrl;
      },
    });
    const response = new Response(body, {
      status: 200,
      headers: {
        'content-type': 'text/event-stream',
      },
    });

    return {
      response,
      push(text: string) {
        controller.enqueue(encoder.encode(text));
      },
      close() {
        controller.close();
      },
    };
  }

  function createMockResponse() {
    const emitter = new EventEmitter();
    const writes: string[] = [];
    const headers = new Map<string, number | string | string[]>();
    const res: EventEmitter & {
      headersSent: boolean;
      writableEnded: boolean;
      destroyed: boolean;
      statusCode: number;
      jsonBody: unknown;
      setHeader: ReturnType<typeof vi.fn>;
      flushHeaders: ReturnType<typeof vi.fn>;
      flush: ReturnType<typeof vi.fn>;
      status: ReturnType<typeof vi.fn>;
      json: ReturnType<typeof vi.fn>;
      write: ReturnType<typeof vi.fn>;
      end: ReturnType<typeof vi.fn>;
      destroy: ReturnType<typeof vi.fn>;
    } = Object.assign(emitter, {
      headersSent: false,
      writableEnded: false,
      destroyed: false,
      statusCode: 200,
      jsonBody: undefined as unknown,
      setHeader: vi.fn((name: string, value: number | string | string[]) => {
        headers.set(name.toLowerCase(), value);
      }),
      flushHeaders: vi.fn(() => {
        res.headersSent = true;
      }),
      flush: vi.fn(),
      status: vi.fn((code: number) => {
        res.statusCode = code;
        return res;
      }),
      json: vi.fn((body: unknown) => {
        res.jsonBody = body;
        res.headersSent = true;
        res.writableEnded = true;
        return res;
      }),
      write: vi.fn((chunk: string | Buffer) => {
        writes.push(
          Buffer.isBuffer(chunk) ? chunk.toString('utf8') : String(chunk)
        );
        res.headersSent = true;
        return true;
      }),
      end: vi.fn((chunk?: string | Buffer) => {
        if (chunk !== undefined) {
          res.write(chunk);
        }
        res.headersSent = true;
        res.writableEnded = true;
        res.emit('finish');
        return res;
      }),
      destroy: vi.fn(() => {
        if (!res.destroyed) {
          res.destroyed = true;
          res.emit('close');
        }
        return res;
      }),
    });

    return { res, writes, headers };
  }

  function setupMetadataMocks(args: {
    workspaceId: string;
    routerId: string;
    tiers: Array<{
      id: string;
      order: number;
      nodes: Array<{
        id: string;
        gatewayId: string;
        provider: string;
        failOnEmptyContent?: boolean;
      }>;
    }>;
  }) {
    vi.spyOn(quotaAlert, 'checkQuotaAlert').mockResolvedValue();
    vi.spyOn(prisma.aIRouter, 'findFirst').mockResolvedValue({
      id: args.routerId,
      tiers: args.tiers.map((tier) => ({
        ...tier,
        nodes: tier.nodes.map((node, index) => ({
          enabled: true,
          order: index,
          weight: 100,
          modelOverride: null,
          timeoutMs: 30_000,
          retryableStatusCodes: [],
          failOnEmptyContent: false,
          ...node,
          gateway: {
            id: node.gatewayId,
            modelApiKey: `sk-${node.gatewayId}`,
          },
        })),
      })),
    } as any);
    vi.spyOn(prisma.aIGateway, 'findUnique').mockImplementation((async ({
      where,
    }: any) => ({
      id: where.id,
      workspaceId: args.workspaceId,
      modelApiKey: `sk-${where.id}`,
    })) as any);
    vi.spyOn(prisma.userApiKey, 'findUnique').mockResolvedValue({
      user: { id: `user-${args.workspaceId}` },
    } as any);
    vi.spyOn(prisma.userApiKey, 'update').mockResolvedValue({} as any);
    vi.spyOn(prisma.workspacesOnUsers, 'findFirst').mockResolvedValue({
      userId: `user-${args.workspaceId}`,
    } as any);

    let gatewayLogSeq = 0;
    vi.spyOn(prisma.aIGatewayLogs, 'create').mockImplementation((async ({
      data,
    }: any) => ({
      id: `gw-log-${++gatewayLogSeq}`,
      ...data,
    })) as any);
    const updateGatewayLog = vi
      .spyOn(prisma.aIGatewayLogs, 'update')
      .mockResolvedValue({} as any);
    vi.spyOn(prisma.aIRouterLogs, 'create').mockImplementation((async ({
      data,
    }: any) => ({
      id: `router-log-${args.routerId}`,
      ...data,
    })) as any);

    return { updateGatewayLog };
  }

  test('detects X-Tianji-Metadata opt-in header case-insensitively', () => {
    expect(
      isAIRouterMetadataEnabled({
        headers: { [AI_ROUTER_METADATA_REQUEST_HEADER]: 'enabled' },
      })
    ).toBe(true);
    expect(
      isAIRouterMetadataEnabled({
        headers: { [AI_ROUTER_METADATA_REQUEST_HEADER]: ' ENABLED ' },
      })
    ).toBe(true);
    expect(
      isAIRouterMetadataEnabled({
        headers: { [AI_ROUTER_METADATA_REQUEST_HEADER]: ['disabled', 'enabled'] },
      })
    ).toBe(true);
    expect(
      isAIRouterMetadataEnabled({
        get: (name: string) =>
          name === AI_ROUTER_METADATA_REQUEST_HEADER ? 'enabled' : undefined,
      } as any)
    ).toBe(true);
    expect(
      isAIRouterMetadataEnabled({
        headers: { [AI_ROUTER_METADATA_REQUEST_HEADER]: 'disabled' },
      })
    ).toBe(false);
    expect(isAIRouterMetadataEnabled({ headers: {} })).toBe(false);
    expect(isAIRouterMetadataEnabled(undefined)).toBe(false);
  });

  test('sets X-Tianji-Gateway-Id and X-Tianji-Router-Log-Id headers on non-streaming responses without mutating the body by default', async () => {
    const { res, writes, headers } = createMockResponse();
    const runAttempts = vi.fn(async () => ({
      result: {
        ok: true,
        committed: true,
        gatewayId: 'gw-tier-2',
        statusCode: 200,
        response: {
          statusCode: 200,
          headers: {
            'content-type': 'application/json; charset=utf-8',
            'content-length': '64',
          },
          chunks: [
            Buffer.from(
              JSON.stringify({
                id: 'chatcmpl-1',
                provider: 'DeepInfra',
                choices: [{ message: { role: 'assistant', content: 'Hola' } }],
              })
            ),
          ],
          jsonBody: {
            id: 'chatcmpl-1',
            provider: 'DeepInfra',
            choices: [{ message: { role: 'assistant', content: 'Hola' } }],
          },
          wroteBody: true,
          bodyStartedBeforeFailure: false,
          ended: true,
        },
      },
      finalResult: null,
      log: { id: 'router-log-1' },
      attempts: [
        { gatewayId: 'gw-tier-1', statusCode: 503, retryable: true },
        { gatewayId: 'gw-tier-2', statusCode: 200, retryable: false },
      ],
    }));

    await buildAIRouterOpenAIChatHandler({ runAttempts } as any)(
      {
        params: { workspaceId: 'ws-meta', routerId: 'router-meta' },
        headers: {},
        body: {
          model: 'gpt-4o-mini',
          messages: [{ role: 'user', content: 'Hola' }],
        },
      } as any,
      res as any,
      vi.fn()
    );

    expect(headers.get(AI_ROUTER_GATEWAY_ID_HEADER.toLowerCase())).toBe(
      'gw-tier-2'
    );
    expect(headers.get(AI_ROUTER_LOG_ID_HEADER.toLowerCase())).toBe(
      'router-log-1'
    );
    expect(headers.get('content-length')).toBe('64');

    const body = JSON.parse(writes.join(''));
    expect(body.provider).toBe('DeepInfra');
    expect('tianji_metadata' in body).toBe(false);
  });

  test('injects tianji_metadata into non-streaming OpenAI Chat body when X-Tianji-Metadata is enabled without overwriting upstream provider', async () => {
    const { res, writes, headers } = createMockResponse();
    const runAttempts = vi.fn(async () => ({
      result: {
        ok: true,
        committed: true,
        gatewayId: 'gw-openrouter-2',
        statusCode: 200,
        response: {
          statusCode: 200,
          headers: {
            'content-type': 'application/json; charset=utf-8',
            'content-length': '80',
          },
          chunks: [
            Buffer.from(
              JSON.stringify({
                id: 'gen-1',
                provider: 'DeepInfra',
                choices: [{ message: { role: 'assistant', content: 'Hola' } }],
              })
            ),
          ],
          jsonBody: {
            id: 'gen-1',
            provider: 'DeepInfra',
            choices: [{ message: { role: 'assistant', content: 'Hola' } }],
          },
          wroteBody: true,
          bodyStartedBeforeFailure: false,
          ended: true,
        },
      },
      finalResult: null,
      log: { id: 'router-log-2' },
      attempts: [{ gatewayId: 'gw-openrouter-2', statusCode: 200, retryable: false }],
    }));

    await buildAIRouterOpenAIChatHandler({ runAttempts } as any)(
      {
        params: { workspaceId: 'ws-meta', routerId: 'router-meta' },
        headers: {
          [AI_ROUTER_METADATA_REQUEST_HEADER]: 'enabled',
        },
        body: {
          model: 'gpt-4o-mini',
          messages: [{ role: 'user', content: 'Hola' }],
        },
      } as any,
      res as any,
      vi.fn()
    );

    expect(headers.get(AI_ROUTER_GATEWAY_ID_HEADER.toLowerCase())).toBe(
      'gw-openrouter-2'
    );
    expect(headers.get(AI_ROUTER_LOG_ID_HEADER.toLowerCase())).toBe(
      'router-log-2'
    );
    expect(headers.has('content-length')).toBe(false);

    const body = JSON.parse(writes.join(''));
    expect(body.provider).toBe('DeepInfra');
    expect(body.tianji_metadata).toEqual({
      gatewayId: 'gw-openrouter-2',
      routerLogId: 'router-log-2',
    });
  });

  test('injects tianji_metadata and response headers for non-streaming OpenAI Responses and Anthropic Messages', async () => {
    const responsesRes = createMockResponse();
    await buildAIRouterOpenAIResponsesHandler({
      runAttempts: vi.fn(async () => ({
        result: {
          ok: true,
          committed: true,
          gatewayId: 'gw-resp-1',
          statusCode: 200,
          response: {
            statusCode: 200,
            headers: { 'content-type': 'application/json; charset=utf-8' },
            chunks: [
              Buffer.from(
                JSON.stringify({
                  id: 'resp_1',
                  object: 'response',
                  output_text: 'Hola',
                })
              ),
            ],
            jsonBody: {
              id: 'resp_1',
              object: 'response',
              output_text: 'Hola',
            },
            wroteBody: true,
            bodyStartedBeforeFailure: false,
            ended: true,
          },
        },
        finalResult: null,
        log: { id: 'router-log-resp' },
        attempts: [{ gatewayId: 'gw-resp-1', statusCode: 200, retryable: false }],
      })),
    } as any)(
      {
        params: { workspaceId: 'ws-meta', routerId: 'router-meta' },
        headers: { [AI_ROUTER_METADATA_REQUEST_HEADER]: 'enabled' },
        body: { model: 'gpt-4.1-mini', input: 'Hola' },
      } as any,
      responsesRes.res as any,
      vi.fn()
    );

    expect(
      responsesRes.headers.get(AI_ROUTER_GATEWAY_ID_HEADER.toLowerCase())
    ).toBe('gw-resp-1');
    expect(
      responsesRes.headers.get(AI_ROUTER_LOG_ID_HEADER.toLowerCase())
    ).toBe('router-log-resp');
    expect(JSON.parse(responsesRes.writes.join('')).tianji_metadata).toEqual({
      gatewayId: 'gw-resp-1',
      routerLogId: 'router-log-resp',
    });

    const anthropicRes = createMockResponse();
    await buildAIRouterAnthropicMessagesHandler({
      runAttempts: vi.fn(async () => ({
        result: {
          ok: true,
          committed: true,
          gatewayId: 'gw-anth-1',
          statusCode: 200,
          response: {
            statusCode: 200,
            headers: { 'content-type': 'application/json; charset=utf-8' },
            chunks: [
              Buffer.from(
                JSON.stringify({
                  id: 'msg_1',
                  type: 'message',
                  content: [{ type: 'text', text: 'Hola' }],
                })
              ),
            ],
            jsonBody: {
              id: 'msg_1',
              type: 'message',
              content: [{ type: 'text', text: 'Hola' }],
            },
            wroteBody: true,
            bodyStartedBeforeFailure: false,
            ended: true,
          },
        },
        finalResult: null,
        log: { id: 'router-log-anth' },
        attempts: [{ gatewayId: 'gw-anth-1', statusCode: 200, retryable: false }],
      })),
    } as any)(
      {
        params: { workspaceId: 'ws-meta', routerId: 'router-meta' },
        headers: { [AI_ROUTER_METADATA_REQUEST_HEADER]: 'enabled' },
        body: {
          model: 'claude-sonnet-4-20250514',
          max_tokens: 128,
          messages: [{ role: 'user', content: 'Hola' }],
        },
      } as any,
      anthropicRes.res as any,
      vi.fn()
    );

    expect(
      anthropicRes.headers.get(AI_ROUTER_GATEWAY_ID_HEADER.toLowerCase())
    ).toBe('gw-anth-1');
    expect(
      anthropicRes.headers.get(AI_ROUTER_LOG_ID_HEADER.toLowerCase())
    ).toBe('router-log-anth');
    expect(JSON.parse(anthropicRes.writes.join('')).tianji_metadata).toEqual({
      gatewayId: 'gw-anth-1',
      routerLogId: 'router-log-anth',
    });
  });

  test('appends a tianji_metadata chunk before [DONE] on live OpenAI Chat streams when enabled', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const { updateGatewayLog } = setupMetadataMocks({
      workspaceId: 'ws-meta-chat-stream',
      routerId: 'router-meta-chat-stream',
      tiers: [
        {
          id: 'tier-1',
          order: 0,
          nodes: [
            { id: 'node-1', gatewayId: 'gw-fail-1', provider: 'openai' },
          ],
        },
        {
          id: 'tier-2',
          order: 1,
          nodes: [
            { id: 'node-2', gatewayId: 'gw-ok-2', provider: 'openai' },
          ],
        },
      ],
    });

    const failingStream = createControllableSSEStream();
    const succeedingStream = createControllableSSEStream();
    vi.spyOn(OpenAI.prototype as any, 'fetchWithTimeout')
      .mockResolvedValueOnce(failingStream.response)
      .mockResolvedValueOnce(succeedingStream.response);

    const { res, writes, headers } = createMockResponse();
    const handlerPromise = buildAIRouterOpenAIChatHandler()(
      {
        params: {
          workspaceId: 'ws-meta-chat-stream',
          routerId: 'router-meta-chat-stream',
        },
        headers: {
          authorization: 'Bearer tianji-key',
          [AI_ROUTER_METADATA_REQUEST_HEADER]: 'enabled',
        },
        body: {
          model: 'gpt-4o-mini',
          messages: [{ role: 'user', content: 'Hola' }],
          stream: true,
        },
      } as any,
      res as any,
      vi.fn()
    );

    failingStream.push('data: {"error":{"message":"Upstream unavailable"}}\n\n');
    failingStream.close();

    await vi.waitFor(() =>
      expect(OpenAI.prototype['fetchWithTimeout' as keyof OpenAI]).toHaveBeenCalledTimes(2)
    );

    succeedingStream.push(
      'data: {"id":"chatcmpl-99","object":"chat.completion.chunk","created":1700000000,"model":"gpt-4o-mini","choices":[{"index":0,"delta":{"content":"Hola"},"finish_reason":null}]}\n\n'
    );
    await vi.waitFor(() => {
      expect(writes.join('')).toContain('"content":"Hola"');
    });
    expect(res.end).not.toHaveBeenCalled();

    succeedingStream.push('data: [DONE]\n\n');
    succeedingStream.close();
    await handlerPromise;

    expect(headers.has(AI_ROUTER_GATEWAY_ID_HEADER.toLowerCase())).toBe(false);
    expect(res.end).toHaveBeenCalledTimes(1);

    const output = writes.join('');
    const dataLines = output
      .split('\n')
      .filter((line) => line.startsWith('data: '));
    expect(dataLines[dataLines.length - 1]).toBe('data: [DONE]');

    const metadataChunk = JSON.parse(
      dataLines[dataLines.length - 2].slice('data: '.length)
    );
    expect(metadataChunk).toEqual({
      id: 'chatcmpl-99',
      object: 'chat.completion.chunk',
      created: 1700000000,
      model: 'gpt-4o-mini',
      choices: [],
      tianji_metadata: {
        gatewayId: 'gw-ok-2',
        routerLogId: 'router-log-router-meta-chat-stream',
      },
    });
    await vi.waitFor(() => expect(updateGatewayLog).toHaveBeenCalledTimes(2));
  });

  test('appends a tianji.metadata event before [DONE] on live OpenAI Responses streams when enabled', async () => {
    const { updateGatewayLog } = setupMetadataMocks({
      workspaceId: 'ws-meta-resp-stream',
      routerId: 'router-meta-resp-stream',
      tiers: [
        {
          id: 'tier-1',
          order: 0,
          nodes: [
            { id: 'node-1', gatewayId: 'gw-resp-stream-1', provider: 'openai' },
          ],
        },
      ],
    });

    const upstreamStream = createControllableSSEStream();
    vi.spyOn(OpenAI.prototype as any, 'fetchWithTimeout').mockResolvedValue(
      upstreamStream.response
    );

    const { res, writes } = createMockResponse();
    const handlerPromise = buildAIRouterOpenAIResponsesHandler()(
      {
        params: {
          workspaceId: 'ws-meta-resp-stream',
          routerId: 'router-meta-resp-stream',
        },
        headers: {
          authorization: 'Bearer tianji-key',
          [AI_ROUTER_METADATA_REQUEST_HEADER]: 'enabled',
        },
        body: {
          model: 'gpt-4.1-mini',
          input: 'Hola',
          stream: true,
        },
      } as any,
      res as any,
      vi.fn()
    );

    upstreamStream.push(
      'event: response.output_text.delta\ndata: {"type":"response.output_text.delta","delta":"Hola"}\n\n'
    );
    await vi.waitFor(() => {
      expect(writes.join('')).toContain('"delta":"Hola"');
    });

    upstreamStream.push(
      'event: response.completed\ndata: {"type":"response.completed","response":{"id":"resp_1","status":"completed","model":"gpt-4.1-mini","output_text":"Hola"}}\n\n'
    );
    upstreamStream.close();
    await handlerPromise;

    const dataLines = writes
      .join('')
      .split('\n')
      .filter((line) => line.startsWith('data: '));
    expect(dataLines[dataLines.length - 1]).toBe('data: [DONE]');

    const metadataEvent = JSON.parse(
      dataLines[dataLines.length - 2].slice('data: '.length)
    );
    expect(metadataEvent).toEqual({
      type: 'tianji.metadata',
      tianji_metadata: {
        gatewayId: 'gw-resp-stream-1',
        routerLogId: 'router-log-router-meta-resp-stream',
      },
    });
    expect(res.end).toHaveBeenCalledTimes(1);
    await vi.waitFor(() => expect(updateGatewayLog).toHaveBeenCalledTimes(1));
  });

  test('appends an Anthropic tianji_metadata event on live Anthropic Messages streams when enabled', async () => {
    const { updateGatewayLog } = setupMetadataMocks({
      workspaceId: 'ws-meta-anth-stream',
      routerId: 'router-meta-anth-stream',
      tiers: [
        {
          id: 'tier-1',
          order: 0,
          nodes: [
            {
              id: 'node-1',
              gatewayId: 'gw-anth-stream-1',
              provider: 'anthropic',
            },
          ],
        },
      ],
    });

    const upstreamStream = createControllableSSEStream();
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(upstreamStream.response));

    const { res, writes } = createMockResponse();
    const handlerPromise = buildAIRouterAnthropicMessagesHandler()(
      {
        params: {
          workspaceId: 'ws-meta-anth-stream',
          routerId: 'router-meta-anth-stream',
        },
        headers: {
          'x-api-key': 'tianji-key',
          [AI_ROUTER_METADATA_REQUEST_HEADER]: 'enabled',
        },
        body: {
          model: 'claude-sonnet-4-20250514',
          max_tokens: 128,
          messages: [{ role: 'user', content: 'Hola' }],
          stream: true,
        },
      } as any,
      res as any,
      vi.fn()
    );

    upstreamStream.push(
      'event: message_start\ndata: {"type":"message_start","message":{"id":"msg_1","model":"claude-sonnet-4-20250514","usage":{"input_tokens":5,"output_tokens":0}}}\n\n'
    );
    upstreamStream.push(
      'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"Hola"}}\n\n'
    );
    await vi.waitFor(() => {
      expect(writes.join('')).toContain('"text":"Hola"');
    });

    upstreamStream.push(
      'event: message_stop\ndata: {"type":"message_stop"}\n\n'
    );
    upstreamStream.close();
    await handlerPromise;

    const output = writes.join('');
    expect(output).toContain(
      `event: tianji_metadata\ndata: ${JSON.stringify({
        type: 'tianji_metadata',
        tianji_metadata: {
          gatewayId: 'gw-anth-stream-1',
          routerLogId: 'router-log-router-meta-anth-stream',
        },
      })}\n\n`
    );
    expect(res.end).toHaveBeenCalledTimes(1);
    await vi.waitFor(() => expect(updateGatewayLog).toHaveBeenCalledTimes(1));
  });

  test('injects tianji_metadata before [DONE] when replaying a buffered stream that never triggered early commit', async () => {
    const { res, writes } = createMockResponse();
    const runAttempts = vi.fn(async () => ({
      result: {
        ok: true,
        committed: true,
        streamedToClient: false,
        gatewayId: 'gw-buffered-stream',
        statusCode: 200,
        response: {
          statusCode: 200,
          headers: { 'content-type': 'text/event-stream' },
          chunks: [
            Buffer.from(
              'data: {"id":"chatcmpl-buf","object":"chat.completion.chunk","created":1700000100,"model":"gpt-4o-mini","choices":[{"index":0,"delta":{"role":"assistant","content":""},"finish_reason":"stop"}]}\n\n'
            ),
            Buffer.from('data: [DONE]\n\n'),
          ],
          wroteBody: true,
          bodyStartedBeforeFailure: false,
          ended: true,
        },
      },
      finalResult: null,
      log: { id: 'router-log-buf' },
      attempts: [
        { gatewayId: 'gw-buffered-stream', statusCode: 200, retryable: false },
      ],
    }));

    await buildAIRouterOpenAIChatHandler({ runAttempts } as any)(
      {
        params: { workspaceId: 'ws-meta', routerId: 'router-meta' },
        headers: { [AI_ROUTER_METADATA_REQUEST_HEADER]: 'enabled' },
        body: {
          model: 'gpt-4o-mini',
          messages: [{ role: 'user', content: 'Hola' }],
          stream: true,
        },
      } as any,
      res as any,
      vi.fn()
    );

    const dataLines = writes
      .join('')
      .split('\n')
      .filter((line) => line.startsWith('data: '));
    expect(dataLines[dataLines.length - 1]).toBe('data: [DONE]');

    const metadataChunk = JSON.parse(
      dataLines[dataLines.length - 2].slice('data: '.length)
    );
    expect(metadataChunk).toEqual({
      id: 'chatcmpl-buf',
      object: 'chat.completion.chunk',
      created: 1700000100,
      model: 'gpt-4o-mini',
      choices: [],
      tianji_metadata: {
        gatewayId: 'gw-buffered-stream',
        routerLogId: 'router-log-buf',
      },
    });
  });

  test('includes gateway headers and opt-in tianji_metadata on non-streaming and streaming router errors', async () => {
    const nonStreamRes = createMockResponse();
    await buildAIRouterOpenAIChatHandler({
      runAttempts: vi.fn(async () => ({
        result: null,
        finalResult: {
          ok: false,
          committed: false,
          gatewayId: 'gw-last-failed',
          statusCode: 503,
          failure: { message: 'All upstreams unavailable', errorType: 'upstream' },
        },
        log: { id: 'router-log-err-1' },
        attempts: [
          {
            gatewayId: 'gw-last-failed',
            statusCode: 503,
            retryable: true,
            message: 'All upstreams unavailable',
          },
        ],
      })),
    } as any)(
      {
        params: { workspaceId: 'ws-meta', routerId: 'router-meta' },
        headers: { [AI_ROUTER_METADATA_REQUEST_HEADER]: 'enabled' },
        body: {
          model: 'gpt-4o-mini',
          messages: [{ role: 'user', content: 'Hola' }],
        },
      } as any,
      nonStreamRes.res as any,
      vi.fn()
    );

    expect(nonStreamRes.res.statusCode).toBe(503);
    expect(
      nonStreamRes.headers.get(AI_ROUTER_GATEWAY_ID_HEADER.toLowerCase())
    ).toBe('gw-last-failed');
    expect(
      nonStreamRes.headers.get(AI_ROUTER_LOG_ID_HEADER.toLowerCase())
    ).toBe('router-log-err-1');
    expect(nonStreamRes.res.jsonBody).toEqual({
      error: {
        message: 'All upstreams unavailable',
        type: 'router_failed',
      },
      tianji_metadata: {
        gatewayId: 'gw-last-failed',
        routerLogId: 'router-log-err-1',
      },
    });

    const streamErrRes = createMockResponse();
    await buildAIRouterAnthropicMessagesHandler({
      runAttempts: vi.fn(async () => ({
        result: null,
        finalResult: {
          ok: false,
          committed: false,
          gatewayId: 'gw-anth-failed',
          statusCode: 502,
          failure: { message: 'Upstream gateway failed', errorType: 'upstream' },
        },
        log: { id: 'router-log-err-2' },
        attempts: [
          {
            gatewayId: 'gw-anth-failed',
            statusCode: 502,
            retryable: true,
            message: 'Upstream gateway failed',
          },
        ],
      })),
    } as any)(
      {
        params: { workspaceId: 'ws-meta', routerId: 'router-meta' },
        headers: { [AI_ROUTER_METADATA_REQUEST_HEADER]: 'enabled' },
        body: {
          model: 'claude-sonnet-4-20250514',
          max_tokens: 128,
          messages: [{ role: 'user', content: 'Hola' }],
          stream: true,
        },
      } as any,
      streamErrRes.res as any,
      vi.fn()
    );

    expect(streamErrRes.writes.join('')).toContain(
      `event: error\ndata: ${JSON.stringify({
        type: 'error',
        error: {
          type: 'server_error',
          message: 'Upstream gateway failed',
        },
        tianji_metadata: {
          gatewayId: 'gw-anth-failed',
          routerLogId: 'router-log-err-2',
        },
      })}\n\n`
    );
  });

  test('still finishes a live stream cleanly with [DONE] if router log persistence fails after upstream completion', async () => {
    const { updateGatewayLog } = setupMetadataMocks({
      workspaceId: 'ws-meta-log-fail',
      routerId: 'router-meta-log-fail',
      tiers: [
        {
          id: 'tier-1',
          order: 0,
          nodes: [
            { id: 'node-1', gatewayId: 'gw-ok-log-fail', provider: 'openai' },
          ],
        },
      ],
    });
    vi.spyOn(prisma.aIRouterLogs, 'create').mockRejectedValue(
      new Error('Database temporarily unavailable')
    );

    const upstreamStream = createControllableSSEStream();
    vi.spyOn(OpenAI.prototype as any, 'fetchWithTimeout').mockResolvedValue(
      upstreamStream.response
    );

    const { res, writes } = createMockResponse();
    const handlerPromise = buildAIRouterOpenAIChatHandler()(
      {
        params: {
          workspaceId: 'ws-meta-log-fail',
          routerId: 'router-meta-log-fail',
        },
        headers: {
          authorization: 'Bearer tianji-key',
          [AI_ROUTER_METADATA_REQUEST_HEADER]: 'enabled',
        },
        body: {
          model: 'gpt-4o-mini',
          messages: [{ role: 'user', content: 'Hola' }],
          stream: true,
        },
      } as any,
      res as any,
      vi.fn()
    );

    upstreamStream.push(
      'data: {"id":"chatcmpl-logfail","object":"chat.completion.chunk","created":1700000200,"model":"gpt-4o-mini","choices":[{"index":0,"delta":{"content":"Hola"},"finish_reason":null}]}\n\n'
    );
    await vi.waitFor(() => {
      expect(writes.join('')).toContain('"content":"Hola"');
    });

    upstreamStream.push('data: [DONE]\n\n');
    upstreamStream.close();
    await handlerPromise;

    const output = writes.join('');
    expect(output).toContain('"content":"Hola"');
    expect(output).toContain('data: [DONE]\n\n');
    expect(output).not.toContain('server_error');
    expect(output).not.toContain('Database temporarily unavailable');
    expect(res.end).toHaveBeenCalledTimes(1);
    await vi.waitFor(() => expect(updateGatewayLog).toHaveBeenCalledTimes(1));
  });
});
