import { trpc } from '@/api/trpc';
import { CommonHeader } from '@/components/CommonHeader';
import { CommonList } from '@/components/CommonList';
import { CommonWrapper } from '@/components/CommonWrapper';
import { Button } from '@/components/ui/button';
import { useEvent } from '@/hooks/useEvent';
import { Layout } from '@/components/layout';
import { useCurrentWorkspaceId, useHasWritePermission } from '@/store/user';
import { routeAuthBeforeLoad } from '@/utils/route';
import { cn } from '@/utils/style';
import { useTranslation } from '@i18next-toolkit/react';
import {
  createFileRoute,
  useNavigate,
  useRouterState,
} from '@tanstack/react-router';
import { LuPlus } from 'react-icons/lu';

export const Route = createFileRoute('/page')({
  beforeLoad: routeAuthBeforeLoad,
  component: PageComponent,
});

function PageComponent() {
  const workspaceId = useCurrentWorkspaceId();
  const { t } = useTranslation();
  const { data = [], isLoading } = trpc.page.getAllPages.useQuery({
    workspaceId,
    type: 'all',
  });
  const navigate = useNavigate();
  const pathname = useRouterState({
    select: (state) => state.location.pathname,
  });
  const isCollection =
    pathname === Route.fullPath || pathname === `${Route.fullPath}/`;
  const hasWritePermission = useHasWritePermission();

  const items = data.map((item) => ({
    id: item.id,
    title: item.title,
    content: item.slug,
    href: `/page/${item.slug}`,
  }));

  const handleClickAdd = useEvent(() => {
    navigate({
      to: '/page/add',
    });
  });

  return (
    <Layout
      listAsPage={isCollection}
      resources={items}
      renderList={(inDrawer) => (
        <CommonWrapper
          headerPosition={inDrawer ? 'bottom' : 'top'}
          header={
            <CommonHeader
              desc={
                isCollection && !inDrawer
                  ? t('Publish service status and updates for your customers.')
                  : undefined
              }
              title={t('Pages')}
              actions={
                <>
                  {hasWritePermission && (
                    <Button
                      className={cn(pathname === '/page/add' && '!bg-muted')}
                      variant="outline"
                      Icon={LuPlus}
                      onClick={handleClickAdd}
                    >
                      {t('Add')}
                    </Button>
                  )}
                </>
              }
            />
          }
        >
          <CommonList
            variant={isCollection && !inDrawer ? 'table' : 'list'}
            onCreate={hasWritePermission ? handleClickAdd : undefined}
            contentLabel={t('Slug')}
            hasSearch={true}
            items={items}
            isLoading={isLoading}
            emptyDescription={t(
              'No any status page yet, you can create a new one to show your service status to public.'
            )}
          />
        </CommonWrapper>
      )}
    />
  );
}
