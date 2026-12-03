import { createId } from '@paralleldrive/cuid2';
import type { Request } from 'express';
import { beforeEach, expect, test, vi } from 'vitest';
import { prisma } from '../../model/_client.js';
import {
  bindingInclude,
  businessAttemptRunner,
  resolveBusinessTiers,
} from '../../model/aiModel.js';
import {
  recordAIRouterNodeCircuitFailure,
  resetAIRouterCircuitBreaker,
} from '../../model/aiRouter.js';
import { router } from '../trpc.js';
import { aiModelRouter } from './aiModel.js';
import { aiRouterRouter } from './aiRouter.js';

const mocks = vi.hoisted(() => ({
  membership: vi.fn<() => Promise<{ role: string } | null>>(),
  findModel: vi.fn(),
  findRouter: vi.fn(),
  audit: vi.fn(),
  routerLog: vi.fn(),
}));
vi.mock(
  import('../../model/aiRouter/circuitBreaker.js'),
  async (importOriginal) => {
    const actual = await importOriginal();
    return {
      ...actual,
      aiRouterCircuitBreaker: new actual.AIRouterCircuitBreaker({
        redisUrl: null,
      }),
    };
  }
);
vi.mock('../../model/_client.js', () => ({
  prisma: {
    aIModel: { findUnique: mocks.findModel },
    aIRouter: { findFirst: mocks.findRouter },
    aIRouterLogs: { create: mocks.routerLog },
    aIModelAttempt: {
      create: vi.fn(async () => ({ id: 'attempt' })),
      update: vi.fn(),
    },
    aIModelRequest: { update: vi.fn() },
    workspaceAuditLog: { create: mocks.audit },
  },
}));
vi.mock('../../middleware/auth.js', () => ({
  jwtVerify: () => ({ id: 'operator', username: 'Operator', role: 'user' }),
}));
vi.mock('../../model/auth.js', () => ({ authConfig: {} }));
vi.mock('../../model/user.js', () => ({ verifyUserApiKey: vi.fn() }));
vi.mock('../../model/workspace.js', () => ({
  getWorkspaceUser: mocks.membership,
}));

const caller = router({
  aiModel: aiModelRouter,
  aiRouter: aiRouterRouter,
}).createCaller({
  token: 'test-session',
  timezone: 'utc',
  language: 'en',
  origin: '',
  req: {} as Request,
});
const workspaceId = createId();
const otherWorkspaceId = createId();
const alpha = { workspaceId, modelId: 'alpha' };
const beta = { workspaceId, modelId: 'beta' };
const direct = { workspaceId, modelId: 'direct' };
const other = { workspaceId: otherWorkspaceId, modelId: 'alpha' };
const testCredential = 'only-present-in-fixture';
const routerId = 'shared-router';
const rawNode = {
  id: 'node-0',
  routerId,
  circuitFailureThreshold: 1,
  circuitCooldownMs: 60_000,
};

function bindingFor(key: typeof alpha) {
  const isDirect = key.modelId === direct.modelId;
  const gatewayIds = isDirect
    ? ['primary']
    : ['primary', 'secondary', 'restricted'];
  const targets = gatewayIds.map((gatewayId) => ({
    ...key,
    gatewayId,
    provider: 'openai',
    upstreamModel: 'upstream-' + gatewayId,
    fallback: gatewayId === 'secondary',
    gateway: {
      id: gatewayId,
      workspaceId: key.workspaceId,
      modelApiKey: testCredential,
      allowedUserIds: gatewayId === 'restricted' ? ['another-user'] : [],
    },
  }));
  const nodes = targets.map((target, order) => ({
    ...rawNode,
    id: 'node-' + order,
    workspaceId: key.workspaceId,
    gatewayId: target.gatewayId,
    enabled: true,
    provider: 'openai',
    order,
    weight: 100,
  }));
  return {
    ...key,
    targets,
    routerId: isDirect ? null : routerId,
    router: isDirect
      ? null
      : {
          id: routerId,
          workspaceId: key.workspaceId,
          enabled: true,
          tiers: [{ id: 'primary-tier', order: 0, nodes }],
        },
  };
}

beforeEach(async () => {
  vi.clearAllMocks();
  mocks.membership.mockResolvedValue({ role: 'write' });
  mocks.routerLog.mockResolvedValue({ id: 'router-log' });
  mocks.findRouter.mockResolvedValue({ id: routerId, nodes: [rawNode] });
  mocks.findModel.mockImplementation(
    ({ where: { workspaceId_modelId: key } }) =>
      [alpha, beta, direct, other].some(
        (value) =>
          value.workspaceId === key.workspaceId && value.modelId === key.modelId
      )
        ? bindingFor(key)
        : null
  );
  await resetAIRouterCircuitBreaker();
});

