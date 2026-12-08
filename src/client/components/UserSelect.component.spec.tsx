import React from 'react';
import '@testing-library/jest-dom/vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, test, vi } from 'vitest';
import { UserMultiSelect, UserSelect } from './UserSelect';

vi.mock('@i18next-toolkit/react', () => ({
  useTranslation: () => ({
    t: (key: string, params?: Record<string, unknown>) =>
      params
        ? Object.entries(params).reduce(
            (acc, [k, v]) => acc.replace(`{{${k}}}`, String(v)),
            key
          )
        : key,
  }),
}));

describe('UserSelect', () => {
  test('renders the selected user name and avatar fallback', async () => {
    render(
      <UserSelect
        value="user123"
        onValueChange={vi.fn()}
        users={[
          {
            id: 'user123',
            username: 'alice',
            nickname: 'Alice Team',
            avatar: null,
          },
        ]}
      />
    );

    expect(screen.getByRole('combobox')).toHaveTextContent('Alice Team');
    expect(await screen.findByText('AL')).toBeInTheDocument();
  });
});

describe('UserMultiSelect', () => {
  const users = [
    {
      id: 'user_alice',
      username: 'alice',
      nickname: 'Alice Team',
      email: 'alice@example.com',
      avatar: null,
    },
    {
      id: 'user_bob',
      username: 'bob',
      nickname: null,
      email: 'bob@example.com',
      avatar: null,
    },
  ];

  test('renders selected users, former members, and supports removing an item', () => {
    const onValueChange = vi.fn();
    render(
      <UserMultiSelect
        users={users}
        value={['user_alice', 'former_1']}
        onValueChange={onValueChange}
      />
    );

    expect(screen.getByText('Alice Team')).toBeInTheDocument();
    expect(screen.getByText('Former member (former_1)')).toBeInTheDocument();

    fireEvent.click(
      screen.getByRole('button', { name: 'Remove Former member (former_1)' })
    );
    expect(onValueChange).toHaveBeenCalledWith(['user_alice']);
  });

  test('renders read-only without remove controls when disabled', () => {
    render(
      <UserMultiSelect
        users={users}
        value={['user_alice']}
        onValueChange={vi.fn()}
        disabled={true}
      />
    );

    expect(screen.getByText('Alice Team')).toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: /Remove/ })
    ).not.toBeInTheDocument();
  });

  test('does not flag selected IDs as former members while loading', () => {
    render(
      <UserMultiSelect
        users={[]}
        value={['user_alice']}
        onValueChange={vi.fn()}
        loading={true}
      />
    );

    expect(screen.getByText('user_alice')).toBeInTheDocument();
    expect(screen.queryByText(/Former member/)).not.toBeInTheDocument();
  });

  test('hides internal auth placeholder and blank usernames and avoids double @ for email usernames', () => {
    render(
      <UserMultiSelect
        users={[
          ...users,
          {
            id: 'user_internal',
            username: '56731e80-e20c-4442-be47-ddef0c3d0828@auth.tianji.com',
            nickname: 'Mateo Ruiz',
            email: '56731e80-e20c-4442-be47-ddef0c3d0828@auth.tianji.com',
            avatar: null,
          },
          {
            id: 'user_oauth_email',
            username: 'sofia@example.com',
            nickname: 'Sofia Gomez',
            email: 'sofia@example.com',
            avatar: null,
          },
          {
            id: 'user_blank_username',
            username: '   ',
            nickname: 'Lucia Vega',
            email: null,
            avatar: null,
          },
        ]}
        value={[]}
        onValueChange={vi.fn()}
      />
    );

    fireEvent.click(screen.getByRole('button'));

    expect(screen.getByText('@alice')).toBeInTheDocument();
    expect(screen.getByText('Mateo Ruiz')).toBeInTheDocument();
    expect(
      screen.queryByText(/@auth\.tianji\.com/i)
    ).not.toBeInTheDocument();
    expect(screen.getByText('sofia@example.com')).toBeInTheDocument();
    expect(screen.queryByText('@sofia@example.com')).not.toBeInTheDocument();
    expect(screen.getByText('Lucia Vega')).toBeInTheDocument();
    expect(screen.queryByText('@')).not.toBeInTheDocument();

    const searchInput = screen.getByPlaceholderText('Search members...');
    fireEvent.change(searchInput, {
      target: { value: 'auth.tianji' },
    });
    expect(screen.queryByText('Mateo Ruiz')).not.toBeInTheDocument();

    fireEvent.change(searchInput, {
      target: { value: 'Mateo' },
    });
    expect(screen.getByText('Mateo Ruiz')).toBeInTheDocument();
  });
});
