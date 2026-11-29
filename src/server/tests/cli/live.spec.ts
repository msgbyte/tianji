import {
  createServer,
  type IncomingMessage,
  type ServerResponse,
} from 'node:http';
import { once } from 'node:events';
import { afterEach, describe, expect, it } from 'vitest';
import { parseLiveArgs, runLive } from './live.js';

const cleanups: (() => void)[] = [];
afterEach(() => cleanups.splice(0).forEach((cleanup) => cleanup()));

async function endpoint(
  handler: (req: IncomingMessage, res: ServerResponse, body: any) => void
) {
  const server = createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    handler(req, res, JSON.parse(body));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  cleanups.push(() => {
    server.closeAllConnections();
    server.close();
  });
  const address = server.address() as { port: number };
  return `http://127.0.0.1:${address.port}/tianji`;
}

const quiet = () => {};
const id = 'abcdefghijklmnopqrstuvwx';

describe('testing CLI arguments', () => {
  it('requires explicit destinations and rejects irrelevant or unsafe arguments', () => {
    for (const args of [
      ['server', '--workspace-id', 'demo'],
      ['server', '--url', 'https://example.com'],
      ['server', '--url', 'file:///tmp/demo', '--workspace-id', 'demo'],
      [
        'server',
        '--url',
        'https://user:secret@example.com',
        '--workspace-id',
        'demo',
      ],
      [
        'server',
        '--url',
        'https://example.com',
        '--workspace-id',
        'demo',
        '--users',
        '5',
      ],
      [
        'application',
        '--url',
        'https://example.com',
        '--application-id',
        id,
        '--interval',
        '0',
      ],
      [
        'website',
        '--url',
        'https://example.com',
        '--website-id',
        id,
        '--duration',
        '-1',
      ],
      [
        'website',
        '--url',
        'https://example.com',
        '--website-id',
        id,
        '--users',
        '1.5',
      ],
      ['website', '--url', 'https://example.com', '--website-id', id, 'extra'],
    ])
      expect(() => parseLiveArgs(args)).toThrow();
  });

  it('provides bounded defaults and command help without a connection', () => {
    expect(parseLiveArgs(['server', '--help']).help).toBe(true);
    expect(
      parseLiveArgs([
        'server',
        '--url',
        'http://localhost:12345/',
        '--workspace-id',
        'demo',
      ])
    ).toMatchObject({
      mode: 'server',
      url: 'http://localhost:12345',
      interval: 5,
      duration: 0,
      name: 'test-cli-server',
      offlineAfter: 50,
    });
  });
});

