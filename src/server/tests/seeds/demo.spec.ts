import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import type { Prisma, PrismaClient } from '@prisma/client';
import { faker } from '@faker-js/faker';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { generateVisitors, parseSeedArgs, seedDemo } from './demo.js';

beforeEach(() => faker.seed(42));

describe('seed arguments', () => {
  it('requires an explicit workspace even for a preview', () => {
    expect(() => parseSeedArgs(['application', '--dry-run'])).toThrow(
      'workspace-id'
    );
    expect(parseSeedArgs(['--help']).help).toBe(true);
  });

  it('supports separate modules and defaults to both', () => {
    expect(parseSeedArgs(['--workspace-id', 'workspace-1'])).toMatchObject({
      target: 'all',
      workspaceId: 'workspace-1',
      count: 200,
      days: 1,
      dryRun: false,
    });
    expect(
      parseSeedArgs([
        'website',
        '--workspace-id=workspace-1',
        '--count=1',
        '--days=1',
        '--dry-run',
      ])
    ).toMatchObject({ target: 'website', count: 1, days: 1, dryRun: true });
  });

  it.each([
    ['unknown'],
    ['all', 'website'],
    ['--count=0'],
    ['--count=1.5'],
    ['--count=5001'],
    ['--count=NaN'],
    ['--days=-1'],
    ['--days=366'],
    ['--workspace-id= '],
    ['--unknown'],
    ['--website-id=existing-website'],
    ['application', '--website-id=existing-website'],
    ['website', '--website-id='],
    ['website', '--website-id=invalid id'],
  ])('rejects unsafe or ambiguous input: %j', (...args) => {
    expect(() =>
      parseSeedArgs(['--workspace-id=workspace-1', ...args])
    ).toThrow();
  });

  it('accepts an explicit website to append to', () => {
    expect(
      parseSeedArgs([
        'website',
        '--workspace-id=workspace-1',
        '--website-id=existing-website',
      ])
    ).toMatchObject({ target: 'website', websiteId: 'existing-website' });
  });
});

it.each([undefined, 'existing-website'])(
  'previews the target without a usable database connection: %s',
  (websiteId) => {
    const output = execFileSync(
      process.execPath,
      [
        '--import',
        'tsx',
        fileURLToPath(new URL('./index.ts', import.meta.url)),
        ...(websiteId ? ['website', `--website-id=${websiteId}`] : ['all']),
        '--workspace-id=preview-only',
        '--dry-run',
      ],
      {
        cwd: fileURLToPath(new URL('../../', import.meta.url)),
        env: { ...process.env, DATABASE_URL: 'invalid-connection' },
        encoding: 'utf8',
      }
    );
    expect(JSON.parse(output)).toMatchObject({
      dryRun: true,
      resources: websiteId ? ['website'] : ['application', 'website'],
      ...(websiteId ? { websiteId } : {}),
      usersPerResource: 200,
    });
  }
);

