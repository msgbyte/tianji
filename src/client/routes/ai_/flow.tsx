import { createFileRoute } from '@tanstack/react-router';
import loadable from '@loadable/component';
import { routeAuthBeforeLoad } from '@/utils/route';

const AIRouteFlowHud = loadable(() =>
  import('@/components/aiRouteFlow/AIRouteFlowHud').then(
    (m) => m.AIRouteFlowHud
  )
);

export const Route = createFileRoute('/ai/flow')({
  beforeLoad: routeAuthBeforeLoad,
  component: PageComponent,
});

function PageComponent() {
  return <AIRouteFlowHud />;
}
