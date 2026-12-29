import React from 'react';
import { fireEvent, render, screen, within } from '@testing-library/react';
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
import { TooltipProvider } from '@/components/ui/tooltip';
import { Route as WorkerRoute } from '@/routes/worker';

interface WorkerFixture {
  id: string;
  name: string;
  active: boolean;
  visibility: 'Public' | 'Private';
}

interface SharedModuleFixture {
  id: string;
  name: string;
  _count: {
    workerBindings: number;
  };
}

const mocks = vi.hoisted(() => ({
  workspaceId: 'workspace-1',
  hasWritePermission: true,
  isWorkersLoading: false,
  isModulesLoading: false,
  workers: [] as WorkerFixture[],
  sharedModules: [] as SharedModuleFixture[],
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
    worker: {
      all: {
        useQuery: () => ({
          data: mocks.workers,
          isLoading: mocks.isWorkersLoading,
        }),
      },
    },
    sharedModule: {
      all: {
        useQuery: () => ({
          data: mocks.sharedModules,
          isLoading: mocks.isModulesLoading,
        }),
      },
    },
  },
}));

vi.mock('@/components/worker/WorkerSparkline', () => ({
  WorkerSparkline: ({ workerId }: { workerId: string }) => (
    <div data-testid={`sparkline-${workerId}`}>Sparkline {workerId}</div>
  ),
}));

vi.mock('@/components/layout', () => ({
  Layout: (props: LayoutProps) => (
    <div>
      {props.renderList && (
        <aside data-testid="worker-drawer">{props.renderList(true)}</aside>
      )}
      <main data-testid="worker-collection">
        {props.listAsPage ? props.renderList?.(false) : <Outlet />}
      </main>
    </div>
  ),
}));

beforeEach(() => {
  mocks.workspaceId = 'workspace-1';
  mocks.hasWritePermission = true;
  mocks.isWorkersLoading = false;
  mocks.isModulesLoading = false;
  mocks.workers = [
    {
      id: 'worker-1',
      name: 'Order Webhook',
      active: true,
      visibility: 'Public',
    },
    {
      id: 'worker-2',
      name: 'Billing Sync',
      active: false,
      visibility: 'Private',
    },
  ];
  mocks.sharedModules = [
    {
      id: 'mod-1',
      name: 'Shared Auth Helper',
      _count: { workerBindings: 3 },
    },
  ];
});

async function renderWorkerRoute(initialPath = '/worker') {
  const rootRoute = createRootRoute();
  const workerRoute = WorkerRoute.update({
    path: '/worker',
    getParentRoute: () => rootRoute,
  } as any);
  const router = createRouter({
    routeTree: rootRoute.addChildren([
      workerRoute.addChildren([
        createRoute({
          getParentRoute: () => workerRoute,
          path: 'modules',
          component: () => <h1>Modules Page</h1>,
        }),
        createRoute({
          getParentRoute: () => workerRoute,
          path: '$workerId',
          component: () => <h1>Worker Detail Page</h1>,
        }),
      ]),
    ]),
    history: createMemoryHistory({ initialEntries: [initialPath] }),
  });

  const view = render(
    <TooltipProvider>
      <RouterProvider router={router} />
    </TooltipProvider>
  );
  await router.load();
  return view;
}

describe('WorkerRoute status and visibility display', () => {
  it('shows active/inactive and public/private badges in table and drawer views', async () => {
    await renderWorkerRoute('/worker');

    const collection = screen.getByTestId('worker-collection');
    expect(
      within(collection).getByRole('columnheader', { name: 'Status' })
    ).toBeInTheDocument();

    const publicRow = within(collection)
      .getByRole('link', { name: 'Order Webhook' })
      .closest('tr')!;
    expect(within(publicRow).getByText('Active')).toBeInTheDocument();
    expect(within(publicRow).getByText('Public')).toBeInTheDocument();

    const privateRow = within(collection)
      .getByRole('link', { name: 'Billing Sync' })
      .closest('tr')!;
    expect(within(privateRow).getByText('Inactive')).toBeInTheDocument();
    expect(within(privateRow).getByText('Private')).toBeInTheDocument();

    const drawer = screen.getByTestId('worker-drawer');
    const drawerPublicItem = within(drawer).getByRole('button', {
      name: /Order Webhook/,
    });
    expect(within(drawerPublicItem).getByText('Active')).toBeInTheDocument();
    expect(within(drawerPublicItem).getByText('Public')).toBeInTheDocument();

    const drawerPrivateItem = within(drawer).getByRole('button', {
      name: /Billing Sync/,
    });
    expect(within(drawerPrivateItem).getByText('Inactive')).toBeInTheDocument();
    expect(within(drawerPrivateItem).getByText('Private')).toBeInTheDocument();
  });

  it('filters workers when searching by visibility badge text', async () => {
    await renderWorkerRoute('/worker');

    const collection = screen.getByTestId('worker-collection');
    const searchInput = within(collection).getByRole('textbox', {
      name: 'Search resources',
    });

    fireEvent.change(searchInput, { target: { value: 'Public' } });
    expect(
      within(collection).getByRole('link', { name: 'Order Webhook' })
    ).toBeInTheDocument();
    expect(
      within(collection).queryByRole('link', { name: 'Billing Sync' })
    ).not.toBeInTheDocument();
  });

  it('omits status column and badges on the shared modules tab', async () => {
    await renderWorkerRoute('/worker/modules');

    const collection = screen.getByTestId('worker-collection');
    expect(
      within(collection).getByRole('link', { name: 'Shared Auth Helper' })
    ).toBeInTheDocument();
    expect(
      within(collection).queryByRole('columnheader', { name: 'Status' })
    ).not.toBeInTheDocument();
    expect(within(collection).queryByText('Public')).not.toBeInTheDocument();
    expect(within(collection).queryByText('Private')).not.toBeInTheDocument();
  });

  it('renders underline section tabs with counts and header action button on the collection page', async () => {
    await renderWorkerRoute('/worker');

    const collection = screen.getByTestId('worker-collection');
    const tablist = within(collection).getByRole('tablist');
    expect(tablist).toHaveClass('ui-tabs-list-underline');

    const workersTab = within(tablist).getByRole('tab', {
      name: /Workers/,
    });
    const modulesTab = within(tablist).getByRole('tab', {
      name: /Modules/,
    });
    expect(workersTab).toHaveAttribute('data-state', 'active');
    expect(within(workersTab).getByText('2')).toBeInTheDocument();
    expect(modulesTab).toHaveAttribute('data-state', 'inactive');
    expect(within(modulesTab).getByText('1')).toBeInTheDocument();

    expect(
      within(collection).getByRole('button', { name: 'Add Worker' })
    ).toBeInTheDocument();

    const drawer = screen.getByTestId('worker-drawer');
    const drawerTablist = within(drawer).getByRole('tablist');
    expect(drawerTablist).not.toHaveClass('ui-tabs-list-underline');
    expect(
      within(drawer).getByRole('button', { name: 'Add Worker' })
    ).toBeInTheDocument();
  });

  it('updates header action button and active underline tab on the shared modules route', async () => {
    await renderWorkerRoute('/worker/modules');

    const collection = screen.getByTestId('worker-collection');
    const tablist = within(collection).getByRole('tablist');
    expect(
      within(tablist).getByRole('tab', { name: /Modules/ })
    ).toHaveAttribute('data-state', 'active');
    expect(
      within(collection).getByRole('button', { name: 'Create Shared Module' })
    ).toBeInTheDocument();
  });
});
