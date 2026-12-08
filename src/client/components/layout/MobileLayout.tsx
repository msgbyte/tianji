import React, { useRef, useState } from 'react';
import { LuMenu } from 'react-icons/lu';
import { useTranslation } from '@i18next-toolkit/react';
import { useRouterState, Outlet } from '@tanstack/react-router';
import {
  Sheet,
  SheetContent,
  SheetTitle,
  SheetTrigger,
} from '@/components/ui/sheet';
import { Button } from '@/components/ui/button';
import { CommandPanel } from '@/components/CommandPanel';
import { useWatch } from '@/hooks/useWatch';
import { useKeyboardFocusReturn } from '@/hooks/useKeyboardFocusReturn';
import { LayoutProps } from './types';
import { ResourceSelector } from './Menu';
import { SelectedResourceTitleProvider } from './selectedResource';
import { Sidebar } from './Sidebar';
import { WorkspacePauseTip } from '../workspace/WorkspacePauseTip';
import { AIPanel } from '../ai/AIPanel';

export const MobileLayout: React.FC<LayoutProps> = React.memo((props) => {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const navTriggerRef = useRef<HTMLButtonElement>(null);
  const { triggerProps: navTriggerProps, contentProps: navContentProps } =
    useKeyboardFocusReturn(navTriggerRef);
  const [menuPortalContainer, setMenuPortalContainer] =
    useState<HTMLDivElement | null>(null);
  const href = useRouterState({ select: (state) => state.location.href });
  useWatch([href], () => setOpen(false));
  const hasTopbarResourceSelector =
    !props.topbar && Boolean(props.renderList) && !props.listAsPage;
  return (
    <div className="workspace-shell flex h-svh min-h-0 flex-col">
      <AIPanel />
      <header className="workspace-topbar gap-2">
        <Sheet open={open} onOpenChange={setOpen}>
          <SheetTrigger asChild>
            <Button
              ref={navTriggerRef}
              variant="ghost"
              size="icon"
              aria-label={t('Open navigation')}
              {...navTriggerProps}
            >
              <LuMenu size={20} />
            </Button>
          </SheetTrigger>
          <SheetContent
            ref={setMenuPortalContainer}
            side="left"
            {...navContentProps}
            className="workspace-shell workspace-mobile-nav w-[280px] max-w-[90vw] p-0"
            aria-describedby={undefined}
          >
            <SheetTitle className="sr-only">{t('Navigation')}</SheetTitle>
            <Sidebar
              onNavigate={() => setOpen(false)}
              showSearch={false}
              menuPortalContainer={menuPortalContainer}
            />
          </SheetContent>
        </Sheet>
        <div className="min-w-0 flex-1">
          {props.topbar ??
            (props.renderList && (
              <ResourceSelector
                mobile
                renderList={props.renderList}
                resources={props.resources}
              />
            ))}
        </div>
        <CommandPanel isCollapsed />
      </header>
      <WorkspacePauseTip />
      <main
        className="workspace-panel workspace-content min-h-0 min-w-0 flex-1 overflow-hidden"
        id="workspace-content"
      >
        <SelectedResourceTitleProvider
          resources={props.resources}
          enabled={hasTopbarResourceSelector}
        >
          {props.listAsPage
            ? props.renderList?.(false)
            : (props.children ?? <Outlet />)}
        </SelectedResourceTitleProvider>
      </main>
    </div>
  );
});
MobileLayout.displayName = 'MobileLayout';
