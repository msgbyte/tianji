import { useRememberedResource } from '@/hooks/useRememberedResource';
import { createFileRoute, useNavigate } from '@tanstack/react-router';
import { AIGatewayLogTable } from '@/components/aiGateway/AIGatewayLogTable';
import { AIGatewayOverview } from '@/components/aiGateway/AIGatewayOverview';
import { AIGatewayAnalytics } from '@/components/aiGateway/AIGatewayAnalytics';
import { AIGatewayCodeExampleBtn } from '@/components/aiGateway/AIGatewayCodeExampleBtn';
import { AIGatewayActionsMenu } from '@/components/aiGateway/AIGatewayActionsMenu';
import { useState, useRef, useEffect } from 'react';
import { SearchInput } from '@/components/ui/input';
import { useTranslation } from '@i18next-toolkit/react';
import { Switch } from '@/components/ui/switch';
import { Label } from '@/components/ui/label';
import { trpc, defaultErrorHandler } from '@/api/trpc';
import { Button } from '@/components/ui/button';
import { CommonWrapper } from '@/components/CommonWrapper';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { CommonHeader } from '@/components/CommonHeader';
import { ErrorTip } from '@/components/ErrorTip';
import { Loading } from '@/components/Loading';
import {
  useCurrentWorkspaceId,
  useHasAdminPermission,
  useHasWritePermission,
} from '@/store/user';
import { routeAuthBeforeLoad } from '@/utils/route';
import { LuRefreshCw } from 'react-icons/lu';
import { message } from 'antd';
import { NotFoundTip } from '@/components/NotFoundTip';
import { useEvent } from '@/hooks/useEvent';
import { useWatch } from '@/hooks/useWatch';
import { useDebounce } from 'ahooks';
import { normalizeApiKeySearchQuery } from '@tianji/shared';

export const Route = createFileRoute('/aiGateway/$gatewayId/')({
  beforeLoad: routeAuthBeforeLoad,
  component: PageComponent,
});

function PageComponent() {
  const { gatewayId } = Route.useParams<{ gatewayId: string }>();
  const workspaceId = useCurrentWorkspaceId();
  const [_searchLogId, setSearchLogId] = useState<string>('');
  const searchLogId = useDebounce(_searchLogId);
  const [_searchApiKey, setSearchApiKey] = useState<string>('');
  const searchApiKey = useDebounce(_searchApiKey, { wait: 300 });
  const resourceQuery = trpc.aiGateway.info.useQuery({
    workspaceId,
    gatewayId,
  });
  useRememberedResource(`/aiGateway/${gatewayId}`, resourceQuery);
  const { data: gateway, isLoading } = resourceQuery;
  const navigate = useNavigate();
  const hasAdminPermission = useHasAdminPermission();
  const hasWritePermission = useHasWritePermission();
  const { t } = useTranslation();
  const trpcUtils = trpc.useUtils();

  useEffect(() => {
    setSearchApiKey('');
  }, [gatewayId]);

  const activeApiKeyFilter =
    normalizeApiKeySearchQuery(searchApiKey) || undefined;

  const deleteMutation = trpc.aiGateway.delete.useMutation({
    onError: defaultErrorHandler,
  });

  const handleDeleteGateway = useEvent(async () => {
    await deleteMutation.mutateAsync({
      workspaceId,
      gatewayId,
    });
    message.success(t('Delete Success'));

    await trpcUtils.aiGateway.all.refetch({ workspaceId });

    navigate({
      to: '/aiGateway',
      replace: true,
    });
  });

  const handleEditGateway = useEvent(() => {
    navigate({
      to: '/aiGateway/$gatewayId/edit',
      params: { gatewayId },
    });
  });

  if (!gatewayId) {
    return <ErrorTip />;
  }

  if (isLoading) {
    return <Loading />;
  }

  if (!gateway) {
    return <NotFoundTip />;
  }

  return (
    <CommonWrapper
      header={
        <CommonHeader
          backTo="/aiGateway"
          title={gateway.name}
          actions={
            <div className="flex flex-wrap items-center gap-2">
              <AIGatewayCodeExampleBtn gatewayId={gatewayId} />

              <AIGatewayActionsMenu
                gatewayId={gatewayId}
                gatewayName={gateway.name}
                canEdit={hasWritePermission}
                canDelete={hasAdminPermission}
                onEdit={handleEditGateway}
                onDelete={handleDeleteGateway}
              />
            </div>
          }
        />
      }
    >
      <div className="h-full overflow-hidden">
        <Tabs
          defaultValue="overview"
          className="flex h-full min-h-0 w-full flex-col items-start"
        >
          <TabsList variant="underline">
            <TabsTrigger value="overview">{t('Overview')}</TabsTrigger>
            <TabsTrigger value="analytics">{t('Analytics')}</TabsTrigger>
            <TabsTrigger value="logs">{t('Logs')}</TabsTrigger>
          </TabsList>

          <TabsContent
            value="overview"
            className="mt-4 w-full flex-1 space-y-4 overflow-hidden"
          >
            <div className="flex h-full w-full min-w-0 flex-col overflow-auto">
              <AIGatewayOverview gatewayId={gatewayId} />
            </div>
          </TabsContent>

          <TabsContent
            value="analytics"
            className="mt-4 w-full flex-1 space-y-4 overflow-hidden"
          >
            <div className="flex h-full w-full min-w-0 flex-col overflow-auto">
              <AIGatewayAnalytics gatewayId={gatewayId} />
            </div>
          </TabsContent>

          <TabsContent
            value="logs"
            className="mt-4 w-full flex-1 space-y-4 overflow-hidden"
          >
            <div className="flex h-full w-full min-w-0 flex-col overflow-auto">
              <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
                <h3 className="text-sm font-semibold">{t('Gateway Logs')}</h3>
                <div className="flex items-center space-x-2">
                  <ManualRefreshButton
                    gatewayId={gatewayId}
                    logId={searchLogId || undefined}
                    apiKey={activeApiKeyFilter}
                  />
                  <RealtimeUpdateButton
                    gatewayId={gatewayId}
                    logId={searchLogId || undefined}
                    apiKey={activeApiKeyFilter}
                  />
                </div>
              </div>
              <div className="mb-4 flex flex-wrap items-center gap-2">
                <SearchInput
                  placeholder={t('Search by Log ID')}
                  value={_searchLogId}
                  onChange={(e) => setSearchLogId(e.target.value)}
                  containerClassName="max-w-xs"
                />
                <SearchInput
                  placeholder={t('Search by API Key')}
                  value={_searchApiKey}
                  onChange={(e) => setSearchApiKey(e.target.value)}
                  containerClassName="max-w-xs"
                />
              </div>
              <AIGatewayLogTable
                gatewayId={gatewayId}
                logId={searchLogId || undefined}
                apiKey={activeApiKeyFilter}
              />
            </div>
          </TabsContent>
        </Tabs>
      </div>
    </CommonWrapper>
  );
}

