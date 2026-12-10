import React, { useEffect, useMemo, useState } from 'react';
import { useTranslation } from '@i18next-toolkit/react';
import {
  trpc,
  type AppRouterInput,
  type AppRouterOutput,
} from '@/api/trpc';
import { useCurrentWorkspaceId } from '@/store/user';
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/ui/card';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Badge } from '@/components/ui/badge';
import { PopoverTrigger } from '@/components/ui/popover';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import {
  DataTable,
  createColumnHelper,
  type ColumnDef,
} from '@/components/DataTable';
import { DropdownSelect } from '@/components/insights/DropdownSelect';
import { CodeBlock } from '@/components/CodeBlock';
import { PaginationControls } from '@/components/PaginationControls';
import { Loading } from '@/components/Loading';
import { cn } from '@/utils/style';
import { LuCheck, LuChevronDown } from 'react-icons/lu';

type UserFilter = AppRouterInput['application']['users']['filter'];
type ApplicationUserRow =
  AppRouterOutput['application']['users']['items'][number];

const pageSize = 20;
const columnHelper = createColumnHelper<ApplicationUserRow>();

function getPropertyEntries(properties: unknown): [string, unknown][] {
  if (
    !properties ||
    typeof properties !== 'object' ||
    Array.isArray(properties)
  ) {
    return [];
  }

  return Object.entries(properties as Record<string, unknown>);
}

function formatPropertyValue(value: unknown): string {
  if (value === null) {
    return 'null';
  }
  if (typeof value === 'object') {
    return JSON.stringify(value);
  }
  return String(value);
}

function getPropertyValueType(value: unknown): string {
  if (value === null) {
    return 'null';
  }
  if (Array.isArray(value)) {
    return 'array';
  }
  return typeof value;
}

