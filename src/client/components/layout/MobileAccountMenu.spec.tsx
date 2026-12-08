import React from 'react';
import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MobileLayout } from './MobileLayout';
import { UserConfig } from './UserConfig';

const state = vi.hoisted(() => ({
  pathname: '/website',
  href: '/website',
  navigate: vi.fn(),
  switchWorkspace: vi.fn().mockResolvedValue(undefined),
  createWorkspace: vi.fn().mockResolvedValue(undefined),
  setLanguage: vi.fn(),
  updateColorScheme: vi.fn(),
  colorScheme: 'system' as 'system' | 'dark' | 'light',
  language: 'en',
  workspaces: Array.from({ length: 12 }, (_, index) => ({
    workspace: {
      id: `workspace-${index + 1}`,
      name: `Workspace ${index + 1}`,
    },
  })),
}));

vi.mock('@i18next-toolkit/react', () => ({
  t: (key: string) => key,
  setLanguage: (...args: unknown[]) => state.setLanguage(...args),
  useTranslation: () => ({
    t: (key: string) => key,
    i18n: { language: state.language },
  }),
}));

vi.mock('@tanstack/react-router', () => ({
  useNavigate: () => state.navigate,
  useRouterState: ({ select }: { select: (value: unknown) => unknown }) =>
    select({ location: { pathname: state.pathname, href: state.href } }),
  Outlet: () => <div>Outlet content</div>,
  Link: React.forwardRef<
    HTMLAnchorElement,
    React.AnchorHTMLAttributes<HTMLAnchorElement> & { to: string }
  >(({ to, onClick, ...props }, ref) => (
    <a
      ref={ref}
      href={to}
      {...props}
      onClick={(event) => {
        event.preventDefault();
        onClick?.(event);
      }}
    />
  )),
}));

vi.mock('@/store/user', () => ({
  useCurrentWorkspaceId: () => 'workspace-1',
  useCurrentWorkspace: () => state.workspaces[0].workspace,
  useUserInfo: () => ({
    id: 'user-1',
    username: 'alex',
    nickname: 'Alex Rivera',
    avatar: '',
    workspaces: state.workspaces,
  }),
  setUserInfo: vi.fn(),
  changeUserCurrentWorkspace: vi.fn(),
}));

vi.mock('@/store/settings', () => ({
  useSettingsStore: (select: (value: unknown) => unknown) =>
    select({
      colorScheme: state.colorScheme,
      alphaMode: false,
      rememberedResources: {},
    }),
  updateColorScheme: (...args: unknown[]) => state.updateColorScheme(...args),
  rememberResource: vi.fn(),
  forgetResource: vi.fn(),
}));

vi.mock('@/hooks/useConfig', () => ({
  useGlobalConfig: () => ({
    alphaMode: false,
    enableFunctionWorker: false,
    enableBilling: false,
  }),
}));

vi.mock('@/utils/env', () => ({
  isDev: false,
  version: '1.0.0',
}));

vi.mock('@/utils/tracker', () => ({
  recordEvent: vi.fn(),
}));

vi.mock('@/api/socketio', () => ({
  useSocketConnected: () => true,
}));

vi.mock('@/api/trpc', () => ({
  trpc: {
    workspace: {
      getServiceCount: { useQuery: () => ({ data: undefined }) },
      switch: {
        useMutation: () => ({
          isPending: false,
          mutateAsync: state.switchWorkspace,
        }),
      },
      create: {
        useMutation: () => ({
          isPending: false,
          mutateAsync: state.createWorkspace,
        }),
      },
    },
  },
}));

vi.mock('@/components/CommandPanel', () => ({
  CommandPanel: () => null,
}));

vi.mock('@/components/FreeTierTip', () => ({
  FreeTierTip: () => null,
}));

vi.mock('../workspace/WorkspacePauseTip', () => ({
  WorkspacePauseTip: () => null,
}));

