import { useRememberedResource } from '@/hooks/useRememberedResource';
import { trpc } from '@/api/trpc';
import { CommonHeader } from '@/components/CommonHeader';
import { CommonWrapper } from '@/components/CommonWrapper';
import { ErrorTip } from '@/components/ErrorTip';
import { Loading } from '@/components/Loading';
import { NotFoundTip } from '@/components/NotFoundTip';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { ScrollArea, ScrollBar } from '@/components/ui/scroll-area';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { useSettingsStore } from '@/store/settings';
import {
  useCurrentWorkspaceId,
  useHasAdminPermission,
  useHasWritePermission,
} from '@/store/user';
import { routeAuthBeforeLoad } from '@/utils/route';
import { createFileRoute, Link, useNavigate } from '@tanstack/react-router';
import { LuArrowLeft, LuPencil, LuTrash } from 'react-icons/lu';
import { useTranslation } from '@i18next-toolkit/react';
import { ApplicationOverviewCard } from '@/components/application/ApplicationOverviewCard';
import { ApplicationDetailCard } from '@/components/application/ApplicationDetailCard';
import { ApplicationStatsChart } from '@/components/application/ApplicationStatsChart';
import { AlertConfirm } from '@/components/AlertConfirm';
import { message } from 'antd';
import { ApplicationCompareTab } from '@/components/application/ApplicationCompareTab';
import { ApplicationCountryChart } from '@/components/application/ApplicationCountryChart';
import { ApplicationOSChart } from '@/components/application/ApplicationOSChart';
import { ApplicationUsageBtn } from '@/components/application/ApplicationUsageBtn';
import { ApplicationVisitorMapBtn } from '@/components/application/ApplicationVisitorMapBtn';
import { ApplicationUsers } from '@/components/application/ApplicationUsers';

export const Route = createFileRoute('/application/$applicationId/')({
  beforeLoad: routeAuthBeforeLoad,
  component: PageComponent,
});

