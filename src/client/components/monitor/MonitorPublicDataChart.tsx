import dayjs from 'dayjs';
import React, { useMemo } from 'react';
import { trpc } from '../../api/trpc';
import { getMonitorProvider } from './provider';
import { refetchInterval } from './StatusPage/const';
import { useWatch } from '@/hooks/useWatch';
import { useStatusPageStore } from './StatusPage/store';
import { useSettingsStore } from '@/store/settings';
import { MonitorTimeSeriesChart } from './MonitorTimeSeriesChart';

interface MonitorPublicDataChartProps {
  workspaceId: string;
  monitorId: string;
  className?: string;
}

export const MonitorPublicDataChart: React.FC<MonitorPublicDataChartProps> =
  React.memo((props) => {
    const { workspaceId, monitorId } = props;
    const monitorChartType = useSettingsStore(
      (state) => state.monitorChartType
    );
    const updateLastUpdatedAt = useStatusPageStore(
      (state) => state.updateLastUpdatedAt
    );

    const { data: monitorInfo } = trpc.monitor.getPublicInfo.useQuery(
      {
        monitorIds: [monitorId],
      },
      {
        select(data) {
          return data[0];
        },
      }
    );

    const { data: _data = [], dataUpdatedAt } =
      trpc.monitor.publicData.useQuery(
        {
          workspaceId,
          monitorId,
        },
        {
          refetchInterval,
        }
      );

    useWatch([dataUpdatedAt], () => {
      updateLastUpdatedAt(dataUpdatedAt);
    });

    const providerInfo = getMonitorProvider(monitorInfo?.type ?? '');

    const { data } = useMemo(() => {
      const data = _data.map((d, i, arr) => {
        const value = d.value > 0 ? d.value : null;
        const time = dayjs(d.createdAt).valueOf();

        return {
          value,
          time,
        };
      });

      return { data };
    }, [_data]);

    const isTrendingMode = monitorInfo?.trendingMode ?? false; // if true, y axis not start from 0

    return (
      <div>
        <MonitorTimeSeriesChart
          className="h-[120px] w-full"
          data={data}
          providerInfo={providerInfo}
          isTrendingMode={isTrendingMode}
          chartType={monitorChartType}
          xTickFormatter={(date) => dayjs(date).format('HH:mm')}
        />
      </div>
    );
  });
MonitorPublicDataChart.displayName = 'MonitorPublicDataChart';