const ApplicationUserRowExpandView: React.FC<{ row: ApplicationUserRow }> =
  React.memo(({ row }) => {
    const { t } = useTranslation();
    const entries = useMemo(
      () => getPropertyEntries(row.properties),
      [row.properties]
    );
    const formattedJson = useMemo(
      () => JSON.stringify(row.properties ?? {}, null, 2),
      [row.properties]
    );

    return (
      <div className="p-2">
        <Tabs defaultValue="properties">
          <TabsList>
            <TabsTrigger value="properties">
              {t('Properties')}
              <span className="text-muted-foreground ml-1.5 text-xs tabular-nums">
                ({entries.length})
              </span>
            </TabsTrigger>
            <TabsTrigger value="json">{t('JSON')}</TabsTrigger>
          </TabsList>

          <TabsContent value="properties" className="mt-3">
            {entries.length === 0 ? (
              <div className="text-muted-foreground rounded-md border border-dashed py-6 text-center text-sm">
                {t('No Data')}
              </div>
            ) : (
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
                {entries.map(([key, val]) => (
                  <div
                    key={key}
                    className="bg-muted/40 rounded-md border px-3 py-2"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-muted-foreground break-all font-mono text-xs">
                        {key}
                      </span>
                      <span className="text-muted-foreground/70 shrink-0 font-mono text-[11px]">
                        {getPropertyValueType(val)}
                      </span>
                    </div>
                    <div className="mt-1 break-all font-mono text-sm">
                      {formatPropertyValue(val)}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </TabsContent>

          <TabsContent value="json" className="mt-3">
            <CodeBlock code={formattedJson} />
          </TabsContent>
        </Tabs>
      </div>
    );
  });
ApplicationUserRowExpandView.displayName = 'ApplicationUserRowExpandView';

export function ApplicationUsers({ applicationId }: { applicationId: string }) {
  const { t } = useTranslation();
  const workspaceId = useCurrentWorkspaceId();
  const [field, setField] = useState('');
  const [fieldSearch, setFieldSearch] = useState('');
  const [fieldOpen, setFieldOpen] = useState(false);
  const [valueType, setValueType] = useState('boolean');
  const [value, setValue] = useState('true');
  const [filter, setFilter] = useState<UserFilter>();
  const [page, setPage] = useState(1);
  const fields = trpc.application.userFields.useQuery({
    workspaceId,
    applicationId,
  });
  const users = trpc.application.users.useQuery({
    workspaceId,
    applicationId,
    page,
    pageSize,
    filter,
  });
  const validValue =
    valueType !== 'number' ||
    (value.trim() !== '' && Number.isFinite(Number(value)));
  const busy = users.isFetching || fields.isFetching;

  const fieldOptions = useMemo(
    () => (fields.data ?? []).map((name) => ({ name })),
    [fields.data]
  );

  const columns = useMemo(() => {
    const cols: ColumnDef<ApplicationUserRow, any>[] = [
      columnHelper.accessor('userId', {
        header: t('User ID'),
        size: 260,
        meta: {
          className: 'max-w-72 whitespace-normal break-all',
        },
        cell: (props) => <span className="font-mono">{props.getValue()}</span>,
      }),
    ];

    if (filter) {
      cols.push(
        columnHelper.display({
          id: 'filteredField',
          header: filter.field,
          size: 160,
          meta: {
            className: 'max-w-64 whitespace-normal break-all',
          },
          cell: () => (
            <span className="font-mono">{JSON.stringify(filter.value)}</span>
          ),
        })
      );
    }

    cols.push(
      columnHelper.accessor('updatedAt', {
        header: t('Last identified'),
        size: 190,
        cell: (props) => (
          <span className="tabular-nums">
            {new Date(props.getValue()).toLocaleString()}
          </span>
        ),
      }),
      columnHelper.display({
        id: 'properties',
        header: t('Identify properties'),
        size: 320,
        meta: {
          className: 'whitespace-normal',
        },
        cell: (props) => {
          const entries = getPropertyEntries(props.row.original.properties);

          if (entries.length === 0) {
            return <span className="text-muted-foreground">-</span>;
          }

          const previewEntries = entries.slice(0, 3);
          const remaining = entries.length - previewEntries.length;

          return (
            <button
              type="button"
              onClick={props.row.getToggleExpandedHandler()}
              aria-expanded={props.row.getIsExpanded()}
              className="focus-visible:ring-ring flex flex-wrap items-center gap-1.5 rounded text-left transition-opacity hover:opacity-80 focus-visible:outline-none focus-visible:ring-1"
            >
              {previewEntries.map(([key, val]) => (
                <Badge
                  key={key}
                  variant="secondary"
                  className="max-w-48 gap-1 overflow-hidden px-2 py-0.5 font-mono text-xs font-normal"
                >
                  <span className="text-muted-foreground shrink-0">{key}:</span>
                  <span className="min-w-0 truncate">
                    {formatPropertyValue(val)}
                  </span>
                </Badge>
              ))}
              {remaining > 0 && (
                <Badge
                  variant="outline"
                  className="text-muted-foreground px-2 py-0.5 font-mono text-xs font-normal"
                >
                  +{remaining}
                </Badge>
              )}
            </button>
          );
        },
      })
    );

    return cols;
  }, [t, filter]);

  useEffect(() => {
    if (users.data) {
      const lastPage = Math.max(1, users.data.totalPages);
      if (page > lastPage) setPage(lastPage);
    }
  }, [users.data, page]);

  function applyFilter(event: React.FormEvent) {
    event.preventDefault();
    if (!field || !validValue) return;
    setFilter({
      field,
      value:
        valueType === 'boolean'
          ? value === 'true'
          : valueType === 'number'
            ? Number(value)
            : valueType === 'null'
              ? null
              : value,
    });
    setPage(1);
  }

  return (
    <Card>
      <CardHeader>
        <div className="flex items-center justify-between gap-4">
          <CardTitle>{t('User properties')}</CardTitle>
          <Button
            variant="outline"
            disabled={busy}
            onClick={() => {
              void fields.refetch();
              void users.refetch();
            }}
          >
            {t('Refresh')}
          </Button>
        </div>
        <CardDescription>
          {t(
            'Count each user ID once using its latest Identify properties. These totals include all identified users, regardless of the overview date range.'
          )}
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-6">
        <div className="space-y-2">
          <form
            onSubmit={applyFilter}
            className="flex flex-wrap items-end gap-2"
          >
            <div className="w-full space-y-1 sm:w-64">
              <label htmlFor="identify-field" className="text-sm font-medium">
                {t('Identify field')}
              </label>
              <DropdownSelect
                open={fieldOpen}
                onOpenChange={(open) => {
                  setFieldOpen(open);
                  if (!open) {
                    setFieldSearch('');
                  }
                }}
                dropdownSize="default"
                filterText={fieldSearch}
                list={fieldOptions}
                value={field}
                allowCustomInput={true}
                onSelect={(name) => {
                  setField(name);
                  setFieldSearch('');
                }}
                dropdownHeader={
                  <div className="mb-2">
                    <Input
                      autoFocus
                      maxLength={500}
                      placeholder={t('Search...')}
                      aria-label={t('Search fields')}
                      value={fieldSearch}
                      onChange={(event) => setFieldSearch(event.target.value)}
                      onKeyDown={(event) => {
                        if (
                          event.key !== 'Enter' ||
                          event.nativeEvent.isComposing
                        ) {
                          return;
                        }
                        event.preventDefault();
                        const trimmed = fieldSearch.trim();
                        if (!trimmed) return;
                        setField(trimmed);
                        setFieldSearch('');
                        setFieldOpen(false);
                      }}
                    />
                  </div>
                }
                renderItem={(item) => (
                  <div className="flex w-full min-w-0 items-center justify-between gap-2">
                    <span className="truncate font-mono text-xs">
                      {item.name}
                    </span>
                    {field === item.name && (
                      <LuCheck className="h-3.5 w-3.5 shrink-0 opacity-70" />
                    )}
                  </div>
                )}
              >
                <PopoverTrigger asChild>
                  <button
                    id="identify-field"
                    type="button"
                    role="combobox"
                    aria-expanded={fieldOpen}
                    aria-describedby="identify-field-hint"
                    className={cn(
                      'border-input ring-offset-background focus-visible:ring-ring flex h-9 w-full items-center justify-between gap-2 whitespace-nowrap rounded-md border bg-transparent px-3 py-2 text-sm shadow-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-offset-2',
                      !field && 'text-muted-foreground'
                    )}
                  >
                    <span className={cn('truncate', field && 'font-mono')}>
                      {field || t('Select or enter a field')}
                    </span>
                    <LuChevronDown className="h-4 w-4 shrink-0 opacity-50" />
                  </button>
                </PopoverTrigger>
              </DropdownSelect>
            </div>
            <span className="text-muted-foreground py-2 text-sm">
              {t('equals')}
            </span>
            <div className="w-36 space-y-1">
              <label htmlFor="identify-type" className="text-sm font-medium">
                {t('Value type')}
              </label>
              <Select
                value={valueType}
                onValueChange={(type) => {
                  setValueType(type);
                  setValue(type === 'boolean' ? 'true' : '');
                }}
              >
                <SelectTrigger id="identify-type">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="boolean">{t('Boolean')}</SelectItem>
                  <SelectItem value="string">{t('String')}</SelectItem>
                  <SelectItem value="number">{t('Number')}</SelectItem>
                  <SelectItem value="null">{t('Null')}</SelectItem>
                </SelectContent>
              </Select>
            </div>
            {valueType !== 'null' && (
              <div className="w-full space-y-1 sm:w-48">
                <label htmlFor="identify-value" className="text-sm font-medium">
                  {t('Value')}
                </label>
                {valueType === 'boolean' ? (
                  <Select value={value} onValueChange={setValue}>
                    <SelectTrigger id="identify-value">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="true">true</SelectItem>
                      <SelectItem value="false">false</SelectItem>
                    </SelectContent>
                  </Select>
                ) : (
                  <Input
                    id="identify-value"
                    value={value}
                    maxLength={500}
                    type={valueType === 'number' ? 'number' : 'text'}
                    step="any"
                    onChange={(event) => setValue(event.target.value)}
                  />
                )}
              </div>
            )}
            <Button
              type="submit"
              disabled={!field || !validValue || users.isFetching}
            >
              {t('Apply filter')}
            </Button>
            {filter && (
              <Button
                variant="ghost"
                type="button"
                onClick={() => {
                  setFilter(undefined);
                  setPage(1);
                }}
              >
                {t('Clear filter')}
              </Button>
            )}
          </form>
          <p id="identify-field-hint" className="text-muted-foreground text-sm">
            {t(
              'Suggestions come from recently identified users. You can also enter a field name.'
            )}
          </p>
        </div>

        {fields.isError && (
          <p role="alert" className="text-destructive text-sm">
            {t(
              'Could not load field suggestions. Enter a field name to filter.'
            )}
          </p>
        )}
        {users.isError ? (
          <p role="alert" className="text-destructive text-sm">
            {t('Could not load users. Please try refreshing.')}
          </p>
        ) : users.isLoading ? (
          <Loading />
        ) : (
          users.data && (
            <>
              <div
                className="flex flex-wrap items-start gap-8"
                aria-live="polite"
              >
                <div>
                  <p className="text-muted-foreground text-sm">
                    {t('Matching users')}
                  </p>
                  <p className="text-3xl font-semibold tabular-nums">
                    {users.data.total.toLocaleString()}
                  </p>
                  <p className="text-muted-foreground mt-1 break-all text-xs">
                    {filter
                      ? `${filter.field} = ${JSON.stringify(filter.value)}`
                      : t('All identified users')}
                  </p>
                </div>
                <div>
                  <p className="text-muted-foreground text-sm">
                    {t('Identified users')}
                  </p>
                  <p className="text-3xl font-semibold tabular-nums">
                    {users.data.identifiedTotal.toLocaleString()}
                  </p>
                </div>
              </div>
              {users.data.items.length === 0 ? (
                <div className="text-muted-foreground rounded-md border border-dashed p-8 text-center text-sm">
                  {users.data.identifiedTotal === 0
                    ? t(
                        'No identified users yet. Send Identify with a stable id or userId and the fields you want to count.'
                      )
                    : t('No users match this filter.')}
                </div>
              ) : (
                <div className="w-0 min-w-full">
                  <DataTable
                    columns={columns}
                    data={users.data.items}
                    getRowId={(row) => row.userId}
                    ExpandComponent={ApplicationUserRowExpandView}
                  />
                </div>
              )}
              {users.data.total > users.data.totalPages * pageSize && (
                <p className="text-muted-foreground text-sm">
                  {t(
                    'Showing the first {{num}} matching users. Counts include all matches.',
                    {
                      num: (users.data.totalPages * pageSize).toLocaleString(),
                    }
                  )}
                </p>
              )}
              <PaginationControls
                page={page}
                totalPages={users.data.totalPages}
                onPageChange={setPage}
                disabled={users.isFetching}
              />
            </>
          )
        )}
      </CardContent>
    </Card>
  );
}
