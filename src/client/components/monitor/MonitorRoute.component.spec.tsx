import React from 'react';
import { fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from '@tanstack/react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { LayoutProps } from '@/components/layout/types';
import { Route as MonitorRoute } from '@/routes/monitor';

interface MonitorFixture {
  id: string;
  name: string;
  type: string;
  active: boolean;
}

const mocks = vi.hoisted(() => ({
  workspaceId: 'workspace-1',
  hasWritePermission: true,
  isLoading: false,
  monitors: [] as MonitorFixture[],
}));

vi.mock('@i18next-toolkit/react', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

vi.mock('@/utils/route', () => ({
  routeAuthBeforeLoad: vi.fn(),
}));

vi.mock('@/store/user', () => ({
  useCurrentWorkspaceId: () => mocks.workspaceId,
  useHasWritePermission: () => mocks.hasWritePermission,
}));

vi.mock('@/api/trpc', () => ({
  trpc: {
    monitor: {
      all: {
        useQuery: () => ({
          data: mocks.monitors,
          isLoading: mocks.isLoading,
        }),
      },
    },
  },
}));

vi.mock('@/components/monitor/MonitorHealthBar', () => ({
  MonitorHealthBar: ({
    monitorId,
    active,
  }: {
    monitorId: string;
    active: boolean;
  }) => (
    <div data-testid={`health-${monitorId}`} data-active={String(active)}>
      Health {monitorId}
    </div>
  ),
}));

vi.mock('@/components/layout', () => ({
  Layout: (props: LayoutProps) => (
    <div>
      {props.renderList && (
        <aside data-testid="monitor-drawer">{props.renderList(true)}</aside>
      )}
      <main data-testid="monitor-collection">
        {props.listAsPage ? props.renderList?.(false) : <Outlet />}
      </main>
    </div>
  ),
}));

const sampleMonitors: MonitorFixture[] = [
  { id: 'mon-1', name: 'API Health', type: 'http', active: true },
  { id: 'mon-2', name: 'Checkout Ping', type: 'ping', active: true },
  { id: 'mon-3', name: 'Legacy Worker', type: 'tcp', active: false },
];

beforeEach(() => {
  mocks.workspaceId = 'workspace-1';
  mocks.hasWritePermission = true;
  mocks.isLoading = false;
  mocks.monitors = sampleMonitors;
});

async function renderMonitorRoute(initialPath = '/monitor') {
  const rootRoute = createRootRoute();
  const monitorRoute = MonitorRoute.update({
    path: '/monitor',
    getParentRoute: () => rootRoute,
  } as any);
  const router = createRouter({
    routeTree: rootRoute.addChildren([
      monitorRoute.addChildren([
        createRoute({
          getParentRoute: () => monitorRoute,
          path: 'add',
          component: () => <h1>Add Monitor Page</h1>,
        }),
        createRoute({
          getParentRoute: () => monitorRoute,
          path: '$monitorId',
          component: () => <h1>Monitor Detail Page</h1>,
        }),
      ]),
    ]),
    history: createMemoryHistory({ initialEntries: [initialPath] }),
  });

  const view = render(<RouterProvider router={router} />);
  await router.load();
  return { ...view, router };
}

describe('Monitor collection and drawer layout', () => {
  it('places metrics, tabs, guidance banner, search, and table inside one scroll container on /monitor', async () => {
    const { router } = await renderMonitorRoute('/monitor');

    const collection = screen.getByTestId('monitor-collection');
    const body = collection.querySelector('.common-wrapper-body')!;
    const listRoot = collection.querySelector('.common-list')!;
    const scrollArea = collection.querySelector('.common-list-scroll')!;

    expect(body).toBeInTheDocument();
    expect(listRoot).toBeInTheDocument();
    expect(scrollArea).toBeInTheDocument();
    expect(Array.from(body.children)).toEqual([listRoot]);
    expect(Array.from(listRoot.children)).toEqual([scrollArea]);

    const metrics = collection.querySelector('.dashboard-metrics')!;
    const tablist = within(collection).getByRole('tablist');
    const guidance = within(collection).getByRole('heading', {
      name: 'Select a resource to get started',
    });
    const searchInput = within(collection).getByRole('textbox', {
      name: 'Search resources',
    });
    const table = within(collection).getByRole('table');

    expect(metrics).toBeInTheDocument();
    expect(metrics).not.toHaveClass('shrink-0');
    expect(scrollArea.contains(metrics)).toBe(true);
    expect(scrollArea.contains(tablist)).toBe(true);
    expect(scrollArea.contains(guidance)).toBe(true);
    expect(scrollArea.contains(searchInput)).toBe(true);
    expect(scrollArea.contains(table)).toBe(true);

    expect(within(collection).getByTestId('health-mon-1')).toBeInTheDocument();
    expect(
      within(collection).getByRole('link', { name: 'API Health' })
    ).toHaveAttribute('href', '/monitor/mon-1');

    fireEvent.click(
      within(collection).getByRole('link', { name: 'API Health' }).closest('tr')!
    );
    expect(
      await screen.findByRole('heading', { name: 'Monitor Detail Page' })
    ).toBeInTheDocument();
    expect(router.state.location.pathname).toBe('/monitor/mon-1');
  });

  it('keeps drawer search pinned outside the scroll container, omits metrics and tabs, and shows all monitors regardless of collection filter', async () => {
    const user = userEvent.setup();
    await renderMonitorRoute('/monitor');

    const collection = screen.getByTestId('monitor-collection');
    const drawer = screen.getByTestId('monitor-drawer');

    await user.click(within(collection).getByRole('tab', { name: 'Paused' }));

    expect(
      within(collection).getByRole('link', { name: 'Legacy Worker' })
    ).toBeInTheDocument();
    expect(
      within(collection).queryByRole('link', { name: 'API Health' })
    ).not.toBeInTheDocument();

    expect(drawer.querySelector('.dashboard-metrics')).toBeNull();
    expect(within(drawer).queryByRole('tablist')).toBeNull();

    const drawerList = drawer.querySelector('.common-list')!;
    const drawerScroll = drawer.querySelector('.common-list-scroll')!;
    const drawerSearch = within(drawer).getByRole('textbox', {
      name: 'Search resources',
    });

    expect(drawerList.contains(drawerSearch)).toBe(true);
    expect(drawerScroll.contains(drawerSearch)).toBe(false);
    expect(drawerSearch.closest('.shrink-0')?.nextElementSibling).toBe(
      drawerScroll
    );

    const activeMonitorButton = within(drawer).getByRole('button', {
      name: /API Health/,
    });
    const pausedMonitorButton = within(drawer).getByRole('button', {
      name: /Legacy Worker/,
    });
    expect(drawerScroll.contains(activeMonitorButton)).toBe(true);
    expect(drawerScroll.contains(pausedMonitorButton)).toBe(true);
  });

  it('renders filtered-empty guidance inside the scroll container without losing metrics or tabs', async () => {
    const user = userEvent.setup();
    mocks.monitors = [sampleMonitors[0]];
    await renderMonitorRoute('/monitor');

    const collection = screen.getByTestId('monitor-collection');
    const scrollArea = collection.querySelector('.common-list-scroll')!;

    await user.click(within(collection).getByRole('tab', { name: 'Paused' }));

    expect(
      scrollArea.contains(
        within(collection).getByText('No monitors match this filter.')
      )
    ).toBe(true);
    expect(
      within(collection).queryByRole('heading', { name: 'No resources yet' })
    ).toBeNull();
    expect(
      scrollArea.contains(within(collection).getByRole('tablist'))
    ).toBe(true);
  });

  it('respects write permissions for empty-collection create actions inside the scroll container', async () => {
    mocks.monitors = [];
    mocks.hasWritePermission = true;

    const first = await renderMonitorRoute('/monitor');
    const collection = screen.getByTestId('monitor-collection');
    const scrollArea = collection.querySelector('.common-list-scroll')!;
    const createButton = within(collection).getByRole('button', {
      name: 'Create your first resource',
    });

    expect(scrollArea.contains(createButton)).toBe(true);
    fireEvent.click(createButton);
    expect(
      await screen.findByRole('heading', { name: 'Add Monitor Page' })
    ).toBeInTheDocument();
    first.unmount();

    mocks.hasWritePermission = false;
    await renderMonitorRoute('/monitor');
    const readOnlyCollection = screen.getByTestId('monitor-collection');
    const readOnlyScroll =
      readOnlyCollection.querySelector('.common-list-scroll')!;

    expect(
      within(readOnlyCollection).queryByRole('button', {
        name: 'Create your first resource',
      })
    ).toBeNull();
    expect(
      within(readOnlyCollection).queryByRole('button', { name: 'Add' })
    ).toBeNull();
    expect(
      readOnlyScroll.contains(
        within(readOnlyCollection).getByText(
          'Ask a workspace member with write access to create a resource.'
        )
      )
    ).toBe(true);
  });

  it('keeps the drawer compact with pinned search on monitor detail routes', async () => {
    await renderMonitorRoute('/monitor/mon-1');

    expect(
      screen.getByRole('heading', { name: 'Monitor Detail Page' })
    ).toBeInTheDocument();

    const drawer = screen.getByTestId('monitor-drawer');
    const drawerScroll = drawer.querySelector('.common-list-scroll')!;
    const drawerSearch = within(drawer).getByRole('textbox', {
      name: 'Search resources',
    });

    expect(drawer.querySelector('.dashboard-metrics')).toBeNull();
    expect(within(drawer).queryByRole('tablist')).toBeNull();
    expect(drawerScroll.contains(drawerSearch)).toBe(false);
    expect(
      drawerScroll.contains(
        within(drawer).getByRole('button', { name: /API Health/ })
      )
    ).toBe(true);
    expect(
      drawerScroll.contains(
        within(drawer).getByRole('button', { name: /Legacy Worker/ })
      )
    ).toBe(true);
  });
});
