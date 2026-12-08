import React from 'react';
import {
  act,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
} from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { TooltipProvider } from '@/components/ui/tooltip';
import { globalEventBus } from '@/utils/event';
import { useWorkspaceNavigation } from './useWorkspaceNavigation';
import { Nav } from './Nav';
import { ResourceSelector } from './Menu';

const state = vi.hoisted(() => ({
  pathname: '/application/app-1',
  alphaMode: false,
  rememberedResources: {},
  serverAlphaMode: false,
  enableFunctionWorker: false,
  isDev: false,
}));
vi.mock('@i18next-toolkit/react', () => ({
  t: (key: string) => key,
  useTranslation: () => ({ t: (key: string) => key }),
}));
vi.mock('@/store/user', () => ({ useCurrentWorkspaceId: () => 'workspace-1' }));
vi.mock('@/store/settings', () => ({
  useSettingsStore: (select: (value: typeof state) => unknown) => select(state),
  rememberResource: vi.fn(),
  forgetResource: vi.fn(),
}));
vi.mock('@/hooks/useConfig', () => ({
  useGlobalConfig: () => ({
    alphaMode: state.serverAlphaMode,
    enableFunctionWorker: state.enableFunctionWorker,
  }),
}));
vi.mock('@/utils/env', () => ({
  get isDev() {
    return state.isDev;
  },
}));
vi.mock('@/api/trpc', () => ({
  trpc: {
    workspace: { getServiceCount: { useQuery: () => ({ data: undefined }) } },
  },
}));
vi.mock('@tanstack/react-router', () => ({
  useNavigate: () => vi.fn(),
  useRouterState: ({ select }: { select: (value: unknown) => unknown }) =>
    select({ location: { pathname: state.pathname, href: state.pathname } }),
  Link: React.forwardRef<
    HTMLAnchorElement,
    React.AnchorHTMLAttributes<HTMLAnchorElement> & { to: string }
  >(({ to, onClick, ...props }, ref) => (
    <a
      ref={ref}
      href={to}
      {...props}
      onClick={(event) => {
        event.preventDefault();
        onClick?.(event);
      }}
    />
  )),
}));

beforeEach(() => {
  Object.assign(state, {
    pathname: '/application/app-1',
    alphaMode: false,
    serverAlphaMode: false,
    enableFunctionWorker: false,
    isDev: false,
  });
});

function paths() {
  const { result } = renderHook(() => useWorkspaceNavigation());
  return result.current.flatMap((group) => group.links.map((link) => link.to));
}

describe('Workspace navigation', () => {
  it('keeps all stable modules available while respecting alpha gates', () => {
    expect(paths()).toEqual([
      '/website',
      '/application',
      '/monitor',
      '/server',
      '/telemetry',
      '/page',
      '/survey',
      '/feed',
      '/shortlink',
      '/aiGateway',
      '/aiRouter',
    ]);
    state.alphaMode = true;
    expect(paths()).toContain('/insights');
    expect(paths()).toContain('/artifacts');
    expect(paths()).not.toContain('/worker');
    state.serverAlphaMode = true;
    expect(paths()).not.toContain('/worker');
    state.serverAlphaMode = false;
    state.enableFunctionWorker = true;
    expect(paths()).not.toContain('/worker');
    state.serverAlphaMode = true;
    state.isDev = true;
    expect(paths()).toEqual(
      expect.arrayContaining(['/insights', '/worker', '/artifacts'])
    );
    state.alphaMode = false;
    expect(paths()).not.toContain('/insights');
    state.isDev = false;
    expect(paths()).not.toContain('/insights');
  });

  it('marks a child route active, but does not match a different path with the same prefix', () => {
    const { result } = renderHook(() => useWorkspaceNavigation());
    const { rerender } = render(
      <Nav links={result.current[0].links} isCollapsed={false} />
    );
    expect(screen.getByRole('link', { name: 'Application' })).toHaveAttribute(
      'aria-current',
      'page'
    );
    state.pathname = '/application-other';
    rerender(<Nav links={[...result.current[0].links]} isCollapsed={false} />);
    expect(
      screen.getByRole('link', { name: 'Application' })
    ).not.toHaveAttribute('aria-current');
  });

  it('keeps collapsed navigation named and closes the mobile menu even when selecting the current route', () => {
    const { result } = renderHook(() => useWorkspaceNavigation());
    const onNavigate = vi.fn();
    render(
      <TooltipProvider>
        <Nav
          links={result.current[0].links}
          isCollapsed
          onNavigate={onNavigate}
        />
      </TooltipProvider>
    );
    fireEvent.click(screen.getByRole('link', { name: 'Application' }));
    expect(onNavigate).toHaveBeenCalledOnce();
  });
});

