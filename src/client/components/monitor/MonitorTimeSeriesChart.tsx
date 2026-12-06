import dayjs from 'dayjs';
import { get } from 'lodash-es';
import React from 'react';
import { t } from '@i18next-toolkit/react';
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  Customized,
  XAxis,
  YAxis,
} from 'recharts';
import { useTheme } from '@/hooks/useTheme';
import { MonitorChartType } from '@/store/settings';
import {
  ChartConfig,
  ChartContainer,
  ChartTooltip,
  ChartTooltipContent,
} from '../ui/chart';
import { CustomizedErrorArea } from './CustomizedErrorArea';
import { getProviderDisplay } from './provider';
import type { MonitorProvider } from './provider/types';

const chartConfig = {
  value: {
    label: <span className="text-sm font-bold">{t('Result')}</span>,
  },
} satisfies ChartConfig;

export interface MonitorTimeSeriesPoint {
  value: number | null;
  time: number;
}

interface MonitorTimeSeriesChartProps {
  className?: string;
  data: MonitorTimeSeriesPoint[];
  providerInfo?: MonitorProvider | null;
  isTrendingMode: boolean;
  chartType?: MonitorChartType;
  mirrorYAxis?: boolean;
  xTickFormatter: (date: number) => string;
}

export const MonitorTimeSeriesChart: React.FC<MonitorTimeSeriesChartProps> =
  React.memo((props) => {
    const {
      className,
      data,
      providerInfo,
      isTrendingMode,
      chartType = 'area',
      mirrorYAxis = false,
      xTickFormatter,
    } = props;
    const { colors } = useTheme();
    const gradientId = React.useId().replace(/:/g, '');
    const barSize =
      data.length <= 1
        ? 12
        : Math.max(4, Math.min(12, Math.floor(320 / data.length)));

    const commonChildren = (
      <>
        <XAxis
          dataKey="time"
          type="number"
          domain={['dataMin', 'dataMax']}
          padding={chartType === 'bar' ? { left: 10, right: 10 } : undefined}
          tickFormatter={xTickFormatter}
        />
        <YAxis
          mirror={mirrorYAxis}
          domain={[isTrendingMode ? 'dataMin' : 0, 'dataMax']}
        />
        <CartesianGrid vertical={false} />
        <ChartTooltip
          labelFormatter={(_label, payload) =>
            dayjs(get(payload, [0, 'payload', 'time'])).format(
              'YYYY-MM-DD HH:mm:ss'
            )
          }
          formatter={(value, defaultText) => {
            if (typeof value !== 'number') {
              return defaultText;
            }
            const { name, text } = getProviderDisplay(
              Number(value),
              providerInfo
            );

            return (
              <div>
                <span className="mr-2">{name}:</span>
                <span>{text}</span>
              </div>
            );
          }}
          content={<ChartTooltipContent />}
        />
        <Customized component={CustomizedErrorArea} />
      </>
    );

    return (
      <ChartContainer className={className} config={chartConfig}>
        {chartType === 'bar' ? (
          <BarChart
            data={data}
            margin={{ top: 10, right: 0, left: 0, bottom: 0 }}
          >
            {commonChildren}
            <Bar
              dataKey="value"
              barSize={barSize}
              maxBarSize={14}
              fill={colors.chart.monitor}
              radius={[2, 2, 0, 0]}
              isAnimationActive={false}
            />
          </BarChart>
        ) : (
          <AreaChart
            data={data}
            margin={{ top: 10, right: 0, left: 0, bottom: 0 }}
          >
            <defs>
              <linearGradient id={gradientId} x1="0" y1="0" x2="0" y2="1">
                <stop
                  offset="5%"
                  stopColor={colors.chart.monitor}
                  stopOpacity={0.3}
                />
                <stop
                  offset="95%"
                  stopColor={colors.chart.monitor}
                  stopOpacity={0}
                />
              </linearGradient>
            </defs>
            {commonChildren}
            <Area
              type="monotone"
              dataKey="value"
              stroke={colors.chart.monitor}
              fillOpacity={chartType === 'line' ? 0 : 1}
              fill={`url(#${gradientId})`}
              strokeWidth={2}
              isAnimationActive={false}
            />
          </AreaChart>
        )}
      </ChartContainer>
    );
  });
MonitorTimeSeriesChart.displayName = 'MonitorTimeSeriesChart';
