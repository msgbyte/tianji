import type { AIGateway } from '@prisma/client';
import type { Request } from 'express';
import axios from 'axios';
import { describe, expect, test, vi } from 'vitest';
import {
  executeOpenAIChatGatewayAttempt,
  type BusinessChatAttempt,
} from '../aiGateway.js';
import { calcMessagesToken, calcOpenAIToken } from '../openai.js';
import { prisma } from '../_client.js';
import {
  lookupLLMCostDecimalV2,
  lookupOpenRouterCostDecimal,
} from '../../utils/llm.js';
import { drainAIGatewayRequests } from './shutdown.js';

const { upstream } = vi.hoisted(() => ({ upstream: vi.fn() }));
vi.mock('openai', () => ({
  default: class {
    chat = { completions: { create: upstream } };
  },
}));
vi.mock('../_client.js', () => ({
  prisma: {
    aIGateway: { findUnique: vi.fn(async () => ({ workspaceId: 'ws' })) },
    aIGatewayLogs: {
      create: vi.fn(async () => ({ id: 'log', requestPayload: {} })),
      update: vi.fn(async () => ({ gatewayId: 'gateway', price: 0 })),
    },
  },
}));
vi.mock('./quotaAlert.js', () => ({ checkQuotaAlert: vi.fn(async () => {}) }));

const model = 'gpt-4o-mini';
const messages = [{ role: 'user' as const, content: 'Hola' }];

async function run(
  fields: Record<string, unknown>,
  response: unknown,
  provider = 'openai',
  gatewayFields: Partial<AIGateway> = {}
) {
  const body = { model, messages, ...fields };
  const recordUsage = vi.fn<BusinessChatAttempt['recordUsage']>(async () => {});
  const gateway = {
    id: 'gateway',
    workspaceId: 'ws',
    modelApiKey: 'test',
    providerConnection: { provider },
    customModelBaseUrl:
      provider === 'custom' ? 'https://test.invalid/v1' : null,
    ...gatewayFields,
  } as BusinessChatAttempt['gateway'];
  const sink = {
    onStreamChunk: vi.fn(),
    onStreamEnd: vi.fn(),
    onJsonResponse: vi.fn(),
    onError: vi.fn(),
  };
  if (response instanceof Error) upstream.mockRejectedValueOnce(response);
  else upstream.mockResolvedValueOnce(response);
  await executeOpenAIChatGatewayAttempt(
    {
      params: { workspaceId: 'ws', gatewayId: 'gateway' },
      headers: {},
      body,
    } as unknown as Request,
    {
      modelProvider: provider,
      isCustomRoute: provider === 'custom',
      businessAttempt: { gateway, userId: 'user', recordUsage },
    },
    sink
  );
  await drainAIGatewayRequests();
  expect(sink.onError).toHaveBeenCalledTimes(response instanceof Error ? 1 : 0);
  expect(recordUsage).toHaveBeenCalledTimes(1);
  return {
    usage: recordUsage.mock.calls[0][0],
    sink,
    request: upstream.mock.lastCall![0],
  };
}