function PageComponent() {
  const { applicationId } = Route.useParams<{ applicationId: string }>();
  const workspaceId = useCurrentWorkspaceId();
  const alphaMode = useSettingsStore((state) => state.alphaMode);
  const resourceQuery = trpc.application.info.useQuery({
    workspaceId,
    applicationId,
  });
  useRememberedResource(`/application/${applicationId}`, resourceQuery);
  const { data: application, isLoading } = resourceQuery;
  const navigate = useNavigate();
  const hasAdminPermission = useHasAdminPermission();
  const hasWritePermission = useHasWritePermission();
  const { t } = useTranslation();
  const trpcUtils = trpc.useUtils();

  const deleteMutation = trpc.application.delete.useMutation({
    onError: (error) => {
      message.error(error.message);
    },
  });

  const handleDeleteApplication = async () => {
    await deleteMutation.mutateAsync({ workspaceId, applicationId });

    message.success(t('Delete Success'));

    await trpcUtils.application.all.refetch({ workspaceId });

    navigate({
      to: '/application',
    });
  };

  if (!applicationId) {
    return <ErrorTip />;
  }

  if (isLoading) {
    return <Loading />;
  }

  if (!application) {
    return <NotFoundTip />;
  }

  return (
    <CommonWrapper
      header={
        <CommonHeader
          title={application.name}
          desc={application.id}
          back={
            <Link to="/application/overview">
              <LuArrowLeft />
              {t('All applications')}
            </Link>
          }
          actions={
            <div className="space-x-2">
              <ApplicationVisitorMapBtn applicationId={applicationId} />
              <ApplicationUsageBtn applicationId={applicationId} />
              {hasWritePermission && (
                <>
                  <Button
                    size="icon"
                    variant="outline"
                    Icon={LuPencil}
                    aria-label={t('Edit Application')}
                    onClick={() =>
                      navigate({
                        to: '/application/$applicationId/edit',
                        params: {
                          applicationId,
                        },
                      })
                    }
                  />
                  {hasAdminPermission && (
                    <AlertConfirm
                      title={t('Delete Application') + ' ' + application.name}
                      description={t(
                        'Are you sure you want to delete this application? This action cannot be undone.'
                      )}
                      onConfirm={handleDeleteApplication}
                    >
                      <Button
                        size="icon"
                        variant="outline"
                        Icon={LuTrash}
                        aria-label={t('Delete Application')}
                      />
                    </AlertConfirm>
                  )}
                </>
              )}
            </div>
          }
        />
      }
    >
      <ScrollArea className="h-full overflow-hidden p-4">
        <ScrollBar orientation="horizontal" />

        {/* Use Tabs component to categorize data from different stores */}
        <Tabs defaultValue="overview" className="w-full">
          <TabsList variant="underline">
            <TabsTrigger value="overview">{t('Overview')}</TabsTrigger>
            {alphaMode && (
              <TabsTrigger value="users">
                {t('User properties')}
                <Badge variant="secondary" className="ml-2 px-1.5 py-0">
                  {t('Alpha')}
                </Badge>
              </TabsTrigger>
            )}
            {application.applicationStoreInfos.some(
              (info) => info.storeType === 'appstore'
            ) && <TabsTrigger value="appstore">{t('App Store')}</TabsTrigger>}
            {application.applicationStoreInfos.some(
              (info) => info.storeType === 'googleplay'
            ) && (
              <TabsTrigger value="googleplay">{t('Google Play')}</TabsTrigger>
            )}
          </TabsList>

          {/* Overview tab content */}
          <TabsContent value="overview" className="mt-4 flex flex-col gap-4">
            <div>
              <ApplicationStatsChart applicationId={applicationId} />
            </div>

            <div className="grid grid-cols-1 gap-5 md:grid-cols-2">
              <ApplicationCountryChart applicationId={applicationId} />
              <ApplicationOSChart applicationId={applicationId} />
            </div>

            <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
              {application.applicationStoreInfos.map((storeInfo) => (
                <ApplicationOverviewCard
                  key={storeInfo.storeType}
                  storeInfo={storeInfo}
                />
              ))}
            </div>
          </TabsContent>

          {alphaMode && (
            <TabsContent value="users" className="mt-4">
              <ApplicationUsers
                key={applicationId}
                applicationId={applicationId}
              />
            </TabsContent>
          )}

          {/* App Store tab content */}
          {application.applicationStoreInfos.some(
            (info) => info.storeType === 'appstore'
          ) && (
            <TabsContent value="appstore" className="mt-4 space-y-4">
              {(() => {
                const appStoreInfo = application.applicationStoreInfos.find(
                  (info) => info.storeType === 'appstore'
                );

                if (!appStoreInfo) {
                  return null;
                }

                return <ApplicationDetailCard storeInfo={appStoreInfo} />;
              })()}

              <ApplicationCompareTab
                storeType="appstore"
                applications={[
                  {
                    applicationId: application.id,
                    applicationName: application.name,
                  },
                ]}
              />
            </TabsContent>
          )}

          {/* Google Play tab content */}
          {application.applicationStoreInfos.some(
            (info) => info.storeType === 'googleplay'
          ) && (
            <TabsContent value="googleplay" className="mt-4 space-y-4">
              {(() => {
                const playStoreInfo = application.applicationStoreInfos.find(
                  (info) => info.storeType === 'googleplay'
                );

                if (!playStoreInfo) {
                  return null;
                }

                return <ApplicationDetailCard storeInfo={playStoreInfo} />;
              })()}

              <ApplicationCompareTab
                storeType="googleplay"
                applications={[
                  {
                    applicationId: application.id,
                    applicationName: application.name,
                  },
                ]}
              />
            </TabsContent>
          )}
        </Tabs>
      </ScrollArea>
    </CommonWrapper>
  );
}
