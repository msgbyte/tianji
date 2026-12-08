import React from 'react';
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { ROLES } from '@tianji/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({
  apiKeys: [] as Array<{
    apiKey: string;
    userId: string;
    usage: number;
    description: string | null;
    role: string | null;
    workspaceId: string | null;
    createdAt: Date;
    updatedAt: Date;
    expiredAt: Date | null;
  }>,
  workspaces: [] as Array<{
    role: string;
    workspace: { id: string; name: string };
  }>,
  refetch: vi.fn(),
  generateMutateAsync: vi.fn(),
  updateMutateAsync: vi.fn(),
  deleteMutateAsync: vi.fn(),
  copy: vi.fn(),
  toastSuccess: vi.fn(),
}));

vi.mock('@tanstack/react-router', () => ({
  createFileRoute: () => (options: Record<string, unknown>) => ({ options }),
}));

vi.mock('@/utils/route', () => ({
  routeAuthBeforeLoad: vi.fn(),
}));

vi.mock('@i18next-toolkit/react', () => ({
  t: (key: string, options?: Record<string, string>) =>
    options
      ? key.replace(/\{\{(\w+)\}\}/g, (_, k) => options[k] ?? '')
      : key,
  useTranslation: () => ({
    t: (key: string, options?: Record<string, string>) =>
      options
        ? key.replace(/\{\{(\w+)\}\}/g, (_, k) => options[k] ?? '')
        : key,
  }),
}));

vi.mock('copy-to-clipboard', () => ({
  default: (...args: unknown[]) => state.copy(...args),
}));

vi.mock('sonner', () => ({
  toast: {
    success: (...args: unknown[]) => state.toastSuccess(...args),
  },
}));

vi.mock('@/store/user', () => ({
  useUserInfo: () => ({
    id: 'user-1',
    username: 'alex',
    workspaces: state.workspaces,
  }),
}));

vi.mock('@/api/trpc', () => ({
  defaultErrorHandler: vi.fn(),
  trpc: {
    user: {
      allApiKeys: {
        useQuery: () => ({
          data: state.apiKeys,
          refetch: state.refetch,
        }),
      },
      generateApiKey: {
        useMutation: () => ({
          mutateAsync: state.generateMutateAsync,
          isPending: false,
        }),
      },
      deleteApiKey: {
        useMutation: () => ({
          mutateAsync: state.deleteMutateAsync,
          isPending: false,
        }),
      },
      updateApiKey: {
        useMutation: () => ({
          mutateAsync: state.updateMutateAsync,
          isPending: false,
        }),
      },
    },
  },
}));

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
  CommonHeader: ({ title }: { title: string }) => <h1>{title}</h1>,
}));

vi.mock('@/components/ui/scroll-area', () => ({
  ScrollArea: ({ children }: React.PropsWithChildren) => <div>{children}</div>,
}));

vi.mock('@/components/CopyableText', () => ({
  CopyableText: ({ children }: React.PropsWithChildren) => (
    <span>{children}</span>
  ),
}));

vi.mock('@/components/TipIcon', () => ({
  TipIcon: () => null,
}));

vi.mock('@/components/AlertConfirm', () => ({
  AlertConfirm: ({ children }: React.PropsWithChildren) => <>{children}</>,
}));

// Use a lightweight native select mock so Radix portal pointer APIs stay deterministic in jsdom.
vi.mock('@/components/ui/select', () => {
  const SelectContext = React.createContext<{
    value?: string;
    onValueChange?: (value: string) => void;
    triggerId?: string;
    setTriggerId?: (id: string) => void;
  }>({});

  return {
    Select: ({
      value,
      onValueChange,
      children,
    }: React.PropsWithChildren<{
      value?: string;
      onValueChange?: (value: string) => void;
    }>) => {
      const [triggerId, setTriggerId] = React.useState<string | undefined>();
      return (
        <SelectContext.Provider
          value={{ value, onValueChange, triggerId, setTriggerId }}
        >
          {children}
        </SelectContext.Provider>
      );
    },
    SelectTrigger: ({ id }: { id?: string }) => {
      const ctx = React.useContext(SelectContext);
      React.useEffect(() => {
        if (id) {
          ctx.setTriggerId?.(id);
        }
      }, [id]);
      return null;
    },
    SelectValue: () => null,
    SelectContent: ({ children }: React.PropsWithChildren) => {
      const ctx = React.useContext(SelectContext);
      return (
        <select
          id={ctx.triggerId}
          value={ctx.value}
          onChange={(e) => ctx.onValueChange?.(e.target.value)}
        >
          {children}
        </select>
      );
    },
    SelectItem: ({
      value,
      disabled,
      children,
    }: React.PropsWithChildren<{ value: string; disabled?: boolean }>) => (
      <option value={value} disabled={disabled}>
        {children}
      </option>
    ),
  };
});

