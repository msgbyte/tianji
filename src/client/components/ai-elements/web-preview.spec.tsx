import React from 'react';
import { render, screen } from '@testing-library/react';
import { describe, expect, test, vi } from 'vitest';
import {
  DEFAULT_WEB_PREVIEW_SANDBOX,
  WebPreview,
  WebPreviewBody,
} from './web-preview';

vi.mock('@i18next-toolkit/react', () => ({
  t: (s: string) => s,
}));

describe('WebPreviewBody', () => {
  test('isolates preview iframe without allow-same-origin by default', () => {
    render(
      <WebPreview>
        <WebPreviewBody srcDoc="<script>alert(1)</script><p>Preview</p>" />
      </WebPreview>
    );

    const iframe = screen.getByTitle('Preview');
    const sandbox = iframe.getAttribute('sandbox') ?? '';

    expect(sandbox).toBe(DEFAULT_WEB_PREVIEW_SANDBOX);
    expect(sandbox).toContain('allow-scripts');
    expect(sandbox).not.toContain('allow-same-origin');
    expect(iframe).toHaveAttribute('referrerpolicy', 'no-referrer');
  });

  test('strips allow-same-origin even if passed via sandbox prop', () => {
    render(
      <WebPreview>
        <WebPreviewBody
          srcDoc="<p>Preview</p>"
          sandbox="allow-scripts allow-same-origin allow-popups"
        />
      </WebPreview>
    );

    const iframe = screen.getByTitle('Preview');
    const sandbox = iframe.getAttribute('sandbox') ?? '';

    expect(sandbox).toBe('allow-scripts allow-popups');
    expect(sandbox).not.toContain('allow-same-origin');
  });
});