describe('business chat billing', () => {
  test.each(['json', 'stream', 'error'])(
    'records the %s receipt when the gateway log insert fails',
    async (mode) => {
      vi.mocked(prisma.aIGatewayLogs.create).mockRejectedValueOnce(
        new Error('Log unavailable')
      );
      const receipt = { prompt_tokens: 45, completion_tokens: 7, cost: '0.13' };
      const completion = { model, choices: [], usage: receipt };
      const response =
        mode === 'error'
          ? Object.assign(new Error('Provider unavailable'), {
              usage: receipt,
              status: 503,
            })
          : mode === 'stream'
            ? [completion]
            : completion;
      const { usage } = await run({ stream: mode === 'stream' }, response);
      expect(usage).toMatchObject({
        inputToken: 45,
        outputToken: 7,
        priceSource: 'receipt',
      });
      expect(usage.price?.toString()).toBe('0.13');
    }
  );

  test('selects context tiers using total input once and gives receipts priority', async () => {
    const model = 'gpt-5.4';
    async function price(tokens: Record<string, unknown>) {
      return (await run({ model }, { model, choices: [], usage: tokens }))
        .usage;
    }
    const counts = {
      completion_tokens: 1000,
      prompt_tokens_details: { cached_tokens: 10000 },
    };
    expect(
      (await price({ ...counts, prompt_tokens: 272000 })).price?.toString()
    ).toBe('0.6725');
    expect(
      (await price({ ...counts, prompt_tokens: 272001 })).price?.toString()
    ).toBe('1.337505');
    const receipt = await price({
      ...counts,
      prompt_tokens: 300000,
      cost: '0.13',
    });
    expect(receipt.priceSource).toBe('receipt');
    expect(receipt.price?.toString()).toBe('0.13');
    const nativeModel = 'claude-haiku-5-5';
    const native = await run(
      { model: nativeModel },
      {
        model: nativeModel,
        choices: [],
        usage: {
          input_tokens: 90000,
          output_tokens: 0,
          cache_read_input_tokens: 10000,
          cache_creation_input_tokens: 1,
        },
      },
      'anthropic'
    );
    expect(native.usage.price?.toString()).toBe('0.045500625');
  });

  test.each([
    [200000, '0.164'],
    [300000, '0.4896'],
  ] as const)(
    'uses the highest matching catalog tier at %i tokens',
    (input, expected) => {
      const cost = lookupLLMCostDecimalV2(
        'alibaba',
        'qwen3-coder-flash',
        input,
        1000,
        0,
        0,
        true,
        input
      );
      expect(cost?.toString()).toBe(expected);
    }
  );

  test('estimates the tool schema, all choices and reassembled tool call arguments in both response modes', async () => {
    const definition = {
      type: 'function',
      function: {
        name: 'lookup',
        description: 'Look up the forecast',
        parameters: {
          type: 'object',
          properties: { city: { type: 'string' } },
        },
      },
    };
    const options = { n: 2, tools: [definition], tool_choice: 'auto' };
    const call = {
      type: 'function',
      function: { name: 'lookup', arguments: '{"city":"Madrid"}' },
    };
    const text = 'Buenos días';
    const json = await run(options, {
      model,
      choices: [
        { index: 1, message: { content: text } },
        { index: 0, message: { content: null, tool_calls: [call] } },
      ],
    });
    const streamed = await run({ ...options, stream: true }, [
      {
        model,
        choices: [
          {
            index: 0,
            delta: {
              tool_calls: [
                {
                  index: 0,
                  type: 'function',
                  function: { name: 'look', arguments: '{"city":' },
                },
              ],
            },
          },
          { index: 1, delta: { content: 'Buenos ' } },
        ],
      },
      {
        model,
        choices: [
          {
            index: 0,
            delta: {
              tool_calls: [
                { index: 0, function: { name: 'up', arguments: '"Madrid"}' } },
              ],
            },
            finish_reason: 'tool_calls',
          },
          { index: 1, delta: { content: 'días' }, finish_reason: 'stop' },
        ],
      },
    ]);
    expect(json.usage.priceSource).toBe('estimate');
    expect(json.usage.inputToken).toBeGreaterThan(
      await calcMessagesToken(messages, model)
    );
    const output = await Promise.all(
      [text, 'lookup', call.function.arguments].map((part) =>
        calcOpenAIToken(part, model)
      )
    );
    expect(json.usage.outputToken).toBe(
      output.reduce((sum, count) => sum + count, 0)
    );
    expect(streamed.usage).toEqual(json.usage);
  });

  const content = {
    model,
    choices: [{ index: 0, delta: { content: 'Hola' } }],
    usage: null,
  };
  const counts = {
    model,
    choices: [],
    usage: {
      prompt_tokens: 100,
      completion_tokens: 0,
      prompt_tokens_details: { cached_tokens: 60 },
    },
  };

  test('requests upstream counts, hides internally requested usage, and bills cached input once', async () => {
    const { usage, sink, request } = await run(
      { stream: true, stream_options: { include_usage: false } },
      [content, counts]
    );
    expect(request.stream_options.include_usage).toBe(true);
    expect(
      sink.onStreamChunk.mock.calls.map(([chunk]) => JSON.parse(chunk.slice(6)))
    ).toEqual([{ model, choices: content.choices }]);
    expect(sink.onStreamEnd).toHaveBeenCalledWith('data: [DONE]\n\n');
    expect(usage.inputToken).toBe(100);
    expect(usage.outputToken).toBe(0);
    expect(usage.price?.toString()).toBe('0.0000105');
    expect(
      lookupLLMCostDecimalV2('openai', model, 100, 0, 60)?.toString()
    ).toBe('0.0000195');
  });

  test('forwards caller-requested usage and leaves custom upstream stream options alone', async () => {
    const { sink } = await run(
      { stream: true, stream_options: { include_usage: true } },
      [content, counts]
    );
    expect(
      sink.onStreamChunk.mock.calls.map(([chunk]) => JSON.parse(chunk.slice(6)))
    ).toEqual([content, counts]);
    const custom = await run({ stream: true }, [content, counts], 'custom');
    expect(custom.request.stream_options).toBeUndefined();
  });

  test('keeps unsupported or incomplete output and unmeasurable media input unknown', async () => {
    const media = await run(
      {
        messages: [
          {
            role: 'user',
            content: [
              {
                type: 'image_url',
                image_url: { url: 'https://example.invalid/image' },
              },
            ],
          },
        ],
      },
      { model, choices: [], usage: { completion_tokens: 9 } }
    );
    expect(media.usage).toMatchObject({
      inputToken: undefined,
      outputToken: 9,
      price: null,
      priceSource: null,
    });
    const incomplete = await run(
      { n: 2 },
      {
        model,
        choices: [{ index: 1, message: { content: 'Hola' } }],
        usage: { prompt_tokens: 15 },
      }
    );
    expect(incomplete.usage).toMatchObject({
      inputToken: 15,
      outputToken: undefined,
      price: null,
    });
    const alias = await run(
      { model: 'opaque' },
      {
        model: 'opaque',
        choices: [{ message: { content: 'Hola' } }],
        usage: { cost: 0 },
      }
    );
    expect(alias.usage).toMatchObject({
      inputToken: undefined,
      outputToken: undefined,
      priceSource: 'receipt',
    });
    expect(alias.usage.price?.isZero()).toBe(true);
  });

  test('keeps truncated streams and partially reconstructed tool calls unpriced', async () => {
    const truncated = await run({ stream: true }, [content]);
    expect(truncated.usage.outputToken).toBeUndefined();
    expect(truncated.usage.price).toBeNull();
    const malformed = await run({ stream: true }, [
      {
        model,
        choices: [
          {
            index: 0,
            delta: {
              content: 'Hola',
              tool_calls: [{ function: { name: 'lookup', arguments: '{}' } }],
            },
            finish_reason: 'tool_calls',
          },
        ],
      },
    ]);
    expect(malformed.usage.outputToken).toBeUndefined();
    expect(malformed.usage.price).toBeNull();
  });

  test('selects custom pricing tiers before removing included cache and keeps native cache additive', async () => {
    const tiers = {
      price: [
        {
          inputTokenMax: 99,
          input: 50,
          output: 1,
          cacheRead: 1,
          cacheWrite: 2,
        },
        {
          inputTokenMin: 100,
          input: 10,
          output: 1,
          cacheRead: 1,
          cacheWrite: 2,
        },
      ],
    };
    const config = { customModelStrategy: tiers };
    const base = { model, choices: [] };
    const chat = await run(
      {},
      {
        ...base,
        usage: {
          prompt_tokens: 100,
          completion_tokens: 0,
          prompt_tokens_details: { cached_tokens: 40, cache_write_tokens: 10 },
        },
      },
      'custom',
      config
    );
    expect(chat.usage.price?.toString()).toBe('0.00056');
    const native = await run(
      {},
      {
        ...base,
        usage: {
          input_tokens: 100,
          output_tokens: 0,
          cache_read_input_tokens: 40,
          cache_creation_input_tokens: 10,
        },
      },
      'custom',
      config
    );
    expect(native.usage.price?.toString()).toBe('0.00106');
    const responses = await run(
      {},
      {
        ...base,
        usage: {
          input_tokens: 100,
          output_tokens: 0,
          input_tokens_details: { cached_tokens: 40, cache_write_tokens: 10 },
        },
      },
      'custom',
      config
    );
    expect(responses.usage.price).toEqual(chat.usage.price);
  });

  test('uses endpoint cache prices only for business OpenRouter estimates', async () => {
    const fetchPrice = vi.spyOn(axios, 'get').mockResolvedValue({
      data: {
        data: {
          endpoints: [
            {
              provider_name: 'Test',
              pricing: {
                prompt: '0.01',
                completion: '0.02',
                input_cache_read: '0.001',
                input_cache_write: '0.025',
              },
            },
          ],
        },
      },
    });
    try {
      const response = {
        model: 'test/billing',
        provider: 'Test',
        choices: [],
        usage: {
          prompt_tokens: 100,
          completion_tokens: 10,
          prompt_tokens_details: { cached_tokens: 20, cache_write_tokens: 10 },
        },
      };
      const { usage } = await run({}, response, 'openrouter');
      expect(usage.price?.toString()).toBe('1.17');
      expect(
        (
          await lookupOpenRouterCostDecimal(response.model, 'Test', 100, 10)
        )?.toString()
      ).toBe('1.2');
      expect(fetchPrice).toHaveBeenCalledTimes(1);
    } finally {
      fetchPrice.mockRestore();
    }
  });
});
