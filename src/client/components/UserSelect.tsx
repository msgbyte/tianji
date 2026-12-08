import React, { useMemo, useState } from 'react';
import { useTranslation } from '@i18next-toolkit/react';
import { LuCheck, LuChevronDown, LuX } from 'react-icons/lu';
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@/components/ui/popover';
import { ScrollArea } from '@/components/ui/scroll-area';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { cn } from '@/utils/style';
import { isInternalAuthAddress } from '@/utils/common';

export interface UserSelectOption {
  id: string;
  username: string;
  nickname?: string | null;
  email?: string | null;
  avatar?: string | null;
}

interface UserSelectProps {
  users: UserSelectOption[];
  value?: string;
  onValueChange: (value: string) => void;
  placeholder?: string;
  disabled?: boolean;
  className?: string;
}

export function UserIdentity({ user }: { user: UserSelectOption }) {
  const name = user.nickname ?? user.username;

  return (
    <span className="flex min-w-0 items-center gap-2">
      <Avatar className="h-6 w-6">
        {user.avatar && <AvatarImage src={user.avatar} alt={name} />}
        <AvatarFallback delayMs={user.avatar ? undefined : 0}>
          {name.substring(0, 2).toUpperCase()}
        </AvatarFallback>
      </Avatar>
      <span className="truncate">{name}</span>
    </span>
  );
}

