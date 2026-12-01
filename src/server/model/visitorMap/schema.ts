import { z } from 'zod';

export const visitorMapRangeSchema = z.enum(['live', '24h', '7d', '30d']);
export type VisitorMapRange = z.infer<typeof visitorMapRangeSchema>;

export const visitorMapGeoNodeSchema = z.object({
  id: z.string(),
  longitude: z.number(),
  latitude: z.number(),
  count: z.number(),
  online: z.number(),
  country: z.string().nullable(),
  subdivision1: z.string().nullable(),
  city: z.string().nullable(),
  accuracyRadius: z.number().nullable(),
  ip: z.string().nullable(),
  os: z.string().nullable(),
  osVersion: z.string().nullable(),
  language: z.string().nullable(),
  // Website-specific fields
  browser: z.string().nullable().optional(),
  device: z.string().nullable().optional(),
  screen: z.string().nullable().optional(),
  urlPath: z.string().nullable().optional(),
  referrerDomain: z.string().nullable().optional(),
  utmSource: z.string().nullable().optional(),
  // Application-specific fields
  version: z.string().nullable().optional(),
  sdkVersion: z.string().nullable().optional(),
  screenName: z.string().nullable().optional(),
  eventName: z.string().nullable().optional(),
  latestAt: z.string(),
});
export type VisitorMapGeoNode = z.infer<typeof visitorMapGeoNodeSchema>;

export const visitorMapRecentSessionSchema = z.object({
  id: z.string(),
  nodeId: z.string().nullable(),
  country: z.string().nullable(),
  subdivision1: z.string().nullable(),
  city: z.string().nullable(),
  longitude: z.number().nullable(),
  latitude: z.number().nullable(),
  accuracyRadius: z.number().nullable(),
  ip: z.string().nullable(),
  os: z.string().nullable(),
  osVersion: z.string().nullable(),
  language: z.string().nullable(),
  browser: z.string().nullable().optional(),
  device: z.string().nullable().optional(),
  screen: z.string().nullable().optional(),
  urlPath: z.string().nullable().optional(),
  referrerDomain: z.string().nullable().optional(),
  utmSource: z.string().nullable().optional(),
  version: z.string().nullable().optional(),
  sdkVersion: z.string().nullable().optional(),
  screenName: z.string().nullable().optional(),
  eventName: z.string().nullable().optional(),
  createdAt: z.string(),
});
export type VisitorMapRecentSession = z.infer<
  typeof visitorMapRecentSessionSchema
>;

export const visitorMapRhythmPointSchema = z.object({
  date: z.string(),
  count: z.number(),
});
export type VisitorMapRhythmPoint = z.infer<typeof visitorMapRhythmPointSchema>;

export const visitorMapBreakdownItemSchema = z.object({
  key: z.string(),
  label: z.string(),
  count: z.number(),
  nodeId: z.string().optional(),
});
export type VisitorMapBreakdownItem = z.infer<
  typeof visitorMapBreakdownItemSchema
>;

export const visitorMapHudOutputSchema = z.object({
  kind: z.enum(['website', 'application']),
  id: z.string(),
  title: z.string(),
  subtitle: z.string(),
  range: visitorMapRangeSchema,
  startAt: z.string(),
  endAt: z.string(),
  summary: z.object({
    online: z.number(),
    visitors: z.number(),
    events: z.number(),
    countries: z.number(),
    bounceRate: z.number().nullable(),
    avgDurationSec: z.number().nullable(),
    topVersion: z.string().nullable(),
    topVersionPercent: z.number().nullable(),
    topOsShares: z.array(
      z.object({
        name: z.string(),
        percent: z.number(),
      })
    ),
  }),
  nodes: z.array(visitorMapGeoNodeSchema),
  recentSessions: z.array(visitorMapRecentSessionSchema),
  rhythm: z.array(visitorMapRhythmPointSchema),
  breakdowns: z.object({
    countries: z.array(visitorMapBreakdownItemSchema),
    secondary: z.array(visitorMapBreakdownItemSchema),
    tertiary: z.array(visitorMapBreakdownItemSchema),
  }),
});
export type VisitorMapHudOutput = z.infer<typeof visitorMapHudOutputSchema>;
