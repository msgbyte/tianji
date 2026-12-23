import { createId } from '@paralleldrive/cuid2';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  getWorkspaceUser: vi.fn(),
  audit: vi.fn(),
  monitorStatusPage: {
    count: vi.fn(),
    create: vi.fn(),
    findUnique: vi.fn(),
    update: vi.fn(),
    delete: vi.fn(),
  },
  page: {
    count: vi.fn(),
    create: vi.fn(),
    findUnique: vi.fn(),
    update: vi.fn(),
    delete: vi.fn(),
  },
  customDomainManager: {
    checkDomain: vi.fn(),
    updatePageDomain: vi.fn(),
    removePageDomain: vi.fn(),
  },
  invalidateStaticPageCache: vi.fn(),
}));

vi.mock('../../middleware/auth.js', () => ({
  jwtVerify: () => ({ id: 'user-id', username: 'user', role: 'user' }),
}));
vi.mock('../../model/auth.js', () => ({ authConfig: {} }));
vi.mock('../../model/user.js', () => ({ verifyUserApiKey: vi.fn() }));
vi.mock('../../model/workspace.js', () => ({
  getWorkspaceUser: mocks.getWorkspaceUser,
}));
vi.mock('../../utils/prometheus/client.js', () => ({
  promTrpcRequest: { startTimer: () => vi.fn() },
}));
vi.mock('../../model/auditLog.js', () => ({
  createAuditLog: mocks.audit,
  createWorkspaceMutationAuditLog: mocks.audit,
}));
vi.mock('../../model/_client.js', () => ({
  prisma: {
    monitorStatusPage: mocks.monitorStatusPage,
    page: mocks.page,
  },
}));
vi.mock('../../model/page/manager.js', () => ({
  customDomainManager: mocks.customDomainManager,
}));
vi.mock('../../router/staticPage.js', () => ({
  invalidateStaticPageCache: mocks.invalidateStaticPageCache,
}));

import { env } from '../../utils/env.js';

const { pageRouter } = await import('./page.js');

const originalPublicUrl = env.publicUrl;

function createCaller(
  req: Partial<{ hostname: string; headers: Record<string, string> }> = {},
  origin = ''
) {
  return pageRouter.createCaller({
    token: 'test-token',
    timezone: 'utc',
    language: 'en',
    req: {
      hostname: 'dashboard.tianji.test',
      headers: { host: 'dashboard.tianji.test:12345' },
      ...req,
    } as any,
    origin,
  });
}

