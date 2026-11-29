import { describe, expect, test } from 'vitest';
import {
  AIRouterCircuitBreaker,
  DEFAULT_AI_ROUTER_CIRCUIT_COOLDOWN_MS,
  DEFAULT_AI_ROUTER_CIRCUIT_FAILURE_THRESHOLD,
  normalizeAIRouterCircuitCooldownMs,
  normalizeAIRouterCircuitFailureThreshold,
} from './circuitBreaker.js';

describe('AIRouterCircuitBreaker', () => {
  test('normalizes threshold and cooldown bounds with defaults', () => {
    expect(normalizeAIRouterCircuitFailureThreshold(undefined)).toBe(
      DEFAULT_AI_ROUTER_CIRCUIT_FAILURE_THRESHOLD
    );
    expect(normalizeAIRouterCircuitFailureThreshold(0)).toBe(1);
    expect(normalizeAIRouterCircuitFailureThreshold(999)).toBe(100);

    expect(DEFAULT_AI_ROUTER_CIRCUIT_COOLDOWN_MS).toBe(300_000);
    expect(normalizeAIRouterCircuitCooldownMs(undefined)).toBe(
      DEFAULT_AI_ROUTER_CIRCUIT_COOLDOWN_MS
    );
    expect(normalizeAIRouterCircuitCooldownMs(-500)).toBe(0);
    expect(normalizeAIRouterCircuitCooldownMs(9_999_999)).toBe(3_600_000);
  });

  test('opens after consecutive failures reach threshold and resets on success', () => {
    const breaker = new AIRouterCircuitBreaker();
    const node = {
      id: 'node_1',
      routerId: 'router_1',
      circuitFailureThreshold: 3,
      circuitCooldownMs: 60_000,
    };

    expect(breaker.getStatus(node, 1_000)).toMatchObject({
      nodeId: 'node_1',
      state: 'closed',
      consecutiveFailures: 0,
      remainingCooldownMs: 0,
    });

    breaker.recordFailure(node, { now: 1_000, errorMessage: '503 error 1' });
    breaker.recordFailure(node, { now: 2_000, errorMessage: '503 error 2' });

    expect(breaker.canAttempt(node, 2_500)).toBe(true);
    expect(breaker.getStatus(node, 2_500)).toMatchObject({
      state: 'closed',
      consecutiveFailures: 2,
      lastError: '503 error 2',
    });

    breaker.recordFailure(node, { now: 3_000, errorMessage: '503 error 3' });

    expect(breaker.canAttempt(node, 3_500)).toBe(false);
    expect(breaker.tryAcquireAttempt(node, 3_500)).toEqual({
      allowed: false,
      isProbe: false,
      cooldownUntil: 63_000,
    });
    expect(breaker.getStatus(node, 13_000)).toMatchObject({
      state: 'open',
      consecutiveFailures: 3,
      openedAt: 3_000,
      cooldownUntil: 63_000,
      remainingCooldownMs: 50_000,
      lastError: '503 error 3',
    });

    breaker.recordSuccess(node);
    expect(breaker.getStatus(node, 14_000)).toMatchObject({
      state: 'closed',
      consecutiveFailures: 0,
      cooldownUntil: null,
      remainingCooldownMs: 0,
      lastError: null,
    });
  });

  test('allows only a single concurrent half-open probe after cooldown expires', () => {
    const breaker = new AIRouterCircuitBreaker();
    const node = {
      id: 'node_1',
      routerId: 'router_1',
      circuitFailureThreshold: 1,
      circuitCooldownMs: 30_000,
    };

    breaker.recordFailure(node, { now: 10_000, errorMessage: 'upstream down' });

    expect(breaker.tryAcquireAttempt(node, 39_999).allowed).toBe(false);

    const firstLease = breaker.tryAcquireAttempt(node, 40_000);
    expect(firstLease).toEqual({
      allowed: true,
      isProbe: true,
      cooldownUntil: 40_000,
    });

    expect(breaker.getStatus(node, 40_000)).toMatchObject({
      state: 'half-open',
      probeInFlight: true,
      remainingCooldownMs: 0,
    });

    const concurrentLease = breaker.tryAcquireAttempt(node, 40_100);
    expect(concurrentLease).toEqual({
      allowed: false,
      isProbe: false,
      cooldownUntil: 40_000,
    });

    breaker.releaseProbe(node.id);
    expect(breaker.getStatus(node, 40_200)).toMatchObject({
      state: 'half-open',
      probeInFlight: false,
    });

    const retryProbe = breaker.tryAcquireAttempt(node, 40_300);
    expect(retryProbe).toEqual({
      allowed: true,
      isProbe: true,
      cooldownUntil: 40_000,
    });

    breaker.recordFailure(node, {
      now: 40_500,
      errorMessage: 'still down',
      isProbe: true,
    });

    expect(breaker.getStatus(node, 41_000)).toMatchObject({
      state: 'open',
      openedAt: 40_500,
      cooldownUntil: 70_500,
      remainingCooldownMs: 29_500,
      probeInFlight: false,
      lastError: 'still down',
    });
  });

  test('disables cooldown when circuitCooldownMs is 0', () => {
    const breaker = new AIRouterCircuitBreaker();
    const node = {
      id: 'node_disabled',
      circuitFailureThreshold: 1,
      circuitCooldownMs: 0,
    };

    breaker.recordFailure(node, { now: 1_000, errorMessage: '502' });
    breaker.recordFailure(node, { now: 2_000, errorMessage: '502' });

    expect(breaker.canAttempt(node, 2_500)).toBe(true);
    expect(breaker.tryAcquireAttempt(node, 2_500)).toEqual({
      allowed: true,
      isProbe: false,
      cooldownUntil: null,
    });
    expect(breaker.getStatus(node, 2_500).state).toBe('closed');
  });

  test('resets individual nodes and entire routers independently', () => {
    const breaker = new AIRouterCircuitBreaker();
    const nodeA = {
      id: 'node_a',
      routerId: 'router_a',
      circuitFailureThreshold: 1,
      circuitCooldownMs: 60_000,
    };
    const nodeB = {
      id: 'node_b',
      routerId: 'router_a',
      circuitFailureThreshold: 1,
      circuitCooldownMs: 60_000,
    };
    const nodeC = {
      id: 'node_c',
      routerId: 'router_b',
      circuitFailureThreshold: 1,
      circuitCooldownMs: 60_000,
    };

    breaker.recordFailure(nodeA, { now: 1_000 });
    breaker.recordFailure(nodeB, { now: 1_000 });
    breaker.recordFailure(nodeC, { now: 1_000 });

    expect(breaker.resetNode(nodeA.id)).toBe(true);
    expect(breaker.resetNode(nodeA.id)).toBe(false);
    expect(breaker.getStatus(nodeA, 2_000).state).toBe('closed');
    expect(breaker.getStatus(nodeB, 2_000).state).toBe('open');

    expect(breaker.resetRouter('router_a')).toBe(1);
    expect(breaker.getStatus(nodeB, 2_000).state).toBe('closed');
    expect(breaker.getStatus(nodeC, 2_000).state).toBe('open');
  });
});
