import React, { useCallback, useMemo, useState } from 'react';
import loadable from '@loadable/component';
import { keepPreviousData } from '@tanstack/react-query';
import { trpc } from '@/api/trpc';
import { getUserTimezone } from '@/api/model/user';
import { useCurrentWorkspaceId } from '@/store/user';
import { Loading } from '@/components/Loading';
import { ErrorTip } from '@/components/ErrorTip';
import { NotFoundTip } from '@/components/NotFoundTip';
import type { VisitorMapRange } from '@/components/visitorMap/types';

const VisitorMapHud = loadable(() =>
  import('@/components/visitorMap/VisitorMapHud').then((m) => m.VisitorMapHud)
);

function parseInitialRange(): VisitorMapRange {
  if (typeof window === 'undefined') {
    return 'live';
  }
  const value = new URLSearchParams(window.location.search).get('range');
  if (value === 'live' || value === '24h' || value === '7d' || value === '30d') {
    return value;
  }
  return 'live';
}

const REFETCH_INTERVAL_BY_RANGE: Record<VisitorMapRange, number> = {
  live: 15_000,
  '24h': 60_000,
  '7d': 120_000,
  '30d': 120_000,
};

const STALE_TIME_BY_RANGE: Record<VisitorMapRange, number> = {
  live: 5_000,
  '24h': 30_000,
  '7d': 60_000,
  '30d': 60_000,
};

interface ApplicationVisitorMapHudProps {
  applicationId: string;
}

export const ApplicationVisitorMapHud: React.FC<ApplicationVisitorMapHudProps> =
  React.memo(({ applicationId }) => {
    const workspaceId = useCurrentWorkspaceId();
    const [range, setRange] = useState<VisitorMapRange>(parseInitialRange);
    const [live, setLive] = useState(true);
    const timezone = useMemo(() => getUserTimezone(), []);

    const { data, isLoading, isFetching, isPlaceholderData, isError, error } =
      trpc.application.visitorMapHud.useQuery(
        {
          workspaceId,
          applicationId,
          range,
          timezone,
        },
        {
          enabled: Boolean(workspaceId && applicationId),
          refetchInterval: live ? REFETCH_INTERVAL_BY_RANGE[range] : false,
          staleTime: STALE_TIME_BY_RANGE[range],
          placeholderData: keepPreviousData,
        }
      );

    const isRangeLoading = Boolean(
      isFetching && (isPlaceholderData || (data && data.range !== range))
    );

    const shareUrl = useMemo(() => {
      if (typeof window === 'undefined') {
        return `/application/visitor-map/${applicationId}?range=${range}`;
      }
      const url = new URL(window.location.href);
      url.searchParams.set('range', range);
      return url.toString();
    }, [applicationId, range]);

    const handleRangeChange = useCallback(
      (nextRange: VisitorMapRange) => {
        if (isRangeLoading || nextRange === range) {
          return;
        }
        setRange(nextRange);
        if (typeof window !== 'undefined') {
          const url = new URL(window.location.href);
          url.searchParams.set('range', nextRange);
          window.history.replaceState(null, '', url.toString());
        }
      },
      [isRangeLoading, range]
    );

    if (isLoading && !data) {
      return (
        <div className="flex h-screen w-screen items-center justify-center bg-[#1b2030]">
          <Loading />
        </div>
      );
    }

    if (error?.data?.code === 'NOT_FOUND') {
      return <NotFoundTip />;
    }

    if (!data) {
      return isError ? <ErrorTip /> : <NotFoundTip />;
    }

    return (
      <VisitorMapHud
        data={data}
        range={range}
        onRangeChange={handleRangeChange}
        isRangeLoading={isRangeLoading}
        live={live}
        onLiveToggle={() => setLive((prev) => !prev)}
        shareUrl={shareUrl}
      />
    );
  });
ApplicationVisitorMapHud.displayName = 'ApplicationVisitorMapHud';
