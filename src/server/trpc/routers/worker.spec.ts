import { createId } from '@paralleldrive/cuid2';
import express, { type Request } from 'express';
import request from 'supertest';
import { createExpressMiddleware } from '@trpc/server/adapters/express';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

const mocks = vi.hoisted(() => {
  const endRequest = vi.fn();

  return {
    endRequest,
    env: { enableFunctionWorker: true, cache: {} },
    jwtVerify: vi.fn(() => ({
      id: 'user-id',
      username: 'user',
      role: 'user',
    })),
    getWorkspaceUser: vi.fn(async (_workspaceId: string, _userId: string) => ({
      role: 'owner',
    })),
    verifyUserApiKey: vi.fn(),
    promStartTimer: vi.fn(() => endRequest),
    findWorker: vi.fn(),
    findWorkers: vi.fn(),
    updateVisibility: vi.fn(),
    findEnvironmentVariables: vi.fn(),
    findWorkerRevisions: vi.fn(),
    findRevision: vi.fn(),
    setActive: vi.fn(),
    upsertWorker: vi.fn(),
    createAuditLog: vi.fn(),
    createWorkspaceMutationAuditLog: vi.fn(),
    execWorker: vi.fn(),
    execStoredWorker: vi.fn(),
    getSession: vi.fn(),
    resolveWorkerModuleBindingsFromCode: vi.fn(
      async () =>
        [] as Array<{
          moduleId: string;
          moduleRevisionId: string;
          importAlias: string;
        }>
    ),
    validateWorkerModuleBindings: vi.fn(async () => undefined),
    loadModuleArtifactsForBindings: vi.fn(
      async () => [] as Array<{ importAlias: string; compiledCode: string }>
    ),
  };
});

vi.mock('../../middleware/auth.js', () => ({
  jwtVerify: mocks.jwtVerify,
}));

vi.mock('../../model/auth.js', () => ({ authConfig: {} }));
vi.mock('@auth/express', () => ({ getSession: mocks.getSession }));

vi.mock('../../model/user.js', () => ({
  verifyUserApiKey: mocks.verifyUserApiKey,
}));

vi.mock('../../model/workspace.js', () => ({
  getWorkspaceUser: mocks.getWorkspaceUser,
}));

vi.mock('../../utils/prometheus/client.js', () => ({
  promTrpcRequest: { startTimer: mocks.promStartTimer },
}));

vi.mock('../../model/_client.js', () => ({
  prisma: {
    functionWorker: {
      findUnique: mocks.findWorker,
      findMany: mocks.findWorkers,
      updateMany: mocks.updateVisibility,
    },
    functionWorkerEnvironmentVariable: {
      findMany: mocks.findEnvironmentVariables,
    },
    functionWorkerRevision: {
      findMany: mocks.findWorkerRevisions,
      findUnique: mocks.findRevision,
    },
  },
}));

vi.mock('../../model/auditLog.js', () => ({
  createAuditLog: mocks.createAuditLog,
  createWorkspaceMutationAuditLog: mocks.createWorkspaceMutationAuditLog,
}));

vi.mock('../../model/worker/index.js', () => ({
  execWorker: mocks.execWorker,
  execStoredWorker: mocks.execStoredWorker,
}));

vi.mock('../../model/sharedModule/bindings.js', () => ({
  resolveWorkerModuleBindingsFromCode:
    mocks.resolveWorkerModuleBindingsFromCode,
  validateWorkerModuleBindings: mocks.validateWorkerModuleBindings,
  loadModuleArtifactsForBindings: mocks.loadModuleArtifactsForBindings,
  wrapSharedModuleDeclaration: (alias: string, declaration: string) =>
    `declare module '${alias}' {\n${declaration}\n}\n`,
}));

vi.mock('../../model/worker/manager.js', () => ({
  workerCronManager: {
    upsert: mocks.upsertWorker,
    setActive: mocks.setActive,
    delete: vi.fn(),
  },
}));

vi.mock('../../utils/env.js', () => ({ env: mocks.env }));

const browserHeaders = {
  host: 'dashboard.example',
  origin: 'https://dashboard.example',
  referer: 'https://dashboard.example/worker/add',
  'sec-fetch-site': 'same-origin',
};

async function createCaller(token = '') {
  // Reload both routers after resetModules so each test has its own rate-limit state.
  const { workerRouter } = await import('./worker.js');
  const { router } = await import('../trpc.js');
  const req = {
    method: 'POST',
    baseUrl: '/trpc',
    protocol: 'https',
    headers: browserHeaders,
    socket: { remoteAddress: '192.0.2.8' },
  } as unknown as Request;
  return router({ worker: workerRouter }).createCaller({
    token,
    timezone: 'utc',
    language: 'en',
    req,
    origin: '',
  }).worker;
}

function worker(workspaceId: string, id = createId()) {
  return {
    id,
    workspaceId,
    creatorId: null,
    ownerId: null,
    name: 'Worker',
    description: null,
    code: 'return true;',
    revision: 1,
    active: true,
    enableCron: false,
    cronExpression: null,
    visibility: 'Private' as const,
    createdAt: new Date('2026-08-15T00:00:00.000Z'),
    updatedAt: new Date('2026-08-15T00:00:00.000Z'),
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.getWorkspaceUser.mockResolvedValue({ role: 'owner' });
  mocks.createAuditLog.mockResolvedValue(undefined);
  mocks.execWorker.mockResolvedValue({ status: 'Success' });
  mocks.execStoredWorker.mockResolvedValue({ status: 'Success' });
  mocks.findEnvironmentVariables.mockResolvedValue([]);
  mocks.getSession.mockResolvedValue({ user: { id: 'user-id', name: 'User' } });
  mocks.env.enableFunctionWorker = true;
});

afterEach(() => {
  vi.resetModules();
});

