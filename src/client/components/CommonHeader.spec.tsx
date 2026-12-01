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
import { SelectedResourceTitleContext } from './layout/selectedResource';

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

  it('collapses duplicate title when topbar resource title matches and back is present', async () => {
    const rootRoute = createRootRoute();
    const routeTree = rootRoute.addChildren([
      createRoute({
        getParentRoute: () => rootRoute,
        path: '/aiGateway/gw-1',
        component: () => (
          <SelectedResourceTitleContext.Provider value="Primary Gateway">
            <CommonHeader
              title="Primary Gateway"
              backTo="/aiGateway"
              meta={<span>Active</span>}
              desc="Creator: Alice"
              actions={<button type="button">Code example</button>}
            />
          </SelectedResourceTitleContext.Provider>
        ),
      }),
    ]);
    const router = createRouter({
      routeTree,
      history: createMemoryHistory({ initialEntries: ['/aiGateway/gw-1'] }),
    });

    const { container } = render(<RouterProvider router={router} />);

    const heading = await screen.findByRole('heading', {
      level: 1,
      name: 'Primary Gateway',
    });
    expect(heading).toHaveClass('sr-only');
    expect(container.querySelector('.common-header')).toHaveAttribute(
      'data-compact',
      'true'
    );
    expect(screen.getByRole('link', { name: 'Back' })).toHaveAttribute(
      'href',
      '/aiGateway'
    );
    expect(screen.getByText('Active')).toBeInTheDocument();
    expect(screen.getByText('Creator: Alice')).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: 'Code example' })
    ).toBeInTheDocument();
  });

  it('keeps visible title for sub-pages, collection headers, or when topbar title is null', () => {
    const { container, rerender } = render(
      <SelectedResourceTitleContext.Provider value="Primary Gateway">
        <CommonHeader
          title="Edit AI Gateway"
          back={<a href="/aiGateway/gw-1">Back</a>}
          meta={<span>Draft</span>}
        />
      </SelectedResourceTitleContext.Provider>
    );

    expect(
      screen.getByRole('heading', { level: 1, name: 'Edit AI Gateway' })
    ).not.toHaveClass('sr-only');
    expect(container.querySelector('.common-header')).not.toHaveAttribute(
      'data-compact'
    );
    expect(screen.getByText('Draft')).toBeInTheDocument();

    rerender(
      <SelectedResourceTitleContext.Provider value="Primary Gateway">
        <CommonHeader title="Primary Gateway" />
      </SelectedResourceTitleContext.Provider>
    );
    expect(
      screen.getByRole('heading', { level: 1, name: 'Primary Gateway' })
    ).not.toHaveClass('sr-only');
    expect(container.querySelector('.common-header')).not.toHaveAttribute(
      'data-compact'
    );

    rerender(
      <SelectedResourceTitleContext.Provider value={null}>
        <CommonHeader
          title="Primary Gateway"
          back={<a href="/aiGateway">Back</a>}
        />
      </SelectedResourceTitleContext.Provider>
    );
    expect(
      screen.getByRole('heading', { level: 1, name: 'Primary Gateway' })
    ).not.toHaveClass('sr-only');
    expect(container.querySelector('.common-header')).not.toHaveAttribute(
      'data-compact'
    );
  });
});
