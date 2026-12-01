import * as React from 'react';
import { useRouterState } from '@tanstack/react-router';
import type { LayoutProps } from './types';

/**
 * Find the resource entry whose href matches the active route pathname.
 */
export function findSelectedResource<T extends { href: string }>(
  resources: T[] | undefined,
  pathname: string
): T | undefined {
  return resources?.find((item) => {
    const resourcePath = item.href.split(/[?#]/)[0];
    return pathname === resourcePath || pathname.startsWith(`${resourcePath}/`);
  });
}

export const SelectedResourceTitleContext = React.createContext<string | null>(
  null
);

/**
 * Read the resource title currently shown in the layout topbar selector, if any.
 */
export function useSelectedResourceTitle() {
  return React.useContext(SelectedResourceTitleContext);
}

/**
 * Provide the active topbar resource title to workspace main content so detail headers can avoid duplicating it.
 */
export const SelectedResourceTitleProvider: React.FC<
  React.PropsWithChildren<{
    resources?: LayoutProps['resources'];
    enabled: boolean;
  }>
> = ({ resources, enabled, children }) => {
  const pathname = useRouterState({
    select: (state) => state.location.pathname,
  });

  const selectedTitle = enabled
    ? (findSelectedResource(resources, pathname)?.title ?? null)
    : null;

  return (
    <SelectedResourceTitleContext.Provider value={selectedTitle}>
      {children}
    </SelectedResourceTitleContext.Provider>
  );
};
