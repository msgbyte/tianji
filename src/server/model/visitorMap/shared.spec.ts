import { describe, expect, test } from 'vitest';
import {
  buildGeoNodeId,
  fillRhythmBuckets,
  pickCountryNodeMap,
  resolveVisitorMapWindow,
} from './shared.js';
import type { VisitorMapGeoNode } from './schema.js';

describe('visitorMap shared helpers', () => {
  test('resolveVisitorMapWindow produces expected ranges and units', () => {
    const now = new Date('2026-11-30T12:00:00.000Z');

    const live = resolveVisitorMapWindow('live', now);
    expect(live.unit).toBe('minute');
    expect(live.bucketCount).toBe(30);
    expect(live.endDate.getTime() - live.startDate.getTime()).toBe(
      30 * 60 * 1000
    );

    const day = resolveVisitorMapWindow('24h', now);
    expect(day.unit).toBe('hour');
    expect(day.bucketCount).toBe(24);
    expect(day.endDate.getTime() - day.startDate.getTime()).toBe(
      24 * 60 * 60 * 1000
    );

    const week = resolveVisitorMapWindow('7d', now);
    expect(week.unit).toBe('day');
    expect(week.bucketCount).toBe(7);

    const month = resolveVisitorMapWindow('30d', now);
    expect(month.unit).toBe('day');
    expect(month.bucketCount).toBe(30);
  });

  test('buildGeoNodeId normalizes country, city, and coordinates', () => {
    expect(buildGeoNodeId('es', 'San Sebastián', 43.3183, -1.9812)).toBe(
      'ES:san-sebasti-n:43.32,-1.98'
    );
    expect(buildGeoNodeId(null, null, 1.3521, 103.8198)).toBe(
      'XX:loc:1.35,103.82'
    );
  });

  test('fillRhythmBuckets returns contiguous buckets including zero-filled slots', () => {
    const now = new Date('2026-11-30T12:00:00.000Z');
    const window = resolveVisitorMapWindow('7d', now);
    const points = fillRhythmBuckets(
      [
        { date: '2026-11-28 00:00:00', count: 14 },
        { date: '2026-11-30 00:00:00', count: 29 },
      ],
      window,
      'UTC'
    );

    expect(points).toHaveLength(7);
    expect(points.map((p) => p.count)).toEqual([0, 0, 0, 0, 14, 0, 29]);

    // Naive PostgreSQL date_trunc output in a non-UTC timezone must align without double-shifting
    const hourlyWindow = resolveVisitorMapWindow('24h', now);
    const nyPoints = fillRhythmBuckets(
      [{ date: '2026-11-30 07:00:00', count: 11 }],
      hourlyWindow,
      'America/New_York'
    );
    expect(nyPoints).toHaveLength(24);
    expect(nyPoints[nyPoints.length - 1]?.count).toBe(11);
  });

  test('pickCountryNodeMap selects the highest-count node per country', () => {
    const baseNode: Omit<VisitorMapGeoNode, 'id' | 'country' | 'city' | 'count'> =
      {
        longitude: 0,
        latitude: 0,
        online: 0,
        subdivision1: null,
        accuracyRadius: 10,
        ip: null,
        os: null,
        osVersion: null,
        language: null,
        latestAt: '2026-11-30T12:00:00.000Z',
      };

    const map = pickCountryNodeMap([
      { ...baseNode, id: 'es-bcn', country: 'ES', city: 'Barcelona', count: 12 },
      { ...baseNode, id: 'es-mad', country: 'ES', city: 'Madrid', count: 48 },
      { ...baseNode, id: 'sg-sg', country: 'SG', city: 'Singapore', count: 20 },
    ]);

    expect(map.get('ES')).toBe('es-mad');
    expect(map.get('SG')).toBe('sg-sg');
  });
});
