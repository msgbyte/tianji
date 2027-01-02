import React from 'react';
import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from '@tanstack/react-router';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { Route as WebsiteOverviewRoute } from '@/routes/website/overview';

const mocks = vi.hoisted(() => ({
  toastSuccess: vi.fn(),
  toastError: vi.fn(),
  invalidateAll: vi.fn(async () => {}),
  invalidateAllOverview: vi.fn(async () => {}),
  invalidateWorkspaceOverview: vi.fn(async () => {}),
}));

vi.mock('@i18next-toolkit/react', () => ({
  useTranslation: () => ({
    t: (key: string, params?: Record<string, unknown>) => {
      if (!params) {
        return key;
      }
      return Object.entries(params).reduce(
        (str, [k, v]) => str.replace(`{{${k}}}`, String(v)),
        key
      );
    },
  }),
}));
vi.mock('@/utils/route', () => ({ routeAuthBeforeLoad: vi.fn() }));
vi.mock('@/store/user', () => ({
  useCurrentWorkspaceId: () => 'workspace-1',
  useHasWritePermission: () => true,
}));
vi.mock('@/api/model/user', () => ({ getUserTimezone: () => 'UTC' }));
vi.mock('@/components/DateFilter', () => ({
  DateFilter: () => <div data-testid="date-filter">Last 24 hours</div>,
}));
vi.mock('@/components/monitor/MonitorHealthBar', () => ({
  MonitorHealthBar: ({ monitorId }: { monitorId: string }) => (
    <span data-testid={`monitor-${monitorId}`}>99.9%</span>
  ),
}));
vi.mock('@/components/website/WebsiteCodeBtn', () => ({
  WebsiteCodeBtn: ({ ariaLabel }: { ariaLabel?: string }) => (
    <button
      type="button"
      aria-label={ariaLabel ?? 'Usage'}
      onClick={(event) => event.stopPropagation()}
    >
      Code
    </button>
  ),
}));
vi.mock('sonner', () => ({
  toast: {
    success: mocks.toastSuccess,
    error: mocks.toastError,
  },
}));
vi.mock('@/components/ui/chart', () => ({
  ChartContainer: ({ children }: React.PropsWithChildren) => (
    <div data-testid="workspace-traffic-chart">{children}</div>
  ),
  ChartTooltip: () => null,
  ChartTooltipContent: () => null,
}));
vi.mock('recharts', () => ({
  AreaChart: ({ children }: React.PropsWithChildren) => <svg>{children}</svg>,
  Area: () => null,
  CartesianGrid: () => null,
  XAxis: () => null,
}));

const websitesFixture = [
  {
    id: 'site-low',
    workspaceId: 'workspace-1',
    name: 'Open Doubao',
    domain: 'open-doubao.example.com',
    monitorId: null,
    createdAt: '2026-10-01T00:00:00Z',
  },
  {
    id: 'site-top',
    workspaceId: 'workspace-1',
    name: 'sts2-web',
    domain: 'sts2.example.com',
    monitorId: 'mon-1',
    createdAt: '2026-10-02T00:00:00Z',
  },
  {
    id: 'site-zero',
    workspaceId: 'workspace-1',
    name: 'Approve',
    domain: 'approve.example.com',
    monitorId: null,
    createdAt: '2026-10-03T00:00:00Z',
  },
];

const overviewFixture = {
  summary: {
    pageviews: { value: 420, prev: 300 },
    visitors: { value: 150, prev: 100 },
    bounces: { value: 60, prev: 50 },
    onlineCount: 5,
    onlineWebsiteCount: 2,
    activeWebsiteCount: 2,
    totalWebsiteCount: 3,
  },
  timeline: [
    { date: '2026-07-01 00:00:00', pageviews: 120, visitors: 40 },
    { date: '2026-07-01 01:00:00', pageviews: 300, visitors: 110 },
  ],
  websites: {
    'site-low': {
      pageviews: 120,
      prevPageviews: 100,
      visitors: 50,
      prevVisitors: 40,
      bounces: 25,
      onlineCount: 2,
      series: [20, 30],
    },
    'site-top': {
      pageviews: 300,
      prevPageviews: 200,
      visitors: 100,
      prevVisitors: 60,
      bounces: 35,
      onlineCount: 3,
      series: [20, 80],
    },
    'site-zero': {
      pageviews: 0,
      prevPageviews: 0,
      visitors: 0,
      prevVisitors: 0,
      bounces: 0,
      onlineCount: 0,
      series: [0, 0],
    },
  },
};