describe('demo persistence', () => {
  function database() {
    const tables = [
      'applicationUser',
      'applicationSession',
      'applicationSessionData',
      'applicationEvent',
      'applicationEventData',
      'websiteSession',
      'websiteSessionData',
      'websiteEvent',
      'websiteEventData',
    ] as const;
    const tx = {
      workspace: {
        findUniqueOrThrow: vi.fn().mockResolvedValue({ id: 'workspace-1' }),
      },
      application: { create: vi.fn().mockResolvedValue({ id: 'demo-app' }) },
      website: {
        create: vi.fn().mockResolvedValue({ id: 'demo-website' }),
        findUniqueOrThrow: vi
          .fn()
          .mockResolvedValue({ id: 'existing-website' }),
      },
      workspaceAuditLog: { create: vi.fn().mockResolvedValue({}) },
      ...Object.fromEntries(
        tables.map((table) => [
          table,
          { createMany: vi.fn().mockResolvedValue({ count: 0 }) },
        ])
      ),
    } as unknown as Prisma.TransactionClient;
    const prisma = {
      $transaction: vi.fn(
        async (
          callback: (client: Prisma.TransactionClient) => Promise<unknown>
        ) => callback(tx)
      ),
    } as unknown as PrismaClient;
    return { tx, prisma };
  }

  it('links batched records to their resource, session, and event and awaits the audit write', async () => {
    const { tx, prisma } = database();
    let finishAudit!: () => void;
    const auditWrite = new Promise<void>((resolve) => {
      finishAudit = resolve;
    });
    vi.mocked(tx.workspaceAuditLog.create).mockReturnValue(
      auditWrite as unknown as ReturnType<typeof tx.workspaceAuditLog.create>
    );
    let completed = false;
    const pending = seedDemo(
      prisma,
      parseSeedArgs(['--workspace-id=workspace-1', '--count=101'])
    ).then((result) => {
      completed = true;
      return result;
    });
    await vi.waitFor(() =>
      expect(tx.workspaceAuditLog.create).toHaveBeenCalled()
    );
    expect(completed).toBe(false);
    for (const prefix of ['application', 'website'] as const) {
      const resourceKey = `${prefix}Id`;
      const resourceId = prefix === 'application' ? 'demo-app' : 'demo-website';
      const batches = vi.mocked(tx[`${prefix}Session`].createMany).mock.calls;
      expect(batches.map(([args]) => (args!.data as unknown[]).length)).toEqual(
        [100, 1]
      );
      const rows = (
        table:
          | `${typeof prefix}Session`
          | `${typeof prefix}Event`
          | `${typeof prefix}SessionData`
          | `${typeof prefix}EventData`
      ) =>
        vi
          .mocked((tx[table] as typeof tx.applicationSession).createMany)
          .mock.calls.flatMap(
            ([args]) => args!.data as Record<string, unknown>[]
          );
      const sessions = rows(`${prefix}Session`);
      const events = rows(`${prefix}Event`);
      const timestamps = sessions.map((session) =>
        (session.createdAt as Date).getTime()
      );
      const windowStart = vi.mocked(tx.application.create).mock.calls[0][0].data
        .createdAt as Date;
      const windowEnd = windowStart.getTime() + 86400000;
      for (const timestamp of timestamps) {
        expect(timestamp).toBeGreaterThanOrEqual(windowStart.getTime());
        expect(timestamp).toBeLessThanOrEqual(windowEnd - 60000);
      }
      expect(
        timestamps.filter((timestamp) => timestamp === windowEnd - 60000)
      ).toHaveLength(1);
      if (prefix === 'application') {
        const users = vi
          .mocked(tx.applicationUser.createMany)
          .mock.calls.flatMap(
            ([args]) => args!.data as Prisma.ApplicationUserCreateManyInput[]
          );
        expect(users).toHaveLength(101);
        for (const [index, session] of sessions.entries()) {
          const properties = Object.fromEntries(
            rows('applicationSessionData')
              .filter((row) => row.sessionId === session.id)
              .map((row) => [row.key, row.stringValue])
          );
          expect(users[index]).toEqual({
            applicationId: 'demo-app',
            userId: properties.id,
            properties,
            createdAt: session.createdAt,
            updatedAt: session.updatedAt,
          });
        }
      }
      const sessionIds = new Set(sessions.map((row) => row.id));
      const eventIds = new Set(events.map((row) => row.id));
      expect(sessionIds.size).toBe(101);
      for (const row of [
        ...sessions,
        ...events,
        ...rows(`${prefix}SessionData`),
        ...rows(`${prefix}EventData`),
      ]) {
        expect(row[resourceKey]).toBe(resourceId);
        if (row.sessionId) expect(sessionIds.has(row.sessionId)).toBe(true);
        if (row[`${prefix}EventId`])
          expect(eventIds.has(row[`${prefix}EventId`])).toBe(true);
      }
    }
    const audit = vi.mocked(tx.workspaceAuditLog.create).mock.calls[0][0].data;
    expect(JSON.parse(audit.content)).toMatchObject({
      action: 'demo.seed',
      target: 'workspace-1',
      applicationId: 'demo-app',
      websiteId: 'demo-website',
      usersPerResource: 101,
    });
    finishAudit();
    expect(await pending).toMatchObject({
      applicationId: 'demo-app',
      websiteId: 'demo-website',
    });
  });

  it('propagates write failures to the transaction without reporting success', async () => {
    const { tx, prisma } = database();
    const failure = new Error('insert failed');
    vi.mocked(tx.applicationSession.createMany).mockRejectedValue(failure);
    await expect(
      seedDemo(
        prisma,
        parseSeedArgs(['application', '--workspace-id=workspace-1'])
      )
    ).rejects.toBe(failure);
    expect(tx.website.create).not.toHaveBeenCalled();
    expect(tx.workspaceAuditLog.create).not.toHaveBeenCalled();
  });

  it('appends sessions and events to the selected website without creating a resource', async () => {
    const { tx, prisma } = database();
    const result = await seedDemo(
      prisma,
      parseSeedArgs([
        'website',
        '--workspace-id=workspace-1',
        '--website-id=existing-website',
        '--count=2',
      ])
    );
    expect(tx.website.findUniqueOrThrow).toHaveBeenCalledWith({
      where: {
        id: 'existing-website',
        workspaceId: 'workspace-1',
        deletedAt: null,
      },
    });
    expect(tx.website.create).not.toHaveBeenCalled();
    expect(tx.application.create).not.toHaveBeenCalled();
    expect(result).toMatchObject({
      applicationId: null,
      websiteId: 'existing-website',
      usersPerResource: 2,
    });
    for (const table of [
      'websiteSession',
      'websiteSessionData',
      'websiteEvent',
      'websiteEventData',
    ] as const) {
      const rows = vi
        .mocked((tx[table] as typeof tx.websiteSession).createMany)
        .mock.calls.flatMap(([args]) => args!.data as { websiteId: string }[]);
      expect(rows.length).toBeGreaterThan(0);
      expect(rows.every((row) => row.websiteId === 'existing-website')).toBe(
        true
      );
    }
    const audit = vi.mocked(tx.workspaceAuditLog.create).mock.calls[0][0].data;
    expect(JSON.parse(audit.content)).toMatchObject({
      action: 'demo.seed',
      mode: 'append',
      websiteId: 'existing-website',
      usersPerResource: 2,
    });
  });

  it('rejects an unavailable website in the workspace before writing data', async () => {
    const { tx, prisma } = database();
    const failure = new Error('No active website in the workspace');
    vi.mocked(tx.website.findUniqueOrThrow).mockRejectedValue(failure);
    await expect(
      seedDemo(
        prisma,
        parseSeedArgs([
          'website',
          '--workspace-id=workspace-1',
          '--website-id=existing-website',
        ])
      )
    ).rejects.toBe(failure);
    expect(tx.website.create).not.toHaveBeenCalled();
    expect(tx.application.create).not.toHaveBeenCalled();
    expect(tx.websiteSession.createMany).not.toHaveBeenCalled();
    expect(tx.websiteEvent.createMany).not.toHaveBeenCalled();
    expect(tx.workspaceAuditLog.create).not.toHaveBeenCalled();
  });
});

