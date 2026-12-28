import { Response, Router } from 'express';
import { getCacheManager } from '../cache/index.js';
import { prisma } from '../model/_client.js';

const CACHE_KEY_PREFIX = 'static-page:';
const CACHE_TTL_MS = 5 * 60 * 1000; // 5 min
const CACHE_CONTROL = 'public, max-age=300'; // 5 min for client/CDN

export const STATIC_PAGE_CSP =
  "sandbox allow-scripts allow-forms allow-popups allow-popups-to-escape-sandbox; base-uri 'none'";

/**
 * Apply security headers that force static page HTML into an opaque origin
 * (sandbox without allow-same-origin), isolating it from app cookies/storage.
 */
export function applyStaticPageSecurityHeaders(res: Response): void {
  res.setHeader('Content-Security-Policy', STATIC_PAGE_CSP);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
}

export function sendStaticPageHtml(
  res: Response,
  html: string,
  cacheControl = CACHE_CONTROL
): void {
  res.set('Cache-Control', cacheControl);
  applyStaticPageSecurityHeaders(res);
  res.type('text/html').send(html);
}

/** Call when a static page is updated or deleted to invalidate cache. */
export async function invalidateStaticPageCache(slug: string): Promise<void> {
  const cache = await getCacheManager();
  await cache.delete(CACHE_KEY_PREFIX + slug);
}

/** Serve static page HTML by slug. Returns true if sent, false if not found. */
async function serveStaticPageBySlug(
  slug: string,
  res: Response
): Promise<boolean> {
  const cache = await getCacheManager();
  const cached = await cache.get(CACHE_KEY_PREFIX + slug);
  if (cached != null) {
    sendStaticPageHtml(res, String(cached));
    return true;
  }
  const page = await prisma.page.findUnique({ where: { slug } });
  if (!page || page.type !== 'static') {
    return false;
  }
  const html = (page.payload as { html?: string })?.html ?? '';
  await cache.set(CACHE_KEY_PREFIX + slug, html, CACHE_TTL_MS);
  sendStaticPageHtml(res, html);
  return true;
}

export const staticPageRouter = Router();

/**
 * GET /p/:slug - serve static page HTML directly (no iframe).
 * Falls through to next() when not found or not Accept: html.
 */
staticPageRouter.get('/:slug', async (req, res, next) => {
  res.vary('Accept');
  if (!req.accepts('html')) {
    next();
    return;
  }
  const sent = await serveStaticPageBySlug(req.params.slug as string, res);
  if (!sent) next();
});
