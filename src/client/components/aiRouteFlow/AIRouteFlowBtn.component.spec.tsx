import React from 'react';
import { render, screen, within } from '@testing-library/react';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { AIRouteFlowBtn } from './AIRouteFlowBtn';
import { useSettingsStore } from '@/store/settings';

vi.mock('@i18next-toolkit/react', () => ({
  useTranslation: () => ({ t: (text: string) => text }),
}));

describe('AIRouteFlowBtn alphaMode gating', () => {
  beforeEach(() => {
    useSettingsStore.setState({ alphaMode: false });
  });

  test('renders nothing when alphaMode is false', () => {
    const { container } = render(<AIRouteFlowBtn />);
    expect(container.firstChild).toBeNull();
  });

  test('renders standalone /ai/flow Alpha link when alphaMode is true', () => {
    useSettingsStore.setState({ alphaMode: true });

    render(<AIRouteFlowBtn />);

    const link = screen.getByRole('link', { name: /Route Flow/i });
    expect(link).toHaveAttribute('href', '/ai/flow');
    expect(link).toHaveAttribute('target', '_blank');
    expect(link).toHaveAttribute('rel', 'noopener noreferrer');
    expect(within(link).getByText('Alpha')).toBeInTheDocument();
  });
});
