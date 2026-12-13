import React from 'react';
import { Select, SelectContent, SelectItem, SelectTrigger } from '../ui/select';
import { TimeEventChartType } from '../chart/TimeEventChart';
import { useTranslation } from '@i18next-toolkit/react';
import { cn } from '@/utils/style';
import {
  LuChartArea,
  LuChartBar,
  LuChartLine,
  LuChartPie,
} from 'react-icons/lu';

interface ChartTypeSelectionProps {
  value: TimeEventChartType;
  onChange: (val: TimeEventChartType) => void;
  options?: TimeEventChartType[];
  className?: string;
}
export const ChartTypeSelection: React.FC<ChartTypeSelectionProps> = React.memo(
  (props) => {
    const { value, onChange, options, className } = props;
    const { t } = useTranslation();

    const allChartTypes = [
      { value: 'line' as const, label: t('Line Chart'), icon: <LuChartLine /> },
      { value: 'area' as const, label: t('Area Chart'), icon: <LuChartArea /> },
      {
        value: 'stack' as const,
        label: t('Stack Chart'),
        icon: <LuChartArea />,
      },
      { value: 'bar' as const, label: t('Bar Chart'), icon: <LuChartBar /> },
      { value: 'pie' as const, label: t('Pie Chart'), icon: <LuChartPie /> },
    ];

    const chartTypes = options
      ? options
          .map((opt) => allChartTypes.find((item) => item.value === opt))
          .filter((item): item is (typeof allChartTypes)[number] =>
            Boolean(item)
          )
      : allChartTypes;

    const getIcon = (type: TimeEventChartType) => {
      const chartType = allChartTypes.find((item) => item.value === type);
      return chartType?.icon || <LuChartArea />;
    };

    return (
      <Select value={value} onValueChange={onChange}>
        <SelectTrigger
          className={cn('w-[60px]', className)}
          aria-label={t('Chart type')}
        >
          {getIcon(value)}
        </SelectTrigger>
        <SelectContent align="end">
          {chartTypes.map((chartType) => (
            <SelectItem key={chartType.value} value={chartType.value}>
              <div className="flex items-center gap-1">
                {chartType.icon}
                <span>{t(chartType.label)}</span>
              </div>
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    );
  }
);
ChartTypeSelection.displayName = 'ChartTypeSelection';