describe('workerRouter environment variables', () => {
  test('returns Text values and no Secret values with updatedAt timestamps', async () => {
    const workspaceId = createId();
    const workerId = createId();
    const textUpdatedAt = new Date('2026-12-20T08:00:00.000Z');
    const secretUpdatedAt = new Date('2026-12-21T09:30:00.000Z');
    mocks.findWorker.mockResolvedValue({ id: workerId });
    mocks.findEnvironmentVariables.mockResolvedValue([
      {
        id: 'text',
        key: 'API_URL',
        type: 'Text',
        value: 'https://example.com',
        updatedAt: textUpdatedAt,
      },
      {
        id: 'secret',
        key: 'TOKEN',
        type: 'Secret',
        value: 'never-return',
        updatedAt: secretUpdatedAt,
      },
    ]);
    const caller = await createCaller();

    const result = await caller.getEnvironmentVariables({
      workspaceId,
      workerId,
    });

    expect(result).toEqual([
      {
        id: 'text',
        key: 'API_URL',
        type: 'Text',
        value: 'https://example.com',
        updatedAt: textUpdatedAt,
      },
      {
        id: 'secret',
        key: 'TOKEN',
        type: 'Secret',
        hasValue: true,
        updatedAt: secretUpdatedAt,
      },
    ]);
    expect(JSON.stringify(result)).not.toContain('never-return');
    expect(mocks.findWorker).toHaveBeenCalledWith({
      where: { id: workerId, workspaceId },
      select: { id: true },
    });
    expect(mocks.findEnvironmentVariables).toHaveBeenCalledWith({
      where: { workerId },
      orderBy: { createdAt: 'asc' },
    });
  });

  test('returns NOT_FOUND for a worker outside the current workspace', async () => {
    const workspaceId = createId();
    mocks.findWorker.mockResolvedValue(null);
    const caller = await createCaller();

    await expect(
      caller.getEnvironmentVariables({ workspaceId, workerId: createId() })
    ).rejects.toMatchObject({ code: 'NOT_FOUND', message: 'Worker not found' });
    expect(mocks.findEnvironmentVariables).not.toHaveBeenCalled();
  });

  test('forwards environment inputs to upsert without returning Secret values', async () => {
    const workspaceId = createId();
    const savedWorker = worker(workspaceId);
    const secret = 'never-return';
    mocks.upsertWorker.mockResolvedValue(savedWorker);
    const caller = await createCaller();

    const result = await caller.upsert({
      workspaceId,
      name: savedWorker.name,
      code: savedWorker.code,
      environmentVariables: [
        { key: 'API_URL', type: 'Text', value: 'https://example.com' },
        { key: 'TOKEN', type: 'Secret', value: secret },
      ],
    });

    expect(mocks.upsertWorker).toHaveBeenCalledWith({
      id: undefined,
      creatorId: 'user-id',
      operatorId: 'user-id',
      ownerId: 'user-id',
      workspaceId,
      name: savedWorker.name,
      description: undefined,
      code: savedWorker.code,
      enableCron: false,
      cronExpression: null,
      environmentVariables: [
        { key: 'API_URL', type: 'Text', value: 'https://example.com' },
        { key: 'TOKEN', type: 'Secret', value: secret },
      ],
    });
    expect(JSON.stringify(result)).not.toContain(secret);
  });

  test('persists module bindings inferred from worker imports', async () => {
    const workspaceId = createId();
    const savedWorker = worker(workspaceId);
    const code = `import { sendAlert } from '@shared/alert';`;
    const inferredBindings = [
      {
        moduleId: createId(),
        moduleRevisionId: createId(),
        importAlias: '@shared/alert',
      },
    ];
    mocks.resolveWorkerModuleBindingsFromCode.mockResolvedValueOnce(
      inferredBindings
    );
    mocks.upsertWorker.mockResolvedValue({ ...savedWorker, code });
    const caller = await createCaller();

    await caller.upsert({ workspaceId, name: savedWorker.name, code });

    expect(mocks.resolveWorkerModuleBindingsFromCode).toHaveBeenCalledWith(
      workspaceId,
      code,
      []
    );
    expect(mocks.validateWorkerModuleBindings).toHaveBeenCalledWith(
      workspaceId,
      inferredBindings,
      { allowedArchivedBindings: [] }
    );
    expect(mocks.upsertWorker).toHaveBeenCalledWith(
      expect.objectContaining({ moduleBindings: inferredBindings })
    );
  });

  test('returns each revision with its operator identity', async () => {
    const workspaceId = createId();
    const workerId = createId();
    const operatorId = createId();
    const operator = {
      id: operatorId,
      username: 'operator',
      nickname: 'Worker Operator',
      avatar: 'https://example.com/operator.png',
    };
    mocks.findWorker.mockResolvedValue({ id: workerId });
    mocks.findWorkerRevisions.mockResolvedValue([
      {
        id: createId(),
        workerId,
        operatorId,
        revision: 1,
        code: 'return true;',
        createdAt: new Date('2026-08-17T00:00:00.000Z'),
        operator,
      },
    ]);
    const caller = await createCaller();

    const result = await caller.getRevisions({ workspaceId, workerId });

    expect(result[0]?.operator).toEqual(operator);
    expect(mocks.findWorkerRevisions).toHaveBeenCalledWith({
      where: { workerId },
      include: {
        operator: {
          select: {
            id: true,
            username: true,
            nickname: true,
            avatar: true,
          },
        },
      },
      orderBy: { revision: 'desc' },
    });
  });

  test('returns creator and owner profiles for workspace worker queries', async () => {
    const workspaceId = createId();
    const savedWorker = worker(workspaceId);
    const creator = {
      id: 'user-id',
      username: 'user',
      nickname: 'Maintainer',
      avatar: null,
    };
    const owner = {
      id: 'owner-id',
      username: 'owner',
      nickname: null,
      avatar: null,
    };
    mocks.findWorker.mockResolvedValue({ ...savedWorker, creator, owner });
    const caller = await createCaller();

    const result = await caller.get({ workspaceId, workerId: savedWorker.id });

    expect(result?.creator).toEqual(creator);
    expect(result?.owner).toEqual(owner);
    expect(mocks.findWorker).toHaveBeenCalledWith({
      where: { id: savedWorker.id, workspaceId },
      include: {
        creator: {
          select: {
            id: true,
            username: true,
            nickname: true,
            avatar: true,
          },
        },
        owner: {
          select: {
            id: true,
            username: true,
            nickname: true,
            avatar: true,
          },
        },
      },
    });
  });

  test('only an explicit toggle changes activation, even with a stale editor payload or rollback', async () => {
    const workspaceId = createId();
    const row = worker(workspaceId);
    const inactive = { ...row, active: false };
    mocks.findWorker.mockResolvedValue(row);
    mocks.setActive.mockResolvedValue(inactive);
    mocks.upsertWorker.mockResolvedValue(inactive);
    mocks.findRevision.mockResolvedValue({
      revision: 1,
      code: 'return 1;',
      moduleBindings: [],
    });
    const caller = await createCaller();
    const target = { workspaceId, workerId: row.id };
    const disabled = await caller.toggleActive({ ...target, active: false });
    expect(disabled.active).toBe(false);
    expect(mocks.setActive).toHaveBeenCalledWith(workspaceId, row.id, false);
    const staleInput = {
      id: row.id,
      workspaceId,
      name: 'Edited',
      code: row.code,
      active: true,
    };
    await caller.upsert(staleInput);
    await caller.rollbackToRevision({ ...target, revisionId: createId() });
    expect(mocks.upsertWorker).toHaveBeenCalledTimes(2);
    for (const [update] of mocks.upsertWorker.mock.calls) {
      expect(update).not.toHaveProperty('active');
      expect(update.httpAccess).toBeUndefined();
    }
  });

  test('preserves legacy public visibility in listings and detail without exposing httpPublishedAt', async () => {
    const workspaceId = createId();
    const row = {
      ...worker(workspaceId),
      visibility: 'Public',
      httpPublishedAt: null,
      creator: null,
      owner: null,
    };
    mocks.findWorker.mockResolvedValue(row);
    mocks.findWorkers.mockResolvedValue([row]);
    const caller = await createCaller();
    const detail = await caller.get({ workspaceId, workerId: row.id });
    expect(detail?.visibility).toBe('Public');
    expect(detail).not.toHaveProperty('httpPublishedAt');
    expect(await caller.all({ workspaceId })).toEqual([detail]);
  });

  test.each([false, true])(
    'ignores a legacy dashboard Public default when editing an existing worker: %s',
    async (editing) => {
      const workspaceId = createId();
      const row = worker(workspaceId);
      mocks.findWorker.mockResolvedValue(row);
      mocks.upsertWorker.mockResolvedValue(row);
      const caller = await createCaller();
      const legacy = {
        workspaceId,
        id: editing ? row.id : undefined,
        name: 'Renamed',
        code: row.code,
        visibility: 'Public',
        active: true,
      };
      await caller.upsert(legacy);
      const [saved] = mocks.upsertWorker.mock.calls[0];
      expect(saved.name).toBe('Renamed');
      expect(saved.httpAccess).toBeUndefined();
      expect(saved).not.toHaveProperty('visibility');
      expect(mocks.createAuditLog.mock.calls[0][0].content).not.toContain(
        'Public'
      );
    }
  );

  test('restores a legacy endpoint without resaving a draft and rejects stale publication', async () => {
    const workspaceId = createId();
    const row = worker(workspaceId);
    const input = {
      workspaceId,
      workerId: row.id,
      expectedUpdatedAt: row.updatedAt.toISOString(),
      visibility: 'Public' as const,
    };
    mocks.getWorkspaceUser.mockResolvedValue({ role: 'write' });
    mocks.updateVisibility
      .mockResolvedValueOnce({ count: 1 })
      .mockResolvedValueOnce({ count: 0 });
    const caller = await createCaller();
    await caller.setHttpVisibility(input);
    expect(mocks.updateVisibility).toHaveBeenCalledWith({
      where: {
        id: row.id,
        workspaceId,
        updatedAt: {
          gte: row.updatedAt,
          lt: new Date(row.updatedAt.getTime() + 1),
        },
      },
      data: {
        visibility: 'Public',
        httpPublishedAt: expect.any(Date),
        updatedAt: expect.any(Date),
      },
    });
    const [{ data: publicationData }] = mocks.updateVisibility.mock.calls[0];
    expect(publicationData.updatedAt.getTime()).toBeGreaterThanOrEqual(
      row.updatedAt.getTime() + 1
    );
    await expect(caller.setHttpVisibility(input)).rejects.toMatchObject({
      code: 'CONFLICT',
    });
    expect(mocks.upsertWorker).not.toHaveBeenCalled();
    expect(mocks.createWorkspaceMutationAuditLog).toHaveBeenCalledOnce();
    expect(mocks.createWorkspaceMutationAuditLog).toHaveBeenCalledWith(
      expect.objectContaining({
        path: 'worker.setHttpVisibility',
        workspaceId,
        input,
      })
    );
  });

  test('requires the reviewed version when publishing with edits', async () => {
    const workspaceId = createId();
    const row = worker(workspaceId);
    const caller = await createCaller();
    const edit = { id: row.id, workspaceId, name: 'Edited', code: row.code };
    await expect(
      caller.upsert({ ...edit, httpAccess: { visibility: 'Public' } })
    ).rejects.toMatchObject({ code: 'BAD_REQUEST' });
    expect(mocks.upsertWorker).not.toHaveBeenCalled();
    mocks.findWorker.mockResolvedValue(row);
    mocks.upsertWorker.mockResolvedValue(row);
    await caller.upsert({
      ...edit,
      httpAccess: {
        visibility: 'Private',
        expectedUpdatedAt: row.updatedAt.toISOString(),
      },
    });
    expect(mocks.upsertWorker).toHaveBeenCalledWith(
      expect.objectContaining({
        httpAccess: { visibility: 'Private', expectedUpdatedAt: row.updatedAt },
      })
    );
  });

  test('publishes through the authenticated edit flow and records the visibility without code', async () => {
    const workspaceId = createId();
    const row = worker(workspaceId);
    mocks.upsertWorker.mockResolvedValue({
      ...row,
      visibility: 'Public',
      httpPublishedAt: new Date(),
    });
    const caller = await createCaller();
    const result = await caller.upsert({
      workspaceId,
      name: row.name,
      code: row.code,
      httpAccess: { visibility: 'Public' },
    });
    expect(result.visibility).toBe('Public');
    expect(mocks.upsertWorker).toHaveBeenCalledWith(
      expect.objectContaining({ httpAccess: { visibility: 'Public' } })
    );
    const audit = mocks.createAuditLog.mock.calls[0][0].content;
    expect(audit).toContain('visibility: Public');
    expect(audit).not.toContain(row.code);
  });

  test('allows a readonly worker owner to update the worker', async () => {
    const workspaceId = createId();
    const savedWorker = {
      ...worker(workspaceId),
      ownerId: 'user-id',
    };
    mocks.getWorkspaceUser.mockResolvedValue({ role: 'readOnly' });
    mocks.findWorker.mockResolvedValue({ ownerId: 'user-id' });
    mocks.upsertWorker.mockResolvedValue(savedWorker);
    const caller = await createCaller();

    await caller.upsert({
      id: savedWorker.id,
      workspaceId,
      name: savedWorker.name,
      code: savedWorker.code,
    });

    expect(mocks.upsertWorker).toHaveBeenCalledWith(
      expect.objectContaining({ id: savedWorker.id, ownerId: undefined })
    );
  });

  test('does not grant HTTP publication to a read-only Worker owner', async () => {
    const workspaceId = createId();
    const saved = worker(workspaceId);
    mocks.getWorkspaceUser.mockResolvedValue({ role: 'readOnly' });
    mocks.findWorker.mockResolvedValue({ ownerId: 'user-id' });
    const caller = await createCaller();
    await expect(
      caller.upsert({
        id: saved.id,
        workspaceId,
        name: saved.name,
        code: saved.code,
        httpAccess: {
          visibility: 'Public',
          expectedUpdatedAt: saved.updatedAt.toISOString(),
        },
      })
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(
      caller.setHttpVisibility({
        workspaceId,
        workerId: saved.id,
        visibility: 'Public',
        expectedUpdatedAt: saved.updatedAt.toISOString(),
      })
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect(mocks.upsertWorker).not.toHaveBeenCalled();
    expect(mocks.updateVisibility).not.toHaveBeenCalled();
  });

  test('denies a readonly non-owner from updating the worker', async () => {
    const workspaceId = createId();
    const savedWorker = worker(workspaceId);
    mocks.getWorkspaceUser.mockResolvedValue({ role: 'readOnly' });
    mocks.findWorker.mockResolvedValue({ ownerId: 'another-user' });
    const caller = await createCaller();

    await expect(
      caller.upsert({
        id: savedWorker.id,
        workspaceId,
        name: savedWorker.name,
        code: savedWorker.code,
      })
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect(mocks.upsertWorker).not.toHaveBeenCalled();
  });

  test('does not trust a requested ownerId when authorizing an update', async () => {
    const workspaceId = createId();
    const requestUserId = createId();
    const savedWorker = worker(workspaceId);
    mocks.getSession.mockResolvedValueOnce({
      user: { id: requestUserId, name: 'User' },
    });
    mocks.getWorkspaceUser.mockResolvedValue({ role: 'readOnly' });
    mocks.findWorker.mockResolvedValue({ ownerId: 'another-user' });
    const caller = await createCaller();

    await expect(
      caller.upsert({
        id: savedWorker.id,
        workspaceId,
        ownerId: requestUserId,
        name: savedWorker.name,
        code: savedWorker.code,
      })
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect(mocks.upsertWorker).not.toHaveBeenCalled();
  });

  test('allows an admin to assign a readonly workspace member as owner', async () => {
    const workspaceId = createId();
    const readonlyUserId = createId();
    const savedWorker = worker(workspaceId);
    mocks.getWorkspaceUser.mockImplementation(async (_workspaceId, userId) =>
      userId === readonlyUserId ? { role: 'readOnly' } : { role: 'admin' }
    );
    mocks.findWorker.mockResolvedValue({ ownerId: 'user-id' });
    mocks.upsertWorker.mockResolvedValue({
      ...savedWorker,
      ownerId: readonlyUserId,
    });
    const caller = await createCaller();

    await caller.upsert({
      id: savedWorker.id,
      workspaceId,
      ownerId: readonlyUserId,
      name: savedWorker.name,
      code: savedWorker.code,
    });

    expect(mocks.getWorkspaceUser).toHaveBeenCalledWith(
      workspaceId,
      readonlyUserId
    );
    expect(mocks.upsertWorker).toHaveBeenCalledWith(
      expect.objectContaining({ ownerId: readonlyUserId })
    );
  });

  test('denies a readonly owner from transferring ownership', async () => {
    const workspaceId = createId();
    const nextOwnerId = createId();
    const savedWorker = {
      ...worker(workspaceId),
      ownerId: 'user-id',
    };
    mocks.getWorkspaceUser.mockResolvedValue({ role: 'readOnly' });
    mocks.findWorker.mockResolvedValue({ ownerId: 'user-id' });
    const caller = await createCaller();

    await expect(
      caller.upsert({
        id: savedWorker.id,
        workspaceId,
        ownerId: nextOwnerId,
        name: savedWorker.name,
        code: savedWorker.code,
      })
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect(mocks.upsertWorker).not.toHaveBeenCalled();
  });

  test('executes a stored worker with fresh saved environment resolution', async () => {
    const workspaceId = createId();
    const storedWorker = worker(workspaceId);
    const payload = { action: 'run' };
    mocks.findWorker.mockResolvedValue(storedWorker);
    const caller = await createCaller();

    await caller.execute({ workspaceId, workerId: storedWorker.id, payload });

    expect(mocks.findWorker).toHaveBeenCalledWith({
      where: { id: storedWorker.id, workspaceId },
    });
    expect(mocks.execStoredWorker).toHaveBeenCalledWith(storedWorker, payload, {
      type: 'manual',
    });
    expect(mocks.execWorker).not.toHaveBeenCalled();
  });

  test('denies manual execution when the worker belongs to another workspace', async () => {
    const workspaceId = createId();
    const workerId = createId();
    mocks.findWorker.mockResolvedValue(null);
    const caller = await createCaller();

    await expect(caller.execute({ workspaceId, workerId })).rejects.toThrow(
      'Worker not found'
    );

    expect(mocks.findWorker).toHaveBeenCalledWith({
      where: { id: workerId, workspaceId },
    });
    expect(mocks.execStoredWorker).not.toHaveBeenCalled();
    expect(mocks.createAuditLog).not.toHaveBeenCalled();
  });

  test('uses only explicit test secrets and audits metadata once without logging arguments or results', async () => {
    const workspaceId = createId();
    const stored = worker(workspaceId);
    const id = createId();
    mocks.findWorker.mockResolvedValue({ ...stored, moduleBindings: [] });
    mocks.findEnvironmentVariables.mockResolvedValue([{ id, type: 'Secret' }]);
    mocks.execWorker.mockResolvedValueOnce({
      status: 'Failed',
      error: 'sensitive-error',
      logs: ['log-value'],
    });
    const caller = await createCaller();
    await caller.testCode({
      workspaceId,
      workerId: stored.id,
      code: 'return "draft-source";',
      payload: { message: 'payload-value' },
      environmentVariables: [
        { id, key: 'SAVED', type: 'Secret' },
        { key: 'TOKEN', type: 'Secret', value: 'draft-secret' },
      ],
    });
    expect(mocks.findWorker).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: stored.id, workspaceId },
      })
    );
    const execution = mocks.execWorker.mock.calls[0][1];
    expect(execution.environment).toEqual({ TOKEN: 'draft-secret' });
    expect(execution.secretValues).toEqual(['draft-secret']);
    expect(execution.context).toEqual({ type: 'test' });
    expect(mocks.createWorkspaceMutationAuditLog).not.toHaveBeenCalled();
    expect(mocks.createAuditLog).toHaveBeenCalledOnce();
    const audit = mocks.createAuditLog.mock.calls[0][0];
    expect(audit).toMatchObject({
      workspaceId,
      relatedId: stored.id,
      relatedType: 'FunctionWorker',
    });
    expect(audit.content).toContain('worker.testCode');
    expect(audit.content).toContain(execution.scope.executionId);
    expect(audit.content).toContain('"outcome":"Failed"');
    expect(audit.content).toContain('"actorId":"user-id"');
    expect(audit.content).toContain('"authMethod":"session"');
    expect(audit.content).toContain('192.0.2.8');
    expect(audit.content).not.toMatch(
      /draft-source|payload-value|draft-secret|sensitive-error|log-value|test-jwt/
    );
  });

  test.each([null, 'owner', 'admin', 'write', 'readOnly'])(
    'rejects and audits API keys with role %s before any Worker lookup',
    async (apiKeyRole) => {
      const workspaceId = createId();
      mocks.verifyUserApiKey.mockResolvedValue({
        id: 'user-id',
        role: 'admin',
        apiKeyRole,
        apiKeyWorkspaceId: apiKeyRole ? workspaceId : null,
        apiKeyId: 'key_fingerprint',
      });
      const caller = await createCaller('sk_test_key');
      for (const workerId of [undefined, createId()]) {
        await expect(
          caller.testCode({ workspaceId, workerId, code: 'test-source' })
        ).rejects.toMatchObject({ code: 'FORBIDDEN' });
      }
      expect(mocks.findWorker).not.toHaveBeenCalled();
      expect(mocks.execWorker).not.toHaveBeenCalled();
      expect(mocks.createAuditLog).toHaveBeenCalledTimes(2);
      const audit = mocks.createAuditLog.mock.calls[0][0].content;
      expect(audit).toContain('key_fingerprint');
      expect(audit).toContain('FORBIDDEN');
      expect(audit).not.toMatch(/sk_test_key|test-source/);
    }
  );

  test('requires login and accepts an authenticated admin session', async () => {
    const input = { workspaceId: createId(), code: 'return true;' };
    mocks.getSession.mockResolvedValueOnce(null);
    const caller = await createCaller();
    await expect(caller.testCode(input)).rejects.toMatchObject({
      code: 'UNAUTHORIZED',
    });
    mocks.getWorkspaceUser.mockResolvedValue({ role: 'admin' });
    await caller.testCode(input);
    expect(mocks.execWorker).toHaveBeenCalledOnce();
    expect(mocks.createAuditLog.mock.calls[0][0].content).toContain(
      '"authMethod":"session"'
    );
  });

  test('does not start a test when Workers are disabled', async () => {
    mocks.env.enableFunctionWorker = false;
    const caller = await createCaller();
    await expect(
      caller.testCode({ workspaceId: createId(), code: 'return true;' })
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect(mocks.execWorker).not.toHaveBeenCalled();
    expect(mocks.createAuditLog.mock.calls[0][0].content).toContain(
      'FORBIDDEN'
    );
  });

  test('audits concurrent denials and releases the slot after an execution throws', async () => {
    const input = { workspaceId: createId(), code: 'return true;' };
    const caller = await createCaller();
    const running = Promise.withResolvers<void>();
    const execution = Promise.withResolvers<never>();
    mocks.execWorker.mockImplementationOnce(() => {
      running.resolve();
      return execution.promise;
    });
    const first = caller.testCode(input);
    await running.promise;
    await expect(caller.testCode(input)).rejects.toMatchObject({
      code: 'TOO_MANY_REQUESTS',
    });
    execution.reject(new Error('private execution details'));
    await expect(first).rejects.toThrow('private execution details');
    await caller.testCode(input);
    const logs = mocks.createAuditLog.mock.calls.map(([row]) => row.content);
    expect(logs).toEqual([
      expect.stringContaining('TOO_MANY_REQUESTS'),
      expect.stringContaining('INTERNAL_SERVER_ERROR'),
      expect.stringContaining('Success'),
    ]);
    expect(logs.join('')).not.toContain('private execution details');
  });

  test('loads inferred module artifacts when testing unsaved imports', async () => {
    const workspaceId = createId();
    const storedWorker = worker(workspaceId);
    const code = `import { sendAlert } from '@shared/alert';`;
    const inferredBindings = [
      {
        moduleId: createId(),
        moduleRevisionId: createId(),
        importAlias: '@shared/alert',
      },
    ];
    const artifacts = [
      { importAlias: '@shared/alert', compiledCode: 'export const value = 1;' },
    ];
    mocks.findWorker.mockResolvedValue({
      id: storedWorker.id,
      ownerId: 'user-id',
      moduleBindings: [],
    });
    mocks.resolveWorkerModuleBindingsFromCode.mockResolvedValueOnce(
      inferredBindings
    );
    mocks.loadModuleArtifactsForBindings.mockResolvedValueOnce(artifacts);
    const caller = await createCaller();

    await caller.testCode({
      workspaceId,
      workerId: storedWorker.id,
      code,
    });

    expect(mocks.loadModuleArtifactsForBindings).toHaveBeenCalledWith(
      inferredBindings
    );
    expect(mocks.execWorker).toHaveBeenCalledWith(
      code,
      expect.objectContaining({ modules: artifacts })
    );
  });

  test('allows a readonly worker owner to test saved worker code', async () => {
    const workspaceId = createId();
    const storedWorker = worker(workspaceId);
    mocks.getWorkspaceUser.mockResolvedValue({ role: 'readOnly' });
    mocks.findWorker.mockResolvedValue({
      ...storedWorker,
      ownerId: 'user-id',
      moduleBindings: [],
      environmentVariables: [],
    });
    const caller = await createCaller();

    await caller.testCode({
      workspaceId,
      workerId: storedWorker.id,
      code: storedWorker.code,
    });

    expect(mocks.execWorker).toHaveBeenCalledOnce();
  });

  test('denies readonly non-owners without consuming their test budget', async () => {
    const workspaceId = createId();
    const stored = worker(workspaceId);
    const input = { workspaceId, workerId: stored.id, code: stored.code };
    mocks.getWorkspaceUser.mockResolvedValue({ role: 'readOnly' });
    mocks.findWorker.mockResolvedValue({ ...stored, ownerId: 'another-user' });
    const caller = await createCaller();

    for (let i = 0; i < 10; i++) {
      await expect(caller.testCode(input)).rejects.toMatchObject({
        code: 'FORBIDDEN',
      });
    }
    expect(mocks.execWorker).not.toHaveBeenCalled();
    expect(mocks.createAuditLog).toHaveBeenCalledTimes(10);

    mocks.findWorker.mockResolvedValue({
      ...stored,
      ownerId: 'user-id',
      moduleBindings: [],
      environmentVariables: [],
    });
    await caller.testCode(input);
    expect(mocks.execWorker).toHaveBeenCalledOnce();
  });

  test.each(['write', 'readOnly'])(
    'does not let a %s member present a draft as a saved Worker',
    async (role) => {
      const workspaceId = createId();
      const stored = worker(workspaceId);
      const binding = {
        moduleId: createId(),
        moduleRevisionId: createId(),
        importAlias: '@shared/labels',
      };
      mocks.getWorkspaceUser.mockResolvedValue({ role });
      mocks.findWorker.mockResolvedValue({
        ...stored,
        ownerId: 'user-id',
        moduleBindings: [binding],
        environmentVariables: [],
      });
      mocks.findEnvironmentVariables.mockResolvedValue([
        { key: 'LABEL', value: 'saved' },
      ]);
      const caller = await createCaller();
      const saved = { workspaceId, workerId: stored.id, code: stored.code };
      for (const changes of [
        { workerId: undefined },
        { code: 'return false;' },
        { moduleBindings: [] },
        { moduleBindings: [{ ...binding, moduleRevisionId: createId() }] },
        {
          environmentVariables: [
            { key: 'LABEL', type: 'Text' as const, value: 'draft' },
          ],
        },
        {
          environmentVariables: [
            { key: 'TOKEN', type: 'Secret' as const, value: 'temporary' },
          ],
        },
      ]) {
        await expect(
          caller.testCode({ ...saved, ...changes })
        ).rejects.toMatchObject({ code: 'FORBIDDEN' });
      }
      expect(mocks.execWorker).not.toHaveBeenCalled();
      await caller.testCode({
        ...saved,
        moduleBindings: [binding],
        environmentVariables: [{ key: 'LABEL', type: 'Text', value: 'saved' }],
      });
      expect(mocks.execWorker).toHaveBeenCalledOnce();
      expect(mocks.loadModuleArtifactsForBindings).toHaveBeenCalledWith([
        binding,
      ]);
    }
  );

  test('creates a fresh workspace-scoped identity for every code test', async () => {
    const workspaceId = createId();
    const caller = await createCaller();

    await caller.testCode({ workspaceId, code: 'return true;' });
    await caller.testCode({ workspaceId, code: 'return true;' });

    const firstScope = mocks.execWorker.mock.calls[0][1].scope;
    const secondScope = mocks.execWorker.mock.calls[1][1].scope;
    expect(firstScope).toMatchObject({ kind: 'test', workspaceId });
    expect(firstScope.executionId).toEqual(expect.any(String));
    expect(secondScope).toMatchObject({ kind: 'test', workspaceId });
    expect(secondScope.executionId).not.toBe(firstScope.executionId);
  });

  test('does not resolve saved environment for a worker outside the workspace', async () => {
    const workspaceId = createId();
    const workerId = createId();
    mocks.findWorker.mockResolvedValue(null);
    const caller = await createCaller();

    await expect(
      caller.testCode({ workspaceId, workerId, code: 'return true;' })
    ).rejects.toThrow('Worker not found');

    expect(mocks.findEnvironmentVariables).not.toHaveBeenCalled();
    expect(mocks.execWorker).not.toHaveBeenCalled();
  });
});

describe('dashboard-only code operations', () => {
  test('rejects direct, cross-origin, non-dashboard and mixed credentials in a batch', async () => {
    const { workerRouter } = await import('./worker.js');
    const { sharedModuleRouter } = await import('./sharedModule.js');
    const { createContext, router } = await import('../trpc.js');
    const app = express();
    app.set('trust proxy', true);
    app.use(express.json());
    app.use(
      '/trpc',
      createExpressMiddleware({
        router: router({
          worker: workerRouter,
          sharedModule: sharedModuleRouter,
        }),
        createContext,
      })
    );
    const workspaceId = createId();
    const workerId = createId();
    mocks.verifyUserApiKey.mockResolvedValue({
      id: 'user-id',
      role: 'admin',
      apiKeyRole: 'owner',
      apiKeyWorkspaceId: workspaceId,
    });
    const operations = {
      'worker.execute': { workspaceId, workerId },
      'worker.testCode': { workspaceId, code: 'return true;' },
      'worker.upsert': { workspaceId, code: 'return true;', name: 'New' },
      'worker.toggleActive': { workspaceId, workerId, active: true },
      'worker.setHttpVisibility': {
        workspaceId,
        workerId,
        visibility: 'Public',
        expectedUpdatedAt: '2026-08-15T00:00:00.000Z',
      },
      'worker.rollbackToRevision': {
        workspaceId,
        workerId,
        revisionId: createId(),
      },
      'sharedModule.validate': { workspaceId, source: 'export const n = 1;' },
      'sharedModule.publish': {
        workspaceId,
        name: 'Numbers',
        importAlias: '@shared/numbers',
        source: 'export const n = 1;',
      },
    };
    const paths = Object.keys(operations);
    const body = Object.fromEntries(Object.values(operations).entries());
    const url = `/trpc/${paths.join(',')}?batch=1`;
    const headers = { ...browserHeaders, 'x-forwarded-proto': 'https' };
    for (const requestHeaders of [
      {},
      { ...headers, authorization: 'Bearer sk_owner' },
      { ...headers, authorization: 'Bearer login-jwt' },
      { ...headers, 'x-api-key': 'sk_owner' },
      { ...headers, origin: 'https://other.example' },
      { ...headers, origin: 'null' },
      { ...headers, referer: 'https://dashboard.example/p/page' },
      { ...headers, 'sec-fetch-site': 'same-site' },
      { ...headers, 'sec-fetch-site': '' },
      { ...headers, 'x-forwarded-proto': 'http' },
    ]) {
      const res = await request(app).post(url).set(requestHeaders).send(body);
      expect(res.status).toBe(403);
      expect(res.body.map((item: any) => item.error.data.code)).toEqual(
        paths.map(() => 'FORBIDDEN')
      );
    }
    expect(mocks.execStoredWorker).not.toHaveBeenCalled();
    expect(mocks.execWorker).not.toHaveBeenCalled();
    expect(mocks.findWorker).not.toHaveBeenCalled();
    expect(mocks.upsertWorker).not.toHaveBeenCalled();
    expect(mocks.updateVisibility).not.toHaveBeenCalled();
    mocks.findWorker.mockResolvedValue(worker(workspaceId, workerId));
    mocks.updateVisibility.mockResolvedValueOnce({ count: 1 });
    await request(app)
      .post(
        '/trpc/worker.testCode,worker.execute,worker.setHttpVisibility?batch=1'
      )
      .set(headers)
      .send({
        0: operations['worker.testCode'],
        1: operations['worker.execute'],
        2: operations['worker.setHttpVisibility'],
      })
      .expect(200);
    expect(mocks.execStoredWorker).toHaveBeenCalledOnce();
    expect(mocks.execWorker).toHaveBeenCalledOnce();
    expect(mocks.updateVisibility).toHaveBeenCalledOnce();
  });

  test('keeps the API key read path available but rejects an inactive manual run', async () => {
    const workspaceId = createId();
    const saved = {
      ...worker(workspaceId),
      active: false,
      creator: null,
      owner: null,
    };
    mocks.verifyUserApiKey.mockResolvedValue({ id: 'user-id', role: 'user' });
    mocks.findWorker.mockResolvedValue(saved);
    const input = { workspaceId, workerId: saved.id };
    const api = await createCaller('sk_read');
    expect(await api.get(input)).toEqual(saved);
    const dashboard = await createCaller();
    await expect(dashboard.execute(input)).rejects.toMatchObject({
      code: 'FORBIDDEN',
    });
    expect(mocks.execStoredWorker).not.toHaveBeenCalled();
  });
});

describe('worker write role', () => {
  test.each([false, true])(
    'can save workers with an existing id: %s',
    async (existing) => {
      const workspaceId = createId();
      const savedWorker = worker(workspaceId);
      mocks.getWorkspaceUser.mockResolvedValue({ role: 'write' });
      mocks.findWorker.mockResolvedValue({
        ownerId: 'another-user',
        moduleBindings: [],
      });
      mocks.upsertWorker.mockResolvedValue(savedWorker);
      const caller = await createCaller();
      await expect(
        caller.upsert({
          workspaceId,
          ...(existing ? { id: savedWorker.id } : {}),
          name: savedWorker.name,
          code: savedWorker.code,
        })
      ).resolves.toEqual(savedWorker);
      expect(mocks.createAuditLog).toHaveBeenCalledOnce();
    }
  );

  test('cannot delete a worker or transfer its ownership', async () => {
    const workspaceId = createId();
    const savedWorker = worker(workspaceId);
    mocks.getWorkspaceUser.mockResolvedValue({ role: 'write' });
    mocks.findWorker.mockResolvedValue({
      ownerId: 'user-id',
      moduleBindings: [],
    });
    const caller = await createCaller();
    await expect(
      caller.delete({ workspaceId, workerId: savedWorker.id })
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(
      caller.upsert({
        workspaceId,
        id: savedWorker.id,
        name: savedWorker.name,
        code: savedWorker.code,
        ownerId: createId(),
      })
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect(mocks.upsertWorker).not.toHaveBeenCalled();
    expect(mocks.createAuditLog).not.toHaveBeenCalled();
  });

  test('execute rejects readOnly owners and allows write members', async () => {
    const workspaceId = createId();
    const storedWorker = { ...worker(workspaceId), ownerId: 'user-id' };
    mocks.findWorker.mockResolvedValue(storedWorker);

    mocks.getWorkspaceUser.mockResolvedValueOnce({ role: 'readOnly' });
    const caller = await createCaller();
    await expect(
      caller.execute({ workspaceId, workerId: storedWorker.id })
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect(mocks.execStoredWorker).not.toHaveBeenCalled();

    mocks.getWorkspaceUser.mockResolvedValueOnce({ role: 'write' });
    await caller.execute({ workspaceId, workerId: storedWorker.id });
    expect(mocks.execStoredWorker).toHaveBeenCalledOnce();
  });

  test.each(['write', 'readOnly'])(
    'testCode denies a %s owner on a Worker with Secrets even with an empty draft',
    async (role) => {
      const workspaceId = createId();
      const stored = worker(workspaceId);
      mocks.findWorker.mockResolvedValue({
        ...stored,
        ownerId: 'user-id',
        moduleBindings: [],
        environmentVariables: [{ id: createId() }],
      });
      const caller = await createCaller();
      const input = { workspaceId, workerId: stored.id, code: stored.code };
      mocks.getWorkspaceUser.mockResolvedValue({ role });
      await expect(
        caller.testCode({ ...input, environmentVariables: [] })
      ).rejects.toMatchObject({ code: 'FORBIDDEN' });
      expect(mocks.findEnvironmentVariables).not.toHaveBeenCalled();
      expect(mocks.execWorker).not.toHaveBeenCalled();

      mocks.getWorkspaceUser.mockResolvedValue({ role: 'admin' });
      await caller.testCode(input);
      expect(mocks.execWorker.mock.calls[0][1].environment).toEqual({});
      expect(mocks.findEnvironmentVariables).toHaveBeenCalledWith({
        where: { workerId: stored.id, type: 'Text' },
        select: { key: true, value: true },
      });
    }
  );

  test('testCode allows write users to run saved code with saved Text variables', async () => {
    const workspaceId = createId();
    const stored = worker(workspaceId);
    mocks.getWorkspaceUser.mockResolvedValue({ role: 'write' });
    mocks.findWorker.mockResolvedValue({
      ...stored,
      ownerId: 'another-user',
      moduleBindings: [],
      environmentVariables: [],
    });
    mocks.findEnvironmentVariables.mockResolvedValue([
      { key: 'PUBLIC_URL', value: 'https://example.com' },
    ]);
    const caller = await createCaller();
    await caller.testCode({
      workspaceId,
      workerId: stored.id,
      code: stored.code,
    });
    expect(mocks.execWorker.mock.calls[0][1].environment).toEqual({
      PUBLIC_URL: 'https://example.com',
    });
  });

  test('readOnly API key cannot edit owned worker via upsert or toggleActive', async () => {
    const workspaceId = createId();
    const storedWorker = { ...worker(workspaceId), ownerId: 'user-id' };
    mocks.getWorkspaceUser.mockResolvedValue({ role: 'owner' });
    mocks.findWorker.mockResolvedValue({
      ...storedWorker,
      moduleBindings: [],
    });
    mocks.verifyUserApiKey.mockResolvedValue({
      id: 'user-id',
      username: 'user',
      role: 'admin',
      apiKeyRole: 'readOnly',
      apiKeyWorkspaceId: null,
    });

    const apiKeyCaller = await createCaller('sk_readonly');

    await expect(
      apiKeyCaller.upsert({
        id: storedWorker.id,
        workspaceId,
        name: 'Updated',
        code: 'return 1;',
      })
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(
      apiKeyCaller.toggleActive({
        workspaceId,
        workerId: storedWorker.id,
        active: false,
      })
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect(mocks.upsertWorker).not.toHaveBeenCalled();
  });
});
