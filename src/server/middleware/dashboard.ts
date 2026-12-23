import type { Request } from 'express';

export type DashboardSection = 'worker' | 'monitor' | 'insights';

// Check browser provenance in addition to authentication. Never derive the
// expected origin from the request's Origin or Referer header.
export function isDashboardRequest(req: Request, section: DashboardSection) {
  const { headers, protocol } = req;
  const { 'sec-fetch-site': site, 'x-api-key': apiKey } = headers;
  const origin = `${protocol}://${headers.host}`;
  return (
    req.method === 'POST' &&
    Boolean(headers.host) &&
    headers.authorization === undefined &&
    apiKey === undefined &&
    headers.origin === origin &&
    site === 'same-origin' &&
    headers.referer?.startsWith(`${origin}/${section}/`) === true
  );
}
