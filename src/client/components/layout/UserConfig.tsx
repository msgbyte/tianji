import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuPortal,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
} from '@/components/ui/dropdown-menu';
import { useEvent } from '@/hooks/useEvent';
import { useKeyboardFocusReturn } from '@/hooks/useKeyboardFocusReturn';
import { updateColorScheme, useSettingsStore } from '@/store/settings';
import {
  changeUserCurrentWorkspace,
  setUserInfo,
  useCurrentWorkspace,
  useCurrentWorkspaceId,
  useUserInfo,
} from '@/store/user';
import { languages } from '@/utils/i18n';
import { useTranslation, setLanguage } from '@i18next-toolkit/react';
import { useNavigate } from '@tanstack/react-router';
import { version } from '@/utils/env';
import React, { useRef, useState } from 'react';
import {
  LuArrowUpRight,
  LuBell,
  LuBookOpen,
  LuChevronsUpDown,
  LuKeyRound,
  LuLanguages,
  LuMessagesSquare,
  LuPlus,
  LuSettings,
  LuSunMoon,
} from 'react-icons/lu';
import { CreateWorkspaceDialog } from '../workspace/CreateWorkspaceDialog';
import { showErrorToast } from '@/utils/error';
import { trpc } from '@/api/trpc';
import { useSocketConnected } from '@/api/socketio';
import { cn } from '@/utils/style';
import { recordEvent } from '@/utils/tracker';

const rowClass = 'gap-2.5 rounded-md';
const iconClass = 'text-muted-foreground h-4 w-4 shrink-0';
const hintClass = 'text-muted-foreground truncate text-xs';
const subContentClass =
  'max-h-[var(--radix-dropdown-menu-content-available-height)] max-w-[calc(100vw-24px)] overflow-y-auto';
const externalIcon = (
  <LuArrowUpRight
    className="text-muted-foreground ml-auto h-3.5 w-3.5 shrink-0"
    aria-hidden
  />
);

