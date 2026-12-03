import { useState } from 'react';
import { createFileRoute, Link, useNavigate } from '@tanstack/react-router';
import { useTranslation } from '@i18next-toolkit/react';
import { trpc } from '@/api/trpc';
import { CommonHeader } from '@/components/CommonHeader';
import { CommonWrapper } from '@/components/CommonWrapper';
import { ErrorTip } from '@/components/ErrorTip';
import { Loading } from '@/components/Loading';
import {
  AIModelEditor,
  ProviderConnectionEditor,
} from '@/components/aiGateway/AIModelEditor';
import { Input } from '@/components/ui/input';
import { Button } from '@/components/ui/button';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { useCurrentWorkspaceId, useHasWritePermission } from '@/store/user';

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
  const [editor, setEditor] = useState<'model' | 'connection' | null>(null);
  return (
    <CommonWrapper
      header={
        <CommonHeader
          backTo="/aiGateway"
          title={t('Models')}
          desc={workspaceId}
        />
      }
    >
      <div className="h-full overflow-auto p-4">
        <Tabs defaultValue="models">
          <TabsList variant="underline">
            <TabsTrigger value="models">{t('Business models')}</TabsTrigger>
            <TabsTrigger value="connections">
              {t('Provider connections')}
            </TabsTrigger>
          </TabsList>
          <TabsContent value="models" className="space-y-3">
            {canWrite && (
              <Button
                disabled={!connections.data}
                onClick={() => setEditor('model')}
              >
                {t('Add model')}
              </Button>
            )}
            {models.isError ? (
              <ErrorTip />
            ) : models.isLoading ? (
              <Loading />
            ) : models.data?.length ? (
              <div className="divide-y rounded-md border">
                {models.data.map((model) => (
                  <Link
                    key={model.modelId}
                    to="/aiGateway/models/$modelId"
                    params={{ modelId: model.modelId }}
                    className="hover:bg-muted flex items-center justify-between gap-3 p-3"
                  >
                    <div>
                      <strong>{model.name}</strong>
                      <div className="text-muted-foreground font-mono text-xs">
                        {model.modelId}
                      </div>
                    </div>
                    <span className="text-sm">
                      {model.published ? t('Published') : t('Draft')}
                    </span>
                  </Link>
                ))}
              </div>
            ) : (
              <p>{t('No business models in this workspace.')}</p>
            )}
            <details>
              <summary className="cursor-pointer text-sm">
                {t('Find model history by ID')}
              </summary>
              <form
                className="mt-2 flex max-w-sm gap-2"
                onSubmit={(e) => {
                  e.preventDefault();
                  const modelId = String(
                    new FormData(e.currentTarget).get('modelId')
                  ).trim();
                  navigate({
                    to: '/aiGateway/models/$modelId',
                    params: { modelId },
                    search: { tab: 'requests' },
                  });
                }}
              >
                <Input
                  aria-label={t('Model ID')}
                  name="modelId"
                  required
                  pattern="[a-z0-9][a-z0-9._\-]{0,99}"
                  maxLength={100}
                  placeholder="support-chat"
                />
                <Button variant="outline" type="submit">
                  {t('View requests')}
                </Button>
              </form>
            </details>
          </TabsContent>
          <TabsContent value="connections" className="space-y-3">
            <p className="text-muted-foreground text-sm">
              {t(
                'Editing a connection affects every model and gateway client that uses it.'
              )}
            </p>
            {canWrite && (
              <Button
                disabled={!connections.data}
                onClick={() => setEditor('connection')}
              >
                {t('Add connection')}
              </Button>
            )}
            {connections.isError ? (
              <ErrorTip />
            ) : connections.isLoading ? (
              <Loading />
            ) : connections.data?.items.length ? (
              <ul className="divide-y rounded-md border">
                {connections.data.items.map((g) => (
                  <li
                    key={g.id}
                    className="flex flex-wrap items-center justify-between gap-3 p-3"
                  >
                    <div>
                      <strong>{g.name}</strong>
                      <div className="text-muted-foreground text-xs">
                        {g.provider ??
                          (g.routerProviders.length
                            ? g.routerProviders.join(', ')
                            : t('Select provider in binding'))}{' '}
                        ·{' '}
                        {g.hasKey
                          ? t('Credential configured')
                          : t('No credential')}
                      </div>
                      {g.hasBaseUrlMismatch && (
                        <div className="text-destructive text-xs">
                          {g.provider === 'custom'
                            ? t(
                                'Set a base URL to enable this custom connection.'
                              )
                            : t(
                                'Clear the custom base URL to use this provider.'
                              )}
                        </div>
                      )}
                    </div>
                    <Link
                      className="text-primary underline"
                      to={
                        canWrite
                          ? '/aiGateway/$gatewayId/edit'
                          : '/aiGateway/$gatewayId'
                      }
                      params={{ gatewayId: g.id }}
                    >
                      {canWrite ? t('Configure connection') : t('View gateway')}
                    </Link>
                  </li>
                ))}
              </ul>
            ) : (
              <p>{t('No provider connections in this workspace.')}</p>
            )}
          </TabsContent>
        </Tabs>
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
      </div>
    </CommonWrapper>
  );
}
