import React from 'react';
import { act, render, screen, waitFor } from '@testing-library/react';
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from '@tanstack/react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Route as SettingsRoute } from '@/routes/settings';
import type { LayoutProps } from './types';

vi.mock('@i18next-toolkit/react', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));
vi.mock('@/utils/route', () => ({ routeAuthBeforeLoad: vi.fn() }));
vi.mock('@/hooks/useConfig', () => ({
  useGlobalConfig: () => ({ enableBilling: false }),
}));
vi.mock('@/utils/env', () => ({ isDev: false }));
vi.mock('@/components/CommonWrapper', () => ({
  CommonWrapper: ({
    header,
    children,
  }: React.PropsWithChildren<{ header?: React.ReactNode }>) => (
    <div>
      {header}
      {children}
    </div>
  ),
}));
vi.mock('@/components/CommonHeader', () => ({
  CommonHeader: ({ title }: { title: string }) => <div>{title}</div>,
}));
vi.mock('@/components/CommonList', () => ({
  CommonList: ({
    items = [],
  }: {
    items?: Array<{ id: string; group?: string; href: string }>;
  }) => (
    <nav aria-label="Settings navigation">
      {items.map((item) => (
        <span key={item.id} data-item-id={item.id} data-group={item.group}>
          {item.href}
        </span>
      ))}
    </nav>
  ),
}));
vi.mock('@/components/layout', () => ({
  Layout: ({ renderList }: LayoutProps) => (
    <div>
      {renderList?.(false)}
      <Outlet />
    </div>
  ),
}));

async function renderSettingsRouter(initialEntries: string[]) {
  const history = createMemoryHistory({ initialEntries });
  const rootRoute = createRootRoute({
    component: () => <Outlet />,
  });
  const settingsRoute = SettingsRoute.update({
    path: '/settings',
    getParentRoute: () => rootRoute,
  } as any);
  const profileRoute = createRoute({
    getParentRoute: () => settingsRoute,
    path: '/profile',
    component: () => <h1>Profile</h1>,
  });
  const workspaceRoute = createRoute({
    getParentRoute: () => settingsRoute,
    path: '/workspace',
    component: () => <h1>Workspace</h1>,
  });
  const websiteRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: '/website',
    component: () => <h1>Website</h1>,
  });

  const router = createRouter({
    history,
    routeTree: rootRoute.addChildren([
      websiteRoute,
      settingsRoute.addChildren([profileRoute, workspaceRoute]),
    ]),
  });

  const navigateSpy = vi.spyOn(router, 'navigate');
  const view = render(<RouterProvider router={router} />);

  return { history, router, navigateSpy, view };
}

