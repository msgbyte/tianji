import React from 'react';
import { TipIcon } from './TipIcon';

interface CommonHeaderProps {
  title: React.ReactNode;
  desc?: string;
  tip?: React.ReactNode;
  actions?: React.ReactNode;
  back?: React.ReactNode;
}
export const CommonHeader: React.FC<CommonHeaderProps> = React.memo((props) => {
  return (
    <div className="common-header flex w-full min-w-0 flex-wrap items-center gap-x-4 gap-y-2">
      {props.back && (
        <div className="common-header-back w-full">{props.back}</div>
      )}
      <div className="flex min-w-0 flex-1 flex-col gap-y-1.5">
        <div className="flex min-w-0 items-center gap-1">
          <h1 className="min-w-0 truncate text-lg font-semibold tracking-tight">
            {props.title}
          </h1>
          {props.tip && <TipIcon content={props.tip} />}
        </div>

        {props.desc && (
          <span className="text-muted-foreground text-xs">{props.desc}</span>
        )}
      </div>

      {props.actions && (
        <div className="common-header-actions ml-auto flex max-w-full flex-wrap items-center gap-2">
          {props.actions}
        </div>
      )}
    </div>
  );
});
CommonHeader.displayName = 'CommonHeader';
