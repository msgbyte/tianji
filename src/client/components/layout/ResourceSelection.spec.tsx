import React from 'react';
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
  useParams,
  useRouterState,
} from '@tanstack/react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useSettingsStore } from '@/store/settings';
import { CommonList, type CommonListItem } from '@/components/CommonList';
import { ResourceSelector } from './Menu';
import { Nav } from './Nav';
import { useWorkspaceNavigation } from './useWorkspaceNavigation';
import {
  QueryClient,
  QueryClientProvider,
  useQuery,
} from '@tanstack/react-query';
import { useRememberedResource } from '@/hooks/useRememberedResource';

const state = vi.hoisted(() => ({ workspaceId: 'workspace-1' }));
vi.mock('@i18next-toolkit/react', () => ({
  t: (key: string) => key,
  useTranslation: () => ({ t: (key: string) => key }),
}));
vi.mock('@/store/user', () => ({
  useCurrentWorkspaceId: () => state.workspaceId,
}));
vi.mock('@/hooks/useConfig', () => ({ useGlobalConfig: () => ({}) }));
vi.mock('@/utils/env', () => ({ isDev: false }));
vi.mock('@/api/trpc', () => ({
  trpc: {
    workspace: { getServiceCount: { useQuery: () => ({ data: undefined }) } },
  },
}));

const initialSettings = useSettingsStore.getState();
const resources = {
  website: [
    { id: 'site-1', title: 'First website', href: '/website/site-1' },
    { id: 'site-2', title: 'Second website', href: '/website/site-2' },
  ],
  application: [
    { id: 'app-1', title: 'Mobile app', href: '/application/app-1' },
  ],
};

beforeEach(() => {
  state.workspaceId = 'workspace-1';
  localStorage.clear();
  useSettingsStore.setState(initialSettings, true);
});

async function renderWorkspace(path = '/', mobile = false) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 } },
  });
  const fetchResource = vi.fn(
    async (href: string): Promise<object | null> =>
      href.includes('deleted-site') ? null : { id: href }
  );
  const ResourceContext = React.createContext<CommonListItem[] | undefined>(
    undefined
  );
  function Workspace() {
    const pathname = useRouterState({ select: (s) => s.location.pathname });
    const navigation = useWorkspaceNavigation();
    const type = pathname.split('/')[1] as keyof typeof resources;
    const items = React.useContext(ResourceContext) ?? resources[type] ?? [];
    return (
      <>
        <Nav isCollapsed={false} links={navigation[0].links} />
        <ResourceSelector
          mobile={mobile}
          resources={items}
          renderList={() => <CommonList items={items} />}
        />
        <Outlet />
      </>
    );
  }
  function Detail() {
    const params = useParams({ strict: false }) as {
      websiteId?: string;
      applicationId?: string;
    };
    const href = params.websiteId
      ? `/website/${params.websiteId}`
      : `/application/${params.applicationId}`;
    const query = useQuery<object | null, { data?: { code?: string } }>({
      queryKey: [state.workspaceId, href],
      queryFn: () => fetchResource(href),
    });
    useRememberedResource(href, query);
    return null;
  }
  const rootRoute = createRootRoute({ component: Workspace });
  const router = createRouter({
    routeTree: rootRoute.addChildren(
      [
        '/',
        '/website',
        '/website/$websiteId',
        '/website/$websiteId/config',
        '/website/overview',
        '/application',
        '/application/$applicationId',
      ].map((path) =>
        createRoute({
          getParentRoute: () => rootRoute,
          path,
          component: path.includes('$') ? Detail : undefined,
        })
      )
    ),
    history: createMemoryHistory({ initialEntries: [path] }),
  });
  const tree = (items?: CommonListItem[]) => (
    <QueryClientProvider client={queryClient}>
      <ResourceContext.Provider value={items}>
        <RouterProvider router={router} />
      </ResourceContext.Provider>
    </QueryClientProvider>
  );
  const view = render(tree());
  await screen.findByRole('button', { name: 'Select resource' });
  await waitFor(() => expect(queryClient.isFetching()).toBe(0));
  return {
    ...view,
    router,
    queryClient,
    fetchResource,
    updateResources: (items: CommonListItem[]) => view.rerender(tree(items)),
  };
}

