import 'express-async-errors';
import express, { type Request } from 'express';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import OpenAI from 'openai';
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
  vi,
} from 'vitest';
import { ROLES } from '@tianji/shared';
import { prisma } from '../model/_client.js';
import { generateUserApiKey } from '../model/user.js';
import { drainAIGatewayRequests } from '../model/aiGateway/shutdown.js';
import { sendNotification } from '../model/notification/index.js';
import { checkBusinessThreshold, utcDayStart } from '../model/aiModel.js';
import { router } from '../trpc/trpc.js';
import { aiModelRouter as management } from '../trpc/routers/aiModel.js';
import { aiGatewayRouter as gateways } from '../trpc/routers/aiGateway.js';
import { aiRouterRouter as routers } from '../trpc/routers/aiRouter.js';
import { aiModelRouter } from './aiModel.js';
import { aiGatewayRouter } from './aiGateway.js';
import { aiRouterRouter } from './aiRouter.js';

vi.mock('../model/notification/index.js', () => ({
  sendNotification: vi.fn(),
}));
const procedures = router({
  aiModel: management,
  aiGateway: gateways,
  aiRouter: routers,
});
const localDatabase =
  process.env.DATABASE_URL &&
  ['localhost', '127.0.0.1', '[::1]'].includes(
    new URL(process.env.DATABASE_URL).hostname
  );

