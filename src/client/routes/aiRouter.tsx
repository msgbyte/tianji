import { trpc } from '@/api/trpc';
import { CommonHeader } from '@/components/CommonHeader';
import { CommonList, CommonListItem } from '@/components/CommonList';
import { CommonWrapper } from '@/components/CommonWrapper';
import { Layout } from '@/components/layout';
import { Button } from '@/components/ui/button';
import { useEvent } from '@/hooks/useEvent';
import { useCurrentWorkspaceId, useHasWritePermission } from '@/store/user';
import { routeAuthBeforeLoad } from '@/utils/route';
import { cn } from '@/utils/style';
import { useTranslation } from '@i18next-toolkit/react';
import {
  createFileRoute,
  useNavigate,
  useRouterState,
} from '@tanstack/react-router';
import { useMemo } from 'react';
import { LuPlus } from 'react-icons/lu';

export const Route = createFileRoute('/aiRouter')({
  beforeLoad: routeAuthBeforeLoad,
  component: AIRouterComponent,
});

function AIRouterComponent() {
  const workspaceId = useCurrentWorkspaceId();
  const hasWritePermission = useHasWritePermission();
  const { t } = useTranslation();
  const { data = [], isLoading } = trpc.aiRouter.all.useQuery({
    workspaceId,
  });
  const navigate = useNavigate();
  const pathname = useRouterState({
    select: (state) => state.location.pathname,
  });
  const isCollection =
    pathname === Route.fullPath || pathname === `${Route.fullPath}/`;

  const items: CommonListItem[] = useMemo(() => {
    return data.map((item) => ({
      id: item.id,
      title: item.name,
      href: `/aiRouter/${item.id}`,
      content: item.enabled ? t('Enabled') : t('Disabled'),
    }));
  }, [data, t]);

  const handleClickAdd = useEvent(() => {
    navigate({
      to: '/aiRouter/add',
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
                  ? t(
                      'Route AI requests across your gateways with automatic failover.'
                    )
                  : undefined
              }
              title={t('AI Router')}
              actions={
                hasWritePermission && (
                  <Button
                    className={cn(pathname === '/aiRouter/add' && '!bg-muted')}
                    variant="outline"
                    Icon={LuPlus}
                    onClick={handleClickAdd}
                  >
                    {t('Add')}
                  </Button>
                )
              }
            />
          }
        >
          <CommonList
            variant={isCollection && !inDrawer ? 'table' : 'list'}
            onCreate={hasWritePermission ? handleClickAdd : undefined}
            contentLabel={t('Status')}
            hasSearch={true}
            items={items}
            direction="horizontal"
            isLoading={isLoading}
            emptyDescription={t(
              'No AI Router has been added yet. You can create one to fail over across AI Gateways.'
            )}
          />
        </CommonWrapper>
      )}
    />
  );
}
