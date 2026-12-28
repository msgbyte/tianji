import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

const query = vi.hoisted(() => vi.fn());
vi.mock('../_client.js', () => ({ prisma: { $queryRaw: query } }));

import { env } from '../../utils/env.js';
import {
  extractRequestHostnames,
  getAppPrimaryHostname,
  getRequestPageDomain,
  getRoutablePageDomain,
  isAppPrimaryHostname,
  isValidCustomDomain,
  normalizeCustomDomain,
  validateAndNormalizeCustomDomain,
} from './domain.js';
import { customDomainManager } from './manager.js';

const originalPublicUrl = env.publicUrl;

beforeEach(() => {
  query.mockReset();
  env.publicUrl = 'https://app.tianji.example.com:8443/dashboard';
});

afterEach(() => {
  env.publicUrl = originalPublicUrl;
});

describe('custom domain normalization and validation', () => {
  test('normalizes whitespace, case, and a single trailing dot', () => {
    expect(normalizeCustomDomain('  Status.Example.COM.  ')).toBe(
      'status.example.com'
    );
    expect(normalizeCustomDomain('\tStatus.Example.COM.\r\n')).toBe(
      'status.example.com'
    );
    expect(normalizeCustomDomain('\ufeffStatus.Example.COM..\u2028')).toBe(
      'status.example.com.'
    );
    expect(normalizeCustomDomain('APP.TIANJI.COM')).toBe('app.tianji.com');
    expect(normalizeCustomDomain('   ')).toBeNull();
    expect(normalizeCustomDomain('')).toBeNull();
    expect(normalizeCustomDomain(undefined)).toBeNull();
    expect(normalizeCustomDomain('.')).toBeNull();
    expect(normalizeCustomDomain('example.com..')).toBe('example.com.');
  });

  test.each([
    'status.example.com',
    'Status.Example.COM.',
    'sub.domain.co.uk',
    'a.io',
    '123.example.com',
    'xn--d1ai6ai.xn--p1ai',
  ])('accepts valid FQDN %s', (domain) => {
    expect(isValidCustomDomain(domain)).toBe(true);
  });

  test.each([
    '',
    ' ',
    '.',
    'localhost',
    'LOCALHOST',
    'sub.localhost',
    'sub.localhost.',
    '127.0.0.1',
    '127.0.0.12',
    '192.168.1.10',
    '555.123.4567',
    '::1',
    '[::1]',
    '2001:db8::1',
    'https://status.example.com',
    'http://status.example.com',
    'status.example.com/path',
    'status.example.com:8080',
    'status example.com',
    'user@status.example.com',
    'status.example.com?x=1',
    'status.example.com#hash',
    'status..example.com',
    'status.example.com..',
    '.example.com',
    '-example.com',
    'example-.com',
    'example',
    `${'a'.repeat(64)}.example.com`,
  ])('rejects invalid custom domain %s', (domain) => {
    expect(isValidCustomDomain(domain)).toBe(false);
  });

  test('extracts primary hostname from env.publicUrl and request host headers', () => {
    expect(getAppPrimaryHostname()).toBe('app.tianji.example.com');
    expect(isAppPrimaryHostname('APP.TIANJI.EXAMPLE.COM.')).toBe(true);
    expect(isAppPrimaryHostname('status.example.com')).toBe(false);

    const reqHosts = extractRequestHostnames(
      {
        hostname: 'Primary.Host.Test.',
        headers: {
          host: 'Direct.Host.Test:12345',
          'x-forwarded-host': 'Edge.Host.Test.:443, Proxy.Internal.Test:8080',
          origin: 'https://Origin.Host.Test:9443',
        },
      },
      'https://Context.Origin.Test'
    );

    expect(Array.from(reqHosts)).toEqual(
      expect.arrayContaining([
        'primary.host.test',
        'direct.host.test',
        'edge.host.test',
        'proxy.internal.test',
        'origin.host.test',
        'context.origin.test',
      ])
    );
  });

  test('validateAndNormalizeCustomDomain rejects primary host, request host, and invalid inputs with BAD_REQUEST', () => {
    expect(validateAndNormalizeCustomDomain(undefined)).toBeNull();
    expect(validateAndNormalizeCustomDomain('')).toBeNull();
    expect(validateAndNormalizeCustomDomain('   ')).toBeNull();

    expect(
      validateAndNormalizeCustomDomain('  Status.Customer.COM.  ', {
        req: {
          hostname: 'panel.tianji.test',
          headers: { host: 'panel.tianji.test:12345' },
        },
      })
    ).toBe('status.customer.com');

    // Matches PUBLIC_URL (case + trailing dot variant)
    expect(() =>
      validateAndNormalizeCustomDomain('APP.TIANJI.EXAMPLE.COM.')
    ).toThrowError(
      expect.objectContaining({
        code: 'BAD_REQUEST',
      })
    );

    // Matches request Host / X-Forwarded-Host even when PUBLIC_URL is unset
    env.publicUrl = undefined;
    expect(() =>
      validateAndNormalizeCustomDomain('panel.tianji.test', {
        req: {
          hostname: 'panel.tianji.test',
          headers: { host: 'PANEL.TIANJI.TEST.:12345' },
        },
      })
    ).toThrowError(expect.objectContaining({ code: 'BAD_REQUEST' }));

    expect(() =>
      validateAndNormalizeCustomDomain('edge.tianji.test.', {
        req: {
          headers: { 'x-forwarded-host': 'Edge.Tianji.Test:443, internal.local' },
        },
      })
    ).toThrowError(expect.objectContaining({ code: 'BAD_REQUEST' }));

    // Malformed / local / IP
    for (const bad of [
      '.',
      'localhost',
      'a.localhost',
      '127.0.0.1',
      '127.0.0.12',
      '::1',
      'https://status.customer.com',
      'status.customer.com:443',
      'status.customer.com/foo',
    ]) {
      expect(() => validateAndNormalizeCustomDomain(bad)).toThrowError(
        expect.objectContaining({ code: 'BAD_REQUEST' })
      );
    }
  });
});

