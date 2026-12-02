import { describe, test, expect } from 'vitest';
import ivm from 'isolated-vm';
import { runCodeInIVM } from './index.js';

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
});
