import { useMemo, useState } from 'react';
import { createFileRoute, Link, useNavigate } from '@tanstack/react-router';
import { useTranslation } from '@i18next-toolkit/react';
import {
  LuArrowRight,
  LuBoxes,
  LuChevronRight,
  LuExternalLink,
  LuGitBranch,
  LuHistory,
  LuInfo,
  LuPlug,
  LuPlus,
  LuSettings2,
  LuTriangleAlert,
} from 'react-icons/lu';
import { trpc } from '@/api/trpc';
import { CommonHeader } from '@/components/CommonHeader';
import { CommonWrapper } from '@/components/CommonWrapper';
import { ErrorTip } from '@/components/ErrorTip';
import { MetricCard } from '@/components/MetricCard';
import {
  ModelStatusPill,
  ProviderBadge,
} from '@/components/aiGateway/AIModelBadges';
import {
  AIModelEditor,
  ProviderConnectionEditor,
} from '@/components/aiGateway/AIModelEditor';
import { Button, buttonVariants } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input, SearchInput } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { ScrollArea } from '@/components/ui/scroll-area';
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
import { useCurrentWorkspaceId, useHasWritePermission } from '@/store/user';
import { formatNumber } from '@/utils/common';
import { cn } from '@/utils/style';

export const Route = createFileRoute('/aiGateway/models/')({
  component: Models,
});

