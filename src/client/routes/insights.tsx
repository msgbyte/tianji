import { Layout } from '@/components/layout';
import { InsightsTargetSelector } from '@/components/insights/InsightsTargetSelector';
import { InsightsStoreProvider } from '@/store/insights';
import { routeAuthBeforeLoad } from '@/utils/route';
import { createFileRoute, useRouterState } from '@tanstack/react-router';
import { z } from 'zod';

export const Route = createFileRoute('/insights')({
  beforeLoad: routeAuthBeforeLoad,
  validateSearch: z.object({
    query: z.any().optional(),
  }),
  component: PageComponent,
});

function PageComponent() {
  const showTargetSelector = useRouterState({
    select: (state) =>
      state.matches.some(
        (match) =>
          match.routeId === '/insights/' || match.routeId === '/insights/events'
      ),
  });

  return (
    <InsightsStoreProvider>
      <Layout
        topbar={showTargetSelector ? <InsightsTargetSelector /> : undefined}
      />
    </InsightsStoreProvider>
  );
}
