import React from 'react';
import { render } from '@testing-library/react';
import { describe, expect, test, vi } from 'vitest';
import { CustomizedErrorArea } from './CustomizedErrorArea';

vi.mock('@/hooks/useTheme', () => ({
  useTheme: () => ({
    colors: {
      chart: {
        error: '#ef4444',
      },
    },
  }),
}));

vi.mock('recharts', () => ({
  Rectangle: (props: { x: number; y: number; width: number; height: number }) => (
    <rect
      data-testid="error-rect"
      x={props.x}
      y={props.y}
      width={props.width}
      height={props.height}
    />
  ),
}));

describe('CustomizedErrorArea', () => {
  test('renders error areas for AreaChart points', () => {
    const props = {
      offset: { top: 10, height: 100 },
      formattedGraphicalItems: [
        {
          props: {
            points: [
              { x: 10, y: 40 },
              { x: 30, y: null },
              { x: 50, y: 20 },
            ],
          },
        },
      ],
    } as any;

    const { getAllByTestId } = render(
      <svg>
        <CustomizedErrorArea {...props} />
      </svg>
    );

    const rects = getAllByTestId('error-rect');
    expect(rects).toHaveLength(1);
    expect(rects[0]).toHaveAttribute('x', '10');
    expect(rects[0]).toHaveAttribute('width', '40');
  });

  test('renders error areas for BarChart bars', () => {
    const props = {
      offset: { top: 10, height: 100 },
      formattedGraphicalItems: [
        {
          props: {
            data: [
              { x: 10, width: 10, y: 40, value: 120 },
              { x: 30, width: 10, y: 0, value: null },
              { x: 50, width: 10, y: 20, value: 95 },
            ],
          },
        },
      ],
    } as any;

    const { getAllByTestId } = render(
      <svg>
        <CustomizedErrorArea {...props} />
      </svg>
    );

    const rects = getAllByTestId('error-rect');
    expect(rects).toHaveLength(1);
    expect(rects[0]).toHaveAttribute('x', '15');
    expect(rects[0]).toHaveAttribute('width', '40');
  });
});
