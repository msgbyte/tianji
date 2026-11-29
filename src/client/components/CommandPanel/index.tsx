import React, { useMemo, useState } from 'react';
import {
  Command,
  CommandDialog,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  CommandSeparator,
} from '@/components/ui/command';
import {
  LuBellDot,
  LuSquareKanban,
  LuKeyRound,
  LuSearch,
  LuCircleUserRound,
  LuFileChartPie,
  LuMonitorDot,
  LuWifi,
  LuSquareActivity,
} from 'react-icons/lu';
import { RiSurveyLine } from 'react-icons/ri';

import { NavigateOptions, useNavigate } from '@tanstack/react-router';
import { useHotkeys } from 'react-hotkeys-hook';
import { useEvent } from '@/hooks/useEvent';
import { useCommandState } from 'cmdk';
import { useTranslation } from '@i18next-toolkit/react';
import { trpc } from '@/api/trpc';
import { useCurrentWorkspaceId } from '@/store/user';
import { Button } from '../ui/button';
import { Tooltip, TooltipContent, TooltipTrigger } from '../ui/tooltip';
import { CommandType, useCommandPanelStore } from './store';
import { recordEvent } from '@/utils/tracker';
import { useWatch } from '@/hooks/useWatch';
import { useWorkspaceNavigation } from '../layout/useWorkspaceNavigation';
import { DialogTitle } from '../ui/dialog';

interface CommandPanelProps {
  isCollapsed: boolean;
}
export const CommandPanel: React.FC<CommandPanelProps> = React.memo((props) => {
  const [open, setOpen] = useState(false);
  const navigate = useNavigate();
  const { t } = useTranslation();
  const navigation = useWorkspaceNavigation();
  const commands = useCommandPanelStore((state) => state.commands);
  const currentPageCommands = useMemo(
    () => Object.entries(commands),
    [commands]
  );

  useWatch([open], () => {
    if (open) {
      recordEvent('command_panel_open');
    }
  });

  const handleJump = useEvent((options: NavigateOptions) => {
    return () => {
      setOpen(false);
      navigate(options);
    };
  });

  // Handle keyboard shortcut Cmd+K / Ctrl+K to toggle command panel
  useHotkeys(
    'mod+k',
    (event) => {
      event.preventDefault();
      setOpen((open) => !open);
    },
    { enableOnFormTags: true }
  );

  return (
    <>
      {props.isCollapsed ? (
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              variant="ghost"
              size="icon"
              Icon={LuSearch}
              aria-label={t('Search and quick jump')}
              onClick={() => setOpen(true)}
            />
          </TooltipTrigger>
          <TooltipContent side="right" className="flex items-center gap-4">
            {t('Search and quick jump')}
            <span className="ml-1 rounded bg-black/10 px-1 py-0.5">
              Ctrl / ⌘ K
            </span>
          </TooltipContent>
        </Tooltip>
      ) : (
        <Button
          className="text-muted-foreground w-full !justify-start gap-2"
          variant="outline"
          size="sm"
          Icon={LuSearch}
          onClick={() => setOpen(true)}
        >
          <span>{t('Search')}</span>
          <kbd className="text-muted-foreground ml-auto rounded border px-1 text-[10px]">
            ⌘ K
          </kbd>
        </Button>
      )}

      <CommandDialog open={open} onOpenChange={setOpen}>
        <DialogTitle className="sr-only">
          {t('Search and quick jump')}
        </DialogTitle>
        <Command loop={true}>
          <CommandInput placeholder={t('Type a command or search...')} />
          <CommandList>
            {currentPageCommands.length === 0 && (
              <CommandEmpty>{t('No results found.')}</CommandEmpty>
            )}

            <CommandPanelSearchGroup handleJump={handleJump} />
            {currentPageCommands.length > 0 && (
              <CommandGroup heading={t('Current Page')} forceMount={true}>
                {currentPageCommands.map(([key, command]) => (
                  <CurrentPageCommandItem
                    key={key}
                    command={command}
                    onSelect={() => setOpen(false)}
                  />
                ))}
              </CommandGroup>
            )}
            {navigation.map((group) => (
              <CommandGroup key={group.title} heading={group.title}>
                {group.links.map((link) => (
                  <CommandItem
                    key={link.to}
                    onSelect={() => {
                      setOpen(false);
                      navigate({ to: link.resourceTo ?? link.to });
                    }}
                  >
                    <link.icon className="mr-2 h-4 w-4" />
                    {link.title}
                  </CommandItem>
                ))}
              </CommandGroup>
            ))}
            <CommandSeparator />
            <CommandGroup heading={t('Settings')}>
              <CommandItem
                onSelect={handleJump({
                  to: '/settings/profile',
                })}
              >
                <LuCircleUserRound className="mr-2 h-4 w-4" />
                <span>{t('Profile')}</span>
              </CommandItem>
              <CommandItem
                onSelect={handleJump({
                  to: '/settings/notifications',
                })}
              >
                <LuBellDot className="mr-2 h-4 w-4" />
                <span>{t('Notifications')}</span>
              </CommandItem>
              <CommandItem
                onSelect={handleJump({
                  to: '/settings/apiKey',
                })}
              >
                <LuKeyRound className="mr-2 h-4 w-4" />
                <span>{t('Api Key')}</span>
              </CommandItem>
              <CommandItem
                onSelect={handleJump({
                  to: '/settings/usage',
                })}
              >
                <LuSquareKanban className="mr-2 h-4 w-4" />
                <span>{t('Usage')}</span>
              </CommandItem>
            </CommandGroup>
          </CommandList>
        </Command>
      </CommandDialog>
    </>
  );
});
CommandPanel.displayName = 'CommandPanel';

