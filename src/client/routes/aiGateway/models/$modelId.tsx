import { Fragment, useMemo, useState } from 'react';
import { z } from 'zod';
import { createFileRoute, Link, useNavigate } from '@tanstack/react-router';
import { useTranslation } from '@i18next-toolkit/react';
import dayjs from 'dayjs';
import {
  LuArrowUpRight,
  LuChevronDown,
  LuChevronRight,
  LuCodeXml,
  LuCopy,
  LuGitBranch,
  LuInfo,
  LuPencil,
  LuPlug,
  LuRefreshCw,
  LuTrash,
  LuX,
} from 'react-icons/lu';
import { AppRouterOutput, defaultErrorHandler, trpc } from '@/api/trpc';
import { AlertConfirm } from '@/components/AlertConfirm';
import { CodeExample } from '@/components/CodeExample';
import { CommonHeader } from '@/components/CommonHeader';
import { CommonWrapper } from '@/components/CommonWrapper';
import { CopyableText } from '@/components/CopyableText';
import { ErrorTip } from '@/components/ErrorTip';
import { Loading } from '@/components/Loading';
import { MetricCard } from '@/components/MetricCard';
import {
  ModelStatusPill,
  ProviderBadge,
  RequestStatusPill,
} from '@/components/aiGateway/AIModelBadges';
import { AIModelDeployments } from '@/components/aiGateway/AIModelDeployments';
import { AIModelEditor } from '@/components/aiGateway/AIModelEditor';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Spinner } from '@/components/ui/spinner';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import {
  useCurrentWorkspaceId,
  useHasAdminPermission,
  useHasWritePermission,
} from '@/store/user';
import { formatNumber } from '@/utils/common';
import { cn } from '@/utils/style';

export const Route = createFileRoute('/aiGateway/models/$modelId')({
  validateSearch: z.object({
    requestId: z.string().optional(),
    tab: z.enum(['routing', 'requests', 'usage']).optional(),
  }),
  component: ModelDetails,
});

