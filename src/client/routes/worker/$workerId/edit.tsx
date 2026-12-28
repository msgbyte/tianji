import { useRememberedResource } from '@/hooks/useRememberedResource';
import { createFileRoute, useNavigate } from '@tanstack/react-router';
import { isTRPCClientError } from '@trpc/client';
import { useTranslation } from '@i18next-toolkit/react';
import {
  useCurrentWorkspaceId,
  useHasAdminPermission,
} from '@/store/user';
import { CommonWrapper } from '@/components/CommonWrapper';
import { routeAuthBeforeLoad } from '@/utils/route';
import { CommonHeader } from '@/components/CommonHeader';
import { ScrollArea } from '@/components/ui/scroll-area';
import { defaultErrorHandler, trpc } from '@/api/trpc';
import { toast } from 'sonner';
import { Loading } from '@/components/Loading';
import { ErrorTip } from '@/components/ErrorTip';
import {
  WorkerEditForm,
  WorkerEditFormValues,
} from '@/components/worker/WorkerEditForm';
import { useEvent } from '@/hooks/useEvent';

export const Route = createFileRoute('/worker/$workerId/edit')({
  beforeLoad: routeAuthBeforeLoad,
  component: PageComponent,
});

function PageComponent() {
  const { workerId } = Route.useParams<{ workerId: string }>();
  const { t } = useTranslation();
  const workspaceId = useCurrentWorkspaceId();
  const hasAdminPermission = useHasAdminPermission();
  const navigate = useNavigate();
  const trpcUtils = trpc.useUtils();
  const workerQueryInput = { workspaceId, workerId };

  const resourceQuery = trpc.worker.get.useQuery(workerQueryInput);
  useRememberedResource(`/worker/${workerId}`, resourceQuery);
  const { data: worker, isLoading } = resourceQuery;
  const {
    data: environmentVariables,
    isLoading: isEnvironmentLoading,
  } = trpc.worker.getEnvironmentVariables.useQuery(workerQueryInput);
  const updateMutation = trpc.worker.upsert.useMutation();
  const visibilityMutation = trpc.worker.setHttpVisibility.useMutation();

  const handleSubmit = useEvent(
    async (values: WorkerEditFormValues, visibilityOnly: boolean) => {
      if (!worker) return;

      const { ownerId, visibility, expectedUpdatedAt, ...workerValues } =
        values;
      try {
        if (visibilityOnly && visibility && expectedUpdatedAt) {
          await visibilityMutation.mutateAsync({
            ...workerQueryInput,
            visibility,
            expectedUpdatedAt,
          });
        } else {
          await updateMutation.mutateAsync({
            ...workerValues,
            ...(hasAdminPermission ? { ownerId } : {}),
            ...(visibility && {
              httpAccess: { visibility, expectedUpdatedAt },
            }),
            id: worker.id,
            workspaceId,
          });
        }
      } catch (error) {
        if (!isTRPCClientError(error)) throw error;
        defaultErrorHandler(error);
        return;
      }
      await Promise.all([
        trpcUtils.worker.get.refetch(workerQueryInput),
        trpcUtils.worker.all.invalidate({ workspaceId }),
        ...(!visibilityOnly
          ? [
              trpcUtils.worker.getEnvironmentVariables.refetch(workerQueryInput),
              trpcUtils.worker.getModuleBindings.refetch(workerQueryInput),
              trpcUtils.sharedModule.all.invalidate({ workspaceId }),
              trpcUtils.sharedModule.consumers.invalidate(),
            ]
          : []),
      ]);
      toast.success(t('Worker updated successfully'));
      navigate({
        to: '/worker/$workerId',
        params: { workerId },
      });
    }
  );

  if (isLoading || isEnvironmentLoading) {
    return <Loading />;
  }

  if (!worker || !environmentVariables) {
    return <ErrorTip />;
  }

  return (
    <CommonWrapper
      header={
        <CommonHeader
          backTo={`/worker/${workerId}`}
          title={t('Edit Worker')}
          desc={t('Modify worker configuration and code')}
        />
      }
    >
      <ScrollArea className="h-full overflow-hidden p-4">
        <WorkerEditForm
          key={workerId}
          workerId={workerId}
          defaultValues={{
            name: worker.name,
            description: worker.description || '',
            code: worker.code,
            visibility: worker.visibility,
            expectedUpdatedAt: worker.updatedAt,
            enableCron: worker.enableCron || false,
            cronExpression: worker.cronExpression || '',
            ownerId: worker.ownerId ?? undefined,
            environmentVariables,
          }}
          onSubmit={handleSubmit}
        />
      </ScrollArea>
    </CommonWrapper>
  );
}
