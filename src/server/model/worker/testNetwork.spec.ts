import axios, { AxiosHeaders } from 'axios';
import type { LookupAddress, LookupAllOptions } from 'node:dns';
import dns from 'node:dns/promises';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { createSafeLookup } from '../../utils/ssrf.js';
import { execWorker } from './index.js';
import type { ExecWorkerOptions } from './index.js';

const options: ExecWorkerOptions = {
  scope: { kind: 'test', workspaceId: 'workspace', executionId: 'test' },
  context: { type: 'test' },
};

function mockLookup(addresses: LookupAddress[]) {
  const resolver: {
    lookup(hostname: string, options: LookupAllOptions): Promise<LookupAddress[]>;
  } = dns;
  return vi.spyOn(resolver, 'lookup').mockResolvedValue(addresses);
}

beforeEach(() => {
  vi.stubEnv('ALLOW_PRIVATE_NETWORK_REQUESTS', 'true');
  vi.stubEnv('KUBERNETES_SERVICE_HOST', '93.184.216.34');
  vi.spyOn(axios, 'request').mockResolvedValue({
    status: 200,
    headers: {},
    data: 'public response',
    statusText: 'OK',
    config: { headers: new AxiosHeaders() },
  });
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

describe('Worker test network isolation', () => {
  test.each([
    { url: 'http://127.0.0.1/' },
    { baseURL: 'http://10.0.0.1/', url: '/api' },
    { url: 'http://[::ffff:192.168.1.1]/' },
    { url: 'http://169.254.169.254/' },
    { url: 'http://[fd00:ec2::254]/' },
    { url: 'https://kubernetes.default.svc.cluster.local./' },
    { url: 'https://kubernetes.default/' },
    { url: 'https://93.184.216.34/' },
    { url: 'https://[::ffff:93.184.216.34]/' },
  ])(
    'rejects internal targets despite global private-network access: %j',
    async (requestPayload) => {
      const lookup = mockLookup([{ address: '1.1.1.1', family: 4 }]);
      const result = await execWorker(
        'async function fetch(input) { return request(input); }',
        {
          ...options,
          context: { type: 'manual' },
          requestPayload,
        }
      );
      expect(result.error).toContain('public IP address');
      expect(lookup).not.toHaveBeenCalled();
      expect(axios.request).not.toHaveBeenCalled();
    }
  );

  test('applies the same policy inside a pinned module and rejects mixed DNS results', async () => {
    mockLookup([
      { address: '1.1.1.1', family: 4 },
      { address: '93.184.216.34', family: 4 },
    ]);
    const result = await execWorker(
      `import { load } from '@shared/network'; export default { fetch: load };`,
      {
        ...options,
        modules: [
          {
            importAlias: '@shared/network',
            compiledCode: `export const load = () => request({ url: 'https://example.test/' });`,
          },
        ],
      }
    );
    expect(result.error).toContain('public IP address');
    expect(axios.request).not.toHaveBeenCalled();
  });

  test('rechecks DNS at connection time when a public host changes to the API service IP', async () => {
    mockLookup([{ address: '93.184.216.34', family: 4 }]);
    const lookup = createSafeLookup({
      allowPrivate: false,
      blockCluster: true,
    });
    const result = Promise.withResolvers<unknown>();
    lookup('example.test', { all: true }, (error) => result.resolve(error));
    expect(await result.promise).toMatchObject({ name: 'SsrfBlockedError' });
  });

  test.each([
    { headers: { Host: 'private.example' } },
    { headers: { common: { host: 'private.example' } } },
    { proxy: { host: 'localhost' } },
    { socketPath: '/private.sock' },
    { httpVersion: 2 },
    { maxRedirects: 2 },
    { responseType: 'stream' },
    { validateStatus: true },
    { baseURL: 'http://localhost/', allowAbsoluteUrls: false },
  ])('refuses transport overrides: %j', async (overrides) => {
    const result = await execWorker(
      'async function fetch(input) { return request(input); }',
      {
        ...options,
        requestPayload: { url: 'https://1.1.1.1/', ...overrides },
      }
    );
    expect(result.status).toBe('Failed');
    expect(axios.request).not.toHaveBeenCalled();
  });

  test('allows bounded public HTTP, disables redirects and cancels pending work on exit', async () => {
    const result = await execWorker(
      `async function fetch() {
      const response = await request({ baseURL: 'https://1.1.1.1/', url: '/test', headers: { Accept: 'application/json' } });
      return response.data;
    }`,
      options
    );
    expect(result.responsePayload).toBe('public response');
    const config = vi.mocked(axios.request).mock.calls[0][0];
    expect(config).toMatchObject({
      url: 'https://1.1.1.1/test',
      maxRedirects: 0,
      proxy: false,
      maxBodyLength: 1024 * 1024,
      maxContentLength: 1024 * 1024,
    });
    expect(config.signal?.aborted).toBe(true);
  });

  test('allows validateStatus: null in bounded HTTP requests and rejects non-null values', async () => {
    const allowed = await execWorker(
      `async function fetch() {
      const response = await request({ url: 'https://1.1.1.1/check', validateStatus: null });
      return response.status;
    }`,
      {
        scope: { kind: 'worker', workspaceId: 'workspace', workerId: 'worker' },
        context: { type: 'http' },
      }
    );
    expect(allowed.status).toBe('Success');
    expect(allowed.responsePayload).toBe(200);
    expect(vi.mocked(axios.request).mock.calls[0][0]).toMatchObject({
      url: 'https://1.1.1.1/check',
      validateStatus: null,
    });

    vi.mocked(axios.request).mockClear();
    const rejected = await execWorker(
      `async function fetch() {
      return request({ url: 'https://1.1.1.1/check', validateStatus: 'always' });
    }`,
      {
        scope: { kind: 'worker', workspaceId: 'workspace', workerId: 'worker' },
        context: { type: 'http' },
      }
    );
    expect(rejected.status).toBe('Failed');
    expect(rejected.error).toContain('validateStatus must be null');
    expect(axios.request).not.toHaveBeenCalled();
  });

  test('caps total outbound requests within one execution', async () => {
    const result = await execWorker(
      `async function fetch() {
      for (let i = 0; i < 11; i++) await request({ url: 'https://1.1.1.1/' });
    }`,
      options
    );
    expect(result.error).toContain('request limit reached');
    expect(axios.request).toHaveBeenCalledTimes(10);
  });

  test('ends a pending promise at the wall-clock deadline', async () => {
    const result = await execWorker(
      'async function fetch() { return new Promise(() => {}); }',
      {
        ...options,
        testStartedAt: Date.now() - 29_800,
      }
    );
    expect(result.error).toContain('Worker test timed out');
  });
});
