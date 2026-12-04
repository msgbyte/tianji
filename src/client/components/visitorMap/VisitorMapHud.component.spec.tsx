import React from 'react';
import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { VisitorMapHud } from './VisitorMapHud';
import { maskIpAddress, renderVisitorMapPoster } from './posterExport';
import { buildIpdataMapStyle, buildNodesGeoJson } from './mapStyle';
import type { VisitorMapHudData } from './types';

const mapMocks = vi.hoisted(() => ({
  styleLoaded: true,
  sourceSetData: new Map<string, ReturnType<typeof vi.fn>>(),
  markerSetLngLat: vi.fn(),
  markerAddTo: vi.fn(),
  markerRemove: vi.fn(),
}));

const mockT = (text: string, vars?: Record<string, string | number>) => {
  if (!vars) {
    return text;
  }
  return text.replace(/\{\{(\w+)\}\}/g, (_, key) =>
    vars[key] !== undefined ? String(vars[key]) : ''
  );
};

vi.mock('@i18next-toolkit/react', () => ({
  useTranslation: () => ({
    t: mockT,
  }),
}));

vi.mock('maplibre-gl', () => {
  class MockMarker {
    setLngLat(lngLat: [number, number]) {
      mapMocks.markerSetLngLat(lngLat);
      return this;
    }
    addTo(map: unknown) {
      mapMocks.markerAddTo(map);
      return this;
    }
    remove() {
      mapMocks.markerRemove();
    }
  }

  class MockMap {
    private canvas = document.createElement('canvas');
    private container = document.createElement('div');
    isStyleLoaded() {
      return mapMocks.styleLoaded;
    }
    getCanvas() {
      return this.canvas;
    }
    getContainer() {
      return this.container;
    }
    getSource(id: string) {
      let setData = mapMocks.sourceSetData.get(id);
      if (!setData) {
        setData = vi.fn();
        mapMocks.sourceSetData.set(id, setData);
      }
      return { setData };
    }
    setPadding() {}
    setStyle() {}
    flyTo() {}
    triggerRepaint() {}
    getZoom() {
      return 2;
    }
    project() {
      return { x: 400, y: 300 };
    }
    queryRenderedFeatures() {
      return [];
    }
    querySourceFeatures() {
      return [];
    }
    on() {}
    once() {}
    remove() {}
  }

  return {
    default: {
      Map: MockMap,
      Marker: MockMarker,
    },
  };
});

vi.mock('@/store/settings', () => ({
  useTheme: () => 'dark',
}));

const MOCK_COUNTRY_MAP = {
  ES: 'Spain',
  SG: 'Singapore',
};

vi.mock('@/utils/country', () => ({
  useCountryMap: () => MOCK_COUNTRY_MAP,
}));

vi.mock('./posterExport', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./posterExport')>();
  return {
    ...actual,
    renderVisitorMapPoster: vi.fn(async () => ({
      blob: new Blob(['png'], { type: 'image/png' }),
      width: 1920,
      height: 1080,
    })),
  };
});

