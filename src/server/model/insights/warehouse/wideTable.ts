import { Prisma } from '@prisma/client';
import { InsightEvent, InsightsSqlBuilder } from '../shared.js';
import {
  dateTypeSchema,
  getWarehouseApplications,
  getWarehouseConnection,
  MYSQL_DATE_FORMATS,
  quoteWarehouseIdentifier,
  quoteWarehouseIdentifierPath,
  quoteWarehouseIdentifierReference,
  WarehouseWideTableInsightsApplication,
} from './utils.js';
import dayjs from 'dayjs';
import { z } from 'zod';
import { insightsQuerySchema } from '../../../utils/schema.js';
import { processGroupedTimeSeriesData } from '../utils.js';

const { sql, raw } = Prisma;

export class WarehouseWideTableInsightsSqlBuilder extends InsightsSqlBuilder {
  private application?: WarehouseWideTableInsightsApplication;
  private initialized = false;

  async initialize(): Promise<void> {
    if (this.initialized) {
      return;
    }

    const name = this.query.insightId;
    const workspaceId = this.query.workspaceId;

    const applications = await getWarehouseApplications(workspaceId);
    const application = applications.find(
      (app) => app.name === name && app.type === 'wideTable'
    ) as WarehouseWideTableInsightsApplication;

    if (!application) {
      throw new Error(`Application ${name} not found`);
    }

    const fieldNames = new Set(application.fields.map((field) => field.name));
    const unknownField = [
      ...this.query.metrics
        .map((metric) => metric.name)
        .filter((name) => name !== '$all_event'),
      ...this.query.filters.map((filter) => filter.name),
      ...this.query.groups.map((group) => group.value),
    ].find((name) => !fieldNames.has(name));

    if (unknownField !== undefined) {
      throw new Error(`Unknown warehouse field: ${unknownField}`);
    }

    this.application = application;
    this.initialized = true;
  }

  getApplication(): WarehouseWideTableInsightsApplication {
    if (!this.initialized || !this.application) {
      throw new Error(
        'WarehouseWideTableInsightsSqlBuilder must be initialized first'
      );
    }
    return this.application;
  }

  private enableDateBasedOptimizedEventTable() {
    const application = this.getApplication();
    const startAt = this.query.time.startAt;
    const endAt = this.query.time.endAt;

    return (
      !!application.dateBasedCreatedAtField &&
      dayjs(endAt).diff(startAt, 'day') >= 1
    );
  }

  protected override quoteIdentifier(identifier: string): Prisma.Sql {
    return quoteWarehouseIdentifier(identifier);
  }

  protected override quoteIdentifierPath(...parts: string[]): Prisma.Sql {
    return quoteWarehouseIdentifierPath(...parts);
  }

