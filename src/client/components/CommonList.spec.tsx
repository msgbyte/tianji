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

async function renderCommonList(
  props: Partial<React.ComponentProps<typeof CommonList>> = {}
) {
  const rootRoute = createRootRoute();
  const router = createRouter({
    routeTree: rootRoute.addChildren([
      createRoute({
        getParentRoute: () => rootRoute,
        path: '/feed',
        component: () => (
          <CommonList
            items={[
              {
                id: 'channel-1',
                title: 'New Channel',
                number: 42,
                href: '/feed/channel-1',
              },
              {
                id: 'channel-2',
                title: 'Alerts Channel',
                number: 7,
                href: '/feed/channel-2',
              },
            ]}
            {...props}
          />
        ),
      }),
    ]),
    history: createMemoryHistory({ initialEntries: ['/feed'] }),
  });
  const view = render(<RouterProvider router={router} />);
  await router.load();
  return view;
}

describe('CommonList scroll layout', () => {
  it('places beforeContent, search bar, and table inside the single scroll container in table mode', async () => {
    const { container } = await renderCommonList({
      variant: 'table',
      hasSearch: true,
      beforeContent: <div data-testid="table-before-content">Summary</div>,
    });

    const listRoot = container.querySelector('.common-list')!;
    const scrollArea = container.querySelector('.common-list-scroll')!;
    expect(listRoot).toBeInTheDocument();
    expect(scrollArea).toBeInTheDocument();
    expect(Array.from(listRoot.children)).toEqual([scrollArea]);

    const beforeContent = screen.getByTestId('table-before-content');
    const sectionHeading = screen.getByRole('heading', {
      name: /All resources/,
    });
    const searchInput = screen.getByRole('textbox', {
      name: 'Search resources',
    });
    const table = screen.getByRole('table');

    expect(
      screen.queryByRole('heading', {
        name: 'Select a resource to get started',
      })
    ).not.toBeInTheDocument();
    expect(scrollArea.contains(beforeContent)).toBe(true);
    expect(scrollArea.contains(sectionHeading)).toBe(true);
    expect(scrollArea.contains(searchInput)).toBe(true);
    expect(scrollArea.contains(table)).toBe(true);

    fireEvent.change(searchInput, { target: { value: 'Alerts' } });
    expect(
      screen.getByRole('link', { name: 'Alerts Channel' })
    ).toBeInTheDocument();
    expect(
      screen.queryByRole('link', { name: 'New Channel' })
    ).not.toBeInTheDocument();
  });

  it('keeps beforeContent and empty-collection guidance inside the scroll container when table has no items', async () => {
    const onCreate = vi.fn();
    const { container } = await renderCommonList({
      variant: 'table',
      hasSearch: true,
      items: [],
      beforeContent: <div data-testid="table-before-content">Summary</div>,
      emptyDescription: 'Create a channel to begin.',
      onCreate,
    });

    const listRoot = container.querySelector('.common-list')!;
    const scrollArea = container.querySelector('.common-list-scroll')!;
    expect(Array.from(listRoot.children)).toEqual([scrollArea]);
    expect(
      scrollArea.contains(screen.getByTestId('table-before-content'))
    ).toBe(true);
    expect(
      scrollArea.contains(
        screen.getByRole('heading', { name: 'No resources yet' })
      )
    ).toBe(true);

    fireEvent.click(
      screen.getByRole('button', { name: 'Create your first resource' })
    );
    expect(onCreate).toHaveBeenCalledOnce();
  });

  it('keeps the search bar pinned outside the scroll container in list mode', async () => {
    const { container } = await renderCommonList({
      variant: 'list',
      hasSearch: true,
    });

    const listRoot = container.querySelector('.common-list')!;
    const scrollArea = container.querySelector('.common-list-scroll')!;
    const searchInput = screen.getByRole('textbox', {
      name: 'Search resources',
    });
    const itemButton = screen.getByRole('button', { name: /New Channel/ });

    expect(listRoot.contains(searchInput)).toBe(true);
    expect(scrollArea.contains(searchInput)).toBe(false);
    expect(searchInput.closest('.shrink-0')?.nextElementSibling).toBe(
      scrollArea
    );
    expect(scrollArea.contains(itemButton)).toBe(true);

    fireEvent.change(searchInput, { target: { value: 'Alerts' } });
    expect(
      screen.getByRole('button', { name: /Alerts Channel/ })
    ).toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: /New Channel/ })
    ).not.toBeInTheDocument();
  });

  it('supports a custom tagsLabel header and searches text inside React element tags', async () => {
    await renderCommonList({
      variant: 'table',
      hasSearch: true,
      tagsLabel: 'Status',
      items: [
        {
          id: 'worker-1',
          title: 'Webhook Handler',
          href: '/feed/worker-1',
          tags: [
            <span key="active">Active</span>,
            <span key="visibility">Public</span>,
          ],
        },
        {
          id: 'worker-2',
          title: 'Cron Cleanup',
          href: '/feed/worker-2',
          tags: [
            <span key="active">Inactive</span>,
            <span key="visibility">Private</span>,
          ],
        },
      ],
    });

    expect(
      screen.getByRole('columnheader', { name: 'Status' })
    ).toBeInTheDocument();

    const searchInput = screen.getByRole('textbox', {
      name: 'Search resources',
    });
    fireEvent.change(searchInput, { target: { value: 'Public' } });

    expect(
      screen.getByRole('link', { name: 'Webhook Handler' })
    ).toBeInTheDocument();
    expect(
      screen.queryByRole('link', { name: 'Cron Cleanup' })
    ).not.toBeInTheDocument();
  });
});
