import React from 'react';
import fs from 'node:fs';
import path from 'node:path';
import { render } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { ScrollArea, ScrollBar } from './scroll-area';

describe('ScrollArea', () => {
  it('renders semantic classes on root, vertical scrollbar, and horizontal scrollbar', () => {
    const { container } = render(
      <ScrollArea type="always" className="h-40 w-40">
        <div>Scrollable body</div>
        <ScrollBar orientation="horizontal" forceMount />
      </ScrollArea>
    );

    const root = container.querySelector('.ui-scroll-area');
    expect(root).toBeInTheDocument();

    const viewport = container.querySelector('[data-radix-scroll-area-viewport]');
    expect(viewport).toBeInTheDocument();

    const content = container.querySelector('[data-radix-scroll-area-content]');
    expect(content).toBeInTheDocument();

    const verticalBar = container.querySelector(
      '.ui-scroll-bar[data-orientation="vertical"]'
    );
    expect(verticalBar).toBeInTheDocument();
    expect(verticalBar).toHaveClass('w-2.5', 'p-[2px]');

    const horizontalBar = container.querySelector(
      '.ui-scroll-bar[data-orientation="horizontal"]'
    );
    expect(horizontalBar).toBeInTheDocument();
    expect(horizontalBar).toHaveClass('h-2.5', 'p-[2px]');
  });

  it('keeps workspace page padding inside scroll content so scrollbars stay flush at the viewport edge', () => {
    const workspaceCss = fs
      .readFileSync(path.resolve(__dirname, '../layout/workspace.css'), 'utf8')
      .replace(/\s+/g, ' ');

    expect(workspaceCss).toContain(
      '.workspace-content > .common-wrapper > .common-wrapper-body:has(> .ui-scroll-area)'
    );
    expect(workspaceCss).toContain(
      '.workspace-content > .common-wrapper > .common-wrapper-body:has(> .common-list > .common-list-scroll)'
    );
    expect(workspaceCss).toContain('[data-radix-scroll-area-content]');
  });
});
