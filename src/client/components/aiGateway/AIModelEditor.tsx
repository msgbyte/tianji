import { useRef, useState } from 'react';
import { useTranslation } from '@i18next-toolkit/react';
import {
  LuArrowDown,
  LuArrowUp,
  LuCircleAlert,
  LuPlus,
  LuTrash,
} from 'react-icons/lu';
import {
  AppRouterInput,
  AppRouterOutput,
  defaultErrorHandler,
  trpc,
} from '@/api/trpc';
import { formatAIModelProvider } from '@/components/aiGateway/AIModelBadges';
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

type TargetDraft = {
  id: number;
  provider: Target['provider'];
  gatewayId: string;
  upstreamModel: string;
  fallback: boolean;
  priority: string;
  weight: string;
};

const UNSELECTED_CONNECTION_VALUE = '__none__';
const MAX_TARGETS = 100;

function createEmptyTarget(id: number): TargetDraft {
  return {
    id,
    provider: 'openai',
    gatewayId: '',
    upstreamModel: '',
    fallback: false,
    priority: '1',
    weight: '100',
  };
}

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
  const nextIdRef = useRef((model?.targets.length ?? 1) + 1);
  const [modelId, setModelId] = useState(model?.modelId ?? '');
  const [name, setName] = useState(model?.name ?? '');
  const [published, setPublished] = useState(model?.published ?? false);
  const [targets, setTargets] = useState<TargetDraft[]>(() =>
    model?.targets.length
      ? model.targets.map((row, index) => ({
          id: index + 1,
          gatewayId: row.gatewayId,
          provider:
            connections.providers.find((p) => p === row.provider) ?? 'openai',
          upstreamModel: row.upstreamModel,
          fallback: row.fallback,
          priority: String(row.tier + 1),
          weight: String(row.weight),
        }))
      : [createEmptyTarget(1)]
  );
  const [threshold, setThreshold] = useState(model?.dailyThreshold ?? '');
  const [channel, setChannel] = useState(model?.notificationId ?? '');
  const [validationError, setValidationError] = useState<string | null>(null);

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

  function patch(index: number, data: Partial<TargetDraft>) {
    setValidationError(null);
    setTargets((rows) =>
      rows.map((row, i) => (i === index ? { ...row, ...data } : row))
    );
  }

  function moveTarget(from: number, to: number) {
    if (to < 0 || to >= targets.length) return;
    setValidationError(null);
    setTargets((rows) => {
      const next = [...rows];
      const [item] = next.splice(from, 1);
      next.splice(to, 0, item);
      return next;
    });
  }

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="flex max-h-[85vh] flex-col gap-0 overflow-hidden p-0 sm:max-w-xl">
        <DialogHeader className="border-b px-6 py-4 pr-12">
          <DialogTitle>{model ? t('Edit model') : t('Add model')}</DialogTitle>
          <DialogDescription>
            {t(
              'Configure the business model identifier, upstream deployments, priority routing, and spend alerts.'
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
            const activeRows = targets.filter((row) => row.gatewayId);
            if (
              activeRows.some((row) => !row.upstreamModel.trim()) ||
              (published && activeRows.length === 0)
            ) {
              setValidationError(
                t('Configure an upstream model for every deployment.')
              );
              return;
            }
            if (published && !activeRows.some((row) => !row.fallback)) {
              setValidationError(
                t('Configure at least one primary deployment before publishing.')
              );
              return;
            }

            const configuredTargets: Target[] = [];
            const seenKeys = new Set<string>();
            for (const [order, row] of activeRows.entries()) {
              const priorityText = row.priority.trim();
              const priorityNum = Number(priorityText);
              if (
                !priorityText ||
                !Number.isInteger(priorityNum) ||
                priorityNum < 1 ||
                priorityNum > 101
              ) {
                setValidationError(
                  t('Priority tier must be a whole number between 1 and 101.')
                );
                return;
              }
              const weightText = row.weight.trim();
              const weightNum = Number(weightText);
              if (
                !weightText ||
                !Number.isInteger(weightNum) ||
                weightNum < 0 ||
                weightNum > 100000
              ) {
                setValidationError(
                  t('Weight must be a whole number between 0 and 100000.')
                );
                return;
              }
              const upstreamModel = row.upstreamModel.trim();
              const dedupeKey = JSON.stringify([
                row.gatewayId,
                row.provider,
                upstreamModel,
              ]);
              if (seenKeys.has(dedupeKey)) {
                setValidationError(
                  t(
                    'Each deployment must use a unique connection, provider, and upstream model.'
                  )
                );
                return;
              }
              seenKeys.add(dedupeKey);
              configuredTargets.push({
                gatewayId: row.gatewayId,
                provider: row.provider,
                upstreamModel,
                fallback: row.fallback,
                tier: priorityNum - 1,
                order,
                weight: weightNum,
              });
            }

            setValidationError(null);
            mutation.mutate({
              workspaceId,
              modelId,
              name: name.trim(),
              published,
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

            <div className="space-y-3">
              <div className="space-y-1">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <Label>{t('Deployments')}</Label>
                    <span className="text-muted-foreground rounded border px-1.5 py-0.5 text-xs tabular-nums">
                      {targets.length}
                    </span>
                  </div>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    Icon={LuPlus}
                    disabled={targets.length >= MAX_TARGETS}
                    onClick={() => {
                      setValidationError(null);
                      const nextId = nextIdRef.current++;
                      setTargets((rows) => [...rows, createEmptyTarget(nextId)]);
                    }}
                  >
                    {t('Add deployment')}
                  </Button>
                </div>
                <p className="text-muted-foreground text-xs">
                  {t(
                    'Deployments with the same priority share traffic by weight. Lower priority numbers run first, and fallback models run after all primary deployments fail or cool down.'
                  )}
                </p>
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
                  const priorityDisplay = Math.max(
                    1,
                    Number.parseInt(row.priority, 10) || 1
                  );

                  return (
                    <div
                      key={row.id}
                      className="bg-card overflow-hidden rounded-lg border"
                    >
                      <div className="bg-muted/30 flex items-center justify-between gap-2 border-b px-3.5 py-2">
                        <div className="flex flex-wrap items-center gap-2">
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
                          <Badge
                            variant="outline"
                            className="px-1.5 py-0 text-[10px] font-normal tabular-nums"
                          >
                            {t('Priority {{num}}', { num: priorityDisplay })}
                          </Badge>
                        </div>

                        <div className="flex items-center gap-1">
                          {targets.length > 1 && (
                            <>
                              <Button
                                type="button"
                                size="icon-sm"
                                variant="ghost"
                                Icon={LuArrowUp}
                                disabled={i === 0}
                                aria-label={t('Move deployment up')}
                                title={t('Move deployment up')}
                                onClick={() => moveTarget(i, i - 1)}
                              />
                              <Button
                                type="button"
                                size="icon-sm"
                                variant="ghost"
                                Icon={LuArrowDown}
                                disabled={i === targets.length - 1}
                                aria-label={t('Move deployment down')}
                                title={t('Move deployment down')}
                                onClick={() => moveTarget(i, i + 1)}
                              />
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
                            </>
                          )}
                        </div>
                      </div>

                      <div className="space-y-3 p-3.5">
                        <div className="grid gap-3 sm:grid-cols-2">
                          <div className="space-y-1.5">
                            <Label htmlFor={`deployment-connection-${row.id}`}>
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
                              <SelectTrigger
                                id={`deployment-connection-${row.id}`}
                              >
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
                            <Label htmlFor={`deployment-provider-${row.id}`}>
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
                              <SelectTrigger
                                id={`deployment-provider-${row.id}`}
                              >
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
                          <Label htmlFor={`deployment-upstream-${row.id}`}>
                            {t('Upstream model')}
                          </Label>
                          <Input
                            id={`deployment-upstream-${row.id}`}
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

                        <div className="grid gap-3 sm:grid-cols-2">
                          <div className="space-y-1.5">
                            <Label htmlFor={`deployment-priority-${row.id}`}>
                              {t('Priority tier')}
                            </Label>
                            <Input
                              id={`deployment-priority-${row.id}`}
                              type="number"
                              min="1"
                              max="101"
                              step="1"
                              required={published || !!row.gatewayId}
                              value={row.priority}
                              onChange={(e) =>
                                patch(i, { priority: e.target.value })
                              }
                            />
                            <p className="text-muted-foreground text-xs">
                              {t('Lower numbers are tried first.')}
                            </p>
                          </div>

                          <div className="space-y-1.5">
                            <Label htmlFor={`deployment-weight-${row.id}`}>
                              {t('Weight')}
                            </Label>
                            <Input
                              id={`deployment-weight-${row.id}`}
                              type="number"
                              min="0"
                              max="100000"
                              step="1"
                              required={published || !!row.gatewayId}
                              value={row.weight}
                              onChange={(e) =>
                                patch(i, { weight: e.target.value })
                              }
                            />
                            <p className="text-muted-foreground text-xs">
                              {t('Relative traffic share within the same priority.')}
                            </p>
                          </div>
                        </div>

                        <div className="flex items-center justify-between gap-3 rounded-md border px-3 py-2">
                          <div className="space-y-0.5">
                            <Label
                              htmlFor={`deployment-fallback-${row.id}`}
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
                            id={`deployment-fallback-${row.id}`}
                            checked={row.fallback}
                            onCheckedChange={(checked) =>
                              patch(i, { fallback: checked })
                            }
                          />
                        </div>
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
