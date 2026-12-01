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
});