function ModelDetails() {
  const { t } = useTranslation();
  const workspaceId = useCurrentWorkspaceId();
  const { modelId } = Route.useParams();
  const { requestId, tab } = Route.useSearch();
  const key = { workspaceId, modelId };
  const model = trpc.aiModel.info.useQuery(key);
  const connections = trpc.aiModel.connections.useQuery({ workspaceId });
  const routers = trpc.aiRouter.all.useQuery({ workspaceId });
  const canWrite = useHasWritePermission();
  const canAdmin = useHasAdminPermission();
  const [editing, setEditing] = useState(false);
  const navigate = useNavigate();
  const utils = trpc.useUtils();

  const remove = trpc.aiModel.remove.useMutation({
    onError: defaultErrorHandler,
    onSuccess: async () => {
      await utils.aiModel.list.invalidate();
      await utils.aiModel.info.invalidate(key);
      navigate({ to: '/aiGateway/models' });
    },
  });

  const routerName = useMemo(() => {
    if (!model.data?.routerId) return null;
    return (
      routers.data?.find((r) => r.id === model.data?.routerId)?.name ??
      t('AI Router')
    );
  }, [model.data?.routerId, routers.data, t]);

  if (model.isLoading) return <Loading />;
  if (model.isError) return <ErrorTip />;

  const primaryCount =
    model.data?.targets.filter((target) => !target.fallback).length ?? 0;
  const fallbackCount = (model.data?.targets.length ?? 0) - primaryCount;

  return (
    <CommonWrapper
      header={
        <CommonHeader
          backTo="/aiGateway/models"
          title={model.data?.name ?? modelId}
          meta={
            <>
              {model.data ? (
                <ModelStatusPill published={model.data.published} />
              ) : (
                <Badge variant="secondary">{t('Historical')}</Badge>
              )}
              <CopyableText
                text={modelId}
                className="bg-muted text-muted-foreground hover:bg-muted/80 hover:text-foreground inline-flex items-center gap-1.5 rounded bg-opacity-100 px-2 py-0.5 font-mono text-xs transition-colors hover:bg-opacity-100"
              >
                <span>{modelId}</span>
                <LuCopy className="h-3 w-3 shrink-0" aria-hidden="true" />
              </CopyableText>
            </>
          }
          actions={
            model.data && (
              <div className="flex flex-wrap items-center gap-2">
                <ModelUsage workspaceId={workspaceId} modelId={modelId} />
                {canWrite && (
                  <Button
                    variant="outline"
                    Icon={LuPencil}
                    disabled={!connections.data}
                    onClick={() => setEditing(true)}
                  >
                    {t('Edit model')}
                  </Button>
                )}
                {canAdmin && (
                  <AlertConfirm
                    title={t('Remove model binding?')}
                    description={t(
                      'This stops new calls to this model ID. Its previous requests remain available.'
                    )}
                    onConfirm={() => remove.mutate(key)}
                  >
                    <Button
                      variant="outline"
                      size="icon"
                      Icon={LuTrash}
                      aria-label={t('Remove')}
                      title={t('Remove')}
                    />
                  </AlertConfirm>
                )}
              </div>
            )
          }
        />
      }
    >
      <div className="flex h-full min-h-0 flex-col overflow-hidden">
        {!model.data && (
          <Alert className="mb-4 shrink-0">
            <LuInfo className="h-4 w-4" aria-hidden="true" />
            <AlertTitle>{t('Historical model ID')}</AlertTitle>
            <AlertDescription>
              {t(
                'No current binding. Historical requests for this model ID are shown below.'
              )}
            </AlertDescription>
          </Alert>
        )}

        <Tabs
          key={`tabs:${modelId}:${requestId ?? ''}`}
          defaultValue={
            requestId || !model.data ? 'requests' : (tab ?? 'routing')
          }
          className="flex min-h-0 w-full flex-1 flex-col items-start"
        >
          <TabsList variant="underline">
            {model.data && (
              <TabsTrigger value="routing">{t('Routing')}</TabsTrigger>
            )}
            <TabsTrigger value="usage">{t('Usage')}</TabsTrigger>
            <TabsTrigger value="requests">{t('Requests')}</TabsTrigger>
          </TabsList>

          {model.data && (
            <TabsContent
              value="routing"
              className="mt-4 w-full flex-1 overflow-hidden"
            >
              <div className="h-full space-y-4 overflow-auto pb-6">
                <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                  <SummaryItem
                    label={t('Status')}
                    value={<ModelStatusPill published={model.data.published} />}
                  />
                  <SummaryItem
                    label={t('Routing')}
                    value={
                      model.data.routerId ? (
                        <Link
                          className="text-foreground inline-flex items-center gap-1 hover:underline"
                          to="/aiRouter/$routerId"
                          params={{ routerId: model.data.routerId }}
                        >
                          <LuGitBranch
                            className="text-muted-foreground h-3.5 w-3.5 shrink-0"
                            aria-hidden="true"
                          />
                          <span className="truncate">{routerName}</span>
                          <LuArrowUpRight
                            className="text-muted-foreground h-3.5 w-3.5 shrink-0"
                            aria-hidden="true"
                          />
                        </Link>
                      ) : (
                        <span className="inline-flex items-center gap-1.5">
                          <LuPlug
                            className="text-muted-foreground h-3.5 w-3.5 shrink-0"
                            aria-hidden="true"
                          />
                          {t('Direct connection')}
                        </span>
                      )
                    }
                  />
                  <SummaryItem
                    label={t('Deployments')}
                    value={
                      <span className="tabular-nums">
                        {model.data.targets.length}
                        {fallbackCount > 0 && (
                          <span className="text-muted-foreground ml-1.5 text-xs font-normal">
                            ({primaryCount} {t('primary')} · {fallbackCount}{' '}
                            {t('fallback')})
                          </span>
                        )}
                      </span>
                    }
                  />
                  <SummaryItem
                    label={t('Daily spend alert (USD, UTC)')}
                    value={
                      model.data.dailyThreshold ? (
                        <span className="tabular-nums">
                          ${model.data.dailyThreshold}
                        </span>
                      ) : (
                        <span className="text-muted-foreground font-normal">
                          {t('Not configured')}
                        </span>
                      )
                    }
                  />
                </div>

                <section className="bg-card overflow-hidden rounded-lg border">
                  <div className="bg-muted/30 flex flex-wrap items-center justify-between gap-2 border-b px-4 py-2.5">
                    <div className="flex items-center gap-2">
                      <h2 className="text-sm font-semibold">
                        {t('Deployments')}
                      </h2>
                      <span className="text-muted-foreground rounded border px-1.5 py-0.5 text-xs tabular-nums">
                        {model.data.targets.length}
                      </span>
                    </div>
                    <span className="text-muted-foreground text-xs">
                      {t('Circuit status refreshes every 5s')}
                    </span>
                  </div>
                  <AIModelDeployments
                    modelKey={key}
                    targets={model.data.targets}
                    connections={connections.data}
                    canWrite={canWrite}
                    borderless
                  />
                </section>
              </div>
            </TabsContent>
          )}

          <TabsContent
            value="usage"
            className="mt-4 w-full flex-1 overflow-hidden"
          >
            <div className="h-full overflow-auto pb-6">
              <ModelSpend workspaceId={workspaceId} modelId={modelId} />
            </div>
          </TabsContent>

          <TabsContent
            value="requests"
            className="mt-4 w-full flex-1 overflow-hidden"
          >
            <div className="h-full overflow-auto pb-6">
              <ModelRequests
                workspaceId={workspaceId}
                modelId={modelId}
                requestId={requestId}
              />
            </div>
          </TabsContent>
        </Tabs>

        {model.data && editing && connections.data && canWrite && (
          <AIModelEditor
            key={`editor:${modelId}`}
            model={model.data}
            connections={connections.data}
            onClose={() => setEditing(false)}
            onSave={() => setEditing(false)}
          />
        )}
      </div>
    </CommonWrapper>
  );
}

