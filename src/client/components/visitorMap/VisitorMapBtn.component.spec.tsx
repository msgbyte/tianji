import React from 'react';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { WebsiteVisitorMapBtn } from '@/components/website/WebsiteVisitorMapBtn';
import { ApplicationVisitorMapBtn } from '@/components/application/ApplicationVisitorMapBtn';
import { useSettingsStore } from '@/store/settings';

vi.mock('@i18next-toolkit/react', () => ({
  t: (text: string) => text,
  useTranslation: () => ({ t: (text: string) => text }),
}));

vi.mock('@/components/website/WebsiteVisitorMap', () => ({
  WebsiteVisitorMap: ({ websiteId }: { websiteId: string }) => (
    <div data-testid="legacy-website-visitor-map">{websiteId}</div>
  ),
}));

describe('VisitorMapBtn alphaMode gating', () => {
  beforeEach(() => {
    useSettingsStore.setState({ alphaMode: false });
  });

  test('WebsiteVisitorMapBtn renders legacy Sheet trigger and opens legacy map when alphaMode is false', async () => {
    const user = userEvent.setup();

    render(<WebsiteVisitorMapBtn websiteId="web-1" />);

    const triggerButton = screen.getByRole('button', { name: 'Visitor Map' });
    expect(triggerButton).toBeInTheDocument();
    expect(screen.queryByRole('link')).toBeNull();
    expect(screen.queryByText('Alpha')).toBeNull();
    expect(screen.queryByTestId('legacy-website-visitor-map')).toBeNull();

    await user.click(triggerButton);

    expect(screen.getByRole('dialog')).toBeInTheDocument();
    expect(
      await screen.findByTestId('legacy-website-visitor-map')
    ).toHaveTextContent('web-1');
  });

  test('WebsiteVisitorMapBtn renders Alpha HUD link when alphaMode is true', () => {
    useSettingsStore.setState({ alphaMode: true });

    render(<WebsiteVisitorMapBtn websiteId="web-1" />);

    const link = screen.getByRole('link', { name: /Visitor Map/i });
    expect(link).toHaveAttribute('href', '/website/visitor-map/web-1');
    expect(link).toHaveAttribute('target', '_blank');
    expect(link).toHaveAttribute('rel', 'noopener noreferrer');
    expect(link).toHaveTextContent('Visitor Map');
    expect(within(link).getByText('Alpha')).toBeInTheDocument();
    expect(screen.queryByRole('button')).toBeNull();
  });

  test('ApplicationVisitorMapBtn renders nothing when alphaMode is false', () => {
    const { container } = render(
      <ApplicationVisitorMapBtn applicationId="app-1" />
    );

    expect(container.firstChild).toBeNull();
  });

  test('ApplicationVisitorMapBtn renders Alpha HUD link when alphaMode is true', () => {
    useSettingsStore.setState({ alphaMode: true });

    render(<ApplicationVisitorMapBtn applicationId="app-1" />);

    const link = screen.getByRole('link', { name: /Visitor Map/i });
    expect(link).toHaveAttribute('href', '/application/visitor-map/app-1');
    expect(link).toHaveAttribute('target', '_blank');
    expect(link).toHaveAttribute('rel', 'noopener noreferrer');
    expect(link).toHaveTextContent('Visitor Map');
    expect(within(link).getByText('Alpha')).toBeInTheDocument();
  });
});
