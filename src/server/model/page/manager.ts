import { Prisma } from '@prisma/client';
import { prisma } from '../_client.js';
import { getRoutablePageDomain, isValidCustomDomain } from './domain.js';

type DomainPage =
  | { type: 'status'; slug: string }
  | { type: 'static'; html: string };

// ECMAScript String.trim() includes whitespace and line terminators. PostgreSQL
// btrim defaults to ASCII space, which misses older pasted hostnames.
// Keep control characters out of Prisma's JSON query log parameters.
const trimCharacters = Prisma.sql`U&'\\0009\\000A\\000B\\000C\\000D \\00A0\\1680\\2000\\2001\\2002\\2003\\2004\\2005\\2006\\2007\\2008\\2009\\200A\\2028\\2029\\202F\\205F\\3000\\FEFF'`;

function domainFilter(host: string) {
  // Match exactly one optional DNS root dot, just like normalizeCustomDomain.
  const rooted = `${host}.`;
  return Prisma.sql`"domain" IS NOT NULL
    AND lower(btrim("domain", ${trimCharacters}) COLLATE "C") IN (${host}, ${rooted})`;
}

export const customDomainManager = {
  async checkDomain(domain: string, excludePageId?: string) {
    const host = getRoutablePageDomain(domain);
    if (!host || !isValidCustomDomain(domain)) return false;

    const filter = domainFilter(host);
    const exclude = excludePageId
      ? Prisma.sql`AND "id" <> ${excludePageId}`
      : Prisma.empty;
    const rows = await prisma.$queryRaw<unknown[]>`
      SELECT 1 FROM "MonitorStatusPage" WHERE ${filter} ${exclude}
      UNION ALL
      SELECT 1 FROM "Page" WHERE ${filter} ${exclude}
      LIMIT 1
    `;
    return rows.length === 0;
  },

  async findPageDomain(host: string): Promise<DomainPage | null> {
    // Read the binding and its content together. Another instance may have
    // reassigned the domain or reused its old slug since the last request.
    const filter = domainFilter(host);
    const matches = await prisma.$queryRaw<DomainPage[]>`
      WITH bindings AS (
        SELECT 'status' AS type, "slug", NULL AS payload
        FROM "MonitorStatusPage" WHERE ${filter}
        UNION ALL
        SELECT 'static', NULL, "payload"
        FROM "Page" WHERE "type" = 'static' AND ${filter}
        LIMIT 2
      )
      SELECT type, slug,
        CASE WHEN type = 'static' THEN COALESCE(payload->>'html', '') END AS html
      FROM bindings WHERE (SELECT count(*) FROM bindings) = 1
    `;
    // Conflicting historical records cannot establish a unique owner.
    return matches.length === 1 ? matches[0] : null;
  },
};
