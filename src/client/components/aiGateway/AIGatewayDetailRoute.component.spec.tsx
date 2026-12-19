import React from 'react';
import '@testing-library/jest-dom/vitest';
import { act, render, screen } from '@testing-library/react';
import { message } from 'antd';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { Route } from '../../routes/aiGateway/$gatewayId/index';

const mocks = vi.hoisted(() => ({
  hasAdminPermission: true,
  hasWritePermission: true,
  navigate: vi.fn(),
  deleteGateway: vi.fn(),
  refetchGateways: vi.fn(),
  apiKeysUseQuery: vi.fn(),
  actionsMenuProps: { current: null as any },
  logTableProps: { current: null as any },
}));

vi.mock('ahooks', () => ({
  useDebounce: <T,>(value: T) => value,
}));

vi.mock('@tanstack/react-router', () => ({
  createFileRoute: () => (options: Record<string, unknown>) => ({
    ...options,
    useParams: () => ({ gatewayId: 'gateway_1' }),
  }),
  Link: ({ children, to, params }: any) => (
    <a href={to.replace('$gatewayId', params.gatewayId)}>{children}</a>
  ),
  useNavigate: () => mocks.navigate,
}));

vi.mock('@i18next-toolkit/react', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

vi.mock('@/utils/route', () => ({ routeAuthBeforeLoad: vi.fn() }));
vi.mock('@/hooks/useRememberedResource', () => ({
  useRememberedResource: vi.fn(),
}));
vi.mock('@/store/user', () => ({
  useCurrentWorkspaceId: () => 'workspace_1',
  useHasAdminPermission: () => mocks.hasAdminPermission,
  useHasWritePermission: () => mocks.hasWritePermission,
}));

vi.mock('@/api/trpc', () => ({
  defaultErrorHandler: vi.fn(),
  trpc: {
    useUtils: () => ({
      aiGateway: {
        all: { refetch: mocks.refetchGateways },
        logs: { reset: vi.fn() },
      },
    }),
    aiGateway: {
      info: {
        useQuery: () => ({
          isLoading: false,
          data: { id: 'gateway_1', name: 'Primary Gateway' },
        }),
      },
      apiKeys: {
        useQuery: (...args: unknown[]) => mocks.apiKeysUseQuery(...args),
      },
      delete: {
        useMutation: () => ({ mutateAsync: mocks.deleteGateway }),
      },
    },
  },
}));

vi.mock('@/components/CommonWrapper', () => ({
  CommonWrapper: ({
    header,
    children,
  }: {
    header: React.ReactNode;
    children?: React.ReactNode;
  }) => (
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
vi.mock('@/components/aiGateway/AIGatewayOverview', () => ({
  AIGatewayOverview: () => <div>Overview view</div>,
}));
vi.mock('@/components/aiGateway/AIGatewayAnalytics', () => ({
  AIGatewayAnalytics: () => <div>Analytics view</div>,
}));
vi.mock('@/components/aiGateway/AIGatewayLogTable', () => ({
  AIGatewayLogTable: (props: unknown) => {
    mocks.logTableProps.current = props;
    return <div aria-label="AI Gateway log table" />;
  },
}));
vi.mock('@/components/aiGateway/AIGatewayCodeExampleBtn', () => ({
  AIGatewayCodeExampleBtn: () => <div>Code example</div>,
}));
vi.mock('@/components/aiGateway/AIGatewayActionsMenu', () => ({
  AIGatewayActionsMenu: (props: unknown) => {
    mocks.actionsMenuProps.current = props;
    return <div aria-label="AI Gateway actions" />;
  },
}));

beforeEach(() => {
  vi.clearAllMocks();
  mocks.hasAdminPermission = true;
  mocks.hasWritePermission = true;
  mocks.actionsMenuProps.current = null;
  mocks.logTableProps.current = null;
  mocks.deleteGateway.mockResolvedValue(undefined);
  mocks.refetchGateways.mockResolvedValue(undefined);
});

describe('AI Gateway detail route actions', () => {
  test('shows Code Example and the actions menu to workspace administrators', async () => {
    const Component = (Route as any).component;

    render(<Component />);

    expect(screen.getByText('Code example')).toBeInTheDocument();
    expect(screen.getByLabelText('AI Gateway actions')).toBeInTheDocument();
    expect(mocks.actionsMenuProps.current.canEdit).toBe(true);
    expect(mocks.actionsMenuProps.current.canDelete).toBe(true);

    act(() => mocks.actionsMenuProps.current.onEdit());
    expect(mocks.navigate).toHaveBeenCalledWith({
      to: '/aiGateway/$gatewayId/edit',
      params: { gatewayId: 'gateway_1' },
    });

    await act(() => mocks.actionsMenuProps.current.onDelete());
    expect(mocks.deleteGateway).toHaveBeenCalledWith({
      workspaceId: 'workspace_1',
      gatewayId: 'gateway_1',
    });
    expect(mocks.refetchGateways).toHaveBeenCalledWith({
      workspaceId: 'workspace_1',
    });
    expect(mocks.navigate).toHaveBeenLastCalledWith({
      to: '/aiGateway',
      replace: true,
    });
    expect(mocks.deleteGateway.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.refetchGateways.mock.invocationCallOrder[0]
    );
    expect(mocks.refetchGateways.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.navigate.mock.invocationCallOrder[1]
    );
  });

  test('allows writers to edit without deletion rights', () => {
    mocks.hasAdminPermission = false;
    const Component = (Route as any).component;
    render(<Component />);
    expect(mocks.actionsMenuProps.current.canEdit).toBe(true);
    expect(mocks.actionsMenuProps.current.canDelete).toBe(false);
  });

  test('stays on the gateway without confirming deletion when it is in use', async () => {
    const success = vi.spyOn(message, 'success');
    try {
      mocks.deleteGateway.mockRejectedValueOnce(new Error('Gateway in use'));
      const Component = (Route as any).component;
      render(<Component />);

      await expect(mocks.actionsMenuProps.current.onDelete()).rejects.toThrow(
        'Gateway in use'
      );
      expect(success).not.toHaveBeenCalled();
      expect(mocks.refetchGateways).not.toHaveBeenCalled();
      expect(mocks.navigate).not.toHaveBeenCalled();
    } finally {
      success.mockRestore();
    }
  });

  test('keeps the actions menu available to read-only members', () => {
    mocks.hasAdminPermission = false;
    mocks.hasWritePermission = false;
    const Component = (Route as any).component;

    render(<Component />);

    expect(screen.getByText('Code example')).toBeInTheDocument();
    expect(screen.getByLabelText('AI Gateway actions')).toBeInTheDocument();
    expect(mocks.actionsMenuProps.current.canEdit).toBe(false);
    expect(mocks.actionsMenuProps.current.canDelete).toBe(false);
  });

  test('filters gateway logs with an API key search input instead of enumerating all keys', async () => {
    const user = (await import('@testing-library/user-event')).default.setup();
    const Component = (Route as any).component;

    render(<Component />);

    await user.click(screen.getByRole('tab', { name: 'Logs' }));

    expect(mocks.apiKeysUseQuery).not.toHaveBeenCalled();
    expect(
      screen.queryByRole('combobox', { name: 'Filter by API Key' })
    ).not.toBeInTheDocument();
    expect(mocks.logTableProps.current).toMatchObject({
      gatewayId: 'gateway_1',
      apiKey: undefined,
    });

    const apiKeyInput = screen.getByPlaceholderText('Search by API Key');
    await user.type(apiKeyInput, '  OpenClaw  ');

    expect(mocks.logTableProps.current).toMatchObject({
      gatewayId: 'gateway_1',
      apiKey: 'OpenClaw',
    });

    await user.clear(apiKeyInput);
    await user.type(
      apiKeyInput,
      'sk_99ef0cf2136abcdef1234567890abcdefaa17'
    );

    expect(mocks.logTableProps.current).toMatchObject({
      gatewayId: 'gateway_1',
      apiKey: 'sk_99ef0cf2...aa17',
    });
  });
});
