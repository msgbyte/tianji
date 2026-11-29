import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Link,
  RouterProvider,
} from '@tanstack/react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { globalEventBus } from '@/utils/event';
import { CommonList, CommonListItem } from './CommonList';

vi.mock('@i18next-toolkit/react', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

afterEach(() => {
  window.getSelection()?.removeAllRanges();
  vi.restoreAllMocks();
});

async function renderList(item: Partial<CommonListItem> = {}) {
  const selected = vi.spyOn(globalEventBus, 'emit');
  const rootRoute = createRootRoute();
  const router = createRouter({
    routeTree: rootRoute.addChildren([
      createRoute({
        getParentRoute: () => rootRoute,
        path: '/feed',
        component: () => (
          <CommonList
            variant="table"
            numberLabel="Events"
            items={[
              {
                id: 'channel',
                title: 'New Channel',
                number: 42,
                href: '/feed/channel',
                ...item,
              },
            ]}
          />
        ),
      }),
      ...['/feed/channel', '/settings'].map((path) =>
        createRoute({
          getParentRoute: () => rootRoute,
          path,
          component: () => <h1>{path}</h1>,
        })
      ),
    ]),
    history: createMemoryHistory({ initialEntries: ['/feed'] }),
  });
  render(<RouterProvider router={router} />);
  const link = await screen.findByRole('link', { name: 'New Channel' });
  return { router, selected, link, row: link.closest('tr')! };
}

describe('CommonList table navigation', () => {
  it.each(['row', 'name cell', 'metric cell', 'name link'])(
    'opens the resource once when clicking the %s',
    async (target) => {
      const { row, link, selected } = await renderList();
      expect(link).toHaveAttribute('href', '/feed/channel');
      fireEvent.click(
        target === 'row'
          ? row
          : target === 'name cell'
            ? link.closest('td')!
            : target === 'metric cell'
              ? screen.getByRole('cell', { name: '42' })
              : link
      );
      expect(
        await screen.findByRole('heading', { name: '/feed/channel' })
      ).toBeInTheDocument();
      expect(selected).toHaveBeenCalledExactlyOnceWith('commonListSelected');
    }
  );

  it('keeps the name link accessible by keyboard', async () => {
    const user = userEvent.setup();
    const { link, selected } = await renderList();
    await user.tab();
    expect(link).toHaveFocus();
    await user.keyboard('{Enter}');
    expect(
      await screen.findByRole('heading', { name: '/feed/channel' })
    ).toBeInTheDocument();
    expect(selected).toHaveBeenCalledExactlyOnceWith('commonListSelected');
  });

  it('lets inline controls and links handle their own clicks', async () => {
    const edit = vi.fn();
    const { router, selected } = await renderList({
      tags: [
        <button key="edit" onClick={edit}>
          <span>Edit channel</span>
        </button>,
      ],
      content: (
        <>
          <label>
            <input type="checkbox" /> Select channel
          </label>
          <Link to="/settings">Related resource</Link>
          <span onClick={(event) => event.preventDefault()}>Cancel click</span>
        </>
      ),
    });
    fireEvent.click(screen.getByText('Edit channel'));
    expect(edit).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByText('Select channel'));
    expect(screen.getByRole('checkbox')).toBeChecked();
    fireEvent.click(screen.getByText('Cancel click'));
    expect(router.state.location.pathname).toBe('/feed');
    expect(selected).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('link', { name: 'Related resource' }));
    expect(
      await screen.findByRole('heading', { name: '/settings' })
    ).toBeInTheDocument();
    expect(selected).not.toHaveBeenCalled();
  });

  it.each([
    { ctrlKey: true },
    { metaKey: true },
    { shiftKey: true },
    { altKey: true },
    { button: 1 },
    { button: 2 },
  ])('does not navigate for a modified row click: %j', async (modifiers) => {
    const { row, router, selected } = await renderList();
    fireEvent.click(row, modifiers);
    expect(router.state.location.pathname).toBe('/feed');
    expect(selected).not.toHaveBeenCalled();
  });

  it('allows selecting cell text without navigating', async () => {
    const { row, router, selected } = await renderList();
    const range = document.createRange();
    range.selectNodeContents(screen.getByRole('cell', { name: '42' }));
    window.getSelection()?.addRange(range);
    fireEvent.click(row);
    expect(router.state.location.pathname).toBe('/feed');
    expect(selected).not.toHaveBeenCalled();

    window.getSelection()?.removeAllRanges();
    fireEvent.click(row);
    expect(
      await screen.findByRole('heading', { name: '/feed/channel' })
    ).toBeInTheDocument();
  });
});
