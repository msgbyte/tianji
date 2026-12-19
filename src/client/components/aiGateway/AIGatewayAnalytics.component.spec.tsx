import React from 'react';
import '@testing-library/jest-dom/vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import dayjs from 'dayjs';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { AIGatewayAnalytics } from './AIGatewayAnalytics';

const mocks = vi.hoisted(() => ({
  chartCalls: [] as Array<Record<string, any>>,
  apiKeysQueryCalls: [] as Array<{ input: Record<string, any>; options?: Record<string, any> }>,
  insightsQueryData: [] as Array<Record<string, any>>,
  apiKeys: [
    {
      apiKeyId: 'key_aaaa1111bbbb2222',
      apiKeyPrefix: 'sk_aaaa1111...2222',
      description: 'OpenClaw',
      userId: 'user_1',
      active: true,
    },
    {
      apiKeyId: 'key_cccc3333dddd4444',
      apiKeyPrefix: 'sk_cccc3333...4444',
      description: 'Home Assistant',
      userId: 'user_1',
      active: false,
    },
    {
      apiKeyId: 'key_9999888877776666',
      apiKeyPrefix: 'sk_99998888...6666',
      description: null,
      userId: 'user_1',
      active: true,
    },
  ],
}));

vi.mock('@i18next-toolkit/react', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

vi.mock('@/store/user', () => ({
  useCurrentWorkspaceId: () => 'workspace_1',
}));

vi.mock('@/hooks/useGlobalRangeDate', () => ({
  useGlobalRangeDate: () => ({
    startDate: dayjs('2026-09-01T00:00:00Z'),
    endDate: dayjs('2026-09-02T00:00:00Z'),
    unit: 'hour',
    refresh: vi.fn(),
  }),
}));

vi.mock('@/api/model/user', () => ({
  getUserTimezone: () => 'UTC',
}));

vi.mock('../DateFilter', () => ({
  DateFilter: () => <div data-testid="date-filter" />,
}));

vi.mock('../insights/InsightQueryChart', () => ({
  defaultValueProcessor: { alwaysPositive: (v: number) => Math.max(v, 0) },
  InsightQueryChart: (props: Record<string, any>) => {
    mocks.chartCalls.push(props);
    return <div data-testid="insight-chart" />;
  },
}));

vi.mock('../chart/TimeEventChart', () => ({
  TimeEventChart: () => <div data-testid="time-event-chart" />,
}));

vi.mock('@/api/trpc', () => ({
  trpc: {
    useUtils: () => ({
      insights: { query: { reset: vi.fn() } },
      aiGateway: { apiKeys: { invalidate: vi.fn() } },
    }),
    workspace: {
      members: {
        useQuery: () => ({ data: [] }),
      },
    },
    aiGateway: {
      apiKeys: {
        useQuery: (
          input: Record<string, any>,
          options?: Record<string, any>
        ) => {
          mocks.apiKeysQueryCalls.push({ input, options });
          return { data: mocks.apiKeys };
        },
      },
    },
    insights: {
      query: {
        useQuery: () => ({
          data: mocks.insightsQueryData,
          isLoading: false,
        }),
      },
    },
  },
}));

beforeEach(() => {
  mocks.chartCalls = [];
  mocks.apiKeysQueryCalls = [];
  mocks.insightsQueryData = [
    {
      apiKeyId: 'key_aaaa1111bbbb2222',
      groupValues: ['key_aaaa1111bbbb2222'],
      name: '$all_event',
      alias: 'requests',
      data: [{ date: '2026-09-01', value: 12 }],
    },
    {
      apiKeyId: 'key_aaaa1111bbbb2222',
      groupValues: ['key_aaaa1111bbbb2222'],
      name: 'inputToken',
      alias: 'inputToken',
      data: [{ date: '2026-09-01', value: 3000 }],
    },
    {
      apiKeyId: 'key_aaaa1111bbbb2222',
      groupValues: ['key_aaaa1111bbbb2222'],
      name: 'outputToken',
      alias: 'outputToken',
      data: [{ date: '2026-09-01', value: 1500 }],
    },
    {
      apiKeyId: 'key_aaaa1111bbbb2222',
      groupValues: ['key_aaaa1111bbbb2222'],
      name: 'price',
      alias: 'price',
      data: [{ date: '2026-09-01', value: 0.125 }],
    },
    {
      apiKeyId: 'key_cccc3333dddd4444',
      groupValues: ['key_cccc3333dddd4444'],
      name: '$all_event',
      alias: 'requests',
      data: [{ date: '2026-09-01', value: 5 }],
    },
    {
      apiKeyId: 'key_cccc3333dddd4444',
      groupValues: ['key_cccc3333dddd4444'],
      name: 'price',
      alias: 'price',
      data: [{ date: '2026-09-01', value: 0.04 }],
    },
    {
      apiKeyId: 'key_9999888877776666',
      groupValues: ['key_9999888877776666'],
      name: '$all_event',
      alias: 'requests',
      data: [{ date: '2026-09-01', value: 3 }],
    },
    {
      apiKeyId: null,
      groupValues: [null],
      name: '$all_event',
      alias: 'requests',
      data: [{ date: '2026-09-01', value: 2 }],
    },
  ];
});

describe('AIGatewayAnalytics API Keys tab', () => {
  test('resolves metadata on demand only for observed API keys and renders per-key breakdown', async () => {
    const user = userEvent.setup();
    render(<AIGatewayAnalytics gatewayId="gateway_1" />);

    expect(mocks.apiKeysQueryCalls).toHaveLength(0);

    await user.click(screen.getByRole('tab', { name: 'API Keys' }));

    expect(mocks.apiKeysQueryCalls).toContainEqual({
      input: {
        workspaceId: 'workspace_1',
        gatewayId: 'gateway_1',
        apiKeyIds: [
          'key_9999888877776666',
          'key_aaaa1111bbbb2222',
          'key_cccc3333dddd4444',
        ],
      },
      options: { enabled: true },
    });

    expect(screen.getByText('Usage Summary by API Key')).toBeVisible();
    expect(screen.getByText('OpenClaw')).toBeVisible();
    expect(screen.getByText('sk_aaaa1111...2222')).toBeVisible();
    expect(screen.getByText('Home Assistant')).toBeVisible();
    expect(screen.getByText('sk_cccc3333...4444')).toBeVisible();
    expect(screen.getByText('sk_99998888...6666')).toBeVisible();
    expect(screen.getByText('Revoked')).toBeVisible();
    expect(screen.getByText('No API Key')).toBeVisible();
    expect(screen.getByText('$0.1250')).toBeVisible();
    expect(screen.getByText('$0.0400')).toBeVisible();
    expect(screen.getByText('3,000')).toBeVisible();
    expect(screen.getByText('1,500')).toBeVisible();

    const apiKeyCharts = mocks.chartCalls.filter((call) =>
      call.groups?.some((group: { value: string }) => group.value === 'apiKeyId')
    );
    expect(apiKeyCharts).toHaveLength(3);
    expect(apiKeyCharts[0].groupValueFormatter('key_aaaa1111bbbb2222')).toBe(
      'OpenClaw'
    );
    expect(apiKeyCharts[0].groupValueFormatter('key_cccc3333dddd4444')).toBe(
      'Home Assistant (Revoked)'
    );
    expect(apiKeyCharts[0].groupValueFormatter('key_9999888877776666')).toBe(
      'sk_99998888...6666'
    );
  });
});
