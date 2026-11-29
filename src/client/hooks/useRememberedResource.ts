import { useEffect } from 'react';
import type { UseQueryResult } from '@tanstack/react-query';
import { useNavigate, useRouterState } from '@tanstack/react-router';
import { forgetResource, rememberResource } from '@/store/settings';
import { useCurrentWorkspaceId } from '@/store/user';

export function useRememberedResource(
  href: string,
  query: Pick<
    UseQueryResult<
      { workspaceId?: string } | null,
      { data?: { code?: string } | null }
    >,
    'data' | 'error' | 'isSuccess' | 'isFetching' | 'isPlaceholderData'
  >
) {
  const workspaceId = useCurrentWorkspaceId();
  const navigate = useNavigate();
  const pathname = useRouterState({
    select: (state) => state.location.pathname,
  });
  const isNavigating = useRouterState({ select: (state) => state.isLoading });
  const path = href.split(/[?#]/)[0];
  const isPending = query.isFetching || query.isPlaceholderData;
  // Most detail endpoints return null for missing resources instead of NOT_FOUND.
  const isMissing =
    query.error?.data?.code === 'NOT_FOUND' ||
    (query.isSuccess && query.data === null);
  const isAvailable =
    query.isSuccess &&
    query.data != null &&
    (query.data.workspaceId === undefined ||
      query.data.workspaceId === workspaceId);

  useEffect(() => {
    if (
      !workspaceId ||
      isNavigating ||
      isPending ||
      (pathname !== path && !pathname.startsWith(`${path}/`))
    ) {
      return;
    }

    if (isMissing) {
      forgetResource(workspaceId, path);
      const moduleRoot = `/${path.split('/')[1]}`;
      navigate({ to: moduleRoot, replace: true });
    } else if (isAvailable) {
      rememberResource(workspaceId, path);
    }
  }, [
    workspaceId,
    path,
    pathname,
    isNavigating,
    isPending,
    isMissing,
    isAvailable,
    navigate,
  ]);
}
