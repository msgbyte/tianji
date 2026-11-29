import React from 'react';
import { TipIcon } from '../TipIcon';

interface MonitorStatsBlockProps {
  title: string;
  tooltip?: string;
  desc: string;
  text: string;
}
export const MonitorStatsBlock: React.FC<MonitorStatsBlockProps> = React.memo(
  (props) => {
    return (
      <div className="min-w-0">
        <div className="metric-label mb-2">
          {props.title}
          {props.tooltip && (
            <TipIcon className="ml-1" content={props.tooltip} />
          )}
        </div>
        <div className="text-xl font-semibold tabular-nums tracking-tight sm:text-2xl">
          {props.text}
        </div>
        <div className="text-muted-foreground mt-1 text-xs">{props.desc}</div>
      </div>
    );
  }
);
MonitorStatsBlock.displayName = 'MonitorStatsBlock';
