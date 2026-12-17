import React from 'react';
import { fireEvent, render, screen, within } from '@testing-library/react';
import dayjs from 'dayjs';
import type * as Recharts from 'recharts';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { WebsiteRetention } from './website/WebsiteRetention';
import { ApplicationRetention } from './application/ApplicationRetention';

const mocks = vi.hoisted(() => ({
  website: vi.fn(),
  application: vi.fn(),
}));

vi.mock('@i18next-toolkit/react', () => ({
  t: (key: string) => key,
  useTranslation: () => ({ t: (key: string) => key }),
}));

vi.mock('@/api/model/user', () => ({
  getUserTimezone: () => 'UTC',
}));

vi.mock('@/api/trpc', () => ({
  trpc: {
    application: { retention: { useQuery: mocks.application } },
    website: {
      retention: {
        useQuery: mocks.website,
      },
    },
  },
}));

vi.mock('recharts', async (importOriginal) => ({
  ...(await importOriginal<typeof Recharts>()),
  ResponsiveContainer: ({ children }: { children: React.ReactElement }) =>
    React.cloneElement(children, { width: 800, height: 320 }),
}));

vi.mock('antd', async (importOriginal) => ({
  ...(await importOriginal<typeof import('antd')>()),
  Empty: () => <div>No data</div>,
  Spin: () => <div>Loading</div>,
}));