describe('Remembered resource navigation', () => {
  it.each([false, true])(
    'clears a deleted resource after restoration and persists the module fallback (mobile: %s)',
    async (mobile) => {
      useSettingsStore.setState({
        rememberedResources: {
          'workspace-1': {
            '/website': '/website/deleted-site',
            '/application': '/application/app-1',
          },
          'workspace-2': { '/website': '/website/site-2' },
        },
      });
      const view = await renderWorkspace('/', mobile);
      fireEvent.click(screen.getByRole('link', { name: 'Website' }));
      await waitFor(() =>
        expect(view.router.state.location.pathname).toBe('/website')
      );
      const expected = {
        'workspace-1': { '/application': '/application/app-1' },
        'workspace-2': { '/website': '/website/site-2' },
      };
      expect(useSettingsStore.getState().rememberedResources).toEqual(expected);
      view.unmount();
      const saved = localStorage.getItem('settings')!;
      useSettingsStore.setState(initialSettings, true);
      localStorage.setItem('settings', saved);
      await useSettingsStore.persist.rehydrate();
      await renderWorkspace();
      expect(useSettingsStore.getState().rememberedResources).toEqual(expected);
      expect(screen.getByRole('link', { name: 'Website' })).toHaveAttribute(
        'href',
        '/website'
      );
    }
  );

  it('waits for the detail refetch before leaving a missing nested page despite a stale list', async () => {
    const view = await renderWorkspace('/website/site-2/config');
    await waitFor(() =>
      expect(screen.getByRole('link', { name: 'Website' })).toHaveAttribute(
        'href',
        '/website/site-2'
      )
    );
    let resolve!: (value: null) => void;
    view.fetchResource.mockImplementationOnce(
      () =>
        new Promise((done) => {
          resolve = done;
        })
    );
    let refetch!: Promise<void>;
    act(() => {
      refetch = view.queryClient.invalidateQueries();
    });
    expect(view.router.state.location.pathname).toBe('/website/site-2/config');
    expect(screen.getByRole('link', { name: 'Website' })).toHaveAttribute(
      'href',
      '/website/site-2'
    );
    await act(async () => {
      resolve(null);
      await refetch;
    });
    await waitFor(() =>
      expect(view.router.state.location.pathname).toBe('/website')
    );
    expect(screen.getByRole('link', { name: 'Website' })).toHaveAttribute(
      'href',
      '/website'
    );
    expect(
      useSettingsStore.getState().rememberedResources['workspace-1']?.[
        '/website'
      ]
    ).toBeUndefined();
  });

  it('keeps stale memory until the resource is opened', async () => {
    const view = await renderWorkspace('/website/site-2');
    await waitFor(() =>
      expect(screen.getByRole('link', { name: 'Website' })).toHaveAttribute(
        'href',
        '/website/site-2'
      )
    );
    await act(() => view.router.navigate({ to: '/website/overview' }));
    view.updateResources([resources.website[0]]);
    expect(view.router.state.location.pathname).toBe('/website/overview');
    expect(screen.getByRole('link', { name: 'Website' })).toHaveAttribute(
      'href',
      '/website/site-2'
    );
    view.fetchResource.mockResolvedValue(null);
    fireEvent.click(screen.getByRole('link', { name: 'Website' }));
    await waitFor(() =>
      expect(view.router.state.location.pathname).toBe('/website')
    );
    expect(screen.getByRole('link', { name: 'Website' })).toHaveAttribute(
      'href',
      '/website'
    );
    await act(() => {
      view.router.history.back();
      // This router version's memory history needs an explicit pop notification.
      view.router.history.notify();
    });
    await waitFor(() =>
      expect(view.router.state.location.pathname).toBe('/website/overview')
    );
  });

  it.each([
    'NOT_FOUND',
    'FORBIDDEN',
    'UNAUTHORIZED',
    'INTERNAL_SERVER_ERROR',
    undefined,
  ])('clears memory only for a missing detail response: %s', async (code) => {
    const view = await renderWorkspace('/website/site-2');
    await waitFor(() =>
      expect(screen.getByRole('link', { name: 'Website' })).toHaveAttribute(
        'href',
        '/website/site-2'
      )
    );
    view.fetchResource.mockRejectedValue({
      data: { code },
      message: 'Request failed',
    });
    await act(() => view.queryClient.invalidateQueries());
    await waitFor(() => expect(view.queryClient.isFetching()).toBe(0));
    if (code === 'NOT_FOUND') {
      await waitFor(() =>
        expect(view.router.state.location.pathname).toBe('/website')
      );
      expect(screen.getByRole('link', { name: 'Website' })).toHaveAttribute(
        'href',
        '/website'
      );
    } else {
      expect(view.router.state.location.pathname).toBe('/website/site-2');
      expect(screen.getByRole('link', { name: 'Website' })).toHaveAttribute(
        'href',
        '/website/site-2'
      );
    }
  });

  it('redirects a missing direct link without clearing a different remembered resource', async () => {
    useSettingsStore.setState({
      rememberedResources: { 'workspace-1': { '/website': '/website/site-1' } },
    });
    const view = await renderWorkspace('/website/deleted-site');
    await waitFor(() =>
      expect(view.router.state.location.pathname).toBe('/website')
    );
    expect(screen.getByRole('link', { name: 'Website' })).toHaveAttribute(
      'href',
      '/website/site-1'
    );
  });

  it.each([false, true])(
    'restores each resource type after switching modules and reloading (mobile: %s)',
    async (mobile) => {
      const view = await renderWorkspace('/website', mobile);
      fireEvent.click(screen.getByRole('button', { name: 'Select resource' }));
      fireEvent.click(
        await screen.findByRole('button', { name: 'Second website' })
      );
      await waitFor(() =>
        expect(view.router.state.location.pathname).toBe('/website/site-2')
      );
      await waitFor(() =>
        expect(screen.getByRole('link', { name: 'Website' })).toHaveAttribute(
          'href',
          '/website/site-2'
        )
      );
      fireEvent.click(screen.getByRole('link', { name: 'Application' }));
      await waitFor(() =>
        expect(view.router.state.location.pathname).toBe('/application')
      );
      fireEvent.click(screen.getByRole('button', { name: 'Select resource' }));
      fireEvent.click(
        await screen.findByRole('button', { name: 'Mobile app' })
      );
      await waitFor(() =>
        expect(view.router.state.location.pathname).toBe('/application/app-1')
      );
      await waitFor(() =>
        expect(
          screen.getByRole('link', { name: 'Application' })
        ).toHaveAttribute('href', '/application/app-1')
      );
      fireEvent.click(screen.getByRole('link', { name: 'Website' }));
      await waitFor(() =>
        expect(view.router.state.location.pathname).toBe('/website/site-2')
      );

      view.unmount();
      const savedSettings = localStorage.getItem('settings')!;
      useSettingsStore.setState(initialSettings, true);
      localStorage.setItem('settings', savedSettings);
      await useSettingsStore.persist.rehydrate();
      const reloaded = await renderWorkspace();
      expect(screen.getByRole('link', { name: 'Website' })).toHaveAttribute(
        'href',
        '/website/site-2'
      );
      fireEvent.click(screen.getByRole('link', { name: 'Application' }));
      await waitFor(() =>
        expect(reloaded.router.state.location.pathname).toBe(
          '/application/app-1'
        )
      );
    }
  );

  it('keeps workspaces separate and remembers resource roots instead of nested pages', async () => {
    const first = await renderWorkspace('/website/site-2/config');
    await waitFor(() =>
      expect(screen.getByRole('link', { name: 'Website' })).toHaveAttribute(
        'href',
        '/website/site-2'
      )
    );
    first.unmount();

    state.workspaceId = 'workspace-2';
    const second = await renderWorkspace();
    expect(screen.getByRole('link', { name: 'Website' })).toHaveAttribute(
      'href',
      '/website'
    );
    await act(() =>
      second.router.navigate({
        to: '/website/$websiteId',
        params: { websiteId: 'site-1' },
      })
    );
    await waitFor(() =>
      expect(screen.getByRole('link', { name: 'Website' })).toHaveAttribute(
        'href',
        '/website/site-1'
      )
    );
    second.unmount();

    state.workspaceId = 'workspace-1';
    await renderWorkspace();
    expect(screen.getByRole('link', { name: 'Website' })).toHaveAttribute(
      'href',
      '/website/site-2'
    );
  });

  it('respects explicit overview and detail navigation without clearing the remembered selection', async () => {
    const { router } = await renderWorkspace('/website/site-2');
    await act(() => router.navigate({ to: '/website/overview' }));
    expect(router.state.location.pathname).toBe('/website/overview');
    expect(
      screen.getByRole('button', { name: 'Select resource' })
    ).toHaveTextContent('Select resource');
    expect(screen.getByRole('link', { name: 'Website' })).toHaveAttribute(
      'href',
      '/website/site-2'
    );
    await act(() =>
      router.navigate({
        to: '/website/$websiteId',
        params: { websiteId: 'site-1' },
      })
    );
    expect(router.state.location.pathname).toBe('/website/site-1');
    await waitFor(() =>
      expect(screen.getByRole('link', { name: 'Website' })).toHaveAttribute(
        'href',
        '/website/site-1'
      )
    );
    expect(screen.getByRole('link', { name: 'Website' })).toHaveAttribute(
      'aria-current',
      'page'
    );
  });
});
