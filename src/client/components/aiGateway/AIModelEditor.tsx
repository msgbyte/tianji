import { useState } from 'react';
import { useTranslation } from '@i18next-toolkit/react';
import {
  AppRouterInput,
  AppRouterOutput,
  defaultErrorHandler,
  trpc,
} from '@/api/trpc';
import { useCurrentWorkspaceId } from '@/store/user';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { NotificationPickerV2 } from '@/components/notification/NotificationPickerV2';
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog';

type Model = NonNullable<AppRouterOutput['aiModel']['info']>;
type Target = AppRouterInput['aiModel']['create']['targets'][number];
type Connections = AppRouterOutput['aiModel']['connections'];
const emptyTarget: Target = {
  provider: 'openai',
  gatewayId: '',
  upstreamModel: '',
  fallback: false,
};
const selectClass = 'h-9 w-full rounded-md border bg-background px-2 text-sm';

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
    setTargets((rows) =>
      rows.map((row, i) => (i === index ? { ...row, ...data } : row))
    );
  }
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-h-[85vh] overflow-y-auto">
        <DialogTitle>{model ? t('Edit model') : t('Add model')}</DialogTitle>
        <form
          className="space-y-4 text-sm"
          onSubmit={(event) => {
            event.preventDefault();
            mutation.mutate({
              workspaceId,
              modelId,
              name,
              published,
              routerId: routerId || null,
              targets: targets.filter((row) => row.gatewayId),
              dailyThreshold: threshold ? Number(threshold) : null,
              notificationId: threshold && channel ? channel : null,
            });
          }}
        >
          <label className="block">
            {t('Model ID')}
            <Input
              required
              disabled={!!model}
              pattern="[a-z0-9][a-z0-9._\-]{0,99}"
              maxLength={100}
              placeholder="support-chat"
              value={modelId}
              onChange={(e) => setModelId(e.target.value)}
            />
          </label>
          <label className="block">
            {t('Display name')}
            <Input
              required
              maxLength={100}
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
          </label>
          <label className="block">
            {t('Routing')}
            <select
              className={selectClass}
              value={routerId}
              onChange={(e) => {
                setRouterId(e.target.value);
                if (!e.target.value)
                  setTargets((rows) => [
                    {
                      ...(rows.find((row) => !row.fallback) ??
                        rows[0] ??
                        emptyTarget),
                      fallback: false,
                    },
                  ]);
              }}
            >
              <option value="">{t('Direct connection')}</option>
              {routers.data?.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.name}
                </option>
              ))}
            </select>
          </label>
          {routerId && router.data && (
            <ul className="text-muted-foreground list-inside list-disc">
              {router.data.tiers.flatMap((tier) =>
                tier.nodes.map((node) => (
                  <li key={node.id}>
                    {t('Tier {{num}}', { num: tier.order + 1 })} ·{' '}
                    {node.gateway.name} / {node.provider} ·{' '}
                    {node.modelOverride || t('Binding deployment')}{' '}
                    {(!node.enabled || !router.data?.enabled) &&
                      t('(disabled)')}
                  </li>
                ))
              )}
            </ul>
          )}
          {targets.map((row, i) => (
            <fieldset key={i} className="space-y-2 rounded-md border p-3">
              <legend className="px-1">
                {t('Deployment {{num}}', { num: i + 1 })}
              </legend>
              <label className="block">
                {t('Connection')}
                <select
                  required={published || !!row.upstreamModel}
                  className={selectClass}
                  value={row.gatewayId}
                  onChange={(e) => {
                    const item = connections.items.find(
                      (g) => g.id === e.target.value
                    );
                    patch(i, {
                      gatewayId: item?.id ?? '',
                      provider:
                        connections.providers.find(
                          (p) => p === item?.provider
                        ) ?? row.provider,
                      upstreamModel: item?.customModelName ?? row.upstreamModel,
                    });
                  }}
                >
                  <option value="">{t('Select connection')}</option>
                  {connections.items.map((g) => (
                    <option key={g.id} value={g.id}>
                      {g.name}
                    </option>
                  ))}
                </select>
              </label>
              <label className="block">
                {t('Provider')}
                <select
                  className={selectClass}
                  value={row.provider}
                  onChange={(e) =>
                    patch(i, {
                      provider: connections.providers.find(
                        (p) => p === e.target.value
                      )!,
                    })
                  }
                >
                  {connections.providers
                    .filter((p) => {
                      const fixed = connections.items.find(
                        (g) => g.id === row.gatewayId
                      )?.provider;
                      return !fixed || fixed === p;
                    })
                    .map((p) => (
                      <option key={p}>{p}</option>
                    ))}
                </select>
              </label>
              <label className="block">
                {t('Upstream model')}
                <Input
                  required={published || !!row.gatewayId}
                  maxLength={256}
                  value={row.upstreamModel}
                  onChange={(e) => patch(i, { upstreamModel: e.target.value })}
                />
              </label>
              {routerId && (
                <label className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    checked={row.fallback}
                    onChange={(e) => patch(i, { fallback: e.target.checked })}
                  />
                  {t('Try as a fallback model')}
                </label>
              )}
              {targets.length > 1 && (
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() =>
                    setTargets((rows) => rows.filter((_, j) => j !== i))
                  }
                >
                  {t('Remove deployment')}
                </Button>
              )}
            </fieldset>
          ))}
          {(routerId || !targets.length) && (
            <Button
              type="button"
              variant="outline"
              onClick={() => setTargets((rows) => [...rows, emptyTarget])}
            >
              {t('Add deployment')}
            </Button>
          )}
          <label className="block">
            {t('Daily spend alert (USD, UTC)')}
            <Input
              type="number"
              min="0"
              step="any"
              value={threshold}
              onChange={(e) => setThreshold(e.target.value)}
            />
          </label>
          {!!threshold && (
            <NotificationPickerV2
              value={channel}
              onValueChange={(v) => setChannel(v ?? '')}
            />
          )}
          <label className="flex items-center gap-2">
            <input
              type="checkbox"
              checked={published}
              onChange={(e) => setPublished(e.target.checked)}
            />
            {t('Publish for API calls')}
          </label>
          <Button
            type="submit"
            loading={mutation.isPending}
            disabled={!!threshold && !channel}
          >
            {t('Save')}
          </Button>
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
      <DialogContent className="max-h-[85vh] overflow-y-auto">
        <DialogTitle>{t('Add connection')}</DialogTitle>
        <form
          className="space-y-4 text-sm"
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
          <label className="block">
            {t('Provider')}
            <select
              className={selectClass}
              value={provider}
              onChange={(e) =>
                setProvider(
                  connections.providers.find((p) => p === e.target.value)!
                )
              }
            >
              {connections.providers.map((p) => (
                <option key={p}>{p}</option>
              ))}
            </select>
          </label>
          <p className="text-muted-foreground text-sm">
            {t(
              'You can rotate this connection’s API key. To use a different provider, create a new connection.'
            )}
          </p>
          <label className="block">
            {t('Connection name')}
            <Input name="name" maxLength={100} required />
          </label>
          {provider === 'custom' && (
            <label className="block">
              {t('OpenAI-compatible base URL')}
              <Input name="url" type="url" required />
            </label>
          )}
          <label className="block">
            {t('Provider API key')}
            <Input
              name="key"
              type="password"
              autoComplete="new-password"
              required
            />
          </label>
          <Button type="submit" loading={create.isPending}>
            {t('Save connection')}
          </Button>
        </form>
      </DialogContent>
    </Dialog>
  );
}