export const UserSelect: React.FC<UserSelectProps> = React.memo((props) => {
  const selectedUser = useMemo(
    () => props.users.find((user) => user.id === props.value),
    [props.users, props.value]
  );

  return (
    <Select
      value={props.value}
      onValueChange={props.onValueChange}
      disabled={props.disabled}
    >
      <SelectTrigger className={cn('h-10', props.className)}>
        <SelectValue placeholder={props.placeholder}>
          {selectedUser && <UserIdentity user={selectedUser} />}
        </SelectValue>
      </SelectTrigger>
      <SelectContent>
        {props.users.map((user) => (
          <SelectItem key={user.id} value={user.id}>
            <UserIdentity user={user} />
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
});

UserSelect.displayName = 'UserSelect';

interface UserMultiSelectProps {
  users: UserSelectOption[];
  value: string[];
  onValueChange: (value: string[]) => void;
  placeholder?: string;
  disabled?: boolean;
  loading?: boolean;
  className?: string;
  id?: string;
  'aria-describedby'?: string;
  'aria-invalid'?: boolean | 'true' | 'false';
}

export const UserMultiSelect = React.memo(
  React.forwardRef<HTMLDivElement, UserMultiSelectProps>((props, ref) => {
    const { t } = useTranslation();
    const {
      users,
      value,
      onValueChange,
      placeholder,
      disabled = false,
      loading = false,
      className,
      id,
      'aria-describedby': ariaDescribedBy,
      'aria-invalid': ariaInvalid,
    } = props;
    const [open, setOpen] = useState(false);
    const [searchText, setSearchText] = useState('');

    const handleOpenChange = (nextOpen: boolean) => {
      setOpen(nextOpen);
      if (!nextOpen) {
        setSearchText('');
      }
    };

    const userMap = useMemo(
      () => new Map(users.map((user) => [user.id, user])),
      [users]
    );

    const filteredUsers = useMemo(() => {
      const keyword = searchText.trim().toLowerCase();
      if (!keyword) {
        return users;
      }

      return users.filter(
        (user) =>
          ((!user.nickname?.trim() || !isInternalAuthAddress(user.username)) &&
            user.username.toLowerCase().includes(keyword)) ||
          user.nickname?.toLowerCase().includes(keyword) ||
          (!isInternalAuthAddress(user.email) &&
            user.email?.toLowerCase().includes(keyword)) ||
          user.id.toLowerCase().includes(keyword)
      );
    }, [users, searchText]);

    const isAllFilteredSelected = useMemo(
      () =>
        filteredUsers.length > 0 &&
        filteredUsers.every((user) => value.includes(user.id)),
      [filteredUsers, value]
    );

    const handleToggle = (userId: string) => {
      if (disabled) return;
      const next = value.includes(userId)
        ? value.filter((id) => id !== userId)
        : [...value, userId];
      onValueChange(next);
    };

    const handleRemove = (userId: string, event: React.MouseEvent) => {
      event.stopPropagation();
      if (disabled) return;
      onValueChange(value.filter((id) => id !== userId));
    };

    const handleSelectAll = () => {
      if (disabled) return;
      const merged = Array.from(
        new Set([...value, ...filteredUsers.map((user) => user.id)])
      );
      onValueChange(merged);
    };

    const handleClearAll = () => {
      if (disabled) return;
      onValueChange([]);
    };

    const triggerContent = (
      <div
        ref={ref}
        id={id}
        role="button"
        tabIndex={disabled ? -1 : 0}
        aria-disabled={disabled}
        aria-describedby={ariaDescribedBy}
        aria-invalid={ariaInvalid}
        aria-expanded={!disabled ? open : undefined}
        className={cn(
          'border-input bg-background ring-offset-background focus:ring-ring flex min-h-10 w-full items-center justify-between gap-2 rounded-md border px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-offset-2',
          disabled ? 'cursor-not-allowed opacity-60' : 'cursor-pointer',
          className
        )}
        onKeyDown={(event) => {
          if (
            !disabled &&
            event.target === event.currentTarget &&
            (event.key === 'Enter' || event.key === ' ')
          ) {
            event.preventDefault();
            handleOpenChange(!open);
          }
        }}
      >
        <div className="flex flex-1 flex-wrap items-center gap-1.5">
          {value.length > 0 ? (
            value.map((userId) => {
              const user = userMap.get(userId);
              const isFormerMember = !user && !loading;
              const label = user
                ? user.nickname?.trim() || user.username
                : isFormerMember
                  ? t('Former member ({{id}})', { id: userId })
                  : userId;

              return (
                <span
                  key={userId}
                  className={cn(
                    'inline-flex max-w-full items-center gap-1.5 rounded px-2 py-0.5 text-xs',
                    isFormerMember
                      ? 'bg-destructive/15 text-destructive'
                      : 'bg-secondary text-secondary-foreground'
                  )}
                >
                  {user ? (
                    <UserIdentity user={user} />
                  ) : (
                    <span className="truncate">{label}</span>
                  )}
                  {!disabled && (
                    <button
                      type="button"
                      aria-label={t('Remove {{name}}', { name: label })}
                      onClick={(event) => handleRemove(userId, event)}
                      className="hover:text-destructive flex-shrink-0"
                    >
                      <LuX className="h-3.5 w-3.5" />
                    </button>
                  )}
                </span>
              );
            })
          ) : (
            <span className="text-muted-foreground">
              {placeholder || t('All workspace members')}
            </span>
          )}
        </div>
        {!disabled && (
          <LuChevronDown className="h-4 w-4 flex-shrink-0 opacity-50" />
        )}
      </div>
    );

    if (disabled) {
      return triggerContent;
    }

    return (
      <Popover open={open} onOpenChange={handleOpenChange}>
        <PopoverTrigger asChild>{triggerContent}</PopoverTrigger>
        <PopoverContent className="w-80 p-0" align="start">
          <div className="flex flex-col">
            <div className="border-b p-2">
              <Input
                placeholder={t('Search members...')}
                value={searchText}
                onChange={(event) => setSearchText(event.target.value)}
                className="h-8"
              />
            </div>

            {users.length > 0 && (
              <div className="flex items-center justify-between border-b px-2 py-1.5">
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={handleSelectAll}
                  disabled={isAllFilteredSelected}
                >
                  <LuCheck className="mr-1.5 h-3.5 w-3.5" />
                  {t('Select All')}
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={handleClearAll}
                  disabled={value.length === 0}
                >
                  <LuX className="mr-1.5 h-3.5 w-3.5" />
                  {t('Clear All')}
                </Button>
              </div>
            )}

            <ScrollArea className="max-h-60">
              {filteredUsers.length === 0 ? (
                <div className="text-muted-foreground py-6 text-center text-sm">
                  {t('No workspace members found')}
                </div>
              ) : (
                <div className="space-y-1 p-2">
                  {filteredUsers.map((user) => {
                    const isSelected = value.includes(user.id);
                    const trimmedNickname = user.nickname?.trim();
                    const trimmedUsername = user.username.trim();
                    const showSecondaryText =
                      Boolean(trimmedNickname) &&
                      Boolean(trimmedUsername) &&
                      trimmedNickname !== trimmedUsername &&
                      !isInternalAuthAddress(trimmedUsername);
                    const secondaryText = trimmedUsername.includes('@')
                      ? trimmedUsername
                      : `@${trimmedUsername}`;

                    return (
                      <div
                        key={user.id}
                        role="option"
                        aria-selected={isSelected}
                        className="hover:bg-accent flex cursor-pointer items-center gap-2.5 rounded-sm px-2 py-1.5"
                        onClick={() => handleToggle(user.id)}
                      >
                        <Checkbox
                          checked={isSelected}
                          onCheckedChange={() => handleToggle(user.id)}
                          onClick={(event) => event.stopPropagation()}
                        />
                        <div className="min-w-0 flex-1">
                          <UserIdentity user={user} />
                          {showSecondaryText && (
                            <div className="text-muted-foreground truncate pl-8 text-xs">
                              {secondaryText}
                            </div>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </ScrollArea>
          </div>
        </PopoverContent>
      </Popover>
    );
  })
);

UserMultiSelect.displayName = 'UserMultiSelect';
