import type { AppRouterOutput } from '@/api/trpc';

export type VisitorMapHudData = AppRouterOutput['website']['visitorMapHud'];
export type VisitorMapGeoNode = VisitorMapHudData['nodes'][number];
export type VisitorMapRecentSession =
  VisitorMapHudData['recentSessions'][number];
export type VisitorMapBreakdownItem =
  VisitorMapHudData['breakdowns']['countries'][number];
export type VisitorMapRhythmPoint = VisitorMapHudData['rhythm'][number];
export type VisitorMapRange = VisitorMapHudData['range'];
export type VisitorMapTheme = 'dark' | 'light';
export type PosterRatio = '16:9' | '4:3' | '3:4';
export type PosterViewMode = 'global' | 'current';

export interface PosterOptions {
  ratio: PosterRatio;
  viewMode?: PosterViewMode;
  maskIp: boolean;
  showFeed: boolean;
  showRhythm: boolean;
  showBrand: boolean;
}