describe('Settings route redirect', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('redirects initial mount at /settings to /settings/profile with replace: true', async () => {
    const { history, router, navigateSpy, view } = await renderSettingsRouter([
      '/website',
      '/settings',
    ]);

    expect(
      await screen.findByRole('heading', { name: 'Profile' })
    ).toBeInTheDocument();
    expect(router.state.location.pathname).toBe('/settings/profile');
    expect(navigateSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        to: '/settings/profile',
        replace: true,
      })
    );

    // Replacing /settings avoids trapping browser Back on a blank parent route.
    act(() => {
      history.back();
      history.notify();
    });
    expect(
      await screen.findByRole('heading', { name: 'Website' })
    ).toBeInTheDocument();
    expect(router.state.location.pathname).toBe('/website');

    view.unmount();
  });

  it('redirects trailing slash /settings/ to /settings/profile with replace: true', async () => {
    const { history, router, navigateSpy, view } = await renderSettingsRouter([
      '/website',
      '/settings/',
    ]);

    expect(
      await screen.findByRole('heading', { name: 'Profile' })
    ).toBeInTheDocument();
    expect(router.state.location.pathname).toBe('/settings/profile');
    expect(navigateSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        to: '/settings/profile',
        replace: true,
      })
    );

    act(() => {
      history.back();
      history.notify();
    });
    expect(
      await screen.findByRole('heading', { name: 'Website' })
    ).toBeInTheDocument();
    expect(router.state.location.pathname).toBe('/website');

    view.unmount();
  });

  it('redirects when navigating from /settings/workspace back to /settings while mounted', async () => {
    const { history, router, navigateSpy, view } = await renderSettingsRouter([
      '/settings/workspace',
    ]);

    expect(
      await screen.findByRole('heading', { name: 'Workspace' })
    ).toBeInTheDocument();
    expect(router.state.location.pathname).toBe('/settings/workspace');
    expect(navigateSpy).not.toHaveBeenCalled();

    await act(async () => {
      await router.navigate({ to: '/settings' });
    });

    await waitFor(() =>
      expect(router.state.location.pathname).toBe('/settings/profile')
    );
    expect(
      await screen.findByRole('heading', { name: 'Profile' })
    ).toBeInTheDocument();
    expect(navigateSpy).toHaveBeenLastCalledWith(
      expect.objectContaining({
        to: '/settings/profile',
        replace: true,
      })
    );

    // Navigating back returns directly to /settings/workspace instead of /settings.
    act(() => {
      history.back();
      history.notify();
    });
    expect(
      await screen.findByRole('heading', { name: 'Workspace' })
    ).toBeInTheDocument();
    expect(router.state.location.pathname).toBe('/settings/workspace');

    view.unmount();
  });

  it('redirects when navigating from /settings/workspace to trailing slash /settings/ while mounted', async () => {
    const { history, router, navigateSpy, view } = await renderSettingsRouter([
      '/settings/workspace',
    ]);

    expect(
      await screen.findByRole('heading', { name: 'Workspace' })
    ).toBeInTheDocument();
    expect(router.state.location.pathname).toBe('/settings/workspace');
    expect(navigateSpy).not.toHaveBeenCalled();

    act(() => {
      history.push('/settings/');
    });

    await waitFor(() =>
      expect(router.state.location.pathname).toBe('/settings/profile')
    );
    expect(
      await screen.findByRole('heading', { name: 'Profile' })
    ).toBeInTheDocument();
    expect(navigateSpy).toHaveBeenLastCalledWith(
      expect.objectContaining({
        to: '/settings/profile',
        replace: true,
      })
    );

    act(() => {
      history.back();
      history.notify();
    });
    expect(
      await screen.findByRole('heading', { name: 'Workspace' })
    ).toBeInTheDocument();
    expect(router.state.location.pathname).toBe('/settings/workspace');

    view.unmount();
  });

  it('redirects when browser Back lands on /settings while mounted on a child route', async () => {
    const { history, router, navigateSpy, view } = await renderSettingsRouter([
      '/settings',
      '/settings/workspace',
    ]);

    expect(
      await screen.findByRole('heading', { name: 'Workspace' })
    ).toBeInTheDocument();
    expect(router.state.location.pathname).toBe('/settings/workspace');

    act(() => {
      history.back();
      history.notify();
    });

    await waitFor(() =>
      expect(router.state.location.pathname).toBe('/settings/profile')
    );
    expect(
      await screen.findByRole('heading', { name: 'Profile' })
    ).toBeInTheDocument();
    expect(navigateSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        to: '/settings/profile',
        replace: true,
      })
    );

    view.unmount();
  });

  it('places Api Key under Personal settings instead of Workspace settings', async () => {
    const { view } = await renderSettingsRouter(['/settings/profile']);

    expect(
      await screen.findByRole('heading', { name: 'Profile' })
    ).toBeInTheDocument();

    const nav = screen.getByRole('navigation', { name: 'Settings navigation' });
    const items = Array.from(nav.querySelectorAll('[data-item-id]')).map(
      (node) => ({
        id: node.getAttribute('data-item-id'),
        group: node.getAttribute('data-group'),
      })
    );

    const apiKeyIndex = items.findIndex((item) => item.id === 'apiKey');
    const workspaceIndex = items.findIndex((item) => item.id === 'workspace');
    expect(items[apiKeyIndex]).toEqual({ id: 'apiKey', group: 'Personal' });
    expect(items[workspaceIndex]).toEqual({
      id: 'workspace',
      group: 'Workspace',
    });
    expect(apiKeyIndex).toBeGreaterThan(-1);
    expect(apiKeyIndex).toBeLessThan(workspaceIndex);

    view.unmount();
  });
});