vi.mock('../ai/AIPanel', () => ({
  AIPanel: () => null,
}));

function makeScrollable(
  element: HTMLElement,
  {
    scrollHeight = 600,
    clientHeight = 220,
    scrollTop = 0,
  }: { scrollHeight?: number; clientHeight?: number; scrollTop?: number } = {}
) {
  element.style.overflowY = 'auto';
  Object.defineProperty(element, 'scrollHeight', {
    value: scrollHeight,
    configurable: true,
  });
  Object.defineProperty(element, 'clientHeight', {
    value: clientHeight,
    configurable: true,
  });
  Object.defineProperty(element, 'scrollTop', {
    value: scrollTop,
    writable: true,
    configurable: true,
  });
}

function dispatchWheel(target: Element, deltaY: number) {
  const event = new WheelEvent('wheel', {
    bubbles: true,
    cancelable: true,
    deltaY,
    deltaX: 0,
  });
  target.dispatchEvent(event);
  return event;
}

function createTouchEvent(type: 'touchstart' | 'touchmove', y: number) {
  const event = new Event(type, { bubbles: true, cancelable: true });
  const touchPoint = { clientX: 120, clientY: y };
  Object.defineProperty(event, 'touches', { value: [touchPoint] });
  Object.defineProperty(event, 'changedTouches', { value: [touchPoint] });
  return event;
}

function dispatchTouchScroll(target: Element, startY: number, endY: number) {
  target.dispatchEvent(createTouchEvent('touchstart', startY));
  const moveEvent = createTouchEvent('touchmove', endY);
  target.dispatchEvent(moveEvent);
  return moveEvent;
}

function dispatchPointerDown(target: Element) {
  fireEvent(
    target,
    new MouseEvent('pointerdown', {
      bubbles: true,
      cancelable: true,
      button: 0,
      ctrlKey: false,
    })
  );
}

function openAccountMenu() {
  const trigger = screen.getByRole('button', {
    name: 'Workspace and account menu',
  });
  fireEvent.keyDown(trigger, { key: 'Enter' });
  return screen.findByRole('menu');
}

async function openMobileAccountMenu() {
  fireEvent.click(screen.getByRole('button', { name: 'Open navigation' }));
  const sheet = await screen.findByRole('dialog', { name: 'Navigation' });
  const menu = await openAccountMenu();
  return { sheet, menu };
}

beforeEach(() => {
  state.pathname = '/website';
  state.href = '/website';
  state.colorScheme = 'system';
  state.language = 'en';
  state.navigate.mockReset();
  state.switchWorkspace.mockClear();
  state.createWorkspace.mockClear();
  state.setLanguage.mockClear();
  state.updateColorScheme.mockClear();
  document.body.style.pointerEvents = '';
});

afterEach(() => {
  document.body.style.pointerEvents = '';
});

