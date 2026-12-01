import { createFileRoute } from '@tanstack/react-router';
import { routeAuthBeforeLoad } from '@/utils/route';
import { WebsiteVisitorMapHud } from '@/components/website/WebsiteVisitorMapHud';
import { ErrorTip } from '@/components/ErrorTip';

export const Route = createFileRoute('/website/visitor-map/$websiteId')({
  beforeLoad: routeAuthBeforeLoad,
  component: PageComponent,
});

function PageComponent() {
  const { websiteId } = Route.useParams<{ websiteId: string }>();

  if (!websiteId) {
    return <ErrorTip />;
  }

  return <WebsiteVisitorMapHud websiteId={websiteId} />;
}