describe('CustomDomainManager', () => {
  test.each(['Intranet.', 'DOCS.CORP1.'])(
    'routes saved internal name %s directly or via its original host without allowing new bindings',
    async (hostname) => {
      const direct = { hostname, headers: { host: hostname } };
      const normalized = normalizeCustomDomain(hostname);
      expect(getRoutablePageDomain(hostname)).toBe(normalized);
      expect(getRequestPageDomain(direct)).toBeNull();
      expect(
        getRequestPageDomain({
          hostname,
          headers: { host: 'upstream:12345', 'x-forwarded-host': hostname },
        })
      ).toBe(normalized);
      env.publicUrl = undefined;
      expect(getRequestPageDomain(direct)).toBe(normalized);
      expect(await customDomainManager.checkDomain(hostname)).toBe(false);
    }
  );

  test('rejects reserved hosts and IP spellings even in stored records', () => {
    env.publicUrl = 'https://intranet';
    const hosts = [
      'INTRANET.',
      'sub.localhost',
      'localhost',
      '127.0.0.1',
      '127.1',
      '0x7f000001',
      '2130706433',
      '::1',
      'host:443',
      'bad..host',
      'status.corp1..',
      '-local',
      'bad/host',
    ];
    for (const host of hosts) expect(getRoutablePageDomain(host)).toBeNull();
  });

  test('rejects reserved and occupied domains, including bindings from another page type', async () => {
    for (const domain of ['APP.TIANJI.EXAMPLE.COM.', 'localhost', '127.0.0.1']) {
      expect(await customDomainManager.checkDomain(domain)).toBe(false);
    }
    query.mockResolvedValueOnce([{}]).mockResolvedValueOnce([]);
    expect(await customDomainManager.checkDomain('Taken.Customer.COM.')).toBe(
      false
    );
    expect(await customDomainManager.checkDomain('free.customer.com')).toBe(
      true
    );
  });

  test('never chooses an arbitrary page when historical domains collide', async () => {
    query.mockResolvedValueOnce([
      { type: 'status', slug: 'status' },
      { type: 'static', html: 'Other workspace' },
    ]);
    expect(await customDomainManager.findPageDomain('intranet')).toBeNull();
  });
});
