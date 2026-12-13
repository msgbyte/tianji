import { Select } from 'antd';
import dayjs, { Dayjs } from 'dayjs';
import { takeRight, uniqBy } from 'lodash-es';
import React, { useState, useMemo } from 'react';
import { useSocketSubscribeList } from '../../api/socketio';
import { trpc } from '../../api/trpc';
import { useCurrentWorkspaceId } from '../../store/user';
import { getMonitorProvider } from './provider';
import { useTranslation } from '@i18next-toolkit/react';
import {
  MonitorChartType,
  updateMonitorChartType,
  useSettingsStore,
} from '@/store/settings';
import { ChartTypeSelection } from '../insights/ChartTypeSelection';
import { MonitorTimeSeriesChart } from './MonitorTimeSeriesChart';

export const MonitorDataChart: React.FC<{ monitorId: string }> = React.memo(
  (props) => {
    const { t } = useTranslation();
    const workspaceId = useCurrentWorkspaceId();
    const { monitorId } = props;
    const [rangeType, setRangeType] = useState('recent');
    const monitorChartType = useSettingsStore(
      (state) => state.monitorChartType
    );
    const subscribedDataList = useSocketSubscribeList(
      'onMonitorReceiveNewData',
      {
        filter: (data) => {
          return data.monitorId === props.monitorId;
        },
      }
    );

    const range = useMemo((): [Dayjs, Dayjs] => {
      if (rangeType === '3h') {
        return [dayjs().subtract(3, 'hour'), dayjs()];
      }
      if (rangeType === '6h') {
        return [dayjs().subtract(6, 'hour'), dayjs()];
      }
      if (rangeType === '24h') {
        return [dayjs().subtract(24, 'hour'), dayjs()];
      }
      if (rangeType === '1w') {
        return [dayjs().subtract(1, 'week'), dayjs()];
      }

      return [dayjs().subtract(0.5, 'hour'), dayjs()];
    }, [rangeType]);

    const { data: monitorInfo } = trpc.monitor.get.useQuery({
      workspaceId,
      monitorId,
    });

    const { data: _recentData = [] } = trpc.monitor.recentData.useQuery({
      workspaceId,
      monitorId,
      take: 40,
    });

    const { data: _data = [] } = trpc.monitor.data.useQuery({
      workspaceId,
      monitorId,
      startAt: range[0].valueOf(),
      endAt: range[1].valueOf(),
    });

    const providerInfo = getMonitorProvider(monitorInfo?.type ?? '');

    const { data } = useMemo(() => {
      let fetchedData = rangeType === 'recent' ? _recentData : _data;
      const data = takeRight(
        uniqBy([...fetchedData, ...subscribedDataList], 'createdAt'),
        fetchedData.length
      ).map((d, i, arr) => {
        const value = d.value > 0 ? d.value : null;
        const time = dayjs(d.createdAt).valueOf();

        return {
          value,
          time,
        };
      });

      return { data };
    }, [_recentData, _data, subscribedDataList]);

    const isTrendingMode = monitorInfo?.trendingMode ?? false; // if true, y axis not start from 0

    return (
      <div>
        <div className="mb-4 flex items-center justify-end gap-2">
          <ChartTypeSelection
            className="h-7 w-[56px]"
            value={monitorChartType}
            options={['area', 'line', 'bar']}
            onChange={(val) => updateMonitorChartType(val as MonitorChartType)}
          />
          <Select
            className="w-20 text-center"
            size="small"
            value={rangeType}
            onChange={(val) => setRangeType(val)}
          >
            <Select.Option value="recent">{t('Recent')}</Select.Option>
            <Select.Option value="3h">{t('3h')}</Select.Option>
            <Select.Option value="6h">{t('6h')}</Select.Option>
            <Select.Option value="24h">{t('24h')}</Select.Option>
            <Select.Option value="1w">{t('1w')}</Select.Option>
          </Select>
        </div>

        <MonitorTimeSeriesChart
          className="h-[200px] w-full"
          data={data}
          providerInfo={providerInfo}
          isTrendingMode={isTrendingMode}
          chartType={monitorChartType}
          mirrorYAxis={true}
          xTickFormatter={(date) =>
            dayjs(date).format(rangeType === '1w' ? 'MM-DD HH:mm' : 'HH:mm')
          }
        />
      </div>
    );
  }
);
MonitorDataChart.displayName = 'MonitorDataChart';
