import axios from 'axios';
import dns from 'node:dns/promises';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, test, vi } from 'vitest';
import {
  assertSafeIpAddress,
  getSafeAxiosOptions,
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
      { allowedSocketPaths: ['/var/run/docker.sock'] },
      { proxy: { host: '127.0.0.1', port: 8080 } },
      { httpAgent: {} },
      { httpsAgent: {} },
      { transport: {} },
      { adapter: async () => ({}) },
      { lookup: () => {} },
      { allowAbsoluteUrls: false },
      { allowAbsoluteUrls: true },
      { beforeRedirect: () => {} },
      { fetchOptions: {} },
      { env: {} },
      { httpVersion: 2 },
    ]) {
      await expect(
        sanitizeAxiosRequestConfig({
          url: 'https://public.example.com/test',
          ...(dangerous as any),
        })
      ).rejects.toThrow(SsrfBlockedError);
    }

    // Prototype-inherited forbidden options must also be rejected
    const protoConfig = Object.assign(
      Object.create({ allowAbsoluteUrls: false }),
      {
        baseURL: 'http://169.254.169.254/latest/meta-data/#',
        url: 'http://1.1.1.1/',
      }
    );
    await expect(sanitizeAxiosRequestConfig(protoConfig)).rejects.toThrow(
      SsrfBlockedError
    );
  });

  test('blocks allowAbsoluteUrls: false + baseURL SSRF bypasses and pins validated URL', async () => {
    // Loopback baseURL + public absolute url + allowAbsoluteUrls: false
    await expect(
      sanitizeAxiosRequestConfig({
        baseURL: 'http://127.0.0.1:12345/latest/meta-data/#',
        url: 'http://1.1.1.1/',
        allowAbsoluteUrls: false,
      })
    ).rejects.toThrow(SsrfBlockedError);

    // Dot-segment traversal toward cloud metadata, both default and allowPrivate: true
    for (const allowPrivate of [false, true]) {
      await expect(
        sanitizeAxiosRequestConfig(
          {
            baseURL: 'http://169.254.169.254',
            url: 'http://1.1.1.1/../../../latest/meta-data/',
            allowAbsoluteUrls: false,
          },
          { allowPrivate }
        )
      ).rejects.toThrow(SsrfBlockedError);
    }

    // IPv4-mapped IPv6 literals
    await expect(
      sanitizeAxiosRequestConfig({
        url: 'http://[::ffff:127.0.0.1]/_prom/metrics',
      })
    ).rejects.toThrow(SsrfBlockedError);

    await expect(
      sanitizeAxiosRequestConfig(
        {
          url: 'http://[::ffff:169.254.169.254]/latest/meta-data/',
        },
        { allowPrivate: true }
      )
    ).rejects.toThrow(SsrfBlockedError);

    await expect(
      sanitizeAxiosRequestConfig({
        baseURL: 'http://[::ffff:169.254.169.254]',
        url: 'http://1.1.1.1/',
        allowAbsoluteUrls: false,
      })
    ).rejects.toThrow(SsrfBlockedError);

    // Valid relative URL with baseURL: pinned to resolved href, baseURL removed, allowAbsoluteUrls: true
    const safeRelative = await sanitizeAxiosRequestConfig({
      baseURL: 'http://1.1.1.1/api',
      url: '/v1/status',
    });

    expect('baseURL' in safeRelative).toBe(false);
    expect(safeRelative.baseURL).toBeUndefined();
    expect(safeRelative.url).toBe('http://1.1.1.1/api/v1/status');
    expect(safeRelative.allowAbsoluteUrls).toBe(true);
    expect(safeRelative.maxRedirects).toBe(0);
    expect(safeRelative.proxy).toBe(false);
  });

  test('safe agents block direct IP literal connections to loopback and cloud metadata at socket layer', async () => {
    let hitCount = 0;
    const server = http.createServer((_req, res) => {
      hitCount += 1;
      res.end('internal-secret');
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as AddressInfo;

    try {
      // Loopback IP literal blocked by default safe agent without opening a socket
      await expect(
        axios.request({
          url: `http://127.0.0.1:${port}/_prom/metrics`,
          ...getSafeAxiosOptions({ allowPrivate: false }),
        })
      ).rejects.toThrow(SsrfBlockedError);
      expect(hitCount).toBe(0);

      // IPv4-mapped IPv6 loopback literal blocked by default safe agent
      await expect(
        axios.request({
          url: `http://[::ffff:127.0.0.1]:${port}/_prom/metrics`,
          ...getSafeAxiosOptions({ allowPrivate: false }),
        })
      ).rejects.toThrow(SsrfBlockedError);
      expect(hitCount).toBe(0);

      // Cloud metadata IP literals (IPv4 and IPv4-mapped IPv6) remain blocked even when allowPrivate: true
      await expect(
        axios.request({
          url: 'http://169.254.169.254/latest/meta-data/',
          ...getSafeAxiosOptions({ allowPrivate: true }),
        })
      ).rejects.toThrow(SsrfBlockedError);

      await expect(
        axios.request({
          url: 'http://[::ffff:169.254.169.254]/latest/meta-data/',
          ...getSafeAxiosOptions({ allowPrivate: true }),
        })
      ).rejects.toThrow(SsrfBlockedError);

      // HTTPS agent also enforces IP literal check before connecting
      await expect(
        axios.request({
          url: `https://127.0.0.1:${port}/_prom/metrics`,
          ...getSafeAxiosOptions({ allowPrivate: false }),
        })
      ).rejects.toThrow(SsrfBlockedError);
      expect(hitCount).toBe(0);

      // Loopback is still reachable when allowPrivate: true is explicitly opted in
      const allowed = await axios.request({
        url: `http://127.0.0.1:${port}/ok`,
        ...getSafeAxiosOptions({ allowPrivate: true }),
      });
      expect(allowed.status).toBe(200);
      expect(allowed.data).toBe('internal-secret');
      expect(hitCount).toBe(1);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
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
