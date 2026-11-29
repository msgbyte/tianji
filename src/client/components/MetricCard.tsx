import React from 'react';
import { formatNumber } from '../utils/common';
import { useGlobalStateStore } from '../store/global';
import { useTranslation } from '@i18next-toolkit/react';

interface MetricCardProps {
  value?: number;
  prev?: number;
  change?: number;
  label: string;
  reverseColors?: boolean;
  format?: (n: number) => string;
  hideComparison?: boolean;
}
export const MetricCard: React.FC<MetricCardProps> = React.memo((props) => {
  const {
    value = 0,
    prev = 0,
    change = 0,
    label,
    reverseColors = false,
    format = formatNumber,
    hideComparison = false,
  } = props;
  const { t } = useTranslation();
  const showPreviousPeriod = useGlobalStateStore(
    (state) => state.showPreviousPeriod
  );

  return (
    <div className="metric-card flex min-h-[90px] min-w-[140px] flex-col justify-center">
      <div className="metric-label text-muted-foreground mb-1 text-xs capitalize">
        {label}
      </div>
      <div className="metric-value flex items-center whitespace-nowrap text-4xl font-bold">
        {format(value)}
      </div>
      {!hideComparison && (
        <div className="metric-comparison">
          <span
            className={
              change * (reverseColors ? -1 : 1) < 0
                ? 'text-rose-600 dark:text-rose-400'
                : 'text-teal-700 dark:text-teal-400'
            }
          >
            {change > 0 && '+'}
            {format(change)}
          </span>{' '}
          {t('vs previous period')}
        </div>
      )}
      {showPreviousPeriod && !hideComparison && (
        <div className="text-muted-foreground mt-2 text-xs">
          {t('Previous {{label}}', { label })}: {format(prev)}
        </div>
      )}
    </div>
  );
});
MetricCard.displayName = 'MetricCard';
