import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  monitorStatusPageFindMany: vi.fn<() => Promise<any[]>>(async () => []),
  monitorStatusPageFindFirst: vi.fn(),
  pageFindMany: vi.fn<() => Promise<any[]>>(async () => []),
  pageFindFirst: vi.fn(),
}));

vi.mock('../_client.js', () => ({
  prisma: {
    monitorStatusPage: {
      findMany: mocks.monitorStatusPageFindMany,
      findFirst: mocks.monitorStatusPageFindFirst,
    },
    page: {
      findMany: mocks.pageFindMany,
      findFirst: mocks.pageFindFirst,
    },
  },
}));

import { env } from '../../utils/env.js';
import {
  extractRequestHostnames,
  getAppPrimaryHostname,
  isAppPrimaryHostname,
  isValidCustomDomain,
  normalizeCustomDomain,
  validateAndNormalizeCustomDomain,
} from './domain.js';
import { CustomDomainManager } from './manager.js';

const originalPublicUrl = env.publicUrl;

beforeEach(() => {
  vi.clearAllMocks();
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
  test('skips primary and invalid domains during loadCustomDomains and findPageDomain', async () => {
    mocks.monitorStatusPageFindMany.mockResolvedValue([
      {
        id: 'status-ok',
        domain: 'Status.Customer.COM.',
        workspaceId: 'ws-1',
        slug: 'ok-status',
      },
      {
        id: 'status-primary',
        domain: 'app.tianji.example.com',
        workspaceId: 'ws-1',
        slug: 'hijack-status',
      },
    ]);
    mocks.pageFindMany.mockResolvedValue([
      {
        id: 'static-ok',
        domain: 'docs.customer.com',
        workspaceId: 'ws-1',
        slug: 'ok-static',
      },
      {
        id: 'static-primary',
        domain: 'APP.TIANJI.EXAMPLE.COM.',
        workspaceId: 'ws-1',
        slug: 'hijack-static',
      },
      {
        id: 'static-local',
        domain: 'localhost',
        workspaceId: 'ws-1',
        slug: 'local-static',
      },
    ]);

    const manager = new CustomDomainManager(false);
    await manager.loadCustomDomains();

    expect(manager.findPageDomain('status.customer.com')).toEqual({
      pageId: 'status-ok',
      workspaceId: 'ws-1',
      slug: 'ok-status',
      type: 'status',
    });
    expect(manager.findPageDomain('DOCS.CUSTOMER.COM.')).toEqual({
      pageId: 'static-ok',
      workspaceId: 'ws-1',
      slug: 'ok-static',
      type: 'static',
    });
    expect(manager.findPageDomain('app.tianji.example.com')).toBeNull();
    expect(manager.findPageDomain('localhost')).toBeNull();
  });

  test('checkDomain rejects primary/invalid domains and checks uniqueness case-insensitively', async () => {
    const manager = new CustomDomainManager(false);

    expect(await manager.checkDomain('app.tianji.example.com')).toBe(false);
    expect(await manager.checkDomain('APP.TIANJI.EXAMPLE.COM.')).toBe(false);
    expect(await manager.checkDomain('localhost')).toBe(false);
    expect(await manager.checkDomain('127.0.0.1')).toBe(false);
    expect(mocks.monitorStatusPageFindFirst).not.toHaveBeenCalled();
    expect(mocks.pageFindFirst).not.toHaveBeenCalled();

    mocks.monitorStatusPageFindFirst.mockResolvedValueOnce(null);
    mocks.pageFindFirst.mockResolvedValueOnce(null);
    expect(await manager.checkDomain('Status.New.COM.', 'page-self')).toBe(true);
    expect(mocks.pageFindFirst).toHaveBeenCalledWith({
      where: {
        OR: [
          { domain: { equals: 'status.new.com', mode: 'insensitive' } },
          { domain: { equals: 'status.new.com.', mode: 'insensitive' } },
        ],
        id: { notIn: ['page-self'] },
      },
    });
  });

  test('updatePageDomain replaces previous mapping and removePageDomain clears it', async () => {
    const manager = new CustomDomainManager(false);

    await manager.updatePageDomain('old.customer.com', {
      workspaceId: 'ws-1',
      pageId: 'page-1',
      slug: 'landing',
      type: 'static',
    });
    expect(manager.findPageDomain('old.customer.com')?.pageId).toBe('page-1');

    await manager.updatePageDomain('NEW.Customer.COM.', {
      workspaceId: 'ws-1',
      pageId: 'page-1',
      slug: 'landing',
      type: 'static',
    });
    expect(manager.findPageDomain('old.customer.com')).toBeNull();
    expect(manager.findPageDomain('new.customer.com')?.pageId).toBe('page-1');

    // Refuses registering primary host
    await manager.updatePageDomain('app.tianji.example.com', {
      workspaceId: 'ws-1',
      pageId: 'page-2',
      slug: 'evil',
      type: 'static',
    });
    expect(manager.findPageDomain('app.tianji.example.com')).toBeNull();

    manager.removePageDomain('page-1');
    expect(manager.findPageDomain('new.customer.com')).toBeNull();
  });
});