const sampleWebsiteData: VisitorMapHudData = {
  kind: 'website',
  id: 'web-1',
  title: 'tianji.example.com',
  subtitle: 'Tianji Docs',
  range: 'live',
  startAt: '2026-11-30T11:30:00.000Z',
  endAt: '2026-11-30T12:00:00.000Z',
  summary: {
    online: 14,
    visitors: 128,
    events: 490,
    countries: 2,
    bounceRate: 24.5,
    avgDurationSec: 135,
    topVersion: null,
    topVersionPercent: null,
    topOsShares: [],
  },
  nodes: [
    {
      id: 'ES:madrid:40.42,-3.70',
      longitude: -3.7038,
      latitude: 40.4168,
      count: 84,
      online: 9,
      country: 'ES',
      subdivision1: 'Madrid',
      city: 'Madrid',
      accuracyRadius: 12,
      ip: '88.14.92.11',
      browser: 'Chrome',
      os: 'macOS',
      osVersion: '15.1',
      device: 'desktop',
      screen: '1920x1080',
      language: 'es-ES',
      urlPath: '/docs/inicio',
      referrerDomain: 'github.com',
      utmSource: 'readme',
      latestAt: '2026-11-30T11:59:50.000Z',
    },
  ],
  recentSessions: [
    {
      id: 'evt-1',
      nodeId: 'ES:madrid:40.42,-3.70',
      country: 'ES',
      subdivision1: 'Madrid',
      city: 'Madrid',
      longitude: -3.7038,
      latitude: 40.4168,
      accuracyRadius: 12,
      ip: '88.14.92.11',
      browser: 'Chrome',
      os: 'macOS',
      osVersion: '15.1',
      device: 'desktop',
      screen: '1920x1080',
      language: 'es-ES',
      urlPath: '/docs/inicio',
      referrerDomain: 'github.com',
      utmSource: 'readme',
      createdAt: '2026-11-30T11:59:50.000Z',
    },
  ],
  rhythm: [
    { date: '2026-11-30T11:30:00.000Z', count: 4 },
    { date: '2026-11-30T12:00:00.000Z', count: 14 },
  ],
  breakdowns: {
    countries: [
      { key: 'ES', label: 'ES', count: 84, nodeId: 'ES:madrid:40.42,-3.70' },
    ],
    secondary: [{ key: '/docs/inicio', label: '/docs/inicio', count: 140 }],
    tertiary: [{ key: 'Chrome', label: 'Chrome', count: 96 }],
  },
};