function Models() {
  const { t } = useTranslation();
  const workspaceId = useCurrentWorkspaceId();
  const canWrite = useHasWritePermission();
  const navigate = useNavigate();

  const models = trpc.aiModel.list.useQuery({ workspaceId });
  const connections = trpc.aiModel.connections.useQuery({ workspaceId });
  const routers = trpc.aiRouter.all.useQuery({ workspaceId });

  const [activeTab, setActiveTab] = useState<'models' | 'connections'>(
    'models'
  );
  const [editor, setEditor] = useState<'model' | 'connection' | null>(null);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [modelSearch, setModelSearch] = useState('');
  const [connectionSearch, setConnectionSearch] = useState('');

  const modelList = models.data ?? [];
  const connectionList = connections.data?.items ?? [];

  const routerNameById = useMemo(
    () => new Map((routers.data ?? []).map((r) => [r.id, r.name])),
    [routers.data]
  );

  const publishedCount = useMemo(
    () => modelList.filter((m) => m.published).length,
    [modelList]
  );
  const draftCount = modelList.length - publishedCount;

  const filteredModels = useMemo(() => {
    const q = modelSearch.trim().toLowerCase();
    if (!q) return modelList;
    return modelList.filter((model) => {
      const routerName = model.routerId
        ? (routerNameById.get(model.routerId) ?? '')
        : '';
      return `${model.name} ${model.modelId} ${routerName}`
        .toLowerCase()
        .includes(q);
    });
  }, [modelList, modelSearch, routerNameById]);

  const filteredConnections = useMemo(() => {
    const q = connectionSearch.trim().toLowerCase();
    if (!q) return connectionList;
    return connectionList.filter((conn) =>
      `${conn.name} ${conn.provider ?? ''} ${conn.routerProviders.join(' ')}`
        .toLowerCase()
        .includes(q)
    );
  }, [connectionList, connectionSearch]);

  return (
    <CommonWrapper
      header={
        <CommonHeader
          backTo="/aiGateway"
          title={t('Models')}
          desc={t(
            'Expose stable business model IDs backed by your provider connections and AI routers.'
          )}
          actions={
            <div className="flex flex-wrap items-center gap-2">
              <Button
                variant="outline"
                Icon={LuHistory}
                onClick={() => setHistoryOpen(true)}
              >
                {t('Model history')}
              </Button>
              {canWrite &&
                (activeTab === 'models' ? (
                  <Button
                    Icon={LuPlus}
                    disabled={!connections.data}
                    onClick={() => setEditor('model')}
                  >
                    {t('Add model')}
                  </Button>
                ) : (
                  <Button
                    Icon={LuPlus}
                    disabled={!connections.data}
                    onClick={() => setEditor('connection')}
                  >
                    {t('Add connection')}
                  </Button>
                ))}
            </div>
          }
        />
      }
    >
      <ScrollArea className="h-full overflow-hidden">
        <div className="min-w-0 pb-6">
          <div className="dashboard-metrics">
            <MetricCard
              label={t('Business models')}
              value={modelList.length}
              format={(n) => (models.data ? formatNumber(n) : '—')}
              hideComparison
            />
            <MetricCard
              label={t('Published')}
              value={publishedCount}
              format={(n) => (models.data ? formatNumber(n) : '—')}
              hideComparison
            />
            <MetricCard
              label={t('Draft')}
              value={draftCount}
              format={(n) => (models.data ? formatNumber(n) : '—')}
              hideComparison
            />
            <MetricCard
              label={t('Provider connections')}
              value={connectionList.length}
              format={(n) => (connections.data ? formatNumber(n) : '—')}
              hideComparison
            />
          </div>

          <Tabs
            value={activeTab}
            onValueChange={(value) =>
              setActiveTab(value as 'models' | 'connections')
            }
            className="w-full"
          >
            <TabsList variant="underline">
              <TabsTrigger value="models">
                <span>{t('Business models')}</span>
                {models.data && (
                  <span className="bg-muted text-muted-foreground ml-2 rounded-full px-1.5 py-0.5 text-[11px] font-normal tabular-nums">
                    {modelList.length}
                  </span>
                )}
              </TabsTrigger>
              <TabsTrigger value="connections">
                <span>{t('Provider connections')}</span>
                {connections.data && (
                  <span className="bg-muted text-muted-foreground ml-2 rounded-full px-1.5 py-0.5 text-[11px] font-normal tabular-nums">
                    {connectionList.length}
                  </span>
                )}
              </TabsTrigger>
            </TabsList>

            <TabsContent value="models" className="mt-5">
              {models.isError ? (
                <ErrorTip />
              ) : models.isLoading ? (
                <div className="flex justify-center py-16">
                  <Spinner size={24} />
                </div>
              ) : modelList.length === 0 ? (
                <div className="bg-card/40 flex min-h-72 flex-col items-center justify-center rounded-lg border border-dashed px-6 py-12 text-center">
                  <div className="bg-muted text-muted-foreground mb-4 rounded-xl p-3">
                    <LuBoxes size={24} aria-hidden="true" />
                  </div>
                  <h2 className="text-base font-semibold">
                    {t('No business models yet')}
                  </h2>
                  <p className="text-muted-foreground mt-2 max-w-md text-sm leading-relaxed">
                    {t(
                      'Create a business model to expose a stable model ID backed by your provider connections or AI routers.'
                    )}
                  </p>
                  <div className="mt-6 flex flex-wrap items-center justify-center gap-2">
                    {canWrite && (
                      <Button
                        Icon={LuPlus}
                        disabled={!connections.data}
                        onClick={() => setEditor('model')}
                      >
                        {t('Add model')}
                      </Button>
                    )}
                    <Button
                      variant="outline"
                      Icon={LuHistory}
                      onClick={() => setHistoryOpen(true)}
                    >
                      {t('Find model history by ID')}
                    </Button>
                  </div>
                  {!canWrite && (
                    <p className="text-muted-foreground mt-4 max-w-md text-xs leading-relaxed">
                      {t(
                        'Ask a workspace member with write access to create a business model.'
                      )}
                    </p>
                  )}
                </div>
              ) : (
                <div className="min-w-0">
                  <div className="resource-section-heading !mt-0">
                    <h2>
                      {t('All business models')}
                      <span className="text-muted-foreground ml-2 font-normal tabular-nums">
                        {filteredModels.length}
                      </span>
                    </h2>
                    <SearchInput
                      containerClassName="w-full sm:w-auto"
                      placeholder={t('Search models...')}
                      aria-label={t('Search business models')}
                      value={modelSearch}
                      onChange={(e) => setModelSearch(e.target.value)}
                    />
                  </div>
                  <div className="overflow-hidden rounded-lg border">
                    <Table>
                      <TableHeader>
                        <TableRow>
                          <TableHead>{t('Model')}</TableHead>
                          <TableHead>{t('Routing')}</TableHead>
                          <TableHead>{t('Status')}</TableHead>
                          <TableHead className="w-10" />
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        {filteredModels.map((model) => {
                          const routerName = model.routerId
                            ? (routerNameById.get(model.routerId) ??
                              t('AI Router'))
                            : null;
                          return (
                            <TableRow
                              key={model.modelId}
                              onClick={() =>
                                navigate({
                                  to: '/aiGateway/models/$modelId',
                                  params: { modelId: model.modelId },
                                })
                              }
                            >
                              <TableCell className="min-w-52 py-3.5">
                                <Link
                                  to="/aiGateway/models/$modelId"
                                  params={{ modelId: model.modelId }}
                                  className="focus-visible:ring-ring inline-block max-w-xs truncate rounded-sm font-medium focus-visible:outline-none focus-visible:ring-2"
                                >
                                  {model.name}
                                </Link>
                                <div className="text-muted-foreground mt-0.5 max-w-xs truncate font-mono text-xs">
                                  {model.modelId}
                                </div>
                              </TableCell>
                              <TableCell>
                                {routerName ? (
                                  <span className="text-foreground inline-flex items-center gap-1.5 text-xs">
                                    <LuGitBranch
                                      className="text-muted-foreground h-3.5 w-3.5 shrink-0"
                                      aria-hidden="true"
                                    />
                                    <span className="max-w-48 truncate">
                                      {routerName}
                                    </span>
                                  </span>
                                ) : (
                                  <span className="text-muted-foreground inline-flex items-center gap-1.5 text-xs">
                                    <LuPlug
                                      className="h-3.5 w-3.5 shrink-0"
                                      aria-hidden="true"
                                    />
                                    {t('Direct connection')}
                                  </span>
                                )}
                              </TableCell>
                              <TableCell>
                                <ModelStatusPill published={model.published} />
                              </TableCell>
                              <TableCell className="text-muted-foreground text-right">
                                <LuChevronRight
                                  className="ml-auto h-4 w-4"
                                  aria-hidden="true"
                                />
                              </TableCell>
                            </TableRow>
                          );
                        })}
                        {filteredModels.length === 0 && (
                          <TableRow>
                            <TableCell
                              colSpan={4}
                              className="text-muted-foreground h-28 text-center"
                            >
                              {t('No results found.')}
                            </TableCell>
                          </TableRow>
                        )}
                      </TableBody>
                    </Table>
                  </div>
                </div>
              )}
            </TabsContent>

            <TabsContent value="connections" className="mt-5 space-y-4">
              <div className="bg-muted/30 text-muted-foreground flex items-center gap-2.5 rounded-lg border px-3.5 py-2.5 text-xs">
                <LuInfo className="h-4 w-4 shrink-0" aria-hidden="true" />
                <span>
                  {t(
                    'Editing a connection affects every model and gateway client that uses it.'
                  )}
                </span>
              </div>

              {connections.isError ? (
                <ErrorTip />
              ) : connections.isLoading ? (
                <div className="flex justify-center py-16">
                  <Spinner size={24} />
                </div>
              ) : connectionList.length === 0 ? (
                <div className="bg-card/40 flex min-h-72 flex-col items-center justify-center rounded-lg border border-dashed px-6 py-12 text-center">
                  <div className="bg-muted text-muted-foreground mb-4 rounded-xl p-3">
                    <LuPlug size={24} aria-hidden="true" />
                  </div>
                  <h2 className="text-base font-semibold">
                    {t('No provider connections yet')}
                  </h2>
                  <p className="text-muted-foreground mt-2 max-w-md text-sm leading-relaxed">
                    {t(
                      'Add a provider connection with an API key so business models and routers can forward requests upstream.'
                    )}
                  </p>
                  {canWrite && (
                    <Button
                      className="mt-6"
                      Icon={LuPlus}
                      onClick={() => setEditor('connection')}
                    >
                      {t('Add connection')}
                    </Button>
                  )}
                </div>
              ) : (
                <div className="min-w-0">
                  <div className="resource-section-heading !mt-0">
                    <h2>
                      {t('All connections')}
                      <span className="text-muted-foreground ml-2 font-normal tabular-nums">
                        {filteredConnections.length}
                      </span>
                    </h2>
                    <SearchInput
                      containerClassName="w-full sm:w-auto"
                      placeholder={t('Search connections...')}
                      aria-label={t('Search provider connections')}
                      value={connectionSearch}
                      onChange={(e) => setConnectionSearch(e.target.value)}
                    />
                  </div>
                  <div className="overflow-hidden rounded-lg border">
                    <Table>
                      <TableHeader>
                        <TableRow>
                          <TableHead>{t('Connection')}</TableHead>
                          <TableHead>{t('Provider')}</TableHead>
                          <TableHead>{t('Credential')}</TableHead>
                          <TableHead className="text-right">
                            {t('Action')}
                          </TableHead>
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        {filteredConnections.map((g) => (
                          <TableRow key={g.id}>
                            <TableCell className="min-w-48 py-3.5">
                              <div className="font-medium">{g.name}</div>
                              {g.hasBaseUrlMismatch && (
                                <div className="mt-1 flex items-center gap-1.5 text-xs text-red-600 dark:text-red-400">
                                  <LuTriangleAlert
                                    className="h-3.5 w-3.5 shrink-0"
                                    aria-hidden="true"
                                  />
                                  <span>
                                    {g.provider === 'custom'
                                      ? t(
                                          'Set a base URL to enable this custom connection.'
                                        )
                                      : t(
                                          'Clear the custom base URL to use this provider.'
                                        )}
                                  </span>
                                </div>
                              )}
                            </TableCell>
                            <TableCell>
                              {g.provider ? (
                                <ProviderBadge provider={g.provider} />
                              ) : g.routerProviders.length > 0 ? (
                                <div className="flex flex-wrap gap-1.5">
                                  {g.routerProviders.map((provider) => (
                                    <ProviderBadge
                                      key={provider}
                                      provider={provider}
                                    />
                                  ))}
                                </div>
                              ) : (
                                <span className="text-muted-foreground text-xs">
                                  {t('Select provider in binding')}
                                </span>
                              )}
                            </TableCell>
                            <TableCell>
                              <span
                                className={cn(
                                  'inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-xs font-medium',
                                  g.hasKey
                                    ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-400'
                                    : 'border-amber-500/40 bg-amber-500/10 text-amber-700 dark:text-amber-300'
                                )}
                              >
                                <span
                                  aria-hidden="true"
                                  className={cn(
                                    'h-1.5 w-1.5 shrink-0 rounded-full',
                                    g.hasKey
                                      ? 'bg-emerald-600 dark:bg-emerald-400'
                                      : 'bg-amber-600 dark:bg-amber-400'
                                  )}
                                />
                                {g.hasKey
                                  ? t('Credential configured')
                                  : t('No credential')}
                              </span>
                            </TableCell>
                            <TableCell className="text-right">
                              <Link
                                className={cn(
                                  buttonVariants({
                                    variant: 'outline',
                                    size: 'sm',
                                  }),
                                  'gap-1.5'
                                )}
                                to={
                                  canWrite
                                    ? '/aiGateway/$gatewayId/edit'
                                    : '/aiGateway/$gatewayId'
                                }
                                params={{ gatewayId: g.id }}
                              >
                                {canWrite ? (
                                  <LuSettings2
                                    className="h-3.5 w-3.5"
                                    aria-hidden="true"
                                  />
                                ) : (
                                  <LuExternalLink
                                    className="h-3.5 w-3.5"
                                    aria-hidden="true"
                                  />
                                )}
                                {canWrite
                                  ? t('Configure connection')
                                  : t('View gateway')}
                              </Link>
                            </TableCell>
                          </TableRow>
                        ))}
                        {filteredConnections.length === 0 && (
                          <TableRow>
                            <TableCell
                              colSpan={4}
                              className="text-muted-foreground h-28 text-center"
                            >
                              {t('No results found.')}
                            </TableCell>
                          </TableRow>
                        )}
                      </TableBody>
                    </Table>
                  </div>
                </div>
              )}
            </TabsContent>
          </Tabs>
        </div>

        <Dialog open={historyOpen} onOpenChange={setHistoryOpen}>
          <DialogContent className="sm:max-w-md">
            <DialogHeader>
              <DialogTitle>{t('Find model history by ID')}</DialogTitle>
              <DialogDescription>
                {t(
                  'Inspect historical requests and daily usage for a business model ID, even after its binding is removed.'
                )}
              </DialogDescription>
            </DialogHeader>
            <form
              className="space-y-4"
              onSubmit={(e) => {
                e.preventDefault();
                const modelId = String(
                  new FormData(e.currentTarget).get('modelId')
                ).trim();
                if (!modelId) return;
                setHistoryOpen(false);
                navigate({
                  to: '/aiGateway/models/$modelId',
                  params: { modelId },
                  search: { tab: 'requests' },
                });
              }}
            >
              <div className="space-y-2">
                <Label htmlFor="history-model-id">{t('Model ID')}</Label>
                <Input
                  id="history-model-id"
                  aria-label={t('Model ID')}
                  name="modelId"
                  required
                  pattern="[a-z0-9][a-z0-9._\-]{0,99}"
                  maxLength={100}
                  placeholder="support-chat"
                  className="font-mono"
                />
                <p className="text-muted-foreground text-xs">
                  {t(
                    'Use lowercase letters, digits, dots, underscores, or hyphens.'
                  )}
                </p>
              </div>
              <DialogFooter>
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => setHistoryOpen(false)}
                >
                  {t('Cancel')}
                </Button>
                <Button type="submit" Icon={LuArrowRight} iconType="right">
                  {t('View requests')}
                </Button>
              </DialogFooter>
            </form>
          </DialogContent>
        </Dialog>

        {canWrite && connections.data && editor === 'model' && (
          <AIModelEditor
            connections={connections.data}
            onClose={() => setEditor(null)}
            onSave={(modelId) =>
              navigate({
                to: '/aiGateway/models/$modelId',
                params: { modelId },
              })
            }
          />
        )}
        {canWrite && connections.data && editor === 'connection' && (
          <ProviderConnectionEditor
            connections={connections.data}
            onClose={() => setEditor(null)}
          />
        )}
      </ScrollArea>
    </CommonWrapper>
  );
}