interface RealtimeUpdateButtonProps {
  gatewayId: string;
  logId?: string;
  apiKey?: string;
}

interface ManualRefreshButtonProps {
  gatewayId: string;
  logId?: string;
  apiKey?: string;
}

function ManualRefreshButton({
  gatewayId,
  logId,
  apiKey,
}: ManualRefreshButtonProps) {
  const { t } = useTranslation();
  const workspaceId = useCurrentWorkspaceId();
  const trpcUtils = trpc.useUtils();
  const [isRefreshing, setIsRefreshing] = useState(false);

  const handleRefresh = useEvent(async () => {
    setIsRefreshing(true);
    try {
      await trpcUtils.aiGateway.logs.reset({
        workspaceId,
        gatewayId,
        logId,
        apiKey,
      });
    } finally {
      setIsRefreshing(false);
    }
  });

  return (
    <Button
      aria-label={t('Refresh logs')}
      variant="outline"
      size="icon"
      onClick={handleRefresh}
      disabled={isRefreshing}
      Icon={LuRefreshCw}
      loading={isRefreshing}
    />
  );
}

function RealtimeUpdateButton({
  gatewayId,
  logId,
  apiKey,
}: RealtimeUpdateButtonProps) {
  const { t } = useTranslation();
  const workspaceId = useCurrentWorkspaceId();
  const [isRealtime, setIsRealtime] = useState(false);
  const trpcUtils = trpc.useUtils();
  const timerRef = useRef<NodeJS.Timeout | null>(null);

  useWatch([isRealtime, gatewayId, logId, apiKey], () => {
    if (isRealtime) {
      timerRef.current = setInterval(() => {
        trpcUtils.aiGateway.logs.reset({
          workspaceId,
          gatewayId,
          logId,
          apiKey,
        });
      }, 4000);
    } else {
      if (timerRef.current) {
        clearInterval(timerRef.current);
        timerRef.current = null;
      }
    }

    return () => {
      if (timerRef.current) {
        clearInterval(timerRef.current);
        timerRef.current = null;
      }
    };
  });

  return (
    <div className="flex items-center space-x-2">
      <Switch
        id="realtime-mode"
        checked={isRealtime}
        onCheckedChange={setIsRealtime}
      />
      <Label htmlFor="realtime-mode">{t('Realtime Update')}</Label>
    </div>
  );
}
