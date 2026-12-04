import React from 'react';
import { cleanup, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { WebsiteVisitorMapHud } from '@/components/website/WebsiteVisitorMapHud';
import { ApplicationVisitorMapHud } from '@/components/application/ApplicationVisitorMapHud';
import type { VisitorMapHudData } from './types';

const trpcMocks = vi.hoisted(() => ({
  websiteUseQuery: vi.fn(),
  applicationUseQuery: vi.fn(),
}));

vi.mock('@loadable/component', () => ({
  default: () => {
    return function MockLoadableVisitorMapHud(props: {
      data: VisitorMapHudData;
      isRangeLoading?: boolean;
    }) {
      return (
        <div
          data-testid="visitor-map-hud"
          data-range-loading={String(Boolean(props.isRangeLoading))}
        >
          {props.data.title}
        </div>
      );
    };
  },
}));

vi.mock('@/store/user', () => ({
  useCurrentWorkspaceId: () => 'workspace-1',
}));

vi.mock('@/api/model/user', () => ({
  getUserTimezone: () => 'UTC',
}));

vi.mock('@/api/trpc', () => ({
  trpc: {
    website: {
      visitorMapHud: {
        useQuery: trpcMocks.websiteUseQuery,
      },
    },
    application: {
      visitorMapHud: {
        useQuery: trpcMocks.applicationUseQuery,
      },
    },
  },
}));

const sampleWebsiteHud: VisitorMapHudData = {
  kind: 'website',
  id: 'web-1',
  title: 'docs.example.com',
  subtitle: 'Tianji Docs',
  range: 'live',
  startAt: '2026-11-30T11:30:00.000Z',
  endAt: '2026-11-30T12:00:00.000Z',
  summary: {
    online: 4,
    visitors: 24,
    events: 80,
    countries: 1,
    bounceRate: 25,
    avgDurationSec: 90,
    topVersion: null,
    topVersionPercent: null,
    topOsShares: [],
  },
  nodes: [],
  recentSessions: [],
  rhythm: [],
  breakdowns: {
    countries: [],
    secondary: [],
    tertiary: [],
  },
};

const sampleApplicationHud: VisitorMapHudData = {
  ...sampleWebsiteHud,
  kind: 'application',
  id: 'app-1',
  title: 'Tianji Mobile',
  subtitle: 'Application · 2.4.1',
  summary: {
    ...sampleWebsiteHud.summary,
    bounceRate: null,
    avgDurationSec: null,
    topVersion: '2.4.1',
    topVersionPercent: 100,
    topOsShares: [{ name: 'iOS', percent: 100 }],
  },
};

describe('VisitorMapHud route wrappers', () => {
  beforeEach(() => {
    trpcMocks.websiteUseQuery.mockReset();
    trpcMocks.applicationUseQuery.mockReset();
  });

  test('WebsiteVisitorMapHud keeps HUD mounted on transient poll errors while distinguishing NOT_FOUND and initial errors', () => {
    trpcMocks.websiteUseQuery.mockReturnValue({
      data: sampleWebsiteHud,
      isLoading: false,
      isError: true,
      error: { data: { code: 'INTERNAL_SERVER_ERROR' } },
    });

    render(<WebsiteVisitorMapHud websiteId="web-1" />);
    expect(screen.getByTestId('visitor-map-hud')).toHaveTextContent(
      'docs.example.com'
    );
    cleanup();

    trpcMocks.websiteUseQuery.mockReturnValue({
      data: sampleWebsiteHud,
      isLoading: false,
      isError: true,
      error: { data: { code: 'NOT_FOUND' } },
    });
    render(<WebsiteVisitorMapHud websiteId="web-1" />);
    expect(screen.queryByTestId('visitor-map-hud')).toBeNull();
    expect(screen.getByText('Not found')).toBeInTheDocument();
    cleanup();

    trpcMocks.websiteUseQuery.mockReturnValue({
      data: undefined,
      isLoading: false,
      isError: true,
      error: { data: { code: 'INTERNAL_SERVER_ERROR' } },
    });
    render(<WebsiteVisitorMapHud websiteId="web-1" />);
    expect(
      screen.getByText('An unexpected error has occurred')
    ).toBeInTheDocument();
  });

  test('ApplicationVisitorMapHud keeps HUD mounted on transient poll errors while distinguishing NOT_FOUND and initial errors', () => {
    trpcMocks.applicationUseQuery.mockReturnValue({
      data: sampleApplicationHud,
      isLoading: false,
      isError: true,
      error: { data: { code: 'TIMEOUT' } },
    });

    render(<ApplicationVisitorMapHud applicationId="app-1" />);
    expect(screen.getByTestId('visitor-map-hud')).toHaveTextContent(
      'Tianji Mobile'
    );
    cleanup();

    trpcMocks.applicationUseQuery.mockReturnValue({
      data: sampleApplicationHud,
      isLoading: false,
      isError: true,
      error: { data: { code: 'NOT_FOUND' } },
    });
    render(<ApplicationVisitorMapHud applicationId="app-1" />);
    expect(screen.queryByTestId('visitor-map-hud')).toBeNull();
    expect(screen.getByText('Not found')).toBeInTheDocument();
    cleanup();

    trpcMocks.applicationUseQuery.mockReturnValue({
      data: undefined,
      isLoading: false,
      isError: true,
      error: { data: { code: 'INTERNAL_SERVER_ERROR' } },
    });
    render(<ApplicationVisitorMapHud applicationId="app-1" />);
    expect(
      screen.getByText('An unexpected error has occurred')
    ).toBeInTheDocument();
  });

  test('passes isRangeLoading only during range transitions, not background refreshes', () => {
    trpcMocks.websiteUseQuery.mockReturnValue({
      data: sampleWebsiteHud,
      isLoading: false,
      isFetching: true,
      isPlaceholderData: true,
      isError: false,
      error: null,
    });

    render(<WebsiteVisitorMapHud websiteId="web-1" />);
    expect(screen.getByTestId('visitor-map-hud')).toHaveAttribute(
      'data-range-loading',
      'true'
    );
    cleanup();

    trpcMocks.websiteUseQuery.mockReturnValue({
      data: sampleWebsiteHud,
      isLoading: false,
      isFetching: true,
      isPlaceholderData: false,
      isError: false,
      error: null,
    });

    render(<WebsiteVisitorMapHud websiteId="web-1" />);
    expect(screen.getByTestId('visitor-map-hud')).toHaveAttribute(
      'data-range-loading',
      'false'
    );
  });

  test('throttles ApplicationVisitorMapHud polling and sets staleTime by range', () => {
    const originalUrl = window.location.href;
    try {
      window.history.replaceState(null, '', '/application/visitor-map/app-1?range=7d');
      trpcMocks.applicationUseQuery.mockReturnValue({
        data: { ...sampleApplicationHud, range: '7d' },
        isLoading: false,
        isFetching: false,
        isPlaceholderData: false,
        isError: false,
        error: null,
      });

      render(<ApplicationVisitorMapHud applicationId="app-1" />);

      expect(trpcMocks.applicationUseQuery).toHaveBeenCalledWith(
        expect.objectContaining({
          workspaceId: 'workspace-1',
          applicationId: 'app-1',
          range: '7d',
        }),
        expect.objectContaining({
          refetchInterval: 120_000,
          staleTime: 60_000,
        })
      );
      cleanup();

      trpcMocks.applicationUseQuery.mockReset();
      window.history.replaceState(
        null,
        '',
        '/application/visitor-map/app-1?range=live'
      );
      trpcMocks.applicationUseQuery.mockReturnValue({
        data: sampleApplicationHud,
        isLoading: false,
        isFetching: false,
        isPlaceholderData: false,
        isError: false,
        error: null,
      });

      render(<ApplicationVisitorMapHud applicationId="app-1" />);

      expect(trpcMocks.applicationUseQuery).toHaveBeenCalledWith(
        expect.objectContaining({
          workspaceId: 'workspace-1',
          applicationId: 'app-1',
          range: 'live',
        }),
        expect.objectContaining({
          refetchInterval: 15_000,
          staleTime: 5_000,
        })
      );
    } finally {
      window.history.replaceState(null, '', originalUrl);
    }
  });
});
