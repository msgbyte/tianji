import React from 'react';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, test, vi } from 'vitest';
import { TooltipProvider } from '@/components/ui/tooltip';
import { WebsiteActionsMenu } from './WebsiteActionsMenu';

vi.mock('@i18next-toolkit/react', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

describe('WebsiteActionsMenu', () => {
  test('groups daily stats, retention, Lighthouse, sharing, and settings under More', async () => {
    const user = userEvent.setup();
    const onRetention = vi.fn();
    const onDailyStats = vi.fn();
    const onLighthouse = vi.fn();
    const onShare = vi.fn();
    const onSettings = vi.fn();

    render(
      <WebsiteActionsMenu
        onDailyStats={onDailyStats}
        onRetention={onRetention}
        onLighthouse={onLighthouse}
        onShare={onShare}
        onSettings={onSettings}
      />
    );

    await user.click(screen.getByRole('button', { name: 'More' }));
    await user.click(
      screen.getByRole('menuitem', { name: 'Visitor retention' })
    );
    expect(onRetention).toHaveBeenCalledOnce();

    await user.click(screen.getByRole('button', { name: 'More' }));
    await user.click(screen.getByRole('menuitem', { name: 'DNU / DAU' }));
    expect(onDailyStats).toHaveBeenCalledOnce();

    await user.click(screen.getByRole('button', { name: 'More' }));
    await user.click(
      screen.getByRole('menuitem', { name: 'Website Lighthouse Reports' })
    );
    expect(onLighthouse).toHaveBeenCalledOnce();

    await user.click(screen.getByRole('button', { name: 'More' }));
    await user.click(screen.getByRole('menuitem', { name: 'Share' }));
    expect(onShare).toHaveBeenCalledOnce();

    await user.click(screen.getByRole('button', { name: 'More' }));
    await user.click(screen.getByRole('menuitem', { name: 'Website settings' }));
    expect(onSettings).toHaveBeenCalledOnce();
  });

  test('hides unavailable settings and explains why sharing is disabled', async () => {
    const user = userEvent.setup();

    render(
      <TooltipProvider>
        <WebsiteActionsMenu
          onDailyStats={vi.fn()}
          onRetention={vi.fn()}
          onLighthouse={vi.fn()}
        />
      </TooltipProvider>
    );

    await user.click(screen.getByRole('button', { name: 'More' }));
    expect(
      screen.queryByRole('menuitem', { name: 'Website settings' })
    ).not.toBeInTheDocument();
    const shareItem = screen.getByRole('menuitem', { name: 'Share' });
    expect(shareItem).toHaveAttribute('data-disabled');

    await user.hover(shareItem.parentElement!);
    expect(await screen.findByRole('tooltip')).toHaveTextContent(
      'Public share is disabled for this website'
    );
  });
});
