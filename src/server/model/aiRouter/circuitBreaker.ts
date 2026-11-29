export const DEFAULT_AI_ROUTER_CIRCUIT_FAILURE_THRESHOLD = 3;
export const MIN_AI_ROUTER_CIRCUIT_FAILURE_THRESHOLD = 1;
export const MAX_AI_ROUTER_CIRCUIT_FAILURE_THRESHOLD = 100;

export const DEFAULT_AI_ROUTER_CIRCUIT_COOLDOWN_MS = 300_000;
export const MIN_AI_ROUTER_CIRCUIT_COOLDOWN_MS = 0;
export const MAX_AI_ROUTER_CIRCUIT_COOLDOWN_MS = 3_600_000;

const MAX_LAST_ERROR_LENGTH = 500;
const PROBE_LEASE_TIMEOUT_MS = 10 * 60_000;

export type AIRouterCircuitState = 'closed' | 'open' | 'half-open';

export interface AIRouterCircuitNodeConfig {
  id: string;
  routerId?: string | null;
  circuitFailureThreshold?: number | null;
  circuitCooldownMs?: number | null;
}

export interface AIRouterCircuitStatus {
  nodeId: string;
  state: AIRouterCircuitState;
  consecutiveFailures: number;
  openedAt: number | null;
  cooldownUntil: number | null;
  remainingCooldownMs: number;
  lastFailureAt: number | null;
  lastError: string | null;
  probeInFlight: boolean;
}

export interface AIRouterCircuitAttemptLease {
  allowed: boolean;
  isProbe: boolean;
  cooldownUntil: number | null;
}

export interface AIRouterCircuitFailureOptions {
  now?: number;
  errorMessage?: string;
  isProbe?: boolean;
  forcedFallback?: boolean;
}

interface AIRouterCircuitEntry {
  routerId?: string;
  consecutiveFailures: number;
  openedAt: number | null;
  cooldownUntil: number | null;
  lastFailureAt: number | null;
  lastError: string | null;
  probeInFlight: boolean;
  probeStartedAt: number | null;
}

export function normalizeAIRouterCircuitFailureThreshold(
  value: number | null | undefined
): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return DEFAULT_AI_ROUTER_CIRCUIT_FAILURE_THRESHOLD;
  }

  return Math.min(
    MAX_AI_ROUTER_CIRCUIT_FAILURE_THRESHOLD,
    Math.max(MIN_AI_ROUTER_CIRCUIT_FAILURE_THRESHOLD, Math.round(value))
  );
}

export function normalizeAIRouterCircuitCooldownMs(
  value: number | null | undefined
): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return DEFAULT_AI_ROUTER_CIRCUIT_COOLDOWN_MS;
  }

  return Math.min(
    MAX_AI_ROUTER_CIRCUIT_COOLDOWN_MS,
    Math.max(MIN_AI_ROUTER_CIRCUIT_COOLDOWN_MS, Math.round(value))
  );
}

function truncateErrorMessage(message: string): string {
  const trimmed = message.trim();

  if (trimmed.length <= MAX_LAST_ERROR_LENGTH) {
    return trimmed;
  }

  return `${trimmed.slice(0, MAX_LAST_ERROR_LENGTH - 3)}...`;
}

export class AIRouterCircuitBreaker {
  private readonly entries = new Map<string, AIRouterCircuitEntry>();

  private clearStaleProbe(entry: AIRouterCircuitEntry, now: number) {
    if (
      entry.probeInFlight &&
      entry.probeStartedAt !== null &&
      now - entry.probeStartedAt >= PROBE_LEASE_TIMEOUT_MS
    ) {
      entry.probeInFlight = false;
      entry.probeStartedAt = null;
    }
  }

  getStatus(
    node: AIRouterCircuitNodeConfig,
    now = Date.now()
  ): AIRouterCircuitStatus {
    const cooldownMs = normalizeAIRouterCircuitCooldownMs(
      node.circuitCooldownMs
    );

    if (cooldownMs <= 0) {
      return {
        nodeId: node.id,
        state: 'closed',
        consecutiveFailures: 0,
        openedAt: null,
        cooldownUntil: null,
        remainingCooldownMs: 0,
        lastFailureAt: null,
        lastError: null,
        probeInFlight: false,
      };
    }

    const entry = this.entries.get(node.id);

    if (!entry) {
      return {
        nodeId: node.id,
        state: 'closed',
        consecutiveFailures: 0,
        openedAt: null,
        cooldownUntil: null,
        remainingCooldownMs: 0,
        lastFailureAt: null,
        lastError: null,
        probeInFlight: false,
      };
    }

    this.clearStaleProbe(entry, now);

    let state: AIRouterCircuitState = 'closed';
    let remainingCooldownMs = 0;

    if (entry.cooldownUntil !== null) {
      if (now < entry.cooldownUntil) {
        state = 'open';
        remainingCooldownMs = entry.cooldownUntil - now;
      } else {
        state = 'half-open';
      }
    }

    return {
      nodeId: node.id,
      state,
      consecutiveFailures: entry.consecutiveFailures,
      openedAt: entry.openedAt,
      cooldownUntil: entry.cooldownUntil,
      remainingCooldownMs,
      lastFailureAt: entry.lastFailureAt,
      lastError: entry.lastError,
      probeInFlight: entry.probeInFlight,
    };
  }