vi.mock('@/api/trpc', () => ({
  trpc: {
    useUtils: () => ({
      website: {
        all: { invalidate: mocks.invalidateAll },
        allOverview: { invalidate: mocks.invalidateAllOverview },
        workspaceOverview: { invalidate: mocks.invalidateWorkspaceOverview },
      },
    }),
    website: {
      all: {
        useQuery: () => ({ data: websitesFixture, isLoading: false }),
      },
      allOverview: {
        useQuery: () => ({
          data: { 'site-low': 50, 'site-top': 100, 'site-zero': 0 },
        }),
      },
      workspaceOverview: {
        useQuery: () => ({
          data: overviewFixture,
          isLoading: false,
        }),
      },
    },
  },
}));

async function renderWebsiteOverview() {
  const root = createRootRoute();
  const router = createRouter({
    history: createMemoryHistory({ initialEntries: ['/website/overview'] }),
    routeTree: root.addChildren([
      createRoute({
        getParentRoute: () => root,
        path: '/website/overview',
        component: WebsiteOverviewRoute.options.component,
      }),
      createRoute({
        getParentRoute: () => root,
        path: '/website/$websiteId',
        component: () => <h1>Website detail</h1>,
      }),
      createRoute({
        getParentRoute: () => root,
        path: '/website/add',
        component: () => <h1>Add website</h1>,
      }),
    ]),
  });

  render(<RouterProvider router={router} />);
  await screen.findByText('Workspace traffic');
  return router;
}

describe('WebsiteOverview redesigned Bento & list', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    window.localStorage.clear();
  });

  test('renders aggregate Bento KPIs, online status pill, traffic distribution, and sorts highest traffic first', async () => {
    await renderWebsiteOverview();

    expect(screen.getByText('5 online across 2 websites')).toBeInTheDocument();
    expect(screen.getByText('150')).toBeInTheDocument();
    expect(screen.getByText('420')).toBeInTheDocument();
    expect(screen.getByText('40%')).toBeInTheDocument();
    expect(screen.getByText('Peak 300 views')).toBeInTheDocument();

    const table = screen.getByRole('table');
    const bodyRows = within(table).getAllByRole('row').slice(1);
    expect(within(bodyRows[0]).getByRole('link', { name: 'sts2-web' })).toBeInTheDocument();
    expect(within(bodyRows[1]).getByRole('link', { name: 'Open Doubao' })).toBeInTheDocument();
    expect(within(bodyRows[2]).getByRole('link', { name: 'Approve' })).toBeInTheDocument();
  });

  test('filters by status tabs, toggles distribution metric, and switches to card view', async () => {
    await renderWebsiteOverview();

    fireEvent.click(screen.getByRole('tab', { name: 'No traffic (1)' }));
    const table = screen.getByRole('table');
    const rows = within(table).getAllByRole('row').slice(1);
    expect(rows).toHaveLength(1);
    expect(within(rows[0]).getByRole('link', { name: 'Approve' })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('tab', { name: 'Monitored (1)' }));
    const monitoredRows = within(table).getAllByRole('row').slice(1);
    expect(monitoredRows).toHaveLength(1);
    expect(within(monitoredRows[0]).getByTestId('monitor-mon-1')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('tab', { name: 'All (3)' }));

    // Toggle distribution metric to Views
    const distributionGroup = screen.getByRole('group', {
      name: 'Distribution metric',
    });
    fireEvent.click(within(distributionGroup).getByRole('button', { name: 'Views' }));
    expect(
      within(distributionGroup).getByRole('button', { name: 'Views' })
    ).toHaveAttribute('aria-pressed', 'true');

    // Switch to Card view
    fireEvent.click(screen.getByRole('button', { name: 'Card view' }));
    expect(screen.queryByRole('table')).not.toBeInTheDocument();
    expect(screen.getByText('3 live')).toBeInTheDocument();
    expect(screen.getByText('Share: 71%')).toBeInTheDocument();
  });

  test('keeps tracking script action from triggering row navigation and refreshes queries', async () => {
    const router = await renderWebsiteOverview();

    fireEvent.click(
      screen.getByRole('button', { name: 'Tracking script for sts2-web' })
    );
    expect(router.state.location.pathname).toBe('/website/overview');

    fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));
    await waitFor(() => {
      expect(mocks.invalidateAll).toHaveBeenCalled();
      expect(mocks.invalidateAllOverview).toHaveBeenCalled();
      expect(mocks.invalidateWorkspaceOverview).toHaveBeenCalled();
      expect(mocks.toastSuccess).toHaveBeenCalledWith('Refreshed');
    });
  });
});
