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
import { CommonHeader } from './CommonHeader';

vi.mock('@i18next-toolkit/react', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

describe('CommonHeader back navigation', () => {
  it.each([
    ['/survey/add', '/survey'],
    ['/survey/demo/edit', '/survey/demo'],
  ])(
    'returns from a direct visit to %s to its parent',
    async (path, parent) => {
      const rootRoute = createRootRoute();
      const routeTree = rootRoute.addChildren([
        createRoute({
          getParentRoute: () => rootRoute,
          path,
          component: () => <CommonHeader title="Survey" backTo={parent} />,
        }),
        createRoute({
          getParentRoute: () => rootRoute,
          path: parent,
          component: () => <h1>Parent page</h1>,
        }),
      ]);
      const router = createRouter({
        routeTree,
        history: createMemoryHistory({ initialEntries: [path] }),
      });
      render(<RouterProvider router={router} />);

      const back = await screen.findByRole('link', { name: 'Back' });
      expect(back).toHaveAttribute('href', parent);
      fireEvent.click(back);
      expect(
        await screen.findByRole('heading', { name: 'Parent page' })
      ).toBeInTheDocument();
    }
  );

  it('keeps collection headers without navigation and preserves custom back links', () => {
    const { rerender } = render(<CommonHeader title="Surveys" />);
    expect(screen.queryByRole('link')).not.toBeInTheDocument();

    rerender(
      <CommonHeader title="Survey" back={<a href="/survey">All surveys</a>} />
    );
    expect(screen.getAllByRole('link')).toHaveLength(1);
    expect(screen.getByRole('link', { name: 'All surveys' })).toHaveAttribute(
      'href',
      '/survey'
    );
  });
});
