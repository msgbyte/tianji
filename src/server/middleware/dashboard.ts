import type { Request } from 'express';
import { env } from '../utils/env.js';

export type DashboardSection = 'worker' | 'monitor' | 'insights';

// Check browser provenance in addition to authentication. Never derive the
// expected origin from the request's Origin or Referer header.
export function isDashboardRequest(req: Request, section: DashboardSection) {
  const { headers, protocol } = req;
  const {
    host,
    origin,
    referer,
    'sec-fetch-site': site,
    'x-api-key': apiKey,
  } = headers;
  if (
    req.method !== 'POST' ||
    !host ||
    !origin ||
    headers.authorization !== undefined ||
    apiKey !== undefined ||
    site !== 'same-origin' ||
    !referer?.startsWith(`${origin}/${section}/`)
  ) {
    return false;
  }
  if (origin === `${protocol}://${host}`) return true;

  // A reverse proxy may rewrite Host. Only the configured public origin can
  // authorize a different host, never a caller-supplied X-Forwarded-Host.
  if (!env.publicUrl) return false;
  const publicUrl = URL.parse(env.publicUrl);
  return (
    publicUrl !== null &&
    (publicUrl.protocol === 'https:' || publicUrl.protocol === 'http:') &&
    publicUrl.protocol === `${protocol}:` &&
    publicUrl.origin === origin
  );
}
