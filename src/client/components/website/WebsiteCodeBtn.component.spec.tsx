import React from 'react';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, test, vi } from 'vitest';
import copy from 'copy-to-clipboard';
import { WebsiteCodeBtn } from './WebsiteCodeBtn';

const config = vi.hoisted(() => ({
  customTrackerScriptName: undefined as string | undefined,
}));

vi.mock('@/hooks/useConfig', () => ({
  useGlobalConfig: () => config,
}));

vi.mock('@i18next-toolkit/react', () => {
  const t = (key: string) => key;
  return { t, useTranslation: () => ({ t }) };
});

vi.mock('copy-to-clipboard', () => ({ default: vi.fn(() => true) }));

describe('WebsiteCodeBtn', () => {
  test.each([
    { configuredName: undefined, scriptName: 'tracker.js' },
    { configuredName: 'analytics.js', scriptName: 'analytics.js' },
  ])(
    'copies the selected usage content with $scriptName',
    async ({ configuredName, scriptName }) => {
      config.customTrackerScriptName = configuredName;
      vi.mocked(copy).mockClear();
      const user = userEvent.setup();
      const script = `<script async defer src="http://localhost:3000/${scriptName}" data-website-id="website_123"></script>`;

      render(<WebsiteCodeBtn websiteId="website_123" />);
      await user.click(screen.getByRole('button', { name: 'Usage' }));

      expect(screen.getByRole('tab', { name: 'Agent' })).toHaveAttribute(
        'aria-selected',
        'true'
      );
      const promptPanel = screen.getByRole('tabpanel', { name: 'Agent' });
      await user.click(
        within(promptPanel).getByRole('button', { name: 'Copy' })
      );
      expect(copy).toHaveBeenLastCalledWith(expect.stringContaining(script));
      expect(vi.mocked(copy).mock.lastCall?.[0]).not.toBe(script);

      await user.click(screen.getByRole('tab', { name: 'Code' }));
      const codePanel = screen.getByRole('tabpanel', { name: 'Code' });
      expect(codePanel).toHaveTextContent(script);
      await user.click(within(codePanel).getByRole('button', { name: 'Copy' }));
      expect(copy).toHaveBeenLastCalledWith(script);
      expect(copy).toHaveBeenCalledTimes(2);
    }
  );
});
