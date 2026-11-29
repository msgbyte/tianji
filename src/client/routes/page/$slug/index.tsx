import { useRememberedResource } from '@/hooks/useRememberedResource';
import { trpc } from '@/api/trpc';
import { AlertConfirm } from '@/components/AlertConfirm';
import { CommonHeader } from '@/components/CommonHeader';
import { CommonWrapper } from '@/components/CommonWrapper';
import { ErrorTip } from '@/components/ErrorTip';
import { HTMLRender } from '@/components/HTMLRender';
import { Loading } from '@/components/Loading';
import { NotFoundTip } from '@/components/NotFoundTip';
import { MonitorStatusPage } from '@/components/monitor/StatusPage';
import { Button } from '@/components/ui/button';
import { ScrollArea } from '@/components/ui/scroll-area';
import { useEvent } from '@/hooks/useEvent';
import { useHasAdminPermission, useHasWritePermission } from '@/store/user';
import { routeAuthBeforeLoad } from '@/utils/route';
import { useTranslation } from '@i18next-toolkit/react';
import { Link, createFileRoute, useNavigate } from '@tanstack/react-router';
import { LuEye, LuPencil, LuTrash } from 'react-icons/lu';

export const Route = createFileRoute('/page/$slug/')({
  beforeLoad: routeAuthBeforeLoad,
  component: PageComponent,
});

function PageComponent() {
  const { slug } = Route.useParams<{ slug: string }>();
  const { t } = useTranslation();
  const navigate = useNavigate();
  const resourceQuery = trpc.page.getPageInfo.useQuery({
    slug,
  });
  useRememberedResource(`/page/${slug}`, resourceQuery);
  const { data: pageInfo, isLoading } = resourceQuery;
  const trpcUtils = trpc.useUtils();
  const hasAdminPermission = useHasAdminPermission();
  const hasWritePermission = useHasWritePermission();

  const deletePageMutation = trpc.page.deletePage.useMutation();

  const handleDelete = useEvent(async () => {
    if (!pageInfo) {
      return;
    }

    await deletePageMutation.mutateAsync({
      workspaceId: pageInfo.workspaceId,
      id: pageInfo.id,
    });

    trpcUtils.page.getAllPages.refetch({
      workspaceId: pageInfo.workspaceId,
      type: 'status',
    });

    navigate({
      to: '/page',
      replace: true,
    });
  });

  if (!slug) {
    return <ErrorTip />;
  }

  if (isLoading) {
    return <Loading />;
  }

  if (!pageInfo) {
    return <NotFoundTip />;
  }

  return (
    <CommonWrapper
      header={
        <CommonHeader
          backTo="/page"
          title={pageInfo.title}
          actions={
            <div className="space-x-2">
              {hasWritePermission && (
                <Link to="/page/$slug/edit" params={{ slug }}>
                  <Button variant="outline" size="icon" Icon={LuPencil} />
                </Link>
              )}

              {hasAdminPermission && (
                <AlertConfirm
                  title={t('Confirm to delete this page?')}
                  content={t('It will permanently delete the relevant data')}
                  onConfirm={handleDelete}
                >
                  <Button variant="outline" size="icon" Icon={LuTrash} />
                </AlertConfirm>
              )}

              <Link
                to={pageInfo.type === 'static' ? '/p/$slug' : '/status/$slug'}
                params={{ slug }}
                target="_blank"
              >
                <Button variant="outline" Icon={LuEye}>
                  {t('Preview')}
                </Button>
              </Link>
            </div>
          }
        />
      }
    >
      <ScrollArea className="h-full overflow-hidden">
        {pageInfo.type === 'static' ? (
          <HTMLRender
            html={(pageInfo.payload as { html?: string })?.html ?? ''}
            className="h-full w-full"
            title={pageInfo.title}
          />
        ) : (
          <MonitorStatusPage slug={slug} showBackBtn={false} fullWidth={true} />
        )}
      </ScrollArea>
    </CommonWrapper>
  );
}
