import React, {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import maplibregl from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
import dayjs from 'dayjs';
import { useTranslation } from '@i18next-toolkit/react';
import {
  LuArrowLeft,
  LuMaximize2,
  LuMinimize2,
  LuMoon,
  LuShare2,
  LuSun,
} from 'react-icons/lu';
import { useTheme } from '@/store/settings';
import { useCountryMap } from '@/utils/country';
import {
  buildCirclePolygon,
  buildEmptyFeatureCollection,
  buildIpdataMapStyle,
  buildNodesGeoJson,
} from './mapStyle';
import {
  formatCoordPair,
  formatDurationCompact,
  formatRelativeAge,
} from './posterExport';
import { SharePosterModal } from './SharePosterModal';
import type {
  VisitorMapGeoNode,
  VisitorMapHudData,
  VisitorMapRange,
  VisitorMapTheme,
} from './types';
import './VisitorMapHud.css';

interface VisitorMapHudProps {
  data: VisitorMapHudData;
  range: VisitorMapRange;
  onRangeChange: (range: VisitorMapRange) => void;
  isRangeLoading?: boolean;
  live: boolean;
  onLiveToggle: () => void;
  shareUrl?: string;
}

interface TooltipState {
  x: number;
  y: number;
  placeTitle: string;
  countryName: string;
  countNum: number;
  onlineNum: number;
  range: VisitorMapRange;
}

interface LivePing {
  lng: number;
  lat: number;
  startedAt: number;
  duration: number;
}

const RANGE_OPTIONS: VisitorMapRange[] = ['live', '24h', '7d', '30d'];

function computeMapPadding(): maplibregl.PaddingOptions {
  if (typeof window === 'undefined' || window.innerWidth <= 780) {
    return { top: 36, bottom: 36, left: 20, right: 20 };
  }
  const sideW = window.innerWidth <= 1220 ? 330 : 390;
  return { top: 72, bottom: 130, left: sideW, right: sideW };
}

function formatClockNow(): string {
  return dayjs().format('HH:mm:ss');
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function getGeoJsonSource(
  map: maplibregl.Map | null,
  id: string
): maplibregl.GeoJSONSource | undefined {
  if (!map) {
    return undefined;
  }
  try {
    return map.getSource(id) as maplibregl.GeoJSONSource | undefined;
  } catch {
    return undefined;
  }
}

export const VisitorMapHud: React.FC<VisitorMapHudProps> = React.memo(
  ({
    data,
    range,
    onRangeChange,
    isRangeLoading = false,
    live,
    onLiveToggle,
    shareUrl,
  }) => {
    const { t } = useTranslation();
    const appTheme = useTheme();
    const countryMap = useCountryMap() as Record<string, string>;

    const [theme, setTheme] = useState<VisitorMapTheme>(
      appTheme === 'light' ? 'light' : 'dark'
    );
    const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
    const [dimTab, setDimTab] = useState<'countries' | 'secondary' | 'tertiary'>(
      'countries'
    );
    const [shareOpen, setShareOpen] = useState(false);
    const [attribOpen, setAttribOpen] = useState(false);
    const [isFullscreen, setIsFullscreen] = useState(false);
    const [clock, setClock] = useState(formatClockNow);
    const [coordsText, setCoordsText] = useState('LAT 20.0000 · LNG 15.0000 · Z 1.8');
    const [tooltip, setTooltip] = useState<TooltipState | null>(null);

    const containerRef = useRef<HTMLDivElement>(null);
    const mapContainerRef = useRef<HTMLDivElement>(null);
    const labelsRef = useRef<HTMLDivElement>(null);
    const mapRef = useRef<maplibregl.Map | null>(null);
    const reticleRef = useRef<maplibregl.Marker | null>(null);
    const useOpenFreeMapRef = useRef(true);
    const worldGeoJsonRef = useRef<GeoJSON.FeatureCollection | null>(null);
    const renderedLabelsRef = useRef<
      Array<{ el: HTMLSpanElement; ll: [number, number] }>
    >([]);
    const pingsRef = useRef<LivePing[]>([]);
    const pingFrameRef = useRef<number | null>(null);
    const lastRecentIdRef = useRef<string | null>(null);

    const dataRef = useRef(data);
    dataRef.current = data;
    const rangeRef = useRef(range);
    rangeRef.current = range;
    const selectedNodeIdRef = useRef(selectedNodeId);
    selectedNodeIdRef.current = selectedNodeId;
    const countryMapRef = useRef<Record<string, string>>(countryMap);
    countryMapRef.current = countryMap;

    const selectedNode = useMemo(
      () => data.nodes.find((n) => n.id === selectedNodeId) ?? null,
      [data.nodes, selectedNodeId]
    );

    const isWeb = data.kind === 'website';

    // Clear selection if selected node is absent in the new time window
    useEffect(() => {
      if (selectedNodeId && !data.nodes.some((n) => n.id === selectedNodeId)) {
        setSelectedNodeId(null);
        mapRef.current?.flyTo({
          center: [22, 22],
          zoom: 1.85,
          duration: 750,
          essential: true,
        });
      }
    }, [data.nodes, selectedNodeId]);

    // Live clock
    useEffect(() => {
      const timer = window.setInterval(() => setClock(formatClockNow()), 1000);
      return () => window.clearInterval(timer);
    }, []);

    // Fullscreen listener
    useEffect(() => {
      const handleFsChange = () => {
        setIsFullscreen(Boolean(document.fullscreenElement));
      };
      document.addEventListener('fullscreenchange', handleFsChange);
      return () =>
        document.removeEventListener('fullscreenchange', handleFsChange);
    }, []);

    // Close attribution popover on outside click
    useEffect(() => {
      if (!attribOpen) {
        return;
      }
      const close = () => setAttribOpen(false);
      document.addEventListener('click', close);
      return () => document.removeEventListener('click', close);
    }, [attribOpen]);

    const stepLivePings = useCallback((now: number) => {
      pingsRef.current = pingsRef.current.filter(
        (p) => now - p.startedAt < p.duration
      );
      const src = getGeoJsonSource(mapRef.current, 'livePings');
      if (src) {
        src.setData({
          type: 'FeatureCollection',
          features: pingsRef.current.map((p) => {
            const progress = Math.min(1, (now - p.startedAt) / p.duration);
            const ease = 1 - Math.pow(1 - progress, 3);
            return {
              type: 'Feature',
              properties: {
                radius: 6 + ease * 34,
                opacity: (1 - progress) * 0.88,
              },
              geometry: { type: 'Point', coordinates: [p.lng, p.lat] },
            };
          }),
        });
      }
      if (pingsRef.current.length > 0) {
        pingFrameRef.current = requestAnimationFrame(stepLivePings);
      } else {
        pingFrameRef.current = null;
      }
    }, []);

    const triggerLivePing = useCallback(
      (lng: number, lat: number) => {
        pingsRef.current.push({
          lng,
          lat,
          startedAt: performance.now(),
          duration: 1500,
        });
        if (pingFrameRef.current === null) {
          pingFrameRef.current = requestAnimationFrame(stepLivePings);
        }
      },
      [stepLivePings]
    );

    const refreshPlaceLabels = useCallback(() => {
      const map = mapRef.current;
      const host = labelsRef.current;
      const root = containerRef.current;
      if (!map || !host || !root) {
        return;
      }

      const width = root.clientWidth;
      const height = root.clientHeight;
      const z = map.getZoom();
      const blocks = Array.from(
        root.querySelectorAll('.vm-corner, .vm-bc')
      ).map((el) => el.getBoundingClientRect());
      const curNodes = dataRef.current.nodes;
      const curSelected =
        curNodes.find((n) => n.id === selectedNodeIdRef.current) ?? null;

      const seen = new Set<string>();
      const cands: Array<{
        name: string;
        kind: 'country' | 'region' | 'city';
        tier: number;
        rank: number;
        ll: [number, number];
      }> = [];

      if (useOpenFreeMapRef.current) {
        try {
          if (map.getSource('openmaptiles')) {
            const features = map.querySourceFeatures('openmaptiles', {
              sourceLayer: 'place',
            });
            for (const feature of features) {
              const props = feature.properties;
              if (!props || feature.geometry.type !== 'Point') {
                continue;
              }
              const name = String(props['name:en'] || props.name || '');
              if (!name) {
                continue;
              }
              const cls = String(props.class || '');
              const tier =
                cls === 'country'
                  ? 0
                  : cls === 'state' || cls === 'province'
                    ? 1
                    : cls === 'city'
                      ? 2
                      : cls === 'town'
                        ? 3
                        : 9;
              if (tier === 9) {
                continue;
              }
              if (tier === 0 && z > 6.5) {
                continue;
              }
              if (tier === 1 && (z < 4 || z > 9)) {
                continue;
              }
              if (tier === 2 && z < 3.5) {
                continue;
              }
              if (tier === 3 && z < 8.5) {
                continue;
              }
              const key = `${name.toLowerCase()}|${tier}`;
              if (seen.has(key)) {
                continue;
              }
              seen.add(key);
              if (
                curSelected?.city &&
                name.toLowerCase() === curSelected.city.toLowerCase()
              ) {
                continue;
              }
              const coords = feature.geometry.coordinates as [number, number];
              cands.push({
                name,
                kind: tier === 0 ? 'country' : tier === 1 ? 'region' : 'city',
                tier,
                rank: Number(props.rank || 10),
                ll: coords,
              });
            }
          }
        } catch {
          // Ignore source query error during style transitions
        }
      }

      curNodes.slice(0, 24).forEach((node) => {
        if (curSelected && node.id === curSelected.id) {
          return;
        }
        const label = node.city || node.country;
        if (!label) {
          return;
        }
        const key = `${label.toLowerCase()}|2`;
        if (seen.has(key)) {
          return;
        }
        seen.add(key);
        cands.push({
          name: label,
          kind: 'city',
          tier: 1.5,
          rank: 1,
          ll: [node.longitude, node.latitude],
        });
      });

      cands.sort((a, b) => a.tier - b.tier || a.rank - b.rank);
      const cap = z < 4 ? 18 : z < 8 ? 32 : 48;
      const sep = z < 6 ? 128 : 108;
      const kept: Array<{
        c: (typeof cands)[number];
        pt: { x: number; y: number };
      }> = [];

      for (const c of cands) {
        const pt = map.project(c.ll);
        if (pt.x < 18 || pt.x > width - 85 || pt.y < 18 || pt.y > height - 30) {
          continue;
        }
        if (
          blocks.some(
            (b) =>
              pt.x > b.left - 10 &&
              pt.x < b.right + 10 &&
              pt.y > b.top - 10 &&
              pt.y < b.bottom + 10
          )
        ) {
          continue;
        }
        if (
          kept.some(
            (k) => Math.abs(k.pt.x - pt.x) < sep && Math.abs(k.pt.y - pt.y) < 24
          )
        ) {
          continue;
        }
        kept.push({ c, pt });
        if (kept.length >= cap) {
          break;
        }
      }

      host.textContent = '';
      renderedLabelsRef.current = kept.map(({ c, pt }) => {
        const span = document.createElement('span');
        span.className = `vm-place-label vm-place-label--${c.kind}`;
        span.textContent = c.name;
        span.style.transform = `translate(${Math.round(pt.x + 8)}px,${Math.round(pt.y - 7)}px)`;
        host.appendChild(span);
        return { el: span, ll: c.ll };
      });
    }, []);

    const syncPlaceLabelPositions = useCallback(() => {
      const map = mapRef.current;
      if (!map) {
        return;
      }
      for (const item of renderedLabelsRef.current) {
        const pt = map.project(item.ll);
        item.el.style.transform = `translate(${Math.round(pt.x + 8)}px,${Math.round(pt.y - 7)}px)`;
      }
    }, []);

    const syncMapData = useCallback(
      (nodes: VisitorMapGeoNode[], focusId: string | null) => {
        const map = mapRef.current;
        if (!map) {
          return;
        }

        const visitorsSrc = getGeoJsonSource(map, 'visitors');
        visitorsSrc?.setData(buildNodesGeoJson(nodes, focusId));

        const focused = nodes.find((n) => n.id === focusId) ?? null;
        const radiusSrc = getGeoJsonSource(map, 'focusRadius');
        radiusSrc?.setData(
          focused
            ? buildCirclePolygon(
                focused.longitude,
                focused.latitude,
                focused.accuracyRadius ?? 15
              )
            : buildEmptyFeatureCollection()
        );

        if (reticleRef.current) {
          reticleRef.current.remove();
          reticleRef.current = null;
        }

        if (focused) {
          const el = document.createElement('div');
          el.className = 'vm-reticle-pin';
          const placeTitle = [focused.city, focused.country]
            .filter(Boolean)
            .join(', ');
          el.innerHTML =
            '<svg class="vm-reticle-svg" viewBox="-34 -34 68 68" width="68" height="68" aria-hidden="true">' +
            '<circle r="18" fill="currentColor" opacity="0.12"/>' +
            '<line x1="-32" y1="0" x2="-15" y2="0" stroke="currentColor" stroke-width="1.2" opacity="0.72"/>' +
            '<line x1="15" y1="0" x2="32" y2="0" stroke="currentColor" stroke-width="1.2" opacity="0.72"/>' +
            '<line x1="0" y1="-32" x2="0" y2="-15" stroke="currentColor" stroke-width="1.2" opacity="0.72"/>' +
            '<line x1="0" y1="15" x2="0" y2="32" stroke="currentColor" stroke-width="1.2" opacity="0.72"/>' +
            '<circle r="11" stroke="currentColor" stroke-width="1.2" fill="none" opacity="0.7"/>' +
            '<circle r="3" fill="currentColor"/>' +
            '</svg>' +
            `<div class="vm-reticle-tag"><b>${escapeHtml(placeTitle || t('Locked Node'))}</b><span>${escapeHtml(formatCoordPair(focused.latitude, focused.longitude))}</span></div>`;

          reticleRef.current = new maplibregl.Marker({
            element: el,
            anchor: 'center',
          })
            .setLngLat([focused.longitude, focused.latitude])
            .addTo(map);
        }
      },
      [t]
    );

    const focusNodeById = useCallback(
      (nodeId: string | null | undefined) => {
        if (!nodeId) {
          return;
        }
        const node = dataRef.current.nodes.find((n) => n.id === nodeId);
        if (!node) {
          return;
        }
        setSelectedNodeId(node.id);
        const map = mapRef.current;
        if (map) {
          const targetZoom = useOpenFreeMapRef.current ? 10.6 : 4.8;
          map.flyTo({
            center: [node.longitude, node.latitude],
            zoom: Math.max(map.getZoom(), targetZoom),
            duration: 950,
            essential: true,
          });
        }
        triggerLivePing(node.longitude, node.latitude);
      },
      [triggerLivePing]
    );

    const resetToGlobal = useCallback(() => {
      setSelectedNodeId(null);
      mapRef.current?.flyTo({
        center: [22, 22],
        zoom: 1.85,
        duration: 850,
        essential: true,
      });
    }, []);

    const toggleFullscreen = useCallback(() => {
      const target = containerRef.current ?? document.documentElement;
      if (!document.fullscreenElement) {
        target.requestFullscreen?.().catch(() => {});
      } else {
        document.exitFullscreen?.().catch(() => {});
      }
    }, []);

    // Initialize MapLibre instance once
    useEffect(() => {
      const mapHost = mapContainerRef.current;
      if (!mapHost) {
        return;
      }

      const map = new maplibregl.Map({
        container: mapHost,
        style: buildIpdataMapStyle({
          theme,
          withOpenFreeMap: true,
          nodesGeoJson: buildNodesGeoJson(
            dataRef.current.nodes,
            selectedNodeIdRef.current
          ),
        }),
        center: [22, 22],
        zoom: 1.85,
        minZoom: 1,
        maxZoom: 15,
        attributionControl: false,
        dragRotate: false,
        pitchWithRotate: false,
        touchPitch: false,
        preserveDrawingBuffer: true,
      });

      mapRef.current = map;
      map.setPadding(computeMapPadding());

      let fellBack = false;
      map.on('error', (ev: any) => {
        if (fellBack || !ev || ev.sourceId !== 'openmaptiles') {
          return;
        }
        fellBack = true;
        useOpenFreeMapRef.current = false;
        fetch('/datamaps.world.json')
          .then((res) => (res.ok ? res.json() : null))
          .then((geo) => {
            worldGeoJsonRef.current = geo;
            if (!mapRef.current) {
              return;
            }
            mapRef.current.setStyle(
              buildIpdataMapStyle({
                theme,
                withOpenFreeMap: false,
                nodesGeoJson: buildNodesGeoJson(
                  dataRef.current.nodes,
                  selectedNodeIdRef.current
                ),
                worldGeoJson: geo,
              })
            );
          })
          .catch(() => {});
      });

      const handleResize = () => {
        map.setPadding(computeMapPadding());
        refreshPlaceLabels();
      };
      window.addEventListener('resize', handleResize);

      map.on('mousemove', (e) => {
        setCoordsText(
          `LAT ${e.lngLat.lat.toFixed(4)} · LNG ${e.lngLat.lng.toFixed(4)} · Z ${map.getZoom().toFixed(1)}`
        );
        const hits = map.queryRenderedFeatures(e.point, {
          layers: ['visitor-core', 'visitor-ring'],
        });
        if (hits.length > 0) {
          map.getCanvas().style.cursor = 'pointer';
          const props = hits[0].properties as Record<string, any>;
          const countryCode = String(props.country || '');
          const countryName = countryMapRef.current[countryCode] || countryCode;
          const title = [props.city, countryName].filter(Boolean).join(', ');
          const onlineNum = Number(props.online || 0);
          const countNum = Number(props.count || 0);
          setTooltip({
            x: e.originalEvent.clientX,
            y: e.originalEvent.clientY,
            placeTitle: title,
            countryName,
            countNum,
            onlineNum,
            range: rangeRef.current,
          });
        } else {
          map.getCanvas().style.cursor = '';
          setTooltip(null);
        }
      });

      map.on('mouseout', () => setTooltip(null));

      map.on('click', (e) => {
        const hits = map.queryRenderedFeatures(e.point, {
          layers: ['visitor-core', 'visitor-ring', 'visitor-aura'],
        });
        if (hits.length > 0) {
          const hitId = String((hits[0].properties as Record<string, any>).id);
          focusNodeById(hitId);
        }
      });

      map.on('move', syncPlaceLabelPositions);
      map.on('idle', refreshPlaceLabels);
      map.on('style.load', () => {
        syncMapData(dataRef.current.nodes, selectedNodeIdRef.current);
        refreshPlaceLabels();
      });
      map.on('load', () => {
        syncMapData(dataRef.current.nodes, selectedNodeIdRef.current);
        refreshPlaceLabels();
        const first = dataRef.current.nodes[0];
        if (first) {
          triggerLivePing(first.longitude, first.latitude);
        }
      });

      return () => {
        window.removeEventListener('resize', handleResize);
        if (pingFrameRef.current !== null) {
          cancelAnimationFrame(pingFrameRef.current);
          pingFrameRef.current = null;
        }
        reticleRef.current?.remove();
        reticleRef.current = null;
        map.remove();
        mapRef.current = null;
      };
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    // Restyle map when theme changes
    const prevThemeRef = useRef<VisitorMapTheme>(theme);
    useEffect(() => {
      if (prevThemeRef.current === theme) {
        return;
      }
      prevThemeRef.current = theme;
      const map = mapRef.current;
      if (!map) {
        return;
      }
      map.setStyle(
        buildIpdataMapStyle({
          theme,
          withOpenFreeMap: useOpenFreeMapRef.current,
          nodesGeoJson: buildNodesGeoJson(data.nodes, selectedNodeId),
          worldGeoJson: worldGeoJsonRef.current,
        })
      );
    }, [theme, data.nodes, selectedNodeId, syncMapData, refreshPlaceLabels]);

    // Sync geo nodes & selection whenever range/data/selection changes
    useEffect(() => {
      syncMapData(data.nodes, selectedNodeId);
      refreshPlaceLabels();
    }, [data.nodes, selectedNodeId, syncMapData, refreshPlaceLabels]);

    // Trigger live ripple when a fresher session arrives during live polling
    useEffect(() => {
      const newest = data.recentSessions[0];
      if (!newest) {
        return;
      }
      if (lastRecentIdRef.current && lastRecentIdRef.current !== newest.id) {
        if (newest.longitude != null && newest.latitude != null) {
          triggerLivePing(newest.longitude, newest.latitude);
        }
      }
      lastRecentIdRef.current = newest.id;
    }, [data.recentSessions, triggerLivePing]);

    // Keyboard shortcuts (S = share poster, F = fullscreen, Esc = close/global)
    useEffect(() => {
      const onKeyDown = (e: KeyboardEvent) => {
        const tag = (e.target as HTMLElement | null)?.tagName;
        if (tag && /^(INPUT|TEXTAREA|SELECT)$/.test(tag)) {
          return;
        }
        if (e.key === 'Escape') {
          if (shareOpen) {
            setShareOpen(false);
          } else if (selectedNodeId) {
            resetToGlobal();
          }
        } else if (
          (e.key === 's' || e.key === 'S') &&
          !e.metaKey &&
          !e.ctrlKey
        ) {
          e.preventDefault();
          setShareOpen((prev) => !prev);
        } else if (
          (e.key === 'f' || e.key === 'F') &&
          !e.metaKey &&
          !e.ctrlKey &&
          !shareOpen
        ) {
          e.preventDefault();
          toggleFullscreen();
        }
      };

      window.addEventListener('keydown', onKeyDown);
      return () => window.removeEventListener('keydown', onKeyDown);
    }, [shareOpen, selectedNodeId, resetToGlobal, toggleFullscreen]);

    // Derived rhythm SVG path
    const rhythmStats = useMemo(() => {
      const pts = data.rhythm;
      const values = pts.map((p) => p.count);
      const peak = values.length > 0 ? Math.max(...values) : 0;
      const avg =
        values.length > 0
          ? Math.round(values.reduce((sum, v) => sum + v, 0) / values.length)
          : 0;
      const w = 540;
      const h = 32;
      const min = values.length > 0 ? Math.min(...values) : 0;
      const max = peak;
      const span = max - min || 1;
      const coords = (values.length > 0 ? values : [0, 0]).map((v, i, arr) => [
        (i / Math.max(1, arr.length - 1)) * w,
        h - 4 - ((v - min) / span) * (h - 9),
      ]);
      const linePath = coords
        .map((p, i) => `${i === 0 ? 'M' : 'L'}${p[0].toFixed(1)},${p[1].toFixed(1)}`)
        .join(' ');
      const areaPath = `${linePath} L${w},${h} L0,${h} Z`;
      const last = coords[coords.length - 1];

      const fmt = range === 'live' || range === '24h' ? 'HH:mm' : 'MMM DD';
      const axis =
        pts.length >= 2
          ? [
              dayjs(pts[0].date).format(fmt),
              dayjs(pts[Math.floor(pts.length / 3)].date).format(fmt),
              dayjs(pts[Math.floor((pts.length * 2) / 3)].date).format(fmt),
              t('Now'),
            ]
          : ['—', t('Now')];

      return { peak, avg, linePath, areaPath, last, axis };
    }, [data.rhythm, range, t]);

    const resolvedShareUrl =
      shareUrl ||
      (typeof window !== 'undefined' ? window.location.href : '');

    const breakdownItems = data.breakdowns[dimTab];
    const topBreakdownCount = Math.max(1, breakdownItems[0]?.count ?? 1);

    const statusBadges = useMemo(() => {
      if (!selectedNode) {
        if (isWeb) {
          return [
            {
              text: t('{{num}} Countries', { num: data.summary.countries }),
              tone: 'accent' as const,
            },
            {
              text: t('{{num}} Nodes', { num: data.nodes.length }),
              tone: 'ok' as const,
            },
            ...(data.summary.bounceRate != null
              ? [
                  {
                    text: t('Bounce {{rate}}%', {
                      rate: data.summary.bounceRate,
                    }),
                    tone: 'neutral' as const,
                  },
                ]
              : []),
          ];
        }
        return [
          ...(data.summary.topVersion
            ? [
                {
                  text: `${data.summary.topVersion}${
                    data.summary.topVersionPercent != null
                      ? ` · ${data.summary.topVersionPercent}%`
                      : ''
                  }`,
                  tone: 'ok' as const,
                },
              ]
            : []),
          ...data.summary.topOsShares.slice(0, 2).map((os) => ({
            text: `${os.name} ${os.percent}%`,
            tone: 'accent' as const,
          })),
          {
            text: t('{{num}} Countries', { num: data.summary.countries }),
            tone: 'neutral' as const,
          },
        ];
      }

      if (isWeb) {
        return [
          selectedNode.browser && {
            text: selectedNode.browser,
            tone: 'accent' as const,
          },
          selectedNode.os && {
            text: [selectedNode.os, selectedNode.osVersion]
              .filter(Boolean)
              .join(' '),
            tone: 'neutral' as const,
          },
          selectedNode.device && {
            text: selectedNode.device,
            tone: 'ok' as const,
          },
          selectedNode.language && {
            text: selectedNode.language,
            tone: 'neutral' as const,
          },
        ].filter(Boolean) as Array<{
          text: string;
          tone: 'ok' | 'accent' | 'neutral';
        }>;
      }

      return [
        selectedNode.os && {
          text: [selectedNode.os, selectedNode.osVersion]
            .filter(Boolean)
            .join(' '),
          tone: 'accent' as const,
        },
        selectedNode.version && {
          text: `APP ${selectedNode.version}`,
          tone: 'ok' as const,
        },
        selectedNode.sdkVersion && {
          text: `SDK ${selectedNode.sdkVersion}`,
          tone: 'neutral' as const,
        },
        selectedNode.language && {
          text: selectedNode.language,
          tone: 'neutral' as const,
        },
      ].filter(Boolean) as Array<{
        text: string;
        tone: 'ok' | 'accent' | 'neutral';
      }>;
    }, [selectedNode, isWeb, data.summary, data.nodes.length, t]);

    const selectedCountryLabel = selectedNode?.country
      ? countryMap[selectedNode.country] || selectedNode.country
      : t('Unknown');

    const titleActions = (
      <div className="vm-action-group">
        <button
          type="button"
          className="vm-sq-btn is-share"
          title={t('Share snapshot image (S)')}
          onClick={() => setShareOpen(true)}
        >
          <LuShare2 size={13} />
          <span>{t('Share')}</span>
        </button>
        <button
          type="button"
          className="vm-sq-btn is-icon"
          aria-label={t('Toggle fullscreen')}
          title={t('Toggle fullscreen (F)')}
          onClick={toggleFullscreen}
        >
          {isFullscreen ? <LuMinimize2 size={13} /> : <LuMaximize2 size={13} />}
        </button>
        <button
          type="button"
          className="vm-sq-btn is-icon"
          aria-label={t('Toggle theme')}
          title={t('Toggle map theme')}
          onClick={() => setTheme((prev) => (prev === 'dark' ? 'light' : 'dark'))}
        >
          {theme === 'dark' ? <LuSun size={13} /> : <LuMoon size={13} />}
        </button>
      </div>
    );

    return (
      <div
        ref={containerRef}
        className="tianji-visitor-hud"
        data-vm-theme={theme}
      >
        <div className="vm-map-stage">
          <div
            ref={mapContainerRef}
            className="vm-map-canvas"
            role="region"
            aria-label={t('Global Visitor Map')}
          />
        </div>

        <div className="vm-scrim vm-scrim-top" aria-hidden="true" />
        <div className="vm-scrim vm-scrim-bottom" aria-hidden="true" />
        <div className="vm-fade vm-fade-l" aria-hidden="true" />
        <div className="vm-fade vm-fade-r" aria-hidden="true" />
        <div className="vm-fade-b" aria-hidden="true" />
        <div ref={labelsRef} className="vm-labels" aria-hidden="true" />

        <main className="vm-hud-layer">
          {/* TOP-LEFT HUD */}
          <section className="vm-corner vm-tl" aria-live="polite">
            {!selectedNode ? (
              <>
                <div className="vm-eyebrow">
                  <span className="vm-brand-inline">
                    <span className="vm-brand-dot" />
                    TIANJI
                  </span>
                  <span>
                    {isWeb ? t('Website') : t('Application')} ·{' '}
                    {range === 'live' ? t('Live') : range.toUpperCase()}
                  </span>
                </div>
                <div className="vm-title-row">
                  <h1 className="vm-title" title={data.title}>
                    {data.title}
                  </h1>
                  {titleActions}
                </div>
                <div className="vm-sub">{data.subtitle}</div>
                <div className="vm-kv-grid">
                  <div className="vm-kv-item">
                    <b>{data.summary.visitors.toLocaleString('en-US')}</b>
                    <span>
                      {isWeb ? t('Unique Visitors') : t('Active Sessions')}
                    </span>
                  </div>
                  <div className="vm-kv-item">
                    <b className="is-accent">
                      {data.summary.events.toLocaleString('en-US')}
                    </b>
                    <span>{isWeb ? t('Page Views') : t('Tracked Events')}</span>
                  </div>
                  {isWeb ? (
                    <>
                      <div className="vm-kv-item">
                        <b>
                          {data.summary.bounceRate != null
                            ? `${data.summary.bounceRate}%`
                            : '—'}
                        </b>
                        <span>{t('Bounce Rate')}</span>
                      </div>
                      <div className="vm-kv-item">
                        <b className="is-ok">
                          {formatDurationCompact(data.summary.avgDurationSec)}
                        </b>
                        <span>{t('Avg Duration')}</span>
                      </div>
                    </>
                  ) : (
                    <>
                      <div className="vm-kv-item">
                        <b>{data.summary.topVersion || '—'}</b>
                        <span>{t('Top Version')}</span>
                      </div>
                      <div className="vm-kv-item">
                        <b className="is-ok">{data.summary.countries}</b>
                        <span>{t('Countries')}</span>
                      </div>
                    </>
                  )}
                </div>
              </>
            ) : (
              <>
                <div className="vm-eyebrow">
                  <span className="vm-brand-inline">
                    <span className="vm-brand-dot" />
                    {t('Locked')} · {selectedNode.country || '—'}
                  </span>
                  <button
                    type="button"
                    className="vm-back-chip"
                    onClick={resetToGlobal}
                  >
                    <LuArrowLeft size={11} />
                    <span>{t('Global')}</span>
                  </button>
                </div>
                <div className="vm-title-row">
                  <h1
                    className="vm-title is-mono"
                    title={selectedNode.ip || selectedNode.city || ''}
                  >
                    {selectedNode.ip || selectedNode.city || selectedCountryLabel}
                  </h1>
                  {titleActions}
                </div>
                <div className="vm-sub">
                  {[
                    selectedNode.city,
                    selectedNode.subdivision1,
                    selectedCountryLabel,
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                </div>
                <p className="vm-summary">
                  {isWeb
                    ? t(
                        'Recent session from {{place}} viewing {{path}}.',
                        {
                          place: selectedNode.city || selectedCountryLabel,
                          path: selectedNode.urlPath || '/',
                        }
                      )
                    : t(
                        'Recent mobile session from {{place}} on {{screen}}.',
                        {
                          place: selectedNode.city || selectedCountryLabel,
                          screen:
                            selectedNode.screenName ||
                            selectedNode.eventName ||
                            t('App'),
                        }
                      )}
                </p>
                <div className="vm-kv-grid">
                  <div className="vm-kv-item">
                    <b className="is-ok">
                      {formatCoordPair(
                        selectedNode.latitude,
                        selectedNode.longitude
                      )}
                    </b>
                    <span>{t('Coordinates')}</span>
                  </div>
                  <div className="vm-kv-item">
                    <b>
                      {selectedNode.accuracyRadius != null
                        ? `±${selectedNode.accuracyRadius} km`
                        : '—'}
                    </b>
                    <span>{t('Accuracy Radius')}</span>
                  </div>
                </div>
              </>
            )}
          </section>

          {/* TOP-RIGHT HUD */}
          <section className="vm-corner vm-tr" aria-live="polite">
            <div className="vm-eyebrow">
              <button
                type="button"
                className={`vm-ghost-btn${live ? ' is-live' : ''}`}
                aria-pressed={live}
                onClick={onLiveToggle}
              >
                <span
                  className={`vm-pulse-dot${live ? '' : ' is-paused'}`}
                />
                <span>{live ? t('Live') : t('Paused')}</span>
              </button>
              <span className="vm-clock">{clock}</span>
              <span>
                {selectedNode
                  ? `${selectedNode.city || selectedNode.country || t('Node')} · ${
                      range === 'live' ? t('Live') : range.toUpperCase()
                    }`
                  : t('Real-time Pulse')}
              </span>
            </div>
            <div className="vm-hero-metric">
              <span
                className={`vm-hero-num${selectedNode ? ' is-accent' : ''}`}
              >
                {(selectedNode
                  ? selectedNode.count
                  : data.summary.online
                ).toLocaleString('en-US')}
              </span>
              <span
                className={`vm-hero-unit${selectedNode ? ' is-accent' : ''}`}
              >
                {selectedNode ? t('Sessions') : t('Online')}
              </span>
            </div>
            {statusBadges.length > 0 && (
              <div className="vm-badges">
                {statusBadges.map((badge) => (
                  <span
                    key={badge.text}
                    className={`vm-badge vm-badge--${badge.tone}`}
                  >
                    {badge.text}
                  </span>
                ))}
              </div>
            )}
          </section>

          {/* BOTTOM-LEFT HUD: Recent Sessions */}
          <section className="vm-corner vm-bl">
            <div className="vm-eyebrow">
              <span>{t('Recent Sessions · Click to Locate')}</span>
              <span>
                {t('{{num}} Recent', {
                  num: Math.min(5, data.recentSessions.length),
                })}
              </span>
            </div>
            <div className="vm-feed-list">
              {data.recentSessions.length === 0 ? (
                <div className="vm-feed-empty">
                  {t('No sessions recorded in this time range.')}
                </div>
              ) : (
                data.recentSessions.slice(0, 5).map((item) => {
                  const isSelected = Boolean(
                    item.nodeId && item.nodeId === selectedNodeId
                  );
                  const primary = isWeb
                    ? item.urlPath || '/'
                    : item.screenName || item.eventName || t('Session');
                  const meta = isWeb
                    ? [item.browser, item.os, item.referrerDomain]
                        .filter(Boolean)
                        .join(' · ')
                    : [
                        [item.os, item.osVersion].filter(Boolean).join(' '),
                        item.version,
                        item.eventName,
                      ]
                        .filter(Boolean)
                        .join(' · ');
                  const place =
                    item.city ||
                    (item.country && countryMap[item.country]) ||
                    t('Unknown');

                  return (
                    <button
                      key={item.id}
                      type="button"
                      className={`vm-feed-row${isSelected ? ' is-selected' : ''}`}
                      disabled={!item.nodeId}
                      onClick={() => focusNodeById(item.nodeId)}
                    >
                      <span className="vm-feed-cc">
                        {(item.country || '--').toUpperCase()}
                      </span>
                      <span className="vm-feed-main">
                        <span className="vm-feed-top">
                          <span>{place}</span>
                          <span className="vm-feed-path">{primary}</span>
                        </span>
                        <span className="vm-feed-meta">{meta || '—'}</span>
                      </span>
                      <span className="vm-feed-time">
                        {formatRelativeAge(item.createdAt)}
                      </span>
                    </button>
                  );
                })
              )}
            </div>
          </section>

          {/* BOTTOM-CENTER HUD: Understated Traffic Rhythm */}
          <section className="vm-bc" aria-live="polite">
            <div className="vm-rhythm-header">
              <div className="vm-rhythm-left">
                <span>{t('Traffic Rhythm')}</span>
                <span className="vm-rhythm-stat">
                  {t('Peak')}{' '}
                  <strong>{rhythmStats.peak.toLocaleString('en-US')}</strong>
                </span>
                <span className="vm-rhythm-stat">
                  {t('Avg')} {rhythmStats.avg.toLocaleString('en-US')}
                </span>
              </div>
              <div
                className="vm-rhythm-ranges"
                role="group"
                aria-label={t('Time Range')}
                aria-busy={isRangeLoading || undefined}
              >
                {RANGE_OPTIONS.map((opt) => (
                  <button
                    key={opt}
                    type="button"
                    className="vm-range-btn"
                    aria-pressed={range === opt}
                    disabled={isRangeLoading}
                    onClick={() => {
                      if (!isRangeLoading && opt !== range) {
                        onRangeChange(opt);
                      }
                    }}
                  >
                    {opt === 'live' ? t('Live') : opt.toUpperCase()}
                  </button>
                ))}
              </div>
            </div>
            <svg
              className="vm-rhythm-svg"
              viewBox="0 0 540 32"
              preserveAspectRatio="none"
              aria-hidden="true"
            >
              <defs>
                <linearGradient id="vmRhythmGrad" x1="0" y1="0" x2="0" y2="1">
                  <stop
                    offset="0%"
                    stopColor="var(--vm-ink-muted)"
                    stopOpacity="0.16"
                  />
                  <stop
                    offset="100%"
                    stopColor="var(--vm-ink-muted)"
                    stopOpacity="0"
                  />
                </linearGradient>
              </defs>
              <path d={rhythmStats.areaPath} fill="url(#vmRhythmGrad)" />
              <path
                d={rhythmStats.linePath}
                fill="none"
                stroke="color-mix(in srgb, var(--vm-ink-muted) 68%, var(--vm-ok) 32%)"
                strokeWidth="1.35"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
              <circle
                cx={rhythmStats.last[0]}
                cy={rhythmStats.last[1]}
                r="2.4"
                fill="var(--vm-ok)"
                opacity="0.8"
              />
            </svg>
            <div className="vm-rhythm-axis">
              {rhythmStats.axis.map((label, idx) => (
                <span key={`${label}-${idx}`}>{label}</span>
              ))}
            </div>
          </section>

          {/* BOTTOM-RIGHT HUD: Top Breakdown or Focused Session Fields */}
          <section className="vm-corner vm-br">
            {!selectedNode ? (
              <>
                <div className="vm-eyebrow">
                  <span>{t('Top Breakdown')}</span>
                  <div className="vm-mini-tabs">
                    <button
                      type="button"
                      className="vm-mini-tab"
                      aria-selected={dimTab === 'countries'}
                      onClick={() => setDimTab('countries')}
                    >
                      {t('Countries')}
                    </button>
                    <button
                      type="button"
                      className="vm-mini-tab"
                      aria-selected={dimTab === 'secondary'}
                      onClick={() => setDimTab('secondary')}
                    >
                      {isWeb ? t('Pages') : t('Screens')}
                    </button>
                    <button
                      type="button"
                      className="vm-mini-tab"
                      aria-selected={dimTab === 'tertiary'}
                      onClick={() => setDimTab('tertiary')}
                    >
                      {isWeb ? t('Clients') : t('Versions')}
                    </button>
                  </div>
                </div>
                <div className="vm-rank-list">
                  {breakdownItems.length === 0 ? (
                    <div className="vm-feed-empty">
                      {t('No data in this time range.')}
                    </div>
                  ) : (
                    breakdownItems.slice(0, 5).map((item) => {
                      const pct = Math.max(
                        6,
                        Math.round((item.count / topBreakdownCount) * 100)
                      );
                      const isCountry = dimTab === 'countries';
                      return (
                        <button
                          key={item.key}
                          type="button"
                          className="vm-rank-row"
                          disabled={!item.nodeId}
                          onClick={() => focusNodeById(item.nodeId)}
                        >
                          <div className="vm-rank-top">
                            <span className="vm-rank-name">
                              {isCountry ? (
                                <>
                                  <code>{item.key}</code> ·{' '}
                                  {countryMap[item.key] || item.label}
                                </>
                              ) : (
                                item.label
                              )}
                            </span>
                            <span className="vm-rank-val">
                              {item.count.toLocaleString('en-US')}
                            </span>
                          </div>
                          <div className="vm-rank-bar">
                            <div
                              className="vm-rank-fill"
                              style={{ width: `${pct}%` }}
                            />
                          </div>
                        </button>
                      );
                    })
                  )}
                </div>
              </>
            ) : (
              <>
                <div className="vm-eyebrow">
                  <span>
                    {isWeb ? t('Session Telemetry') : t('App Session Telemetry')}
                  </span>
                </div>
                <div className="vm-kv-grid">
                  {(isWeb
                    ? [
                        { val: selectedNode.urlPath || '/', label: t('Entry URL') },
                        {
                          val: selectedNode.referrerDomain || t('Direct'),
                          label: t('Referrer'),
                        },
                        { val: selectedNode.browser || '—', label: t('Browser') },
                        {
                          val:
                            [selectedNode.os, selectedNode.osVersion]
                              .filter(Boolean)
                              .join(' ') || '—',
                          label: t('OS & Version'),
                        },
                        { val: selectedNode.screen || '—', label: t('Screen') },
                        {
                          val: selectedNode.utmSource || '—',
                          label: t('UTM Source'),
                        },
                      ]
                    : [
                        {
                          val: selectedNode.screenName || '—',
                          label: t('Screen Name'),
                        },
                        {
                          val: selectedNode.eventName || '—',
                          label: t('Event Name'),
                        },
                        {
                          val: selectedNode.version || '—',
                          label: t('App Version'),
                        },
                        {
                          val: selectedNode.sdkVersion || '—',
                          label: t('Tianji SDK'),
                        },
                        {
                          val:
                            [selectedNode.os, selectedNode.osVersion]
                              .filter(Boolean)
                              .join(' ') || '—',
                          label: t('OS & Version'),
                        },
                        {
                          val: selectedNode.language || '—',
                          label: t('Locale'),
                        },
                      ]
                  ).map((field) => (
                    <div key={field.label} className="vm-kv-item">
                      <b>{field.val}</b>
                      <span>{field.label}</span>
                    </div>
                  ))}
                </div>
              </>
            )}
          </section>
        </main>

        {tooltip && (
          <div
            className="vm-tooltip"
            role="tooltip"
            style={{ left: tooltip.x, top: tooltip.y }}
          >
            <strong>
              {tooltip.placeTitle ||
                tooltip.countryName ||
                t('Visitor Cluster')}
            </strong>
            <span>
              {tooltip.onlineNum > 0
                ? t('{{num}} sessions ({{range}}) · {{online}} online', {
                    num: tooltip.countNum.toLocaleString('en-US'),
                    range:
                      tooltip.range === 'live'
                        ? t('Live')
                        : tooltip.range.toUpperCase(),
                    online: tooltip.onlineNum,
                  })
                : t('{{num}} sessions ({{range}})', {
                    num: tooltip.countNum.toLocaleString('en-US'),
                    range:
                      tooltip.range === 'live'
                        ? t('Live')
                        : tooltip.range.toUpperCase(),
                  })}
            </span>
          </div>
        )}

        {/* Whisper-quiet coordinates + collapsible compliant attribution icon */}
        <footer className="vm-micro-footer">
          <span className="vm-coords">{coordsText}</span>
          <span className="vm-attrib-wrap">
            {attribOpen && (
              <span
                className="vm-attrib-pop"
                onClick={(e) => e.stopPropagation()}
              >
                <a
                  href="https://www.openstreetmap.org/copyright"
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  © OpenStreetMap contributors
                </a>{' '}
                ·{' '}
                <a
                  href="https://openfreemap.org"
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  OpenFreeMap
                </a>
              </span>
            )}
            <button
              type="button"
              className="vm-attrib-btn"
              aria-expanded={attribOpen}
              aria-label={t('Map attribution')}
              title={t('Map attribution')}
              onClick={(e) => {
                e.stopPropagation();
                setAttribOpen((prev) => !prev);
              }}
            >
              i
            </button>
          </span>
        </footer>

        <SharePosterModal
          open={shareOpen}
          onClose={() => setShareOpen(false)}
          map={mapRef.current}
          data={data}
          theme={theme}
          selectedNode={selectedNode}
          activeTab={dimTab}
          countryMap={countryMap}
          shareUrl={resolvedShareUrl}
          withOpenFreeMap={useOpenFreeMapRef.current}
          worldGeoJson={worldGeoJsonRef.current}
        />
      </div>
    );
  }
);
VisitorMapHud.displayName = 'VisitorMapHud';
