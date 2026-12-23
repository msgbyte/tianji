/**
 * Custom Warehouse for Insights
 */

import { Prisma } from '@prisma/client';
import { InsightEvent, InsightsSqlBuilder } from '../shared.js';
import { insightsQuerySchema } from '../../../utils/schema.js';
import { z } from 'zod';
import dayjs from 'dayjs';
import { processGroupedTimeSeriesData } from '../utils.js';
import { FilterInfoType, FilterInfoValue } from '@tianji/shared';
import { compact, get } from 'lodash-es';
import {
  dateTypeSchema,
  getWarehouseApplications,
  getWarehouseConnection,
  MYSQL_DATE_FORMATS,
  quoteMysqlIdentifierText,
  quoteWarehouseIdentifier,
  quoteWarehouseIdentifierPath,
  quoteWarehouseIdentifierReference,
  WarehouseLongTableInsightsApplication,
} from './utils.js';

const { sql, raw } = Prisma;

export class WarehouseLongTableInsightsSqlBuilder extends InsightsSqlBuilder {
  private application?: WarehouseLongTableInsightsApplication;
  private initialized = false;

  async initialize(): Promise<void> {
    if (this.initialized) {
      return;
    }

    const name = this.query.insightId;
    const workspaceId = this.query.workspaceId;

    const applications = await getWarehouseApplications(workspaceId);
    const application = applications.find(
      (app) => app.name === name && app.type === 'longTable'
    ) as WarehouseLongTableInsightsApplication;

    if (!application) {
      throw new Error(`Application ${name} not found`);
    }

    this.application = application;
    this.initialized = true;
  }

  getApplication(): WarehouseLongTableInsightsApplication {
    if (!this.initialized || !this.application) {
      throw new Error(
        'WarehouseLongTableInsightsSqlBuilder must be initialized first'
      );
    }
    return this.application;
  }

  private enableDateBasedOptimizedEventTable() {
    const eventTable = this.getEventTable();
    const startAt = this.query.time.startAt;
    const endAt = this.query.time.endAt;

    return (
      !!eventTable.dateBasedCreatedAtField &&
      dayjs(endAt).diff(startAt, 'day') >= 1
    );
  }

  private getEventTable() {
    return this.getApplication().eventTable;
  }

  private getEventParametersTable() {
    return this.getApplication().eventParametersTable;
  }

  getTableName() {
    return this.getEventTable().name;
  }

  protected getCreateAtFieldName(): string {
    return this.getEventTable().createdAtField;
  }

  protected getDistinctFieldName(): string {
    return this.getEventTable().eventNameField;
  }

  protected override quoteIdentifier(identifier: string): Prisma.Sql {
    return quoteWarehouseIdentifier(identifier);
  }

  protected override quoteIdentifierPath(...parts: string[]): Prisma.Sql {
    return quoteWarehouseIdentifierPath(...parts);
  }

  private getValueField(type: FilterInfoType): Prisma.Sql {
    const eventParametersTable = this.getEventParametersTable();

    const valueColumn =
      type === 'number'
        ? (eventParametersTable.paramsValueNumberField ??
          eventParametersTable.paramsValueField)
        : type === 'string'
          ? (eventParametersTable.paramsValueStringField ??
            eventParametersTable.paramsValueField)
          : type === 'date'
            ? (eventParametersTable.paramsValueDateField ??
              eventParametersTable.paramsValueField)
            : eventParametersTable.paramsValueField;

    return quoteWarehouseIdentifierPath(eventParametersTable.name, valueColumn);
  }

  private buildFilterQueryOperator(
    type: FilterInfoType,
    operator: string,
    value: FilterInfoValue | null
  ) {
    const valueField = this.getValueField(type);

    return this.buildCommonFilterQueryOperator(
      type,
      operator,
      value,
      valueField
    );
  }

