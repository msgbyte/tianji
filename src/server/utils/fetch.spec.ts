import dns from 'node:dns/promises';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { timedFetch } from './fetch.js';
import { SsrfBlockedError } from './ssrf.js';

afterEach(() => {
  vi.restoreAllMocks();
});

describe('timedFetch SSRF protection', () => {
  test('blocks loopback, private, metadata, and non-HTTP URLs without retrying', async () => {
    for (const target of [
      'http://127.0.0.1:12345/_prom/metrics',
      'http://169.254.169.254/latest/meta-data/',
      'http://10.0.0.1/admin',
      'file:///etc/passwd',
    ]) {
      await expect(
        timedFetch(target, { retry: { limit: 2 } })
      ).rejects.toThrow(SsrfBlockedError);
    }
  });

  test('blocks hostnames resolving to private IPs', async () => {
    vi.spyOn(dns, 'lookup').mockResolvedValueOnce([
      { address: '127.0.0.1', family: 4 },
    ] as any);

    await expect(
      timedFetch('https://internal.example.test/status')
    ).rejects.toThrow(SsrfBlockedError);
  });
});