describe('continuous HTTP simulations', () => {
  it('keeps the same server online with evolving metrics and the reporter protocol', async () => {
    const bodies: any[] = [];
    const stop = new AbortController();
    const url = await endpoint((req, res, body) => {
      expect(req.url).toBe('/tianji/serverStatus/report');
      expect(req.headers['x-tianji-report-version']).toBe('1.0.0');
      bodies.push(body);
      res.end('success');
    });
    const options = parseLiveArgs([
      'server',
      '--url',
      url,
      '--workspace-id',
      'demo',
      '--interval',
      '0.01',
    ]);
    const result = await runLive(options, stop.signal, () => {
      if (bodies.length === 3) stop.abort();
    });
    expect(result).toMatchObject({
      accepted: 3,
      failed: 0,
      heartbeats: 3,
      events: 0,
    });
    expect(new Set(bodies.map((body) => body.name)).size).toBe(1);
    expect(bodies[0].payload.cpu).not.toBe(bodies[2].payload.cpu);
    expect(bodies[0].payload.memory_total).toBeGreaterThan(
      bodies[0].payload.memory_used
    );
  });

  it.each(['application', 'website'] as const)(
    'streams %s profiles and events using separate stable sessions',
    async (mode) => {
      const requests: { ua: string; token: string | undefined; body: any }[] =
        [];
      let events = 0;
      const stop = new AbortController();
      const url = await endpoint((req, res, body) => {
        expect(req.url).toBe(`/tianji/api/${mode}/send`);
        const ua = req.headers['user-agent']!;
        requests.push({
          ua,
          token: req.headers['x-tianji-cache'] as string | undefined,
          body,
        });
        if (body.type === 'event') events++;
        res.end(`header.user${ua.slice(-1)}.signature`);
      });
      const options = parseLiveArgs([
        mode,
        '--url',
        url,
        `--${mode}-id`,
        id,
        '--users',
        '2',
        '--interval',
        '0.01',
      ]);
      const result = await runLive(options, stop.signal, () => {
        if (events === 6) stop.abort();
      });
      expect(result).toMatchObject({ accepted: 8, failed: 0, events: 6 });
      expect(
        requests.filter(({ body }) => body.type === 'identify')
      ).toHaveLength(2);
      expect(new Set(requests.map(({ ua }) => ua)).size).toBe(2);
      for (const request of requests.filter(
        ({ body }) => body.type === 'event'
      )) {
        expect(request.token).toBe(
          `header.user${request.ua.slice(-1)}.signature`
        );
        expect(request.body.payload[mode]).toBe(id);
      }
      const payloads = requests
        .filter(({ body }) => body.type === 'event')
        .map(({ body }) => body.payload);
      expect(payloads.some((payload) => payload.name === 'test_action')).toBe(
        true
      );
      expect(payloads.some((payload) => !payload.name)).toBe(true);
      if (mode === 'website')
        expect(new Set(payloads.map((p) => p.distinctId)).size).toBe(2);
    }
  );

  it('continues after HTTP failures without logging response bodies', async () => {
    let calls = 0;
    const logs: string[] = [];
    const stop = new AbortController();
    const url = await endpoint((_req, res) => {
      res.statusCode = ++calls === 1 ? 503 : 200;
      res.end(calls === 1 ? 'private upstream details' : 'success');
    });
    const result = await runLive(
      parseLiveArgs([
        'server',
        '--url',
        url,
        '--workspace-id',
        'demo',
        '--interval',
        '0.01',
      ]),
      stop.signal,
      (line) => {
        logs.push(line);
        if (calls === 3) stop.abort();
      }
    );
    expect(result).toMatchObject({ requests: 3, accepted: 2, failed: 1 });
    expect(logs.join()).toContain('HTTP 503');
    expect(logs.join()).not.toContain('private upstream details');
  });

  it('does not count an HTML fallback page as a successful report', async () => {
    const stop = new AbortController();
    const url = await endpoint((_req, res) =>
      res.end('<html>Not the API</html>')
    );
    const result = await runLive(
      parseLiveArgs(['server', '--url', url, '--workspace-id', 'demo']),
      stop.signal,
      () => stop.abort()
    );
    expect(result).toMatchObject({ accepted: 0, failed: 1 });
  });

  it('recovers profile and event failures while preserving the user token', async () => {
    const types: string[] = [];
    const stop = new AbortController();
    const url = await endpoint((req, res, body) => {
      types.push(body.type);
      if (types.length === 1 || types.length === 3) {
        res.statusCode = 503;
        res.end('Unavailable');
      } else {
        if (body.type === 'event')
          expect(req.headers['x-tianji-cache']).toBe('header.user.signature');
        res.end('header.user.signature');
      }
    });
    const result = await runLive(
      parseLiveArgs([
        'application',
        '--url',
        url,
        '--application-id',
        id,
        '--users',
        '1',
        '--interval',
        '0.01',
      ]),
      stop.signal,
      () => {
        if (types.length === 4) stop.abort();
      }
    );
    expect(types).toEqual(['identify', 'identify', 'event', 'event']);
    expect(result).toMatchObject({
      requests: 4,
      accepted: 2,
      failed: 2,
      events: 1,
    });
  });

  it('times out slow requests and retries sequentially', async () => {
    let calls = 0;
    const stop = new AbortController();
    const url = await endpoint((_req, res) => {
      if (++calls > 1) res.end('success');
    });
    const result = await runLive(
      parseLiveArgs([
        'server',
        '--url',
        url,
        '--workspace-id',
        'demo',
        '--request-timeout',
        '0.03',
        '--interval',
        '0.01',
      ]),
      stop.signal,
      () => {
        if (calls === 2) stop.abort();
      }
    );
    expect(result).toMatchObject({ accepted: 1, failed: 1 });
  });

  it('bounds hanging requests by duration and reports cancellation separately', async () => {
    const url = await endpoint(() => {});
    const result = await runLive(
      parseLiveArgs([
        'server',
        '--url',
        url,
        '--workspace-id',
        'demo',
        '--duration',
        '0.05',
      ]),
      new AbortController().signal,
      quiet
    );
    expect(result).toMatchObject({
      requests: 1,
      accepted: 0,
      failed: 0,
      cancelled: 1,
    });
  });

  it('cancels the interval sleep promptly', async () => {
    const stop = new AbortController();
    const url = await endpoint((_req, res) => res.end('success'));
    const start = Date.now();
    const result = await runLive(
      parseLiveArgs([
        'server',
        '--url',
        url,
        '--workspace-id',
        'demo',
        '--interval',
        '60',
      ]),
      stop.signal,
      () => setTimeout(() => stop.abort(), 10)
    );
    expect(Date.now() - start).toBeLessThan(1000);
    expect(result.accepted).toBe(1);
  });
});
