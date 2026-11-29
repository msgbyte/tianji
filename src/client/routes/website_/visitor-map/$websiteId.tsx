import { createFileRoute } from '@tanstack/react-router';
import { routeAuthBeforeLoad } from '@/utils/route';
import { WebsiteVisitorMap } from '@/components/website/WebsiteVisitorMap';
import { ErrorTip } from '@/components/ErrorTip';
import { CommonHeader } from '@/components/CommonHeader';
import { CommonWrapper } from '@/components/CommonWrapper';
import { useTranslation } from '@i18next-toolkit/react';

export const Route = createFileRoute('/website/visitor-map/$websiteId')({
  beforeLoad: routeAuthBeforeLoad,
  component: PageComponent,
});

function PageComponent() {
  const { t } = useTranslation();
  const { websiteId } = Route.useParams<{ websiteId: string }>();

  if (!websiteId) {
    return <ErrorTip />;
  }

  return (
    <CommonWrapper
      header={
        <CommonHeader
          backTo={`/website/${websiteId}`}
          title={t('Visitor Map')}
        />
      }
    >
      <WebsiteVisitorMap websiteId={websiteId} fullScreen={true} />
    </CommonWrapper>
  );
}
