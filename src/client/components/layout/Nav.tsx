import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from '@/components/ui/tooltip';
import { cn } from '@/utils/style';
import {
  Link,
  useRouterState,
  RegisteredRouter,
  RoutePaths,
} from '@tanstack/react-router';
import React from 'react';
import { IconType } from 'react-icons';

export interface NavLink {
  title: string;
  label?: string;
  resourceTo?: string;
  icon: IconType;
  to: Exclude<
    RoutePaths<RegisteredRouter['routeTree']>,
    `/${string}/${string}` | `${string}$${string}`
  >;
}

export const Nav: React.FC<{
  isCollapsed: boolean;
  links: NavLink[];
  title?: string;
  onNavigate?: () => void;
}> = React.memo(({ links, isCollapsed, title, onNavigate }) => {
  const pathname = useRouterState({
    select: (state) => state.location.pathname,
  });
  return (
    <nav className="workspace-nav" aria-label={title}>
      {title && !isCollapsed && (
        <div className="workspace-nav-heading">{title}</div>
      )}
      {links.map((link) => {
        const selected =
          pathname === link.to || pathname.startsWith(`${link.to}/`);
        const item = (
          <Link
            to={link.resourceTo ?? (link.to as string)}
            onClick={onNavigate}
            aria-current={selected ? 'page' : undefined}
            className={cn(
              'workspace-nav-link',
              isCollapsed && 'justify-center'
            )}
          >
            <link.icon className="h-[18px] w-[18px] shrink-0" aria-hidden />
            <span className={isCollapsed ? 'sr-only' : 'min-w-0 truncate'}>
              {link.title}
            </span>
            {!isCollapsed && link.label && (
              <span className="workspace-nav-count">{link.label}</span>
            )}
          </Link>
        );
        return isCollapsed ? (
          <Tooltip key={link.to} delayDuration={0}>
            <TooltipTrigger asChild>{item}</TooltipTrigger>
            <TooltipContent side="right" className="flex items-center gap-4">
              {link.title}
              {link.label && (
                <span className="text-muted-foreground">{link.label}</span>
              )}
            </TooltipContent>
          </Tooltip>
        ) : (
          <React.Fragment key={link.to}>{item}</React.Fragment>
        );
      })}
    </nav>
  );
});
Nav.displayName = 'Nav';
