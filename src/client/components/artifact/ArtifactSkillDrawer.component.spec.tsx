import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { globalEventBus } from '@/utils/event';
import { ResourceSelector } from '@/components/layout/Menu';
import type { LayoutProps } from '@/components/layout/types';
import { ArtifactList } from './ArtifactList';
import { Route } from '../../routes/artifacts';

const mocks = vi.hoisted(() => ({
  pathname: '/artifacts/artifact_1',
  mobile: false,
  navigate: vi.fn(),
  artifact: {
    id: 'artifact_1',
    title: 'Quarterly Report',
    description: 'Interactive breakdown',
    updatedAt: '2026-11-07T00:00:00Z',
    path: '/artifacts/artifact_1?workspaceId=workspace_1',
  },
}));

vi.mock('@tanstack/react-router', () => ({
  createFileRoute: (path: string) => (options: Record<string, unknown>) => ({
    ...options,
    fullPath: path,
  }),
  Link: ({ children, to, ...props }: any) => (
    <a href={to} {...props}>
      {children}
    </a>
  ),
  useNavigate: () => mocks.navigate,
  useParams: () => ({ artifactId: 'artifact_1' }),
  useSearch: () => ({}),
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
  useUserInfo: () => ({
    workspaces: [{ workspace: { id: 'workspace_1' } }],
  }),
}));

vi.mock('@/api/trpc', () => ({
  trpc: {
    artifact: {
      get: {
        useQuery: () => ({
          data: mocks.artifact,
          error: null,
        }),
      },
    },
    useQueries: (fn: any) =>
      fn({
        artifact: {
          list: () => ({
            data: { items: [mocks.artifact], hasMore: false },
            isLoading: false,
            error: null,
            refetch: vi.fn(),
          }),
        },
      }),
  },
}));

vi.mock('@/components/layout', () => ({
  Layout: ({ resources, renderList }: LayoutProps) => (
    <div className="workspace-shell">
      {renderList && (
        <ResourceSelector
          mobile={mocks.mobile}
          resources={resources}
          renderList={renderList}
        />
      )}
      <main>
        <div>Artifact detail</div>
      </main>
    </div>
  ),
}));

beforeEach(() => {
  vi.clearAllMocks();
  mocks.pathname = '/artifacts/artifact_1';
  mocks.mobile = false;
});

describe('Artifacts skill dialog portal behavior', () => {
  test.each([
    {
      mobile: false,
      selector: '.workspace-resource-popover',
      label: 'desktop popover',
    },
    {
      mobile: true,
      selector: '.workspace-resource-sheet',
      label: 'mobile sheet',
    },
  ])(
    'closes the $label and keeps the skill dialog open after the drawer unmounts',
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

      const installBtn = await screen.findByRole('button', {
        name: 'Install Skill',
      });
      expect(document.querySelector(selector)).toBeInTheDocument();
      expect(
        screen.getByRole('textbox', { name: 'Search artifacts' })
      ).toBeInTheDocument();

      fireEvent.click(installBtn);

      expect(emitSpy).toHaveBeenCalledExactlyOnceWith('commonListSelected');

      await waitFor(() => {
        expect(document.querySelector(selector)).toBeNull();
      });
      expect(
        screen.queryByRole('textbox', { name: 'Search artifacts' })
      ).toBeNull();
      expect(screen.queryByRole('button', { name: 'Install Skill' })).toBeNull();

      const dialog = await screen.findByRole('dialog');
      expect(dialog).toBeInTheDocument();
      expect(dialog).toHaveTextContent('Install Artifacts Skill');
      expect(dialog).toHaveTextContent('TIANJI_WORKSPACE_ID="workspace_1"');

      fireEvent.click(screen.getByRole('button', { name: 'Close' }));
      await waitFor(() => {
        expect(screen.queryByRole('dialog')).toBeNull();
      });

      emitSpy.mockRestore();
    }
  );

  test('keeps collection page ArtifactList working with its built-in uncontrolled skill dialog', async () => {
    const emitSpy = vi.spyOn(globalEventBus, 'emit');

    render(
      <div className="App">
        <ArtifactList />
      </div>
    );

    expect(screen.queryByRole('dialog')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Install Skill' }));

    expect(emitSpy).not.toHaveBeenCalled();

    const dialog = await screen.findByRole('dialog');
    expect(dialog).toHaveTextContent('Install Artifacts Skill');

    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });

    emitSpy.mockRestore();
  });
});
