import React from 'react';
import { fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, expect, test, vi } from 'vitest';
import { ApplicationUsers } from './ApplicationUsers';

const { usersQuery, fieldsQuery, refreshUsers, refreshFields } = vi.hoisted(
  () => ({
    usersQuery: vi.fn(),
    fieldsQuery: vi.fn(),
    refreshUsers: vi.fn(),
    refreshFields: vi.fn(),
  })
);
vi.mock('@i18next-toolkit/react', () => ({
  t: (key: string) => key,
  useTranslation: () => ({ t: (key: string) => key }),
}));
vi.mock('@/api/trpc', () => ({
  trpc: {
    application: {
      users: { useQuery: usersQuery },
      userFields: { useQuery: fieldsQuery },
    },
  },
}));
vi.mock('@/store/user', () => ({ useCurrentWorkspaceId: () => 'workspace' }));

beforeEach(() => {
  vi.clearAllMocks();
  HTMLElement.prototype.scrollIntoView = vi.fn();
  fieldsQuery.mockReturnValue({
    data: ['joinedGroup', 'plan'],
    refetch: refreshFields,
  });
  usersQuery.mockReturnValue({
    data: {
      total: 125,
      totalPages: 7,
      identifiedTotal: 200,
      items: [
        {
          userId: 'member',
          updatedAt: '2026-11-12T12:00:00.000Z',
          properties: { joinedGroup: true, plan: 'premium' },
        },
      ],
    },
    refetch: refreshUsers,
  });
});

async function select(label: string, option: string) {
  fireEvent.keyDown(screen.getByRole('combobox', { name: label }), {
    key: 'Enter',
  });
  fireEvent.click(await screen.findByRole('option', { name: option }));
}

function selectIdentifyField(fieldName: string, mode: 'option' | 'specify' | 'enter' = 'option') {
  fireEvent.click(screen.getByRole('combobox', { name: 'Identify field' }));
  const searchInput = screen.getByLabelText('Search fields');

  if (mode === 'option') {
    fireEvent.click(screen.getByText(fieldName));
    return;
  }

  fireEvent.change(searchInput, { target: { value: fieldName } });

  if (mode === 'enter') {
    fireEvent.keyDown(searchInput, { key: 'Enter' });
    return;
  }

  fireEvent.click(screen.getByText(fieldName));
}

