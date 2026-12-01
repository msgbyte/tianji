import { beforeEach, describe, expect, test, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  cacheStore: new Map<string, string>(),
  subscribeEmit: vi.fn(),
  promServerCounterSet: vi.fn(),
  loggerWarn: vi.fn(),
  loggerError: vi.fn(),
}));

vi.mock('../cache/index.js', () => ({
  getCacheManager: vi.fn(async () => ({
    get: async (key: string) => mocks.cacheStore.get(key),
    set: async (key: string, value: string) => {
      mocks.cacheStore.set(key, value);
    },
  })),
}));

vi.mock('../ws/shared.js', () => ({
  createSubscribeInitializer: vi.fn(),
  subscribeEventBus: {
    emit: mocks.subscribeEmit,
  },
}));

vi.mock('../utils/prometheus/client.js', () => ({
  promServerCounter: {
    set: mocks.promServerCounterSet,
  },
}));

vi.mock('../utils/logger.js', () => ({
  logger: {
    warn: mocks.loggerWarn,
    error: mocks.loggerError,
  },
}));

import {
  clearOfflineServerStatus,
  getServerMapFromCache,
  getServerStatusHistory,
  recordServerStatus,
} from './serverStatus.js';

function buildValidPayload(overrides: Record<string, unknown> = {}) {
  return {
    uptime: 13491,
    load: 1.25,
    memory_total: 8192,
    memory_used: 2048,
    swap_total: 1024,
    swap_used: 128,
    hdd_total: 102400,
    hdd_used: 40960,
    cpu: 42.5,
    network_tx: 1024,
    network_rx: 2048,
    network_in: 100000,
    network_out: 50000,
    ...overrides,
  };
}

