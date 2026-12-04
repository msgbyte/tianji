import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { prisma } from '../../model/_client.js';
import { applicationRouter } from './application.js';

const mocks = vi.hoisted(() => ({
  getWorkspaceUser: vi.fn(),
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

const caller = applicationRouter.createCaller({
  token: 'test-token',
  timezone: 'utc',
  language: 'en',
  req: {} as any,
  origin: '',
});
const now = new Date('2026-11-08T12:00:00Z');
const startAt = new Date('2026-11-07T12:00:00Z');
const workspaceIds: string[] = [];
let workspaceId: string;

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(now);
  mocks.getWorkspaceUser.mockResolvedValue({ role: 'read' });
  const workspace = await prisma.workspace.create({
    data: { name: 'Application Overview Test' },
  });
  workspaceId = workspace.id;
  workspaceIds.push(workspaceId);
});

afterEach(async () => {
  vi.useRealTimers();
  await prisma.workspace.deleteMany({
    where: { id: { in: workspaceIds.splice(0) } },
  });
});

async function addSession(
  applicationId: string,
  eventDates: Date[],
  eventType = 1
) {
  await prisma.applicationSession.create({
    data: {
      id: randomUUID(),
      applicationId,
      createdAt: new Date('2026-11-01T00:00:00Z'),
      applicationEvent: {
        create: eventDates.map((createdAt) => ({
          applicationId,
          createdAt,
          eventType,
        })),
      },
    },
  });
}

describe('applicationRouter.allOverview', () => {
  test('counts distinct sessions with events in the rolling 24-hour window', async () => {
    const application = await prisma.application.create({
      data: { workspaceId, name: 'Active Application' },
    });
    const otherApplication = await prisma.application.create({
      data: { workspaceId, name: 'Other Active Application' },
    });

    await addSession(application.id, [
      new Date('2026-11-07T13:00:00Z'),
      new Date('2026-11-08T11:00:00Z'),
      now,
    ]);
    await addSession(application.id, [startAt]);
    await addSession(application.id, [now]);
    await addSession(application.id, [new Date(startAt.getTime() - 1)]);
    await addSession(application.id, [new Date(now.getTime() + 1)]);
    await addSession(application.id, []);
    await addSession(otherApplication.id, [now]);

    expect(await caller.allOverview({ workspaceId })).toEqual({
      [application.id]: 3,
      [otherApplication.id]: 1,
    });
  });

  test('excludes other workspaces and deleted applications', async () => {
    const foreignWorkspace = await prisma.workspace.create({
      data: { name: 'Foreign Application Overview Test' },
    });
    workspaceIds.push(foreignWorkspace.id);
    const foreignApplication = await prisma.application.create({
      data: { workspaceId: foreignWorkspace.id, name: 'Foreign Application' },
    });
    const deletedApplication = await prisma.application.create({
      data: { workspaceId, name: 'Deleted Application', deletedAt: now },
    });
    await addSession(foreignApplication.id, [now]);
    await addSession(deletedApplication.id, [now]);

    expect(await caller.allOverview({ workspaceId })).toEqual({});
  });

  test('returns an empty overview when applications have no recent events', async () => {
    expect(await caller.allOverview({ workspaceId })).toEqual({});

    const application = await prisma.application.create({
      data: { workspaceId, name: 'Inactive Application' },
    });
    await addSession(application.id, [new Date(startAt.getTime() - 1)]);

    expect(await caller.allOverview({ workspaceId })).toEqual({});
  });

  test('rejects users who do not belong to the workspace', async () => {
    mocks.getWorkspaceUser.mockResolvedValueOnce(null);

    await expect(caller.allOverview({ workspaceId })).rejects.toMatchObject({
      code: 'FORBIDDEN',
    });
  });
});

describe('applicationRouter.retention', () => {
  const range = {
    startAt: Date.parse('2026-07-01T00:00:00Z'),
    endAt: Date.parse('2026-07-02T23:59:59.999Z'),
    timezone: 'UTC',
  };

  test('counts first-event cohorts and distinct returners through D30 beyond the cohort range', async () => {
    const application = await prisma.application.create({
      data: { workspaceId, name: 'Retention Application' },
    });
    const otherApplication = await prisma.application.create({
      data: { workspaceId, name: 'Other Retention Application' },
    });
    await addSession(application.id, [
      new Date('2026-07-01T00:00:00Z'),
      new Date('2026-07-01T12:00:00Z'),
      new Date('2026-07-02T10:00:00Z'),
      new Date('2026-07-02T20:00:00Z'),
      new Date('2026-07-31T23:59:59Z'),
      new Date('2026-08-01T00:00:00Z'),
    ]);
    await addSession(application.id, [new Date('2026-07-01T11:00:00Z')]);
    await addSession(
      application.id,
      [
        new Date('2026-07-02T23:59:59.999Z'),
        new Date('2026-07-03T12:00:00Z'),
        new Date('2026-08-01T23:59:59Z'),
      ],
      2
    );
    // A returning visitor must not become a new cohort in the selected range.
    await addSession(
      application.id,
      [new Date('2026-06-30T23:59:59.999Z'), new Date('2026-07-01T12:00:00Z')],
      2
    );
    await addSession(application.id, [new Date('2026-07-03T00:00:00Z')]);
    await addSession(application.id, []);
    await addSession(otherApplication.id, [new Date('2026-07-01T12:00:00Z')]);

    expect(
      await caller.retention({
        workspaceId,
        applicationId: application.id,
        ...range,
      })
    ).toEqual([
      {
        date: '2026-07-02',
        cohortSize: 1,
        retention: [1, 1, ...Array(28).fill(0), 1],
      },
      {
        date: '2026-07-01',
        cohortSize: 2,
        retention: [2, 1, ...Array(28).fill(0), 1],
      },
    ]);
  });

  test('uses the requested timezone for cohort and return days', async () => {
    const application = await prisma.application.create({
      data: { workspaceId, name: 'Timezone Retention Application' },
    });
    await addSession(application.id, [
      new Date('2026-07-01T23:30:00Z'),
      new Date('2026-07-02T00:30:00Z'),
      new Date('2026-07-02T23:30:00Z'),
    ]);

    const [cohort] = await caller.retention({
      workspaceId,
      applicationId: application.id,
      ...range,
      timezone: 'America/Los_Angeles',
    });
    expect(cohort).toEqual({
      date: '2026-07-01',
      cohortSize: 1,
      retention: [1, 1, ...Array(29).fill(0)],
    });

    const [easternCohort] = await caller.retention({
      workspaceId,
      applicationId: application.id,
      ...range,
      timezone: 'Asia/Tokyo',
    });
    expect(easternCohort.date).toBe('2026-07-02');
    expect(easternCohort.retention).toEqual(cohort.retention);
  });

  test('leaves incomplete return days null instead of reporting zero', async () => {
    const application = await prisma.application.create({
      data: { workspaceId, name: 'Recent Retention Application' },
    });
    // PostgreSQL determines day completeness using its own clock.
    const [{ today }] = await prisma.$queryRaw<{ today: Date }[]>`
      select date_trunc('day', current_timestamp at time zone 'UTC') at time zone 'UTC' as today
    `;
    const day = 24 * 60 * 60 * 1000;
    const yesterday = new Date(today.getTime() - day);
    const twoDaysAgo = new Date(today.getTime() - 2 * day);
    await addSession(application.id, [twoDaysAgo, yesterday, today]);
    await addSession(application.id, [yesterday, today]);

    const cohorts = await caller.retention({
      workspaceId,
      applicationId: application.id,
      startAt: twoDaysAgo.getTime(),
      endAt: today.getTime() - 1,
      timezone: 'UTC',
    });
    expect(cohorts).toEqual([
      {
        date: yesterday.toISOString().slice(0, 10),
        cohortSize: 1,
        retention: [1, ...Array(30).fill(null)],
      },
      {
        date: twoDaysAgo.toISOString().slice(0, 10),
        cohortSize: 1,
        retention: [1, 1, ...Array(29).fill(null)],
      },
    ]);
  });

  test('returns an empty list when no new visitors arrive in the range', async () => {
    const application = await prisma.application.create({
      data: { workspaceId, name: 'Empty Retention Application' },
    });
    expect(
      await caller.retention({
        workspaceId,
        applicationId: application.id,
        ...range,
      })
    ).toEqual([]);
  });

  test('rejects missing, deleted and foreign applications and non-members', async () => {
    const foreignWorkspace = await prisma.workspace.create({
      data: { name: 'Foreign Retention Workspace' },
    });
    workspaceIds.push(foreignWorkspace.id);
    const foreignApplication = await prisma.application.create({
      data: { workspaceId: foreignWorkspace.id, name: 'Foreign Application' },
    });
    const deletedApplication = await prisma.application.create({
      data: { workspaceId, name: 'Deleted Application', deletedAt: now },
    });

    for (const applicationId of [
      'missing-application',
      foreignApplication.id,
      deletedApplication.id,
    ]) {
      await expect(
        caller.retention({ workspaceId, applicationId, ...range })
      ).rejects.toMatchObject({ code: 'NOT_FOUND' });
    }

    mocks.getWorkspaceUser.mockResolvedValueOnce(null);
    await expect(
      caller.retention({
        workspaceId,
        applicationId: foreignApplication.id,
        ...range,
      })
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });
});

test('groups OS versions by both system and version, including legacy sessions', async () => {
  const application = await prisma.application.create({
    data: { workspaceId, name: 'OS Versions' },
  });
  await prisma.applicationSession.createMany({
    data: [
      { os: 'Android', osVersion: '14' },
      { os: 'Android', osVersion: '14' },
      { os: 'iOS', osVersion: '14' },
      { os: 'Android', osVersion: null },
    ].map((device) => ({
      ...device,
      id: randomUUID(),
      applicationId: application.id,
      updatedAt: now,
    })),
  });

  const result = await caller.sessionStats({
    workspaceId,
    applicationId: application.id,
    startAt: startAt.getTime(),
    endAt: now.getTime(),
    groupBy: 'osVersion',
  });
  expect(result).toHaveLength(3);
  expect(result[0]).toEqual({ name: 'Android 14', count: 2 });
  expect(result).toEqual(
    expect.arrayContaining([
      { name: 'iOS 14', count: 1 },
      { name: 'Android (Unknown)', count: 1 },
    ])
  );
});

describe('applicationRouter.visitorMapHud and geoStats', () => {
  test('syncs geo clusters, recent sessions, screens, versions, and OS shares by range', async () => {
    const application = await prisma.application.create({
      data: { workspaceId, name: 'Tianji Mobile' },
    });

    const liveAt = new Date(now.getTime() - 2 * 60 * 1000);
    const dayAt = new Date(now.getTime() - 8 * 60 * 60 * 1000);
    const weekAt = new Date(now.getTime() - 4 * 24 * 60 * 60 * 1000);

    const madridSession = randomUUID();
    const mexicoSession = randomUUID();
    const limaSession = randomUUID();

    await prisma.applicationSession.createMany({
      data: [
        {
          id: madridSession,
          applicationId: application.id,
          os: 'iOS',
          osVersion: '18.2',
          version: '2.4.1',
          sdkVersion: '1.3.0',
          language: 'es-ES',
          ip: '88.14.92.11',
          country: 'ES',
          subdivision1: 'Madrid',
          city: 'Madrid',
          latitude: 40.4168,
          longitude: -3.7038,
          accuracyRadius: 12,
          createdAt: liveAt,
          updatedAt: liveAt,
        },
        {
          id: mexicoSession,
          applicationId: application.id,
          os: 'Android',
          osVersion: '15',
          version: '2.4.1',
          sdkVersion: '1.3.0',
          language: 'es-MX',
          ip: '189.203.10.5',
          country: 'MX',
          subdivision1: 'CDMX',
          city: 'Ciudad de Mexico',
          latitude: 19.4326,
          longitude: -99.1332,
          accuracyRadius: 18,
          createdAt: dayAt,
          updatedAt: dayAt,
        },
        {
          id: limaSession,
          applicationId: application.id,
          os: 'iOS',
          osVersion: '17.6',
          version: '2.3.0',
          sdkVersion: '1.2.4',
          language: 'es-PE',
          ip: '190.42.88.1',
          country: 'PE',
          subdivision1: 'Lima',
          city: 'Lima',
          latitude: -12.0464,
          longitude: -77.0428,
          accuracyRadius: 25,
          createdAt: weekAt,
          updatedAt: weekAt,
        },
      ],
    });

    await prisma.applicationEvent.createMany({
      data: [
        {
          applicationId: application.id,
          sessionId: madridSession,
          eventType: 1,
          screenName: 'PantallaInicio',
          eventName: 'screen_view',
          createdAt: liveAt,
        },
        {
          applicationId: application.id,
          sessionId: mexicoSession,
          eventType: 1,
          screenName: 'PantallaInicio',
          eventName: 'screen_view',
          createdAt: dayAt,
        },
        {
          applicationId: application.id,
          sessionId: limaSession,
          eventType: 2,
          screenName: 'AjustesCuenta',
          eventName: 'profile_open',
          createdAt: weekAt,
        },
      ],
    });

    const liveHud = await caller.visitorMapHud({
      workspaceId,
      applicationId: application.id,
      range: 'live',
      timezone: 'UTC',
    });

    expect(liveHud.kind).toBe('application');
    expect(liveHud.title).toBe('Tianji Mobile');
    expect(liveHud.summary.online).toBe(1);
    expect(liveHud.summary.visitors).toBe(1);
    expect(liveHud.summary.events).toBe(1);
    expect(liveHud.summary.topVersion).toBe('2.4.1');
    expect(liveHud.summary.topVersionPercent).toBe(100);
    expect(liveHud.nodes).toHaveLength(1);
    expect(liveHud.nodes[0]).toMatchObject({
      country: 'ES',
      city: 'Madrid',
      version: '2.4.1',
      screenName: 'PantallaInicio',
    });
    expect(liveHud.recentSessions[0]?.nodeId).toBe(liveHud.nodes[0]?.id);
    expect(liveHud.rhythm).toHaveLength(30);

    const weekHud = await caller.visitorMapHud({
      workspaceId,
      applicationId: application.id,
      range: '7d',
      timezone: 'UTC',
    });

    expect(weekHud.nodes).toHaveLength(3);
    expect(weekHud.summary.visitors).toBe(3);
    expect(weekHud.summary.events).toBe(3);
    expect(weekHud.summary.countries).toBe(3);
    expect(weekHud.summary.topVersion).toBe('2.4.1');
    expect(weekHud.summary.topVersionPercent).toBe(67);
    expect(weekHud.summary.topOsShares).toEqual([
      { name: 'iOS', percent: 67 },
      { name: 'Android', percent: 33 },
    ]);
    expect(weekHud.breakdowns.secondary[0]).toMatchObject({
      key: 'PantallaInicio',
      count: 2,
    });
    expect(weekHud.breakdowns.tertiary[0]).toMatchObject({
      key: '2.4.1',
      count: 2,
    });

    const geoStats = await caller.geoStats({
      workspaceId,
      applicationId: application.id,
      startAt: startAt.getTime(),
      endAt: now.getTime(),
    });
    expect(geoStats).toHaveLength(2);
    expect(geoStats).toEqual(
      expect.arrayContaining([
        { latitude: 40.4168, longitude: -3.7038, count: 1 },
        { latitude: 19.4326, longitude: -99.1332, count: 1 },
      ])
    );
  });

  test('calculates topOsShares against all active sessions rather than only the top 3 OSes', async () => {
    const application = await prisma.application.create({
      data: { workspaceId, name: 'Multi OS Mobile' },
    });

    const recentAt = new Date(now.getTime() - 60 * 1000);
    const osList = [
      'iOS',
      'iOS',
      'iOS',
      'iOS',
      'Android',
      'Android',
      'Android',
      'macOS',
      'Windows',
      'Linux',
    ];

    const sessionIds = osList.map(() => randomUUID());
    await prisma.applicationSession.createMany({
      data: osList.map((os, index) => ({
        id: sessionIds[index]!,
        applicationId: application.id,
        os,
        country: 'ES',
        city: 'Madrid',
        latitude: 40.4168,
        longitude: -3.7038,
        createdAt: recentAt,
        updatedAt: recentAt,
      })),
    });

    await prisma.applicationEvent.createMany({
      data: sessionIds.map((sessionId) => ({
        applicationId: application.id,
        sessionId,
        eventType: 1,
        screenName: 'Inicio',
        createdAt: recentAt,
      })),
    });

    const hud = await caller.visitorMapHud({
      workspaceId,
      applicationId: application.id,
      range: 'live',
      timezone: 'UTC',
    });

    expect(hud.summary.topOsShares).toHaveLength(3);
    expect(hud.summary.topOsShares.slice(0, 2)).toEqual([
      { name: 'iOS', percent: 40 },
      { name: 'Android', percent: 30 },
    ]);
    expect(['Linux', 'macOS', 'Windows']).toContain(
      hud.summary.topOsShares[2]?.name
    );
    expect(hud.summary.topOsShares[2]?.percent).toBe(10);
  });

  test('picks the latest active session sample per cluster and includes returning or eventless sessions', async () => {
    const application = await prisma.application.create({
      data: { workspaceId, name: 'Cluster Sample App' },
    });

    const tenDaysAgo = new Date(now.getTime() - 10 * 24 * 60 * 60 * 1000);
    const twoDaysAgo = new Date(now.getTime() - 2 * 24 * 60 * 60 * 1000);
    const oneDayAgo = new Date(now.getTime() - 24 * 60 * 60 * 1000);
    const recentAt = new Date(now.getTime() - 90 * 1000);

    const returningSessionId = randomUUID();
    const newerClusterSessionId = randomUUID();
    const eventlessSessionId = randomUUID();

    await prisma.applicationSession.createMany({
      data: [
        {
          id: returningSessionId,
          applicationId: application.id,
          os: 'iOS',
          osVersion: '18.2',
          version: '3.2.0',
          sdkVersion: '1.6.0',
          country: 'ES',
          city: 'Madrid',
          latitude: 40.4168,
          longitude: -3.7038,
          createdAt: tenDaysAgo,
          updatedAt: tenDaysAgo,
        },
        {
          id: newerClusterSessionId,
          applicationId: application.id,
          os: 'Android',
          osVersion: '15',
          version: '3.1.0',
          sdkVersion: '1.5.0',
          country: 'ES',
          city: 'Madrid',
          latitude: 40.4169,
          longitude: -3.7039,
          createdAt: twoDaysAgo,
          updatedAt: twoDaysAgo,
        },
        {
          id: eventlessSessionId,
          applicationId: application.id,
          os: 'Linux',
          version: '3.2.0',
          sdkVersion: '1.6.0',
          country: 'MX',
          city: 'Monterrey',
          latitude: 25.6866,
          longitude: -100.3161,
          createdAt: oneDayAgo,
          updatedAt: oneDayAgo,
        },
      ],
    });

    await prisma.applicationEvent.createMany({
      data: [
        {
          applicationId: application.id,
          sessionId: returningSessionId,
          eventType: 1,
          screenName: 'PantallaVuelta',
          eventName: 'screen_view',
          createdAt: recentAt,
        },
        {
          applicationId: application.id,
          sessionId: newerClusterSessionId,
          eventType: 1,
          screenName: 'PantallaAnterior',
          eventName: 'screen_view',
          createdAt: twoDaysAgo,
        },
      ],
    });

    const weekHud = await caller.visitorMapHud({
      workspaceId,
      applicationId: application.id,
      range: '7d',
      timezone: 'UTC',
    });

    expect(weekHud.nodes).toHaveLength(2);
    expect(weekHud.nodes[0]).toMatchObject({
      country: 'ES',
      city: 'Madrid',
      count: 2,
      online: 1,
      os: 'iOS',
      version: '3.2.0',
      sdkVersion: '1.6.0',
      screenName: 'PantallaVuelta',
      eventName: 'screen_view',
    });
    expect(weekHud.nodes[1]).toMatchObject({
      country: 'MX',
      city: 'Monterrey',
      count: 1,
      online: 0,
      os: 'Linux',
      version: '3.2.0',
      screenName: null,
      eventName: null,
    });
    expect(weekHud.summary.visitors).toBe(3);
    expect(weekHud.summary.countries).toBe(2);
    expect(weekHud.summary.topVersion).toBe('3.2.0');
    expect(weekHud.summary.topVersionPercent).toBe(67);
    expect(weekHud.breakdowns.countries).toEqual([
      expect.objectContaining({ key: 'ES', count: 2 }),
      expect.objectContaining({ key: 'MX', count: 1 }),
    ]);
    expect(weekHud.breakdowns.tertiary).toEqual([
      expect.objectContaining({ key: '3.2.0', count: 2 }),
      expect.objectContaining({ key: '3.1.0', count: 1 }),
    ]);
  });

  test('rejects missing, deleted, and foreign applications', async () => {
    const foreignWorkspace = await prisma.workspace.create({
      data: { name: 'Foreign Visitor Map Workspace' },
    });
    workspaceIds.push(foreignWorkspace.id);
    const foreignApplication = await prisma.application.create({
      data: { workspaceId: foreignWorkspace.id, name: 'Foreign App' },
    });
    const deletedApplication = await prisma.application.create({
      data: { workspaceId, name: 'Deleted App', deletedAt: now },
    });

    for (const applicationId of [
      'missing-app',
      foreignApplication.id,
      deletedApplication.id,
    ]) {
      await expect(
        caller.visitorMapHud({ workspaceId, applicationId, range: 'live' })
      ).rejects.toMatchObject({ code: 'NOT_FOUND' });

      await expect(
        caller.geoStats({
          workspaceId,
          applicationId,
          startAt: startAt.getTime(),
          endAt: now.getTime(),
        })
      ).rejects.toMatchObject({ code: 'NOT_FOUND' });
    }
  });
});
