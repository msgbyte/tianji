import { trpc } from '@/api/trpc';
import { AlphaContainer } from '@/components/AlphaContainer';
import { CommonHeader } from '@/components/CommonHeader';
import { CommonList, CommonListItem } from '@/components/CommonList';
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
import { LuBoxes, LuPlus } from 'react-icons/lu';
import { useMemo, useState } from 'react';
import { AIGatewaySparkline } from '@/components/aiGateway/AIGatewaySparkline';
import { AIGatewayPricingBtn } from '@/components/aiGateway/AIGatewayPricingBtn';
import { AIGatewayPricingModal } from '@/components/aiGateway/AIGatewayPricingModal';
import { AIRouteFlowBtn } from '@/components/aiRouteFlow/AIRouteFlowBtn';
import { globalEventBus } from '@/utils/event';

export const Route = createFileRoute('/aiGateway')({
  beforeLoad: routeAuthBeforeLoad,
  component: AIGatewayComponent,
});

function AIGatewayComponent() {
  const workspaceId = useCurrentWorkspaceId();
  const hasWritePermission = useHasWritePermission();
  const { t } = useTranslation();
  const { data = [], isLoading } = trpc.aiGateway.all.useQuery({
    workspaceId,
  });
  const navigate = useNavigate();
  const pathname = useRouterState({
    select: (state) => state.location.pathname,
  });
  const isCollection =
    pathname === Route.fullPath || pathname === `${Route.fullPath}/`;

  const items: CommonListItem[] = useMemo(() => {
    return data.length > 0
      ? data.map((item) => ({
          id: item.id,
          title: item.name,
          href: `/aiGateway/${item.id}`,
          content: <AIGatewaySparkline gatewayId={item.id} />,
        }))
      : [];
  }, [data]);

  const [pricingModalOpen, setPricingModalOpen] = useState(false);

  const handleClickAdd = useEvent(() => {
    navigate({
      to: '/aiGateway/add',
    });
  });

  const handleOpenPricing = useEvent((inDrawer: boolean) => {
    if (inDrawer) {
      globalEventBus.emit('commonListSelected');
    }
    setPricingModalOpen(true);
  });

  const handleClosePricing = useEvent(() => {
    setPricingModalOpen(false);
  });

  return (
    <>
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
                    ? t('Monitor AI requests, usage, and costs in one place.')
                    : undefined
                }
                title={t('AI Gateway')}
                actions={
                  <div className="flex flex-wrap items-center gap-2">
                    <AIRouteFlowBtn />
                    <AlphaContainer>
                      <Button
                        variant="outline"
                        Icon={LuBoxes}
                        onClick={() => {
                          if (inDrawer)
                            globalEventBus.emit('commonListSelected');
                          navigate({ to: '/aiGateway/models' });
                        }}
                      >
                        {t('Models')}
                      </Button>
                    </AlphaContainer>

                    <AIGatewayPricingBtn
                      onClick={() => handleOpenPricing(inDrawer)}
                    />

                    {hasWritePermission && (
                      <Button
                        className={cn(
                          pathname === '/aiGateway/add' && '!bg-muted'
                        )}
                        variant="outline"
                        Icon={LuPlus}
                        onClick={handleClickAdd}
                      >
                        {t('Add')}
                      </Button>
                    )}
                  </div>
                }
              />
            }
          >
            <CommonList
              variant={isCollection && !inDrawer ? 'table' : 'list'}
              onCreate={hasWritePermission ? handleClickAdd : undefined}
              contentLabel={t('Recent requests')}
              hasSearch={true}
              items={items}
              direction="horizontal"
              isLoading={isLoading}
              emptyDescription={t(
                'No AI Gateway has been added yet. You can create one to integrate with external AI services.'
              )}
            />
          </CommonWrapper>
        )}
      />

      <AIGatewayPricingModal
        isOpen={pricingModalOpen}
        onClose={handleClosePricing}
      />
    </>
  );
}