interface UserConfigProps {
  isCollapsed: boolean;
  onNavigate?: () => void;
  menuPortalContainer?: HTMLElement | null;
}
export const UserConfig: React.FC<UserConfigProps> = React.memo((props) => {
  const userInfo = useUserInfo();
  const { i18n, t } = useTranslation();
  const navigate = useNavigate();
  const colorScheme = useSettingsStore((state) => state.colorScheme);
  const workspaceId = useCurrentWorkspaceId();
  const currentWorkspace = useCurrentWorkspace();
  const triggerRef = useRef<HTMLButtonElement>(null);
  const openingNewWorkspaceDialogRef = useRef(false);
  const [showNewWorkspaceDialog, setShowNewWorkspaceDialog] = useState(false);
  const { triggerProps, contentProps } = useKeyboardFocusReturn(triggerRef, {
    shouldSkipRestore: () => {
      const openingDialog = openingNewWorkspaceDialogRef.current;
      openingNewWorkspaceDialogRef.current = false;
      return openingDialog;
    },
  });
  const switchWorkspaceMutation = trpc.workspace.switch.useMutation({
    onSuccess: (userInfo) => {
      setUserInfo(userInfo);
    },
  });
  const socketConnected = useSocketConnected();

  const handleChangeColorSchema = useEvent((colorScheme) => {
    updateColorScheme(colorScheme);
  });

  const handleOpenChange = useEvent((open) => {
    if (open) {
      recordEvent('user_config_menu_open');
    }
  });

  const nickname = userInfo?.nickname ?? userInfo?.username ?? '';

  const themeLabel = {
    system: t('System'),
    dark: t('Dark'),
    light: t('Light'),
  }[colorScheme];
  const languageLabel = languages.find(
    (language) => language.key === (i18n.language ?? 'en')
  )?.label;

  const renderAvatar = (size: 'sm' | 'default') => (
    <Avatar size={size}>
      {userInfo?.avatar && <AvatarImage src={userInfo.avatar} />}

      <AvatarFallback
        className="text-xs"
        delayMs={userInfo?.avatar ? undefined : 0}
      >
        {nickname.substring(0, 2).toUpperCase()}
      </AvatarFallback>
    </Avatar>
  );

  const avatar = (
    <div className="relative shrink-0">
      {renderAvatar(props.isCollapsed ? 'sm' : 'default')}
      <div
        className={cn(
          'absolute bottom-0 right-0 h-2 w-2 rounded-full border border-white border-opacity-50',
          socketConnected ? 'bg-green-400' : 'bg-gray-400'
        )}
      />
    </div>
  );

  return (
    <div className="workspace-account p-2">
      <DropdownMenu modal={false} onOpenChange={handleOpenChange}>
        <DropdownMenuTrigger asChild>
          <Button
            ref={triggerRef}
            variant="ghost"
            aria-label={t('Workspace and account menu')}
            title={`${currentWorkspace.name} · ${nickname}`}
            {...triggerProps}
            className={cn(
              'data-[state=open]:bg-accent h-auto w-full justify-start gap-2.5 px-2 py-2 text-left',
              props.isCollapsed && 'justify-center px-0'
            )}
          >
            {avatar}
            {!props.isCollapsed && (
              <>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm font-medium">
                    {currentWorkspace.name}
                  </span>
                  <span className="text-muted-foreground block truncate text-xs font-normal">
                    {nickname}
                  </span>
                </span>
                <LuChevronsUpDown
                  className="text-muted-foreground h-3.5 w-3.5 shrink-0"
                  aria-hidden
                />
              </>
            )}
          </Button>
        </DropdownMenuTrigger>

        <DropdownMenuContent
          container={props.menuPortalContainer}
          {...contentProps}
          side="top"
          align="start"
          sideOffset={8}
          collisionPadding={12}
          className="max-h-[var(--radix-dropdown-menu-content-available-height)] w-64 max-w-[calc(100vw-24px)] overflow-y-auto rounded-lg p-1.5 shadow-xl"
        >
          <DropdownMenuSub>
            <DropdownMenuSubTrigger className={cn(rowClass, 'py-2')}>
              <span
                className="bg-foreground text-background flex h-8 w-8 shrink-0 items-center justify-center rounded-md text-xs font-semibold"
                aria-hidden
              >
                {currentWorkspace.name.substring(0, 2).toUpperCase()}
              </span>
              <span className="min-w-0 flex-1">
                <span
                  className="block truncate font-medium"
                  title={currentWorkspace.name}
                >
                  {currentWorkspace.name}
                </span>
                <span className={cn(hintClass, 'block')}>
                  {t('Switch workspace')}
                </span>
              </span>
            </DropdownMenuSubTrigger>
            <DropdownMenuPortal container={props.menuPortalContainer}>
              <DropdownMenuSubContent
                collisionPadding={12}
                className="max-h-[min(20rem,var(--radix-dropdown-menu-content-available-height))] max-w-[calc(100vw-24px)] overflow-y-auto"
              >
                <DropdownMenuRadioGroup value={workspaceId}>
                  {userInfo?.workspaces.map(({ workspace }) => (
                    <DropdownMenuRadioItem
                      key={workspace.id}
                      value={workspace.id}
                      disabled={switchWorkspaceMutation.isPending}
                      onSelect={async () => {
                        if (workspace.id === workspaceId) return;
                        try {
                          await switchWorkspaceMutation.mutateAsync({
                            workspaceId: workspace.id,
                          });
                          changeUserCurrentWorkspace(workspace.id);
                        } catch (err) {
                          showErrorToast(err);
                        }
                      }}
                    >
                      <span
                        className="max-w-56 truncate"
                        title={workspace.name}
                      >
                        {workspace.name}
                      </span>
                    </DropdownMenuRadioItem>
                  ))}
                </DropdownMenuRadioGroup>
              </DropdownMenuSubContent>
            </DropdownMenuPortal>
          </DropdownMenuSub>
          <DropdownMenuItem
            className={rowClass}
            onSelect={() => {
              openingNewWorkspaceDialogRef.current = true;
              setShowNewWorkspaceDialog(true);
            }}
          >
            <LuPlus className={iconClass} aria-hidden />
            {t('Create Workspace')}
          </DropdownMenuItem>
          <DropdownMenuItem
            className={rowClass}
            onSelect={() => {
              navigate({ to: '/settings' });
              props.onNavigate?.();
            }}
          >
            <LuSettings className={iconClass} aria-hidden />
            {t('Settings')}
          </DropdownMenuItem>

          <DropdownMenuSeparator />

          <DropdownMenuItem
            className={cn(rowClass, 'py-2')}
            onSelect={() => {
              navigate({ to: '/settings/profile' });
              props.onNavigate?.();
            }}
          >
            {renderAvatar('sm')}
            <span className="min-w-0 flex-1">
              <span className="block truncate font-medium" title={nickname}>
                {nickname}
              </span>
              <span className={cn(hintClass, 'block')}>{t('Profile')}</span>
            </span>
          </DropdownMenuItem>
          <DropdownMenuItem
            className={rowClass}
            onSelect={() => {
              navigate({ to: '/settings/apiKey' });
              props.onNavigate?.();
            }}
          >
            <LuKeyRound className={iconClass} aria-hidden />
            {t('Api Keys')}
          </DropdownMenuItem>
          <DropdownMenuItem
            className={rowClass}
            onSelect={() => {
              navigate({ to: '/settings/notifications' });
              props.onNavigate?.();
            }}
          >
            <LuBell className={iconClass} aria-hidden />
            {t('Notifications')}
          </DropdownMenuItem>

          <DropdownMenuSub>
            <DropdownMenuSubTrigger className={rowClass}>
              <LuLanguages className={iconClass} aria-hidden />
              <span className="flex-1">{t('Language')}</span>
              <span className={hintClass}>{languageLabel}</span>
            </DropdownMenuSubTrigger>
            <DropdownMenuPortal container={props.menuPortalContainer}>
              <DropdownMenuSubContent
                collisionPadding={12}
                className={subContentClass}
              >
                <DropdownMenuRadioGroup
                  value={i18n.language ?? 'en'}
                  onValueChange={setLanguage}
                >
                  {languages.map((language) => (
                    <DropdownMenuRadioItem
                      key={language.key}
                      value={language.key}
                    >
                      {language.label}
                    </DropdownMenuRadioItem>
                  ))}
                </DropdownMenuRadioGroup>
              </DropdownMenuSubContent>
            </DropdownMenuPortal>
          </DropdownMenuSub>

          <DropdownMenuSub>
            <DropdownMenuSubTrigger className={rowClass}>
              <LuSunMoon className={iconClass} aria-hidden />
              <span className="flex-1">{t('Theme')}</span>
              <span className={hintClass}>{themeLabel}</span>
            </DropdownMenuSubTrigger>
            <DropdownMenuPortal container={props.menuPortalContainer}>
              <DropdownMenuSubContent
                collisionPadding={12}
                className={subContentClass}
              >
                <DropdownMenuRadioGroup
                  value={colorScheme}
                  onValueChange={handleChangeColorSchema}
                >
                  <DropdownMenuRadioItem value={'system'}>
                    {t('System')}
                  </DropdownMenuRadioItem>
                  <DropdownMenuRadioItem value={'dark'}>
                    {t('Dark')}
                  </DropdownMenuRadioItem>
                  <DropdownMenuRadioItem value={'light'}>
                    {t('Light')}
                  </DropdownMenuRadioItem>
                </DropdownMenuRadioGroup>
              </DropdownMenuSubContent>
            </DropdownMenuPortal>
          </DropdownMenuSub>

          <DropdownMenuSeparator />

          <DropdownMenuItem
            className={rowClass}
            onClick={() => window.open('https://tianji.dev/docs/intro')}
          >
            <LuBookOpen className={iconClass} aria-hidden />
            {t('Document')}
            {externalIcon}
          </DropdownMenuItem>

          <DropdownMenuSub>
            <DropdownMenuSubTrigger className={rowClass}>
              <LuMessagesSquare className={iconClass} aria-hidden />
              {t('Community')}
            </DropdownMenuSubTrigger>
            <DropdownMenuPortal container={props.menuPortalContainer}>
              <DropdownMenuSubContent
                collisionPadding={12}
                className={subContentClass}
              >
                <DropdownMenuItem
                  className="gap-2.5"
                  onClick={() => window.open('https://discord.gg/8Vv47wAEej')}
                >
                  {t('Join Discord')}
                  {externalIcon}
                </DropdownMenuItem>

                <DropdownMenuItem
                  className="gap-2.5"
                  onClick={() => window.open('https://twitter.com/moonrailgun')}
                >
                  {t('Follow Twitter')}
                  {externalIcon}
                </DropdownMenuItem>
              </DropdownMenuSubContent>
            </DropdownMenuPortal>
          </DropdownMenuSub>

          <DropdownMenuSeparator />

          <div className="text-muted-foreground flex items-center justify-between px-2 py-1 text-xs">
            <span>{t('Tianji')}</span>
            <span className="tabular-nums">v{version}</span>
          </div>
        </DropdownMenuContent>
      </DropdownMenu>
      <CreateWorkspaceDialog
        returnFocusRef={triggerRef}
        open={showNewWorkspaceDialog}
        onOpenChange={setShowNewWorkspaceDialog}
      />
    </div>
  );
});
UserConfig.displayName = 'UserConfig';
