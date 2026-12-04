import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from '@i18next-toolkit/react';
import copy from 'copy-to-clipboard';
import { toast } from 'sonner';
import { LuCopy, LuDownload, LuLink, LuX } from 'react-icons/lu';
import type maplibregl from 'maplibre-gl';
import {
  POSTER_DIMENSIONS,
  renderVisitorMapPoster,
  type GlobalMapSnapshot,
} from './posterExport';
import type {
  PosterOptions,
  PosterRatio,
  PosterViewMode,
  VisitorMapGeoNode,
  VisitorMapHudData,
  VisitorMapTheme,
} from './types';

interface SharePosterModalProps {
  open: boolean;
  onClose: () => void;
  map: maplibregl.Map | null;
  data: VisitorMapHudData;
  theme: VisitorMapTheme;
  selectedNode: VisitorMapGeoNode | null;
  activeTab: 'countries' | 'secondary' | 'tertiary';
  countryMap: Record<string, string>;
  shareUrl: string;
  withOpenFreeMap?: boolean;
  worldGeoJson?: GeoJSON.FeatureCollection | null;
}

export const SharePosterModal: React.FC<SharePosterModalProps> = React.memo(
  ({
    open,
    onClose,
    map,
    data,
    theme,
    selectedNode,
    activeTab,
    countryMap,
    shareUrl,
    withOpenFreeMap = true,
    worldGeoJson = null,
  }) => {
    const { t } = useTranslation();
    const [options, setOptions] = useState<Omit<PosterOptions, 'viewMode'>>({
      ratio: '16:9',
      maskIp: true,
      showFeed: true,
      showRhythm: true,
      showBrand: true,
    });
    const [viewModeOverride, setViewModeOverride] =
      useState<PosterViewMode | null>(null);
    const [previewUrl, setPreviewUrl] = useState<string | null>(null);
    const [blobSizeKb, setBlobSizeKb] = useState<number | null>(null);
    const [rendering, setRendering] = useState(false);
    const blobRef = useRef<Blob | null>(null);
    const previewUrlRef = useRef<string | null>(null);
    const globalSnapshotCacheRef = useRef<Map<string, GlobalMapSnapshot>>(
      new Map()
    );

    const effectiveViewMode: PosterViewMode =
      viewModeOverride ?? (selectedNode ? 'current' : 'global');

    const effectiveOptions = useMemo<PosterOptions>(
      () => ({
        ...options,
        viewMode: effectiveViewMode,
      }),
      [options, effectiveViewMode]
    );

    useEffect(() => {
      if (open) {
        return;
      }
      setViewModeOverride(null);
      globalSnapshotCacheRef.current.clear();
      if (previewUrlRef.current && typeof URL.revokeObjectURL === 'function') {
        URL.revokeObjectURL(previewUrlRef.current);
      }
      previewUrlRef.current = null;
      blobRef.current = null;
      setPreviewUrl(null);
      setBlobSizeKb(null);
      setRendering(false);
    }, [open]);

    useEffect(() => {
      if (!open) {
        return;
      }

      let cancelled = false;
      const controller = new AbortController();
      setRendering(true);

      const generate = async () => {
        try {
          if (effectiveOptions.viewMode === 'current' && map) {
            map.triggerRepaint();
            await new Promise<void>((resolve) =>
              requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
            );
          }
          if (cancelled) {
            return;
          }

          const { blob } = await renderVisitorMapPoster({
            map,
            data,
            theme,
            selectedNode,
            activeTab,
            countryMap,
            options: effectiveOptions,
            t,
            withOpenFreeMap,
            worldGeoJson,
            globalSnapshotCache: globalSnapshotCacheRef.current,
            signal: controller.signal,
          });
          if (cancelled) {
            return;
          }

          if (previewUrlRef.current && typeof URL.revokeObjectURL === 'function') {
            URL.revokeObjectURL(previewUrlRef.current);
          }
          const nextUrl = URL.createObjectURL(blob);
          blobRef.current = blob;
          previewUrlRef.current = nextUrl;
          setPreviewUrl(nextUrl);
          setBlobSizeKb(Math.max(1, Math.round(blob.size / 1024)));
        } catch (err) {
          if (
            !cancelled &&
            !(err instanceof Error && err.name === 'AbortError')
          ) {
            toast.error(t('Failed to generate share image'));
          }
        } finally {
          if (!cancelled) {
            setRendering(false);
          }
        }
      };

      generate();

      return () => {
        cancelled = true;
        controller.abort();
      };
    }, [
      open,
      map,
      data,
      theme,
      selectedNode,
      activeTab,
      countryMap,
      effectiveOptions,
      withOpenFreeMap,
      worldGeoJson,
      t,
    ]);

    useEffect(() => {
      return () => {
        if (previewUrlRef.current && typeof URL.revokeObjectURL === 'function') {
          URL.revokeObjectURL(previewUrlRef.current);
        }
      };
    }, []);

    if (!open) {
      return null;
    }

    const dim = POSTER_DIMENSIONS[options.ratio];

    const handleDownload = () => {
      if (!previewUrlRef.current) {
        return;
      }
      const slug = data.title
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '');
      const filename = `tianji-${data.kind}-${slug || data.id}-${options.ratio.replace(':', 'x')}.png`;
      const anchor = document.createElement('a');
      anchor.href = previewUrlRef.current;
      anchor.download = filename;
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      toast.success(t('Image downloaded'));
    };

    const handleCopyImage = async () => {
      if (!blobRef.current) {
        return;
      }
      try {
        if (navigator.clipboard && typeof ClipboardItem !== 'undefined') {
          await navigator.clipboard.write([
            new ClipboardItem({ 'image/png': blobRef.current }),
          ]);
          toast.success(t('Image copied to clipboard'));
          return;
        }
      } catch {
        // Fallback below
      }
      toast.error(t('Clipboard image copy is not supported in this browser'));
    };

    const handleCopyLink = () => {
      copy(shareUrl);
      toast.success(t('Link copied to clipboard'));
    };

    const ratios: Array<{ id: PosterRatio; label: string }> = [
      { id: '16:9', label: t('Widescreen') },
      { id: '4:3', label: t('Social Card') },
      { id: '3:4', label: t('Portrait') },
    ];

    const viewModes: Array<{
      id: PosterViewMode;
      title: string;
      label: string;
    }> = [
      { id: 'global', title: t('Global'), label: t('Full world') },
      { id: 'current', title: t('Current'), label: t('Live view') },
    ];

    return (
      <div
        className="vm-modal-backdrop"
        role="dialog"
        aria-modal="true"
        aria-label={t('Share visitor map image')}
        onClick={(e) => {
          if (e.target === e.currentTarget) {
            onClose();
          }
        }}
      >
        <div className="vm-share-modal">
          <div className="vm-share-modal-head">
            <div className="vm-share-modal-title">
              <h2>{t('Share Snapshot')}</h2>
              <span>
                {dim.w} × {dim.h} PNG
              </span>
            </div>
            <button
              type="button"
              className="vm-sq-btn is-icon"
              aria-label={t('Close')}
              onClick={onClose}
            >
              <LuX size={14} />
            </button>
          </div>

          <div className="vm-share-modal-body">
            <div className="vm-poster-stage">
              <div className="vm-poster-frame">
                {previewUrl ? (
                  <img
                    src={previewUrl}
                    alt={t('Visitor map share preview')}
                  />
                ) : (
                  <div className="vm-poster-loading">
                    {t('Rendering snapshot...')}
                  </div>
                )}
              </div>
              <div className="vm-poster-meta">
                <span>
                  {rendering
                    ? t('Rendering snapshot...')
                    : blobSizeKb != null
                      ? `${blobSizeKb} KB · ${dim.w}×${dim.h} PNG`
                      : `${dim.w}×${dim.h} PNG`}
                </span>
              </div>
            </div>

            <aside className="vm-share-sidebar">
              <div className="vm-ctrl-group">
                <div className="vm-ctrl-label">{t('Aspect Ratio')}</div>
                <div
                  className="vm-ratio-grid"
                  role="group"
                  aria-label={t('Aspect Ratio')}
                >
                  {ratios.map((item) => (
                    <button
                      key={item.id}
                      type="button"
                      className="vm-ratio-btn"
                      aria-pressed={options.ratio === item.id}
                      onClick={() =>
                        setOptions((prev) => ({ ...prev, ratio: item.id }))
                      }
                    >
                      {item.id}
                      <small>{item.label}</small>
                    </button>
                  ))}
                </div>
              </div>

              <div className="vm-ctrl-group">
                <div className="vm-ctrl-label">{t('Map View')}</div>
                <div
                  className="vm-view-grid"
                  role="group"
                  aria-label={t('Map View')}
                >
                  {viewModes.map((item) => (
                    <button
                      key={item.id}
                      type="button"
                      className="vm-ratio-btn"
                      aria-pressed={effectiveViewMode === item.id}
                      onClick={() => setViewModeOverride(item.id)}
                    >
                      {item.title}
                      <small>{item.label}</small>
                    </button>
                  ))}
                </div>
              </div>

              <div className="vm-ctrl-group">
                <div className="vm-ctrl-label">{t('Display & Privacy')}</div>
                <div className="vm-toggle-list">
                  <label className="vm-toggle-row">
                    <span>{t('Mask IP addresses')}</span>
                    <input
                      type="checkbox"
                      checked={options.maskIp}
                      onChange={(e) =>
                        setOptions((prev) => ({
                          ...prev,
                          maskIp: e.target.checked,
                        }))
                      }
                    />
                  </label>
                  <label className="vm-toggle-row">
                    <span>{t('Include recent sessions')}</span>
                    <input
                      type="checkbox"
                      checked={options.showFeed}
                      onChange={(e) =>
                        setOptions((prev) => ({
                          ...prev,
                          showFeed: e.target.checked,
                        }))
                      }
                    />
                  </label>
                  <label className="vm-toggle-row">
                    <span>{t('Include traffic rhythm')}</span>
                    <input
                      type="checkbox"
                      checked={options.showRhythm}
                      onChange={(e) =>
                        setOptions((prev) => ({
                          ...prev,
                          showRhythm: e.target.checked,
                        }))
                      }
                    />
                  </label>
                  <label className="vm-toggle-row">
                    <span>{t('Show Tianji footer')}</span>
                    <input
                      type="checkbox"
                      checked={options.showBrand}
                      onChange={(e) =>
                        setOptions((prev) => ({
                          ...prev,
                          showBrand: e.target.checked,
                        }))
                      }
                    />
                  </label>
                </div>
              </div>

              <div className="vm-share-actions">
                <button
                  type="button"
                  className="vm-btn-primary"
                  disabled={rendering || !previewUrl}
                  onClick={handleDownload}
                >
                  <LuDownload size={14} />
                  <span>{t('Download PNG')}</span>
                </button>
                <button
                  type="button"
                  className="vm-btn-secondary"
                  disabled={rendering || !previewUrl}
                  onClick={handleCopyImage}
                >
                  <LuCopy size={14} />
                  <span>{t('Copy Image')}</span>
                </button>
                <button
                  type="button"
                  className="vm-btn-secondary"
                  onClick={handleCopyLink}
                >
                  <LuLink size={14} />
                  <span>{t('Copy Link')}</span>
                </button>
              </div>
            </aside>
          </div>
        </div>
      </div>
    );
  }
);
SharePosterModal.displayName = 'SharePosterModal';
