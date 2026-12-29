import { beforeEach, describe, expect, test, vi } from 'vitest';
import { Prisma } from '@prisma/client';

const mocks = vi.hoisted(() => {
  const runnerInstances: Array<{
    workspace: any;
    worker: any;
    startCron: ReturnType<typeof vi.fn>;
    stopCron: ReturnType<typeof vi.fn>;
  }> = [];

  class WorkerCronRunner {
    startCron = vi.fn(async () => undefined);
    stopCron = vi.fn(async () => undefined);

    constructor(
      public workspace: any,
      public worker: any
    ) {
      runnerInstances.push(this);
    }
  }

  const prisma = {
    functionWorker: {
      create: vi.fn(),
      update: vi.fn(),
      delete: vi.fn(),
      findMany: vi.fn(),
      findUnique: vi.fn(),
    },
    functionWorkerRevision: {
      create: vi.fn(),
    },
    functionWorkerModuleBinding: {
      deleteMany: vi.fn(),
      createMany: vi.fn(),
    },
    functionWorkerRevisionModuleBinding: {
      createMany: vi.fn(),
    },
    functionWorkerEnvironmentVariable: {
      findMany: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
      deleteMany: vi.fn(),
    },
    workspace: {
      findUniqueOrThrow: vi.fn(),
    },
    $transaction: vi.fn(),
  };

  return {
    runnerInstances,
    WorkerCronRunner,
    prisma,
    delWorkerCache: vi.fn(),
    workerCronBroadcast: {
      publish: vi.fn(async () => undefined),
    },
    syncWorkerEnvironmentVariables: vi.fn(async () => undefined),
  };
});

vi.mock('../_client.js', () => ({ prisma: mocks.prisma }));
vi.mock('./cronRunner.js', () => ({
  WorkerCronRunner: mocks.WorkerCronRunner,
}));
vi.mock('./index.js', () => ({
  delWorkerCache: mocks.delWorkerCache,
}));
vi.mock('./broadcast.js', () => ({
  workerCronBroadcast: mocks.workerCronBroadcast,
}));
vi.mock('./environment.js', () => ({
  syncWorkerEnvironmentVariables: mocks.syncWorkerEnvironmentVariables,
}));

import { WorkerCronManager } from './cronManager.js';
import type {
  WorkerCronBroadcastAction,
  WorkerCronBroadcastEvent,
} from './broadcast.js';

const workspace = {
  id: 'workspace-a',
  name: 'Workspace A',
  settings: {},
};

const activeWorker = {
  id: 'worker-a',
  workspaceId: 'workspace-a',
  name: 'Worker A',
  description: null,
  code: 'return "current";',
  revision: 1,
  active: true,
  enableCron: true,
  cronExpression: '*/10 * * * *',
  visibility: 'Public',
  createdAt: new Date('2026-01-01T00:00:00.000Z'),
  updatedAt: new Date('2026-01-01T00:00:00.000Z'),
};

const oldWorker = {
  ...activeWorker,
  code: 'return "old";',
  cronExpression: '*/5 * * * *',
  revision: 1,
};

const updatedWorker = {
  ...activeWorker,
  code: 'return "new";',
  cronExpression: '*/30 * * * *',
  revision: 2,
};

const upsertInput = {
  workspaceId: 'workspace-a',
  name: 'Worker A',
  description: undefined,
  code: updatedWorker.code,
  enableCron: true,
  cronExpression: updatedWorker.cronExpression,
};

function remoteEvent(
  action: WorkerCronBroadcastAction,
  workerId = 'worker-a',
  workspaceId = 'workspace-a'
): WorkerCronBroadcastEvent {
  return {
    action,
    workspaceId,
    workerId,
    sourceInstanceId: 'instance-b',
  };
}

function seedRunner(manager: WorkerCronManager, worker = oldWorker) {
  const runner = new mocks.WorkerCronRunner(workspace, worker);
  (manager as any).workerRunners[worker.id] = runner;
  return runner;
}

