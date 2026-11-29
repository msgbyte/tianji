import { randomUUID } from 'node:crypto';
import { parseArgs } from 'node:util';
import { faker } from '@faker-js/faker';
import { createId } from '@paralleldrive/cuid2';
import type { PrismaClient } from '@prisma/client';
import { DATA_TYPE, EVENT_TYPE } from '../../utils/const.js';

export function parseSeedArgs(args: string[]) {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      'workspace-id': { type: 'string' },
      'website-id': { type: 'string' },
      count: { type: 'string', default: '200' },
      days: { type: 'string', default: '1' },
      'dry-run': { type: 'boolean', default: false },
      help: { type: 'boolean', short: 'h', default: false },
    },
  });
  const target = positionals[0] ?? 'all';
  if (
    positionals.length > 1 ||
    !['all', 'application', 'website'].includes(target)
  ) {
    throw new Error('Choose one target: all, application, or website.');
  }
  const workspaceId = values['workspace-id'] ?? '';
  const websiteId = values['website-id'];
  if (
    websiteId !== undefined &&
    (target !== 'website' || !/^[\w-]{1,30}$/.test(websiteId))
  ) {
    throw new Error(
      '--website-id requires the website target and a valid ID (1–30 characters).'
    );
  }
  if (!values.help && !/^[\w-]{1,30}$/.test(workspaceId)) {
    throw new Error(
      '--workspace-id must be an existing workspace ID (1–30 characters).'
    );
  }
  const count = Number(values.count);
  const days = Number(values.days);
  for (const [name, value, raw, max] of [
    ['count', count, values.count, 5000],
    ['days', days, values.days, 365],
  ] as const) {
    if (
      !/^\d+$/.test(raw!) ||
      !Number.isInteger(value) ||
      value < 1 ||
      value > max
    ) {
      throw new Error(`--${name} must be an integer between 1 and ${max}.`);
    }
  }
  return {
    target,
    workspaceId,
    websiteId,
    count,
    days,
    dryRun: values['dry-run'],
    help: values.help,
  };
}

const locations = [
  {
    country: 'US',
    subdivision1: 'CA',
    city: 'San Francisco',
    latitude: 37.77,
    longitude: -122.42,
  },
  {
    country: 'ES',
    subdivision1: 'MD',
    city: 'Madrid',
    latitude: 40.42,
    longitude: -3.7,
  },
  {
    country: 'DE',
    subdivision1: 'BE',
    city: 'Berlin',
    latitude: 52.52,
    longitude: 13.41,
  },
  {
    country: 'JP',
    subdivision1: '13',
    city: 'Tokyo',
    latitude: 35.68,
    longitude: 139.69,
  },
];
const devices = [
  {
    os: 'iOS',
    osVersion: '18.0',
    browser: 'safari',
    device: 'mobile',
    screen: '390x844',
  },
  {
    os: 'Android OS',
    osVersion: '15',
    browser: 'chrome',
    device: 'mobile',
    screen: '412x915',
  },
  {
    os: 'Mac OS',
    osVersion: '15.0',
    browser: 'chrome',
    device: 'desktop',
    screen: '1440x900',
  },
  {
    os: 'Windows 10',
    osVersion: '10.0',
    browser: 'edge',
    device: 'desktop',
    screen: '1920x1080',
  },
];
const pages = [
  { path: '/', title: 'Home' },
  { path: '/pricing', title: 'Pricing' },
  { path: '/docs', title: 'Documentation' },
  { path: '/dashboard', title: 'Dashboard' },
  { path: '/settings', title: 'Settings' },
];

export function generateVisitors(
  count: number,
  days: number,
  offset = 0,
  now = new Date()
) {
  return Array.from({ length: count }, (_, index) => {
    const number = offset + index + 1;
    // Keep one realtime visitor; scatter the rest independently across the window.
    const end =
      now.getTime() -
      (number === 1
        ? 0
        : faker.number.int({ min: 1, max: days * 86400000 - 60000 }));
    const createdAt = new Date(end - 60000);
    const pageCount = faker.number.int({ min: 2, max: 6 });
    const events = Array.from({ length: pageCount + 1 }, (_, eventIndex) => ({
      id: createId(),
      page: faker.helpers.arrayElement(pages),
      eventType:
        eventIndex === pageCount ? EVENT_TYPE.customEvent : EVENT_TYPE.pageView,
      eventName:
        eventIndex === pageCount
          ? faker.helpers.arrayElement(['signup', 'purchase', 'export_report'])
          : null,
      createdAt: new Date(
        createdAt.getTime() + (eventIndex / pageCount) * 60000
      ),
    }));
    return {
      id: randomUUID(),
      createdAt,
      ip: `192.0.2.${((number - 1) % 254) + 1}`,
      ...faker.helpers.arrayElement(locations),
      ...faker.helpers.arrayElement(devices),
      language: faker.helpers.arrayElement(['en-US', 'es-ES']),
      version: faker.helpers.arrayElement(['1.0.0', '1.1.0', '1.2.0']),
      profile: {
        id: `demo-user-${number}`,
        name: faker.person.fullName(),
        email: `demo-user-${number}@example.com`,
        plan: faker.helpers.arrayElement(['free', 'pro', 'team']),
        company: faker.company.name(),
      },
      referrerDomain: faker.helpers.arrayElement([
        '',
        'search.example.com',
        'news.example.com',
      ]),
      events,
    };
  });
}