describe('demo visitors', () => {
  const now = new Date('2026-11-12T12:00:00.000Z');

  it('scatters sessions throughout 24 hours with varying hourly traffic', () => {
    const visitors = generateVisitors(200, 1, 0, now);
    const start = now.getTime() - 86400000;
    const hourlyCounts = Array<number>(24).fill(0);
    for (const visitor of visitors) {
      const hour = Math.floor((visitor.createdAt.getTime() - start) / 3600000);
      hourlyCounts[hour]++;
    }
    expect(Math.min(...hourlyCounts)).toBeGreaterThan(0);
    expect(new Set(hourlyCounts).size).toBeGreaterThan(4);
    expect(
      visitors.filter(
        (visitor) =>
          visitor.events.at(-1)!.createdAt.getTime() === now.getTime()
      )
    ).toHaveLength(1);
    const timestamps = visitors
      .map((visitor) => visitor.createdAt.getTime())
      .sort((a, b) => a - b);
    const gaps = timestamps
      .slice(1)
      .map((timestamp, index) => timestamp - timestamps[index]);
    expect(Math.max(...gaps) - Math.min(...gaps)).toBeGreaterThan(60000);
  });

  it('keeps history and events inside the requested window with valid identities', () => {
    const visitors = generateVisitors(200, 30, 0, now);
    expect(visitors).toHaveLength(200);
    expect(new Set(visitors.map((visitor) => visitor.id)).size).toBe(200);
    expect(new Set(visitors.map((visitor) => visitor.profile.id)).size).toBe(
      200
    );
    for (const visitor of visitors) {
      expect(visitor.createdAt.getTime()).toBeGreaterThanOrEqual(
        Date.parse('2026-10-13T12:00:00.000Z')
      );
      expect(visitor.profile.email).toMatch(/@example\.com$/);
      expect(visitor.ip).toMatch(/^192\.0\.2\./);
      expect(visitor.events.some((event) => event.eventType === 1)).toBe(true);
      expect(visitor.events.some((event) => event.eventType === 2)).toBe(true);
      for (const event of visitor.events) {
        expect(event.id.length).toBeLessThanOrEqual(30);
        expect(event.createdAt.getTime()).toBeGreaterThanOrEqual(
          visitor.createdAt.getTime()
        );
        expect(event.createdAt.getTime()).toBeLessThanOrEqual(now.getTime());
      }
    }
    expect(
      visitors.some(
        (visitor) => visitor.createdAt.getTime() < now.getTime() - 86400000
      )
    ).toBe(true);
    expect(
      visitors.some((visitor) =>
        visitor.events.some(
          (event) => event.createdAt.getTime() >= now.getTime() - 300000
        )
      )
    ).toBe(true);
  });

  it('keeps identities distinct across batches and supports a single visitor', () => {
    const first = generateVisitors(1, 1, 0, now)[0];
    const next = generateVisitors(1, 1, 100, now)[0];
    expect(first.profile.id).not.toBe(next.profile.id);
    expect(first.events.at(-1)!.createdAt.getTime()).toBeLessThanOrEqual(
      now.getTime()
    );
  });
});
