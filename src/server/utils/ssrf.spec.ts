import dns from 'node:dns/promises';
import { afterEach, describe, expect, test, vi } from 'vitest';
import {
  assertSafeIpAddress,
  parseOutboundUrl,
  sanitizeAxiosRequestConfig,
  SsrfBlockedError,
  validateOutboundUrl,
} from './ssrf.js';

const originalAllowPrivate = process.env.ALLOW_PRIVATE_NETWORK_REQUESTS;

afterEach(() => {
  vi.restoreAllMocks();
  if (originalAllowPrivate === undefined) {
    delete process.env.ALLOW_PRIVATE_NETWORK_REQUESTS;
  } else {
    process.env.ALLOW_PRIVATE_NETWORK_REQUESTS = originalAllowPrivate;
  }
});

describe('ssrf guard', () => {
  test('blocks non-HTTP(S) protocols', () => {
    for (const url of [
      'file:///etc/passwd',
      'ftp://example.com/file',
      'gopher://127.0.0.1:6379/_INFO',
      'javascript:alert(1)',
      'chrome://settings',
      '//169.254.169.254/latest/meta-data/',
    ]) {
      expect(() => parseOutboundUrl(url)).toThrow(SsrfBlockedError);
    }
  });

  test('blocks loopback, private, link-local, metadata, and non-global IPs by default', () => {
    for (const ip of [
      '127.0.0.1',
      '127.0.0.2',
      '10.0.0.1',
      '172.16.0.1',
      '192.168.1.1',
      '0.0.0.0',
      '169.254.169.254',
      '100.100.100.200',
      '100.64.0.1',
      '168.63.129.16',
      '::1',
      '::',
      'fe80::1',
      'fc00::1',
      'fd12:3456::1',
      'fd00:ec2::254',
      '::ffff:127.0.0.1',
      '::ffff:169.254.169.254',
      '::ffff:10.0.0.1',
    ]) {
      expect(() => assertSafeIpAddress(ip, false)).toThrow(SsrfBlockedError);
    }
  });

  test('allows public unicast IPv4 and global IPv6 addresses', () => {
    expect(() => assertSafeIpAddress('93.184.216.34', false)).not.toThrow();
    expect(() => assertSafeIpAddress('1.1.1.1', false)).not.toThrow();
    expect(() =>
      assertSafeIpAddress('2606:2800:220:1:248:1893:25c8:1946', false)
    ).not.toThrow();
  });

  test('still blocks cloud metadata IPs even when allowPrivate is enabled', () => {
    expect(() => assertSafeIpAddress('127.0.0.1', true)).not.toThrow();
    expect(() => assertSafeIpAddress('10.0.0.1', true)).not.toThrow();
    expect(() => assertSafeIpAddress('192.168.1.1', true)).not.toThrow();
    expect(() => assertSafeIpAddress('::1', true)).not.toThrow();

    for (const metadataIp of [
      '169.254.169.254',
      '100.100.100.200',
      '168.63.129.16',
      'fd00:ec2::254',
      '::ffff:169.254.169.254',
      '0.0.0.0',
    ]) {
      expect(() => assertSafeIpAddress(metadataIp, true)).toThrow(
        SsrfBlockedError
      );
    }
  });

  test('validates DNS resolution and blocks hostnames resolving to private or mixed IPs', async () => {
    vi.spyOn(dns, 'lookup').mockResolvedValueOnce([
      { address: '93.184.216.34', family: 4 },
      { address: '169.254.169.254', family: 4 },
    ] as any);

    await expect(
      validateOutboundUrl('https://rebind.example.com/path')
    ).rejects.toThrow(SsrfBlockedError);

    vi.spyOn(dns, 'lookup').mockResolvedValueOnce([
      { address: '93.184.216.34', family: 4 },
    ] as any);

    const parsed = await validateOutboundUrl('https://public.example.com/ok');
    expect(parsed.hostname).toBe('public.example.com');
  });

  test('blocks localhost and subdomains of localhost by default', async () => {
    await expect(validateOutboundUrl('http://localhost:12345')).rejects.toThrow(
      SsrfBlockedError
    );
    await expect(
      validateOutboundUrl('http://sub.localhost/api')
    ).rejects.toThrow(SsrfBlockedError);
  });

  test('sanitizeAxiosRequestConfig rejects dangerous options', async () => {
    vi.spyOn(dns, 'lookup').mockResolvedValue([
      { address: '93.184.216.34', family: 4 },
    ] as any);

    for (const dangerous of [
      { socketPath: '/var/run/docker.sock' },
      { proxy: { host: '127.0.0.1', port: 8080 } },
      { httpAgent: {} },
      { httpsAgent: {} },
      { transport: {} },
      { adapter: async () => ({}) },
      { lookup: () => {} },
    ]) {
      await expect(
        sanitizeAxiosRequestConfig({
          url: 'https://public.example.com/test',
          ...(dangerous as any),
        })
      ).rejects.toThrow(SsrfBlockedError);
    }
  });

  test('sanitizeAxiosRequestConfig resolves baseURL + url and enforces redirect/proxy protections', async () => {
    vi.spyOn(dns, 'lookup').mockResolvedValue([
      { address: '93.184.216.34', family: 4 },
    ] as any);

    await expect(
      sanitizeAxiosRequestConfig({
        baseURL: 'http://127.0.0.1:12345',
        url: '/_prom/metrics',
      })
    ).rejects.toThrow(SsrfBlockedError);

    await expect(
      sanitizeAxiosRequestConfig({
        baseURL: 'https://public.example.com',
        url: 'http://169.254.169.254/latest/meta-data/',
      })
    ).rejects.toThrow(SsrfBlockedError);

    await expect(
      sanitizeAxiosRequestConfig({
        baseURL: 'https://public.example.com',
        url: '//169.254.169.254/latest/meta-data/',
      })
    ).rejects.toThrow(SsrfBlockedError);

    const safe = await sanitizeAxiosRequestConfig({
      baseURL: 'https://public.example.com/api',
      url: '/v1/status',
      method: 'GET',
      maxRedirects: 5,
    });

    expect(safe.maxRedirects).toBe(0);
    expect(safe.proxy).toBe(false);
    expect(safe.httpAgent).toBeDefined();
    expect(safe.httpsAgent).toBeDefined();
  });
});
