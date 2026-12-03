import React from 'react';
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { globalEventBus } from '@/utils/event';
import { ResourceSelector } from '@/components/layout/Menu';
import type { LayoutProps } from '@/components/layout/types';
import { AIGatewayPricingBtn } from './AIGatewayPricingBtn';
import { Route } from '../../routes/aiGateway';
import { Route as ModelsRoute } from '../../routes/aiGateway/models';
import { useSettingsStore } from '@/store/settings';

const mocks = vi.hoisted(() => ({
  pathname: '/aiGateway/gateway_1',
  mobile: false,
  navigate: vi.fn(),
  hasWritePermission: true,
  gateways: [{ id: 'gateway_1', name: 'Primary Gateway' }],
}));

vi.mock('@tanstack/react-router', () => ({
  createFileRoute: (path: string) => (options: Record<string, unknown>) => ({
    ...options,
    fullPath: path,
  }),
  Navigate: ({ to }: { to: string }) => (
    <span data-testid="redirect">{to}</span>
  ),
  Outlet: () => <div>Model management</div>,
  Link: ({ children, to, ...props }: any) => (
    <a href={to} {...props}>
      {children}
    </a>
  ),
  useNavigate: () => mocks.navigate,
  useRouterState: ({ select }: any = {}) => {
    const state = {
      location: {
        href: mocks.pathname,
        pathname: mocks.pathname,
      },
    };
    return select ? select(state) : state;
  },
}));

vi.mock('@i18next-toolkit/react', () => ({
  t: (key: string) => key,
  useTranslation: () => ({ t: (key: string) => key }),
}));

vi.mock('@/utils/route', () => ({ routeAuthBeforeLoad: vi.fn() }));

vi.mock('@/store/user', () => ({
  useCurrentWorkspaceId: () => 'workspace_1',
  useHasWritePermission: () => mocks.hasWritePermission,
}));

vi.mock('@/api/trpc', () => ({
  trpc: {
    aiGateway: {
      all: {
        useQuery: () => ({
          data: mocks.gateways,
          isLoading: false,
        }),
      },
      modelPricing: {
        useQuery: () => ({
          data: {
            availableProviders: [],
            providers: [],
          },
          isLoading: false,
          error: null,
        }),
      },
    },
  },
}));

vi.mock('@/components/aiGateway/AIGatewaySparkline', () => ({
  AIGatewaySparkline: () => <div data-testid="sparkline" />,
}));

vi.mock('@/components/layout', () => ({
  Layout: ({ listAsPage, resources, renderList }: LayoutProps) => (
    <div className="workspace-shell">
      {renderList && (
        <ResourceSelector
          mobile={mocks.mobile}
          resources={resources}
          renderList={renderList}
        />
      )}
      <main>{listAsPage ? renderList?.(false) : <div>Detail page</div>}</main>
    </div>
  ),
}));

beforeEach(() => {
  vi.clearAllMocks();
  useSettingsStore.setState({ alphaMode: false });
  mocks.pathname = '/aiGateway/gateway_1';
  mocks.mobile = false;
  mocks.hasWritePermission = true;
});

describe('AI Gateway pricing modal portal behavior', () => {
  test.each([
    { mobile: false, selector: '.workspace-resource-popover', label: 'desktop popover' },
    { mobile: true, selector: '.workspace-resource-sheet', label: 'mobile sheet' },
  ])(
    'closes the $label and keeps the pricing modal open after the drawer unmounts',
    async ({ mobile, selector }) => {
      mocks.mobile = mobile;
      const emitSpy = vi.spyOn(globalEventBus, 'emit');
      const Component = (Route as any).component;

      render(
        <div className="App">
          <Component />
        </div>
      );

      expect(screen.queryByRole('dialog')).toBeNull();
      expect(document.querySelector(selector)).toBeNull();

      fireEvent.click(screen.getByRole('button', { name: 'Select resource' }));

      const pricingBtn = await screen.findByRole('button', {
        name: 'View Model Pricing',
      });
      expect(document.querySelector(selector)).toBeInTheDocument();

      fireEvent.click(pricingBtn);

      expect(emitSpy).toHaveBeenCalledExactlyOnceWith('commonListSelected');

      await waitFor(() => {
        expect(document.querySelector(selector)).toBeNull();
      });
      expect(
        screen.queryByRole('button', { name: 'View Model Pricing' })
      ).toBeNull();

      const dialog = await screen.findByRole('dialog');
      expect(dialog).toBeInTheDocument();
      expect(dialog).toHaveTextContent('Model Pricing Information');

      fireEvent.click(screen.getByRole('button', { name: 'Close' }));
      await waitFor(() => {
        expect(screen.queryByRole('dialog')).toBeNull();
      });

      emitSpy.mockRestore();
    }
  );

  test('opens the pricing modal from the collection page without emitting commonListSelected', async () => {
    mocks.pathname = '/aiGateway';
    const emitSpy = vi.spyOn(globalEventBus, 'emit');
    const Component = (Route as any).component;

    render(
      <div className="App">
        <Component />
      </div>
    );

    fireEvent.click(screen.getByRole('button', { name: 'View Model Pricing' }));

    expect(emitSpy).not.toHaveBeenCalled();

    const dialog = await screen.findByRole('dialog');
    expect(dialog).toHaveTextContent('Model Pricing Information');

    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });

    emitSpy.mockRestore();
  });

  test('keeps AIGatewayPricingBtn working in standalone mode without an onClick handler', async () => {
    render(
      <div className="App">
        <AIGatewayPricingBtn />
      </div>
    );

    expect(screen.queryByRole('dialog')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'View Model Pricing' }));

    const dialog = await screen.findByRole('dialog');
    expect(dialog).toHaveTextContent('Model Pricing Information');

    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });
  });
});

test('gates the Models entry and open model pages with the personal Alpha setting', () => {
  mocks.pathname = '/aiGateway';
  const Gateway = (Route as any).component;
  const Models = (ModelsRoute as any).component;
  render(
    <>
      <Gateway />
      <Models />
    </>
  );
  expect(screen.queryByRole('button', { name: 'Models' })).toBeNull();
  expect(screen.queryByText('Model management')).toBeNull();
  expect(screen.getByTestId('redirect')).toHaveTextContent('/aiGateway');

  act(() => useSettingsStore.setState({ alphaMode: true }));
  fireEvent.click(screen.getByRole('button', { name: 'Models' }));
  expect(mocks.navigate).toHaveBeenCalledWith({ to: '/aiGateway/models' });
  expect(screen.getByText('Model management')).toBeInTheDocument();

  act(() => useSettingsStore.setState({ alphaMode: false }));
  expect(screen.queryByText('Model management')).toBeNull();
  expect(screen.getByTestId('redirect')).toHaveTextContent('/aiGateway');
  expect(
    screen.getByRole('button', { name: 'View Model Pricing' })
  ).toBeInTheDocument();
});
