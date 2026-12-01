import * as React from 'react';
import { Outlet } from '@tanstack/react-router';
import { useLocalStorageState } from 'ahooks';
import { WorkspacePauseTip } from '../workspace/WorkspacePauseTip';
import { AIPanel } from '../ai/AIPanel';
import { Sidebar } from './Sidebar';
import { LayoutProps } from './types';
import { ResourceSelector } from './Menu';
import { SelectedResourceTitleProvider } from './selectedResource';
import { useTranslation } from '@i18next-toolkit/react';

export const DesktopLayout: React.FC<LayoutProps> = React.memo((props) => {
  const { t } = useTranslation();
  const [isCollapsed = false, setIsCollapsed] = useLocalStorageState<boolean>(
    'react-resizable-panels:collapsed',
    { defaultValue: false }
  );
  const hasTopbarResourceSelector =
    !props.topbar &&
    !props.persistentSidebar &&
    Boolean(props.renderList) &&
    !props.listAsPage;
  return (
    <div className="workspace-shell flex h-full min-h-0 w-full flex-col">
      <WorkspacePauseTip />
      <AIPanel />
      <div className="flex min-h-0 flex-1">
        <aside className="workspace-sidebar" data-collapsed={isCollapsed}>
          <Sidebar
            isCollapsed={isCollapsed}
            onToggle={() => setIsCollapsed(!isCollapsed)}
          />
        </aside>
        <div className="flex min-w-0 flex-1 flex-col">
          <header className="workspace-topbar">
            {props.topbar ??
              (props.persistentSidebar ? (
                <span className="px-2 text-sm font-medium">
                  {t('Settings')}
                </span>
              ) : props.renderList ? (
                <ResourceSelector
                  renderList={props.renderList}
                  resources={props.resources}
                />
              ) : null)}
          </header>
          <div className="workspace-panel flex min-h-0 min-w-0 flex-1 overflow-hidden">
            {props.persistentSidebar && props.renderList && (
              <aside className="workspace-resources workspace-section-sidebar w-60 shrink-0 overflow-hidden border-r">
                {props.renderList(false)}
              </aside>
            )}
            <main
              className="workspace-content min-h-0 min-w-0 flex-1 overflow-hidden"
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
        </div>
      </div>
    </div>
  );
});
DesktopLayout.displayName = 'DesktopLayout';
