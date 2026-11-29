import request from 'supertest';
import { expect, test, vi } from 'vitest';
import { app } from '../../app.js';
import { drainAIGatewayRequests } from './shutdown.js';

const { updateLog } = vi.hoisted(() => ({ updateLog: vi.fn() }));
vi.mock('../_client.js', () => ({
  prisma: {
    aIGateway: { findUnique: async () => ({ workspaceId: 'workspace' }) },
    aIGatewayLogs: { create: async () => ({ id: 'log' }), update: updateLog },
  },
}));
vi.mock('../../cache/index.js', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  buildQueryWithCache: (_name: string, get: unknown) => ({ get }),
}));
vi.mock('./quotaAlert.js', () => ({ checkQuotaAlert: async () => {} }));
vi.mock('../page/manager.js', () => ({ customDomainManager: {} }));
vi.mock('../../trpc/index.js', () => ({
  trpcExpressMiddleware: vi.fn(),
  trpcMetricsRoute: vi.fn(),
  trpcOpenapiHttpHandler: vi.fn(),
  trpcOpenapiDocument: {},
}));

test('drains concurrent gateway streams and their final writes while rejecting new requests', async () => {
  const savedLog = { gatewayId: 'gateway', price: 0 };
  const writes = Promise.withResolvers<typeof savedLog>();
  updateLog.mockResolvedValueOnce(savedLog).mockReturnValue(writes.promise);
  const streams: ReadableStreamDefaultController<Uint8Array>[] = [];
  const upstream = vi.spyOn(globalThis, 'fetch').mockImplementation(
    async () =>
      new Response(
        new ReadableStream<Uint8Array>({
          start(controller) {
            streams.push(controller);
          },
        }),
        { headers: { 'content-type': 'text/event-stream' } }
      )
  );
  const path = '/api/ai/workspace/gateway/anthropic/v1/messages';
  const startRequest = () =>
    request(app)
      .post(path)
      .set('x-api-key', 'local')
      .send({
        model: 'model',
        max_tokens: 10,
        messages: [{ role: 'user', content: 'hello' }],
        stream: true,
      })
      .expect(200)
      .then((res) => res.text);
  const terminal = 'event: message_stop\ndata: {"type":"message_stop"}\n\n';
  const finishStream = (
    stream: ReadableStreamDefaultController<Uint8Array>
  ) => {
    stream.enqueue(new TextEncoder().encode(terminal));
    stream.close();
  };

  try {
    const responses = [startRequest(), startRequest()];
    await vi.waitFor(() => expect(streams).toHaveLength(2));
    let drained = false;
    const shutdown = drainAIGatewayRequests().then(() => {
      drained = true;
    });
    for (const url of [
      path,
      '/api/ai-router/workspace/router/openai/v1/responses',
    ]) {
      await request(app)
        .post(url)
        .type('json')
        .send('{')
        .expect(503)
        .expect('Connection', 'close');
    }
    finishStream(streams[0]);
    expect(await Promise.race(responses)).toContain(terminal);
    expect(drained).toBe(false);
    finishStream(streams[1]);
    for (const response of await Promise.all(responses))
      expect(response).toContain(terminal);
    expect(updateLog).toHaveBeenCalledTimes(2);
    expect(drained).toBe(false);
    writes.resolve(savedLog);
    await shutdown;
    expect(drained).toBe(true);
  } finally {
    for (const stream of streams) stream.error(new Error('Test finished'));
    writes.resolve(savedLog);
    upstream.mockRestore();
  }
});
