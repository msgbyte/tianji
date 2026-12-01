import React from 'react';
import { Link } from '@tanstack/react-router';
import { useTranslation } from '@i18next-toolkit/react';
import { LuArrowLeft } from 'react-icons/lu';
import { TipIcon } from './TipIcon';
import { useSelectedResourceTitle } from './layout/selectedResource';

interface CommonHeaderProps {
  title: React.ReactNode;
  desc?: string;
  tip?: React.ReactNode;
  meta?: React.ReactNode;
  actions?: React.ReactNode;
  back?: React.ReactNode;
  backTo?: string;
}
export const CommonHeader: React.FC<CommonHeaderProps> = React.memo((props) => {
  const { t } = useTranslation();
  const selectedResourceTitle = useSelectedResourceTitle();
  const back =
    props.back ??
    (props.backTo ? (
      <Link to={props.backTo}>
        <LuArrowLeft aria-hidden="true" />
        {t('Back')}
      </Link>
    ) : null);

  // When the layout topbar already displays this resource title, omit the duplicate page H1
  // and merge back navigation, inline metadata, and actions onto a single toolbar row.
  const isTitleInTopbar =
    Boolean(back) &&
    typeof props.title === 'string' &&
    selectedResourceTitle !== null &&
    props.title.trim() === selectedResourceTitle.trim();

  if (isTitleInTopbar) {
    const hasLeftDetail = Boolean(props.meta || props.desc || props.tip);

    return (
      <div
        className="common-header flex w-full min-w-0 flex-wrap items-center gap-x-4 gap-y-2"
        data-compact="true"
      >
        <h1 className="sr-only">{props.title}</h1>
        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-3 gap-y-1.5">
          <div className="common-header-back">{back}</div>
          {hasLeftDetail && (
            <>
              <span
                aria-hidden="true"
                className="bg-border h-3.5 w-px shrink-0"
              />
              {props.meta && (
                <div className="flex flex-wrap items-center gap-1.5">
                  {props.meta}
                </div>
              )}
              {props.desc && (
                <span className="text-muted-foreground min-w-0 truncate text-xs">
                  {props.desc}
                </span>
              )}
              {props.tip && <TipIcon content={props.tip} />}
            </>
          )}
        </div>

        {props.actions && (
          <div className="common-header-actions ml-auto flex max-w-full flex-wrap items-center gap-2">
            {props.actions}
          </div>
        )}
      </div>
    );
  }

  return (
    <div className="common-header flex w-full min-w-0 flex-wrap items-center gap-x-4 gap-y-2">
      {back && <div className="common-header-back w-full">{back}</div>}
      <div className="flex min-w-0 flex-1 flex-col gap-y-1.5">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          {/* Leave room for focus rings around controls in composite titles. */}
          <h1 className="-m-1 min-w-0 truncate p-1 text-lg font-semibold tracking-tight">
            {props.title}
          </h1>
          {props.meta && (
            <div className="flex flex-wrap items-center gap-1.5">
              {props.meta}
            </div>
          )}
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