  protected buildWarehouseDateQuery(
    fieldSql: Prisma.Sql,
    unit: string,
    timezone: string,
    type: z.infer<typeof dateTypeSchema> = 'timestampMs'
  ): Prisma.Sql {
    // Check if unit exists in MYSQL_DATE_FORMATS before using it
    if (!(unit in MYSQL_DATE_FORMATS)) {
      throw new Error(`Invalid date unit: ${unit}`);
    }

    const format = MYSQL_DATE_FORMATS[unit as keyof typeof MYSQL_DATE_FORMATS];
    let timeExpression: Prisma.Sql;

    switch (type) {
      case 'timestamp':
        // Unix timestamp in seconds - convert to datetime first
        timeExpression = sql`FROM_UNIXTIME(${fieldSql})`;
        break;
      case 'timestampMs':
        // Unix timestamp in milliseconds - convert to seconds first, then to datetime
        timeExpression = sql`FROM_UNIXTIME(${fieldSql} / 1000)`;
        break;
      case 'date':
        // Date string format (YYYY-MM-DD) - convert to datetime
        timeExpression = sql`STR_TO_DATE(${fieldSql}, '%Y-%m-%d')`;
        break;
      case 'datetime':
        // Datetime string format (YYYY-MM-DD HH:MM:SS) - use directly
        timeExpression = sql`STR_TO_DATE(${fieldSql}, '%Y-%m-%d %H:%i:%s')`;
        break;
      default:
        // Default to timestampMs for backwards compatibility
        timeExpression = sql`FROM_UNIXTIME(${fieldSql} / 1000)`;
        break;
    }

    return sql`DATE_FORMAT(CONVERT_TZ(${timeExpression}, '+00:00', ${timezone}), '${raw(format)}')`;
  }

  protected getDateQuery(
    field: string,
    unit: string,
    timezone: string,
    type: z.infer<typeof dateTypeSchema> = 'timestampMs'
  ): Prisma.Sql {
    return this.buildWarehouseDateQuery(
      quoteWarehouseIdentifierReference(field),
      unit,
      timezone,
      type
    );
  }

  protected buildOptimizedDateRangeQuery(): Prisma.Sql {
    const { time } = this.query;
    const { startAt, endAt } = time;

    const eventTable = this.getEventTable();
    const enableDateBasedOptimizedEventTable =
      this.enableDateBasedOptimizedEventTable();
    const type = eventTable.createdAtFieldType;

    let startTime = String(dayjs(startAt).valueOf());
    let endTime = String(dayjs(endAt).valueOf());

    const field = quoteWarehouseIdentifierPath(
      eventTable.name,
      enableDateBasedOptimizedEventTable
        ? (eventTable.dateBasedCreatedAtField ?? eventTable.createdAtField)
        : eventTable.createdAtField
    );

    if (this.enableDateBasedOptimizedEventTable()) {
      // if enable date based optimized event table,
      // and the date range is more than 1 day,
      // we need to use the date based created at field
      startTime = String(dayjs(startAt).startOf('day').format('YYYY-MM-DD'));
      endTime = String(dayjs(endAt).endOf('day').format('YYYY-MM-DD'));
    } else {
      if (type === 'timestamp') {
        // Unix timestamp in seconds
        startTime = String(dayjs(startAt).unix());
        endTime = String(dayjs(endAt).unix());
      }
      if (type === 'date') {
        // Date string format (YYYY-MM-DD)
        startTime = dayjs(startAt).startOf('day').format('YYYY-MM-DD');
        endTime = dayjs(endAt).endOf('day').format('YYYY-MM-DD');
      }
      if (type === 'datetime') {
        // Datetime string format (YYYY-MM-DD HH:mm:ss)
        startTime = dayjs(startAt).utc().format('YYYY-MM-DD HH:mm:ss');
        endTime = dayjs(endAt).utc().format('YYYY-MM-DD HH:mm:ss');
      }
    }

    return sql`${field} BETWEEN ${startTime} AND ${endTime}`;
  }

