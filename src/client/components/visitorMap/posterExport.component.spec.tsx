import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import type maplibregl from 'maplibre-gl';
import {
  captureStandardGlobalMapCanvas,
  computeStandardGlobalFraming,
  projectPointOnStandardGlobal,
  renderVisitorMapPoster,
  type GlobalMapSnapshot,
} from './posterExport';
import type { PosterRatio, VisitorMapHudData } from './types';

interface MockMapInstance {
  options: Record<string, any>;
  listeners: Map<string, Array<(ev?: any) => void>>;
  canvas: HTMLCanvasElement;
  setStyle: ReturnType<typeof vi.fn>;
  remove: ReturnType<typeof vi.fn>;
  emit: (event: string, payload?: any) => void;
}

const mapHarness = vi.hoisted(() => ({
  instances: [] as MockMapInstance[],
  throwOnConstruct: false,
}));

vi.mock('maplibre-gl', () => {
  class MockMap {
    options: Record<string, any>;
    listeners = new Map<string, Array<(ev?: any) => void>>();
    canvas = document.createElement('canvas');
    setStyle = vi.fn();
    remove = vi.fn();

    constructor(options: Record<string, any>) {
      if (mapHarness.throwOnConstruct) {
        throw new Error('WebGL unavailable');
      }
      this.options = options;
      const w = parseInt(options.container?.style?.width || '1280', 10);
      const h = parseInt(options.container?.style?.height || '720', 10);
      const pr = options.pixelRatio || 1;
      this.canvas.width = Math.round(w * pr);
      this.canvas.height = Math.round(h * pr);
      mapHarness.instances.push(this as unknown as MockMapInstance);
    }

    on(event: string, cb: (ev?: any) => void) {
      const list = this.listeners.get(event) ?? [];
      list.push(cb);
      this.listeners.set(event, list);
    }

    emit(event: string, payload?: any) {
      const list = this.listeners.get(event) ?? [];
      list.forEach((cb) => cb(payload));
    }

    getCanvas() {
      return this.canvas;
    }
  }

  return {
    default: {
      Map: MockMap,
    },
  };
});

function createMock2dContext() {
  const gradient = { addColorStop: vi.fn() };
  return {
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 1,
    globalAlpha: 1,
    font: '',
    textAlign: 'left',
    fillRect: vi.fn(),
    drawImage: vi.fn(),
    createLinearGradient: vi.fn(() => gradient),
    save: vi.fn(),
    restore: vi.fn(),
    beginPath: vi.fn(),
    closePath: vi.fn(),
    moveTo: vi.fn(),
    lineTo: vi.fn(),
    quadraticCurveTo: vi.fn(),
    arc: vi.fn(),
    fill: vi.fn(),
    stroke: vi.fn(),
    fillText: vi.fn(),
    measureText: vi.fn((text: string) => ({ width: text.length * 7 })),
  };
}

const mockT = (text: string, vars?: Record<string, string | number>) => {
  if (!vars) {
    return text;
  }
  return text.replace(/\{\{(\w+)\}\}/g, (_, key) =>
    vars[key] !== undefined ? String(vars[key]) : ''
  );
};

const sampleData: VisitorMapHudData = {
  kind: 'website',
  id: 'web-1',
  title: 'tianji.example.com',
  subtitle: 'Tianji Docs',
  range: '24h',
  startAt: '2026-11-30T00:00:00.000Z',
  endAt: '2026-12-01T00:00:00.000Z',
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
  recentSessions: [],
  rhythm: [
    { date: '2026-11-30T00:00:00.000Z', count: 4 },
    { date: '2026-12-01T00:00:00.000Z', count: 14 },
  ],
  breakdowns: {
    countries: [
      { key: 'ES', label: 'ES', count: 84, nodeId: 'ES:madrid:40.42,-3.70' },
    ],
    secondary: [],
    tertiary: [],
  },
};

