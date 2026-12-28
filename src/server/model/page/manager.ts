import { Prisma } from '@prisma/client';
import { prisma } from '../_client.js';
import { getRoutablePageDomain, isValidCustomDomain } from './domain.js';

type DomainPage =
  | { type: 'status'; slug: string }
  | { type: 'static'; html: string };

function domainFilter(host: string) {
  // Older bindings may contain mixed case, whitespace or a DNS root dot.
  const rooted = `${host}.`;
  return Prisma.sql`lower(btrim("domain")) IN (${host}, ${rooted})`;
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
      SELECT 'status' AS type, "slug", NULL AS html
      FROM "MonitorStatusPage" WHERE ${filter}
      UNION ALL
      SELECT 'static', NULL, COALESCE("payload"->>'html', '')
      FROM "Page" WHERE "type" = 'static' AND ${filter}
      LIMIT 2
    `;
    // Conflicting historical records cannot establish a unique owner.
    return matches.length === 1 ? matches[0] : null;
  },
};