  protected getOptimizedDateQuery(): Prisma.Sql {
    const { time } = this.query;
    const { unit, timezone = 'UTC' } = time;
    const eventTable = this.getEventTable();
    const enableDateBasedOptimizedEventTable =
      this.enableDateBasedOptimizedEventTable();
    const type = enableDateBasedOptimizedEventTable
      ? eventTable.dateBasedCreatedAtField
        ? 'date'
        : eventTable.createdAtFieldType
      : eventTable.createdAtFieldType;
    const field = quoteWarehouseIdentifierPath(
      eventTable.name,
      enableDateBasedOptimizedEventTable
        ? (eventTable.dateBasedCreatedAtField ?? eventTable.createdAtField)
        : eventTable.createdAtField
    );

    return this.buildWarehouseDateQuery(field, unit, timezone, type);
  }

  protected buildOptimizedDateQuerySql(): Prisma.Sql {
    const { time } = this.query;
    const { unit, timezone = 'UTC' } = time;
    const eventTable = this.getEventTable();

    if (
      this.enableDateBasedOptimizedEventTable() &&
      eventTable.dateBasedCreatedAtField
    ) {
      if (!(unit in MYSQL_DATE_FORMATS)) {
        throw new Error(`Invalid date unit: ${unit}`);
      }
      const field = quoteWarehouseIdentifierPath(
        eventTable.name,
        eventTable.dateBasedCreatedAtField
      );
      const format =
        MYSQL_DATE_FORMATS[unit as keyof typeof MYSQL_DATE_FORMATS];

      return sql`DATE_FORMAT(${field}, '${raw(format)}') date`;
    } else {
      return sql`${this.buildWarehouseDateQuery(
        quoteWarehouseIdentifierPath(eventTable.name, eventTable.createdAtField),
        unit,
        timezone,
        eventTable.createdAtFieldType
      )} date`;
    }
  }

  protected buildDateQuerySql(): Prisma.Sql {
    return this.buildOptimizedDateQuerySql();
  }

  buildSelectQueryArr() {
    const { metrics } = this.query;
    const eventTable = this.getEventTable();
    const eventNameField = quoteWarehouseIdentifierPath(
      eventTable.name,
      eventTable.eventNameField
    );

    return metrics.map((item) => {
      const alias = item.alias ?? item.name;

      if (item.math === 'events') {
        if (item.name === '$all_event') {
          return sql`count(1) as ${quoteWarehouseIdentifier(alias)}`;
        }

        return sql`sum(case WHEN ${eventNameField} = ${item.name} THEN 1 ELSE 0 END) as ${quoteWarehouseIdentifier(alias)}`;
      } else if (item.math === 'sessions') {
        const sessionIdField = eventTable.sessionIdField;
        if (!sessionIdField) {
          throw new Error(
            'sessions metric requires `sessionIdField` to be configured in warehouse application eventTable'
          );
        }
        const sessionIdRef = quoteWarehouseIdentifierPath(
          eventTable.name,
          sessionIdField
        );

        if (item.name === '$all_event') {
          return sql`count(distinct ${sessionIdRef}) as ${quoteWarehouseIdentifier(alias)}`;
        }

        return sql`count(distinct case WHEN ${eventNameField} = ${item.name} THEN ${sessionIdRef} ELSE null END) as ${quoteWarehouseIdentifier(alias)}`;
      }

      return null;
    });
  }

  buildGroupSelectQueryArr() {
    const { groups } = this.query;
    let groupSelectQueryArr: Prisma.Sql[] = [];
    if (groups.length > 0) {
      for (const g of groups) {
        if (!g.customGroups) {
          groupSelectQueryArr.push(
            sql`${this.getValueField(g.type)} as ${quoteWarehouseIdentifier(`%${g.value}`)}`
          );
        } else if (g.customGroups && g.customGroups.length > 0) {
          for (const cg of g.customGroups) {
            groupSelectQueryArr.push(
              sql`${this.buildFilterQueryOperator(
                g.type,
                cg.filterOperator,
                cg.filterValue
              )} as ${quoteWarehouseIdentifier(`%${g.value}|${cg.filterOperator}|${cg.filterValue}`)}`
            );
          }
        }
      }
    }
    return groupSelectQueryArr;
  }