describe('MobileLayout account dropdown menu', () => {
  it('allows wheel and touch scrolling inside DropdownMenuContent while keeping background scroll locked', async () => {
    render(
      <MobileLayout>
        <div data-testid="page-body">Main page</div>
      </MobileLayout>
    );

    const { sheet, menu } = await openMobileAccountMenu();

    expect(sheet.contains(menu)).toBe(true);
    expect(menu).toHaveClass('overflow-y-auto');

    const pageBody = screen.getByTestId('page-body');
    makeScrollable(pageBody.parentElement as HTMLElement);
    expect(dispatchWheel(pageBody, 60).defaultPrevented).toBe(true);
    expect(dispatchTouchScroll(pageBody, 240, 160).defaultPrevented).toBe(true);

    makeScrollable(menu, { scrollHeight: 600, clientHeight: 220, scrollTop: 0 });
    const settingsItem = within(menu).getByRole('menuitem', {
      name: 'Settings',
    });

    expect(dispatchWheel(settingsItem, 60).defaultPrevented).toBe(false);
    expect(dispatchTouchScroll(settingsItem, 240, 160).defaultPrevented).toBe(
      false
    );

    // Overscroll past the bottom boundary stays contained, while scrolling back up is allowed.
    menu.scrollTop = 380;
    expect(dispatchWheel(settingsItem, 60).defaultPrevented).toBe(true);
    expect(dispatchWheel(settingsItem, -60).defaultPrevented).toBe(false);
  });

  it.each([
    {
      label: 'Switch workspace',
      triggerName: /Workspace 1.*Switch workspace/,
      itemRole: 'menuitemradio' as const,
      itemName: 'Workspace 12',
    },
    {
      label: 'Language',
      triggerName: /Language/,
      itemRole: 'menuitemradio' as const,
      itemName: 'Español',
    },
    {
      label: 'Theme',
      triggerName: /Theme/,
      itemRole: 'menuitemradio' as const,
      itemName: 'Dark',
    },
    {
      label: 'Community',
      triggerName: /Community/,
      itemRole: 'menuitem' as const,
      itemName: 'Join Discord',
    },
  ])(
    'portals the $label submenu inside SheetContent and allows wheel and touch scrolling',
    async ({ triggerName, itemRole, itemName }) => {
      render(
        <MobileLayout>
          <div>Main page</div>
        </MobileLayout>
      );

      const { sheet, menu } = await openMobileAccountMenu();
      const subTrigger = within(menu).getByRole('menuitem', {
        name: triggerName,
      });
      fireEvent.click(subTrigger);

      const subItem = await screen.findByRole(itemRole, { name: itemName });
      const subMenu = subItem.closest('[role="menu"]') as HTMLElement;

      expect(subMenu).not.toBeNull();
      expect(subMenu).not.toBe(menu);
      expect(sheet.contains(subMenu)).toBe(true);
      expect(subMenu).toHaveClass('overflow-y-auto');

      makeScrollable(subMenu, {
        scrollHeight: 520,
        clientHeight: 200,
        scrollTop: 0,
      });

      expect(dispatchWheel(subItem, 50).defaultPrevented).toBe(false);
      expect(dispatchTouchScroll(subItem, 240, 170).defaultPrevented).toBe(
        false
      );
    }
  );

  it.each([
    { itemName: 'Settings', targetPath: '/settings' },
    { itemName: /Alex Rivera.*Profile/, targetPath: '/settings/profile' },
    { itemName: 'Api Keys', targetPath: '/settings/apiKey' },
    { itemName: 'Notifications', targetPath: '/settings/notifications' },
  ])(
    'closes the mobile sheet cleanly without leaving a body pointer-events lock after clicking $targetPath',
    async ({ itemName, targetPath }) => {
      render(
        <MobileLayout>
          <div>Main page</div>
        </MobileLayout>
      );

      const { menu } = await openMobileAccountMenu();
      expect(document.body.style.pointerEvents).toBe('none');

      fireEvent.click(within(menu).getByRole('menuitem', { name: itemName }));

      expect(state.navigate).toHaveBeenCalledWith({ to: targetPath });
      await waitFor(() => {
        expect(screen.queryByRole('menu')).not.toBeInTheDocument();
        expect(
          screen.queryByRole('dialog', { name: 'Navigation' })
        ).not.toBeInTheDocument();
      });
      expect(document.body.style.pointerEvents).toBe('');

      // Reopening the sheet still portals the account menu inside the new SheetContent.
      const { sheet: reopenedSheet, menu: reopenedMenu } =
        await openMobileAccountMenu();
      expect(reopenedSheet.contains(reopenedMenu)).toBe(true);
    }
  );

  it('opens and closes CreateWorkspaceDialog cleanly from the mobile account menu', async () => {
    render(
      <div className="App">
        <MobileLayout>
          <div>Main page</div>
        </MobileLayout>
      </div>
    );

    const { sheet, menu } = await openMobileAccountMenu();
    fireEvent.click(
      within(menu).getByRole('menuitem', { name: 'Create Workspace' })
    );

    const createDialog = await screen.findByRole('dialog', {
      name: 'Create Workspace',
    });
    expect(sheet.contains(createDialog)).toBe(false);

    fireEvent.click(within(createDialog).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => {
      expect(
        screen.queryByRole('dialog', { name: 'Create Workspace' })
      ).not.toBeInTheDocument();
    });
    expect(
      screen.getByRole('dialog', { name: 'Navigation' })
    ).toBeInTheDocument();

    fireEvent.click(
      within(sheet).getByRole('button', { name: 'Close' })
    );
    await waitFor(() => {
      expect(
        screen.queryByRole('dialog', { name: 'Navigation' })
      ).not.toBeInTheDocument();
    });
    expect(document.body.style.pointerEvents).toBe('');
  });

  it('keeps desktop UserConfig menus portaled outside the sidebar when no portal container is provided', async () => {
    render(
      <aside data-testid="desktop-sidebar">
        <UserConfig isCollapsed={false} />
      </aside>
    );

    const sidebar = screen.getByTestId('desktop-sidebar');
    const menu = await openAccountMenu();
    expect(sidebar.contains(menu)).toBe(false);

    fireEvent.click(
      within(menu).getByRole('menuitem', {
        name: /Workspace 1.*Switch workspace/,
      })
    );
    const workspaceItem = await screen.findByRole('menuitemradio', {
      name: 'Workspace 12',
    });
    const subMenu = workspaceItem.closest('[role="menu"]') as HTMLElement;
    expect(sidebar.contains(subMenu)).toBe(false);
  });

  it('preserves keyboard focus rings and restores focus on keyboard close without focusing the trigger after pointer selection', async () => {
    render(
      <div className="App">
        <div data-testid="outside-area">Outside</div>
        <UserConfig isCollapsed={false} />
      </div>
    );

    const trigger = screen.getByRole('button', {
      name: 'Workspace and account menu',
    });

    expect(trigger).toHaveClass('focus-visible:ring-1');
    expect(trigger).not.toHaveClass('focus-visible:ring-0');

    // Pointer open + pointer select in main menu: do not leave focus on trigger.
    dispatchPointerDown(trigger);
    const pointerMenu = await screen.findByRole('menu');
    const settingsItem = within(pointerMenu).getByRole('menuitem', {
      name: 'Settings',
    });
    dispatchPointerDown(settingsItem);
    fireEvent.click(settingsItem, { detail: 1 });

    await waitFor(() => {
      expect(screen.queryByRole('menu')).not.toBeInTheDocument();
    });
    expect(trigger).not.toHaveFocus();

    // Pointer select inside a portaled submenu also avoids focusing the trigger.
    fireEvent.keyDown(trigger, { key: 'Enter' });
    const keyboardMenu = await screen.findByRole('menu');
    fireEvent.click(
      within(keyboardMenu).getByRole('menuitem', { name: /Theme/ })
    );
    const darkItem = await screen.findByRole('menuitemradio', { name: 'Dark' });
    dispatchPointerDown(darkItem);
    fireEvent.click(darkItem, { detail: 1 });

    await waitFor(() => {
      expect(screen.queryByRole('menu')).not.toBeInTheDocument();
    });
    expect(trigger).not.toHaveFocus();

    // Dismissing via an outside pointer click does not break subsequent keyboard focus return.
    dispatchPointerDown(trigger);
    await screen.findByRole('menu');
    dispatchPointerDown(screen.getByTestId('outside-area'));
    await waitFor(() => {
      expect(screen.queryByRole('menu')).not.toBeInTheDocument();
    });
    expect(trigger).not.toHaveFocus();

    // Keyboard dismiss with Escape restores focus to the trigger.
    fireEvent.keyDown(trigger, { key: 'Enter' });
    const escapeMenu = await screen.findByRole('menu');
    fireEvent.keyDown(escapeMenu, { key: 'Escape' });

    await waitFor(() => {
      expect(screen.queryByRole('menu')).not.toBeInTheDocument();
    });
    expect(trigger).toHaveFocus();
  });

  it('restores trigger focus when CreateWorkspaceDialog closes via keyboard but not pointer click', async () => {
    render(
      <div className="App">
        <UserConfig isCollapsed={false} />
      </div>
    );

    const trigger = screen.getByRole('button', {
      name: 'Workspace and account menu',
    });

    // Pointer close on Cancel does not focus the sidebar trigger.
    dispatchPointerDown(trigger);
    const pointerMenu = await screen.findByRole('menu');
    const createMenuItem = within(pointerMenu).getByRole('menuitem', {
      name: 'Create Workspace',
    });
    dispatchPointerDown(createMenuItem);
    fireEvent.click(createMenuItem, { detail: 1 });

    const pointerDialog = await screen.findByRole('dialog', {
      name: 'Create Workspace',
    });
    const cancelButton = within(pointerDialog).getByRole('button', {
      name: 'Cancel',
    });
    dispatchPointerDown(cancelButton);
    fireEvent.click(cancelButton, { detail: 1 });

    await waitFor(() => {
      expect(
        screen.queryByRole('dialog', { name: 'Create Workspace' })
      ).not.toBeInTheDocument();
    });
    expect(trigger).not.toHaveFocus();

    // Keyboard Escape returns focus to the sidebar trigger.
    fireEvent.keyDown(trigger, { key: 'Enter' });
    const keyboardMenu = await screen.findByRole('menu');
    fireEvent.click(
      within(keyboardMenu).getByRole('menuitem', { name: 'Create Workspace' })
    );

    const keyboardDialog = await screen.findByRole('dialog', {
      name: 'Create Workspace',
    });
    fireEvent.keyDown(keyboardDialog, { key: 'Escape' });

    await waitFor(() => {
      expect(
        screen.queryByRole('dialog', { name: 'Create Workspace' })
      ).not.toBeInTheDocument();
    });
    expect(trigger).toHaveFocus();
  });

  it('skips returning focus to the mobile navigation trigger after pointer navigation but restores it on Escape', async () => {
    render(
      <MobileLayout>
        <div>Main page</div>
      </MobileLayout>
    );

    const navTrigger = screen.getByRole('button', { name: 'Open navigation' });

    // Pointer open + pointer navigation closes the sheet without focusing Open navigation.
    dispatchPointerDown(navTrigger);
    fireEvent.click(navTrigger, { detail: 1 });
    const pointerSheet = await screen.findByRole('dialog', {
      name: 'Navigation',
    });
    const accountTrigger = within(pointerSheet).getByRole('button', {
      name: 'Workspace and account menu',
    });
    dispatchPointerDown(accountTrigger);
    const pointerMenu = await screen.findByRole('menu');
    const settingsItem = within(pointerMenu).getByRole('menuitem', {
      name: 'Settings',
    });
    dispatchPointerDown(settingsItem);
    fireEvent.click(settingsItem, { detail: 1 });

    await waitFor(() => {
      expect(
        screen.queryByRole('dialog', { name: 'Navigation' })
      ).not.toBeInTheDocument();
    });
    expect(navTrigger).not.toHaveFocus();

    // Keyboard open + Escape restores focus to Open navigation.
    fireEvent.keyDown(navTrigger, { key: 'Enter' });
    fireEvent.click(navTrigger);
    const keyboardSheet = await screen.findByRole('dialog', {
      name: 'Navigation',
    });
    fireEvent.keyDown(keyboardSheet, { key: 'Escape' });

    await waitFor(() => {
      expect(
        screen.queryByRole('dialog', { name: 'Navigation' })
      ).not.toBeInTheDocument();
    });
    expect(navTrigger).toHaveFocus();
  });
});