function makeStaticPageRecord(overrides: Record<string, unknown> = {}) {
  const now = new Date();
  return {
    id: 'page-static-1',
    workspaceId: 'ws-placeholder',
    slug: 'landing',
    title: 'Landing',
    description: '',
    type: 'static',
    domain: null,
    payload: { html: '<h1>Hello</h1>' },
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

function makeStatusPageRecord(overrides: Record<string, unknown> = {}) {
  const now = new Date();
  return {
    id: 'page-status-1',
    workspaceId: 'ws-placeholder',
    slug: 'status-main',
    title: 'Status',
    description: '',
    domain: null,
    body: { groups: [] },
    monitorList: [],
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

beforeEach(() => {
  vi.resetAllMocks();
  env.publicUrl = 'https://app.tianji.example.com';
  mocks.getWorkspaceUser.mockResolvedValue({ role: 'write' });
  mocks.monitorStatusPage.count.mockResolvedValue(0);
  mocks.page.count.mockResolvedValue(0);
  mocks.customDomainManager.checkDomain.mockResolvedValue(true);
});

afterEach(() => {
  env.publicUrl = originalPublicUrl;
});

describe('pageRouter custom domain validation', () => {
  test.each(['static', 'status'] as const)(
    'createPage (%s) rejects primary host, request host, localhost, IP, and malformed domains',
    async (pageType) => {
      const workspaceId = createId();
      const caller = createCaller({
        hostname: 'dashboard.tianji.test',
        headers: {
          host: 'dashboard.tianji.test:12345',
          'x-forwarded-host': 'edge.tianji.test:443',
        },
      });

      const rejectedDomains = [
        'app.tianji.example.com',
        'APP.TIANJI.EXAMPLE.COM.',
        'dashboard.tianji.test',
        'DASHBOARD.TIANJI.TEST.',
        'edge.tianji.test',
        'localhost',
        'evil.localhost',
        '127.0.0.1',
        '127.0.0.12',
        '::1',
        'https://custom.example.com',
        'custom.example.com:8080',
        'custom.example.com/path',
        'custom example.com',
      ];

      for (const domain of rejectedDomains) {
        await expect(
          caller.createPage({
            workspaceId,
            slug: 'test-slug',
            title: 'Test Page',
            type: pageType,
            domain,
          })
        ).rejects.toMatchObject({ code: 'BAD_REQUEST' });
      }

      expect(mocks.page.create).not.toHaveBeenCalled();
      expect(mocks.monitorStatusPage.create).not.toHaveBeenCalled();
      expect(mocks.customDomainManager.updatePageDomain).not.toHaveBeenCalled();
    }
  );

  test('createPage normalizes valid custom domain for static and status pages', async () => {
    const workspaceId = createId();
    const caller = createCaller();

    mocks.page.create.mockResolvedValueOnce(
      makeStaticPageRecord({ workspaceId, domain: 'docs.customer.com' })
    );

    const staticRes = await caller.createPage({
      workspaceId,
      slug: 'landing',
      title: 'Landing',
      type: 'static',
      domain: '  Docs.Customer.COM.  ',
      payload: { html: '<p>Hola</p>' },
    });

    expect(staticRes.domain).toBe('docs.customer.com');
    expect(mocks.customDomainManager.checkDomain).toHaveBeenCalledWith(
      'docs.customer.com'
    );
    expect(mocks.page.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          domain: 'docs.customer.com',
        }),
      })
    );
    expect(mocks.customDomainManager.updatePageDomain).toHaveBeenCalledWith(
      'docs.customer.com',
      expect.objectContaining({
        workspaceId,
        pageId: 'page-static-1',
        slug: 'landing',
        type: 'static',
      })
    );

    mocks.monitorStatusPage.create.mockResolvedValueOnce(
      makeStatusPageRecord({ workspaceId, domain: 'status.customer.com' })
    );

    const statusRes = await caller.createPage({
      workspaceId,
      slug: 'status-main',
      title: 'Status',
      type: 'status',
      domain: 'Status.Customer.COM.',
    });

    expect(statusRes.domain).toBe('status.customer.com');
    expect(mocks.monitorStatusPage.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          domain: 'status.customer.com',
        }),
      })
    );
  });

  test('editPage rejects primary host and request host for both status and static pages', async () => {
    const workspaceId = createId();
    const caller = createCaller();

    for (const domain of [
      'app.tianji.example.com',
      'APP.TIANJI.EXAMPLE.COM.',
      'dashboard.tianji.test',
      'localhost',
      '127.0.0.1',
    ]) {
      await expect(
        caller.editPage({
          workspaceId,
          id: 'page-static-1',
          domain,
        })
      ).rejects.toMatchObject({ code: 'BAD_REQUEST' });
    }

    expect(mocks.monitorStatusPage.findUnique).not.toHaveBeenCalled();
    expect(mocks.page.findUnique).not.toHaveBeenCalled();
  });

  test('editPage preserves existing domain when omitted and removes mapping when cleared', async () => {
    const workspaceId = createId();
    const caller = createCaller();

    mocks.monitorStatusPage.findUnique.mockResolvedValue(null);
    mocks.page.findUnique.mockResolvedValue(
      makeStaticPageRecord({
        workspaceId,
        domain: 'docs.customer.com',
      })
    );
    mocks.page.update.mockResolvedValueOnce(
      makeStaticPageRecord({
        workspaceId,
        domain: 'docs.customer.com',
        payload: { html: '<h1>Updated</h1>' },
      })
    );

    // Omitting domain (e.g. HTML editor save) must not clear domain in DB
    await caller.editPage({
      workspaceId,
      id: 'page-static-1',
      payload: { html: '<h1>Updated</h1>' },
    });

    const updateArgs = mocks.page.update.mock.calls[0][0];
    expect('domain' in updateArgs.data).toBe(false);
    expect(mocks.customDomainManager.removePageDomain).not.toHaveBeenCalled();

    // Passing empty string clears domain and removes in-memory mapping
    mocks.page.update.mockResolvedValueOnce(
      makeStaticPageRecord({
        workspaceId,
        domain: null,
      })
    );
    await caller.editPage({
      workspaceId,
      id: 'page-static-1',
      domain: '',
    });

    expect(mocks.page.update.mock.calls[1][0].data.domain).toBeNull();
    expect(mocks.customDomainManager.removePageDomain).toHaveBeenCalledWith(
      'page-static-1'
    );
  });

  test('deletePage removes custom domain mapping for deleted page', async () => {
    const workspaceId = createId();
    mocks.getWorkspaceUser.mockResolvedValue({ role: 'admin' });
    const caller = createCaller();

    mocks.monitorStatusPage.findUnique.mockResolvedValue(null);
    mocks.page.findUnique.mockResolvedValue(
      makeStaticPageRecord({ workspaceId, domain: 'docs.customer.com' })
    );
    mocks.page.delete.mockResolvedValue(
      makeStaticPageRecord({ workspaceId, domain: 'docs.customer.com' })
    );

    await caller.deletePage({
      workspaceId,
      id: 'page-static-1',
    });

    expect(mocks.customDomainManager.removePageDomain).toHaveBeenCalledWith(
      'page-static-1'
    );
    expect(mocks.invalidateStaticPageCache).toHaveBeenCalledWith('landing');
  });
});