  protected buildOptimizedDateRangeQuery(): Prisma.Sql {
    const { time } = this.query;
    const { startAt, endAt } = time;
    const application = this.getApplication();

    const enableDateBasedOptimizedEventTable =
      this.enableDateBasedOptimizedEventTable();
    const type = application.createdAtFieldType;

    let startTime = String(dayjs(startAt).valueOf());
    let endTime = String(dayjs(endAt).valueOf());

    const field = quoteWarehouseIdentifier(
      enableDateBasedOptimizedEventTable
        ? (application.dateBasedCreatedAtField ?? application.createdAtField)
        : application.createdAtField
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

  protected getTableName(): string {
    return this.getApplication().tableName;
  }

  protected getCreateAtFieldName(): string {
    return this.getApplication().createdAtField;
  }

  protected getDistinctFieldName(): string {
    return this.getApplication().distinctField;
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

  private buildOptimizedDateQuerySql(): Prisma.Sql {
    const { time } = this.query;
    const { unit, timezone = 'UTC' } = time;
    const application = this.getApplication();

    if (
      this.enableDateBasedOptimizedEventTable() &&
      application.dateBasedCreatedAtField
    ) {
      if (!(unit in MYSQL_DATE_FORMATS)) {
        throw new Error(`Invalid date unit: ${unit}`);
      }
      const field = quoteWarehouseIdentifier(
        application.dateBasedCreatedAtField
      );
      const format =
        MYSQL_DATE_FORMATS[unit as keyof typeof MYSQL_DATE_FORMATS];

      return sql`DATE_FORMAT(${field}, '${raw(format)}') date`;
    } else {
      return sql`${this.buildWarehouseDateQuery(
        quoteWarehouseIdentifier(application.createdAtField),
        unit,
        timezone,
        application.createdAtFieldType
      )} date`;
    }
  }

  protected buildDateQuerySql(): Prisma.Sql {
    return this.buildOptimizedDateQuerySql();
  }

  protected buildSelectQueryArr(): (Prisma.Sql | null)[] {
    const { metrics } = this.query;
    const application = this.getApplication();

    return metrics.map((item) => {
      const alias = quoteWarehouseIdentifier(item.alias ?? item.name);

      if (item.math === 'events') {
        if (item.name === '$all_event') {
          return sql`count(1) as ${alias}`;
        }

        return sql`count(${quoteWarehouseIdentifier(item.name)}) as ${alias}`;
      } else if (item.math === 'sessions') {
        const distinctField = quoteWarehouseIdentifier(
          application.distinctField
        );
        if (item.name === '$all_event') {
          return sql`count(distinct ${distinctField}) as ${alias}`;
        }

        return sql`count(distinct case WHEN ${quoteWarehouseIdentifier(item.name)} = ${item.name} THEN ${distinctField} END) as ${alias}`;
      }

      return null;
    });
  }

  buildWhereQueryArr() {
    const { filters } = this.query;

    return [
      // date range
      this.buildOptimizedDateRangeQuery(),

      ...filters.map((filter) =>
        this.buildCommonFilterQueryOperator(
          filter.type,
          filter.operator,
          filter.value,
          quoteWarehouseIdentifier(filter.name)
        )
      ),
    ];
  }

  buildGroupSelectQueryArr() {
    const { groups } = this.query;
    let groupSelectQueryArr: Prisma.Sql[] = [];
    if (groups.length > 0) {
      for (const g of groups) {
        if (!g.customGroups) {
          groupSelectQueryArr.push(
            sql`${quoteWarehouseIdentifier(g.value)} as ${quoteWarehouseIdentifier(`%${g.value}`)}`
          );
        } else if (g.customGroups && g.customGroups.length > 0) {
          for (const cg of g.customGroups) {
            groupSelectQueryArr.push(
              sql`${this.buildCommonFilterQueryOperator(
                g.type,
                cg.filterOperator,
                cg.filterValue,
                quoteWarehouseIdentifier(g.value)
              )} as ${quoteWarehouseIdentifier(`%${g.value}|${cg.filterOperator}|${cg.filterValue}`)}`
            );
          }
        }
      }
    }

    return groupSelectQueryArr;
  }

  public async queryEvents(
    cursor: string | undefined
  ): Promise<InsightEvent[]> {
    const allEventsSql = this.buildFetchEventsQuery(cursor);

    const rows = await this.executeQuery(allEventsSql);

    if (!Array.isArray(rows)) {
      throw new Error('Invalid query result');
    }

    return rows.map((row) => {
      return {
        id: row[this.getDistinctFieldName()],
        name: row[this.getDistinctFieldName()],
        createdAt: row[this.getCreateAtFieldName()],
        properties: { ...row },
      };
    });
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
}

export async function insightsWideTableWarehouse(
  query: z.infer<typeof insightsQuerySchema>,
  context: { timezone: string }
) {
  const builder = new WarehouseWideTableInsightsSqlBuilder(query, context);
  await builder.initialize();
  const sql = builder.build();

  const data = await builder.executeQuery(sql);

  const result = processGroupedTimeSeriesData(query, context, data);

  return result;
}

export async function insightsWideTableWarehouseEvents(
  applicationId: string,
  workspaceId: string
): Promise<string[]> {
  const applications = await getWarehouseApplications(workspaceId);
  const application = applications.find(
    (app) => app.name === applicationId && app.type === 'wideTable'
  ) as WarehouseWideTableInsightsApplication;

  if (!application) {
    throw new Error(`Event table not found for application: ${applicationId}`);
  }

  return application.fields.map((field) => field.name);
}

export async function insightsWideTableWarehouseFilterParams(
  applicationId: string,
  workspaceId: string
): Promise<string[]> {
  return insightsWideTableWarehouseEvents(applicationId, workspaceId);
}