import { Route as ApiKeyRoute } from '@/routes/settings/apiKey';

const PageComponent = (ApiKeyRoute as any).options
  .component as React.ComponentType;

describe('API keys settings page', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    state.workspaces = [
      {
        role: ROLES.admin,
        workspace: { id: 'ws-admin', name: 'Admin Workspace' },
      },
      {
        role: ROLES.readOnly,
        workspace: { id: 'ws-readonly', name: 'ReadOnly Workspace' },
      },
    ];
    state.apiKeys = [
      {
        apiKey: 'sk_0123456789abcdef0123456789abcdef',
        userId: 'user-1',
        usage: 12,
        description: 'CI read key',
        role: ROLES.readOnly,
        workspaceId: 'ws-admin',
        createdAt: new Date('2026-01-01T00:00:00.000Z'),
        updatedAt: new Date('2026-01-02T00:00:00.000Z'),
        expiredAt: null,
      },
      {
        apiKey: 'sk_legacy0000000000000000000000000000',
        userId: 'user-1',
        usage: 5,
        description: 'Legacy key',
        role: null,
        workspaceId: null,
        createdAt: new Date('2025-01-01T00:00:00.000Z'),
        updatedAt: new Date('2025-01-02T00:00:00.000Z'),
        expiredAt: null,
      },
    ];
    state.generateMutateAsync.mockResolvedValue('sk_created_key');
    state.updateMutateAsync.mockResolvedValue(undefined);
  });

  afterEach(() => {
    cleanup();
  });

  it('displays permission badges, legacy compatibility label, and workspace scope in the table', () => {
    render(<PageComponent />);

    expect(screen.getByText('Read Only')).toBeInTheDocument();
    expect(screen.getByText('Same as account')).toBeInTheDocument();
    expect(screen.getByText('Admin Workspace')).toBeInTheDocument();
    expect(screen.getByText('All Workspaces')).toBeInTheDocument();
  });

  it('defaults new API keys to Read Only and caps selectable permissions by workspace role', async () => {
    render(<PageComponent />);

    fireEvent.click(screen.getByRole('button', { name: 'Generate API key' }));

    const dialog = await screen.findByRole('dialog');
    const workspaceSelect = within(dialog).getByLabelText(
      'Workspace'
    ) as HTMLSelectElement;
    const roleSelect = within(dialog).getByLabelText(
      'Permission'
    ) as HTMLSelectElement;

    expect(workspaceSelect.value).toBe('__all__');
    expect(roleSelect.value).toBe(ROLES.readOnly);
    expect(
      Array.from(roleSelect.options).map((option) => option.value)
    ).toEqual([ROLES.readOnly, ROLES.write, ROLES.admin]);

    fireEvent.change(roleSelect, { target: { value: ROLES.admin } });
    expect(roleSelect.value).toBe(ROLES.admin);

    // Switching to a readOnly workspace clamps the selected role and hides higher roles.
    fireEvent.change(workspaceSelect, { target: { value: 'ws-readonly' } });
    expect(roleSelect.value).toBe(ROLES.readOnly);
    expect(
      Array.from(roleSelect.options).map((option) => option.value)
    ).toEqual([ROLES.readOnly]);

    fireEvent.change(within(dialog).getByLabelText('Description'), {
      target: { value: 'Scoped reader' },
    });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Generate' }));

    await waitFor(() => {
      expect(state.generateMutateAsync).toHaveBeenCalledWith({
        role: ROLES.readOnly,
        workspaceId: 'ws-readonly',
        description: 'Scoped reader',
      });
    });
    expect(state.copy).toHaveBeenCalledWith('sk_created_key');
    expect(state.refetch).toHaveBeenCalledOnce();
  });

  it('allows editing permission, workspace scope, and preserves legacy compatibility when unchanged', async () => {
    render(<PageComponent />);

    const editButtons = screen.getAllByRole('button', { name: 'Edit API key' });

    // Edit first (scoped) API key: upgrade from readOnly to write.
    fireEvent.click(editButtons[0]);
    let dialog = await screen.findByRole('dialog');
    const firstRoleSelect = within(dialog).getByLabelText(
      'Permission'
    ) as HTMLSelectElement;
    expect(firstRoleSelect.value).toBe(ROLES.readOnly);
    fireEvent.change(firstRoleSelect, { target: { value: ROLES.write } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }));

    await waitFor(() => {
      expect(state.updateMutateAsync).toHaveBeenCalledWith({
        apiKey: state.apiKeys[0].apiKey,
        description: 'CI read key',
        workspaceId: 'ws-admin',
        role: ROLES.write,
      });
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });

    // Edit second (legacy) API key: changing description only omits role to preserve legacy inheritance.
    state.updateMutateAsync.mockClear();
    fireEvent.click(
      screen.getAllByRole('button', { name: 'Edit API key' })[1]
    );
    dialog = await screen.findByRole('dialog');
    const legacyRoleSelect = within(dialog).getByLabelText(
      'Permission'
    ) as HTMLSelectElement;
    expect(legacyRoleSelect.value).toBe('__legacy__');
    fireEvent.change(within(dialog).getByLabelText('Description'), {
      target: { value: 'Updated legacy description' },
    });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }));

    await waitFor(() => {
      expect(state.updateMutateAsync).toHaveBeenCalledWith({
        apiKey: state.apiKeys[1].apiKey,
        description: 'Updated legacy description',
        workspaceId: null,
      });
    });
  });

  it('handles editing a key scoped to a removed workspace or a role above current permissions', async () => {
    state.apiKeys = [
      {
        apiKey: 'sk_removed_ws0000000000000000000000',
        userId: 'user-1',
        usage: 1,
        description: 'Old workspace key',
        role: ROLES.write,
        workspaceId: 'ws-removed',
        createdAt: new Date('2026-01-01T00:00:00.000Z'),
        updatedAt: new Date('2026-01-02T00:00:00.000Z'),
        expiredAt: null,
      },
      {
        apiKey: 'sk_downgraded0000000000000000000000',
        userId: 'user-1',
        usage: 2,
        description: 'Previously owner key',
        role: ROLES.owner,
        workspaceId: 'ws-admin',
        createdAt: new Date('2026-01-01T00:00:00.000Z'),
        updatedAt: new Date('2026-01-02T00:00:00.000Z'),
        expiredAt: null,
      },
    ];

    render(<PageComponent />);

    // 1. Key bound to a workspace the user no longer belongs to disables Save until scope is updated.
    fireEvent.click(
      screen.getAllByRole('button', { name: 'Edit API key' })[0]
    );
    let dialog = await screen.findByRole('dialog');
    const wsSelect = within(dialog).getByLabelText(
      'Workspace'
    ) as HTMLSelectElement;
    expect(wsSelect.value).toBe('ws-removed');
    expect(
      within(dialog).getByText(/no longer have access to this workspace/i)
    ).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'Save' })).toBeDisabled();

    fireEvent.change(wsSelect, { target: { value: '__all__' } });
    expect(
      within(dialog).getByRole('button', { name: 'Save' })
    ).not.toBeDisabled();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    await waitFor(() =>
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    );

    // 2. Key with a role higher than the user's current role shows adjustment notice and clamps to Admin.
    fireEvent.click(
      screen.getAllByRole('button', { name: 'Edit API key' })[1]
    );
    dialog = await screen.findByRole('dialog');
    const roleSelect = within(dialog).getByLabelText(
      'Permission'
    ) as HTMLSelectElement;
    expect(roleSelect.value).toBe(ROLES.admin);
    expect(
      within(dialog).getByText(
        'Previous permission (Owner) exceeds your current role in this scope and will be adjusted to Admin on save.'
      )
    ).toBeInTheDocument();
  });
});
