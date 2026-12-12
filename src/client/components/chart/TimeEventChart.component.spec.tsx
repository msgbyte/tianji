import React from 'react';
import { render, screen } from '@testing-library/react';
import { describe, expect, test, vi } from 'vitest';
import { TimeEventChart } from './TimeEventChart';

vi.mock('../../hooks/useTheme', () => ({
  useTheme: () => ({
    colors: {
      chart: {
        default: '#000',
        pv: '#0d9488',
        uv: '#94a3b8',
      },
    },
  }),
}));

vi.mock('./TimeEventBarChart', () => ({
  TimeEventBarChart: ({
    stacked,
    data,
  }: {
    stacked?: boolean;
    data: unknown[];
  }) => (
    <output
      aria-label="Bar chart"
      data-stacked={String(stacked)}
      data-points={String(data.length)}
    />
  ),
}));

describe('TimeEventChart bar mode', () => {
  const data = [
    { date: '2026-07-10 00:00:00', pv: 10, uv: 4 },
    { date: '2026-07-10 01:00:00', pv: 20, uv: 8 },
  ];

  test('defaults to stacked bars when barStacked is not provided', () => {
    render(<TimeEventChart data={data} unit="hour" chartType="bar" />);

    const chart = screen.getByLabelText('Bar chart');
    expect(chart).toHaveAttribute('data-stacked', 'true');
    expect(chart).toHaveAttribute('data-points', '2');
  });

  test('passes stacked=false for raw unstacked bar charts when barStacked=false', () => {
    render(
      <TimeEventChart
        data={data}
        unit="hour"
        chartType="bar"
        barStacked={false}
      />
    );

    expect(screen.getByLabelText('Bar chart')).toHaveAttribute(
      'data-stacked',
      'false'
    );
  });
});