type ModelKey = { workspaceId: string; modelId: string };

function SummaryItem({
  label,
  value,
}: {
  label: React.ReactNode;
  value: React.ReactNode;
}) {
  return (
    <div className="bg-card rounded-lg border px-3.5 py-3">
      <div className="text-muted-foreground text-xs">{label}</div>
      <div className="mt-1.5 flex min-w-0 items-center truncate text-sm font-medium">
        {value}
      </div>
    </div>
  );
}

function ModelUsage({ workspaceId, modelId }: ModelKey) {
  const { t } = useTranslation();
  const base =
    window.location.origin +
    '/api/ai/' +
    encodeURIComponent(workspaceId) +
    '/v1';
  const auth = '  -H "Authorization: Bearer $TIANJI_API_KEY"';
  const body = JSON.stringify(
    {
      model: modelId,
      messages: [{ role: 'user', content: 'Hello' }],
    },
    null,
    2
  );

  const examples = useMemo(
    () => ({
      chat: {
        label: 'cURL',
        code: [
          `curl -X POST "${base}/chat/completions"`,
          auth,
          "  -H 'Content-Type: application/json'",
          `  -d '${body}'`,
        ].join(' \\\n'),
      },
      nodejs: {
        label: 'Node.js',
        code: `import OpenAI from 'openai';

const client = new OpenAI({
  apiKey: process.env.TIANJI_API_KEY,
  baseURL: ${JSON.stringify(base)},
});

const response = await client.chat.completions.create({
  model: ${JSON.stringify(modelId)},
  messages: [{ role: 'user', content: 'Hello' }],
});

console.log(response.choices[0].message);`,
      },
      models: {
        label: t('List models'),
        code: [`curl "${base}/models"`, auth].join(' \\\n'),
      },
    }),
    [auth, base, body, modelId, t]
  );

  return (
    <Dialog>
      <DialogTrigger asChild>
        <Button variant="outline" Icon={LuCodeXml}>
          {t('API usage')}
        </Button>
      </DialogTrigger>
      <DialogContent className="flex max-h-[90vh] max-w-3xl flex-col overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{t('API usage')}</DialogTitle>
          <DialogDescription>
            {t(
              'This endpoint accepts OpenAI-compatible Chat Completions. For other protocols, use the corresponding Gateway or Router endpoint.'
            )}
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4 overflow-hidden">
          <div className="bg-muted/30 space-y-2 rounded-lg border p-3.5 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-muted-foreground font-medium">
                {t('Base URL')}
              </span>
              <CopyableText
                text={base}
                className="bg-muted text-foreground hover:bg-muted/80 inline-flex items-center gap-1.5 break-all rounded bg-opacity-100 px-2 py-0.5 font-mono text-xs transition-colors hover:bg-opacity-100"
              >
                <span>{base}</span>
                <LuCopy className="text-muted-foreground h-3 w-3 shrink-0" aria-hidden="true" />
              </CopyableText>
            </div>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-muted-foreground font-medium">
                {t('Model ID')}
              </span>
              <CopyableText
                text={modelId}
                className="bg-muted text-foreground hover:bg-muted/80 inline-flex items-center gap-1.5 rounded bg-opacity-100 px-2 py-0.5 font-mono text-xs transition-colors hover:bg-opacity-100"
              >
                <span>{modelId}</span>
                <LuCopy className="text-muted-foreground h-3 w-3 shrink-0" aria-hidden="true" />
              </CopyableText>
            </div>
          </div>

          <CodeExample className="overflow-hidden" example={examples} />
        </div>
      </DialogContent>
    </Dialog>
  );
}

