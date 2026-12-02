import React from 'react';
import { render, screen, within } from '@testing-library/react';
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
import { Route as SurveyRoute } from '@/routes/survey';

interface SurveyFixture {
  id: string;
  name: string;
}

const mocks = vi.hoisted(() => ({
  workspaceId: 'workspace-1',
  hasWritePermission: true,
  isLoading: false,
  surveys: [] as SurveyFixture[],
  counts: {} as Record<string, number>,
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
    survey: {
      all: {
        useQuery: () => ({
          data: mocks.surveys,
          isLoading: mocks.isLoading,
        }),
      },
      count: {
        useQuery: ({ surveyId }: { surveyId: string }) => ({
          data: mocks.counts[surveyId],
        }),
      },
    },
  },
}));

vi.mock('@/components/layout', () => ({
  Layout: (props: LayoutProps) => (
    <div>
      {props.renderList && (
        <aside data-testid="survey-drawer">{props.renderList(true)}</aside>
      )}
      <main data-testid="survey-collection">
        {props.listAsPage ? props.renderList?.(false) : <Outlet />}
      </main>
    </div>
  ),
}));

beforeEach(() => {
  mocks.workspaceId = 'workspace-1';
  mocks.hasWritePermission = true;
  mocks.isLoading = false;
  mocks.surveys = [
    { id: 'survey-1', name: 'Studio Chat Feedback' },
    { id: 'survey-2', name: 'Empty Survey' },
  ];
  mocks.counts = {
    'survey-1': 514,
    'survey-2': 0,
  };
});

async function renderSurveyRoute(initialPath = '/survey') {
  const rootRoute = createRootRoute();
  const surveyRoute = SurveyRoute.update({
    path: '/survey',
    getParentRoute: () => rootRoute,
  } as any);
  const router = createRouter({
    routeTree: rootRoute.addChildren([
      surveyRoute.addChildren([
        createRoute({
          getParentRoute: () => surveyRoute,
          path: 'add',
          component: () => <h1>Add Survey Page</h1>,
        }),
        createRoute({
          getParentRoute: () => surveyRoute,
          path: '$surveyId',
          component: () => <h1>Survey Detail Page</h1>,
        }),
      ]),
    ]),
    history: createMemoryHistory({ initialEntries: [initialPath] }),
  });

  const view = render(<RouterProvider router={router} />);
  await router.load();
  return view;
}

describe('SurveyRoute response count contrast', () => {
  it('renders high-contrast foreground response counts in table mode and avoids opacity-60 double-dimming in drawer list mode', async () => {
    await renderSurveyRoute('/survey');

    const collection = screen.getByTestId('survey-collection');
    const tableCount = within(collection).getByText('514');
    expect(tableCount).toHaveClass('text-foreground', 'tabular-nums');
    expect(tableCount).not.toHaveClass('opacity-60');
    expect(tableCount).toHaveAttribute('title', '514');
    expect(within(collection).queryByText('0')).not.toBeInTheDocument();

    const drawer = screen.getByTestId('survey-drawer');
    const drawerCount = within(drawer).getByText('514');
    expect(drawerCount).toHaveClass('tabular-nums');
    expect(drawerCount).not.toHaveClass('opacity-60');
    expect(drawerCount).not.toHaveClass('text-foreground');
  });
});
