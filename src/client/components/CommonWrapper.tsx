import React from 'react';
import { Separator } from './ui/separator';

interface CommonWrapperProps extends React.PropsWithChildren {
  header?: React.ReactNode;
  headerPosition?: 'top' | 'bottom';
}
export const CommonWrapper: React.FC<CommonWrapperProps> = React.memo(
  ({ header, headerPosition = 'top', children }) => {
    const headerContent = header && (
      <div className="common-wrapper-header flex min-h-14 shrink-0 items-center px-5 py-3">
        {header}
      </div>
    );
    return (
      <div className="common-wrapper flex h-full min-h-0 min-w-0 flex-col">
        {headerPosition === 'top' && (
          <>
            {headerContent}
            <Separator className="common-wrapper-separator" />
          </>
        )}
        <div className="common-wrapper-body min-h-0 min-w-0 flex-1 overflow-hidden">
          {children}
        </div>
        {headerPosition === 'bottom' && (
          <>
            <Separator className="common-wrapper-separator" />
            {headerContent}
          </>
        )}
      </div>
    );
  }
);
CommonWrapper.displayName = 'CommonWrapper';
