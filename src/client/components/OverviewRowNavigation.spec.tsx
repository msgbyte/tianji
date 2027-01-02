import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from '@tanstack/react-router';
import { describe, expect, it, vi } from 'vitest';
import { Route as WebsiteRoute } from '@/routes/website/overview';
import { Route as ApplicationRoute } from '@/routes/application/overview';

vi.mock('@i18next-toolkit/react', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));
vi.mock('@/utils/route', () => ({ routeAuthBeforeLoad: vi.fn() }));
vi.mock('@/store/user', () => ({
  useCurrentWorkspaceId: () => 'workspace',
  useHasWritePermission: () => true,
}));
vi.mock('@/components/CommonWrapper', () => ({
  CommonWrapper: ({ children }: React.PropsWithChildren) => <>{children}</>,
}));
vi.mock('@/components/CommonHeader', () => ({ CommonHeader: () => null }));
vi.mock('@/components/MetricCard', () => ({ MetricCard: () => null }));
vi.mock('@/components/DateFilter', () => ({ DateFilter: () => null }));
vi.mock('@/components/website/WebsiteOverviewBento', () => ({
  WebsiteOverviewBento: () => null,
}));
vi.mock('@/components/website/WebsiteCodeBtn', () => ({
  WebsiteCodeBtn: () => null,
}));
vi.mock('@/components/monitor/MonitorHealthBar', () => ({
  MonitorHealthBar: () => null,
}));
vi.mock('@/api/model/user', () => ({ getUserTimezone: () => 'UTC' }));
vi.mock('@/api/trpc', () => {
  const resources = [0, 1].map((index) => ({
    id: `resource-${index}`,
    workspaceId: 'workspace',
    name: `Resource ${index}`,
    domain: `site-${index}.example.com`,
    createdAt: '2026-11-15T00:00:00Z',
  }));
  const queries = {
    all: { useQuery: () => ({ data: resources, isLoading: false }) },
    allOverview: {
      useQuery: () => ({ data: { 'resource-0': 42, 'resource-1': 84 } }),
    },
    workspaceOverview: {
      useQuery: () => ({ data: undefined, isLoading: false }),
    },
  };
  return {
    trpc: {
      useUtils: () => ({
        website: {
          all: { invalidate: vi.fn() },
          allOverview: { invalidate: vi.fn() },
          workspaceOverview: { invalidate: vi.fn() },
        },
      }),
      website: queries,
      application: queries,
    },
  };
});

async function renderOverview(resource: 'website' | 'application') {
  const root = createRootRoute();
  const route = resource === 'website' ? WebsiteRoute : ApplicationRoute;
  const router = createRouter({
    history: createMemoryHistory({ initialEntries: [`/${resource}/overview`] }),
    routeTree: root.addChildren([
      createRoute({
        getParentRoute: () => root,
        path: `/${resource}/overview`,
        component: route.options.component,
      }),
      createRoute({
        getParentRoute: () => root,
        path: `/${resource}/$id`,
        component: () => <h1>Resource detail</h1>,
      }),
    ]),
  });
  render(<RouterProvider router={router} />);
  await screen.findByRole('link', { name: 'Resource 1' });
  return router;
}

describe.each(['website', 'application'] as const)(
  '%s overview navigation',
  (resource) => {
    it('opens the matching resource from a metric cell after filtering', async () => {
      const router = await renderOverview(resource);
      fireEvent.change(screen.getByRole('textbox'), {
        target: { value: 'Resource 1' },
      });
      expect(
        screen.queryByRole('link', { name: 'Resource 0' })
      ).not.toBeInTheDocument();
      fireEvent.click(screen.getByRole('cell', { name: '84' }));
      await screen.findByRole('heading', { name: 'Resource detail' });
      expect(router.state.location.pathname).toBe(`/${resource}/resource-1`);
    });

    it('keeps the name link working and empty results inert', async () => {
      const router = await renderOverview(resource);
      fireEvent.change(screen.getByRole('textbox'), {
        target: { value: 'Missing' },
      });
      fireEvent.click(screen.getByText('No results found.'));
      expect(router.state.location.pathname).toBe(`/${resource}/overview`);
      fireEvent.change(screen.getByRole('textbox'), { target: { value: '' } });
      const link = screen.getByRole('link', { name: 'Resource 1' });
      expect(link).toHaveAttribute('href', `/${resource}/resource-1`);
      fireEvent.click(link);
      await screen.findByRole('heading', { name: 'Resource detail' });
      expect(router.state.location.pathname).toBe(`/${resource}/resource-1`);
    });
  }
);
