import { useState } from 'react';
import { z } from 'zod';
import { createFileRoute, Link, useNavigate } from '@tanstack/react-router';
import { useTranslation } from '@i18next-toolkit/react';
import { AppRouterOutput, defaultErrorHandler, trpc } from '@/api/trpc';
import { CodeBlock } from '@/components/CodeBlock';
import { CommonWrapper } from '@/components/CommonWrapper';
import { CommonHeader } from '@/components/CommonHeader';
import { AlertConfirm } from '@/components/AlertConfirm';
import { ErrorTip } from '@/components/ErrorTip';
import { Loading } from '@/components/Loading';
import { AIModelDeployments } from '@/components/aiGateway/AIModelDeployments';
import { AIModelEditor } from '@/components/aiGateway/AIModelEditor';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  Dialog,
  DialogContent,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import {
  useCurrentWorkspaceId,
  useHasWritePermission,
  useHasAdminPermission,
} from '@/store/user';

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
  if (model.isLoading) return <Loading />;
  if (model.isError) return <ErrorTip />;
  return (
    <CommonWrapper
      header={
        <CommonHeader
          backTo="/aiGateway/models"
          title={model.data?.name ?? modelId}
          desc={workspaceId + ' / ' + modelId}
          actions={
            model.data && (
              <>
                <ModelUsage workspaceId={workspaceId} modelId={modelId} />
                {canWrite && (
                  <Button
                    variant="outline"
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
                    <Button variant="outline">{t('Remove')}</Button>
                  </AlertConfirm>
                )}
              </>
            )
          }
        />
      }
    >
      <div className="h-full overflow-auto p-4">
        {!model.data && (
          <p>
            {t(
              'No current binding. Historical requests for this model ID are shown below.'
            )}
          </p>
        )}
        <Tabs
          key={modelId + (requestId ?? '')}
          defaultValue={
            requestId || !model.data ? 'requests' : (tab ?? 'routing')
          }
        >
          <TabsList variant="underline">
            {model.data && (
              <TabsTrigger value="routing">{t('Routing')}</TabsTrigger>
            )}
            <TabsTrigger value="usage">{t('Usage')}</TabsTrigger>
            <TabsTrigger value="requests">{t('Requests')}</TabsTrigger>
          </TabsList>
          {model.data && (
            <TabsContent value="routing" className="space-y-3">
              <div className="flex flex-wrap gap-3 text-sm">
                <strong>
                  {model.data.published ? t('Published') : t('Draft')}
                </strong>
                {model.data.routerId ? (
                  <Link
                    className="underline"
                    to="/aiRouter/$routerId"
                    params={{ routerId: model.data.routerId }}
                  >
                    {t('View AI Router')}
                  </Link>
                ) : (
                  t('Direct connection')
                )}
              </div>
              <AIModelDeployments
                modelKey={key}
                targets={model.data.targets}
                connections={connections.data}
                canWrite={canWrite}
              />
              {model.data.dailyThreshold && (
                <p>
                  {t('Daily spend alert (USD, UTC)')} · $
                  {model.data.dailyThreshold}
                </p>
              )}
            </TabsContent>
          )}
          <TabsContent value="usage">
            <ModelSpend workspaceId={workspaceId} modelId={modelId} />
          </TabsContent>
          <TabsContent value="requests">
            <ModelRequests
              workspaceId={workspaceId}
              modelId={modelId}
              requestId={requestId}
            />
          </TabsContent>
        </Tabs>
        {model.data && editing && connections.data && canWrite && (
          <AIModelEditor
            key={modelId}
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

function ModelUsage({ workspaceId, modelId }: ModelKey) {
  const { t } = useTranslation();
  const base =
    window.location.origin +
    '/api/ai/' +
    encodeURIComponent(workspaceId) +
    '/v1';
  const auth = '  -H "Authorization: Bearer $TIANJI_API_KEY"';
  const body = JSON.stringify({
    model: modelId,
    messages: [{ role: 'user', content: 'Hello' }],
  });
  const commands = [
    ['curl "' + base + '/models"', auth],
    [
      'curl "' + base + '/chat/completions"',
      auth,
      "  -H 'Content-Type: application/json'",
      "  -d '" + body + "'",
    ],
  ]
    .map((lines) => lines.join(' \\' + '\n'))
    .join('\n\n');
  return (
    <Dialog>
      <DialogTrigger asChild>
        <Button variant="outline">{t('API usage')}</Button>
      </DialogTrigger>
      <DialogContent className="max-w-2xl">
        <DialogTitle>{t('API usage')}</DialogTitle>
        <p className="text-muted-foreground text-sm">
          {t(
            'This endpoint accepts OpenAI-compatible Chat Completions. For other protocols, use the corresponding Gateway or Router endpoint.'
          )}
        </p>
        <CodeBlock code={commands} />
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
  return (
    <div className="space-y-4">
      <label className="block max-w-48">
        {t('Usage date (UTC)')}
        <Input
          type="date"
          value={day}
          onChange={(e) => setDay(e.target.value)}
        />
      </label>
      {isError ? (
        <ErrorTip />
      ) : isLoading ? (
        <Loading />
      ) : (
        data && (
          <>
            <dl className="grid gap-3 sm:grid-cols-3">
              {[
                [
                  t('Requests'),
                  data.statuses.reduce((sum, s) => sum + s.count, 0),
                ],
                [t('Attempts'), data.attempts],
                [
                  t('Known spend (USD)'),
                  data.knownSpend ?? (data.attempts ? t('Unknown') : '0'),
                ],
                [t('Priced attempts'), data.priced + ' / ' + data.attempts],
                [
                  t('Successful reply input tokens'),
                  data.deliveredInput ?? '—',
                ],
                [
                  t('Successful reply output tokens'),
                  data.deliveredOutput ?? '—',
                ],
                [
                  t('Attempt input tokens'),
                  data.inputTokens ?? (data.attempts ? t('Unknown') : '0'),
                ],
                [
                  t('Attempt output tokens'),
                  data.outputTokens ?? (data.attempts ? t('Unknown') : '0'),
                ],
              ].map(([label, value]) => (
                <div className="rounded-md border p-3" key={label}>
                  <dt className="text-muted-foreground text-xs">{label}</dt>
                  <dd className="text-lg font-semibold">{value}</dd>
                </div>
              ))}
            </dl>
            <p className="text-sm">
              {data.statuses
                .map((s) => t(s.status) + ' ' + s.count)
                .join(' · ')}
            </p>
            <p className="text-muted-foreground text-sm">
              {t(
                'Counts include calls through the workspace model endpoint. Earlier gateway requests have no business model attribution.'
              )}
            </p>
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
  return (
    <div className="space-y-3">
      <div className="flex gap-2">
        <Button
          variant="outline"
          onClick={() => list.refetch()}
          loading={list.isFetching && !list.isFetchingNextPage}
        >
          {t('Refresh')}
        </Button>
        {requestId && (
          <Button
            variant="outline"
            onClick={() =>
              navigate({
                to: '/aiGateway/models/$modelId',
                params: { modelId },
                search: { tab: 'requests' },
              })
            }
          >
            {t('Clear request filter')}
          </Button>
        )}
      </div>
      {list.isError ? (
        <ErrorTip />
      ) : list.isLoading ? (
        <Loading />
      ) : (
        !rows.length && <p>{t('No business requests found.')}</p>
      )}
      {rows.map((row) => (
        <details
          key={row.id}
          open={requestId ? true : undefined}
          className="rounded-md border p-3"
        >
          <summary className="cursor-pointer break-words text-sm">
            <strong>{t(row.status)}</strong> ·{' '}
            {new Date(row.createdAt).toLocaleString()} · {row.duration ?? '—'}{' '}
            ms · {t('Attempts')} {row.attempts.length}
            <span className="text-muted-foreground ml-2 font-mono">
              {row.id}
            </span>
          </summary>
          <ol className="mt-3 divide-y">
            {row.attempts.map((a) => (
              <Attempt key={a.id} attempt={a} />
            ))}
          </ol>
        </details>
      ))}
      {list.hasNextPage && (
        <Button
          variant="outline"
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
    <li className="space-y-1 py-2 text-sm">
      <p>
        <strong>
          {a.position}. {a.provider} / {a.actualModel ?? a.upstreamModel}
        </strong>{' '}
        · {a.fallback ? t('Fallback model') : t('Primary model')} ·{' '}
        {t(a.status)} {a.statusCode} · {a.duration ?? '—'} ms
      </p>
      <p>
        {t('Input tokens')} {a.inputToken ?? '—'} · {t('Output tokens')}{' '}
        {a.outputToken ?? '—'} ·{' '}
        {a.price == null
          ? t('Unknown cost')
          : '$' +
            a.price +
            ' (' +
            (a.priceSource === 'receipt'
              ? t('Provider receipt')
              : t('Estimated price')) +
            ')'}
      </p>
      <Link
        className="underline"
        to="/aiGateway/$gatewayId"
        params={{ gatewayId: a.gatewayId }}
      >
        {t('View gateway')} · {a.gatewayId}
      </Link>
      {a.gatewayLogId && (
        <code className="ml-2 break-all">{a.gatewayLogId}</code>
      )}
    </li>
  );
}
