import { createFileRoute } from '@tanstack/react-router';
import { routeAuthBeforeLoad } from '@/utils/route';
import { ApplicationVisitorMapHud } from '@/components/application/ApplicationVisitorMapHud';
import { ErrorTip } from '@/components/ErrorTip';

export const Route = createFileRoute('/application/visitor-map/$applicationId')({
  beforeLoad: routeAuthBeforeLoad,
  component: PageComponent,
});

function PageComponent() {
  const { applicationId } = Route.useParams<{ applicationId: string }>();

  if (!applicationId) {
    return <ErrorTip />;
  }

  return <ApplicationVisitorMapHud applicationId={applicationId} />;
}
