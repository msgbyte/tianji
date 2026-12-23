import React from 'react';
import { render, screen } from '@testing-library/react';
import { describe, expect, test } from 'vitest';
import { DEFAULT_HTML_RENDER_SANDBOX, HTMLRender } from './HTMLRender';

describe('HTMLRender', () => {
  test('isolates iframe sandbox without allow-same-origin by default', () => {
    render(
      <HTMLRender
        title="Static Preview"
        html="<script>window.parent.pwned = true</script><h1>Hola</h1>"
      />
    );

    const iframe = screen.getByTitle('Static Preview');
    const sandbox = iframe.getAttribute('sandbox') ?? '';

    expect(sandbox).toBe(DEFAULT_HTML_RENDER_SANDBOX);
    expect(sandbox).toContain('allow-scripts');
    expect(sandbox).not.toContain('allow-same-origin');
    expect(iframe).toHaveAttribute('referrerpolicy', 'no-referrer');
    expect(iframe.getAttribute('srcdoc')).toContain('<h1>Hola</h1>');
  });

  test('strips allow-same-origin even if explicitly passed via sandbox prop', () => {
    render(
      <HTMLRender
        title="Custom Sandbox Preview"
        html="<p>Test</p>"
        sandbox="allow-scripts allow-same-origin allow-forms"
      />
    );

    const iframe = screen.getByTitle('Custom Sandbox Preview');
    const sandbox = iframe.getAttribute('sandbox') ?? '';

    expect(sandbox).toBe('allow-scripts allow-forms');
    expect(sandbox).not.toContain('allow-same-origin');
  });
});
