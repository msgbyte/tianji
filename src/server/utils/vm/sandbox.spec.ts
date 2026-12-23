import { describe, test, expect } from 'vitest';
import EventEmitter from 'node:events';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import ivm from 'isolated-vm';
import { runCodeInIVM } from './index.js';
import { canDirectExternalCopy } from './sandbox.js';

describe('isolated-vm', () => {
  test('simple module', async () => {
    const isolate = new ivm.Isolate({ memoryLimit: 128 });
    const context = await isolate.createContext();

    const source = `
    export default {
      fetch() {
        return 1
      }
    };
  `;

    const module = await isolate.compileModule(source);
    await module.instantiate(context, (_, referrer) => {
      return referrer;
    });
    await module.evaluate();

    const ns = module.namespace;

    const defaultExport = await ns.get('default', {
      // copy: true,
      reference: true,
    });
    const fetchRef = await defaultExport.get('fetch', { reference: true });

    const result = await fetchRef.apply(undefined, []);

    expect(result).toBe(1);
  });

  test('blocks SSRF and dangerous axios options in sandbox request()', async () => {
    const metadataResult = await runCodeInIVM(
      `(async () => request({ url: 'http://169.254.169.254/latest/meta-data/' }))()`
    );
    expect(String(metadataResult.error)).toContain('public IP address');

    const loopbackResult = await runCodeInIVM(
      `(async () => request({ baseURL: 'http://127.0.0.1:12345', url: '/_prom/metrics' }))()`
    );
    expect(String(loopbackResult.error)).toContain('public IP address');

    const socketResult = await runCodeInIVM(
      `(async () => request({ url: 'https://example.com', socketPath: '/var/run/docker.sock' }))()`
    );
    expect(String(socketResult.error)).toContain('socketPath');

    const proxyResult = await runCodeInIVM(
      `(async () => request({ url: 'https://example.com', proxy: { host: '127.0.0.1', port: 8080 } }))()`
    );
    expect(String(proxyResult.error)).toContain('proxy');
  });

  test('blocks allowAbsoluteUrls: false + baseURL SSRF bypass in sandbox request() without contacting internal services', async () => {
    let internalHits = 0;
    const server = http.createServer((_req, res) => {
      internalHits += 1;
      res.end('internal-metrics-secret');
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as AddressInfo;

    try {
      const loopbackBypass = await runCodeInIVM(
        `(async () => request({
          baseURL: 'http://127.0.0.1:${port}',
          url: 'http://1.1.1.1/../../../_prom/metrics',
          allowAbsoluteUrls: false,
        }))()`
      );
      expect(String(loopbackBypass.error)).toContain('allowAbsoluteUrls');
      expect(internalHits).toBe(0);

      const loopbackFragmentBypass = await runCodeInIVM(
        `(async () => request({
          baseURL: 'http://127.0.0.1:${port}/_prom/metrics#',
          url: 'http://1.1.1.1/',
          allowAbsoluteUrls: false,
        }))()`
      );
      expect(String(loopbackFragmentBypass.error)).toContain(
        'allowAbsoluteUrls'
      );
      expect(internalHits).toBe(0);

      const metadataBypass = await runCodeInIVM(
        `(async () => request({
          baseURL: 'http://169.254.169.254',
          url: 'http://1.1.1.1/../../../latest/meta-data/',
          allowAbsoluteUrls: false,
        }))()`
      );
      expect(String(metadataBypass.error)).toContain('allowAbsoluteUrls');

      const ipv4MappedBypass = await runCodeInIVM(
        `(async () => request({
          url: 'http://[::ffff:127.0.0.1]:${port}/_prom/metrics',
        }))()`
      );
      expect(String(ipv4MappedBypass.error)).toContain('public IP address');
      expect(internalHits).toBe(0);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  test('identifies plain JSON values for direct ExternalCopy fast path', () => {
    expect(
      canDirectExternalCopy({
        id: 'evt_1',
        active: true,
        empty: null,
        items: [1, 'two', { nested: [false, undefined] }],
      })
    ).toBe(true);

    const nullProto = Object.assign(Object.create(null), { ok: 1 });
    expect(canDirectExternalCopy(nullProto)).toBe(true);

    expect(canDirectExternalCopy(new Response('ok'))).toBe(false);
    expect(canDirectExternalCopy(new EventEmitter())).toBe(false);
    expect(canDirectExternalCopy(new Set([1, 2]))).toBe(false);
    expect(canDirectExternalCopy(new Map([['a', 1]]))).toBe(false);
    expect(canDirectExternalCopy(new Date())).toBe(false);
    expect(canDirectExternalCopy(Buffer.from('abc'))).toBe(false);
    expect(canDirectExternalCopy({ fn: () => 1 })).toBe(false);
    expect(canDirectExternalCopy({ nested: { response: new Response('x') } })).toBe(
      false
    );

    const circular: Record<string, unknown> = {};
    circular.self = circular;
    expect(canDirectExternalCopy(circular)).toBe(false);

    const circularArray: unknown[] = [];
    circularArray.push(circularArray);
    expect(canDirectExternalCopy(circularArray)).toBe(false);
  });

  test('rejects arrays with expandos, subclasses, holes, or sparse indices', () => {
    const withExpando: any = [1, 2];
    withExpando.ee = new EventEmitter();
    expect(canDirectExternalCopy(withExpando)).toBe(false);

    const regexMatch = /a(b)/.exec('ab');
    expect(canDirectExternalCopy(regexMatch)).toBe(false);

    const sparseWithExpando: any = [1, undefined];
    delete sparseWithExpando[1];
    sparseWithExpando.extra = 'x';
    expect(canDirectExternalCopy(sparseWithExpando)).toBe(false);

    class SubArray extends Array {}
    const sub = SubArray.from([1, 2, 3]);
    expect(canDirectExternalCopy(sub)).toBe(false);

    const hugeSparse: unknown[] = [];
    hugeSparse[1e8] = 1;
    const hugeEmpty = new Array(1e8);
    const start = performance.now();
    expect(canDirectExternalCopy(hugeSparse)).toBe(false);
    expect(canDirectExternalCopy(hugeEmpty)).toBe(false);
    expect(performance.now() - start).toBeLessThan(50);
  });

  test('rejects getters and proxies without invoking them', async () => {
    let objGetterCalls = 0;
    const objWithGetter = {
      get value() {
        objGetterCalls += 1;
        return 42;
      },
    };
    expect(canDirectExternalCopy(objWithGetter)).toBe(false);
    expect(objGetterCalls).toBe(0);

    let arrayGetterCalls = 0;
    const arrWithGetter: unknown[] = [];
    Object.defineProperty(arrWithGetter, 0, {
      enumerable: true,
      get() {
        arrayGetterCalls += 1;
        return 99;
      },
    });
    expect(canDirectExternalCopy(arrWithGetter)).toBe(false);
    expect(arrayGetterCalls).toBe(0);

    let proxyTrapped = false;
    const proxyObj = new Proxy(
      { a: 1 },
      {
        getOwnPropertyDescriptor() {
          proxyTrapped = true;
          return undefined;
        },
        ownKeys() {
          proxyTrapped = true;
          return ['a'];
        },
      }
    );
    const proxyArr = new Proxy([1, 2], {
      getOwnPropertyDescriptor() {
        proxyTrapped = true;
        return undefined;
      },
    });
    expect(canDirectExternalCopy(proxyObj)).toBe(false);
    expect(canDirectExternalCopy(proxyArr)).toBe(false);
    expect(proxyTrapped).toBe(false);

    // Ensure runtime fallback invokes the getter only once (via copyObject).
    const res = await runCodeInIVM(`(async () => __withGetter.value)()`, {
      __withGetter: objWithGetter,
    });
    expect(res.error).toBeUndefined();
    expect(res.result).toBe(42);
    expect(objGetterCalls).toBe(1);
  });

  test('handles shared-reference DAGs in linear time without exponential blowup', () => {
    let node: Record<string, unknown> = { leaf: 'ok' };
    for (let i = 0; i < 30; i += 1) {
      node = { left: node, right: node };
    }

    const start = performance.now();
    expect(canDirectExternalCopy(node)).toBe(true);
    expect(performance.now() - start).toBeLessThan(50);
  });

  test('transfers plain JSON payloads directly while preserving EventEmitter fallback', async () => {
    const payload = {
      source: 'http',
      records: [
        { id: 1, tags: ['a', 'b'] },
        { id: 2, tags: ['c'] },
      ],
    };
    const emitter = new EventEmitter();

    const result = await runCodeInIVM(
      `(async () => ({
        count: __requestPayload.records.length,
        firstTag: __requestPayload.records[0].tags[1],
        emitterKeys: Object.keys(__emitter),
      }))()`,
      {
        __requestPayload: payload,
        __emitter: emitter,
      }
    );

    expect(result.error).toBeUndefined();
    expect(result.result).toEqual({
      count: 2,
      firstTag: 'b',
      emitterKeys: [],
    });
  });
});
