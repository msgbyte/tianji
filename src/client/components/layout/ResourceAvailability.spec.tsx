import React from 'react';
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { useSettingsStore } from '@/store/settings';
import { trpc } from '@/api/trpc';
import { Route as PageRoute } from '@/routes/page';
import { Route as DetailRoute } from '@/routes/page/$slug/index';
import type { LayoutProps } from './types';

const mocks = vi.hoisted(() => ({
  workspaceId: 'workspace-1',
  pathname: '/page/test-page',
  navigate: vi.fn(),
  fetchList: vi.fn(),
  fetchDetail: vi.fn(),
  remove: vi.fn(),
  refetchList: vi.fn(),
}));
vi.mock('@i18next-toolkit/react', () => ({
  t: (key: string) => key,
  useTranslation: () => ({ t: (key: string) => key }),
}));
vi.mock('@/store/user', () => ({
  useCurrentWorkspaceId: () => mocks.workspaceId,
  useHasWritePermission: () => true,
  useHasAdminPermission: () => true,
}));
vi.mock('@/utils/route', () => ({ routeAuthBeforeLoad: vi.fn() }));
vi.mock('@tanstack/react-router', () => ({
  createFileRoute: (fullPath: string) => (options: unknown) => ({
    fullPath,
    options,
    useParams: () => ({ slug: 'test-page' }),
  }),
  useNavigate: () => mocks.navigate,
  useRouterState: ({ select }: { select: (value: unknown) => unknown }) =>
    select({
      location: { pathname: mocks.pathname, href: mocks.pathname },
      isLoading: false,
    }),
  Link: ({ children }: React.PropsWithChildren) => <span>{children}</span>,
}));
vi.mock('@/api/trpc', async () => {
  const { useQuery, useMutation } = await import('@tanstack/react-query');
  return {
    trpc: {
      useUtils: () => ({
        page: { getAllPages: { refetch: mocks.refetchList } },
      }),
      page: {
        getAllPages: {
          useQuery: (input: unknown) =>
            useQuery({ queryKey: ['pages', input], queryFn: mocks.fetchList }),
        },
        getPageInfo: {
          useQuery: (input: unknown) =>
            useQuery({ queryKey: ['page', input], queryFn: mocks.fetchDetail }),
        },
        deletePage: {
          useMutation: () => useMutation({ mutationFn: mocks.remove }),
        },
      },
    },
  };
});
vi.mock('@/components/layout', async () => {
  const { ResourceSelector } = await import('./Menu');
  return {
    Layout: (props: LayoutProps) => (
      <ResourceSelector {...props} renderList={() => null} />
    ),
  };
});
vi.mock('@/components/CommonWrapper', () => ({
  CommonWrapper: ({
    header,
    children,
  }: React.PropsWithChildren<{ header: React.ReactNode }>) => (
    <div>
      {header}
      {children}
    </div>
  ),
}));
vi.mock('@/components/CommonHeader', () => ({
  CommonHeader: ({ actions }: { actions: React.ReactNode }) => (
    <div>{actions}</div>
  ),
}));
vi.mock('@/components/AlertConfirm', () => ({
  AlertConfirm: ({ onConfirm }: { onConfirm: () => void }) => (
    <button onClick={onConfirm}>Delete page</button>
  ),
}));
vi.mock('@/components/monitor/StatusPage', () => ({
  MonitorStatusPage: () => null,
}));

const Page = PageRoute.options.component as React.ComponentType;
const Detail = DetailRoute.options.component as React.ComponentType;
const page = {
  id: 'page-1',
  workspaceId: 'workspace-1',
  slug: 'test-page',
  title: 'Test page',
  type: 'static',
  payload: { html: '' },
};
const remembered = () =>
  useSettingsStore.getState().rememberedResources['workspace-1']?.['/page'];

beforeEach(() => {
  vi.resetAllMocks();
  mocks.workspaceId = 'workspace-1';
  mocks.pathname = '/page/test-page';
  useSettingsStore.setState({ rememberedResources: {} });
  mocks.fetchList.mockResolvedValue([page]);
  mocks.fetchDetail.mockResolvedValue(page);
  mocks.remove.mockImplementation(async () => {
    mocks.fetchDetail.mockResolvedValue(null);
    mocks.fetchList.mockResolvedValue([]);
    return { count: 1 };
  });
});

