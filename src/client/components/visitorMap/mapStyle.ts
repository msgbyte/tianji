import type { StyleSpecification } from 'maplibre-gl';
import type { VisitorMapGeoNode, VisitorMapTheme } from './types';

export const OPENFREEMAP_TILE_URL = 'https://tiles.openfreemap.org/planet';

const PALETTES = {
  light: {
    bg: '#f5f5f7',
    waterFar: 'hsl(203, 48%, 80%)',
    water: 'hsl(196, 80%, 70%)',
    waterOpacity: [0.5, 0.62] as const,
    cover: {
      wood: ['hsl(120, 32%, 72%)', 0.45] as const,
      wetland: ['hsl(95, 28%, 78%)', 0.38] as const,
      grass: ['hsl(80, 35%, 82%)', 0.38] as const,
      farmland: ['hsl(62, 40%, 85%)', 0.42] as const,
      sand: ['hsl(40, 28%, 88%)', 0.45] as const,
      ice: ['hsl(210, 25%, 94%)', 0.5] as const,
      rock: ['hsl(40, 20%, 86%)', 0.4] as const,
    },
    fabric: ['hsl(230, 14%, 90%)', 0.6] as const,
    green: ['hsl(100, 58%, 76%)', 0.85] as const,
    built: ['hsl(230, 15%, 86%)', 0.7] as const,
    civic: ['hsl(50, 47%, 81%)', 0.8] as const,
    road: {
      motorway: 'hsl(26, 78%, 76%)',
      trunk: 'hsl(46, 70%, 72%)',
      primary: 'hsl(230, 22%, 74%)',
      secondary: 'hsl(230, 24%, 80%)',
      tertiary: 'hsl(230, 24%, 80%)',
      minor: 'hsl(230, 24%, 84%)',
    },
    opacity: {
      motorway: 1,
      trunk: 1,
      primary: 0.9,
      secondary: 0.8,
      tertiary: 0.6,
      minor: 0.6,
    },
    border: 'hsl(230, 12%, 54%)',
    glow: 'hsl(230, 30%, 60%)',
    dotCore: '#1f9a6d',
    dotHot: '#2563eb',
    dotPeak: '#d97706',
  },
  dark: {
    bg: '#1b2030',
    waterFar: '#243a5e',
    water: '#3f86d1',
    waterOpacity: [0.7, 0.26] as const,
    cover: {
      wood: ['#2a6048', 0.7] as const,
      wetland: ['#2f574a', 0.6] as const,
      grass: ['#35573f', 0.55] as const,
      farmland: ['#46553a', 0.5] as const,
      sand: ['#2f3446', 0.5] as const,
      ice: ['#2a354d', 0.48] as const,
      rock: ['#2f3446', 0.5] as const,
    },
    fabric: ['#2b3148', 0.55] as const,
    green: ['#3f9a5c', 0.34] as const,
    built: ['#8a82ad', 0.28] as const,
    civic: ['#9a93bd', 0.22] as const,
    road: {
      motorway: '#6a9fd8',
      trunk: '#6a9fd8',
      primary: '#6a9fd8',
      secondary: '#6a9fd8',
      tertiary: '#6a9fd8',
      minor: '#6a9fd8',
    },
    opacity: {
      motorway: 0.6,
      trunk: 0.55,
      primary: 0.45,
      secondary: 0.36,
      tertiary: 0.28,
      minor: 0.22,
    },
    border: '#4a7ab5',
    glow: '#6a9fd8',
    dotCore: '#42ba96',
    dotHot: '#7ec0f6',
    dotPeak: '#fe7f23',
  },
};

const zoomRamp = (...stops: (number | string)[]): any => [
  'interpolate',
  ['linear'],
  ['zoom'],
  ...stops,
];

export function buildEmptyFeatureCollection(): GeoJSON.FeatureCollection {
  return { type: 'FeatureCollection', features: [] };
}

export function buildNodesGeoJson(
  nodes: VisitorMapGeoNode[],
  selectedNodeId: string | null
): GeoJSON.FeatureCollection {
  const maxCount = Math.max(1, ...nodes.map((n) => n.count));

  return {
    type: 'FeatureCollection',
    features: nodes.map((node) => ({
      type: 'Feature',
      properties: {
        id: node.id,
        city: node.city || '',
        country: node.country || '',
        count: node.count,
        online: node.online,
        heat: Math.min(1, node.count / maxCount),
        selected: node.id === selectedNodeId ? 1 : 0,
      },
      geometry: {
        type: 'Point',
        coordinates: [node.longitude, node.latitude],
      },
    })),
  };
}

