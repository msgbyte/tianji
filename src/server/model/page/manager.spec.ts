import { PrismaClient, type Prisma } from '@prisma/client';
import { expect, test, vi } from 'vitest';
import { customDomainManager } from './manager.js';

let transaction: Prisma.TransactionClient;
vi.mock('../_client.js', () => ({
  get prisma() {
    return transaction;
  },
}));

const localDatabase =
  process.env.DATABASE_URL &&
  ['localhost', '127.0.0.1', '[::1]'].includes(
    new URL(process.env.DATABASE_URL).hostname
  );

test.skipIf(!localDatabase)(
  'PostgreSQL resolves and reserves the same legacy domains across page types',
  async () => {
    const client = new PrismaClient();
    try {
      await client.$transaction(async (tx) => {
        transaction = tx;
        // Shadow both tables on this connection without touching saved pages.
        await tx.$executeRaw`
          CREATE TEMP TABLE "MonitorStatusPage" (id text, slug text, domain text)
          ON COMMIT DROP
        `;
        await tx.$executeRaw`
          CREATE TEMP TABLE "Page" (id text, type text, domain text, payload jsonb)
          ON COMMIT DROP
        `;
        await tx.$executeRaw`
          INSERT INTO "MonitorStatusPage" VALUES
            ('a', 'health', ${' \tStatus.Example.com.\r\n'}),
            ('b', 'bad', ${'\tBroken.Example.com..\n'})
        `;
        await tx.$executeRaw`
          INSERT INTO "Page" VALUES
            ('c', 'static', ${'\ufeff\u2003Docs.Example.com\u2028\u00a0'}, '{"html":"Docs"}')
        `;

        const { checkDomain, findPageDomain } = customDomainManager;
        expect(await checkDomain('status.example.com')).toBe(false);
        expect(await checkDomain('docs.example.com')).toBe(false);
        expect(await checkDomain('broken.example.com')).toBe(true);
        expect(await findPageDomain('status.example.com')).toMatchObject({
          type: 'status',
          slug: 'health',
        });
        expect(await findPageDomain('docs.example.com')).toMatchObject({
          type: 'static',
          html: 'Docs',
        });
        expect(await findPageDomain('broken.example.com')).toBeNull();

        await tx.$executeRaw`
          INSERT INTO "Page" VALUES
            ('d', 'static', 'status.example.com', '{"html":"Different owner"}')
        `;
        expect(await checkDomain('status.example.com', 'd')).toBe(false);
        expect(await findPageDomain('status.example.com')).toBeNull();
      });
    } finally {
      await client.$disconnect();
    }
  }
);
