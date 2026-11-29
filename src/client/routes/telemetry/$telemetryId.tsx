import { useRememberedResource } from '@/hooks/useRememberedResource';
import { defaultErrorHandler, defaultSuccessHandler, trpc } from '@/api/trpc';
import { CommonHeader } from '@/components/CommonHeader';
import { CommonWrapper } from '@/components/CommonWrapper';
import { TelemetryMetricsTable } from '@/components/telemetry/TelemetryMetricsTable';
import { TelemetryOverview } from '@/components/telemetry/TelemetryOverview';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogContent,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from '@/components/ui/alert-dialog';
import { Button } from '@/components/ui/button';
import { ScrollArea, ScrollBar } from '@/components/ui/scroll-area';
import { useGlobalRangeDate } from '@/hooks/useGlobalRangeDate';
import { useCurrentWorkspaceId, useHasAdminPermission } from '@/store/user';
import { routeAuthBeforeLoad } from '@/utils/route';
import { useTranslation } from '@i18next-toolkit/react';
import { createFileRoute, useNavigate } from '@tanstack/react-router';
import { Card, Typography } from 'antd';
import { LuCodeXml, LuTrash } from 'react-icons/lu';
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from '@/components/ui/collapsible';
import { AlertConfirm } from '@/components/AlertConfirm';
import { useEvent } from '@/hooks/useEvent';

export const Route = createFileRoute('/telemetry/$telemetryId')({
  beforeLoad: routeAuthBeforeLoad,
  component: TelemetryDetailComponent,
});

function TelemetryDetailComponent() {
  const { telemetryId } = Route.useParams<{ telemetryId: string }>();
  const workspaceId = useCurrentWorkspaceId();
  const hasAdminPermission = useHasAdminPermission();
  const { t } = useTranslation();
  const { startDate, endDate } = useGlobalRangeDate();
  const resourceQuery = trpc.telemetry.info.useQuery({
    workspaceId,
    telemetryId,
  });
  useRememberedResource(`/telemetry/${telemetryId}`, resourceQuery);
  const { data: info } = resourceQuery;
  const { data: eventCount } = trpc.telemetry.eventCount.useQuery({
    workspaceId,
    telemetryId,
  });
  const deleteMutation = trpc.telemetry.delete.useMutation({
    onSuccess: defaultSuccessHandler,
    onError: defaultErrorHandler,
  });
  const trpcUtils = trpc.useUtils();
  const navigate = useNavigate();

  const handleDelete = useEvent(async () => {
    await deleteMutation.mutateAsync({ workspaceId, telemetryId });
    trpcUtils.telemetry.all.refetch();
    navigate({
      to: '/telemetry',
      replace: true,
    });
  });

  const startAt = startDate.valueOf();
  const endAt = endDate.valueOf();

  const blankGif = `${window.location.origin}/telemetry/${workspaceId}/${telemetryId}.gif`;
  const countBadgeUrl = `${window.location.origin}/telemetry/${workspaceId}/${telemetryId}/badge.svg`;

  return (
    <CommonWrapper
      header={
        <CommonHeader
          backTo="/telemetry"
          title={info?.name ?? ''}
          actions={
            <div className="space-x-2">
              {hasAdminPermission && (
                <AlertConfirm
                  title={t('Confirm to delete this telemetry?')}
                  description={t('Telemetry name: {{name}} | events: {{num}}', {
                    name: info?.name ?? '',
                    num: eventCount ?? 0,
                  })}
                  content={t('It will permanently delete the relevant data')}
                  onConfirm={handleDelete}
                >
                  <Button variant="outline" size="icon" Icon={LuTrash} />
                </AlertConfirm>
              )}

              <AlertDialog>
                <AlertDialogTrigger asChild>
                  <Button variant="outline" Icon={LuCodeXml}>
                    {t('Usage')}
                  </Button>
                </AlertDialogTrigger>
                <AlertDialogContent>
                  <AlertDialogHeader>
                    <AlertDialogTitle>{t('Usage')}</AlertDialogTitle>
                  </AlertDialogHeader>

                  <div className="space-y-2">
                    <p>{t('Here is some way to use telemetry:')}</p>
                    <Typography.Title level={3}>
                      {t('Insert to article:')}
                    </Typography.Title>
                    <p>
                      {t(
                        'if your article support raw html, you can direct insert it'
                      )}{' '}
                      <Typography.Text
                        code={true}
                        copyable={{ text: blankGif }}
                      >
                        {blankGif}
                      </Typography.Text>
                    </p>

                    <Collapsible>
                      <CollapsibleTrigger>{t('Advanced')}</CollapsibleTrigger>

                      <CollapsibleContent>
                        <div className="pl-5">
                          <p>
                            {t(
                              'Some website will not allow send `referer` field. so its maybe can not track source. so you can mark it by yourself. for example:'
                            )}
                          </p>
                          <p>
                            <Typography.Text code={true}>
                              {blankGif}?url=https://xxxxxxxx
                            </Typography.Text>
                          </p>
                        </div>
                      </CollapsibleContent>
                    </Collapsible>

                    <Typography.Title level={3}>
                      {t('Count your website visitor:')}
                    </Typography.Title>
                    <p>
                      {t(
                        'if your article support raw html, you can direct insert it'
                      )}{' '}
                      <Typography.Text
                        code={true}
                        copyable={{ text: countBadgeUrl }}
                      >
                        {countBadgeUrl}
                      </Typography.Text>
                    </p>
                    <p>
                      {t('Like this:')} <img src={countBadgeUrl} />
                    </p>
                  </div>

                  <AlertDialogFooter>
                    <AlertDialogAction>{t('Get!')}</AlertDialogAction>
                  </AlertDialogFooter>
                </AlertDialogContent>
              </AlertDialog>
            </div>
          }
        />
      }
    >
      <ScrollArea className="h-full overflow-hidden p-4">
        <ScrollBar orientation="horizontal" />

        <Card>
          <Card.Grid hoverable={false} className="!w-full">
            <TelemetryOverview
              telemetryId={telemetryId}
              showDateFilter={true}
              workspaceId={workspaceId}
            />
          </Card.Grid>

          <Card.Grid
            hoverable={false}
            className="min-h-[470px] !w-full sm:!w-1/3"
          >
            <TelemetryMetricsTable
              telemetryId={telemetryId}
              type="source"
              title={[t('Source'), t('Views')]}
              startAt={startAt}
              endAt={endAt}
            />
          </Card.Grid>

          <Card.Grid
            hoverable={false}
            className="min-h-[470px] !w-full sm:!w-1/3"
          >
            <TelemetryMetricsTable
              telemetryId={telemetryId}
              type="event"
              title={[t('Events'), t('Views')]}
              startAt={startAt}
              endAt={endAt}
            />
          </Card.Grid>

          <Card.Grid
            hoverable={false}
            className="min-h-[470px] !w-full sm:!w-1/3"
          >
            <TelemetryMetricsTable
              telemetryId={telemetryId}
              type="country"
              title={[t('Country or Region'), t('Visitors')]}
              startAt={startAt}
              endAt={endAt}
            />
          </Card.Grid>
        </Card>
      </ScrollArea>
    </CommonWrapper>
  );
}