async function failModelRequest(key: typeof alpha) {
  const binding = await prisma.aIModel.findUnique({
    where: { workspaceId_modelId: key },
    include: bindingInclude,
  });
  if (!binding) throw new Error('Missing test binding');
  const tiers = resolveBusinessTiers(binding, 'operator');
  return businessAttemptRunner(binding, tiers, 'operator', {
    id: 'request',
    createdAt: new Date(),
  })({
    workspaceId: key.workspaceId,
    routerId: binding.routerId ?? '',
    protocol: 'openai-chat',
    requestPayload: {},
    executeAttempt: async ({ node }) => ({
      ok: false,
      committed: false,
      gatewayId: node.gatewayId,
      statusCode: 503,
      failure: { message: 'private upstream error' },
    }),
  });
}

test('reads runtime failures and resets only one node on the selected model', async () => {
  for (const key of [alpha, beta, other]) await failModelRequest(key);
  await recordAIRouterNodeCircuitFailure(rawNode);
  const nodes = await caller.aiModel.circuitStatus(alpha);
  expect(nodes).toHaveLength(2);
  expect(nodes[0]).toMatchObject({
    nodeId: [workspaceId, 'alpha', 'node-0'].join(':'),
    gatewayId: 'primary',
    provider: 'openai',
    upstreamModel: 'upstream-primary',
    tierOrder: 0,
    nodeOrder: 0,
    enabled: true,
    state: 'open',
    consecutiveFailures: 1,
  });
  expect(nodes[1]).toMatchObject({ nodeOrder: 1, state: 'open' });
  expect(JSON.stringify(nodes)).not.toContain(testCredential);
  expect(JSON.stringify(nodes)).not.toMatch(
    /private upstream error|restricted/
  );
  expect(mocks.routerLog).toHaveBeenCalledWith(
    expect.objectContaining({ data: expect.objectContaining({ routerId }) })
  );

  expect(
    await caller.aiModel.resetCircuit({ ...alpha, nodeId: nodes[0].nodeId })
  ).toEqual({ resetCount: 1 });
  expect(mocks.audit).toHaveBeenCalledWith({
    data: expect.objectContaining({
      workspaceId,
      content: expect.stringContaining('aiModel.resetCircuit'),
    }),
  });
  expect(mocks.audit.mock.calls[0][0].data.content).toContain(
    'Operator(operator)'
  );
  expect(mocks.audit.mock.calls[0][0].data.content).toContain(nodes[0].nodeId);
  expect(
    (await caller.aiModel.circuitStatus(alpha)).map((n) => n.state)
  ).toEqual(['closed', 'open']);
  expect(
    (await caller.aiRouter.circuitStatus({ workspaceId, routerId }))[0].state
  ).toBe('open');

  expect(await caller.aiRouter.resetCircuit({ workspaceId, routerId })).toEqual(
    { resetCount: 1 }
  );
  expect(
    (await caller.aiRouter.circuitStatus({ workspaceId, routerId }))[0].state
  ).toBe('closed');
  expect((await caller.aiModel.circuitStatus(alpha))[1].state).toBe('open');
  for (const key of [beta, other])
    expect((await caller.aiModel.circuitStatus(key))[0].state).toBe('open');
});

test('requires workspace write access and an eligible node of the selected model', async () => {
  await failModelRequest(alpha);
  const [node] = await caller.aiModel.circuitStatus(alpha);
  mocks.membership.mockResolvedValue({ role: 'readOnly' });
  expect((await caller.aiModel.circuitStatus(alpha))[0].state).toBe('open');
  await expect(
    caller.aiModel.resetCircuit({ ...alpha, nodeId: node.nodeId })
  ).rejects.toMatchObject({ code: 'FORBIDDEN' });
  mocks.membership.mockResolvedValue(null);
  await expect(caller.aiModel.circuitStatus(alpha)).rejects.toMatchObject({
    code: 'FORBIDDEN',
  });
  mocks.membership.mockResolvedValue({ role: 'write' });
  for (const key of [beta, other]) {
    await expect(
      caller.aiModel.resetCircuit({ ...key, nodeId: node.nodeId })
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
  }
  for (const nodeId of [
    rawNode.id,
    [workspaceId, 'alpha', 'node-2'].join(':'),
  ]) {
    await expect(
      caller.aiModel.resetCircuit({ ...alpha, nodeId })
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
  }
  await expect(
    caller.aiModel.circuitStatus({ ...alpha, modelId: 'missing' })
  ).rejects.toMatchObject({ code: 'NOT_FOUND' });
  expect((await caller.aiModel.circuitStatus(alpha))[0].state).toBe('open');
  expect(mocks.audit).not.toHaveBeenCalled();
});

test('uses the direct connection key and default breaker settings', async () => {
  for (let attempt = 0; attempt < 3; attempt++) await failModelRequest(direct);
  const [node] = await caller.aiModel.circuitStatus(direct);
  expect(node).toMatchObject({
    nodeId: [workspaceId, 'direct', 'primary'].join(':'),
    gatewayId: 'primary',
    tierOrder: null,
    enabled: true,
    state: 'open',
    consecutiveFailures: 3,
  });
  expect(
    await caller.aiModel.resetCircuit({ ...direct, nodeId: node.nodeId })
  ).toEqual({ resetCount: 1 });
  expect((await caller.aiModel.circuitStatus(direct))[0].state).toBe('closed');
  expect(mocks.routerLog).not.toHaveBeenCalled();
});
