import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import type * as Recharts from 'recharts';
import { describe, expect, test, vi } from 'vitest';
import { TimeEventChart } from './TimeEventChart';

vi.mock('recharts', async (importOriginal) => ({
  ...(await importOriginal<typeof Recharts>()),
  ResponsiveContainer: ({ children }: { children: React.ReactElement }) =>
    React.cloneElement(children, { width: 800, height: 320 }),
}));

const data = [
  { date: '2026-01-01', views: 8, visitors: 3 },
  { date: '2026-01-02', views: 10, visitors: 7 },
];

const views = { label: 'Views', color: '#008877' };
const visitors = { label: 'Visitors', color: '#8055bb' };

describe.each([
  ['line', '.recharts-area-curve'],
  ['bar', '.recharts-bar'],
] as const)('%s chart visibility', (chartType, selector) => {
  test('shows new series without losing legend choices and restores hidden series', () => {
    const props = {
      data,
      chartType,
      unit: 'day' as const,
      drawDashLine: false,
      isAnimationActive: false,
    };
    const { container, rerender } = render(
      <TimeEventChart {...props} chartConfig={{ views }} />
    );
    fireEvent.click(screen.getByRole('button', { name: 'Views' }));
    expect(container.querySelectorAll(selector)).toHaveLength(0);

    rerender(<TimeEventChart {...props} chartConfig={{ views, visitors }} />);
    expect(container.querySelectorAll(selector)).toHaveLength(1);
    expect(
      screen.getByRole('button', { name: 'Visitors', pressed: true })
    ).toBeVisible();
    fireEvent.click(
      screen.getByRole('button', { name: 'Views', pressed: false })
    );
    expect(container.querySelectorAll(selector)).toHaveLength(2);

    fireEvent.click(screen.getByRole('button', { name: 'Visitors' }));
    rerender(
      <TimeEventChart {...props} chartConfig={{ views, visitors }} hideLegend />
    );
    expect(container.querySelectorAll(selector)).toHaveLength(2);
  });
});
