import React from 'react';
import '@testing-library/jest-dom/vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { Route as ModelsIndexRoute } from '../../routes/aiGateway/models/index';
import { Route as ModelDetailRoute } from '../../routes/aiGateway/models/$modelId';

const mocks = vi.hoisted(() => ({
  navigate: vi.fn(),
  hasWritePermission: true,
  hasAdminPermission: true,
  models: [] as Array<{
    modelId: string;
    name: string;
    published: boolean;
    routerId: string | null;
  }>,
  connections: {
    providers: ['openai', 'deepseek', 'anthropic', 'openrouter', 'custom'] as const,
    items: [
      {
        id: 'gw_1',
        name: 'Primary OpenAI',
        customModelName: null,
        routerProviders: [] as string[],
        provider: 'openai' as string | null,
        hasBaseUrlMismatch: false,
        hasKey: true,
      },
      {
        id: 'gw_2',
        name: 'Broken Custom',
        customModelName: null,
        routerProviders: [] as string[],
        provider: 'custom' as string | null,
        hasBaseUrlMismatch: true,
        hasKey: false,
      },
    ],
  },
  routers: [{ id: 'router_1', name: 'Primary Router', enabled: true }],
  modelInfo: {
    modelId: 'support-chat',
    name: 'Support Chat',
    published: true,
    routerId: 'router_1' as string | null,
    dailyThreshold: '25',
    notificationId: 'notif_1',
    targets: [
      {
        gatewayId: 'gw_1',
        provider: 'openai',
        upstreamModel: 'gpt-4o-mini',
        fallback: false,
      },
    ],
  },
  requests: [
    {
      id: 'req_1',
      status: 'Success',
      duration: 320,
      createdAt: '2026-12-04T08:00:00.000Z',
      attempts: [
        {
          id: 'att_1',
          position: 1,
          provider: 'openai',
          upstreamModel: 'gpt-4o-mini',
          actualModel: 'gpt-4o-mini',
          fallback: false,
          status: 'Success',
          statusCode: 200,
          duration: 310,
          inputToken: 120,
          outputToken: 45,
          price: '0.0012',
          priceSource: 'receipt',
          gatewayId: 'gw_1',
          gatewayLogId: 'log_1',
        },
      ],
    },
  ],
  search: {} as { requestId?: string; tab?: 'routing' | 'requests' | 'usage' },
}));

vi.mock('@tanstack/react-router', () => ({
  createFileRoute: () => (options: Record<string, unknown>) => ({
    ...options,
    useParams: () => ({ modelId: 'support-chat' }),
    useSearch: () => mocks.search,
  }),
  Link: ({ children, to, ...props }: any) => (
    <a href={to} {...props}>
      {children}
    </a>
  ),
  useNavigate: () => mocks.navigate,
}));

vi.mock('@i18next-toolkit/react', () => {
  const t = (key: string, values: Record<string, string | number> = {}) =>
    key.replace(/{{(\w+)}}/g, (_, k: string) => String(values[k] ?? ''));
  return { t, useTranslation: () => ({ t }) };
});

vi.mock('@/store/user', () => ({
  useCurrentWorkspaceId: () => 'workspace_1',
  useHasWritePermission: () => mocks.hasWritePermission,
  useHasAdminPermission: () => mocks.hasAdminPermission,
}));

vi.mock('@/api/trpc', () => ({
  defaultErrorHandler: vi.fn(),
  trpc: {
    aiModel: {
      list: {
        useQuery: () => ({
          data: mocks.models,
          isLoading: false,
          isError: false,
        }),
      },
      connections: {
        useQuery: () => ({
          data: mocks.connections,
          isLoading: false,
          isError: false,
        }),
      },
      info: {
        useQuery: () => ({
          data: mocks.modelInfo,
          isLoading: false,
          isError: false,
        }),
      },
      circuitStatus: {
        useQuery: () => ({
          data: [],
          isLoading: false,
          isError: false,
        }),
      },
      resetCircuit: {
        useMutation: () => ({ mutate: vi.fn(), isPending: false }),
      },
      create: {
        useMutation: () => ({ mutate: vi.fn(), isPending: false }),
      },
      update: {
        useMutation: () => ({ mutate: vi.fn(), isPending: false }),
      },
      remove: {
        useMutation: () => ({ mutate: vi.fn(), isPending: false }),
      },
      usage: {
        useQuery: () => ({
          data: {
            statuses: [{ status: 'Success', count: 4 }],
            attempts: 5,
            priced: 4,
            knownSpend: '0.12',
            inputTokens: 1200,
            outputTokens: 600,
            deliveredInput: 1000,
            deliveredOutput: 500,
          },
          isLoading: false,
          isError: false,
        }),
      },
      requests: {
        useInfiniteQuery: () => ({
          data: { pages: [{ items: mocks.requests, nextCursor: undefined }] },
          isLoading: false,
          isError: false,
          isFetching: false,
          isFetchingNextPage: false,
          hasNextPage: false,
          refetch: vi.fn(),
          fetchNextPage: vi.fn(),
        }),
      },
    },
    aiRouter: {
      all: {
        useQuery: () => ({
          data: mocks.routers,
          isLoading: false,
        }),
      },
      info: {
        useQuery: () => ({
          data: undefined,
          isLoading: false,
        }),
      },
    },
    notification: {
      all: {
        useQuery: () => ({
          data: [],
          isLoading: false,
        }),
      },
    },
    useUtils: () => ({
      aiModel: {
        list: { invalidate: vi.fn() },
        info: { invalidate: vi.fn() },
        circuitStatus: { invalidate: vi.fn() },
      },
    }),
  },
}));