describe('VisitorMapHud', () => {
  beforeEach(() => {
    mapMocks.styleLoaded = true;
    mapMocks.sourceSetData.clear();
    mapMocks.markerSetLngLat.mockClear();
    mapMocks.markerAddTo.mockClear();
    mapMocks.markerRemove.mockClear();
  });

  test('renders standalone website HUD, switches range, locks session, and opens share & attribution controls', () => {
    const onRangeChange = vi.fn();
    const onLiveToggle = vi.fn();

    render(
      <VisitorMapHud
        data={sampleWebsiteData}
        range="live"
        onRangeChange={onRangeChange}
        live={true}
        onLiveToggle={onLiveToggle}
        shareUrl="https://tianji.example.com/website/visitor-map/web-1"
      />
    );

    expect(screen.getByText('tianji.example.com')).toBeInTheDocument();
    expect(screen.getByText('128')).toBeInTheDocument();
    expect(screen.getByText('490')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Application' })).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: '7D' }));
    expect(onRangeChange).toHaveBeenCalledWith('7d');

    // Collapsible attribution starts hidden and expands on click
    expect(screen.queryByText('© OpenStreetMap contributors')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Map attribution' }));
    expect(
      screen.getByText('© OpenStreetMap contributors')
    ).toBeInTheDocument();

    // Clicking a recent session locks onto that node
    fireEvent.click(screen.getByText('/docs/inicio'));
    expect(screen.getByText('88.14.92.11')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Global' })).toBeInTheDocument();

    // Share modal opens and offers aspect ratios and IP masking
    fireEvent.click(screen.getByRole('button', { name: 'Share' }));
    expect(
      screen.getByRole('dialog', { name: 'Share visitor map image' })
    ).toBeInTheDocument();
    expect(screen.getByText('Mask IP addresses')).toBeInTheDocument();
  });

  test('renders standalone application HUD with app metrics and screens/versions tabs', () => {
    const appData: VisitorMapHudData = {
      ...sampleWebsiteData,
      kind: 'application',
      id: 'app-1',
      title: 'Tianji Mobile',
      subtitle: 'Application · v2.4.1',
      summary: {
        ...sampleWebsiteData.summary,
        bounceRate: null,
        avgDurationSec: null,
        topVersion: 'v2.4.1',
        topVersionPercent: 72,
        topOsShares: [{ name: 'iOS', percent: 60 }],
      },
      breakdowns: {
        countries: sampleWebsiteData.breakdowns.countries,
        secondary: [
          { key: 'PantallaInicio', label: 'PantallaInicio', count: 210 },
        ],
        tertiary: [{ key: 'v2.4.1', label: 'v2.4.1', count: 95 }],
      },
    };

    render(
      <VisitorMapHud
        data={appData}
        range="24h"
        onRangeChange={vi.fn()}
        live={false}
        onLiveToggle={vi.fn()}
      />
    );

    expect(screen.getByText('Tianji Mobile')).toBeInTheDocument();
    expect(screen.getByText('v2.4.1 · 72%')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Screens' })).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: 'Versions' })
    ).toBeInTheDocument();
  });

  test('masks IPv4 and IPv6 addresses when privacy mask is enabled', () => {
    expect(maskIpAddress('43.174.225.150', true)).toBe('43.174.*.*');
    expect(maskIpAddress('43.174.225.150', false)).toBe('43.174.225.150');
    expect(maskIpAddress('2001:db8::1', true)).toBe('2001:db8:***');
  });

  test('builds ipdata dark & light MapLibre styles with OpenFreeMap source', () => {
    const geoJson = buildNodesGeoJson(sampleWebsiteData.nodes, null);
    const darkStyle = buildIpdataMapStyle({
      theme: 'dark',
      withOpenFreeMap: true,
      nodesGeoJson: geoJson,
    });
    const lightStyle = buildIpdataMapStyle({
      theme: 'light',
      withOpenFreeMap: true,
      nodesGeoJson: geoJson,
    });

    expect(darkStyle.sources.openmaptiles).toBeDefined();
    expect(
      darkStyle.layers.find((l) => l.id === 'bg')
    ).toMatchObject({ paint: { 'background-color': '#1b2030' } });
    expect(
      lightStyle.layers.find((l) => l.id === 'bg')
    ).toMatchObject({ paint: { 'background-color': '#f5f5f7' } });
  });

  test('syncs GeoJSON sources, reticle marker, and live pings even while MapLibre tiles are loading', async () => {
    mapMocks.styleLoaded = false;

    const { unmount } = render(
      <VisitorMapHud
        data={sampleWebsiteData}
        range="live"
        onRangeChange={vi.fn()}
        live={true}
        onLiveToggle={vi.fn()}
      />
    );

    const visitorsSetData = mapMocks.sourceSetData.get('visitors');
    const radiusSetData = mapMocks.sourceSetData.get('focusRadius');
    expect(visitorsSetData).toBeDefined();
    expect(radiusSetData).toBeDefined();

    visitorsSetData?.mockClear();
    radiusSetData?.mockClear();
    mapMocks.markerSetLngLat.mockClear();
    mapMocks.markerAddTo.mockClear();

    fireEvent.click(screen.getByText('/docs/inicio'));

    expect(visitorsSetData).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'FeatureCollection',
        features: [
          expect.objectContaining({
            properties: expect.objectContaining({
              id: 'ES:madrid:40.42,-3.70',
              selected: 1,
            }),
          }),
        ],
      })
    );
    expect(radiusSetData).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'FeatureCollection',
        features: [
          expect.objectContaining({
            geometry: expect.objectContaining({ type: 'Polygon' }),
          }),
        ],
      })
    );
    expect(mapMocks.markerSetLngLat).toHaveBeenCalledWith([-3.7038, 40.4168]);
    expect(mapMocks.markerAddTo).toHaveBeenCalled();

    await waitFor(() => {
      const livePingsSetData = mapMocks.sourceSetData.get('livePings');
      expect(livePingsSetData).toHaveBeenCalledWith(
        expect.objectContaining({
          type: 'FeatureCollection',
          features: [
            expect.objectContaining({
              geometry: {
                type: 'Point',
                coordinates: [-3.7038, 40.4168],
              },
            }),
          ],
        })
      );
    });

    unmount();
  });

  test('disables time range buttons while a range query is loading', () => {
    const onRangeChange = vi.fn();

    render(
      <VisitorMapHud
        data={sampleWebsiteData}
        range="7d"
        onRangeChange={onRangeChange}
        isRangeLoading={true}
        live={true}
        onLiveToggle={vi.fn()}
      />
    );

    const rangeGroup = screen.getByRole('group', { name: 'Time Range' });
    expect(rangeGroup).toHaveAttribute('aria-busy', 'true');

    for (const label of ['Live', '24H', '7D', '30D']) {
      const btn = within(rangeGroup).getByRole('button', { name: label });
      expect(btn).toBeDisabled();
      fireEvent.click(btn);
    }

    expect(onRangeChange).not.toHaveBeenCalled();
  });

  test('passes the translation function to poster export and uses normalized keys', async () => {
    render(
      <VisitorMapHud
        data={sampleWebsiteData}
        range="24h"
        onRangeChange={vi.fn()}
        live={true}
        onLiveToggle={vi.fn()}
      />
    );

    expect(screen.getByText('Website · 24H')).toBeInTheDocument();
    expect(screen.getByText('Unique Visitors')).toBeInTheDocument();
    expect(screen.getByText('Page Views')).toBeInTheDocument();
    expect(screen.getByText('Real-time Pulse')).toBeInTheDocument();
    expect(screen.getByText('Online')).toBeInTheDocument();
    expect(screen.getByText('2 Countries')).toBeInTheDocument();
    expect(screen.getByText('1 Nodes')).toBeInTheDocument();
    expect(screen.getByText('Bounce 24.5%')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Share' }));

    await waitFor(() => {
      expect(renderVisitorMapPoster).toHaveBeenCalledWith(
        expect.objectContaining({
          t: mockT,
          options: expect.objectContaining({
            viewMode: 'global',
          }),
        })
      );
    });
  });

  test('defaults share poster to standard global view and lets users toggle between Global and Current views', async () => {
    const posterSpy = vi.mocked(renderVisitorMapPoster);
    posterSpy.mockClear();

    render(
      <VisitorMapHud
        data={sampleWebsiteData}
        range="24h"
        onRangeChange={vi.fn()}
        live={true}
        onLiveToggle={vi.fn()}
      />
    );

    // Open share from global map -> defaults to standard global view
    fireEvent.click(screen.getByRole('button', { name: 'Share' }));
    const viewGroup = screen.getByRole('group', { name: 'Map View' });
    const globalBtn = within(viewGroup).getByRole('button', {
      name: /Global/i,
    });
    const currentBtn = within(viewGroup).getByRole('button', {
      name: /Current/i,
    });

    expect(globalBtn).toHaveAttribute('aria-pressed', 'true');
    expect(currentBtn).toHaveAttribute('aria-pressed', 'false');

    await waitFor(() => {
      expect(posterSpy).toHaveBeenLastCalledWith(
        expect.objectContaining({
          options: expect.objectContaining({
            viewMode: 'global',
          }),
        })
      );
    });

    // Switch to Current live view
    fireEvent.click(currentBtn);
    expect(currentBtn).toHaveAttribute('aria-pressed', 'true');

    await waitFor(() => {
      expect(posterSpy).toHaveBeenLastCalledWith(
        expect.objectContaining({
          options: expect.objectContaining({
            viewMode: 'current',
          }),
        })
      );
    });

    // Close modal, lock onto a session node, and reopen share -> defaults to Current view
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    fireEvent.click(screen.getByText('/docs/inicio'));
    fireEvent.click(screen.getByRole('button', { name: 'Share' }));

    const lockedViewGroup = screen.getByRole('group', { name: 'Map View' });
    const lockedGlobalBtn = within(lockedViewGroup).getByRole('button', {
      name: /Global/i,
    });
    const lockedCurrentBtn = within(lockedViewGroup).getByRole('button', {
      name: /Current/i,
    });
    expect(lockedCurrentBtn).toHaveAttribute('aria-pressed', 'true');

    await waitFor(() => {
      expect(posterSpy).toHaveBeenLastCalledWith(
        expect.objectContaining({
          options: expect.objectContaining({
            viewMode: 'current',
          }),
        })
      );
    });

    // Even when locked on a node, user can still switch to Standard Global view
    fireEvent.click(lockedGlobalBtn);
    expect(lockedGlobalBtn).toHaveAttribute('aria-pressed', 'true');

    await waitFor(() => {
      expect(posterSpy).toHaveBeenLastCalledWith(
        expect.objectContaining({
          options: expect.objectContaining({
            viewMode: 'global',
          }),
        })
      );
    });
  });
});
