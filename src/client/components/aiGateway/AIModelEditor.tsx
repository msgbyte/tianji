import { useState } from 'react';
import { useTranslation } from '@i18next-toolkit/react';
import {
  LuCircleAlert,
  LuGitBranch,
  LuPlus,
  LuTrash,
} from 'react-icons/lu';
import {
  AppRouterInput,
  AppRouterOutput,
  defaultErrorHandler,
  trpc,
} from '@/api/trpc';
import {
  formatAIModelProvider,
  ProviderBadge,
} from '@/components/aiGateway/AIModelBadges';
import { NotificationPickerV2 } from '@/components/notification/NotificationPickerV2';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Switch } from '@/components/ui/switch';
import { useCurrentWorkspaceId } from '@/store/user';

type Model = NonNullable<AppRouterOutput['aiModel']['info']>;
type Target = AppRouterInput['aiModel']['create']['targets'][number];
type Connections = AppRouterOutput['aiModel']['connections'];

const DIRECT_CONNECTION_VALUE = '__direct__';
const UNSELECTED_CONNECTION_VALUE = '__none__';

const emptyTarget: Target = {
  provider: 'openai',
  gatewayId: '',
  upstreamModel: '',
  fallback: false,
};

export function AIModelEditor({
  model,
  connections,
  onClose,
  onSave,
}: {
  model?: Model;
  connections: Connections;
  onClose: () => void;
  onSave: (id: string) => void;
}) {
  const { t } = useTranslation();
  const workspaceId = useCurrentWorkspaceId();
  const [modelId, setModelId] = useState(model?.modelId ?? '');
  const [name, setName] = useState(model?.name ?? '');
  const [published, setPublished] = useState(model?.published ?? false);
  const [routerId, setRouterId] = useState(model?.routerId ?? '');
  const [targets, setTargets] = useState<Target[]>(
    model?.targets.map((row) => ({
      ...row,
      provider: connections.providers.find((p) => p === row.provider)!,
    })) ?? [emptyTarget]
  );
  const [threshold, setThreshold] = useState(model?.dailyThreshold ?? '');
  const [channel, setChannel] = useState(model?.notificationId ?? '');
  const [validationError, setValidationError] = useState<string | null>(null);

  const routers = trpc.aiRouter.all.useQuery({ workspaceId });
  const router = trpc.aiRouter.info.useQuery(
    { workspaceId, routerId },
    { enabled: !!routerId }
  );
  const utils = trpc.useUtils();
  const options = {
    onError: defaultErrorHandler,
    onSuccess: async () => {
      await Promise.all([
        utils.aiModel.list.invalidate(),
        utils.aiModel.info.invalidate({ workspaceId, modelId }),
        utils.aiModel.circuitStatus.invalidate({ workspaceId, modelId }),
      ]);
      onSave(modelId);
    },
  };
  const create = trpc.aiModel.create.useMutation(options);
  const update = trpc.aiModel.update.useMutation(options);
  const mutation = model ? update : create;

  function patch(index: number, data: Partial<Target>) {
    setValidationError(null);
    setTargets((rows) =>
      rows.map((row, i) => (i === index ? { ...row, ...data } : row))
    );
  }

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="flex max-h-[85vh] flex-col gap-0 overflow-hidden p-0 sm:max-w-xl">
        <DialogHeader className="border-b px-6 py-4 pr-12">
          <DialogTitle>{model ? t('Edit model') : t('Add model')}</DialogTitle>
          <DialogDescription>
            {t(
              'Configure the business model identifier, upstream routing deployments, and spend alerts.'
            )}
          </DialogDescription>
        </DialogHeader>

        <form
          className="flex min-h-0 flex-1 flex-col"
          onSubmit={(event) => {
            event.preventDefault();
            if (
              targets.some(
                (row) => (published || !!row.upstreamModel.trim()) && !row.gatewayId
              )
            ) {
              setValidationError(
                t('Select a provider connection for every configured deployment.')
              );
              return;
            }
            const configuredTargets = targets
              .filter((row) => row.gatewayId)
              .map((row) => ({
                ...row,
                upstreamModel: row.upstreamModel.trim(),
              }));
            if (
              configuredTargets.some((row) => !row.upstreamModel) ||
              (published && configuredTargets.length === 0)
            ) {
              setValidationError(
                t('Configure an upstream model for every deployment.')
              );
              return;
            }
            setValidationError(null);
            mutation.mutate({
              workspaceId,
              modelId,
              name: name.trim(),
              published,
              routerId: routerId || null,
              targets: configuredTargets,
              dailyThreshold: threshold ? Number(threshold) : null,
              notificationId: threshold && channel ? channel : null,
            });
          }}
        >
          <div className="flex-1 space-y-5 overflow-y-auto px-6 py-4 text-sm">
            <div className="grid gap-4 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label htmlFor="ai-model-id">{t('Model ID')}</Label>
                <Input
                  id="ai-model-id"
                  required
                  disabled={!!model}
                  pattern="[a-z0-9][a-z0-9._\-]{0,99}"
                  maxLength={100}
                  placeholder="support-chat"
                  className="font-mono"
                  value={modelId}
                  onChange={(e) => setModelId(e.target.value)}
                />
                <p className="text-muted-foreground text-xs">
                  {t('Lowercase letters, digits, dots, underscores, or hyphens.')}
                </p>
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="ai-model-name">{t('Display name')}</Label>
                <Input
                  id="ai-model-name"
                  required
                  maxLength={100}
                  placeholder={t('Support Chat')}
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                />
                <p className="text-muted-foreground text-xs">
                  {t('Human-readable name shown in the dashboard.')}
                </p>
              </div>
            </div>

            <div className="space-y-2">
              <Label htmlFor="ai-model-routing">{t('Routing')}</Label>
              <Select
                value={routerId || DIRECT_CONNECTION_VALUE}
                onValueChange={(value) => {
                  const nextRouterId =
                    value === DIRECT_CONNECTION_VALUE ? '' : value;
                  setValidationError(null);
                  setRouterId(nextRouterId);
                  if (!nextRouterId) {
                    setTargets((rows) => [
                      {
                        ...(rows.find((row) => !row.fallback) ??
                          rows[0] ??
                          emptyTarget),
                        fallback: false,
                      },
                    ]);
                  }
                }}
              >
                <SelectTrigger id="ai-model-routing">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={DIRECT_CONNECTION_VALUE}>
                    {t('Direct connection')}
                  </SelectItem>
                  {routers.data?.map((r) => (
                    <SelectItem key={r.id} value={r.id}>
                      {r.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>

              {routerId && router.data && (
                <div className="bg-muted/30 space-y-2 rounded-lg border p-3">
                  <div className="text-muted-foreground flex items-center gap-1.5 text-xs font-medium">
                    <LuGitBranch className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>{t('Router tiers preview')}</span>
                  </div>
                  <ul className="space-y-1.5 text-xs">
                    {router.data.tiers.flatMap((tier) =>
                      tier.nodes.map((node) => (
                        <li
                          key={node.id}
                          className="flex flex-wrap items-center gap-1.5"
                        >
                          <span className="text-muted-foreground font-medium">
                            {t('Tier {{num}}', { num: tier.order + 1 })}
                          </span>
                          <span className="text-muted-foreground">·</span>
                          <span className="font-medium">
                            {node.gateway.name}
                          </span>
                          <ProviderBadge provider={node.provider} />
                          <span className="text-muted-foreground font-mono">
                            {node.modelOverride || t('Binding deployment')}
                          </span>
                          {(!node.enabled || !router.data?.enabled) && (
                            <Badge
                              variant="secondary"
                              className="px-1.5 py-0 text-[10px] font-normal"
                            >
                              {t('Disabled')}
                            </Badge>
                          )}
                        </li>
                      ))
                    )}
                  </ul>
                </div>
              )}
            </div>

            <div className="space-y-3">
              <div className="flex items-center justify-between gap-2">
                <Label>{t('Deployments')}</Label>
                {(routerId || !targets.length) && (
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    Icon={LuPlus}
                    onClick={() => {
                      setValidationError(null);
                      setTargets((rows) => [...rows, emptyTarget]);
                    }}
                  >
                    {t('Add deployment')}
                  </Button>
                )}
              </div>

              <div className="space-y-3">
                {targets.map((row, i) => {
                  const selectedConnection = connections.items.find(
                    (g) => g.id === row.gatewayId
                  );
                  const availableProviders = connections.providers.filter(
                    (p) =>
                      !selectedConnection?.provider ||
                      selectedConnection.provider === p
                  );

                  return (
                    <div
                      key={i}
                      className="bg-card overflow-hidden rounded-lg border"
                    >
                      <div className="bg-muted/30 flex items-center justify-between gap-2 border-b px-3.5 py-2">
                        <div className="flex items-center gap-2">
                          <span className="text-xs font-semibold">
                            {t('Deployment {{num}}', { num: i + 1 })}
                          </span>
                          <Badge
                            variant={row.fallback ? 'secondary' : 'outline'}
                            className="px-1.5 py-0 text-[10px] font-normal"
                          >
                            {row.fallback
                              ? t('Fallback model')
                              : t('Primary model')}
                          </Badge>
                        </div>

                        {targets.length > 1 && (
                          <Button
                            type="button"
                            size="icon-sm"
                            variant="ghost"
                            Icon={LuTrash}
                            aria-label={t('Remove deployment')}
                            title={t('Remove deployment')}
                            onClick={() => {
                              setValidationError(null);
                              setTargets((rows) =>
                                rows.filter((_, j) => j !== i)
                              );
                            }}
                          />
                        )}
                      </div>

                      <div className="space-y-3 p-3.5">
                        <div className="grid gap-3 sm:grid-cols-2">
                          <div className="space-y-1.5">
                            <Label htmlFor={`deployment-connection-${i}`}>
                              {t('Connection')}
                            </Label>
                            <Select
                              value={
                                row.gatewayId || UNSELECTED_CONNECTION_VALUE
                              }
                              onValueChange={(value) => {
                                if (value === UNSELECTED_CONNECTION_VALUE) {
                                  patch(i, { gatewayId: '' });
                                  return;
                                }
                                const item = connections.items.find(
                                  (g) => g.id === value
                                );
                                patch(i, {
                                  gatewayId: item?.id ?? '',
                                  provider:
                                    connections.providers.find(
                                      (p) => p === item?.provider
                                    ) ?? row.provider,
                                  upstreamModel:
                                    item?.customModelName ?? row.upstreamModel,
                                });
                              }}
                            >
                              <SelectTrigger id={`deployment-connection-${i}`}>
                                <SelectValue
                                  placeholder={t('Select connection')}
                                />
                              </SelectTrigger>
                              <SelectContent>
                                <SelectItem value={UNSELECTED_CONNECTION_VALUE}>
                                  <span className="text-muted-foreground">
                                    {t('Select connection')}
                                  </span>
                                </SelectItem>
                                {connections.items.map((g) => (
                                  <SelectItem key={g.id} value={g.id}>
                                    {g.name}
                                  </SelectItem>
                                ))}
                              </SelectContent>
                            </Select>
                          </div>

                          <div className="space-y-1.5">
                            <Label htmlFor={`deployment-provider-${i}`}>
                              {t('Provider')}
                            </Label>
                            <Select
                              value={row.provider}
                              onValueChange={(value) => {
                                const nextProvider = connections.providers.find(
                                  (p) => p === value
                                );
                                if (nextProvider) {
                                  patch(i, { provider: nextProvider });
                                }
                              }}
                            >
                              <SelectTrigger id={`deployment-provider-${i}`}>
                                <SelectValue />
                              </SelectTrigger>
                              <SelectContent>
                                {availableProviders.map((p) => (
                                  <SelectItem key={p} value={p}>
                                    {formatAIModelProvider(p)}
                                  </SelectItem>
                                ))}
                              </SelectContent>
                            </Select>
                          </div>
                        </div>

                        <div className="space-y-1.5">
                          <Label htmlFor={`deployment-upstream-${i}`}>
                            {t('Upstream model')}
                          </Label>
                          <Input
                            id={`deployment-upstream-${i}`}
                            required={published || !!row.gatewayId}
                            maxLength={256}
                            placeholder="gpt-4o-mini"
                            className="font-mono"
                            value={row.upstreamModel}
                            onChange={(e) =>
                              patch(i, { upstreamModel: e.target.value })
                            }
                          />
                        </div>

                        {routerId && (
                          <div className="flex items-center justify-between gap-3 rounded-md border px-3 py-2">
                            <div className="space-y-0.5">
                              <Label
                                htmlFor={`deployment-fallback-${i}`}
                                className="text-xs font-medium"
                              >
                                {t('Try as a fallback model')}
                              </Label>
                              <p className="text-muted-foreground text-xs">
                                {t(
                                  'Only used after primary deployments fail or cool down.'
                                )}
                              </p>
                            </div>
                            <Switch
                              id={`deployment-fallback-${i}`}
                              checked={row.fallback}
                              onCheckedChange={(checked) =>
                                patch(i, { fallback: checked })
                              }
                            />
                          </div>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>

            <div className="space-y-3 rounded-lg border p-3.5">
              <div className="space-y-1.5">
                <div className="flex items-center gap-2">
                  <Label htmlFor="ai-model-threshold">
                    {t('Daily spend alert (USD, UTC)')}
                  </Label>
                  <span className="text-muted-foreground text-xs">
                    {t('Optional')}
                  </span>
                </div>
                <Input
                  id="ai-model-threshold"
                  type="number"
                  min="0"
                  step="any"
                  placeholder="50"
                  value={threshold}
                  onChange={(e) => setThreshold(e.target.value)}
                />
              </div>
              {!!threshold && (
                <div className="space-y-1.5">
                  <Label>{t('Notification channel')}</Label>
                  <NotificationPickerV2
                    value={channel}
                    onValueChange={(v) => setChannel(v ?? '')}
                  />
                </div>
              )}
            </div>

            <div className="flex items-center justify-between gap-4 rounded-lg border px-3.5 py-3">
              <div className="space-y-0.5">
                <Label htmlFor="ai-model-publish" className="text-sm font-medium">
                  {t('Publish for API calls')}
                </Label>
                <p className="text-muted-foreground text-xs">
                  {t(
                    'Expose this model ID through the workspace OpenAI-compatible endpoint.'
                  )}
                </p>
              </div>
              <Switch
                id="ai-model-publish"
                checked={published}
                onCheckedChange={(checked) => {
                  setValidationError(null);
                  setPublished(checked);
                }}
              />
            </div>

            {validationError && (
              <Alert variant="destructive">
                <LuCircleAlert className="h-4 w-4" aria-hidden="true" />
                <AlertDescription>{validationError}</AlertDescription>
              </Alert>
            )}
          </div>

          <DialogFooter className="border-t px-6 py-3.5">
            <Button type="button" variant="outline" onClick={onClose}>
              {t('Cancel')}
            </Button>
            <Button
              type="submit"
              loading={mutation.isPending}
              disabled={!!threshold && !channel}
            >
              {t('Save')}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function ProviderConnectionEditor({
  connections,
  onClose,
}: {
  connections: Connections;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const workspaceId = useCurrentWorkspaceId();
  const [provider, setProvider] = useState<Target['provider']>('openai');
  const utils = trpc.useUtils();
  const create = trpc.aiGateway.create.useMutation({
    onError: defaultErrorHandler,
    onSuccess: async () => {
      await Promise.all([
        utils.aiGateway.all.invalidate({ workspaceId }),
        utils.aiModel.connections.invalidate({ workspaceId }),
      ]);
      onClose();
    },
  });

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="flex max-h-[85vh] flex-col gap-0 overflow-hidden p-0 sm:max-w-lg">
        <DialogHeader className="border-b px-6 py-4 pr-12">
          <DialogTitle>{t('Add connection')}</DialogTitle>
          <DialogDescription>
            {t(
              'You can rotate this connection’s API key. To use a different provider, create a new connection.'
            )}
          </DialogDescription>
        </DialogHeader>

        <form
          className="flex min-h-0 flex-1 flex-col"
          onSubmit={(event) => {
            event.preventDefault();
            const form = new FormData(event.currentTarget);
            create.mutate({
              workspaceId,
              provider,
              name: String(form.get('name')).trim(),
              modelApiKey: String(form.get('key')).trim(),
              customModelBaseUrl:
                provider === 'custom' ? String(form.get('url')).trim() : null,
              customModelName: null,
              customModelStrategy: null,
              customModelInputPrice: null,
              customModelOutputPrice: null,
            });
          }}
        >
          <div className="flex-1 space-y-4 overflow-y-auto px-6 py-4 text-sm">
            <div className="space-y-1.5">
              <Label htmlFor="connection-provider">{t('Provider')}</Label>
              <Select
                value={provider}
                onValueChange={(value) => {
                  const nextProvider = connections.providers.find(
                    (p) => p === value
                  );
                  if (nextProvider) {
                    setProvider(nextProvider);
                  }
                }}
              >
                <SelectTrigger id="connection-provider">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {connections.providers.map((p) => (
                    <SelectItem key={p} value={p}>
                      {formatAIModelProvider(p)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="connection-name">{t('Connection name')}</Label>
              <Input
                id="connection-name"
                name="name"
                maxLength={100}
                placeholder={t('OpenAI Production')}
                required
              />
            </div>

            {provider === 'custom' && (
              <div className="space-y-1.5">
                <Label htmlFor="connection-url">
                  {t('OpenAI-compatible base URL')}
                </Label>
                <Input
                  id="connection-url"
                  name="url"
                  type="url"
                  placeholder="https://api.example.com/v1"
                  required
                />
              </div>
            )}

            <div className="space-y-1.5">
              <Label htmlFor="connection-key">{t('Provider API key')}</Label>
              <Input
                id="connection-key"
                name="key"
                type="password"
                autoComplete="new-password"
                placeholder="sk-..."
                required
              />
            </div>
          </div>

          <DialogFooter className="border-t px-6 py-3.5">
            <Button type="button" variant="outline" onClick={onClose}>
              {t('Cancel')}
            </Button>
            <Button type="submit" loading={create.isPending}>
              {t('Save connection')}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