describe('AI Models redesigned routes', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.models = [];
    mocks.hasWritePermission = true;
    mocks.hasAdminPermission = true;
    mocks.search = {};
  });

  test('renders clean empty state and navigates via the model history dialog', async () => {
    const Component = (ModelsIndexRoute as any).component;
    render(<Component />);

    expect(screen.getByText('No business models yet')).toBeInTheDocument();
    expect(screen.queryByText('workspace_1')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Model history' }));
    const dialog = await screen.findByRole('dialog');
    expect(dialog).toHaveTextContent('Find model history by ID');

    fireEvent.change(screen.getByLabelText('Model ID'), {
      target: { value: 'support-chat' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'View requests' }));

    expect(mocks.navigate).toHaveBeenCalledWith({
      to: '/aiGateway/models/$modelId',
      params: { modelId: 'support-chat' },
      search: { tab: 'requests' },
    });
  });

  test('lists business models with search and navigates on row selection', () => {
    mocks.models = [
      {
        modelId: 'support-chat',
        name: 'Support Chat',
        published: true,
        routerId: 'router_1',
      },
      {
        modelId: 'draft-helper',
        name: 'Draft Helper',
        published: false,
        routerId: null,
      },
    ];

    const Component = (ModelsIndexRoute as any).component;
    render(<Component />);

    expect(screen.getByText('Support Chat')).toBeInTheDocument();
    expect(screen.getByText('Primary Router')).toBeInTheDocument();
    expect(screen.getByText('Direct connection')).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText('Search business models'), {
      target: { value: 'draft' },
    });
    expect(screen.queryByText('Support Chat')).not.toBeInTheDocument();
    expect(screen.getByText('Draft Helper')).toBeInTheDocument();

    fireEvent.click(screen.getByText('Draft Helper').closest('tr')!);
    expect(mocks.navigate).toHaveBeenCalledWith({
      to: '/aiGateway/models/$modelId',
      params: { modelId: 'draft-helper' },
    });
  });

  test('renders model detail routing summary and expandable requests table', async () => {
    mocks.search = { tab: 'requests' };
    const Component = (ModelDetailRoute as any).component;
    render(<Component />);

    expect(screen.getByText('Support Chat')).toBeInTheDocument();
    expect(screen.getByText('req_1')).toBeInTheDocument();
    expect(screen.queryByText('log_1')).not.toBeInTheDocument();

    fireEvent.click(screen.getByText('req_1').closest('tr')!);
    await waitFor(() => {
      expect(screen.getByText('log_1')).toBeInTheDocument();
    });
  });

  test('does not duplicate model detail tabs when opening and closing the edit dialog', async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const Component = (ModelDetailRoute as any).component;
      const { container, rerender } = render(<Component />);

      expect(container.querySelectorAll('[role="tablist"]')).toHaveLength(1);

      fireEvent.click(screen.getByRole('button', { name: 'Edit model' }));

      await waitFor(() => {
        expect(screen.getByRole('dialog')).toBeInTheDocument();
      });

      // Simulate background query updates while the editor dialog is open
      rerender(<Component />);
      rerender(<Component />);
      expect(container.querySelectorAll('[role="tablist"]')).toHaveLength(1);

      // Close and reopen the dialog to ensure tabs never duplicate across transitions
      fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
      await waitFor(() => {
        expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
      });
      expect(container.querySelectorAll('[role="tablist"]')).toHaveLength(1);

      fireEvent.click(screen.getByRole('button', { name: 'Edit model' }));
      await waitFor(() => {
        expect(screen.getByRole('dialog')).toBeInTheDocument();
      });
      rerender(<Component />);
      expect(container.querySelectorAll('[role="tablist"]')).toHaveLength(1);

      fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
      await waitFor(() => {
        expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
      });
      expect(container.querySelectorAll('[role="tablist"]')).toHaveLength(1);
      expect(consoleError).not.toHaveBeenCalled();
    } finally {
      consoleError.mockRestore();
    }
  });
});