test('filters typed Identify values, resets pagination, and shows full counts', async () => {
  render(<ApplicationUsers applicationId="app" />);
  expect(screen.queryByText('Matching users')).not.toBeInTheDocument();
  expect(screen.queryByText('125')).not.toBeInTheDocument();
  expect(screen.getByText('Identified users')).toBeInTheDocument();
  expect(screen.getByText('200')).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Apply filter' })).toBeDisabled();
  fireEvent.click(screen.getByRole('link', { name: 'Go to next page' }));
  expect(usersQuery).toHaveBeenLastCalledWith(
    expect.objectContaining({ page: 2 })
  );

  selectIdentifyField('joinedGroup', 'option');
  fireEvent.click(screen.getByRole('button', { name: 'Apply filter' }));
  expect(usersQuery).toHaveBeenLastCalledWith({
    workspaceId: 'workspace',
    applicationId: 'app',
    page: 1,
    pageSize: 20,
    filter: { field: 'joinedGroup', value: true },
  });
  expect(screen.getByText('Matching users')).toBeInTheDocument();
  expect(screen.getByText('125')).toBeInTheDocument();
  expect(screen.getByText('joinedGroup = true')).toBeInTheDocument();
  expect(screen.getByText('200')).toBeInTheDocument();

  await select('Value type', 'String');
  fireEvent.change(screen.getByLabelText('Value', { exact: true }), {
    target: { value: 'true' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Apply filter' }));
  expect(usersQuery).toHaveBeenLastCalledWith(
    expect.objectContaining({ filter: { field: 'joinedGroup', value: 'true' } })
  );

  await select('Value type', 'Number');
  expect(screen.getByRole('button', { name: 'Apply filter' })).toBeDisabled();
  fireEvent.change(screen.getByLabelText('Value', { exact: true }), {
    target: { value: '0' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Apply filter' }));
  expect(usersQuery).toHaveBeenLastCalledWith(
    expect.objectContaining({ filter: { field: 'joinedGroup', value: 0 } })
  );

  await select('Value type', 'Null');
  fireEvent.click(screen.getByRole('button', { name: 'Apply filter' }));
  expect(usersQuery).toHaveBeenLastCalledWith(
    expect.objectContaining({ filter: { field: 'joinedGroup', value: null } })
  );
  fireEvent.click(screen.getByRole('button', { name: 'Clear filter' }));
  expect(usersQuery).toHaveBeenLastCalledWith(
    expect.objectContaining({ filter: undefined, page: 1 })
  );
  expect(screen.queryByText('Matching users')).not.toBeInTheDocument();
  expect(screen.queryByText('125')).not.toBeInTheDocument();
  expect(screen.getByText('200')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));
  expect(refreshUsers).toHaveBeenCalledOnce();
  expect(refreshFields).toHaveBeenCalledOnce();
});

test.each([{ isFetching: true }, { isError: true }, { data: ['joinedGroup'] }])(
  'filters an unsuggested field when suggestions are %j',
  (suggestions) => {
    fieldsQuery.mockReturnValue(suggestions);
    render(<ApplicationUsers applicationId="app" />);
    selectIdentifyField('groups.rare', 'specify');
    const applyButton = screen.getByRole('button', { name: 'Apply filter' });
    expect(applyButton).toBeEnabled();
    fireEvent.click(applyButton);
    expect(usersQuery).toHaveBeenLastCalledWith(
      expect.objectContaining({ filter: { field: 'groups.rare', value: true } })
    );
  }
);

test('supports selecting a custom field with Enter from the Insights-style field picker', () => {
  render(<ApplicationUsers applicationId="app" />);
  selectIdentifyField('custom.tier', 'enter');
  expect(
    screen.getByRole('combobox', { name: 'Identify field' })
  ).toHaveTextContent('custom.tier');
  fireEvent.click(screen.getByRole('button', { name: 'Apply filter' }));
  expect(usersQuery).toHaveBeenLastCalledWith(
    expect.objectContaining({ filter: { field: 'custom.tier', value: true } })
  );
});

test('expands user rows with DataTable chevron to show properties grid and JSON tab', async () => {
  const user = userEvent.setup();
  usersQuery.mockReturnValue({
    data: {
      total: 2,
      totalPages: 1,
      identifiedTotal: 2,
      items: [
        {
          userId: 'member-1',
          updatedAt: '2026-11-12T12:00:00.000Z',
          properties: {
            os: 'android',
            version: '1.2.3',
            joinedGroup: true,
            plan: 'premium',
          },
        },
        {
          userId: 'member-2',
          updatedAt: '2026-11-12T11:00:00.000Z',
          properties: {},
        },
      ],
    },
    refetch: refreshUsers,
  });

  render(<ApplicationUsers applicationId="app" />);

  // Collapsed row shows preview badges and +1 overflow indicator
  expect(screen.getByText('+1')).toBeInTheDocument();
  expect(screen.queryByRole('tab', { name: /JSON/ })).not.toBeInTheDocument();

  // Expand first row via DataTable chevron button (icon rotates, button stays fixed)
  const expandButtons = screen.getAllByRole('button', { name: 'Expand' });
  await user.click(expandButtons[0]);

  const collapseButton = screen.getByRole('button', { name: 'Collapse' });
  expect(collapseButton).not.toHaveClass('rotate-90');
  expect(collapseButton.querySelector('svg')).toHaveClass('rotate-90');

  expect(screen.getByRole('tab', { name: /Properties/ })).toBeInTheDocument();
  const jsonTab = screen.getByRole('tab', { name: 'JSON' });
  expect(jsonTab).toBeInTheDocument();

  const propertiesPanel = screen.getByRole('tabpanel');
  expect(within(propertiesPanel).getByText('os')).toBeInTheDocument();
  expect(within(propertiesPanel).getByText('android')).toBeInTheDocument();
  expect(within(propertiesPanel).getByText('plan')).toBeInTheDocument();
  expect(within(propertiesPanel).getByText('premium')).toBeInTheDocument();
  expect(within(propertiesPanel).getByText('boolean')).toBeInTheDocument();

  // Switch to JSON tab
  await user.click(jsonTab);
  const jsonPanel = screen.getByRole('tabpanel');
  expect(jsonPanel).toHaveTextContent('"plan": "premium"');

  // Expand second row with empty properties
  await user.click(screen.getByRole('button', { name: 'Expand' }));
  expect(screen.getByText('No Data')).toBeInTheDocument();
});

test('distinguishes empty results from query failures', () => {
  usersQuery.mockReturnValue({
    data: { total: 0, totalPages: 0, identifiedTotal: 0, items: [] },
  });
  const { rerender } = render(<ApplicationUsers applicationId="app" />);
  expect(screen.getByText(/No identified users yet/)).toBeInTheDocument();
  usersQuery.mockReturnValue({
    data: { total: 0, totalPages: 0, identifiedTotal: 20, items: [] },
  });
  rerender(<ApplicationUsers applicationId="app" />);
  expect(screen.getByText('No users match this filter.')).toBeInTheDocument();
  usersQuery.mockReturnValue({ isError: true });
  fieldsQuery.mockReturnValue({ isError: true });
  rerender(<ApplicationUsers applicationId="app" />);
  expect(screen.getAllByRole('alert')).toHaveLength(2);
  expect(screen.queryByText('Matching users')).not.toBeInTheDocument();
  expect(screen.queryByText('Identified users')).not.toBeInTheDocument();
});

test('returns to a valid page when the current membership shrinks', () => {
  const { rerender } = render(<ApplicationUsers applicationId="app" />);
  fireEvent.click(screen.getByRole('link', { name: 'Go to next page' }));
  expect(usersQuery).toHaveBeenLastCalledWith(
    expect.objectContaining({ page: 2 })
  );
  usersQuery.mockReturnValue({
    data: { total: 1, totalPages: 1, identifiedTotal: 200, items: [] },
  });
  rerender(<ApplicationUsers applicationId="app" />);
  expect(usersQuery).toHaveBeenLastCalledWith(
    expect.objectContaining({ page: 1 })
  );
});

test('uses the server page limit without reducing the matching user count', () => {
  usersQuery.mockReturnValue({
    data: {
      total: 20_000_001,
      totalPages: 1_000_000,
      identifiedTotal: 20_000_001,
      items: [],
    },
  });
  render(<ApplicationUsers applicationId="app" />);
  expect(
    screen.queryByRole('link', { name: '1000001' })
  ).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('link', { name: '1000000' }));
  expect(usersQuery).toHaveBeenLastCalledWith(
    expect.objectContaining({ page: 1_000_000 })
  );
  expect(screen.getByRole('link', { name: 'Go to next page' })).toHaveAttribute(
    'aria-disabled',
    'true'
  );
  expect(screen.queryByText('Matching users')).not.toBeInTheDocument();
  expect(screen.getAllByText((20_000_001).toLocaleString())).toHaveLength(1);
  expect(screen.getByText(/Counts include all matches/)).toBeInTheDocument();
  fireEvent.click(screen.getByRole('link', { name: '1' }));
  expect(usersQuery).toHaveBeenLastCalledWith(
    expect.objectContaining({ page: 1 })
  );
  selectIdentifyField('joinedGroup', 'option');
  fireEvent.click(screen.getByRole('button', { name: 'Apply filter' }));
  expect(screen.getByText('Matching users')).toBeInTheDocument();
  expect(screen.getAllByText((20_000_001).toLocaleString())).toHaveLength(2);
});