  buildInnerJoinQuery() {
    const { filters, groups } = this.query;
    const eventTable = this.getEventTable();
    const eventParametersTable = this.getEventParametersTable();

    let innerJoinQuery = Prisma.empty;
    if (filters.length > 0 || groups.length > 0) {
      innerJoinQuery = sql`INNER JOIN ${quoteWarehouseIdentifier(eventParametersTable.name)} ON ${quoteWarehouseIdentifierPath(eventTable.name, eventTable.eventNameField)} = ${quoteWarehouseIdentifierPath(eventParametersTable.name, eventParametersTable.eventNameField)}`;

      if (filters.length > 0) {
        innerJoinQuery = sql`${innerJoinQuery} AND ${Prisma.join(
          filters.map((filter) =>
            this.buildFilterQueryOperator(
              filter.type,
              filter.operator,
              filter.value
            )
          ),
          ' AND '
        )}`;
      }

      if (groups.length > 0) {
        const paramsNameRef = quoteWarehouseIdentifierPath(
          eventParametersTable.name,
          eventParametersTable.paramsNameField
        );
        const groupConditions = groups.map(
          (g) => sql`${paramsNameRef} = ${g.value}`
        );
        innerJoinQuery = sql`${innerJoinQuery} AND ${Prisma.join(
          groupConditions,
          ' OR ',
          '(',
          ')'
        )}`;
      }
    }

    return innerJoinQuery;
  }

  buildWhereQueryArr() {
    const { metrics } = this.query;
    const eventTable = this.getEventTable();
    const eventNameField = quoteWarehouseIdentifierPath(
      eventTable.name,
      eventTable.eventNameField
    );

    const whereConditions = [
      // date
      this.buildOptimizedDateRangeQuery(),

      // event name
      Prisma.join(
        metrics.map((item) => {
          if (item.name === '$all_event') {
            return sql`1 = 1`;
          }

          return sql`${eventNameField} = ${item.name}`;
        }),
        ' OR ',
        '(',
        ')'
      ),
    ];

    return whereConditions;
  }

  async executeQuery(sql: Prisma.Sql): Promise<any[]> {
    const application = this.getApplication();
    if (!application.databaseUrl) {
      throw new Error('Database url is not set');
    }

    const connection = getWarehouseConnection(application.databaseUrl);

    if (connection.driver === 'postgresql') {
      throw new Error('PostgreSQL connection is not supported yet');
    }

    const [rows] = await connection.pool.query(
      sql.sql.replaceAll('"', '`'), // avoid mysql and pg sql syntax error about double quote
      sql.values
    );

    return rows as any[];
  }

  public buildFetchEventsQuery(cursor: string | undefined): Prisma.Sql {
    return super.buildFetchEventsQuery(cursor);
  }

  public async queryEvents(
    cursor: string | undefined
  ): Promise<InsightEvent[]> {
    const allEventsSql = this.buildFetchEventsQuery(cursor);
    const rows = await this.executeQuery(allEventsSql);

    const createdAtType =
      this.getEventTable().createdAtFieldType ?? 'timestampMs';

    function normalizeCreatedAt(val: any): Date {
      if (val == null) return new Date(0);
      if (createdAtType === 'timestamp') {
        const num = typeof val === 'string' ? Number(val) : val;
        return new Date(Number(num) * 1000);
      }
      if (createdAtType === 'timestampMs') {
        const num = typeof val === 'string' ? Number(val) : val;
        return new Date(Number(num));
      }
      // 'date' or 'datetime'
      return new Date(val);
    }

    return rows.map((row) => {
      const distinctId = String(
        row.distinctId ?? row[this.getDistinctFieldName()] ?? ''
      );
      const createdAt = normalizeCreatedAt(
        row.createdAt ?? row[this.getCreateAtFieldName()]
      );
      const eventName = String(
        row[this.getEventTable().eventNameField] ?? distinctId
      );

      return {
        id: distinctId || `${eventName}-${createdAt.getTime()}`,
        name: eventName,
        createdAt,
        properties: { ...row },
      };
    });
  }
}

