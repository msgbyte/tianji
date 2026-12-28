import express from 'express';
import request from 'supertest';
import { beforeEach, describe, expect, test, vi } from 'vitest';

const mocks = vi.hoisted(() => {
  const store = new Map<string, string>();
  return {
    store,
    cache: {
      get: vi.fn(async (key: string) => store.get(key)),
      set: vi.fn(async (key: string, value: string) => {
        store.set(key, value);
      }),
      delete: vi.fn(async (key: string) => {
        store.delete(key);
      }),
    },
    findPage: vi.fn(),
  };
});

vi.mock('../cache/index.js', () => ({
  getCacheManager: async () => mocks.cache,
}));

vi.mock('../model/_client.js', () => ({
  prisma: {
    page: {
      findUnique: mocks.findPage,
    },
  },
}));

import {
  STATIC_PAGE_CSP,
  invalidateStaticPageCache,
  staticPageRouter,
} from './staticPage.js';

function createApp() {
  const app = express();
  app.use('/p', staticPageRouter);
  app.use((_req, res) => {
    res.status(404).type('text/html').send('<html>fallback</html>');
  });
  return app;
}

describe('staticPageRouter security headers', () => {
  beforeEach(() => {
    mocks.store.clear();
    vi.clearAllMocks();
  });

  test('enforces opaque-origin CSP sandbox headers on cache miss and cache hit', async () => {
    const html = '<!doctype html><html><body><script>alert(1)</script></body></html>';
    mocks.findPage.mockResolvedValue({
      id: 'page-1',
      slug: 'landing',
      type: 'static',
      payload: { html },
    });

    const app = createApp();

    // Cache miss
    const missResponse = await request(app)
      .get('/p/landing')
      .set('Accept', 'text/html');

    expect(missResponse.status).toBe(200);
    expect(missResponse.text).toBe(html);
    expect(missResponse.get('Vary')?.split(/,\s*/)).toContain('Accept');
    expect(missResponse.headers['content-type']).toContain('text/html');
    expect(missResponse.headers['content-security-policy']).toBe(STATIC_PAGE_CSP);
    expect(missResponse.headers['content-security-policy']).toContain('sandbox');
    expect(missResponse.headers['content-security-policy']).not.toContain(
      'allow-same-origin'
    );
    expect(missResponse.headers['content-security-policy']).toContain(
      "base-uri 'none'"
    );
    expect(missResponse.headers['x-content-type-options']).toBe('nosniff');
    expect(missResponse.headers['referrer-policy']).toBe('no-referrer');
    expect(missResponse.headers['cache-control']).toBe('public, max-age=300');
    expect(mocks.findPage).toHaveBeenCalledTimes(1);

    // Cache hit
    const hitResponse = await request(app)
      .get('/p/landing')
      .set('Accept', 'text/html');

    expect(hitResponse.status).toBe(200);
    expect(hitResponse.text).toBe(html);
    expect(hitResponse.get('Vary')?.split(/,\s*/)).toContain('Accept');
    expect(hitResponse.headers['content-security-policy']).toBe(STATIC_PAGE_CSP);
    expect(hitResponse.headers['content-security-policy']).toContain('sandbox');
    expect(hitResponse.headers['content-security-policy']).not.toContain(
      'allow-same-origin'
    );
    expect(hitResponse.headers['x-content-type-options']).toBe('nosniff');
    expect(hitResponse.headers['referrer-policy']).toBe('no-referrer');
    expect(mocks.findPage).toHaveBeenCalledTimes(1);

    const jsonResponse = await request(app)
      .get('/p/landing')
      .set('Accept', 'application/json')
      .expect(404);
    expect(jsonResponse.get('Vary')?.split(/,\s*/)).toContain('Accept');
    expect(jsonResponse.get('Content-Security-Policy')).toBeUndefined();

    // Invalidation clears cache
    await invalidateStaticPageCache('landing');
    expect(mocks.cache.delete).toHaveBeenCalledWith('static-page:landing');
  });

  test('does not set static page sandbox headers when page is missing or not static', async () => {
    mocks.findPage.mockResolvedValueOnce(null);
    const app = createApp();

    const missingResponse = await request(app)
      .get('/p/missing')
      .set('Accept', 'text/html');

    expect(missingResponse.status).toBe(404);
    expect(missingResponse.headers['content-security-policy']).toBeUndefined();

    mocks.findPage.mockResolvedValueOnce({
      id: 'page-2',
      slug: 'status-like',
      type: 'status',
      payload: { html: '<h1>status</h1>' },
    });

    const nonStaticResponse = await request(app)
      .get('/p/status-like')
      .set('Accept', 'text/html');

    expect(nonStaticResponse.status).toBe(404);
    expect(nonStaticResponse.headers['content-security-policy']).toBeUndefined();
  });
});
