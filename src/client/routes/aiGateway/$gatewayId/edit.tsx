import { useRememberedResource } from '@/hooks/useRememberedResource';
import { CommonHeader } from '@/components/CommonHeader';
import { routeAuthBeforeLoad } from '@/utils/route';
import { createFileRoute, useNavigate } from '@tanstack/react-router';
import { useTranslation } from '@i18next-toolkit/react';
import { useEvent } from '@/hooks/useEvent';
import { useCurrentWorkspaceId, useHasAdminPermission } from '@/store/user';
import { defaultErrorHandler, trpc } from '@/api/trpc';
import { CommonWrapper } from '@/components/CommonWrapper';
import { ErrorTip } from '@/components/ErrorTip';
import { Loading } from '@/components/Loading';
import { ScrollArea } from '@/components/ui/scroll-area';
import {
  AIGatewayEditForm,
  AIGatewayEditFormValues,
} from '@/components/aiGateway/AIGatewayEditForm';
import {
  parseAIGatewayCustomModelStrategy,
  stringifyAIGatewayCustomModelStrategy,
} from '@/components/aiGateway/AIGatewayStrategyEditor.utils';
import { toast } from 'sonner';
import { useMemo } from 'react';

export const Route = createFileRoute('/aiGateway/$gatewayId/edit')({
  beforeLoad: routeAuthBeforeLoad,
  component: AIGatewayEditComponent,
});

function AIGatewayEditComponent() {
  const { t } = useTranslation();
  const { gatewayId } = Route.useParams<{ gatewayId: string }>();
  const workspaceId = useCurrentWorkspaceId();
  const hasAdminPermission = useHasAdminPermission();
  const navigate = useNavigate();
  const trpcUtils = trpc.useUtils();

  const resourceQuery = trpc.aiGateway.info.useQuery({
    workspaceId,
    gatewayId,
  });
  useRememberedResource(`/aiGateway/${gatewayId}`, resourceQuery);
  const { data: gatewayInfo, isLoading } = resourceQuery;

  const { data: workspaceMembers = [], isLoading: isLoadingWorkspaceMembers } =
    trpc.workspace.members.useQuery({
      workspaceId,
    });
  const memberOptions = useMemo(
    () =>
      workspaceMembers.map((member) => ({
        id: member.userId,
        username: member.user.username,
        nickname: member.user.nickname,
        email: member.user.email,
        avatar: member.user.avatar,
      })),
    [workspaceMembers]
  );

  const updateGatewayMutation = trpc.aiGateway.update.useMutation({
    onError: defaultErrorHandler,
  });

  const testConnectionMutation = trpc.aiGateway.testConnection.useMutation({
    onSuccess: ({ model, durationMs }) => {
      toast.success(t('Connection successful'), {
        description: `${t('Model')}: ${model} · ${durationMs} ms`,
      });
    },
    onError: defaultErrorHandler,
  });

  const handleSubmit = useEvent(async (values: AIGatewayEditFormValues) => {
    const res = await updateGatewayMutation.mutateAsync({
      workspaceId,
      gatewayId,
      name: values.name,
      zeroDataRetention: values.zeroDataRetention,
      modelApiKey: values.modelApiKey,
      ...(hasAdminPermission && {
        allowedUserIds: values.allowedUserIds ?? [],
      }),
      customModelBaseUrl: values.customModelBaseUrl ?? null,
      customModelName: values.customModelName ?? null,
      customModelStrategy: parseAIGatewayCustomModelStrategy(
        values.customModelStrategy
      ),
      customModelInputPrice: values.customModelInputPrice ?? null,
      customModelOutputPrice: values.customModelOutputPrice ?? null,
    });

    trpcUtils.aiGateway.info.setData({ workspaceId, gatewayId }, res);
    trpcUtils.aiGateway.all.refetch();

    navigate({
      to: '/aiGateway/$gatewayId',
      params: {
        gatewayId: res.id || gatewayId,
      },
    });
  });

  const handleTestConnection = useEvent((values: AIGatewayEditFormValues) => {
    testConnectionMutation.mutate({
      workspaceId,
      gatewayId,
      modelApiKey:
        values.modelApiKey === undefined
          ? undefined
          : values.modelApiKey?.trim() || null,
      customModelBaseUrl: values.customModelBaseUrl?.trim() || null,
      customModelName: values.customModelName?.trim() || null,
    });
  });

  if (!gatewayId) {
    return <ErrorTip />;
  }

  if (isLoading) {
    return <Loading />;
  }

  return (
    <CommonWrapper
      header={
        <CommonHeader
          backTo={`/aiGateway/${gatewayId}`}
          title={t('Edit AI Gateway')}
        />
      }
    >
      <ScrollArea className="h-full overflow-hidden p-4">
        <AIGatewayEditForm
          hasModelApiKey={gatewayInfo?.hasModelApiKey}
          workspaceMembers={memberOptions}
          isLoadingWorkspaceMembers={isLoadingWorkspaceMembers}
          canEditAllowedUsers={hasAdminPermission}
          defaultValues={
            gatewayInfo
              ? {
                  name: gatewayInfo.name,
                  zeroDataRetention: gatewayInfo.zeroDataRetention,
                  allowedUserIds: gatewayInfo.allowedUserIds ?? [],
                  customModelBaseUrl: gatewayInfo.customModelBaseUrl,
                  customModelName: gatewayInfo.customModelName,
                  customModelStrategy: stringifyAIGatewayCustomModelStrategy(
                    gatewayInfo.customModelStrategy
                  ),
                  customModelInputPrice: gatewayInfo.customModelInputPrice,
                  customModelOutputPrice: gatewayInfo.customModelOutputPrice,
                }
              : undefined
          }
          onSubmit={handleSubmit}
          onTestConnection={handleTestConnection}
          isTestingConnection={testConnectionMutation.isPending}
        />
      </ScrollArea>
    </CommonWrapper>
  );
}
