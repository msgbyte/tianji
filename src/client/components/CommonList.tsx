import React, { ComponentProps } from 'react';
import type { IFuseOptions } from 'fuse.js';
import { ScrollArea } from './ui/scroll-area';
import { cn } from '@/utils/style';
import { Badge } from './ui/badge';
import { useNavigate, useRouterState } from '@tanstack/react-router';
import { LuLayers, LuPlus, LuSearch } from 'react-icons/lu';
import { Button } from './ui/button';
import { Input } from './ui/input';
import { useFuseSearch } from '@/hooks/useFuseSearch';
import { Empty } from 'antd';
import { globalEventBus } from '@/utils/event';
import { Spinner } from './ui/spinner';
import { formatNumber } from '@/utils/common';
import { useTranslation } from '@i18next-toolkit/react';
import { Link } from '@tanstack/react-router';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from './ui/table';

export interface CommonListItem {
  id: string;
  title: string;
  group?: string;
  number?: number;
  content?: React.ReactNode;
  tags?: (string | React.ReactElement)[];
  href: string;
}

interface CommonListProps {
  isLoading?: boolean;
  isFiltered?: boolean;
  hasSearch?: boolean;
  direction?: 'horizontal' | 'vertical';
  variant?: 'list' | 'table';
  tagsLabel?: string;
  contentLabel?: string;
  numberLabel?: string;
  items: CommonListItem[];
  beforeContent?: React.ReactNode;
  emptyDescription?: React.ReactNode;
  onCreate?: () => void;
}

function getReactNodeText(node: React.ReactNode): string {
  if (typeof node === 'string' || typeof node === 'number') {
    return String(node);
  }
  if (Array.isArray(node)) {
    return node.map(getReactNodeText).filter(Boolean).join(' ');
  }
  if (React.isValidElement<{ children?: React.ReactNode }>(node)) {
    return getReactNodeText(node.props.children);
  }
  return '';
}

const COMMON_LIST_SEARCH_OPTIONS: IFuseOptions<CommonListItem> = {
  keys: [
    {
      name: 'title',
      weight: 1,
    },
    {
      name: 'id',
      weight: 0.6,
    },
    {
      name: 'tags',
      weight: 0.4,
      getFn: (item) =>
        item.tags
          ?.map((tag) => getReactNodeText(tag).trim())
          .filter(Boolean) ?? [],
    },
  ],
};

