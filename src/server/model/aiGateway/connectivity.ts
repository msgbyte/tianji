import { getBoundGatewayBaseUrl, providerBaseUrls } from './provider.js';
import { CustomGatewayOpenAI } from '../../utils/aiGatewayUrl.js';
import OpenAI from 'openai';
import { redactSecret } from './redactSecret.js';

export interface AIGatewayConnectivityClientOptions {
  apiKey: string;
  baseURL?: string;
  maxRetries: 0;
  timeout: 15_000;
}

export interface AIGatewayConnectivityClient {
  models: {
    list(): Promise<{ data: Array<{ id: string }> }>;
  };
  chat: {
    completions: {
      create(input: {
        model: string;
        messages: Array<{ role: 'user'; content: string }>;
        max_tokens: 1;
        stream: false;
      }): Promise<unknown>;
    };
  };
}

export interface TestAIGatewayCustomConnectionInput {
  modelApiKey: string;
  provider?: string;
  customModelBaseUrl: string | null;
  customModelName: string | null;
}

export interface TestAIGatewayCustomConnectionResult {
  model: string;
  durationMs: number;
}

interface AIGatewayConnectivityDependencies {
  createClient?: (
    options: AIGatewayConnectivityClientOptions
  ) => AIGatewayConnectivityClient;
  now?: () => number;
  fetch?: typeof fetch;
}

function normalizeOptionalString(value: string | null): string | undefined {
  const normalized = value?.trim();
  return normalized ? normalized : undefined;
}

function getSafeErrorMessage(error: unknown, secret: string): string {
  const message = error instanceof Error ? error.message : String(error);
  return redactSecret(message, secret);
}

function createAnthropicConnectivityClient(
  apiKey: string,
  fetchImpl: typeof fetch
): AIGatewayConnectivityClient {
  async function request(path: string, input?: unknown) {
    const response = await fetchImpl(providerBaseUrls.anthropic + path, {
      method: input ? 'POST' : 'GET',
      headers: {
        'x-api-key': apiKey,
        'anthropic-version': '2023-06-01',
        'content-type': 'application/json',
      },
      body: input === undefined ? undefined : JSON.stringify(input),
      redirect: 'error',
      signal: AbortSignal.timeout(15_000),
    });
    if (!response.ok)
      throw new Error(`Anthropic returned HTTP ${response.status}`);
    return response.json();
  }
  return {
    models: { list: () => request('/models') },
    chat: { completions: { create: (input) => request('/messages', input) } },
  };
}

export async function testAIGatewayCustomConnection(
  input: TestAIGatewayCustomConnectionInput,
  dependencies: AIGatewayConnectivityDependencies = {}
): Promise<TestAIGatewayCustomConnectionResult> {
  const modelApiKey = input.modelApiKey.trim();
  if (!modelApiKey) {
    throw new Error('API key is required');
  }

  const createClient =
    dependencies.createClient ??
    ((options: AIGatewayConnectivityClientOptions) => {
      const Client = options.baseURL ? CustomGatewayOpenAI : OpenAI;
      return new Client(options);
    });
  const now = dependencies.now ?? Date.now;
  const startedAt = now();

  try {
    const boundBaseUrl =
      input.provider === undefined
        ? undefined
        : getBoundGatewayBaseUrl(
            {
              providerConnection: { provider: input.provider },
              customModelBaseUrl: input.customModelBaseUrl,
            },
            input.provider
          );
    const client =
      input.provider === 'anthropic'
        ? createAnthropicConnectivityClient(
            modelApiKey,
            dependencies.fetch ?? fetch
          )
        : createClient({
            apiKey: modelApiKey,
            baseURL:
              boundBaseUrl ?? normalizeOptionalString(input.customModelBaseUrl),
            maxRetries: 0,
            timeout: 15_000,
          });

    let model = normalizeOptionalString(input.customModelName);
    if (!model) {
      const models = await client.models.list();
      if (!Array.isArray(models.data)) {
        throw new Error('No valid models available from upstream');
      }
      if (models.data.length === 0) {
        throw new Error('No models available from upstream');
      }
      const firstModelId = models.data[0]?.id;
      if (
        typeof firstModelId !== 'string' ||
        !firstModelId.trim()
      ) {
        throw new Error('No valid models available from upstream');
      }
      model = firstModelId.trim();
    }

    if (!model) {
      throw new Error('No models available from upstream');
    }

    await client.chat.completions.create({
      model,
      messages: [{ role: 'user', content: 'Reply with OK.' }],
      max_tokens: 1,
      stream: false,
    });

    return {
      model: redactSecret(model, modelApiKey),
      durationMs: Math.max(0, now() - startedAt),
    };
  } catch (error) {
    throw new Error(getSafeErrorMessage(error, modelApiKey));
  }
}