function ModelSpend(key: ModelKey) {
  const { t } = useTranslation();
  const [day, setDay] = useState(() => new Date().toISOString().slice(0, 10));
  const { data, isLoading, isError } = trpc.aiModel.usage.useQuery({
    ...key,
    day: day || undefined,
  });

  const totalRequests = useMemo(
    () => data?.statuses.reduce((sum, s) => sum + s.count, 0) ?? 0,
    [data]
  );

  return (
    <div className="space-y-5">
      <div className="dashboard-toolbar !mb-0">
        <div>
          <h2 className="text-sm font-semibold">{t('Daily usage (UTC)')}</h2>
          <p className="text-muted-foreground mt-0.5 text-xs">
            {t(
              'Counts include calls through the workspace model endpoint. Earlier gateway requests have no business model attribution.'
            )}
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Label
            htmlFor="usage-date"
            className="text-muted-foreground whitespace-nowrap text-xs font-normal"
          >
            {t('Usage date (UTC)')}
          </Label>
          <Input
            id="usage-date"
            type="date"
            className="h-8 w-40 text-xs dark:[color-scheme:dark]"
            value={day}
            onChange={(e) => setDay(e.target.value)}
          />
        </div>
      </div>

      {isError ? (
        <ErrorTip />
      ) : isLoading ? (
        <div className="flex justify-center py-16">
          <Spinner size={24} />
        </div>
      ) : (
        data && (
          <>
            <div className="dashboard-metrics !mb-0">
              <MetricCard
                label={t('Requests')}
                value={totalRequests}
                hideComparison
              />
              <MetricCard
                label={t('Attempts')}
                value={data.attempts}
                hideComparison
              />
              <MetricCard
                label={t('Known spend (USD)')}
                value={0}
                format={() =>
                  data.knownSpend != null
                    ? `$${data.knownSpend}`
                    : data.attempts
                      ? t('Unknown')
                      : '$0'
                }
                hideComparison
              />
              <MetricCard
                label={t('Priced attempts')}
                value={data.priced}
                format={() => `${data.priced} / ${data.attempts}`}
                hideComparison
              />
            </div>

            <div className="grid gap-4 md:grid-cols-2">
              <section className="dashboard-panel">
                <h2>{t('Token usage')}</h2>
                <dl className="divide-y text-sm">
                  {[
                    [
                      t('Successful reply input tokens'),
                      data.deliveredInput != null
                        ? data.deliveredInput.toLocaleString()
                        : '—',
                    ],
                    [
                      t('Successful reply output tokens'),
                      data.deliveredOutput != null
                        ? data.deliveredOutput.toLocaleString()
                        : '—',
                    ],
                    [
                      t('Attempt input tokens'),
                      data.inputTokens != null
                        ? data.inputTokens.toLocaleString()
                        : data.attempts
                          ? t('Unknown')
                          : '0',
                    ],
                    [
                      t('Attempt output tokens'),
                      data.outputTokens != null
                        ? data.outputTokens.toLocaleString()
                        : data.attempts
                          ? t('Unknown')
                          : '0',
                    ],
                  ].map(([label, value]) => (
                    <div
                      key={label}
                      className="flex items-center justify-between gap-4 py-2.5 first:pt-0 last:pb-0"
                    >
                      <dt className="text-muted-foreground text-xs">{label}</dt>
                      <dd className="font-medium tabular-nums">{value}</dd>
                    </div>
                  ))}
                </dl>
              </section>

              <section className="dashboard-panel">
                <h2>{t('Request status breakdown')}</h2>
                {data.statuses.length === 0 ? (
                  <p className="text-muted-foreground py-6 text-center text-xs">
                    {t('No requests recorded for this date.')}
                  </p>
                ) : (
                  <div className="space-y-3">
                    {data.statuses.map((item) => {
                      const pct =
                        totalRequests > 0
                          ? Math.round((item.count / totalRequests) * 100)
                          : 0;
                      return (
                        <div key={item.status} className="space-y-1.5">
                          <div className="flex items-center justify-between gap-2 text-xs">
                            <RequestStatusPill status={item.status} />
                            <span className="font-medium tabular-nums">
                              {formatNumber(item.count)}
                              <span className="text-muted-foreground ml-1.5 font-normal">
                                ({pct}%)
                              </span>
                            </span>
                          </div>
                          <div className="bg-muted h-1.5 overflow-hidden rounded-full">
                            <div
                              className={cn(
                                'h-full rounded-full transition-all',
                                item.status === 'Success'
                                  ? 'bg-emerald-500/70'
                                  : item.status === 'Failed'
                                    ? 'bg-red-500/70'
                                    : 'bg-amber-500/70'
                              )}
                              style={{ width: `${pct}%` }}
                            />
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </section>
            </div>
          </>
        )
      )}
    </div>
  );
}

function ModelRequests({
  workspaceId,
  modelId,
  requestId,
}: ModelKey & { requestId?: string }) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const list = trpc.aiModel.requests.useInfiniteQuery(
    { workspaceId, modelId, requestId },
    { getNextPageParam: (page) => page.nextCursor }
  );
  const rows = list.data?.pages.flatMap((page) => page.items) ?? [];
  const [expandedIds, setExpandedIds] = useState<Record<string, boolean>>({});

  const toggleRow = (id: string) => {
    setExpandedIds((prev) => ({
      ...prev,
      [id]: !(prev[id] ?? Boolean(requestId)),
    }));
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <h2 className="text-sm font-semibold">{t('Business requests')}</h2>
          {requestId && (
            <span className="bg-muted inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 font-mono text-xs">
              {requestId}
              <button
                type="button"
                aria-label={t('Clear request filter')}
                className="text-muted-foreground hover:text-foreground rounded-full"
                onClick={() =>
                  navigate({
                    to: '/aiGateway/models/$modelId',
                    params: { modelId },
                    search: { tab: 'requests' },
                  })
                }
              >
                <LuX className="h-3 w-3" />
              </button>
            </span>
          )}
        </div>

        <div className="flex items-center gap-2">
          <Button
            variant="outline"
            size="sm"
            Icon={LuRefreshCw}
            onClick={() => list.refetch()}
            loading={list.isFetching && !list.isFetchingNextPage}
          >
            {t('Refresh')}
          </Button>
        </div>
      </div>

      {list.isError ? (
        <ErrorTip />
      ) : list.isLoading ? (
        <div className="flex justify-center py-16">
          <Spinner size={24} />
        </div>
      ) : (
        <div className="overflow-hidden rounded-lg border">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead className="w-8" />
                <TableHead>{t('Status')}</TableHead>
                <TableHead>{t('Request ID')}</TableHead>
                <TableHead className="text-right">{t('Attempts')}</TableHead>
                <TableHead className="text-right">{t('Duration')}</TableHead>
                <TableHead>{t('Created At')}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.length === 0 ? (
                <TableRow>
                  <TableCell
                    colSpan={6}
                    className="text-muted-foreground h-28 text-center"
                  >
                    {t('No business requests found.')}
                  </TableCell>
                </TableRow>
              ) : (
                rows.map((row) => {
                  const isOpen = expandedIds[row.id] ?? Boolean(requestId);
                  const hasFallback = row.attempts.some((a) => a.fallback);
                  return (
                    <Fragment key={row.id}>
                      <TableRow onClick={() => toggleRow(row.id)}>
                        <TableCell className="text-muted-foreground pr-0">
                          <button
                            type="button"
                            aria-expanded={isOpen}
                            aria-label={
                              isOpen
                                ? t('Collapse attempts')
                                : t('Expand attempts')
                            }
                            onClick={() => toggleRow(row.id)}
                            className="focus-visible:ring-ring hover:text-foreground inline-flex h-6 w-6 items-center justify-center rounded-sm focus-visible:outline-none focus-visible:ring-2"
                          >
                            {isOpen ? (
                              <LuChevronDown
                                className="h-4 w-4"
                                aria-hidden="true"
                              />
                            ) : (
                              <LuChevronRight
                                className="h-4 w-4"
                                aria-hidden="true"
                              />
                            )}
                          </button>
                        </TableCell>
                        <TableCell>
                          <RequestStatusPill status={row.status} />
                        </TableCell>
                        <TableCell className="max-w-xs truncate font-mono text-xs">
                          {row.id}
                        </TableCell>
                        <TableCell className="text-right tabular-nums">
                          <span>{row.attempts.length}</span>
                          {hasFallback && (
                            <Badge
                              variant="secondary"
                              className="ml-1.5 px-1.5 py-0 text-[10px] font-normal"
                            >
                              {t('Fallback')}
                            </Badge>
                          )}
                        </TableCell>
                        <TableCell className="text-right tabular-nums">
                          {row.duration != null ? `${row.duration} ms` : '—'}
                        </TableCell>
                        <TableCell className="text-muted-foreground whitespace-nowrap">
                          {dayjs(row.createdAt).format('YYYY-MM-DD HH:mm:ss')}
                        </TableCell>
                      </TableRow>

                      {isOpen && (
                        <TableRow className="bg-muted/20 hover:bg-muted/20">
                          <TableCell colSpan={6} className="p-0">
                            <ol className="space-y-2 px-5 py-3.5">
                              {row.attempts.map((a) => (
                                <Attempt key={a.id} attempt={a} />
                              ))}
                            </ol>
                          </TableCell>
                        </TableRow>
                      )}
                    </Fragment>
                  );
                })
              )}
            </TableBody>
          </Table>
        </div>
      )}

      {list.hasNextPage && (
        <Button
          variant="outline"
          size="sm"
          loading={list.isFetchingNextPage}
          onClick={() => list.fetchNextPage()}
        >
          {t('Load More')}
        </Button>
      )}
    </div>
  );
}

function Attempt({
  attempt: a,
}: {
  attempt: AppRouterOutput['aiModel']['requests']['items'][number]['attempts'][number];
}) {
  const { t } = useTranslation();
  return (
    <li className="bg-background space-y-2 rounded-md border px-3.5 py-2.5 text-xs">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <span className="bg-muted text-muted-foreground inline-flex h-5 min-w-5 items-center justify-center rounded px-1 font-mono text-[11px] font-medium tabular-nums">
            #{a.position}
          </span>
          <ProviderBadge provider={a.provider} />
          <code className="text-foreground truncate font-mono font-medium">
            {a.actualModel ?? a.upstreamModel}
          </code>
          <Badge
            variant={a.fallback ? 'secondary' : 'outline'}
            className="font-normal"
          >
            {a.fallback ? t('Fallback model') : t('Primary model')}
          </Badge>
        </div>

        <div className="flex flex-wrap items-center gap-2 tabular-nums">
          <RequestStatusPill status={a.status} />
          {a.statusCode != null && (
            <span className="text-muted-foreground font-mono">
              {a.statusCode}
            </span>
          )}
          <span className="text-muted-foreground">
            {a.duration != null ? `${a.duration} ms` : '—'}
          </span>
        </div>
      </div>

      <div className="text-muted-foreground flex flex-wrap items-center justify-between gap-2 border-t pt-2">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 tabular-nums">
          <span>
            {t('Input tokens')}:{' '}
            <strong className="text-foreground font-medium">
              {a.inputToken != null ? a.inputToken.toLocaleString() : '—'}
            </strong>
          </span>
          <span>
            {t('Output tokens')}:{' '}
            <strong className="text-foreground font-medium">
              {a.outputToken != null ? a.outputToken.toLocaleString() : '—'}
            </strong>
          </span>
          <span>
            {a.price == null ? (
              t('Unknown cost')
            ) : (
              <>
                <strong className="text-foreground font-medium">
                  ${a.price}
                </strong>{' '}
                (
                {a.priceSource === 'receipt'
                  ? t('Provider receipt')
                  : t('Estimated price')}
                )
              </>
            )}
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Link
            className="text-foreground inline-flex items-center gap-1 hover:underline"
            to="/aiGateway/$gatewayId"
            params={{ gatewayId: a.gatewayId }}
          >
            <span>{t('View gateway')}</span>
            <LuArrowUpRight className="h-3.5 w-3.5" aria-hidden="true" />
          </Link>
          {a.gatewayLogId && (
            <code className="bg-muted rounded px-1.5 py-0.5 font-mono text-[11px] break-all">
              {a.gatewayLogId}
            </code>
          )}
        </div>
      </div>
    </li>
  );
}