export const CommonList: React.FC<CommonListProps> = React.memo((props) => {
  const { direction = 'vertical' } = props;
  const { location } = useRouterState();
  const navigate = useNavigate();
  const { t } = useTranslation();

  const { searchText, setSearchText, searchResult } = useFuseSearch(
    props.items,
    COMMON_LIST_SEARCH_OPTIONS
  );

  const finalList = searchResult ?? props.items;
  const isTable = props.variant === 'table';
  const hasContent = props.items.some((item) => item.content != null);
  const hasTags = props.items.some((item) => item.tags?.length);
  const hasNumber = Boolean(props.numberLabel);

  const searchForm = (
    <form onSubmit={(event) => event.preventDefault()}>
      <div className="relative">
        <LuSearch className="text-muted-foreground absolute left-2 top-2.5 h-4 w-4" />
        <Input
          placeholder={t('Search')}
          aria-label={t('Search resources')}
          className="pl-8"
          value={searchText}
          onChange={(e) => setSearchText(e.target.value)}
        />
      </div>
    </form>
  );

  return (
    <div className="common-list flex h-full min-h-0 flex-col">
      {!isTable && props.hasSearch && (
        <div className="shrink-0 px-3 py-3">{searchForm}</div>
      )}

      <ScrollArea className="common-list-scroll min-h-0 flex-1">
        {isTable ? (
          <div className="min-w-0">
            {props.beforeContent}
            {props.hasSearch && props.items.length > 0 && (
              <div className="resource-section-heading !mt-0">
                <h2>
                  {t('All resources')}{' '}
                  <span className="text-muted-foreground ml-2 font-normal">
                    {props.items.length}
                  </span>
                </h2>
                {searchForm}
              </div>
            )}
            {!props.isLoading &&
            !props.isFiltered &&
            props.items.length === 0 ? (
              <div className="flex min-h-72 flex-col items-center justify-center px-4 py-12 text-center">
                <div className="bg-muted text-muted-foreground mb-5 rounded-xl p-3">
                  <LuLayers size={24} aria-hidden />
                </div>
                <h2 className="text-lg font-semibold">
                  {t('No resources yet')}
                </h2>
                <div className="text-muted-foreground mt-2 max-w-md text-sm leading-relaxed">
                  {props.emptyDescription}
                </div>
                {props.onCreate ? (
                  <Button
                    className="mt-6"
                    Icon={LuPlus}
                    onClick={props.onCreate}
                  >
                    {t('Create your first resource')}
                  </Button>
                ) : (
                  <p className="text-muted-foreground mt-4 max-w-md text-xs leading-relaxed">
                    {t(
                      'Ask a workspace member with write access to create a resource.'
                    )}
                  </p>
                )}
              </div>
            ) : (
              <div className="overflow-hidden rounded-lg border">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>{t('Name')}</TableHead>
                      {hasTags && (
                        <TableHead>
                          {props.tagsLabel ?? t('Type / status')}
                        </TableHead>
                      )}
                      {hasContent && (
                        <TableHead>
                          {props.contentLabel ?? t('Details')}
                        </TableHead>
                      )}
                      {hasNumber && (
                        <TableHead className="text-right">
                          {props.numberLabel}
                        </TableHead>
                      )}
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {finalList.map((item) => (
                      <TableRow
                        key={item.id}
                        onClick={() => {
                          globalEventBus.emit('commonListSelected');
                          navigate({ to: item.href });
                        }}
                      >
                        <TableCell className="min-w-44 py-4 font-medium">
                          <Link
                            to={item.href}
                            className="common-list-item rounded-sm focus-visible:underline"
                            onClick={() =>
                              globalEventBus.emit('commonListSelected')
                            }
                          >
                            {item.title}
                          </Link>
                        </TableCell>
                        {hasTags && (
                          <TableCell>
                            <div className="flex flex-wrap gap-1.5">
                              {item.tags?.map((tag) =>
                                React.isValidElement(tag) ? (
                                  tag
                                ) : (
                                  <Badge
                                    key={String(tag)}
                                    variant={getBadgeVariantFromLabel(
                                      String(tag)
                                    )}
                                  >
                                    {tag}
                                  </Badge>
                                )
                              )}
                            </div>
                          </TableCell>
                        )}
                        {hasContent && (
                          <TableCell>
                            <div className="text-muted-foreground min-w-36 max-w-md">
                              {item.content ?? '—'}
                            </div>
                          </TableCell>
                        )}
                        {hasNumber && (
                          <TableCell className="text-right tabular-nums">
                            {typeof item.number === 'number'
                              ? formatNumber(item.number)
                              : '—'}
                          </TableCell>
                        )}
                      </TableRow>
                    ))}
                    {(props.isLoading || finalList.length === 0) && (
                      <TableRow>
                        <TableCell
                          colSpan={
                            1 +
                            Number(hasTags) +
                            Number(hasContent) +
                            Number(hasNumber)
                          }
                          className="h-40 text-center"
                        >
                          {props.isLoading ? (
                            <Spinner size={24} className="mx-auto" />
                          ) : (
                            <Empty
                              description={
                                searchText
                                  ? t('No results found.')
                                  : props.emptyDescription
                              }
                            />
                          )}
                        </TableCell>
                      </TableRow>
                    )}
                  </TableBody>
                </Table>
              </div>
            )}
          </div>
        ) : (
          <div className="flex flex-col gap-1 px-2 py-2">
            {props.beforeContent}
            {props.isLoading && (
              <div className="flex justify-center py-8">
                <Spinner size={24} />
              </div>
            )}

            {finalList.length === 0 && !props.isLoading && (
              <Empty
                description={
                  searchText ? t('No results found.') : props.emptyDescription
                }
              />
            )}

            {finalList.map((item, index) => {
              const itemPath = item.href.split('?')[0];
              const isSelected =
                itemPath === location.pathname ||
                location.pathname.startsWith(`${itemPath}/`);
              const previousGroup = index > 0 ? finalList[index - 1]?.group : undefined;
              const showGroupHeader = Boolean(item.group && item.group !== previousGroup);

              return (
                <React.Fragment key={item.id}>
                  {showGroupHeader && (
                    <div
                      className={cn(
                        'text-muted-foreground px-3 pb-1 text-xs font-medium uppercase tracking-wider',
                        index === 0 ? 'pt-1' : 'pt-3'
                      )}
                    >
                      {item.group}
                    </div>
                  )}
                  <button
                    type="button"
                    aria-current={isSelected ? 'page' : undefined}
                    className={cn(
                      'common-list-item flex min-w-0 flex-col items-start gap-2 rounded-md border border-transparent px-3 py-2.5 text-left text-sm transition-colors',
                      'hover:bg-muted/60 focus-visible:bg-accent',
                      isSelected && 'border-border bg-muted/80'
                    )}
                    onClick={() => {
                      globalEventBus.emit('commonListSelected');
                      navigate({
                        to: item.href,
                      });
                    }}
                  >
                    <div
                      className={cn(
                        'flex w-full gap-2',
                        direction === 'vertical' && 'flex-col'
                      )}
                    >
                      <div
                        className={cn(
                          'flex items-center justify-between gap-1',
                          direction === 'vertical' && 'w-full',
                          direction === 'horizontal' &&
                            'flex-1 overflow-hidden text-ellipsis'
                        )}
                      >
                        <div className="min-w-0 truncate font-medium">
                          {item.title}
                        </div>

                        {typeof item.number === 'number' && (
                          <span
                            className="text-muted-foreground tabular-nums"
                            title={String(item.number)}
                          >
                            {formatNumber(item.number)}
                          </span>
                        )}
                      </div>

                      {item.content && (
                        <div
                          className={cn(
                            'text-muted-foreground line-clamp-2 text-xs',
                            direction === 'vertical' && 'w-full',
                            direction === 'horizontal' && 'flex-shrink-0'
                          )}
                        >
                          {item.content}
                        </div>
                      )}
                    </div>

                    {Array.isArray(item.tags) && item.tags.length > 0 ? (
                      <div className="flex flex-wrap items-center gap-1.5">
                        {item.tags.map((tag) =>
                          React.isValidElement(tag) ? (
                            tag
                          ) : (
                            <Badge
                              key={String(tag)}
                              variant={getBadgeVariantFromLabel(String(tag))}
                            >
                              {tag}
                            </Badge>
                          )
                        )}
                      </div>
                    ) : null}
                  </button>
                </React.Fragment>
              );
            })}
          </div>
        )}
      </ScrollArea>
    </div>
  );
});
CommonList.displayName = 'CommonList';

function getBadgeVariantFromLabel(
  label: string
): ComponentProps<typeof Badge>['variant'] {
  if (['work'].includes(String(label).toLowerCase())) {
    return 'default';
  }

  if (['personal'].includes(String(label).toLowerCase())) {
    return 'outline';
  }

  return 'secondary';
}
