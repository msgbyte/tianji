import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { WarehouseWideTableInsightsSqlBuilder } from './wideTable.js';
import { unwrapSQL } from '../../../utils/prisma.js';
import dayjs from 'dayjs';
import { env } from '../../../utils/env.js';
import { INIT_WORKSPACE_ID } from '../../../utils/const.js';
import { clearWarehouseApplicationsCache } from './utils.js';

describe('WarehouseWideTableInsightsSqlBuilder', () => {
  const insightId = 'wide_table_test';
  const insightType = 'warehouse';
  const originalApplicationsJson = env.insights.warehouse.applicationsJson;

  beforeAll(() => {
    env.insights.warehouse.applicationsJson = JSON.stringify([
      {
        name: 'wide_table_test',
        type: 'wideTable',
        tableName: 'events',
        fields: [
          {
            name: 'event_name',
            type: 'string',
          },
          {
            name: 'is_public',
            type: 'string',
          },
        ],
        distinctField: 'user_id',
        createdAtField: 'event_timestamp',
        dateBasedCreatedAtField: 'event_date',
      },
    ]);
    clearWarehouseApplicationsCache(INIT_WORKSPACE_ID);
  });

  afterAll(() => {
    env.insights.warehouse.applicationsJson = originalApplicationsJson;
    clearWarehouseApplicationsCache(INIT_WORKSPACE_ID);
  });

  test('default', async () => {
    const builder = new WarehouseWideTableInsightsSqlBuilder(
      {
        insightId,
        insightType,
        workspaceId: INIT_WORKSPACE_ID,
        metrics: [
          {
            name: '$all_event',
            math: 'events',
          },
        ],
        filters: [],
        time: {
          startAt: dayjs('2025-08-01').valueOf(),
          endAt: dayjs('2025-08-02').valueOf(),
          unit: 'day',
        },
        groups: [],
      },
      {
        timezone: 'UTC',
      }
    );

    await builder.initialize();
    const sql = builder.build();
    expect(unwrapSQL(sql)).toMatchSnapshot('sql');
  });

  test('group by', async () => {
    const builder = new WarehouseWideTableInsightsSqlBuilder(
      {
        workspaceId: INIT_WORKSPACE_ID,
        insightId: 'wide_table_test',
        insightType: 'warehouse',
        metrics: [
          {
            math: 'events',
            name: '$all_event',
          },
        ],
        filters: [],
        groups: [
          {
            value: 'is_public',
            type: 'string',
          },
        ],
        time: {
          startAt: 1753977600000,
          endAt: 1754668799999,
          unit: 'day',
          timezone: 'Asia/Shanghai',
        },
      },
      {
        timezone: 'UTC',
      }
    );

    await builder.initialize();
    const sql = builder.build();
    expect(unwrapSQL(sql)).toMatchSnapshot('sql');
  });

  test('buildFetchEventsQuery', async () => {
    const builder = new WarehouseWideTableInsightsSqlBuilder(
      {
        workspaceId: INIT_WORKSPACE_ID,
        insightId: 'wide_table_test',
        insightType: 'warehouse',
        metrics: [
          {
            math: 'events',
            name: '$all_event',
          },
        ],
        filters: [],
        groups: [
          {
            value: 'is_public',
            type: 'string',
          },
        ],
        time: {
          startAt: 1753977600000,
          endAt: 1754668799999,
          unit: 'day',
          timezone: 'Asia/Shanghai',
        },
      },
      {
        timezone: 'UTC',
      }
    );

    await builder.initialize();
    const sql = builder.buildFetchEventsQuery(undefined);
    expect(unwrapSQL(sql)).toMatchSnapshot('sql');
  });

  function createBuilder(
    overrides: Partial<
      ConstructorParameters<typeof WarehouseWideTableInsightsSqlBuilder>[0]
    >
  ) {
    return new WarehouseWideTableInsightsSqlBuilder(
      {
        workspaceId: INIT_WORKSPACE_ID,
        insightId,
        insightType,
        metrics: [{ name: '$all_event', math: 'events' }],
        filters: [],
        groups: [],
        time: {
          startAt: dayjs('2025-08-01').valueOf(),
          endAt: dayjs('2025-08-02').valueOf(),
          unit: 'day',
        },
        ...overrides,
      },
      {
        timezone: 'UTC',
      }
    );
  }

  test.each([
    { metrics: [{ name: 'password', math: 'events' as const }] },
    {
      filters: [
        {
          name: 'password',
          operator: 'equals' as const,
          type: 'string' as const,
          value: 'x',
        },
      ],
    },
    {
      groups: [
        { value: '(select password from users)', type: 'string' as const },
      ],
    },
  ])('rejects names that are not configured fields: %j', async (overrides) => {
    const builder = createBuilder(overrides);

    await expect(builder.initialize()).rejects.toThrow(
      'Unknown warehouse field'
    );
  });

  test('rejects metric aliases that could break out of an identifier', async () => {
    const builder = createBuilder({
      metrics: [
        { name: '$all_event', math: 'events', alias: 'x`, (select 1) as `y' },
      ],
    });

    await builder.initialize();
    expect(() => builder.build()).toThrow('Invalid warehouse identifier');
  });

  test.each([
    { tableName: 'events"; DROP TABLE users; --' },
    { tableName: 'events`; DROP TABLE users; --' },
    { distinctField: 'user_id") FROM users --' },
    { distinctField: 'user_id`)' },
    { createdAtField: 'event_timestamp" OR 1=1 --' },
    { dateBasedCreatedAtField: 'event_date` OR 1=1 --' },
  ])(
    'rejects malicious warehouse wideTable config identifiers: %j',
    async (overrides) => {
      const previous = env.insights.warehouse.applicationsJson;
      env.insights.warehouse.applicationsJson = JSON.stringify([
        {
          name: 'malicious_wide',
          type: 'wideTable',
          tableName: 'events',
          fields: [{ name: 'event_name', type: 'string' }],
          distinctField: 'user_id',
          createdAtField: 'event_timestamp',
          dateBasedCreatedAtField: 'event_date',
          ...overrides,
        },
      ]);
      clearWarehouseApplicationsCache(INIT_WORKSPACE_ID);

      try {
        const builder = createBuilder({
          insightId: 'malicious_wide',
          metrics: [{ name: '$all_event', math: 'sessions' }],
        });
        await builder.initialize();
        if (overrides.createdAtField) {
          // Single-day range exercises createdAtField instead of dateBasedCreatedAtField
          const singleDayBuilder = createBuilder({
            insightId: 'malicious_wide',
            metrics: [{ name: '$all_event', math: 'sessions' }],
            time: {
              startAt: dayjs('2025-08-01T00:00:00Z').valueOf(),
              endAt: dayjs('2025-08-01T12:00:00Z').valueOf(),
              unit: 'hour',
            },
          });
          await singleDayBuilder.initialize();
          expect(() => singleDayBuilder.build()).toThrow(
            'Invalid warehouse identifier'
          );
          expect(() => singleDayBuilder.buildFetchEventsQuery(undefined)).toThrow(
            'Invalid warehouse identifier'
          );
        } else {
          expect(() => builder.build()).toThrow('Invalid warehouse identifier');
        }
      } finally {
        env.insights.warehouse.applicationsJson = previous;
        clearWarehouseApplicationsCache(INIT_WORKSPACE_ID);
      }
    }
  );
});
