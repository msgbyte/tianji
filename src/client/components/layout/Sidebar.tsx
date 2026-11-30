import React from 'react';
import { useTranslation } from '@i18next-toolkit/react';
import { LuPanelLeftClose, LuPanelLeftOpen } from 'react-icons/lu';
import { Button } from '@/components/ui/button';
import { CommandPanel } from '@/components/CommandPanel';
import { FreeTierTip } from '@/components/FreeTierTip';
import { Nav } from './Nav';
import { UserConfig } from './UserConfig';
import { useWorkspaceNavigation } from './useWorkspaceNavigation';

export const Sidebar: React.FC<{
  isCollapsed?: boolean;
  onToggle?: () => void;
  onNavigate?: () => void;
  showSearch?: boolean;
  menuPortalContainer?: HTMLElement | null;
}> = ({
  isCollapsed = false,
  onToggle,
  onNavigate,
  showSearch = true,
  menuPortalContainer,
}) => {
  const { t } = useTranslation();
  const groups = useWorkspaceNavigation();
  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="workspace-brand">
        {!isCollapsed && (
          <div className="flex min-w-0 items-center gap-2.5">
            <img
              src="/icon.svg"
              alt=""
              className="h-7 w-7 rounded-md dark:bg-white/10"
            />
            <span className="text-lg font-semibold tracking-tight">
              {t('Tianji')}
            </span>
          </div>
        )}
        {onToggle && (
          <Button
            variant="ghost"
            size="icon-sm"
            onClick={onToggle}
            aria-label={
              isCollapsed ? t('Expand navigation') : t('Collapse navigation')
            }
            title={
              isCollapsed ? t('Expand navigation') : t('Collapse navigation')
            }
            className="text-muted-foreground ml-auto shrink-0"
          >
            {isCollapsed ? (
              <LuPanelLeftOpen size={18} />
            ) : (
              <LuPanelLeftClose size={18} />
            )}
          </Button>
        )}
      </div>
      {showSearch && (
        <div className="px-3 pb-2">
          <CommandPanel isCollapsed={isCollapsed} />
        </div>
      )}
      <div className="workspace-nav-scroll min-h-0 flex-1 overflow-y-auto">
        {groups.map((group) => (
          <Nav
            key={group.title}
            {...group}
            isCollapsed={isCollapsed}
            onNavigate={onNavigate}
          />
        ))}
      </div>
      <div className="shrink-0 border-t pt-1">
        <div className="px-3">
          <FreeTierTip isCollapsed={isCollapsed} />
        </div>
        <UserConfig
          isCollapsed={isCollapsed}
          onNavigate={onNavigate}
          menuPortalContainer={menuPortalContainer}
        />
      </div>
    </div>
  );
};
