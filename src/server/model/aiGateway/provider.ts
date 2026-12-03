export const AI_ROUTER_PROVIDER_VALUES = [
  'openai',
  'deepseek',
  'anthropic',
  'openrouter',
  'custom',
] as const;

export type AIRouterProvider = (typeof AI_ROUTER_PROVIDER_VALUES)[number];

export const providerBaseUrls = {
  openai: 'https://api.openai.com/v1',
  deepseek: 'https://api.deepseek.com',
  anthropic: 'https://api.anthropic.com/v1',
  openrouter: 'https://openrouter.ai/api/v1',
} satisfies Record<Exclude<AIRouterProvider, 'custom'>, string>;

export function isAIRouterProvider(
  provider: string
): provider is AIRouterProvider {
  return AI_ROUTER_PROVIDER_VALUES.some((value) => value === provider);
}

export interface GatewayProviderBinding {
  providerConnection?: { provider: string } | null;
  customModelBaseUrl?: string | null;
}

function getMatchingProviderBaseUrl(
  gateway: GatewayProviderBinding,
  routeProvider: string | null
): string | undefined {
  const provider = gateway.providerConnection?.provider;
  if (
    !provider ||
    provider !== routeProvider ||
    !isAIRouterProvider(provider)
  ) {
    return undefined;
  }
  const customBaseUrl = gateway.customModelBaseUrl?.trim();
  if (provider === 'custom') return customBaseUrl || undefined;
  return customBaseUrl ? undefined : providerBaseUrls[provider];
}

export function isGatewayProviderAllowed(
  gateway: GatewayProviderBinding,
  routeProvider: string | null
): boolean {
  return (
    !gateway.providerConnection ||
    !!getMatchingProviderBaseUrl(gateway, routeProvider)
  );
}

export class AIGatewayAuthError extends Error {
  readonly status: number;
  readonly isGatewayAuthError = true;

  constructor(status: number, message: string) {
    super(message);
    this.name = 'AIGatewayAuthError';
    this.status = status;
  }
}

// Only a stored credential has a destination binding. A bound key always travels
// with its destination, including OpenAI when the SDK has an environment override.
export function getBoundGatewayBaseUrl(
  gateway: GatewayProviderBinding,
  routeProvider: string
): string | undefined {
  if (!gateway.providerConnection) return undefined;
  const baseUrl = getMatchingProviderBaseUrl(gateway, routeProvider);
  if (!baseUrl) {
    throw new AIGatewayAuthError(
      403,
      'Gateway credential is not configured for this provider.'
    );
  }
  return baseUrl;
}
