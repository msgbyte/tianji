import { createId } from '@paralleldrive/cuid2';
import { beforeEach, describe, expect, test, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  getWorkspaceUser: vi.fn(),
  getSession: vi.fn(),
  jwtVerify: vi.fn(),
  verifyUserApiKey: vi.fn(),
  findStatusPage: vi.fn(),
  getServerMapFromCache: vi.fn(),
  getServerStatusHistory: vi.fn(),
  clearOfflineServerStatus: vi.fn(),
}));

vi.mock('@auth/express', () => ({
  getSession: mocks.getSession,
}));
vi.mock('../../middleware/auth.js', () => ({
  jwtVerify: mocks.jwtVerify,
}));
vi.mock('../../model/auth.js', () => ({ authConfig: {} }));
vi.mock('../../model/user.js', () => ({
  verifyUserApiKey: mocks.verifyUserApiKey,
}));
vi.mock('../../model/workspace.js', () => ({
  getWorkspaceUser: mocks.getWorkspaceUser,
}));
vi.mock('../../utils/prometheus/client.js', () => ({
  promTrpcRequest: { startTimer: () => vi.fn() },
}));
vi.mock('../../model/_client.js', () => ({
  prisma: {
    monitorStatusPage: {
      findUnique: mocks.findStatusPage,
    },
  },
}));
vi.mock('../../model/serverStatus.js', () => ({
  clearOfflineServerStatus: mocks.clearOfflineServerStatus,
  getServerMapFromCache: mocks.getServerMapFromCache,
  getServerStatusHistory: mocks.getServerStatusHistory,
}));
vi.mock('../../model/auditLog.js', () => ({
  createAuditLog: vi.fn(),
  createWorkspaceMutationAuditLog: vi.fn(),
}));

const { serverStatusRouter } = await import('./serverStatus.js');

function createCaller(token = '') {
  return serverStatusRouter.createCaller({
    token,
    timezone: 'utc',
    language: 'en',
    req: {} as any,
    origin: '',
  });
}

function buildServerRecord(workspaceId: string, name: string) {
  return {
    workspaceId,
    name,
    hostname: `${name}.internal.local`,
    timeout: 50,
    updatedAt: 1700000000000,
    payload: {
      country: 'ES',
      ip: '203.0.113.10',
      uptime: 3600,
      load: 1.25,
      memory_total: 8192,
      memory_used: 2048,
      swap_total: 0,
      swap_used: 0,
      hdd_total: 102400,
      hdd_used: 40960,
      cpu: 25.5,
      network_tx: 1024,
      network_rx: 2048,
      network_in: 4096,
      network_out: 8192,
      top_cpu_processes: [{ pid: 42, name: 'postgres', cpu: 12, memory: 256 }],
      top_memory_processes: [
        { pid: 42, name: 'postgres', cpu: 12, memory: 256 },
      ],
      docker: [
        {
          id: 'container-1',
          image: 'internal/api:latest',
          imageId: 'sha256:abc',
          ports: [],
          createdAt: 1700000000,
          state: 'running',
          status: 'Up',
          cpuPercent: 1,
          memory: 100,
          memLimit: 1000,
          memPercent: 10,
          storageWriteSize: 0,
          storageReadSize: 0,
          networkRx: 0,
          networkTx: 0,
          ioRead: 0,
          ioWrite: 0,
        },
      ],
    },
  };
}

