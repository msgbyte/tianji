import React from 'react';
import '@testing-library/jest-dom/vitest';
import { render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { WorkerVisibilityBadge } from './WorkerVisibilityBadge';
import { Route as WorkerDetailRoute } from '@/routes/worker/$workerId/index';
import { Route as WorkerEditorRoute } from '@/routes/worker_/$workerId/editor';

const mocks = vi.hoisted(() => ({
  navigate: vi.fn(),
  worker: {
    id: 'worker-a',
    workspaceId: 'workspace-a',
    name: 'Webhook Worker',
    description: null,
    code: 'export default { async fetch() { return "ok"; } };',
    active: true,
    visibility: 'Private' as 'Public' | 'Private',
    enableCron: false,
    cronExpression: null,
    creator: null,
    owner: null,
    createdAt: '2026-08-15T00:00:00.000Z',
    updatedAt: '2026-08-15T00:00:00.000Z',
  },
}));

vi.mock('@i18next-toolkit/react', () => ({
  t: (key: string) => key,
  useTranslation: () => ({ t: (key: string) => key }),
}));

vi.mock('@tanstack/react-router', () => ({
  createFileRoute: () => (options: Record<string, unknown>) => ({
    options,
    useParams: () => ({ workerId: mocks.worker.id }),
  }),
  Link: ({ children, to }: { children: React.ReactNode; to: string }) => (
    <a href={to}>{children}</a>
  ),
  useNavigate: () => mocks.navigate,
}));

vi.mock('ahooks', () => ({
  useLocalStorageState: (_key: string, options?: { defaultValue?: boolean }) => [
    options?.defaultValue ?? false,
    vi.fn(),
  ],
}));

vi.mock('allotment', () => {
  const Pane = ({ children }: { children: React.ReactNode }) => (
    <div>{children}</div>
  );
  const Allotment = Object.assign(
    ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
    { Pane }
  );
  return { Allotment };
});

vi.mock('allotment/dist/style.css', () => ({}));

vi.mock('@/utils/route', () => ({ routeAuthBeforeLoad: vi.fn() }));
vi.mock('@/hooks/useRememberedResource', () => ({
  useRememberedResource: vi.fn(),
}));
vi.mock('@/store/user', () => ({
  useCurrentWorkspaceId: () => 'workspace-a',
  useHasAdminPermission: () => true,
  useHasWritePermission: () => true,
  useUserInfo: () => ({ id: 'user-a' }),
}));

vi.mock('@/components/layout/selectedResource', () => ({
  useSelectedResourceTitle: () => mocks.worker.name,
}));

vi.mock('@/components/CommonWrapper', () => ({
  CommonWrapper: ({
    header,
    children,
  }: {
    header?: React.ReactNode;
    children?: React.ReactNode;
  }) => (
    <div>
      {header}
      {children}
    </div>
  ),
}));

vi.mock('@/components/CodeEditor', () => ({
  CodeEditor: () => <div data-testid="code-editor" />,
}));
vi.mock('@/components/NavigationBlocker', () => ({
  NavigationBlocker: () => null,
}));
vi.mock('@/components/worker/WorkerExecutionsTable', () => ({
  WorkerExecutionsTable: () => null,
}));
vi.mock('@/components/worker/WorkerExecutionDetail', () => ({
  WorkerExecutionDetail: () => null,
}));
vi.mock('@/components/worker/WorkerExecutionPreview', () => ({
  WorkerExecutionPreview: () => null,
}));
vi.mock('@/components/worker/WorkerRevisionsSection', () => ({
  WorkerRevisionsSection: () => null,
}));
vi.mock('@/components/worker/WorkerModuleResources', () => ({
  useWorkerSharedModuleTypes: () => ({ extraLibraries: [] }),
}));
vi.mock('@/components/ui/tooltip', () => ({
  SimpleTooltip: ({ children }: { children: React.ReactElement }) => children,
}));

vi.mock('@/api/trpc', () => ({
  defaultErrorHandler: vi.fn(),
  trpc: {
    useUtils: () => ({
      worker: {
        all: { invalidate: vi.fn() },
        getModuleBindings: { invalidate: vi.fn() },
      },
      sharedModule: {
        all: { invalidate: vi.fn() },
        consumers: { invalidate: vi.fn() },
      },
    }),
    worker: {
      get: {
        useQuery: () => ({
          data: mocks.worker,
          isLoading: false,
          refetch: vi.fn(),
        }),
      },
      getExecutions: {
        useQuery: () => ({
          data: { executions: [], pagination: undefined },
          isLoading: false,
          refetch: vi.fn(),
        }),
      },
      delete: { useMutation: () => ({ mutateAsync: vi.fn(), isPending: false }) },
      toggleActive: {
        useMutation: () => ({ mutateAsync: vi.fn(), isPending: false }),
      },
      execute: {
        useMutation: () => ({ mutateAsync: vi.fn(), isPending: false }),
      },
      upsert: {
        useMutation: () => ({ mutateAsync: vi.fn(), isPending: false }),
      },
      testCode: {
        useMutation: () => ({ mutateAsync: vi.fn(), isPending: false }),
      },
    },
  },
}));

beforeEach(() => {
  mocks.worker.visibility = 'Private';
  mocks.worker.active = true;
});

describe('WorkerVisibilityBadge', () => {
  test.each([
    ['Private', 'Private', 'Public'],
    ['Public', 'Public', 'Private'],
  ] as const)(
    'renders %s label without the opposite state',
    (visibility, expected, unexpected) => {
      render(<WorkerVisibilityBadge visibility={visibility} />);
      expect(screen.getByText(expected)).toBeInTheDocument();
      expect(screen.queryByText(unexpected)).not.toBeInTheDocument();
    }
  );
});

describe('Worker route headers', () => {
  test.each(['Private', 'Public'] as const)(
    'shows %s visibility badge in the worker detail header',
    (visibility) => {
      mocks.worker.visibility = visibility;
      const PageComponent = WorkerDetailRoute.options.component!;
      render(<PageComponent />);

      expect(screen.getByText('Active')).toBeInTheDocument();
      expect(screen.getByText(visibility)).toBeInTheDocument();
    }
  );

  test.each(['Private', 'Public'] as const)(
    'shows %s visibility badge in the worker editor header',
    (visibility) => {
      mocks.worker.visibility = visibility;
      const PageComponent = WorkerEditorRoute.options.component!;
      render(<PageComponent />);

      expect(screen.getByText('Active')).toBeInTheDocument();
      expect(screen.getByText(visibility)).toBeInTheDocument();
    }
  );
});
