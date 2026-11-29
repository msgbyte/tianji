import { cn } from '@/utils/style';
import React from 'react';
import { LuArrowUp, LuArrowDown } from 'react-icons/lu';

interface StatCardProps {
  label: string;
  curr: number;
  diff: number;
  formatter?: (value: number) => string;
  className?: string;
  borderRight?: boolean;
}

export const StatCard: React.FC<StatCardProps> = React.memo((props) => {
  const {
    label,
    curr,
    diff,
    formatter,
    className = '',
    borderRight = true,
  } = props;

  return (
    <div
      className={cn(
        'min-w-0 flex-1 basis-40 p-4',
        borderRight && 'border-border border-r',
        className
      )}
    >
      <div className="flex flex-col">
        <span className="text-muted-foreground text-[11px]">{label}</span>
        <div className="mt-1 flex flex-col items-start gap-1">
          <span className="text-[27px] font-semibold tabular-nums tracking-tight">
            {formatter ? formatter(curr) : curr.toLocaleString()}
          </span>
          {diff !== 0 && (
            <div
              className={`flex items-center text-[10px] ${diff > 0 ? 'text-teal-700 dark:text-teal-400' : 'text-rose-600 dark:text-rose-400'}`}
            >
              {diff > 0 ? (
                <LuArrowUp className="mr-1" />
              ) : (
                <LuArrowDown className="mr-1" />
              )}
              <span>
                {formatter ? formatter(diff) : Math.abs(diff).toLocaleString()}
              </span>
            </div>
          )}
        </div>
      </div>
    </div>
  );
});

StatCard.displayName = 'StatCard';