it('keeps page memory after deletion and list refresh, then clears it when the missing page is reopened', async () => {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  function App({ showDetail = true }) {
    return (
      <QueryClientProvider client={queryClient}>
        <Page />
        {showDetail && <Detail />}
      </QueryClientProvider>
    );
  }
  const view = render(<App />);
  await waitFor(() => expect(remembered()).toBe('/page/test-page'));
  fireEvent.click(await screen.findByRole('button', { name: 'Delete page' }));
  await waitFor(() =>
    expect(mocks.navigate).toHaveBeenCalledWith({ to: '/page', replace: true })
  );
  expect(mocks.refetchList).toHaveBeenCalledWith();
  mocks.pathname = '/page';
  view.rerender(<App showDetail={false} />);
  expect(remembered()).toBe('/page/test-page');
  await act(() => queryClient.invalidateQueries({ queryKey: ['pages'] }));
  expect(remembered()).toBe('/page/test-page');

  // The selector can still contain the deleted entry from an older list cache.
  act(() =>
    queryClient.setQueryData(
      ['pages', { workspaceId: 'workspace-1', type: 'all' }],
      [page]
    )
  );
  mocks.navigate.mockClear();
  mocks.pathname = '/page/test-page';
  view.rerender(<App />);
  await waitFor(() =>
    expect(mocks.navigate).toHaveBeenCalledWith({ to: '/page', replace: true })
  );
  expect(remembered()).toBeUndefined();
  expect(
    JSON.parse(localStorage.getItem('settings')!).state.rememberedResources[
      'workspace-1'
    ]['/page']
  ).toBeUndefined();
  view.unmount();
  queryClient.clear();
});

it('preserves the destination workspace page memory when switching workspaces with a cached page open', async () => {
  useSettingsStore.setState({
    rememberedResources: {
      'workspace-2': { '/page': '/page/second-page' },
    },
  });
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const renderDetail = () => (
    <QueryClientProvider client={queryClient}>
      <Detail />
    </QueryClientProvider>
  );
  const view = render(renderDetail());
  await waitFor(() => expect(remembered()).toBe('/page/test-page'));

  mocks.workspaceId = 'workspace-2';
  view.rerender(renderDetail());

  const expected = {
    'workspace-1': { '/page': '/page/test-page' },
    'workspace-2': { '/page': '/page/second-page' },
  };
  expect(mocks.fetchDetail).toHaveBeenCalledTimes(1);
  expect(useSettingsStore.getState().rememberedResources).toEqual(expected);
  expect(
    JSON.parse(localStorage.getItem('settings')!).state.rememberedResources
  ).toEqual(expected);
  expect(mocks.navigate).not.toHaveBeenCalled();
  view.unmount();
  queryClient.clear();
});

it.each(['status', 'static'] as const)(
  'refetches the type="all" and type="status" page lists without a type filter after deleting a %s page',
  async (pageType) => {
    const targetPage = {
      ...page,
      type: pageType,
    };
    mocks.fetchList.mockResolvedValue([targetPage]);
    mocks.fetchDetail.mockResolvedValue(targetPage);

    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    // Mirror tRPC query-key matching: omitting input refetches every getAllPages query,
    // while passing { workspaceId, type: 'status' } only matches the status-only key.
    mocks.refetchList.mockImplementation((input?: unknown) =>
      queryClient.refetchQueries({
        queryKey: input === undefined ? ['pages'] : ['pages', input],
      })
    );

    function StatusPagesSubscriber() {
      trpc.page.getAllPages.useQuery({
        workspaceId: 'workspace-1',
        type: 'status',
      });
      return null;
    }

    const view = render(
      <QueryClientProvider client={queryClient}>
        <Page />
        <StatusPagesSubscriber />
        <Detail />
      </QueryClientProvider>
    );

    await waitFor(() =>
      expect(
        screen.getByRole('button', { name: 'Select resource' })
      ).toHaveTextContent('Test page')
    );
    expect(
      queryClient.getQueryData([
        'pages',
        { workspaceId: 'workspace-1', type: 'all' },
      ])
    ).toEqual([targetPage]);

    fireEvent.click(await screen.findByRole('button', { name: 'Delete page' }));

    await waitFor(() =>
      expect(mocks.navigate).toHaveBeenCalledWith({
        to: '/page',
        replace: true,
      })
    );
    expect(mocks.remove).toHaveBeenCalledTimes(1);
    expect(mocks.remove.mock.calls[0]?.[0]).toEqual({
      workspaceId: 'workspace-1',
      id: targetPage.id,
    });
    expect(mocks.refetchList).toHaveBeenCalledTimes(1);
    expect(mocks.refetchList).toHaveBeenCalledWith();
    expect(mocks.remove.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.refetchList.mock.invocationCallOrder[0]
    );

    await waitFor(() => {
      expect(
        queryClient.getQueryData([
          'pages',
          { workspaceId: 'workspace-1', type: 'all' },
        ])
      ).toEqual([]);
      expect(
        queryClient.getQueryData([
          'pages',
          { workspaceId: 'workspace-1', type: 'status' },
        ])
      ).toEqual([]);
      expect(
        screen.getByRole('button', { name: 'Select resource' })
      ).toHaveTextContent('Select resource');
    });

    view.unmount();
    queryClient.clear();
  }
);