  canAttempt(node: AIRouterCircuitNodeConfig, now = Date.now()): boolean {
    const cooldownMs = normalizeAIRouterCircuitCooldownMs(
      node.circuitCooldownMs
    );

    if (cooldownMs <= 0) {
      return true;
    }

    const entry = this.entries.get(node.id);

    if (!entry || entry.cooldownUntil === null) {
      return true;
    }

    this.clearStaleProbe(entry, now);

    if (now < entry.cooldownUntil) {
      return false;
    }

    return !entry.probeInFlight;
  }

  tryAcquireAttempt(
    node: AIRouterCircuitNodeConfig,
    now = Date.now()
  ): AIRouterCircuitAttemptLease {
    const cooldownMs = normalizeAIRouterCircuitCooldownMs(
      node.circuitCooldownMs
    );

    if (cooldownMs <= 0) {
      return {
        allowed: true,
        isProbe: false,
        cooldownUntil: null,
      };
    }

    const entry = this.entries.get(node.id);

    if (!entry || entry.cooldownUntil === null) {
      return {
        allowed: true,
        isProbe: false,
        cooldownUntil: null,
      };
    }

    this.clearStaleProbe(entry, now);

    if (now < entry.cooldownUntil) {
      return {
        allowed: false,
        isProbe: false,
        cooldownUntil: entry.cooldownUntil,
      };
    }

    if (entry.probeInFlight) {
      return {
        allowed: false,
        isProbe: false,
        cooldownUntil: entry.cooldownUntil,
      };
    }

    entry.probeInFlight = true;
    entry.probeStartedAt = now;

    return {
      allowed: true,
      isProbe: true,
      cooldownUntil: entry.cooldownUntil,
    };
  }

  releaseProbe(nodeId: string) {
    const entry = this.entries.get(nodeId);

    if (!entry || !entry.probeInFlight) {
      return;
    }

    entry.probeInFlight = false;
    entry.probeStartedAt = null;
  }

  recordSuccess(node: AIRouterCircuitNodeConfig) {
    this.entries.delete(node.id);
  }

  recordFailure(
    node: AIRouterCircuitNodeConfig,
    options?: AIRouterCircuitFailureOptions
  ): AIRouterCircuitStatus {
    const now = options?.now ?? Date.now();
    const cooldownMs = normalizeAIRouterCircuitCooldownMs(
      node.circuitCooldownMs
    );

    if (cooldownMs <= 0) {
      this.entries.delete(node.id);
      return this.getStatus(node, now);
    }

    const threshold = normalizeAIRouterCircuitFailureThreshold(
      node.circuitFailureThreshold
    );
    let entry = this.entries.get(node.id);

    if (!entry) {
      entry = {
        routerId: node.routerId ?? undefined,
        consecutiveFailures: 0,
        openedAt: null,
        cooldownUntil: null,
        lastFailureAt: null,
        lastError: null,
        probeInFlight: false,
        probeStartedAt: null,
      };
      this.entries.set(node.id, entry);
    } else if (node.routerId) {
      entry.routerId = node.routerId;
    }

    const wasOpenOrHalfOpen = entry.cooldownUntil !== null;

    entry.consecutiveFailures += 1;
    entry.lastFailureAt = now;
    if (options?.errorMessage) {
      entry.lastError = truncateErrorMessage(options.errorMessage);
    }
    entry.probeInFlight = false;
    entry.probeStartedAt = null;

    if (
      wasOpenOrHalfOpen ||
      options?.isProbe ||
      options?.forcedFallback ||
      entry.consecutiveFailures >= threshold
    ) {
      entry.openedAt = now;
      entry.cooldownUntil = now + cooldownMs;
    }

    return this.getStatus(node, now);
  }

  getCooldownUntil(node: AIRouterCircuitNodeConfig): number | null {
    return this.entries.get(node.id)?.cooldownUntil ?? null;
  }

  resetNode(nodeId: string): boolean {
    return this.entries.delete(nodeId);
  }

  resetNodes(nodeIds: string[]): number {
    let resetCount = 0;

    for (const nodeId of nodeIds) {
      if (this.entries.delete(nodeId)) {
        resetCount += 1;
      }
    }

    return resetCount;
  }

  resetRouter(routerId: string): number {
    let resetCount = 0;

    for (const [nodeId, entry] of this.entries.entries()) {
      if (entry.routerId === routerId) {
        this.entries.delete(nodeId);
        resetCount += 1;
      }
    }

    return resetCount;
  }

  clear() {
    this.entries.clear();
  }
}

export const aiRouterCircuitBreaker = new AIRouterCircuitBreaker();
