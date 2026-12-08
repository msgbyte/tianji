import React, { useRef, useState } from 'react';
import {
  Sheet,
  SheetContent,
  SheetTitle,
  SheetTrigger,
} from '@/components/ui/sheet';
import { LuChevronsUpDown, LuLayers } from 'react-icons/lu';
import { Button } from '@/components/ui/button';
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@/components/ui/popover';
import { useRouterState } from '@tanstack/react-router';
import { useWatch } from '@/hooks/useWatch';
import { useKeyboardFocusReturn } from '@/hooks/useKeyboardFocusReturn';
import { useGlobalEventSubscribe } from '@/utils/event';
import { useTranslation } from '@i18next-toolkit/react';
import { LayoutProps } from './types';
import {
  findSelectedResource,
  SelectedResourceTitleContext,
} from './selectedResource';

export const ResourceSelector: React.FC<
  Required<Pick<LayoutProps, 'renderList'>> &
    Pick<LayoutProps, 'resources'> & { mobile?: boolean }
> = React.memo(({ renderList, resources = [], mobile = false }) => {
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const { triggerProps, contentProps } = useKeyboardFocusReturn(triggerRef);
  const href = useRouterState({ select: (state) => state.location.href });
  const pathname = useRouterState({
    select: (state) => state.location.pathname,
  });
  const { t } = useTranslation();
  const selected = findSelectedResource(resources, pathname);
  useWatch([href], () => setOpen(false));
  useGlobalEventSubscribe('commonListSelected', () => setOpen(false));
  const trigger = (
    <Button
      ref={triggerRef}
      variant="ghost"
      size="sm"
      {...triggerProps}
      className="max-w-full gap-2.5 px-2 text-sm md:max-w-80"
      aria-label={t('Select resource')}
      title={selected?.title ?? t('Select resource')}
    >
      <LuLayers
        className="text-muted-foreground h-4 w-4 shrink-0"
        aria-hidden
      />
      <span className="truncate">
        {selected?.title ?? t('Select resource')}
      </span>
      <LuChevronsUpDown
        className="text-muted-foreground h-3.5 w-3.5 shrink-0"
        aria-hidden
      />
    </Button>
  );
  return (
    <div className="workspace-resource-trigger min-w-0 max-w-full">
      {mobile ? (
        <Sheet open={open} onOpenChange={setOpen}>
          <SheetTrigger asChild>{trigger}</SheetTrigger>
          <SheetContent
            side="left"
            {...contentProps}
            className="workspace-shell workspace-resource-sheet w-[320px] max-w-[90vw] p-0 pt-12"
            aria-describedby={undefined}
          >
            <SheetTitle className="sr-only">{t('Resources')}</SheetTitle>
            <div className="workspace-resources h-full">
              <SelectedResourceTitleContext.Provider value={null}>
                {renderList(true)}
              </SelectedResourceTitleContext.Provider>
            </div>
          </SheetContent>
        </Sheet>
      ) : (
        <Popover open={open} onOpenChange={setOpen}>
          <PopoverTrigger asChild>{trigger}</PopoverTrigger>
          <PopoverContent
            align="start"
            side="bottom"
            sideOffset={8}
            collisionPadding={12}
            {...contentProps}
            className="workspace-shell workspace-resource-popover w-[320px] max-w-[calc(100vw-24px)] p-0"
            aria-label={t('Resources')}
          >
            <div className="workspace-resources">
              <SelectedResourceTitleContext.Provider value={null}>
                {renderList(true)}
              </SelectedResourceTitleContext.Provider>
            </div>
          </PopoverContent>
        </Popover>
      )}
    </div>
  );
});
ResourceSelector.displayName = 'ResourceSelector';