export async function insightsLongTableWarehouse(
  query: z.infer<typeof insightsQuerySchema>,
  context: { timezone: string }
) {
  const builder = new WarehouseLongTableInsightsSqlBuilder(query, context);
  await builder.initialize();
  const sql = builder.build();

  const data = await builder.executeQuery(sql);

  const result = processGroupedTimeSeriesData(query, context, data);

  return result;
}

export async function insightsLongTableWarehouseEvents(
  applicationId: string,
  workspaceId: string
): Promise<string[]> {
  const applications = await getWarehouseApplications(workspaceId);
  const application = applications.find(
    (app) => app.name === applicationId && app.type === 'longTable'
  ) as WarehouseLongTableInsightsApplication;

  if (!application) {
    throw new Error(`Event table not found for application ${applicationId}`);
  }

  if (!application.databaseUrl) {
    throw new Error('Database url is not set');
  }

  const connection = getWarehouseConnection(application.databaseUrl);
  const eventTable = application.eventTable;

  if (connection.driver === 'postgresql') {
    throw new Error('PostgreSQL connection is not supported yet');
  }

  const eventNameColumn = quoteMysqlIdentifierText(eventTable.eventNameField);
  const dateColumn = quoteMysqlIdentifierText(
    eventTable.dateBasedCreatedAtField ?? eventTable.createdAtField
  );
  const tableName = quoteMysqlIdentifierText(eventTable.name);

  const [rows] = await connection.pool.query(`
SELECT DISTINCT event_name
FROM (
    SELECT ${eventNameColumn} as event_name, ${dateColumn} as date
    FROM ${tableName}
    ORDER BY ${dateColumn} DESC
) t
LIMIT 100;`);

  if (!Array.isArray(rows)) {
    throw new Error(`Invalid rows from warehouse`);
  }

  return compact(rows.map((row) => get(row, 'event_name', '')));
}

export async function insightsLongTableWarehouseFilterParams(
  applicationId: string,
  workspaceId: string
): Promise<string[]> {
  const applications = await getWarehouseApplications(workspaceId);
  const application = applications.find(
    (app) => app.name === applicationId && app.type === 'longTable'
  ) as WarehouseLongTableInsightsApplication;

  if (!application) {
    throw new Error(`Event table not found for application ${applicationId}`);
  }

  if (!application.databaseUrl) {
    throw new Error('Database url is not set');
  }

  const connection = getWarehouseConnection(application.databaseUrl);
  const eventParametersTable = application.eventParametersTable;

  if (connection.driver === 'postgresql') {
    throw new Error('PostgreSQL connection is not supported yet');
  }

  const paramsNameColumn = quoteMysqlIdentifierText(
    eventParametersTable.paramsNameField
  );
  const dateColumn = quoteMysqlIdentifierText(
    eventParametersTable.dateBasedCreatedAtField ??
      eventParametersTable.createdAtField
  );
  const tableName = quoteMysqlIdentifierText(eventParametersTable.name);

  const [rows] = await connection.pool.query(`
SELECT DISTINCT param_value
FROM (
    SELECT ${paramsNameColumn} as param_value, ${dateColumn} as date
    FROM ${tableName}
    ORDER BY ${dateColumn} DESC
) t
LIMIT 100;`);

  if (!Array.isArray(rows)) {
    throw new Error(`Invalid rows from warehouse`);
  }

  return compact(rows.map((row) => get(row, 'param_value', '')));
}