describe('posterExport standard global framing and capture', () => {
  let lastCtx: ReturnType<typeof createMock2dContext>;

  beforeEach(() => {
    mapHarness.instances = [];
    mapHarness.throwOnConstruct = false;
    lastCtx = createMock2dContext();
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(() => {
      lastCtx = createMock2dContext();
      return lastCtx as unknown as CanvasRenderingContext2D;
    });
    vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation((cb) => {
      cb(new Blob(['png'], { type: 'image/png' }));
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  test.each<PosterRatio>(['16:9', '4:3', '3:4'])(
    'computes non-repeating full-globe framing for %s without MapLibre clamp clipping',
    (ratio) => {
      const framing = computeStandardGlobalFraming(ratio);
      const worldSize = 512 * Math.pow(2, framing.zoom);

      expect(framing.center[0]).toBe(0);
      expect(framing.cssWidth * framing.pixelRatio).toBe(framing.dstWidth);
      expect(framing.cssHeight * framing.pixelRatio).toBe(framing.dstHeight);
      expect(worldSize).toBeGreaterThanOrEqual(framing.cssWidth);
      expect(worldSize).toBeGreaterThanOrEqual(framing.cssHeight);
      expect(framing.zoom).toBeGreaterThanOrEqual(1);

      if (ratio === '3:4') {
        expect(framing.dstY).toBeGreaterThan(0);
        expect(framing.fadeTopPx).toBeGreaterThan(0);
        expect(framing.fadeBottomPx).toBeGreaterThan(0);
      } else {
        expect(framing.dstY).toBe(0);
        expect(framing.dstHeight).toBe(framing.posterHeight);
      }
    }
  );

  test('projects center and antimeridian coordinates onto the single global view', () => {
    const framing = computeStandardGlobalFraming('16:9');
    const centerPt = projectPointOnStandardGlobal(
      framing.center[0],
      framing.center[1],
      framing
    );
    expect(centerPt.x).toBeCloseTo(framing.posterWidth / 2, 1);
    expect(centerPt.y).toBeCloseTo(framing.posterHeight / 2, 1);

    const westEdge = projectPointOnStandardGlobal(-180, 0, framing);
    const eastEdge = projectPointOnStandardGlobal(180, 0, framing);
    expect(westEdge.x).toBeLessThanOrEqual(0);
    expect(westEdge.x).toBeGreaterThan(-5);
    expect(eastEdge.x).toBeGreaterThanOrEqual(framing.posterWidth);
    expect(eastEdge.x).toBeLessThan(framing.posterWidth + 5);

    const wrappedMadrid = projectPointOnStandardGlobal(
      -3.7038 + 360,
      40.4168,
      framing
    );
    const normalMadrid = projectPointOnStandardGlobal(
      -3.7038,
      40.4168,
      framing
    );
    expect(wrappedMadrid.x).toBeCloseTo(normalMadrid.x, 4);
    expect(wrappedMadrid.y).toBeCloseTo(normalMadrid.y, 4);
  });

  test('captures offscreen standard global map with renderWorldCopies disabled and cleans up safely', async () => {
    const capturePromise = captureStandardGlobalMapCanvas({
      ratio: '16:9',
      theme: 'dark',
      nodes: sampleData.nodes,
      selectedNodeId: null,
      withOpenFreeMap: true,
    });

    expect(mapHarness.instances).toHaveLength(1);
    const instance = mapHarness.instances[0];
    expect(instance.options.renderWorldCopies).toBe(false);
    expect(instance.options.interactive).toBe(false);
    expect(instance.options.fadeDuration).toBe(0);
    expect(instance.options.preserveDrawingBuffer).toBe(true);
    expect(instance.options.center).toEqual([0, 18]);

    instance.emit('idle');
    const snapshot = await capturePromise;

    expect(snapshot).not.toBeNull();
    expect(snapshot?.canvas.width).toBe(1920);
    expect(snapshot?.canvas.height).toBe(1080);
    // Destruction is deferred past the idle stack frame
    expect(instance.remove).not.toHaveBeenCalled();

    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(instance.remove).toHaveBeenCalledTimes(1);
    expect(document.body.contains(instance.options.container)).toBe(false);
  });

  test('falls back to world GeoJSON if openmaptiles fails during offscreen capture', async () => {
    const worldGeoJson: GeoJSON.FeatureCollection = {
      type: 'FeatureCollection',
      features: [],
    };
    const capturePromise = captureStandardGlobalMapCanvas({
      ratio: '4:3',
      theme: 'light',
      nodes: sampleData.nodes,
      selectedNodeId: null,
      withOpenFreeMap: true,
      worldGeoJson,
    });

    const instance = mapHarness.instances[0];
    instance.emit('error', { sourceId: 'openmaptiles' });
    expect(instance.setStyle).toHaveBeenCalledTimes(1);

    instance.emit('idle');
    const snapshot = await capturePromise;

    expect(snapshot).not.toBeNull();
    expect(snapshot?.canvas.width).toBe(1440);
    expect(snapshot?.canvas.height).toBe(1080);

    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(instance.remove).toHaveBeenCalledTimes(1);
  });

  test('aborts in-flight offscreen capture and immediately frees resources', async () => {
    const controller = new AbortController();
    const capturePromise = captureStandardGlobalMapCanvas({
      ratio: '16:9',
      theme: 'dark',
      nodes: sampleData.nodes,
      selectedNodeId: null,
      withOpenFreeMap: true,
      signal: controller.signal,
    });

    const instance = mapHarness.instances[0];
    controller.abort();

    const snapshot = await capturePromise;
    expect(snapshot).toBeNull();
    expect(instance.remove).toHaveBeenCalledTimes(1);
    expect(document.body.contains(instance.options.container)).toBe(false);
  });

  test('caches standard global snapshot across HUD option toggles and skips offscreen capture in current mode', async () => {
    const cache = new Map<string, GlobalMapSnapshot>();

    const firstRender = renderVisitorMapPoster({
      map: null,
      data: sampleData,
      theme: 'dark',
      selectedNode: sampleData.nodes[0],
      activeTab: 'countries',
      countryMap: { ES: 'Spain' },
      options: {
        ratio: '16:9',
        viewMode: 'global',
        maskIp: true,
        showFeed: true,
        showRhythm: true,
        showBrand: true,
      },
      t: mockT,
      globalSnapshotCache: cache,
    });

    expect(mapHarness.instances).toHaveLength(1);
    mapHarness.instances[0].emit('idle');
    const result1 = await firstRender;
    expect(result1.width).toBe(1920);
    expect(result1.height).toBe(1080);
    expect(cache.size).toBe(1);

    // Toggling HUD options reuses cached standard global map canvas without spawning another MapLibre instance
    await renderVisitorMapPoster({
      map: null,
      data: sampleData,
      theme: 'dark',
      selectedNode: sampleData.nodes[0],
      activeTab: 'countries',
      countryMap: { ES: 'Spain' },
      options: {
        ratio: '16:9',
        viewMode: 'global',
        maskIp: false,
        showFeed: false,
        showRhythm: false,
        showBrand: false,
      },
      t: mockT,
      globalSnapshotCache: cache,
    });
    expect(mapHarness.instances).toHaveLength(1);

    // Current view mode uses the live map directly without spawning an offscreen map
    const liveCanvas = document.createElement('canvas');
    liveCanvas.width = 1200;
    liveCanvas.height = 800;
    const liveContainer = document.createElement('div');
    const liveMap = {
      getCanvas: () => liveCanvas,
      getContainer: () => liveContainer,
      project: vi.fn(() => ({ x: 500, y: 300 })),
    } as unknown as maplibregl.Map;

    await renderVisitorMapPoster({
      map: liveMap,
      data: sampleData,
      theme: 'dark',
      selectedNode: sampleData.nodes[0],
      activeTab: 'countries',
      countryMap: { ES: 'Spain' },
      options: {
        ratio: '16:9',
        viewMode: 'current',
        maskIp: true,
        showFeed: true,
        showRhythm: true,
        showBrand: true,
      },
      t: mockT,
      globalSnapshotCache: cache,
    });
    expect(mapHarness.instances).toHaveLength(1);
    expect(liveMap.project).toHaveBeenCalledTimes(1);
  });

  test('falls back to live map canvas when offscreen global capture cannot initialize WebGL', async () => {
    mapHarness.throwOnConstruct = true;

    const liveCanvas = document.createElement('canvas');
    liveCanvas.width = 1200;
    liveCanvas.height = 800;
    const liveContainer = document.createElement('div');
    const liveMap = {
      getCanvas: () => liveCanvas,
      getContainer: () => liveContainer,
      project: vi.fn(() => ({ x: 500, y: 300 })),
    } as unknown as maplibregl.Map;

    const res = await renderVisitorMapPoster({
      map: liveMap,
      data: sampleData,
      theme: 'dark',
      selectedNode: null,
      activeTab: 'countries',
      countryMap: { ES: 'Spain' },
      options: {
        ratio: '3:4',
        viewMode: 'global',
        maskIp: true,
        showFeed: true,
        showRhythm: true,
        showBrand: true,
      },
      t: mockT,
    });

    expect(res.width).toBe(1080);
    expect(res.height).toBe(1440);
    expect(lastCtx.drawImage).toHaveBeenCalledWith(
      liveCanvas,
      expect.any(Number),
      expect.any(Number),
      expect.any(Number),
      expect.any(Number),
      0,
      0,
      1080,
      1440
    );
  });

  test('returns null cleanly when fallback world GeoJSON fetch fails', async () => {
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue({ ok: false } as Response);

    const snapshot = await captureStandardGlobalMapCanvas({
      ratio: '16:9',
      theme: 'dark',
      nodes: sampleData.nodes,
      selectedNodeId: null,
      withOpenFreeMap: false,
      worldGeoJson: null,
    });

    expect(snapshot).toBeNull();
    expect(fetchSpy).toHaveBeenCalledWith('/datamaps.world.json', {
      signal: undefined,
    });
    expect(mapHarness.instances).toHaveLength(0);
  });

  test('bounds global snapshot cache size when live nodes change repeatedly', async () => {
    const cache = new Map<string, GlobalMapSnapshot>();

    for (let i = 0; i < 8; i++) {
      const renderPromise = renderVisitorMapPoster({
        map: null,
        data: {
          ...sampleData,
          nodes: [{ ...sampleData.nodes[0], count: 10 + i }],
        },
        theme: 'dark',
        selectedNode: null,
        activeTab: 'countries',
        countryMap: { ES: 'Spain' },
        options: {
          ratio: '16:9',
          viewMode: 'global',
          maskIp: true,
          showFeed: true,
          showRhythm: true,
          showBrand: true,
        },
        t: mockT,
        globalSnapshotCache: cache,
      });

      mapHarness.instances[mapHarness.instances.length - 1].emit('idle');
      await renderPromise;
    }

    expect(cache.size).toBe(6);
  });
});