describe('serverStatus model', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.cacheStore.clear();
  });

  test('records valid payload, merges requestContext, updates history, and strips unknown/spoofed fields', async () => {
    const ok = await recordServerStatus(
      {
        workspaceId: 'workspace-1',
        name: 'web-node-1',
        hostname: 'web-1.example.com',
        timeout: 50,
        payload: buildValidPayload({
          probe: 'pentest-260',
          os: 'probe',
          ip: '1.2.3.4',
          country: 'XX',
        }),
      },
      {
        ip: '203.0.113.10',
        country: 'US',
      }
    );

    expect(ok).toBe(true);

    const serverMap = await getServerMapFromCache('workspace-1');
    const saved = serverMap['web-node-1'];
    expect(saved).toMatchObject({
      workspaceId: 'workspace-1',
      name: 'web-node-1',
      hostname: 'web-1.example.com',
      timeout: 50,
      payload: {
        ip: '203.0.113.10',
        country: 'US',
        uptime: 13491,
        cpu: 42.5,
        memory_total: 8192,
        memory_used: 2048,
      },
    });
    expect('probe' in saved.payload).toBe(false);
    expect('os' in saved.payload).toBe(false);

    const history = await getServerStatusHistory('workspace-1', 'web-node-1');
    expect(history).toHaveLength(1);
    expect(history[0].name).toBe('web-node-1');
    expect(mocks.promServerCounterSet).toHaveBeenCalledWith(
      { workspaceId: 'workspace-1' },
      1
    );
    expect(mocks.subscribeEmit).toHaveBeenCalledWith(
      'onServerStatusUpdate',
      'workspace-1',
      serverMap
    );
  });

  test('rejects malformed pentest probe payloads lacking numeric metrics', async () => {
    const ok = await recordServerStatus(
      {
        workspaceId: 'workspace-1',
        name: 'pentest-probe-260',
        hostname: 'probe.local',
        timeout: 1,
        payload: {
          probe: 'pentest-260',
          os: 'probe',
        },
      },
      { ip: '2a02:c207:2369:8268::1', country: 'FR' }
    );

    expect(ok).toBe(false);
    expect(mocks.cacheStore.size).toBe(0);
    expect(mocks.subscribeEmit).not.toHaveBeenCalled();
    expect(mocks.loggerWarn).toHaveBeenCalled();
  });

  test.each(['__proto__', 'constructor', 'prototype'])(
    'rejects unsafe server key %s',
    async (unsafeKey) => {
      const ok = await recordServerStatus({
        workspaceId: 'workspace-1',
        name: unsafeKey,
        hostname: 'node.example.com',
        timeout: 50,
        payload: buildValidPayload(),
      });

      expect(ok).toBe(false);
      expect(mocks.cacheStore.size).toBe(0);
      expect(mocks.subscribeEmit).not.toHaveBeenCalled();
    }
  );

  test('accepts and normalizes Docker containers, process lists, and omitted optional fields', async () => {
    const payloadWithoutSwap = buildValidPayload({
      docker: [
        {
          id: 'abc123def4',
          image: 'nginx:latest',
          imageId: 'sha256:123',
          ports: null,
          createdAt: 1700000000,
          state: 'running',
          status: 'Up 2 hours',
          cpuPercent: 1.5,
          memory: 10485760,
          memLimit: 536870912,
          memPercent: 1.95,
          storageWriteSize: 0,
          storageReadSize: 0,
          networkRx: 512,
          networkTx: 256,
          ioRead: 4096,
          ioWrite: 8192,
        },
        {
          id: 'def456abc1',
          image: 'postgres:16',
          imageId: 'sha256:456',
          ports: [{ PrivatePort: 5432, Type: 'sctp' }],
          createdAt: 1700000100,
          state: 'running',
          status: 'Up 1 hour',
          cpuPercent: 2.1,
          memory: 20971520,
          memLimit: 536870912,
          memPercent: 3.9,
          storageWriteSize: 0,
          storageReadSize: 0,
          networkRx: 1024,
          networkTx: 2048,
          ioRead: 16384,
          ioWrite: 32768,
        },
      ],
      top_cpu_processes: [
        { pid: 10, name: 'node', cpu: 12.5, memory: 65536 },
      ],
      top_memory_processes: [
        { pid: 10, name: 'node', cpu: 12.5, memory: 65536 },
      ],
    });
    delete (payloadWithoutSwap as Record<string, unknown>).swap_total;
    delete (payloadWithoutSwap as Record<string, unknown>).swap_used;

    const ok = await recordServerStatus({
      workspaceId: 'workspace-1',
      name: 'docker-node',
      hostname: 'docker.example.com',
      payload: payloadWithoutSwap,
    });

    expect(ok).toBe(true);
    const serverMap = await getServerMapFromCache('workspace-1');
    const saved = serverMap['docker-node'];
    expect(saved.timeout).toBe(50);
    expect(saved.payload.swap_total).toBe(0);
    expect(saved.payload.swap_used).toBe(0);
    expect(saved.payload.docker?.[0].ports).toEqual([]);
    expect(saved.payload.docker?.[1].ports).toEqual([
      { IP: '', PrivatePort: 5432, PublicPort: 0, Type: 'sctp' },
    ]);
    expect(saved.payload.top_cpu_processes).toHaveLength(1);
    expect(saved.payload.top_memory_processes).toHaveLength(1);
  });

  test('clearOfflineServerStatus removes offline and malformed entries while keeping online entries', async () => {
    const now = Date.now();
    mocks.cacheStore.set(
      'server_map:workspace-1',
      JSON.stringify({
        onlineNode: {
          workspaceId: 'workspace-1',
          name: 'onlineNode',
          hostname: 'online.example.com',
          timeout: 60,
          updatedAt: now,
          payload: buildValidPayload(),
        },
        offlineProbe: {
          workspaceId: 'workspace-1',
          name: 'offlineProbe',
          hostname: 'probe.local',
          timeout: 10,
          updatedAt: now - 120_000,
          payload: { probe: 'pentest-260' },
        },
        nullEntry: null,
      })
    );

    const remaining = await clearOfflineServerStatus('workspace-1');

    expect(Object.keys(remaining)).toEqual(['onlineNode']);
    expect(mocks.subscribeEmit).toHaveBeenCalledWith(
      'onServerStatusUpdate',
      'workspace-1',
      remaining
    );
  });
});