describe('Resource selector', () => {
  it('shows the current resource when its link includes a workspace query', () => {
    state.pathname = '/artifacts/report-1';
    render(
      <ResourceSelector
        resources={[
          {
            title: 'Report',
            href: '/artifacts/report-1?workspaceId=workspace-1',
          },
        ]}
        renderList={() => <div>Resources</div>}
      />
    );
    expect(
      screen.getByRole('button', { name: 'Select resource' })
    ).toHaveTextContent('Report');
  });

  it('opens a non-modal desktop picker that keeps the page available', () => {
    render(
      <>
        <main>Resource details</main>
        <ResourceSelector
          renderList={() => <input aria-label="Search resources" />}
        />
      </>
    );
    fireEvent.click(screen.getByRole('button', { name: 'Select resource' }));
    expect(
      screen.getByRole('dialog', { name: 'Resources' })
    ).toBeInTheDocument();
    expect(screen.getByRole('main')).toBeInTheDocument();
    expect(
      screen.getByRole('textbox', { name: 'Search resources' })
    ).toHaveFocus();
  });

  it('shows the selected resource on nested routes without matching a different id prefix', () => {
    const resources = [{ title: 'Mobile app', href: '/application/app-1' }];
    state.pathname = '/application/app-1/edit';
    const { rerender } = render(
      <ResourceSelector
        resources={resources}
        renderList={() => <div>Resources</div>}
      />
    );
    expect(
      screen.getByRole('button', { name: 'Select resource' })
    ).toHaveTextContent('Mobile app');
    state.pathname = '/application/app-10';
    rerender(
      <ResourceSelector
        resources={resources}
        renderList={() => <div>Resources</div>}
      />
    );
    expect(
      screen.getByRole('button', { name: 'Select resource' })
    ).toHaveTextContent('Select resource');
  });

  it.each([false, true])(
    'closes after selecting the current resource without a route change (mobile: %s)',
    async (mobile) => {
      render(
        <ResourceSelector
          mobile={mobile}
          renderList={() => (
            <button onClick={() => globalEventBus.emit('commonListSelected')}>
              Current resource
            </button>
          )}
        />
      );
      fireEvent.click(screen.getByRole('button', { name: 'Select resource' }));
      expect(
        screen.getByRole('dialog', { name: 'Resources' })
      ).toBeInTheDocument();
      expect(document.querySelector('button button')).toBeNull();
      fireEvent.click(screen.getByRole('button', { name: 'Current resource' }));
      await waitFor(() =>
        expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
      );
    }
  );

  it.each([false, true])(
    'closes after navigation to a different resource (mobile: %s)',
    async (mobile) => {
      const { rerender } = render(
        <ResourceSelector
          mobile={mobile}
          renderList={() => <div>Resources</div>}
        />
      );
      fireEvent.click(screen.getByRole('button', { name: 'Select resource' }));
      act(() => {
        state.pathname = '/application/app-2';
      });
      rerender(
        <ResourceSelector
          mobile={mobile}
          renderList={() => <div>Resources</div>}
        />
      );
      await waitFor(() =>
        expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
      );
    }
  );

  it.each([false, true])(
    'skips returning focus to the trigger after pointer selection but restores it on Escape (mobile: %s)',
    async (mobile) => {
      render(
        <ResourceSelector
          mobile={mobile}
          renderList={() => (
            <button onClick={() => globalEventBus.emit('commonListSelected')}>
              Current resource
            </button>
          )}
        />
      );

      const trigger = screen.getByRole('button', { name: 'Select resource' });

      // Pointer selection closes without focusing the trigger.
      fireEvent.pointerDown(trigger);
      fireEvent.click(trigger, { detail: 1 });
      const resourceButton = await screen.findByRole('button', {
        name: 'Current resource',
      });
      fireEvent.pointerDown(resourceButton);
      fireEvent.click(resourceButton, { detail: 1 });

      await waitFor(() =>
        expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
      );
      expect(trigger).not.toHaveFocus();

      // Keyboard Escape restores focus to the trigger.
      fireEvent.keyDown(trigger, { key: 'Enter' });
      fireEvent.click(trigger);
      const dialog = await screen.findByRole('dialog', { name: 'Resources' });
      fireEvent.keyDown(dialog, { key: 'Escape' });

      await waitFor(() =>
        expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
      );
      expect(trigger).toHaveFocus();
    }
  );
});
