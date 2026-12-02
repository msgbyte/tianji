import { Table } from 'antd';
import { ColumnsType } from 'antd/es/table/interface';
import React from 'react';
import { AppRouterOutput, trpc } from '../../api/trpc';
import { useCurrentWorkspaceId } from '../../store/user';
import { sum } from 'lodash-es';
import { formatNumber } from '../../utils/common';
import { useTranslation } from '@i18next-toolkit/react';
import { useCountryMap } from '@/utils/country';
import { LoadingView } from '../LoadingView';

type MetricsItemType = AppRouterOutput['website']['metrics'][number];

interface MetricsTableProps {
  websiteId: string;
  variant?: 'table' | 'ranking';
  pageSize?: number;
  title: [React.ReactNode, string];
  type:
    | 'url'
    | 'language'
    | 'referrer'
    | 'title'
    | 'browser'
    | 'os'
    | 'osVersion'
    | 'device'
    | 'country'
    | 'event'
    | 'utm_source'
    | 'utm_medium'
    | 'utm_campaign'
    | 'utm_term'
    | 'utm_content';
  startAt: number;
  endAt: number;
}
export const WebsiteMetricsTable: React.FC<MetricsTableProps> = React.memo(
  (props) => {
    const {
      websiteId,
      title,
      type,
      startAt,
      endAt,
      variant = 'table',
      pageSize,
    } = props;
    const effectivePageSize = pageSize ?? (variant === 'ranking' ? 6 : 10);
    const workspaceId = useCurrentWorkspaceId();
    const { t } = useTranslation();
    const countryMap = useCountryMap();
    const labelMap: Record<string, string> = {
      desktop: t('Desktop'),
      laptop: t('Laptop'),
      tablet: t('Tablet'),
      mobile: t('Mobile'),
      ...countryMap,
    };

    const { isLoading, data: metrics = [] } = trpc.website.metrics.useQuery({
      workspaceId,
      websiteId,
      type,
      startAt,
      endAt,
    });

    const total = sum(metrics.map((m) => m.y));
    const renderLabel = (value: string) =>
      value ? (
        <span title={value}>{labelMap[value] ?? value}</span>
      ) : (
        <span className="italic opacity-60">{t('(None)')}</span>
      );

    const columns: ColumnsType<MetricsItemType> = [
      {
        title: title[0],
        dataIndex: 'x',
        ellipsis: true,
        render: renderLabel,
      },
      {
        title: title[1],
        dataIndex: 'y',
        width: 100,
        align: 'center',
        render: (val) => {
          const percent = total > 0 ? (Number(val) / total) * 100 : 0;

          return (
            <div className="flex">
              <div className="w-12 text-right">{formatNumber(val)}</div>
              <div className="relative ml-1 inline-block w-12 border-l px-1">
                <div
                  className="pointer-events-none absolute left-0 top-0 h-full bg-teal-500/10"
                  style={{ width: `${percent}%` }}
                />
                <span>{percent.toFixed(0)}%</span>
              </div>
            </div>
          );
        },
      },
    ];

    const rankingColumns: ColumnsType<MetricsItemType> = [
      {
        dataIndex: 'x',
        render: (value, item) => (
          <div>
            <div className="mb-1 flex items-center justify-between gap-4 leading-snug">
              <span className="min-w-0 truncate">{renderLabel(value)}</span>
              <span className="text-muted-foreground flex shrink-0 gap-2 text-[11px] tabular-nums">
                <span>{formatNumber(item.y)}</span>
                <span>
                  {(total > 0 ? (item.y / total) * 100 : 0).toFixed(0)}%
                </span>
              </span>
            </div>
            <div
              className="bg-muted h-[3px] overflow-hidden rounded-full"
              aria-hidden
            >
              <div
                className="bg-muted-foreground/40 h-full rounded-full"
                style={{ width: `${total > 0 ? (item.y / total) * 100 : 0}%` }}
              />
            </div>
          </div>
        ),
      },
    ];

    return (
      <LoadingView isLoading={isLoading}>
        <Table
          className={
            variant === 'ranking' ? 'website-metric-ranking' : undefined
          }
          showHeader={variant !== 'ranking'}
          rowKey="x"
          dataSource={metrics}
          columns={variant === 'ranking' ? rankingColumns : columns}
          pagination={{
            pageSize: effectivePageSize,
            hideOnSinglePage: true,
            showSizeChanger: false,
          }}
          size="small"
        />
      </LoadingView>
    );
  }
);
WebsiteMetricsTable.displayName = 'WebsiteMetricsTable';