export async function seedDemo(
  prisma: PrismaClient,
  options: ReturnType<typeof parseSeedArgs>
) {
  const { workspaceId, target, count, days } = options;
  const now = new Date();
  const createdAt = new Date(now.getTime() - days * 86400000);
  const suffix = `${now.toISOString()} ${createId().slice(0, 6)}`;
  return prisma.$transaction(
    async (tx) => {
      await tx.workspace.findUniqueOrThrow({
        where: { id: workspaceId },
        select: { id: true },
      });
      const application =
        target !== 'website'
          ? await tx.application.create({
              data: { workspaceId, name: `Demo App ${suffix}`, createdAt },
            })
          : null;
      const website = options.websiteId
        ? await tx.website.findUniqueOrThrow({
            where: { id: options.websiteId, workspaceId, deletedAt: null },
          })
        : target !== 'application'
          ? await tx.website.create({
              data: {
                workspaceId,
                name: `Demo Website ${suffix}`,
                domain: 'demo.example.com',
                createdAt,
              },
            })
          : null;
      let eventCount = 0;
      // Bound each insert so even the largest supported run stays below PostgreSQL's parameter limit.
      for (let offset = 0; offset < count; offset += 100) {
        const visitors = generateVisitors(
          Math.min(100, count - offset),
          days,
          offset,
          now
        );
        const sessions = visitors.map(
          ({
            id,
            createdAt,
            ip,
            country,
            subdivision1,
            city,
            latitude,
            longitude,
            os,
            osVersion,
            language,
          }) => ({
            id,
            createdAt,
            ip,
            country,
            subdivision1,
            city,
            latitude,
            longitude,
            os,
            osVersion,
            language,
          })
        );
        const profiles = visitors.flatMap((visitor) =>
          Object.entries(visitor.profile).map(([key, stringValue]) => ({
            sessionId: visitor.id,
            key,
            stringValue,
            dataType: DATA_TYPE.string,
            createdAt: visitor.createdAt,
          }))
        );
        const eventData = visitors.flatMap((visitor) =>
          visitor.events
            .filter((event) => event.eventType === EVENT_TYPE.customEvent)
            .map((event) => ({
              id: event.id,
              eventKey: 'plan',
              stringValue: visitor.profile.plan,
              dataType: DATA_TYPE.string,
              createdAt: event.createdAt,
            }))
        );
        eventCount += visitors.reduce(
          (total, visitor) => total + visitor.events.length,
          0
        );
        if (application) {
          const applicationId = application.id;
          await tx.applicationSession.createMany({
            data: sessions.map((session, index) => ({
              ...session,
              applicationId,
              version: visitors[index].version,
              sdkVersion: '1.0.0',
              updatedAt: visitors[index].events.at(-1)!.createdAt,
            })),
          });
          await tx.applicationSessionData.createMany({
            data: profiles.map((profile) => ({ ...profile, applicationId })),
          });
          await tx.applicationUser.createMany({
            data: visitors.map((visitor) => ({
              applicationId,
              userId: visitor.profile.id,
              properties: visitor.profile,
              createdAt: visitor.createdAt,
              updatedAt: visitor.events.at(-1)!.createdAt,
            })),
          });
          await tx.applicationEvent.createMany({
            data: visitors.flatMap((visitor) =>
              visitor.events.map((event) => ({
                id: event.id,
                applicationId,
                sessionId: visitor.id,
                eventType: event.eventType,
                eventName: event.eventName,
                screenName: event.page.title,
                createdAt: event.createdAt,
              }))
            ),
          });
          await tx.applicationEventData.createMany({
            data: eventData.map(({ id, ...data }) => ({
              ...data,
              applicationId,
              applicationEventId: id,
            })),
          });
        }
        if (website) {
          const websiteId = website.id;
          await tx.websiteSession.createMany({
            data: sessions.map((session, index) => ({
              ...session,
              websiteId,
              hostname: 'demo.example.com',
              browser: visitors[index].browser,
              device: visitors[index].device,
              screen: visitors[index].screen,
            })),
          });
          await tx.websiteSessionData.createMany({
            data: profiles.map((profile) => ({ ...profile, websiteId })),
          });
          await tx.websiteEvent.createMany({
            data: visitors.flatMap((visitor) =>
              visitor.events.map((event) => ({
                id: event.id,
                websiteId,
                sessionId: visitor.id,
                distinctId: visitor.id,
                eventType: event.eventType,
                eventName: event.eventName,
                urlPath: event.page.path,
                pageTitle: event.page.title,
                referrerDomain: visitor.referrerDomain,
                utmSource: visitor.referrerDomain ? 'demo-newsletter' : null,
                utmMedium: visitor.referrerDomain ? 'email' : null,
                createdAt: event.createdAt,
              }))
            ),
          });
          await tx.websiteEventData.createMany({
            data: eventData.map(({ id, ...data }) => ({
              ...data,
              websiteId,
              websiteEventId: id,
            })),
          });
        }
      }
      const result = {
        applicationId: application?.id ?? null,
        websiteId: website?.id ?? null,
        usersPerResource: count,
        eventsPerResource: eventCount,
      };
      await tx.workspaceAuditLog.create({
        data: {
          workspaceId,
          relatedId: workspaceId,
          relatedType: 'Workspace',
          content: JSON.stringify({
            actor: 'CLI (database operator)',
            action: 'demo.seed',
            mode: options.websiteId ? 'append' : 'create',
            target: workspaceId,
            days,
            ...result,
          }),
        },
      });
      return result;
    },
    { timeout: 120000 }
  );
}