describe.each(['website', 'application'] as const)('%s retention', (type) => {
  const Retention =
    type === 'website' ? WebsiteRetention : ApplicationRetention;
  const useQuery = mocks[type];
  beforeEach(() => {
    useQuery.mockReset();
    useQuery.mockReturnValue({ data: [], isLoading: false });
  });

  test('loads retention only after opening the dialog', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 7, 30, 12));
    const startAt = dayjs().subtract(1, 'day').valueOf();
    const endAt = dayjs().valueOf();

    render(
      <Retention
        workspaceId="workspace-1"
        websiteId="website-1"
        applicationId="application-1"
        startAt={startAt}
        endAt={endAt}
      />
    );

    expect(useQuery).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Visitor retention' }));

    const completeEnd = dayjs(endAt).subtract(1, 'day').endOf('day');
    expect(useQuery).toHaveBeenCalledWith({
      workspaceId: 'workspace-1',
      [`${type}Id`]: `${type}-1`,
      startAt: completeEnd.subtract(30, 'day').startOf('day').valueOf(),
      endAt: completeEnd.valueOf(),
      timezone: 'UTC',
    });
  });

  function openRetention() {
    render(
      <Retention
        workspaceId="workspace-1"
        websiteId="website-1"
        applicationId="application-1"
        startAt={new Date('2026-07-01T00:00:00Z').valueOf()}
        endAt={new Date('2026-08-02T00:00:00Z').valueOf()}
      />
    );
    fireEvent.click(screen.getByRole('button', { name: 'Visitor retention' }));
    return screen.getByRole('dialog');
  }

  test('keeps the weighted D0-D30 total independent of the displayed curves', () => {
    useQuery.mockReturnValue({
      isLoading: false,
      data: [
        {
          date: '2026-08-01',
          cohortSize: 4,
          retention: [4, 2, 1, 1, null, ...Array(26).fill(null)],
        },
        {
          date: '2026-07-31',
          cohortSize: 6,
          retention: [6, 3, 2, 3, 2, 1, ...Array(25).fill(0)],
        },
      ],
    });

    const dialog = openRetention();
    const total = screen.getByRole('checkbox', { name: 'All start dates' });
    expect(total).toBeChecked();
    expect(total).toBeEnabled();
    expect(screen.queryByText('2026-08-01')).not.toBeInTheDocument();
    const cells = within(total.closest('tr')!).getAllByRole('cell');
    expect(cells[1]).toHaveTextContent('10');
    expect(cells[2]).toHaveTextContent('100.0%');
    expect(cells[5]).toHaveTextContent('40.0%');
    expect(cells[6]).toHaveTextContent('33.3%');
    expect(cells[32]).toHaveTextContent('0.0%');
    const original = dialog.querySelector('.recharts-area-curve');
    expect(original).toHaveAttribute('d', expect.stringMatching(/[CL]/));
    const totalPath = original!.getAttribute('d');

    fireEvent.click(total);
    expect(dialog.querySelector('.recharts-area-curve')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Pick a date' }));
    const first = screen.getByRole('checkbox', { name: '2026-08-01' });
    expect(
      within(first.closest('tr')!).getAllByRole('cell')[6]
    ).toHaveTextContent('-');
    fireEvent.click(first);
    expect(total).not.toBeChecked();
    expect(dialog.querySelectorAll('.recharts-area-curve')).toHaveLength(1);
    expect(
      dialog.querySelector('.recharts-area-curve')!.getAttribute('d')
    ).not.toBe(totalPath);
    fireEvent.click(total);
    expect(dialog.querySelectorAll('.recharts-area-curve')).toHaveLength(2);
    expect(dialog.querySelector('.recharts-area-curve')).toHaveAttribute(
      'd',
      totalPath
    );
    fireEvent.click(first);
    expect(dialog.querySelectorAll('.recharts-area-curve')).toHaveLength(1);
    expect(dialog.querySelector('.recharts-area-curve')).toHaveAttribute(
      'd',
      totalPath
    );
  });

  test('plots three selected dates and restores hidden series even after collapsing the table', () => {
    const dates = ['2026-08-01', '2026-07-31', '2026-07-30'];
    useQuery.mockReturnValue({
      isLoading: false,
      data: dates.map((date, i) => ({
        date,
        cohortSize: 20,
        retention: [20, 4 + i, i, ...Array(28).fill(null)],
      })),
    });

    const dialog = openRetention();
    fireEvent.click(screen.getByRole('button', { name: 'Show cohorts' }));
    for (const name of dates) {
      fireEvent.click(screen.getByRole('checkbox', { name }));
    }
    const total = screen.getByRole('checkbox', { name: 'All start dates' });
    expect(total).not.toBeChecked();
    const curves = [...dialog.querySelectorAll('.recharts-area-curve')];
    expect(curves).toHaveLength(3);
    expect(new Set(curves.map((line) => line.getAttribute('d'))).size).toBe(3);
    expect(
      new Set(curves.map((line) => line.getAttribute('stroke'))).size
    ).toBe(3);
    const middle = curves[1].getAttribute('d');
    const second = screen.getByRole('checkbox', { name: dates[1] });
    fireEvent.click(second);
    expect(dialog.querySelectorAll('.recharts-area-curve')).toHaveLength(2);
    expect(dialog.querySelector(`path[d="${middle}"]`)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Hide cohorts' }));
    const hidden = screen.getByRole('button', {
      name: dates[1],
      pressed: false,
    });
    fireEvent.click(hidden);
    expect(dialog.querySelectorAll('.recharts-area-curve')).toHaveLength(3);
    expect(dialog.querySelector(`path[d="${middle}"]`)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Show cohorts' }));
    expect(screen.getByRole('checkbox', { name: dates[1] })).toBeChecked();
    fireEvent.click(total);
    expect(dialog.querySelectorAll('.recharts-area-curve')).toHaveLength(4);
    fireEvent.click(screen.getByRole('button', { name: 'All start dates' }));
    expect(total).not.toBeChecked();
    expect(dialog.querySelectorAll('.recharts-area-curve')).toHaveLength(3);
  });

  test('marks the only observed day, preserves zero, and recovers from an empty selection', () => {
    const dates = ['2026-08-01', '2026-07-31', '2026-07-28'];
    const observations = [[10], [10, 0], [10, 5, 2, 1, 0]];
    useQuery.mockReturnValue({
      isLoading: false,
      data: dates.map((date, i) => ({
        date,
        cohortSize: 10,
        retention: [
          ...observations[i],
          ...Array(31 - observations[i].length).fill(null),
        ],
      })),
    });
    const dialog = openRetention();
    fireEvent.click(screen.getByRole('button', { name: 'Show cohorts' }));
    const boxes = dates.map((name) => screen.getByRole('checkbox', { name }));
    for (const box of boxes) fireEvent.click(box);
    const dots = [...dialog.querySelectorAll('.recharts-reference-dot circle')];
    expect(dots).toHaveLength(3);
    const [first, second, third] = dots.map((dot) =>
      Number(dot.getAttribute('cx'))
    );
    expect(first).toBeLessThan(second);
    expect(second - first).toBeCloseTo((third - first) / 4);
    expect(dots[1].getAttribute('cy')).toEqual(dots[2].getAttribute('cy'));
    expect(Number(dots[0].getAttribute('cy'))).toBeLessThan(
      Number(dots[1].getAttribute('cy'))
    );

    fireEvent.click(boxes[1]);
    fireEvent.click(boxes[2]);
    expect(
      dialog.querySelectorAll('.recharts-reference-dot circle')
    ).toHaveLength(1);
    fireEvent.click(boxes[0]);
    expect(screen.getByRole('status')).toHaveTextContent('Pick a date');
    expect(dialog.querySelector('[data-chart]')).toBeNull();
    fireEvent.click(boxes[1]);
    expect(dialog.querySelector('.recharts-area-curve')).toHaveAttribute(
      'd',
      expect.stringMatching(/L/)
    );
    expect(
      screen.getByRole('checkbox', { name: 'All start dates' })
    ).not.toBeChecked();
  });

  afterEach(() => vi.useRealTimers());
});