describe.skipIf(!localDatabase)(
  'workspace model endpoints with PostgreSQL',
  () => {
    let server: Server;
    let origin: string;
    let first: string,
      second: string,
      ownerId: string,
      readerId: string,
      key: string,
      readKey: string;
    let primary: string, backup: string, other: string, routerId: string;
    const credentials = new Map<string, string>();
    const upstream =
      vi.fn<(_: string, model: string, stream: boolean) => Response>();
    const target = (
      gatewayId: string,
      upstreamModel: string,
      fallback = false,
      options: { tier?: number; order?: number; weight?: number } = {}
    ) => ({
      gatewayId,
      upstreamModel,
      provider: 'openai' as const,
      fallback,
      tier: options.tier ?? 0,
      order: options.order ?? 0,
      weight: options.weight ?? 100,
    });
    function caller(token = key) {
      return procedures.createCaller({
        token,
        timezone: 'utc',
        language: 'en',
        origin,
        req: { headers: {} } as Request,
      });
    }
    function bind(
      workspaceId: string,
      modelId: string,
      targets: ReturnType<typeof target>[]
    ) {
      return {
        workspaceId,
        modelId,
        name: modelId,
        targets,
        published: true,
        dailyThreshold: null,
        notificationId: null,
      };
    }
    function reply(model: string, cost?: string | number) {
      return Response.json({
        id: 'completion',
        object: 'chat.completion',
        created: 1,
        model,
        choices: [
          {
            index: 0,
            finish_reason: 'stop',
            message: { role: 'assistant', content: 'Hola' },
          },
        ],
        usage: {
          prompt_tokens: 5,
          completion_tokens: 3,
          total_tokens: 8,
          cost,
        },
      });
    }
    function fail(status: number, cost?: number) {
      return Response.json(
        {
          error: {
            message: 'Upstream unavailable',
            usage: { prompt_tokens: 1, completion_tokens: 0, cost },
          },
        },
        { status }
      );
    }
    function http(path: string, token: string, body?: Record<string, unknown>) {
      return fetch(origin + path, {
        method: body ? 'POST' : 'GET',
        headers: {
          authorization: 'Bearer ' + token,
          'content-type': 'application/json',
        },
        ...(body && { body: JSON.stringify(body) }),
      });
    }
    function chat(
      workspaceId: string,
      model: string,
      extras = {},
      token = key
    ) {
      return http('/api/ai/' + workspaceId + '/v1/chat/completions', token, {
        model,
        messages: [{ role: 'user', content: 'Hola' }],
        ...extras,
      });
    }
    function history(workspaceId: string, modelId: string) {
      return caller().aiModel.requests({ workspaceId, modelId });
    }

    async function connection(workspaceId: string, name: string) {
      const modelApiKey = randomUUID();
      credentials.set(modelApiKey, name);
      const row = await caller().aiGateway.create({
        workspaceId,
        name,
        provider: 'openai',
        modelApiKey,
        customModelBaseUrl: null,
        customModelName: null,
        customModelInputPrice: null,
        customModelOutputPrice: null,
        customModelStrategy: null,
      });
      return row.id;
    }

    beforeAll(async () => {
      const app = express();
      app.use(express.json());
      app.use('/api/ai', aiGatewayRouter, aiModelRouter);
      app.use('/api/ai-router', aiRouterRouter);
      server = app.listen(0, '127.0.0.1');
      await once(server, 'listening');
      origin = 'http://127.0.0.1:' + (server.address() as AddressInfo).port;
      const user = () =>
        prisma.user.create({
          data: { username: randomUUID(), password: 'unused', role: 'user' },
        });
      ownerId = (await user()).id;
      readerId = (await user()).id;
      first = (
        await prisma.workspace.create({ data: { name: 'Model integration A' } })
      ).id;
      second = (
        await prisma.workspace.create({ data: { name: 'Model integration B' } })
      ).id;
      await prisma.workspacesOnUsers.createMany({
        data: [
          { workspaceId: first, userId: ownerId, role: 'owner' },
          { workspaceId: second, userId: ownerId, role: 'owner' },
          { workspaceId: first, userId: readerId, role: 'readOnly' },
        ],
      });
      key = await generateUserApiKey(ownerId, { role: ROLES.owner });
      readKey = await generateUserApiKey(readerId);
      primary = await connection(first, 'primary');
      backup = await connection(first, 'backup');
      other = await connection(second, 'other');
      routerId = (
        await prisma.aIRouter.create({
          data: { workspaceId: first, name: 'Two providers' },
        })
      ).id;
      for (const [order, gatewayId] of [primary, backup].entries()) {
        const tier = await prisma.aIRouterTier.create({
          data: { workspaceId: first, routerId, order },
        });
        await prisma.aIRouterNode.create({
          data: {
            workspaceId: first,
            routerId,
            tierId: tier.id,
            order: 0,
            gatewayId,
          },
        });
      }
    });

    beforeEach(() => {
      upstream.mockReset();
      upstream.mockImplementation((_connection, model) => reply(model));
      vi.spyOn(OpenAI.prototype, 'fetchWithTimeout').mockImplementation(
        async (_url, init) => {
          const credential =
            new Headers(init?.headers as HeadersInit)
              .get('authorization')
              ?.slice(7) ?? '';
          const connection = credentials.get(credential);
          if (!connection) throw new Error('Unexpected upstream credential');
          const payload = JSON.parse(String(init?.body));
          return upstream(
            connection,
            payload.model,
            payload.stream === true
          ) as unknown as Awaited<ReturnType<OpenAI['fetchWithTimeout']>>;
        }
      );
    });
    afterEach(async () => {
      await drainAIGatewayRequests();
      vi.restoreAllMocks();
    });
    afterAll(async () => {
      if (server)
        await new Promise<void>((resolve) => server.close(() => resolve()));
      const ids = [first, second].filter(Boolean);
      await prisma.workspaceAuditLog.deleteMany({
        where: { workspaceId: { in: ids } },
      });
      await prisma.workspace.deleteMany({ where: { id: { in: ids } } });
      await prisma.user.deleteMany({
        where: { id: { in: [ownerId, readerId].filter(Boolean) } },
      });
    });

    test('isolates workspace and model IDs, credentials, discovery, permissions and spend', async () => {
      const api = caller().aiModel;
      await api.create(
        bind(first, 'support-chat', [target(primary, 'deployment-a')])
      );
      await api.create(
        bind(second, 'support-chat', [target(other, 'deployment-b')])
      );
      await api.create(
        bind(first, 'digest-summary', [target(primary, 'gpt-4o-mini')])
      );
      await api.create({ ...bind(first, 'draft', []), published: false });
      const restricted = await prisma.aIGateway.create({
        data: {
          workspaceId: first,
          name: 'Restricted',
          allowedUserIds: [ownerId],
          modelApiKey: 'restricted',
        },
      });
      await api.create(
        bind(first, 'restricted', [target(restricted.id, 'internal')])
      );
      const models = '/api/ai/' + first + '/v1/models';
      expect((await http(models, '')).status).toBe(401);
      expect(
        (await http('/api/ai/' + second + '/v1/models', readKey)).status
      ).toBe(403);
      const discovery = await (await http(models, readKey)).json();
      expect(discovery.data.map((model: { id: string }) => model.id)).toEqual([
        'digest-summary',
        'support-chat',
      ]);
      expect((await chat(first, 'draft')).status).toBe(404);
      expect((await chat(first, 'restricted', {}, readKey)).status).toBe(404);
      expect(
        (
          await chat(first, 'support-chat', {
            provider: { order: ['override'] },
          })
        ).status
      ).toBe(400);
      expect(upstream).not.toHaveBeenCalled();
      await expect(
        api.create(bind(first, 'outside', [target(other, 'bad')]))
      ).rejects.toMatchObject({ code: 'BAD_REQUEST' });
      await expect(
        caller(readKey).aiModel.create(bind(first, 'no-write', []))
      ).rejects.toMatchObject({ code: 'FORBIDDEN' });
      upstream.mockImplementation((conn, model) =>
        reply(model, conn === 'other' ? '0.13' : undefined)
      );
      const response = await chat(first, 'support-chat');
      expect(response.status).toBe(200);
      expect(response.headers.get('x-tianji-request-id')).toBeTruthy();
      expect((await chat(second, 'support-chat')).status).toBe(200);
      expect((await chat(first, 'digest-summary')).status).toBe(200);
      expect(upstream.mock.calls).toEqual([
        ['primary', 'deployment-a', false],
        ['other', 'deployment-b', false],
        ['primary', 'gpt-4o-mini', false],
      ]);
      await drainAIGatewayRequests();
      expect(
        (await history(first, 'support-chat')).items[0].attempts[0]
      ).toMatchObject({
        price: null,
        priceSource: null,
        actualModel: 'deployment-a',
      });
      expect(
        await api.usage({ workspaceId: second, modelId: 'support-chat' })
      ).toMatchObject({ knownSpend: '0.13', attempts: 1, priced: 1 });
      expect(
        (await history(first, 'digest-summary')).items[0].attempts[0]
      ).toMatchObject({
        priceSource: 'estimate',
        inputToken: 5,
        outputToken: 3,
      });
      const audit = await prisma.workspaceAuditLog.findMany({
        where: { workspaceId: first },
      });
      expect(
        audit.some(
          (row) =>
            row.content.includes('aiModel.create') &&
            row.content.includes(ownerId)
        )
      ).toBe(true);
      const config = await api.connections({ workspaceId: first });
      for (const secret of credentials.keys()) {
        expect(JSON.stringify([config, audit])).not.toContain(secret);
      }
    });

    test('validates typed connections and uses rotated credentials on the next request', async () => {
      const gateway = caller().aiGateway;
      const config = {
        workspaceId: first,
        name: 'Rotation',
        modelApiKey: randomUUID(),
        customModelBaseUrl: null,
        customModelName: null,
        customModelInputPrice: null,
        customModelOutputPrice: null,
        customModelStrategy: null,
      };
      await expect(
        gateway.create({
          ...config,
          provider: 'openai',
          customModelBaseUrl: 'https://unused.invalid',
        })
      ).rejects.toMatchObject({ code: 'BAD_REQUEST' });
      await expect(
        gateway.create({ ...config, provider: 'custom' })
      ).rejects.toMatchObject({ code: 'BAD_REQUEST' });
      await expect(
        gateway.create({ ...config, provider: 'openai', modelApiKey: ' ' })
      ).rejects.toMatchObject({ code: 'BAD_REQUEST' });
      const { id: gatewayId } = await gateway.create({
        ...config,
        provider: 'openai',
      });
      credentials.set(config.modelApiKey, 'original');
      await caller().aiModel.create(
        bind(first, 'rotate', [target(gatewayId, 'upstream')])
      );
      expect((await chat(first, 'rotate')).status).toBe(200);
      const rotatedKey = randomUUID();
      credentials.set(rotatedKey, 'rotated');
      await gateway.update({ ...config, gatewayId, modelApiKey: rotatedKey });
      expect((await chat(first, 'rotate')).status).toBe(200);
      expect(upstream.mock.calls.map(([name]) => name)).toEqual([
        'original',
        'rotated',
      ]);
      await prisma.aIGateway.update({
        where: { id: gatewayId },
        data: { customModelBaseUrl: 'https://unused.invalid' },
      });
      const connections = await caller().aiModel.connections({
        workspaceId: first,
      });
      expect(
        connections.items.find((item) => item.id === gatewayId)
      ).toMatchObject({
        provider: 'openai',
        hasBaseUrlMismatch: true,
      });
      expect((await chat(first, 'rotate')).status).toBe(404);
    });

    test('publishes a draft atomically and records a completed zero-usage stream', async () => {
      const api = caller().aiModel;
      const modelId = 'stream-draft';
      await api.create({ ...bind(first, modelId, []), published: false });
      const published = bind(first, modelId, [target(primary, 'up-a')]);
      await api.update(published);
      await expect(
        api.update({ ...published, targets: [target(backup, 'wrong', true)] })
      ).rejects.toMatchObject({ code: 'BAD_REQUEST' });
      expect(await api.info({ workspaceId: first, modelId })).toMatchObject({
        published: true,
        targets: published.targets,
      });
      const chunk = {
        id: 'c',
        model: 'up-a',
        object: 'chat.completion.chunk',
        choices: [
          { index: 0, delta: { content: 'Hola' }, finish_reason: 'stop' },
        ],
        usage: {
          prompt_tokens: 0,
          completion_tokens: 0,
          total_tokens: 0,
          cost: 0,
        },
      };
      upstream.mockImplementation(
        () =>
          new Response(
            'data: ' + JSON.stringify(chunk) + '\n\ndata: [DONE]\n\n',
            { headers: { 'content-type': 'text/event-stream' } }
          )
      );
      const response = await chat(first, modelId, { stream: true });
      expect(response.status).toBe(200);
      const body = await response.text();
      expect(body).toContain('Hola');
      expect(body).toContain('[DONE]');
      await drainAIGatewayRequests();
      expect((await history(first, modelId)).items[0]).toMatchObject({
        status: 'Success',
        attempts: [
          {
            actualModel: 'up-a',
            inputToken: 0,
            outputToken: 0,
            price: '0',
            priceSource: 'receipt',
          },
        ],
      });
    });

    test('estimates tokens and cost when a completed stream omits usage', async () => {
      const modelId = 'stream-without-usage';
      await caller().aiModel.create(
        bind(first, modelId, [target(primary, 'gpt-4o-mini')])
      );
      upstream.mockImplementation(
        () =>
          new Response(
            'data: {"id":"c","model":"gpt-4o-mini","choices":[{"index":0,"delta":{"content":"Hola"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n',
            { headers: { 'content-type': 'text/event-stream' } }
          )
      );
      const response = await chat(first, modelId, { stream: true });
      expect(response.status).toBe(200);
      expect(await response.text()).toContain('[DONE]');
      await drainAIGatewayRequests();
      const [attempt] = (await history(first, modelId)).items[0].attempts;
      expect(attempt.inputToken).toBeGreaterThan(0);
      expect(attempt.outputToken).toBeGreaterThan(0);
      expect(attempt.priceSource).toBe('estimate');
      expect(Number(attempt.price)).toBeGreaterThan(0);
    });

    test('records retries, zero-cost receipts and delivered tokens, and retains history after removal', async () => {
      const modelId = 'recover';
      const selection = { workspaceId: first, modelId };
      const binding = bind(first, modelId, [
        target(primary, 'up-a'),
        target(backup, 'up-b', true),
      ]);
      await caller().aiModel.create(binding);
      upstream.mockImplementation((conn, model) =>
        conn === 'primary' ? fail(429, 0) : reply(model, '0.04')
      );
      const result = await chat(first, modelId);
      expect(result.status).toBe(200);
      await drainAIGatewayRequests();
      const log = (await history(first, modelId)).items[0];
      expect(log).toMatchObject({
        id: result.headers.get('x-tianji-request-id'),
        status: 'Success',
      });
      expect(log.attempts).toMatchObject([
        {
          position: 1,
          status: 'Failed',
          statusCode: 429,
          fallback: false,
          price: '0',
          priceSource: 'receipt',
        },
        {
          position: 2,
          status: 'Success',
          statusCode: 200,
          fallback: true,
          price: '0.04',
          priceSource: 'receipt',
        },
      ]);
      expect(await caller().aiModel.usage(selection)).toMatchObject({
        statuses: [{ status: 'Success', count: 1 }],
        attempts: 2,
        priced: 2,
        knownSpend: '0.04',
        inputTokens: 6,
        deliveredInput: 5,
        deliveredOutput: 3,
      });
      await expect(
        caller(readKey).aiModel.remove(selection)
      ).rejects.toMatchObject({ code: 'FORBIDDEN' });
      await caller().aiModel.remove(selection);
      expect((await chat(first, modelId)).status).toBe(404);
      expect((await history(first, modelId)).items[0].id).toBe(log.id);
    });

    test('stops after a committed stream error and records exhausted routes', async () => {
      for (const modelId of ['interrupted', 'exhausted']) {
        await caller().aiModel.create(
          bind(first, modelId, [
            target(primary, 'up-a'),
            target(backup, 'up-b', true),
          ])
        );
      }
      upstream.mockImplementation(
        () =>
          new Response(
            'data: {"id":"c","model":"up-a","object":"chat.completion.chunk","choices":[{"index":0,"delta":{"content":"Hola"}}]}\n\n' +
              'data: {"error":{"message":"Interrupted"}}\n\n',
            { headers: { 'content-type': 'text/event-stream' } }
          )
      );
      const stream = await chat(first, 'interrupted', { stream: true });
      expect(await stream.text()).toContain('Hola');
      await vi.waitFor(async () =>
        expect((await history(first, 'interrupted')).items[0]).toMatchObject({
          status: 'Partial',
          attempts: [{ status: 'Partial' }],
        })
      );
      expect(upstream).toHaveBeenCalledTimes(1);
      upstream.mockImplementation(() => fail(503));
      expect((await chat(first, 'exhausted')).status).toBeGreaterThanOrEqual(
        500
      );
      expect((await history(first, 'exhausted')).items[0]).toMatchObject({
        status: 'Failed',
        attempts: [{ status: 'Failed' }, { status: 'Failed' }],
      });
    });

    test('alerts once for concurrent requests and keeps serving after crossing the threshold', async () => {
      const channel = await prisma.notification.create({
        data: {
          workspaceId: first,
          name: 'Local test',
          type: 'webhook',
          payload: {},
        },
      });
      await caller().aiModel.create({
        ...bind(first, 'alert', [target(primary, 'up-a')]),
        dailyThreshold: 0.01,
        notificationId: channel.id,
      });
      upstream.mockImplementation((_conn, model) => reply(model, 0.02));
      expect(
        (await Promise.all([chat(first, 'alert'), chat(first, 'alert')])).map(
          (r) => r.status
        )
      ).toEqual([200, 200]);
      await drainAIGatewayRequests();
      expect(sendNotification).toHaveBeenCalledTimes(1);
      expect(
        await caller().aiModel.usage({ workspaceId: first, modelId: 'alert' })
      ).toMatchObject({ knownSpend: '0.04', attempts: 2 });
    });

    test.each(['', null])(
      'edits the base URL of a legacy gateway with an absent key (%j)',
      async (modelApiKey) => {
        const { id } = await prisma.aIGateway.create({
          data: {
            workspaceId: first,
            name: 'Legacy',
            modelApiKey,
            customModelBaseUrl: 'https://upstream.invalid',
          },
        });
        await expect(
          caller().aiGateway.update({
            workspaceId: first,
            gatewayId: id,
            name: 'Legacy',
            customModelBaseUrl: null,
            customModelName: null,
            customModelInputPrice: null,
            customModelOutputPrice: null,
            customModelStrategy: null,
          })
        ).resolves.toMatchObject({
          hasModelApiKey: false,
          customModelBaseUrl: null,
        });
        expect(
          await prisma.aIGateway.findUniqueOrThrow({ where: { id } })
        ).toMatchObject({ modelApiKey, customModelBaseUrl: null });
      }
    );

    test('keeps published and draft targets when deleting a referenced gateway', async () => {
      const api = caller();
      const gatewayId = await connection(first, 'shared');
      const selection = { workspaceId: first, gatewayId };
      for (const modelId of ['shared-live', 'shared-draft']) {
        await api.aiModel.create({
          ...bind(first, modelId, [target(gatewayId, 'upstream')]),
          published: modelId === 'shared-live',
        });
      }
      await expect(api.aiGateway.delete(selection)).rejects.toMatchObject({
        code: 'CONFLICT',
        message: expect.stringContaining('shared-draft, shared-live'),
      });
      await expect(
        prisma.aIGateway.delete({ where: { id: gatewayId } })
      ).rejects.toMatchObject({ code: 'P2003' });
      expect((await chat(first, 'shared-live')).status).toBe(200);
      for (const modelId of ['shared-live', 'shared-draft']) {
        await api.aiModel.update({
          ...bind(first, modelId, [target(backup, 'upstream')]),
          published: modelId === 'shared-live',
        });
      }
      await expect(api.aiGateway.delete(selection)).resolves.toMatchObject({
        id: gatewayId,
      });
    });

    test('deletes a whole workspace with live gateway bindings', async () => {
      await prisma.$transaction(async (tx) => {
        const { id: workspaceId } = await tx.workspace.create({
          data: { name: 'Workspace with a live model' },
        });
        const { id: gatewayId } = await tx.aIGateway.create({
          data: { workspaceId, name: 'Primary' },
        });
        await tx.aIModel.create({
          data: {
            workspaceId,
            modelId: 'live',
            name: 'Live',
            published: true,
            targets: { createMany: { data: [target(gatewayId, 'upstream')] } },
          },
        });
        await tx.workspace.delete({ where: { id: workspaceId } });
        expect(await tx.aIModelTarget.count({ where: { workspaceId } })).toBe(
          0
        );
      });
    });

    test('persists the provider receipt when the gateway log is unavailable', async () => {
      const modelId = 'receipt-without-log';
      await caller().aiModel.create(
        bind(first, modelId, [target(primary, 'upstream')])
      );
      upstream.mockImplementation((_provider, model) => reply(model, '0.13'));
      const logs = prisma.aIGatewayLogs;
      const createLog = logs.create;
      try {
        logs.create = () => {
          throw new Error('Log unavailable');
        };
        expect((await chat(first, modelId)).status).toBe(200);
        await drainAIGatewayRequests();
      } finally {
        logs.create = createLog;
      }
      const request = (await history(first, modelId)).items[0];
      expect(request.attempts).toMatchObject([
        {
          status: 'Success',
          gatewayLogId: null,
          price: '0.13',
          priceSource: 'receipt',
          inputToken: 5,
          outputToken: 3,
        },
      ]);
      expect(
        await caller().aiModel.usage({ workspaceId: first, modelId })
      ).toMatchObject({
        attempts: 1,
        knownSpend: '0.13',
        priced: 1,
      });
    });

    test('records the long-context estimate in the model ledger and preserves legacy gateway pricing', async () => {
      const model = 'gpt-5.4';
      const modelId = 'long-context';
      await caller().aiModel.create(
        bind(first, modelId, [target(primary, model)])
      );
      upstream.mockImplementation(() =>
        Response.json({
          model,
          choices: [],
          usage: { prompt_tokens: 300000, completion_tokens: 1000 },
        })
      );
      expect((await chat(first, modelId)).status).toBe(200);
      expect(
        (
          await http(
            '/api/ai/' + first + '/' + primary + '/openai/v1/chat/completions',
            key,
            { model, messages: [{ role: 'user', content: 'Hola' }] }
          )
        ).status
      ).toBe(200);
      await drainAIGatewayRequests();
      const attempt = (await history(first, modelId)).items[0].attempts[0];
      expect(attempt).toMatchObject({
        priceSource: 'estimate',
        price: '1.5225',
      });
      expect(
        await caller().aiModel.usage({ workspaceId: first, modelId })
      ).toMatchObject({ knownSpend: '1.5225', priced: 1 });
      const logs = await prisma.aIGatewayLogs.findMany({
        where: { workspaceId: first, gatewayId: primary, modelName: model },
      });
      expect(
        logs
          .filter((log) => log.id !== attempt.gatewayLogId)
          .map((log) => log.price.toString())
      ).toEqual(['0.765']);
    });

    test('routes across priority tiers, weights, and multiple upstream models without an AI Router', async () => {
      const api = caller();
      const modelId = 'multi-tier-model';
      await api.aiModel.create(
        bind(first, modelId, [
          target(primary, 'up-tier-1', false, {
            tier: 0,
            order: 0,
            weight: 100,
          }),
          target(primary, 'up-tier-1-zero', false, {
            tier: 0,
            order: 1,
            weight: 0,
          }),
          target(primary, 'up-tier-2', false, {
            tier: 1,
            order: 0,
            weight: 100,
          }),
          target(backup, 'up-fallback', true, {
            tier: 0,
            order: 0,
            weight: 100,
          }),
        ])
      );

      upstream.mockImplementation((_conn, model) =>
        model === 'up-fallback' ? reply(model, '0.02') : fail(503)
      );
      const response = await chat(first, modelId);
      expect(response.status).toBe(200);
      await drainAIGatewayRequests();
      expect(upstream.mock.calls.map(([, model]) => model)).toEqual([
        'up-tier-1',
        'up-tier-1-zero',
        'up-tier-2',
        'up-fallback',
      ]);

      const { id: independentRouterId } = await api.aiRouter.create({
        workspaceId: first,
        name: 'Independent route',
      });
      await api.aiRouter.replaceTiers({
        workspaceId: first,
        routerId: independentRouterId,
        tiers: [{ order: 0, nodes: [{ order: 0, gatewayId: primary }] }],
      });
      await expect(
        api.aiRouter.delete({
          workspaceId: first,
          routerId: independentRouterId,
        })
      ).resolves.toMatchObject({ id: independentRouterId });
    });

    test('deduplicates late cost alerts by the UTC date of the request and retries only the failed day', async () => {
      const modelId = 'late-receipts';
      const key = { workspaceId: first, modelId };
      const today = utcDayStart();
      const yesterday = new Date(+today - 86_400_000);
      const channel = await prisma.notification.create({
        data: {
          workspaceId: first,
          name: 'Late receipts',
          type: 'webhook',
          payload: {},
        },
      });
      await caller().aiModel.create({
        ...bind(first, modelId, [target(primary, 'upstream')]),
        dailyThreshold: 1,
        notificationId: channel.id,
      });
      async function receipt(createdAt: Date, price: number) {
        await prisma.aIModelRequest.create({
          data: {
            ...key,
            stream: true,
            createdAt,
            attempts: {
              create: {
                position: 1,
                gatewayId: primary,
                provider: 'openai',
                upstreamModel: 'upstream',
                fallback: false,
                price,
              },
            },
          },
        });
      }
      const notify = vi.mocked(sendNotification);
      notify.mockClear();
      const legacyDay = new Date(+yesterday - 86_400_000);
      await prisma.aIModel.update({
        where: { workspaceId_modelId: key },
        data: { lastAlertDay: legacyDay },
      });
      await receipt(legacyDay, 2);
      await receipt(today, 2);
      await receipt(new Date(+today - 1), 0.5);
      await checkBusinessThreshold(first, modelId, today);
      await checkBusinessThreshold(first, modelId, yesterday);
      expect(notify).toHaveBeenCalledTimes(1);
      await receipt(new Date(+today - 1), 0.75);
      notify.mockRejectedValueOnce(new Error('Delivery failed'));
      await expect(
        checkBusinessThreshold(first, modelId, yesterday)
      ).rejects.toThrow('Delivery failed');
      await Promise.all(
        [yesterday, yesterday, today, legacyDay].map((day) =>
          checkBusinessThreshold(first, modelId, day)
        )
      );
      const lateAlert = {
        ...key,
        day: yesterday.toISOString().slice(0, 10),
        cost: '1.25',
      };
      expect(notify.mock.calls.map((call) => call[3])).toEqual([
        { ...key, day: today.toISOString().slice(0, 10), cost: '2' },
        lateAlert,
        lateAlert,
      ]);
    });

    test('legacy gateway and router requests use their original paths without business attribution', async () => {
      const before = await prisma.aIModelRequest.count({
        where: { workspaceId: first },
      });
      const body = {
        model: 'legacy',
        messages: [{ role: 'user', content: 'Hola' }],
      };
      expect(
        (
          await http(
            '/api/ai/' + first + '/' + primary + '/openai/v1/chat/completions',
            key,
            body
          )
        ).status
      ).toBe(200);
      expect(
        (
          await http(
            '/api/ai-router/' +
              first +
              '/' +
              routerId +
              '/openai/v1/chat/completions',
            key,
            body
          )
        ).status
      ).toBe(200);
      await drainAIGatewayRequests();
      expect(
        await prisma.aIModelRequest.count({ where: { workspaceId: first } })
      ).toBe(before);
      expect(upstream.mock.calls).toEqual([
        ['primary', 'legacy', false],
        ['primary', 'legacy', false],
      ]);
    });
  }
);
