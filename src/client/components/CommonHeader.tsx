import React from 'react';
import { Link } from '@tanstack/react-router';
import { useTranslation } from '@i18next-toolkit/react';
import { LuArrowLeft } from 'react-icons/lu';
import { TipIcon } from './TipIcon';

interface CommonHeaderProps {
  title: React.ReactNode;
  desc?: string;
  tip?: React.ReactNode;
  actions?: React.ReactNode;
  back?: React.ReactNode;
  backTo?: string;
}
export const CommonHeader: React.FC<CommonHeaderProps> = React.memo((props) => {
  const { t } = useTranslation();
  const back =
    props.back ??
    (props.backTo ? (
      <Link to={props.backTo}>
        <LuArrowLeft aria-hidden="true" />
        {t('Back')}
      </Link>
    ) : null);

  return (
    <div className="common-header flex w-full min-w-0 flex-wrap items-center gap-x-4 gap-y-2">
      {back && <div className="common-header-back w-full">{back}</div>}
      <div className="flex min-w-0 flex-1 flex-col gap-y-1.5">
        <div className="flex min-w-0 items-center gap-1">
          {/* Leave room for focus rings around controls in composite titles. */}
          <h1 className="-m-1 min-w-0 truncate p-1 text-lg font-semibold tracking-tight">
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
