import React from 'react';
import { render, screen, within } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { WebsiteMetricsTable } from './WebsiteMetricsTable';

const metrics = vi.hoisted(() => ({
  data: [
    { x: 'example.com', y: 3 },
    { x: '', y: 1 },
  ],
}));
vi.mock('@i18next-toolkit/react', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));
vi.mock('@/store/user', () => ({ useCurrentWorkspaceId: () => 'workspace-1' }));
vi.mock('@/api/trpc', () => ({
  trpc: {
    website: {
      metrics: { useQuery: () => ({ ...metrics, isLoading: false }) },
    },
  },
}));

it.each(['table', 'ranking'] as const)(
  'keeps counts and readable percentages in %s, including zero totals',
  (variant) => {
    const props = {
      websiteId: 'site-1',
      type: 'referrer' as const,
      title: ['Referrer', 'Visitors'] as [string, string],
      startAt: 0,
      endAt: 1,
      variant,
    };
    metrics.data = [
      { x: 'example.com', y: 3 },
      { x: '', y: 1 },
    ];
    const { rerender } = render(<WebsiteMetricsTable {...props} />);
    const row = within(screen.getByText('example.com').closest('tr')!);
    expect(row.getByText('3')).toBeVisible();
    expect(row.getByText('75%')).toBeVisible();
    expect(screen.getByText('(None)')).toBeVisible();
    expect(screen.getByText('25%')).toBeVisible();
    metrics.data = [{ x: 'example.com', y: 0 }];
    rerender(<WebsiteMetricsTable {...props} endAt={2} />);
    expect(screen.getByText('0%')).toBeVisible();
    expect(screen.queryByText(/NaN|Infinity/)).toBeNull();
  }
);

it('defaults ranking tables to 6 rows per page and table variant to 10 rows', () => {
  metrics.data = Array.from({ length: 12 }, (_, index) => ({
    x: `site-${index + 1}.example`,
    y: 12 - index,
  }));

  const baseProps = {
    websiteId: 'site-1',
    type: 'referrer' as const,
    title: ['Source', 'Views'] as [string, string],
    startAt: 0,
    endAt: 1,
  };

  const { rerender } = render(
    <WebsiteMetricsTable {...baseProps} variant="ranking" />
  );
  expect(screen.getByText('site-6.example')).toBeVisible();
  expect(screen.queryByText('site-7.example')).toBeNull();

  rerender(<WebsiteMetricsTable {...baseProps} variant="ranking" pageSize={5} />);
  expect(screen.getByText('site-5.example')).toBeVisible();
  expect(screen.queryByText('site-6.example')).toBeNull();

  rerender(<WebsiteMetricsTable {...baseProps} variant="table" />);
  expect(screen.getByText('site-10.example')).toBeVisible();
  expect(screen.queryByText('site-11.example')).toBeNull();
});