describe('serverStatusRouter authorization', () => {
  const workspaceId = createId();

  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getSession.mockResolvedValue(null);
    mocks.jwtVerify.mockReturnValue({
      id: 'user-1',
      username: 'elena',
      role: 'user',
    });
    mocks.getServerMapFromCache.mockResolvedValue({
      'public-detail': buildServerRecord(workspaceId, 'public-detail'),
      'public-summary': buildServerRecord(workspaceId, 'public-summary'),
      'internal-db': buildServerRecord(workspaceId, 'internal-db'),
    });
  });

  test('rejects anonymous publicInfo requests without a status page slug', async () => {
    const caller = createCaller();

    await expect(
      caller.publicInfo({
        workspaceId,
        serverNames: ['internal-db'],
      })
    ).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
    expect(mocks.getServerMapFromCache).not.toHaveBeenCalled();
  });

  test('rejects authenticated non-members calling publicInfo without a slug', async () => {
    mocks.getWorkspaceUser.mockResolvedValue(null);
    const caller = createCaller('valid-jwt');

    await expect(
      caller.publicInfo({
        workspaceId,
        serverNames: ['internal-db'],
      })
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect(mocks.getServerMapFromCache).not.toHaveBeenCalled();
  });

  test('allows authenticated workspace members to read full server details', async () => {
    mocks.getWorkspaceUser.mockResolvedValue({ role: 'readOnly' });
    const caller = createCaller('valid-jwt');

    const result = await caller.publicInfo({
      workspaceId,
      serverNames: ['internal-db', 'toString'],
    });

    expect(Object.keys(result)).toEqual(['internal-db']);
    expect(result['internal-db'].hostname).toBe('internal-db.internal.local');
    expect(result['internal-db'].payload.ip).toBe('203.0.113.10');
    expect(result['internal-db'].payload.top_cpu_processes).toHaveLength(1);
    expect(result['internal-db'].payload.docker).toHaveLength(1);
  });

  test('scopes anonymous status page publicInfo to configured servers and redacts sensitive fields', async () => {
    mocks.findStatusPage.mockResolvedValue({
      workspaceId,
      body: {
        groups: [
          {
            key: 'g1',
            title: 'Production',
            children: [
              {
                key: 's1',
                id: 'public-detail',
                type: 'server',
                showDetail: null,
              },
              {
                key: 's2',
                id: 'public-summary',
                type: 'server',
                showDetail: false,
              },
              {
                key: 'm1',
                id: 'monitor-1',
                type: 'monitor',
              },
            ],
          },
          {
            key: 'g-legacy',
            title: 'Legacy Group Without Children',
          },
        ],
      },
    });

    const caller = createCaller();
    const result = await caller.publicInfo({
      workspaceId,
      slug: 'estado-publico',
      serverNames: ['public-detail', 'public-summary', 'internal-db'],
    });

    expect(Object.keys(result).sort()).toEqual([
      'public-detail',
      'public-summary',
    ]);
    expect(result['internal-db']).toBeUndefined();

    expect(result['public-detail']).toEqual({
      workspaceId,
      name: 'public-detail',
      hostname: '',
      timeout: 50,
      updatedAt: 1700000000000,
      payload: {
        country: 'ES',
        uptime: 3600,
        load: 1.25,
        memory_total: 8192,
        memory_used: 2048,
        swap_total: 0,
        swap_used: 0,
        hdd_total: 102400,
        hdd_used: 40960,
        cpu: 25.5,
        network_tx: 1024,
        network_rx: 2048,
        network_in: 4096,
        network_out: 8192,
      },
    });
    expect(result['public-detail'].payload.ip).toBeUndefined();
    expect(result['public-detail'].payload.top_cpu_processes).toBeUndefined();
    expect(result['public-detail'].payload.docker).toBeUndefined();

    expect(result['public-summary']).toEqual({
      workspaceId,
      name: 'public-summary',
      hostname: '',
      timeout: 50,
      updatedAt: 1700000000000,
      payload: {},
    });
  });

  test('rejects anonymous publicInfo when slug belongs to a different workspace', async () => {
    mocks.findStatusPage.mockResolvedValue({
      workspaceId: createId(),
      body: { groups: [] },
    });

    const caller = createCaller();
    await expect(
      caller.publicInfo({
        workspaceId,
        slug: 'other-workspace-page',
        serverNames: ['public-detail'],
      })
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
    expect(mocks.getServerMapFromCache).not.toHaveBeenCalled();
  });
});