export function buildCirclePolygon(
  longitude: number,
  latitude: number,
  radiusKm: number,
  steps = 64
): GeoJSON.FeatureCollection {
  const safeRadius = Math.max(1, Math.min(radiusKm, 500));
  const points: [number, number][] = [];
  const kmPerDegLat = 110.574;
  const kmPerDegLng = Math.max(
    0.0001,
    111.32 * Math.cos((latitude * Math.PI) / 180)
  );

  for (let i = 0; i <= steps; i++) {
    const angle = (i / steps) * Math.PI * 2;
    points.push([
      longitude + (Math.cos(angle) * safeRadius) / kmPerDegLng,
      latitude + (Math.sin(angle) * safeRadius) / kmPerDegLat,
    ]);
  }

  return {
    type: 'FeatureCollection',
    features: [
      {
        type: 'Feature',
        properties: {},
        geometry: {
          type: 'Polygon',
          coordinates: [points],
        },
      },
    ],
  };
}

export function buildIpdataMapStyle(params: {
  theme: VisitorMapTheme;
  withOpenFreeMap: boolean;
  nodesGeoJson: GeoJSON.FeatureCollection;
  worldGeoJson?: GeoJSON.FeatureCollection | null;
}): StyleSpecification {
  const { theme, withOpenFreeMap, nodesGeoJson, worldGeoJson } = params;
  const palette = PALETTES[theme];
  const isDark = theme === 'dark';
  const emptyFC = buildEmptyFeatureCollection();

  const sources: StyleSpecification['sources'] = {
    visitors: { type: 'geojson', data: nodesGeoJson },
    focusRadius: { type: 'geojson', data: emptyFC },
    livePings: { type: 'geojson', data: emptyFC },
  };

  const layers: StyleSpecification['layers'] = [];

  if (withOpenFreeMap) {
    sources.openmaptiles = {
      type: 'vector',
      url: OPENFREEMAP_TILE_URL,
      attribution:
        '© <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a> contributors',
    };

    const isPoly: any = [
      'in',
      ['geometry-type'],
      ['literal', ['Polygon', 'MultiPolygon']],
    ];
    const isLine: any = [
      'in',
      ['geometry-type'],
      ['literal', ['LineString', 'MultiLineString']],
    ];

    layers.push({
      id: 'bg',
      type: 'background',
      paint: { 'background-color': palette.bg },
    });

    (
      Object.entries(palette.cover) as Array<
        [keyof typeof palette.cover, readonly [string, number]]
      >
    ).forEach(([cls, [color, opacity]]) => {
      layers.push({
        id: `lc-${cls}`,
        type: 'fill',
        source: 'openmaptiles',
        'source-layer': 'landcover',
        maxzoom: 10,
        filter: ['all', isPoly, ['==', ['get', 'class'], cls]],
        paint: {
          'fill-color': color,
          'fill-opacity': zoomRamp(7.5, opacity, 9.5, 0),
          'fill-antialias': false,
        },
      });
    });

    const addLanduse = (
      id: string,
      classes: string[],
      [color, opacity]: readonly [string, number]
    ) => {
      layers.push({
        id,
        type: 'fill',
        source: 'openmaptiles',
        'source-layer': 'landuse',
        minzoom: 7.5,
        filter: ['all', isPoly, ['in', ['get', 'class'], ['literal', classes]]],
        paint: {
          'fill-color': color,
          'fill-opacity': zoomRamp(7.5, 0, 9, opacity),
          'fill-antialias': false,
        },
      });
    };

    addLanduse(
      'lu-fabric',
      ['residential', 'suburb', 'neighbourhood'],
      palette.fabric
    );
    addLanduse(
      'lu-built',
      ['industrial', 'commercial', 'retail', 'railway', 'military', 'quarry'],
      palette.built
    );
    addLanduse(
      'lu-civic',
      ['school', 'university', 'college', 'hospital', 'kindergarten'],
      palette.civic
    );
    addLanduse(
      'lu-green',
      ['cemetery', 'pitch', 'track', 'stadium', 'theme_park', 'zoo'],
      palette.green
    );

    layers.push({
      id: 'lu-park',
      type: 'fill',
      source: 'openmaptiles',
      'source-layer': 'park',
      minzoom: 5,
      filter: isPoly,
      paint: {
        'fill-color': palette.green[0],
        'fill-opacity': zoomRamp(5, isDark ? 0.16 : 0.25, 9, palette.green[1]),
        'fill-antialias': false,
      },
    });

    layers.push(
      {
        id: 'water',
        type: 'fill',
        source: 'openmaptiles',
        'source-layer': 'water',
        filter: ['all', isPoly, ['!=', ['get', 'brunnel'], 'tunnel']],
        paint: {
          'fill-color': zoomRamp(3, palette.waterFar, 10, palette.water),
          'fill-opacity': zoomRamp(
            3,
            palette.waterOpacity[0],
            10,
            palette.waterOpacity[1]
          ),
        },
      },
      {
        id: 'water-line',
        type: 'line',
        source: 'openmaptiles',
        'source-layer': 'waterway',
        minzoom: 8,
        filter: isLine,
        paint: {
          'line-color': palette.water,
          'line-opacity': zoomRamp(8, 0.3, 12, palette.waterOpacity[1]),
          'line-width': zoomRamp(8, 0.4, 12, 1, 15, 2),
        },
      }
    );

    const roadTiers: Array<
      [keyof typeof palette.road, string[], number, number[]]
    > = [
      ['minor', ['minor', 'service', 'track'], 11, [11, 0.3, 12, 0.7, 15, 2.4]],
      ['tertiary', ['tertiary'], 9, [9, 0.3, 12, 1.1, 15, 3]],
      ['secondary', ['secondary'], 8, [8, 0.4, 12, 1.4, 15, 3.6]],
      ['primary', ['primary'], 6, [6, 0.4, 12, 1.8, 15, 4.4]],
      ['trunk', ['trunk'], 5, [5, 0.4, 8, 0.7, 12, 2.2, 15, 5]],
      ['motorway', ['motorway'], 3, [3, 0.5, 8, 0.9, 12, 2.4, 15, 5.5]],
    ];

    roadTiers.forEach(([key, classes, minzoom, widthStops]) => {
      layers.push({
        id: `rd-${key}`,
        type: 'line',
        source: 'openmaptiles',
        'source-layer': 'transportation',
        minzoom,
        filter: ['all', isLine, ['in', ['get', 'class'], ['literal', classes]]],
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: {
          'line-color': palette.road[key],
          'line-opacity': zoomRamp(
            5,
            palette.opacity[key] * 0.45,
            9,
            palette.opacity[key]
          ),
          'line-width': [
            'interpolate',
            ['exponential', 1.5],
            ['zoom'],
            ...widthStops,
          ] as any,
        },
      });
    });

    layers.push(
      {
        id: 'bd-local',
        type: 'line',
        source: 'openmaptiles',
        'source-layer': 'boundary',
        minzoom: 9.5,
        filter: [
          'all',
          ['>=', ['get', 'admin_level'], 6],
          ['!=', ['get', 'maritime'], 1],
        ],
        paint: {
          'line-color': palette.border,
          'line-opacity': 0.32,
          'line-width': 1,
          'line-dasharray': [3, 2],
        },
      },
      {
        id: 'bd-region',
        type: 'line',
        source: 'openmaptiles',
        'source-layer': 'boundary',
        minzoom: 3,
        filter: [
          'all',
          ['>=', ['get', 'admin_level'], 3],
          ['<=', ['get', 'admin_level'], 5],
          ['!=', ['get', 'maritime'], 1],
          ['!=', ['get', 'disputed'], 1],
        ],
        paint: {
          'line-color': palette.border,
          'line-opacity': zoomRamp(3, 0.22, 8, 0.4),
          'line-width': zoomRamp(3, 0.4, 8, 0.8, 12, 1.1),
        },
      },
      {
        id: 'bd-country-glow',
        type: 'line',
        source: 'openmaptiles',
        'source-layer': 'boundary',
        filter: [
          'all',
          ['==', ['get', 'admin_level'], 2],
          ['!=', ['get', 'maritime'], 1],
          ['!=', ['get', 'disputed'], 1],
        ],
        layout: { 'line-join': 'round' },
        paint: {
          'line-color': palette.glow,
          'line-opacity': 0.22,
          'line-blur': 3,
          'line-width': zoomRamp(2, 3, 6, 6, 12, 8),
        },
      },
      {
        id: 'bd-country',
        type: 'line',
        source: 'openmaptiles',
        'source-layer': 'boundary',
        filter: [
          'all',
          ['==', ['get', 'admin_level'], 2],
          ['!=', ['get', 'maritime'], 1],
          ['!=', ['get', 'disputed'], 1],
        ],
        layout: { 'line-join': 'round' },
        paint: {
          'line-color': palette.border,
          'line-opacity': 0.9,
          'line-width': zoomRamp(2, 0.9, 6, 1.6, 12, 2.2),
        },
      }
    );
  } else {
    sources.world = {
      type: 'geojson',
      data: worldGeoJson || emptyFC,
    };
    layers.push(
      {
        id: 'bg',
        type: 'background',
        paint: { 'background-color': isDark ? '#20314f' : '#c6def0' },
      },
      {
        id: 'world-land',
        type: 'fill',
        source: 'world',
        paint: { 'fill-color': palette.bg, 'fill-opacity': 1 },
      },
      {
        id: 'world-glow',
        type: 'line',
        source: 'world',
        paint: {
          'line-color': palette.glow,
          'line-opacity': 0.22,
          'line-blur': 3,
          'line-width': zoomRamp(2, 3, 6, 6),
        },
      },
      {
        id: 'world-border',
        type: 'line',
        source: 'world',
        paint: {
          'line-color': palette.border,
          'line-opacity': 0.9,
          'line-width': zoomRamp(2, 0.9, 6, 1.6),
        },
      }
    );
  }

  layers.push(
    {
      id: 'focus-radius-fill',
      type: 'fill',
      source: 'focusRadius',
      paint: {
        'fill-color': palette.dotCore,
        'fill-opacity': isDark ? 0.1 : 0.12,
      },
    },
    {
      id: 'focus-radius-line',
      type: 'line',
      source: 'focusRadius',
      paint: {
        'line-color': palette.dotCore,
        'line-opacity': 0.72,
        'line-width': 1.4,
        'line-dasharray': [4, 3],
      },
    },
    {
      id: 'visitor-aura',
      type: 'circle',
      source: 'visitors',
      paint: {
        'circle-radius': [
          'interpolate',
          ['linear'],
          ['get', 'heat'],
          0.1,
          13,
          0.55,
          21,
          1,
          30,
        ],
        'circle-color': [
          'interpolate',
          ['linear'],
          ['get', 'heat'],
          0.15,
          palette.dotCore,
          0.65,
          palette.dotHot,
          1,
          palette.dotPeak,
        ],
        'circle-blur': 0.85,
        'circle-opacity': isDark ? 0.46 : 0.34,
      },
    },
    {
      id: 'visitor-ring',
      type: 'circle',
      source: 'visitors',
      paint: {
        'circle-radius': [
          'interpolate',
          ['linear'],
          ['get', 'heat'],
          0.1,
          6,
          0.55,
          9,
          1,
          12.5,
        ],
        'circle-color': 'transparent',
        'circle-stroke-width': ['case', ['==', ['get', 'selected'], 1], 2.2, 1.2],
        'circle-stroke-color': [
          'case',
          ['==', ['get', 'selected'], 1],
          palette.dotCore,
          palette.dotHot,
        ],
        'circle-stroke-opacity': 0.88,
      },
    },
    {
      id: 'visitor-core',
      type: 'circle',
      source: 'visitors',
      paint: {
        'circle-radius': [
          'interpolate',
          ['linear'],
          ['get', 'heat'],
          0.1,
          3.4,
          0.55,
          5,
          1,
          6.6,
        ],
        'circle-color': [
          'interpolate',
          ['linear'],
          ['get', 'heat'],
          0.15,
          palette.dotCore,
          0.65,
          palette.dotHot,
          1,
          palette.dotPeak,
        ],
        'circle-opacity': 0.96,
      },
    },
    {
      id: 'live-ping-rings',
      type: 'circle',
      source: 'livePings',
      paint: {
        'circle-radius': ['get', 'radius'],
        'circle-color': 'transparent',
        'circle-stroke-width': 1.8,
        'circle-stroke-color': palette.dotCore,
        'circle-stroke-opacity': ['get', 'opacity'],
      },
    }
  );

  return {
    version: 8,
    sources,
    layers,
  };
}