function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  const promise = new Promise<T>((resolvePromise) => {
    resolve = resolvePromise;
  });

  return { promise, resolve };
}

beforeEach(() => {
  vi.resetAllMocks();
  mocks.runnerInstances.length = 0;
  mocks.prisma.workspace.findUniqueOrThrow.mockResolvedValue(workspace);
  mocks.prisma.functionWorkerRevision.create.mockResolvedValue({});
  mocks.prisma.$transaction.mockImplementation(async (operation: any) =>
    operation(mocks.prisma)
  );
  mocks.workerCronBroadcast.publish.mockResolvedValue(undefined);
});

describe('WorkerCronManager lifecycle synchronization', () => {
  test('remote update replaces stale cron expression and worker code', async () => {
    const manager = new WorkerCronManager();
    const oldRunner = seedRunner(manager);
    mocks.prisma.functionWorker.findUnique.mockResolvedValue(updatedWorker);

    await manager.handleBroadcast(remoteEvent('update'));

    expect(mocks.delWorkerCache).toHaveBeenCalledWith('worker-a');

    expect(mocks.prisma.functionWorker.findUnique).toHaveBeenCalledWith({
      where: {
        id: 'worker-a',
        workspaceId: 'workspace-a',
      },
    });
    expect(oldRunner.stopCron).toHaveBeenCalledOnce();
    expect(mocks.runnerInstances).toHaveLength(2);
    expect(mocks.runnerInstances[1].worker.cronExpression).toBe(
      '*/30 * * * *'
    );
    expect(mocks.runnerInstances[1].worker.code).toBe('return "new";');
    expect(mocks.runnerInstances[1].startCron).toHaveBeenCalledOnce();
    expect(manager.getRunner('worker-a')).toBe(mocks.runnerInstances[1]);
  });

  test.each([
    ['missing', null],
    ['inactive', { ...updatedWorker, active: false }],
    ['cron-disabled', { ...updatedWorker, enableCron: false }],
    ['expression-missing', { ...updatedWorker, cronExpression: null }],
  ])('remote event removes a runner for %s state', async (_name, state) => {
    const manager = new WorkerCronManager();
    const oldRunner = seedRunner(manager);
    mocks.prisma.functionWorker.findUnique.mockResolvedValue(state);

    await manager.handleBroadcast(remoteEvent('delete'));

    expect(oldRunner.stopCron).toHaveBeenCalledOnce();
    expect(manager.getRunner('worker-a')).toBeUndefined();
    expect(mocks.runnerInstances).toHaveLength(1);
  });

  test('serializes overlapping reconciliation for one worker', async () => {
    const manager = new WorkerCronManager();
    const firstWorkspaceLookup = deferred<typeof workspace>();
    mocks.prisma.functionWorker.findUnique.mockResolvedValue(updatedWorker);
    mocks.prisma.workspace.findUniqueOrThrow
      .mockReturnValueOnce(firstWorkspaceLookup.promise)
      .mockResolvedValueOnce(workspace);

    const first = manager.reconcile('workspace-a', 'worker-a');
    await vi.waitFor(() => {
      expect(mocks.prisma.workspace.findUniqueOrThrow).toHaveBeenCalledOnce();
    });
    const second = manager.reconcile('workspace-a', 'worker-a');

    expect(mocks.prisma.functionWorker.findUnique).toHaveBeenCalledOnce();
    firstWorkspaceLookup.resolve(workspace);
    await first;
    await second;

    expect(mocks.prisma.functionWorker.findUnique).toHaveBeenCalledTimes(2);
    expect(mocks.runnerInstances).toHaveLength(2);
    expect(mocks.runnerInstances[0].stopCron).toHaveBeenCalledOnce();
    expect(manager.getRunner('worker-a')).toBe(mocks.runnerInstances[1]);
  });

  test('does not globally serialize different workers', async () => {
    const manager = new WorkerCronManager();
    const workspaceALookup = deferred<typeof workspace>();
    const workerB = {
      ...updatedWorker,
      id: 'worker-b',
      workspaceId: 'workspace-b',
    };
    mocks.prisma.functionWorker.findUnique.mockImplementation(
      ({ where }: any) =>
        Promise.resolve(where.id === 'worker-a' ? updatedWorker : workerB)
    );
    mocks.prisma.workspace.findUniqueOrThrow.mockImplementation(
      ({ where }: any) =>
        where.id === 'workspace-a'
          ? workspaceALookup.promise
          : Promise.resolve({ ...workspace, id: 'workspace-b' })
    );

    const first = manager.reconcile('workspace-a', 'worker-a');
    const second = manager.reconcile('workspace-b', 'worker-b');

    await second;
    expect(manager.getRunner('worker-b')).toBeDefined();
    expect(manager.getRunner('worker-a')).toBeUndefined();

    workspaceALookup.resolve(workspace);
    await first;
  });

  test('continues a worker queue after a rejected operation', async () => {
    const manager = new WorkerCronManager();
    mocks.prisma.functionWorker.findUnique
      .mockRejectedValueOnce(new Error('lookup failed'))
      .mockResolvedValueOnce(updatedWorker);

    await expect(
      manager.reconcile('workspace-a', 'worker-a')
    ).rejects.toThrow('lookup failed');
    await expect(
      manager.reconcile('workspace-a', 'worker-a')
    ).resolves.toBeUndefined();

    expect(manager.getRunner('worker-a')).toBeDefined();
  });

  test('failed workspace lookup preserves the old runner', async () => {
    const manager = new WorkerCronManager();
    const oldRunner = seedRunner(manager);
    mocks.prisma.functionWorker.findUnique.mockResolvedValue(updatedWorker);
    mocks.prisma.workspace.findUniqueOrThrow.mockRejectedValue(
      new Error('workspace unavailable')
    );

    await expect(
      manager.reconcile('workspace-a', 'worker-a')
    ).rejects.toThrow('workspace unavailable');

    expect(oldRunner.stopCron).not.toHaveBeenCalled();
    expect(manager.getRunner('worker-a')).toBe(oldRunner);
  });

  test('reconcileAll starts missing runners and removes stale runners', async () => {
    const manager = new WorkerCronManager();
    const staleRunner = seedRunner(manager);
    const workerB = {
      ...updatedWorker,
      id: 'worker-b',
      workspaceId: 'workspace-b',
    };
    mocks.prisma.functionWorker.findMany.mockResolvedValue([
      { id: 'worker-b', workspaceId: 'workspace-b' },
    ]);
    mocks.prisma.functionWorker.findUnique.mockImplementation(
      ({ where }: any) =>
        Promise.resolve(where.id === 'worker-b' ? workerB : null)
    );
    mocks.prisma.workspace.findUniqueOrThrow.mockResolvedValue({
      ...workspace,
      id: 'workspace-b',
    });

    await manager.reconcileAll();

    expect(staleRunner.stopCron).toHaveBeenCalledOnce();
    expect(manager.getRunner('worker-a')).toBeUndefined();
    expect(manager.getRunner('worker-b')).toBeDefined();
    expect(manager.getRunner('worker-b')?.worker.code).toBe(
      'return "new";'
    );
  });

  test('successful update publishes after persistence and applies the returned row', async () => {
    const manager = new WorkerCronManager();
    seedRunner(manager);
    mocks.prisma.functionWorker.findUnique.mockResolvedValue(oldWorker);
    mocks.prisma.functionWorker.update.mockResolvedValue(updatedWorker);

    const result = await manager.upsert({
      ...upsertInput,
      id: 'worker-a',
      operatorId: 'user-a',
    });

    expect(result).toBe(updatedWorker);
    expect(mocks.workerCronBroadcast.publish).toHaveBeenCalledWith(
      'update',
      'workspace-a',
      'worker-a'
    );
    expect(mocks.delWorkerCache).toHaveBeenCalledWith('worker-a');
    expect(manager.getRunner('worker-a')?.worker.code).toBe(
      'return "new";'
    );
    expect(mocks.prisma.functionWorkerRevision.create).toHaveBeenCalledWith({
      data: {
        workerId: 'worker-a',
        operatorId: 'user-a',
        revision: 2,
        code: 'return "new";',
      },
    });
  });

  test('successful create publishes the generated worker id', async () => {
    const manager = new WorkerCronManager();
    mocks.prisma.functionWorker.create.mockResolvedValue(updatedWorker);

    await manager.upsert({
      ...upsertInput,
      creatorId: 'user-a',
      ownerId: 'user-b',
      operatorId: 'user-a',
    });

    expect(mocks.prisma.functionWorker.create).toHaveBeenCalledWith({
      data: {
        ...upsertInput,
        visibility: 'Private',
        httpPublishedAt: null,
        updatedAt: expect.any(Date),
        revision: 1,
        creatorId: 'user-a',
        ownerId: 'user-b',
      },
    });
    expect(mocks.prisma.functionWorkerRevision.create).toHaveBeenCalledWith({
      data: {
        workerId: 'worker-a',
        operatorId: 'user-a',
        revision: 2,
        code: 'return "new";',
      },
    });
    expect(mocks.workerCronBroadcast.publish).toHaveBeenCalledWith(
      'create',
      'workspace-a',
      'worker-a'
    );
    expect(manager.getRunner('worker-a')?.worker.cronExpression).toBe(
      '*/30 * * * *'
    );
  });

  test('deactivation stops the runner without overwriting a concurrent code edit', async () => {
    const manager = new WorkerCronManager();
    const runner = seedRunner(manager);
    mocks.prisma.functionWorker.update.mockImplementation(async ({ data }) => ({
      ...updatedWorker,
      ...data,
    }));
    const result = await manager.setActive(workspace.id, oldWorker.id, false);
    expect(result).toMatchObject({ active: false, code: updatedWorker.code });
    expect(runner.stopCron).toHaveBeenCalledOnce();
    expect(manager.getRunner(oldWorker.id)).toBeUndefined();
    expect(mocks.workerCronBroadcast.publish).toHaveBeenCalledWith(
      'update',
      workspace.id,
      oldWorker.id
    );
  });

  test('requires explicit publication even for old rows and preserves deactivation on edits', async () => {
    const manager = new WorkerCronManager();
    let row = {
      ...updatedWorker,
      httpPublishedAt: null as Date | null,
      active: false,
    };
    mocks.prisma.functionWorker.findUnique.mockImplementation(async () => row);
    mocks.prisma.functionWorker.update.mockImplementation(
      async ({ data }: { data: Partial<typeof row> }) => {
        row = { ...row, ...data, updatedAt: new Date('2026-12-28T10:00:00Z') };
        return row;
      }
    );
    const input = { ...upsertInput, id: row.id, enableCron: false };
    const unchanged = await manager.upsert(input);
    expect(unchanged.httpPublishedAt).toBeNull();
    expect(unchanged.active).toBe(false);
    const published = await manager.upsert({
      ...input,
      httpAccess: { visibility: 'Public', expectedUpdatedAt: row.updatedAt },
    });
    expect(published.httpPublishedAt).toBeInstanceOf(Date);
    expect(published.active).toBe(false);
    const edited = await manager.upsert({ ...input, code: 'return 42;' });
    expect(edited.httpPublishedAt).toEqual(published.httpPublishedAt);
    const hidden = await manager.upsert({
      ...input,
      httpAccess: { visibility: 'Private', expectedUpdatedAt: row.updatedAt },
    });
    expect(hidden).toMatchObject({
      visibility: 'Private',
      httpPublishedAt: null,
    });
  });

  test('rejects an old publication without saving code or environment changes after revocation', async () => {
    const manager = new WorkerCronManager();
    mocks.prisma.functionWorker.findUnique.mockResolvedValue(oldWorker);
    mocks.prisma.functionWorker.update.mockImplementation(async ({ where }) => {
      const updatedAtFilter = where.updatedAt as
        | { gte?: Date; lt?: Date }
        | undefined;
      if (
        updatedAtFilter?.gte?.getTime() === oldWorker.updatedAt.getTime() &&
        updatedAtFilter?.lt?.getTime() === oldWorker.updatedAt.getTime() + 1
      ) {
        throw new Prisma.PrismaClientKnownRequestError('Worker changed', {
          clientVersion: Prisma.prismaVersion.client,
          code: 'P2025',
        });
      }
      return updatedWorker;
    });
    await expect(
      manager.upsert({
        ...upsertInput,
        id: oldWorker.id,
        httpAccess: {
          visibility: 'Public',
          expectedUpdatedAt: oldWorker.updatedAt,
        },
        environmentVariables: [],
      })
    ).rejects.toMatchObject({ code: 'CONFLICT' });
    expect(mocks.syncWorkerEnvironmentVariables).not.toHaveBeenCalled();
    expect(mocks.prisma.functionWorkerRevision.create).not.toHaveBeenCalled();
    expect(mocks.workerCronBroadcast.publish).not.toHaveBeenCalled();
  });

  test('matches sub-millisecond updatedAt values when publishing with edits', async () => {
    const manager = new WorkerCronManager();
    // Simulate a PostgreSQL TIMESTAMPTZ(6) row with .456789s truncated to .456s in JS.
    const truncatedMs = new Date('2026-12-28T10:00:00.456Z');
    const storedMicros = truncatedMs.getTime() * 1000 + 789;
    mocks.prisma.functionWorker.findUnique.mockResolvedValue({
      ...oldWorker,
      updatedAt: truncatedMs,
    });
    mocks.prisma.functionWorker.update.mockImplementation(
      async ({ where, data }) => {
        const filter = where.updatedAt as { gte?: Date; lt?: Date } | undefined;
        const gteMicros = (filter?.gte?.getTime() ?? 0) * 1000;
        const ltMicros = (filter?.lt?.getTime() ?? 0) * 1000;
        if (!(storedMicros >= gteMicros && storedMicros < ltMicros)) {
          throw new Prisma.PrismaClientKnownRequestError('Worker changed', {
            clientVersion: Prisma.prismaVersion.client,
            code: 'P2025',
          });
        }
        return { ...oldWorker, ...data };
      }
    );

    const published = await manager.upsert({
      ...upsertInput,
      id: oldWorker.id,
      httpAccess: {
        visibility: 'Public',
        expectedUpdatedAt: truncatedMs,
      },
    });
    expect(published.visibility).toBe('Public');
    expect(published.httpPublishedAt).toBeInstanceOf(Date);
    expect(published.updatedAt.getTime()).toBeGreaterThanOrEqual(
      truncatedMs.getTime() + 1
    );
  });

  test('creates a worker revision and immutable binding snapshot when bindings change', async () => {
    const manager = new WorkerCronManager();
    const previousBinding = {
      id: 'binding-old',
      workerId: 'worker-a',
      moduleId: 'module-a',
      moduleRevisionId: 'module-revision-1',
      importAlias: '@shared/alerts',
      createdAt: new Date(),
      updatedAt: new Date(),
    };
    const nextBinding = {
      moduleId: 'module-a',
      moduleRevisionId: 'module-revision-2',
      importAlias: '@shared/alerts',
    };
    mocks.prisma.functionWorker.findUnique.mockResolvedValue({
      ...oldWorker,
      moduleBindings: [previousBinding],
    });
    mocks.prisma.functionWorker.update.mockResolvedValue({
      ...oldWorker,
      revision: 2,
    });
    mocks.prisma.functionWorkerRevision.create.mockResolvedValue({
      id: 'worker-revision-2',
    });

    await manager.upsert({
      ...upsertInput,
      id: 'worker-a',
      code: oldWorker.code,
      moduleBindings: [nextBinding],
    });

    expect(
      mocks.prisma.functionWorkerModuleBinding.deleteMany
    ).toHaveBeenCalledWith({ where: { workerId: 'worker-a' } });
    expect(
      mocks.prisma.functionWorkerModuleBinding.createMany
    ).toHaveBeenCalledWith({
      data: [{ workerId: 'worker-a', ...nextBinding }],
    });
    expect(mocks.prisma.functionWorkerRevision.create).toHaveBeenCalledWith({
      data: {
        workerId: 'worker-a',
        operatorId: undefined,
        revision: 2,
        code: oldWorker.code,
      },
    });
    expect(
      mocks.prisma.functionWorkerRevisionModuleBinding.createMany
    ).toHaveBeenCalledWith({
      data: [
        {
          workerRevisionId: 'worker-revision-2',
          ...nextBinding,
        },
      ],
    });
  });

  test('synchronizes environment variables inside the worker update transaction', async () => {
    const manager = new WorkerCronManager();
    const environmentVariables = [
      { key: 'API_URL', type: 'Text' as const, value: 'https://example.com' },
    ];
    let inTransaction = false;
    mocks.prisma.functionWorker.findUnique.mockResolvedValue(oldWorker);
    mocks.prisma.functionWorker.update.mockImplementation(async () => {
      expect(inTransaction).toBe(true);
      return updatedWorker;
    });
    mocks.syncWorkerEnvironmentVariables.mockImplementation(async () => {
      expect(inTransaction).toBe(true);
    });
    mocks.prisma.$transaction.mockImplementation(async (operation: any) => {
      inTransaction = true;
      try {
        return await operation(mocks.prisma);
      } finally {
        inTransaction = false;
      }
    });

    await manager.upsert({
      ...upsertInput,
      id: 'worker-a',
      environmentVariables,
    });

    expect(mocks.syncWorkerEnvironmentVariables).toHaveBeenCalledWith(
      mocks.prisma,
      'worker-a',
      environmentVariables
    );
  });

  test('leaves environment variables untouched when an update omits them', async () => {
    const manager = new WorkerCronManager();
    mocks.prisma.functionWorker.findUnique.mockResolvedValue(oldWorker);
    mocks.prisma.functionWorker.update.mockResolvedValue(updatedWorker);

    await manager.upsert({
      ...upsertInput,
      id: 'worker-a',
    });

    expect(mocks.syncWorkerEnvironmentVariables).not.toHaveBeenCalled();
  });

  test('delete publishes only after successful persistence', async () => {
    const manager = new WorkerCronManager();
    const oldRunner = seedRunner(manager);
    mocks.prisma.functionWorker.delete.mockResolvedValue(oldWorker);

    await manager.delete('workspace-a', 'worker-a');

    expect(oldRunner.stopCron).toHaveBeenCalledOnce();
    expect(manager.getRunner('worker-a')).toBeUndefined();
    expect(mocks.workerCronBroadcast.publish).toHaveBeenCalledWith(
      'delete',
      'workspace-a',
      'worker-a'
    );
  });

  test('failed deletion preserves the runner and is not broadcast', async () => {
    const manager = new WorkerCronManager();
    const oldRunner = seedRunner(manager);
    mocks.prisma.functionWorker.delete.mockRejectedValue(
      new Error('delete failed')
    );

    await expect(
      manager.delete('workspace-a', 'worker-a')
    ).rejects.toThrow('delete failed');

    expect(oldRunner.stopCron).not.toHaveBeenCalled();
    expect(manager.getRunner('worker-a')).toBe(oldRunner);
    expect(mocks.workerCronBroadcast.publish).not.toHaveBeenCalled();
  });
});
