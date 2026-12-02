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
import { formatNumber } from '@/utils/common';
import { useTranslation } from '@i18next-toolkit/react';
import {
  createFileRoute,
  useNavigate,
  useRouterState,
} from '@tanstack/react-router';
import { LuPlus } from 'react-icons/lu';

export const Route = createFileRoute('/survey')({
  beforeLoad: routeAuthBeforeLoad,
  component: PageComponent,
});

function PageComponent() {
  const workspaceId = useCurrentWorkspaceId();
  const { t } = useTranslation();
  const { data = [], isLoading } = trpc.survey.all.useQuery({
    workspaceId,
  });
  const navigate = useNavigate();
  const pathname = useRouterState({
    select: (state) => state.location.pathname,
  });
  const isCollection =
    pathname === Route.fullPath || pathname === `${Route.fullPath}/`;
  const hasWritePermission = useHasWritePermission();

  const resources = data.map((item) => ({
    id: item.id,
    title: item.name,
    href: `/survey/${item.id}`,
  }));

  const handleClickAdd = useEvent(() => {
    navigate({
      to: '/survey/add',
    });
  });

  return (
    <Layout
      listAsPage={isCollection}
      resources={resources}
      renderList={(inDrawer) => {
        const isTable = isCollection && !inDrawer;
        const items = resources.map((item) => ({
          ...item,
          content: (
            <SurveyResultCount
              surveyId={item.id}
              className={isTable ? 'text-foreground' : undefined}
            />
          ),
        }));

        return (
          <CommonWrapper
            headerPosition={inDrawer ? 'bottom' : 'top'}
            header={
              <CommonHeader
                desc={
                  isTable
                    ? t('Collect feedback and understand your customers.')
                    : undefined
                }
                title={t('Survey')}
                actions={
                  <>
                    {hasWritePermission && (
                      <Button
                        className={cn(
                          pathname === '/survey/add' && '!bg-muted'
                        )}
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
              variant={isTable ? 'table' : 'list'}
              onCreate={hasWritePermission ? handleClickAdd : undefined}
              contentLabel={t('Responses')}
              hasSearch={true}
              items={items}
              direction="horizontal"
              isLoading={isLoading}
              emptyDescription={t(
                'Not have any survey yet, create a survey to collect user feedback about your user service.'
              )}
            />
          </CommonWrapper>
        );
      }}
    />
  );
}

function SurveyResultCount({
  surveyId,
  className,
}: {
  surveyId: string;
  className?: string;
}) {
  const workspaceId = useCurrentWorkspaceId();
  const { data: count } = trpc.survey.count.useQuery(
    {
      workspaceId,
      surveyId,
    },
    {
      trpc: {
        context: {
          skipBatch: true,
        },
      },
    }
  );

  if (!count || count <= 0) return null;

  return (
    <span className={cn('tabular-nums', className)} title={String(count)}>
      {formatNumber(count)}
    </span>
  );
}
