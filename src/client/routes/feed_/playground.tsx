import { createFileRoute } from '@tanstack/react-router';
import { routeAuthBeforeLoad } from '@/utils/route';
import { WebhookPlayground } from '@/components/WebhookPlayground';
import { CommonHeader } from '@/components/CommonHeader';
import { CommonWrapper } from '@/components/CommonWrapper';
import { useTranslation } from '@i18next-toolkit/react';

export const Route = createFileRoute('/feed/playground')({
  beforeLoad: routeAuthBeforeLoad,
  component: PageComponent,
});

function PageComponent() {
  const { t } = useTranslation();

  return (
    <CommonWrapper
      header={<CommonHeader backTo="/feed" title={t('Webhook Playground')} />}
    >
      <WebhookPlayground />
    </CommonWrapper>
  );
}