export const CurrentPageCommandItem: React.FC<{
  command: CommandType;
  onSelect: () => void;
}> = React.memo(({ command, onSelect }) => {
  const text = useCommandState((state) => state.search);
  const label =
    typeof command.label === 'function' ? command.label(text) : command.label;

  return (
    <CommandItem
      forceMount={true}
      value={label}
      onSelect={() => {
        command.handler(text);
        onSelect();
      }}
    >
      {label}
    </CommandItem>
  );
});

interface CommandPanelSearchGroupProps {
  handleJump: (options: NavigateOptions) => () => void;
}
export const CommandPanelSearchGroup: React.FC<CommandPanelSearchGroupProps> =
  React.memo((props) => {
    const handleJump = props.handleJump;
    const search = useCommandState((state) => state.search);
    const workspaceId = useCurrentWorkspaceId();
    const { t } = useTranslation();
    const { data: websites = [] } = trpc.website.all.useQuery({
      workspaceId,
    });
    const { data: monitors = [] } = trpc.monitor.all.useQuery({
      workspaceId,
    });
    const { data: telemetryList = [] } = trpc.telemetry.all.useQuery({
      workspaceId,
    });
    const { data: pages = [] } = trpc.page.getAllPages.useQuery({
      workspaceId,
      type: 'status',
    });
    const { data: surveys = [] } = trpc.survey.all.useQuery({
      workspaceId,
    });
    const { data: feedChannels = [] } = trpc.feed.channels.useQuery({
      workspaceId,
    });

    if (!search) {
      return null;
    }

    return (
      <CommandGroup heading={t('Search')}>
        {websites.map((w) => (
          <CommandItem
            key={w.id}
            value={w.id}
            keywords={[w.name, w.id]}
            onSelect={handleJump({
              to: '/website/$websiteId',
              params: {
                websiteId: w.id,
              },
            })}
          >
            <LuFileChartPie className="mr-2 h-4 w-4" />
            {w.name}
          </CommandItem>
        ))}
        {monitors.map((m) => (
          <CommandItem
            key={m.id}
            value={m.id}
            keywords={[m.name, m.id]}
            onSelect={handleJump({
              to: '/monitor/$monitorId',
              params: {
                monitorId: m.id,
              },
            })}
          >
            <LuMonitorDot className="mr-2 h-4 w-4" />
            {m.name}
          </CommandItem>
        ))}
        {telemetryList.map((t) => (
          <CommandItem
            key={t.id}
            value={t.id}
            keywords={[t.name, t.id]}
            onSelect={handleJump({
              to: '/telemetry/$telemetryId',
              params: {
                telemetryId: t.id,
              },
            })}
          >
            <LuWifi className="mr-2 h-4 w-4" />
            {t.name}
          </CommandItem>
        ))}
        {pages.map((p) => (
          <CommandItem
            key={p.id}
            value={p.id}
            keywords={[p.title, p.id]}
            onSelect={handleJump({
              to: '/page/$slug',
              params: {
                slug: p.slug,
              },
            })}
          >
            <LuFileChartPie className="mr-2 h-4 w-4" />
            {p.title}
          </CommandItem>
        ))}
        {surveys.map((s) => (
          <CommandItem
            key={s.id}
            value={s.id}
            keywords={[s.name, s.id]}
            onSelect={handleJump({
              to: '/survey/$surveyId',
              params: {
                surveyId: s.id,
              },
            })}
          >
            <RiSurveyLine className="mr-2 h-4 w-4" />
            {s.name}
          </CommandItem>
        ))}
        {feedChannels.map((channel) => (
          <CommandItem
            key={channel.id}
            value={channel.id}
            keywords={[channel.name, channel.id]}
            onSelect={handleJump({
              to: '/feed/$channelId',
              params: {
                channelId: channel.id,
              },
            })}
          >
            <LuSquareActivity className="mr-2 h-4 w-4" />
            {channel.name}
          </CommandItem>
        ))}
      </CommandGroup>
    );
  });
CommandPanelSearchGroup.displayName = 'CommandPanelSearchGroup';
