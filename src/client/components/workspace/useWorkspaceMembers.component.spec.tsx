import React from 'react';
import '@testing-library/jest-dom/vitest';
import { render, screen } from '@testing-library/react';
import { describe, expect, test, vi } from 'vitest';
import { ROLES } from '@tianji/shared';
import { useWorkspaceMembers } from './useWorkspaceMembers';

const mockMembers = [
  {
    userId: 'user_admin_1234567890',
    workspaceId: 'workspace_1',
    role: ROLES.owner,
    createdAt: '2026-01-01T00:00:00.000Z',
    user: {
      username: 'admin',
      nickname: null,
      avatar: null,
      email: null,
      emailVerified: null,
    },
  },
  {
    userId: 'user_internal_1234567890',
    workspaceId: 'workspace_1',
    role: ROLES.readOnly,
    createdAt: '2026-01-02T00:00:00.000Z',
    user: {
      username: '56731e80-e20c-4442-be47-ddef0c3d0828@auth.tianji.com',
      nickname: 'Mateo Ruiz',
      avatar: null,
      email: '56731e80-e20c-4442-be47-ddef0c3d0828@auth.tianji.com',
      emailVerified: null,
    },
  },
  {
    userId: 'user_oauth_1234567890',
    workspaceId: 'workspace_1',
    role: ROLES.admin,
    createdAt: '2026-01-03T00:00:00.000Z',
    user: {
      username: 'sofia@example.com',
      nickname: 'Sofia Gomez',
      avatar: null,
      email: 'sofia@example.com',
      emailVerified: null,
    },
  },
  {
    userId: 'user_handle_1234567890',
    workspaceId: 'workspace_1',
    role: ROLES.write,
    createdAt: '2026-01-04T00:00:00.000Z',
    user: {
      username: 'clara',
      nickname: 'Clara Diaz',
      avatar: null,
      email: 'clara@example.com',
      emailVerified: null,
    },
  },
  {
    userId: 'user_internal_upper_1234',
    workspaceId: 'workspace_1',
    role: ROLES.readOnly,
    createdAt: '2026-01-05T00:00:00.000Z',
    user: {
      username: '88eccdf4-1893-4259-abf3-4cbf82a5b8fc@AUTH.TIANJI.COM',
      nickname: 'Diego Morales',
      avatar: null,
      email: '88eccdf4-1893-4259-abf3-4cbf82a5b8fc@AUTH.TIANJI.COM',
      emailVerified: null,
    },
  },
];

vi.mock('@i18next-toolkit/react', () => ({
  t: (key: string) => key,
  useTranslation: () => ({
    t: (key: string) => key,
  }),
}));

vi.mock('../../store/user', () => ({
  useCurrentWorkspace: () => ({
    id: 'workspace_1',
    role: ROLES.owner,
  }),
  useUserInfo: () => ({
    id: 'user_admin_1234567890',
  }),
}));

vi.mock('@/api/trpc', () => ({
  defaultErrorHandler: vi.fn(),
  defaultSuccessHandler: vi.fn(),
  trpc: {
    workspace: {
      members: {
        useQuery: (
          _input: unknown,
          options?: { select?: (data: typeof mockMembers) => unknown }
        ) => ({
          data: options?.select ? options.select(mockMembers) : mockMembers,
          refetch: vi.fn(),
        }),
      },
      updateMemberRole: {
        useMutation: () => ({
          mutateAsync: vi.fn(),
        }),
      },
    },
  },
}));

vi.mock('antd', () => ({
  Typography: {
    Text: ({ children }: React.PropsWithChildren) => <span>{children}</span>,
  },
}));

function MembersTableHarness() {
  const { tableEl } = useWorkspaceMembers();
  return <>{tableEl}</>;
}

describe('useWorkspaceMembers', () => {
  test('omits username subtitle under member display names while preserving email display', () => {
    render(<MembersTableHarness />);

    expect(screen.getByText('admin')).toBeInTheDocument();
    expect(screen.getByText('You')).toBeInTheDocument();
    expect(screen.getByText('Mateo Ruiz')).toBeInTheDocument();
    expect(screen.getByText('Sofia Gomez')).toBeInTheDocument();
    expect(screen.getByText('Clara Diaz')).toBeInTheDocument();
    expect(screen.getByText('Diego Morales')).toBeInTheDocument();

    expect(screen.getByText('(None)')).toBeInTheDocument();
    expect(screen.getAllByText('(Internal)')).toHaveLength(2);
    expect(screen.getByText('sofia@example.com')).toBeInTheDocument();
    expect(screen.getByText('clara@example.com')).toBeInTheDocument();

    expect(screen.queryByText(/@auth\.tianji\.com/i)).not.toBeInTheDocument();
    expect(screen.queryByText('@sofia@example.com')).not.toBeInTheDocument();
    expect(screen.queryByText('@clara')).not.toBeInTheDocument();
  });
});
