import dayjs from 'dayjs';
import { t as defaultT } from '@i18next-toolkit/react';
import type maplibregl from 'maplibre-gl';
import type {
  PosterOptions,
  PosterRatio,
  VisitorMapGeoNode,
  VisitorMapHudData,
  VisitorMapTheme,
} from './types';

export const POSTER_DIMENSIONS: Record<PosterRatio, { w: number; h: number }> = {
  '16:9': { w: 1920, h: 1080 },
  '4:3': { w: 1440, h: 1080 },
  '3:4': { w: 1080, h: 1440 },
};

export function maskIpAddress(ip: string | null | undefined, mask: boolean): string {
  if (!ip) {
    return '—';
  }
  if (!mask) {
    return ip;
  }
  const v4Parts = ip.split('.');
  if (v4Parts.length === 4) {
    return `${v4Parts[0]}.${v4Parts[1]}.*.*`;
  }
  return `${ip.slice(0, 8)}:***`;
}

export function formatCoordPair(lat: number, lng: number): string {
  const latStr = `${Math.abs(lat).toFixed(4)}° ${lat >= 0 ? 'N' : 'S'}`;
  const lngStr = `${Math.abs(lng).toFixed(4)}° ${lng >= 0 ? 'E' : 'W'}`;
  return `${latStr}, ${lngStr}`;
}

export function formatDurationCompact(seconds: number | null): string {
  if (seconds == null || !Number.isFinite(seconds)) {
    return '—';
  }
  const total = Math.max(0, Math.round(seconds));
  const mins = Math.floor(total / 60);
  const secs = total % 60;
  if (mins === 0) {
    return `${secs}s`;
  }
  return `${mins}m ${secs}s`;
}

export function formatRelativeAge(isoDate: string): string {
  const diffSec = Math.max(0, Math.round((Date.now() - Date.parse(isoDate)) / 1000));
  if (diffSec < 60) {
    return `${diffSec}s`;
  }
  const mins = Math.floor(diffSec / 60);
  if (mins < 60) {
    return `${mins}m`;
  }
  const hours = Math.floor(mins / 60);
  if (hours < 24) {
    return `${hours}h`;
  }
  return `${Math.floor(hours / 24)}d`;
}

function formatNumber(n: number): string {
  return Number(n || 0).toLocaleString('en-US');
}

function drawRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.lineTo(x + w - r, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + r);
  ctx.lineTo(x + w, y + h - r);
  ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
  ctx.lineTo(x + r, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - r);
  ctx.lineTo(x, y + r);
  ctx.quadraticCurveTo(x, y, x + r, y);
  ctx.closePath();
}

function drawBrackets(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  mode: 'tl-br' | 'tr-bl',
  color: string
) {
  const len = 18;
  ctx.save();
  ctx.strokeStyle = color;
  ctx.lineWidth = 1.6;
  ctx.beginPath();
  if (mode === 'tl-br') {
    ctx.moveTo(x, y + len);
    ctx.lineTo(x, y);
    ctx.lineTo(x + len, y);
    ctx.moveTo(x + w - len, y + h);
    ctx.lineTo(x + w, y + h);
    ctx.lineTo(x + w, y + h - len);
  } else {
    ctx.moveTo(x + w - len, y);
    ctx.lineTo(x + w, y);
    ctx.lineTo(x + w, y + len);
    ctx.moveTo(x, y + h - len);
    ctx.lineTo(x, y + h);
    ctx.lineTo(x + len, y + h);
  }
  ctx.stroke();
  ctx.restore();
}

function truncateText(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number
): string {
  const str = String(text || '');
  if (ctx.measureText(str).width <= maxWidth) {
    return str;
  }
  let lo = 0;
  let hi = str.length;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (ctx.measureText(`${str.slice(0, mid)}…`).width <= maxWidth) {
      lo = mid;
    } else {
      hi = mid - 1;
    }
  }
  return `${str.slice(0, lo)}…`;
}

export type PosterTranslateFn = (
  key: string,
  options?: Record<string, any>
) => string;

export interface RenderPosterParams {
  map: maplibregl.Map | null;
  data: VisitorMapHudData;
  theme: VisitorMapTheme;
  selectedNode: VisitorMapGeoNode | null;
  activeTab: 'countries' | 'secondary' | 'tertiary';
  countryMap: Record<string, string>;
  options: PosterOptions;
  t?: PosterTranslateFn;
}

export async function renderVisitorMapPoster(
  params: RenderPosterParams
): Promise<{ blob: Blob; width: number; height: number }> {
  const { map, data, theme, selectedNode, activeTab, countryMap, options } =
    params;
  const rawTranslate: PosterTranslateFn = params.t ?? defaultT;
  const t: PosterTranslateFn = (key, vars) => {
    const translated = rawTranslate(key, vars);
    if (typeof translated === 'string' && translated.length > 0) {
      return translated;
    }
    if (!vars) {
      return key;
    }
    return key.replace(/\{\{(\w+)\}\}/g, (_, k) =>
      vars[k] !== undefined ? String(vars[k]) : ''
    );
  };
  const dim = POSTER_DIMENSIONS[options.ratio] ?? POSTER_DIMENSIONS['16:9'];
  const { w: W, h: H } = dim;
  const isDark = theme === 'dark';
  const isPortrait = options.ratio === '3:4';
  const isWeb = data.kind === 'website';
  const rangeLabel =
    data.range === 'live' ? t('Live').toUpperCase() : data.range.toUpperCase();

  const T = isDark
    ? {
        bg: '#1b2030',
        ink: '#ffffff',
        muted: '#8ba3bf',
        label: 'rgba(255, 255, 255, 0.54)',
        bracket: 'rgba(255, 255, 255, 0.36)',
        border: 'rgba(96, 165, 250, 0.22)',
        pillBg: 'rgba(32, 37, 55, 0.78)',
        ok: '#42ba96',
        okBg: 'rgba(66, 186, 150, 0.16)',
        accent: '#7ec0f6',
        accentBg: 'rgba(126, 192, 246, 0.16)',
        track: 'rgba(139, 163, 191, 0.18)',
        scrimRgb: '27, 32, 48',
      }
    : {
        bg: '#f5f5f7',
        ink: '#161c2d',
        muted: 'rgba(22, 28, 45, 0.68)',
        label: 'rgba(22, 28, 45, 0.56)',
        bracket: 'rgba(22, 28, 45, 0.52)',
        border: 'rgba(22, 28, 45, 0.14)',
        pillBg: 'rgba(255, 255, 255, 0.88)',
        ok: '#1f9a6d',
        okBg: 'rgba(31, 154, 109, 0.12)',
        accent: '#2563eb',
        accentBg: 'rgba(37, 99, 235, 0.12)',
        track: 'rgba(22, 28, 45, 0.11)',
        scrimRgb: '245, 245, 247',
      };

  const SANS = 'system-ui, -apple-system, "Segoe UI", sans-serif';
  const MONO = 'ui-monospace, "SF Mono", Menlo, Consolas, monospace';

  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('Failed to create 2D canvas context');
  }

  ctx.fillStyle = T.bg;
  ctx.fillRect(0, 0, W, H);

  let cropX = 0;
  let cropY = 0;
  let cropW = 1;
  let cropH = 1;
  let dpr = 1;

  if (map) {
    const srcCanvas = map.getCanvas();
    const sw = srcCanvas.width;
    const sh = srcCanvas.height;
    if (sw > 0 && sh > 0) {
      const srcRatio = sw / sh;
      const dstRatio = W / H;
      if (srcRatio > dstRatio) {
        cropW = sh * dstRatio;
        cropH = sh;
        cropX = (sw - cropW) / 2;
        cropY = 0;
      } else {
        cropW = sw;
        cropH = sw / dstRatio;
        cropX = 0;
        cropY = (sh - cropH) / 2;
      }
      ctx.drawImage(srcCanvas, cropX, cropY, cropW, cropH, 0, 0, W, H);
      dpr = sw / Math.max(1, map.getContainer().clientWidth);
    }
  }

  // Soft edge scrims for legible HUD readouts
  const topGrad = ctx.createLinearGradient(0, 0, 0, Math.round(H * 0.3));
  topGrad.addColorStop(0, `rgba(${T.scrimRgb}, ${isDark ? 0.82 : 0.86})`);
  topGrad.addColorStop(1, `rgba(${T.scrimRgb}, 0)`);
  ctx.fillStyle = topGrad;
  ctx.fillRect(0, 0, W, Math.round(H * 0.3));

  const botH = Math.round(H * (isPortrait ? 0.38 : 0.36));
  const botGrad = ctx.createLinearGradient(0, H, 0, H - botH);
  botGrad.addColorStop(0, `rgba(${T.scrimRgb}, ${isDark ? 0.9 : 0.9})`);
  botGrad.addColorStop(0.55, `rgba(${T.scrimRgb}, ${isDark ? 0.45 : 0.48})`);
  botGrad.addColorStop(1, `rgba(${T.scrimRgb}, 0)`);
  ctx.fillStyle = botGrad;
  ctx.fillRect(0, H - botH, W, botH);

  // Precision crosshair reticle when a node is focused
  if (selectedNode && map && cropW > 1 && cropH > 1) {
    const projected = map.project([selectedNode.longitude, selectedNode.latitude]);
    const px = ((projected.x * dpr - cropX) / cropW) * W;
    const py = ((projected.y * dpr - cropY) / cropH) * H;
    if (px > 40 && px < W - 40 && py > 40 && py < H - 40) {
      ctx.save();
      ctx.strokeStyle = T.ok;
      ctx.fillStyle = T.ok;
      ctx.globalAlpha = 0.16;
      ctx.beginPath();
      ctx.arc(px, py, 26, 0, Math.PI * 2);
      ctx.fill();
      ctx.globalAlpha = 0.85;
      ctx.lineWidth = 1.8;
      ctx.beginPath();
      ctx.moveTo(px - 42, py);
      ctx.lineTo(px - 18, py);
      ctx.moveTo(px + 18, py);
      ctx.lineTo(px + 42, py);
      ctx.moveTo(px, py - 42);
      ctx.lineTo(px, py - 18);
      ctx.moveTo(px, py + 18);
      ctx.lineTo(px, py + 42);
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(px, py, 14, 0, Math.PI * 2);
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(px, py, 4.5, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }
  }

  const pad = isPortrait ? 42 : 48;
  const footerH = options.showBrand ? 54 : 16;

  // TOP-LEFT HUD
  const tlW = isPortrait ? 540 : 500;
  const tlH = 228;
  drawBrackets(ctx, pad, pad, tlW, tlH, 'tl-br', T.bracket);
  const ix = pad + 24;
  const iy = pad + 28;
  ctx.textAlign = 'left';
  ctx.fillStyle = T.label;
  ctx.font = `700 13px ${MONO}`;

  if (!selectedNode) {
    ctx.fillText(
      `TIANJI  ·  ${(isWeb ? t('Website') : t('Application')).toUpperCase()}  ·  ${rangeLabel}`,
      ix,
      iy
    );
    ctx.fillStyle = T.ink;
    ctx.font = `800 42px ${SANS}`;
    ctx.fillText(truncateText(ctx, data.title, tlW - 48), ix, iy + 52);
    ctx.fillStyle = T.muted;
    ctx.font = `600 17px ${SANS}`;
    ctx.fillText(truncateText(ctx, data.subtitle, tlW - 48), ix, iy + 80);

    const metrics: Array<[string, string, string]> = isWeb
      ? [
          [
            formatNumber(data.summary.visitors),
            t('Unique Visitors').toUpperCase(),
            T.ink,
          ],
          [
            formatNumber(data.summary.events),
            t('Page Views').toUpperCase(),
            T.accent,
          ],
          [
            data.summary.bounceRate != null ? `${data.summary.bounceRate}%` : '—',
            t('Bounce Rate').toUpperCase(),
            T.ink,
          ],
          [
            formatDurationCompact(data.summary.avgDurationSec),
            t('Avg Duration').toUpperCase(),
            T.ok,
          ],
        ]
      : [
          [
            formatNumber(data.summary.visitors),
            t('Active Sessions').toUpperCase(),
            T.ink,
          ],
          [
            formatNumber(data.summary.events),
            t('Tracked Events').toUpperCase(),
            T.accent,
          ],
          [
            data.summary.topVersion || '—',
            t('Top Version').toUpperCase(),
            T.ink,
          ],
          [String(data.summary.countries), t('Countries').toUpperCase(), T.ok],
        ];

    metrics.forEach(([val, label, color], idx) => {
      const col = idx % 2;
      const row = Math.floor(idx / 2);
      const mx = ix + col * ((tlW - 48) / 2);
      const my = iy + 118 + row * 50;
      ctx.fillStyle = color;
      ctx.font = `700 23px ${MONO}`;
      ctx.fillText(truncateText(ctx, val, (tlW - 60) / 2), mx, my);
      ctx.fillStyle = T.label;
      ctx.font = `700 11px ${MONO}`;
      ctx.fillText(truncateText(ctx, label, (tlW - 60) / 2), mx, my + 16);
    });
  } else {
    const countryLabel =
      (selectedNode.country && countryMap[selectedNode.country]) ||
      selectedNode.country ||
      t('Unknown');
    const cityLabel = selectedNode.city || countryLabel;
    ctx.fillText(
      `TIANJI  ·  ${t('Locked Session').toUpperCase()}  ·  ${selectedNode.country || '—'}`,
      ix,
      iy
    );
    ctx.fillStyle = T.ink;
    ctx.font = `800 36px ${MONO}`;
    ctx.fillText(
      truncateText(ctx, maskIpAddress(selectedNode.ip, options.maskIp), tlW - 48),
      ix,
      iy + 50
    );
    ctx.fillStyle = T.muted;
    ctx.font = `600 18px ${SANS}`;
    const subParts = [
      cityLabel,
      selectedNode.subdivision1,
      countryLabel !== cityLabel ? countryLabel : null,
    ].filter(Boolean);
    ctx.fillText(truncateText(ctx, subParts.join(' · '), tlW - 48), ix, iy + 80);

    const kv: Array<[string, string, string]> = [
      [
        formatCoordPair(selectedNode.latitude, selectedNode.longitude),
        t('Coordinates').toUpperCase(),
        T.ok,
      ],
      [
        selectedNode.accuracyRadius != null
          ? `±${selectedNode.accuracyRadius} km`
          : '—',
        t('Accuracy Radius').toUpperCase(),
        T.ink,
      ],
    ];
    kv.forEach(([val, label, color], idx) => {
      const mx = ix + idx * ((tlW - 48) / 2);
      const my = iy + 132;
      ctx.fillStyle = color;
      ctx.font = `700 18px ${MONO}`;
      ctx.fillText(truncateText(ctx, val, (tlW - 60) / 2), mx, my);
      ctx.fillStyle = T.label;
      ctx.font = `700 11px ${MONO}`;
      ctx.fillText(truncateText(ctx, label, (tlW - 60) / 2), mx, my + 17);
    });
  }

  // TOP-RIGHT HUD
  const trW = isPortrait ? 390 : 470;
  const trH = 196;
  const trX = W - pad - trW;
  const trY = pad;
  drawBrackets(ctx, trX, trY, trW, trH, 'tr-bl', T.bracket);
  ctx.textAlign = 'right';
  const rx = W - pad - 24;
  const ry = trY + 28;
  ctx.fillStyle = T.label;
  ctx.font = `700 13px ${MONO}`;
  ctx.fillText(
    selectedNode
      ? `${(selectedNode.city || selectedNode.country || t('Node')).toUpperCase()} · ${rangeLabel}`
      : t('Real-time Pulse').toUpperCase(),
    rx,
    ry
  );

  const heroVal = selectedNode
    ? formatNumber(selectedNode.count)
    : formatNumber(data.summary.online);
  const heroUnit = (selectedNode ? t('Sessions') : t('Online')).toUpperCase();
  const heroColor = selectedNode ? T.accent : T.ok;
  ctx.fillStyle = heroColor;
  ctx.font = `700 15px ${MONO}`;
  const unitW = ctx.measureText(heroUnit).width;
  ctx.fillText(heroUnit, rx, ry + 78);
  ctx.font = `400 84px ${MONO}`;
  ctx.fillText(heroVal, rx - unitW - 14, ry + 78);

  const pills: Array<{ text: string; tone: 'ok' | 'accent' | 'neutral' }> =
    !selectedNode
      ? isWeb
        ? [
            {
              text: t('{{num}} Countries', { num: data.summary.countries }),
              tone: 'accent',
            },
            {
              text: t('{{num}} Nodes', { num: data.nodes.length }),
              tone: 'ok',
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
          ]
        : [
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
          ]
      : isWeb
        ? [
            selectedNode.browser && { text: selectedNode.browser, tone: 'accent' as const },
            selectedNode.os && {
              text: [selectedNode.os, selectedNode.osVersion].filter(Boolean).join(' '),
              tone: 'neutral' as const,
            },
            selectedNode.device && { text: selectedNode.device, tone: 'ok' as const },
          ].filter(Boolean) as Array<{ text: string; tone: 'ok' | 'accent' | 'neutral' }>
        : [
            selectedNode.os && {
              text: [selectedNode.os, selectedNode.osVersion].filter(Boolean).join(' '),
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
          ].filter(Boolean) as Array<{ text: string; tone: 'ok' | 'accent' | 'neutral' }>;

  let pxCursor = rx;
  let pyCursor = ry + 114;
  ctx.font = `700 12px ${MONO}`;
  pills.forEach((pill) => {
    const label = pill.text.toUpperCase();
    const pw = ctx.measureText(label).width + 20;
    const ph = 28;
    if (pxCursor - pw < trX + 18) {
      pxCursor = rx;
      pyCursor += 36;
    }
    const bx = pxCursor - pw;
    drawRoundedRect(ctx, bx, pyCursor - 19, pw, ph, 6);
    ctx.fillStyle =
      pill.tone === 'ok'
        ? T.okBg
        : pill.tone === 'accent'
          ? T.accentBg
          : T.pillBg;
    ctx.fill();
    ctx.strokeStyle =
      pill.tone === 'ok'
        ? T.ok
        : pill.tone === 'accent'
          ? T.accent
          : T.border;
    ctx.lineWidth = 1.2;
    ctx.stroke();
    ctx.fillStyle =
      pill.tone === 'ok'
        ? T.ok
        : pill.tone === 'accent'
          ? T.accent
          : T.muted;
    ctx.textAlign = 'center';
    ctx.fillText(label, bx + pw / 2, pyCursor);
    pxCursor = bx - 8;
  });

  // BOTTOM ROW
  const botRowH = 250;
  const botY = H - footerH - botRowH - 18;
  const blW = isPortrait ? 476 : 472;
  const brW = isPortrait ? 476 : 448;

  if (options.showFeed) {
    drawBrackets(ctx, pad, botY, blW, botRowH, 'tl-br', T.bracket);
    ctx.textAlign = 'left';
    ctx.fillStyle = T.label;
    ctx.font = `700 12.5px ${MONO}`;
    ctx.fillText(t('Recent Sessions').toUpperCase(), pad + 22, botY + 28);

    const rows = data.recentSessions.slice(0, 4);
    if (rows.length === 0) {
      ctx.fillStyle = T.muted;
      ctx.font = `500 14px ${SANS}`;
      ctx.fillText(
        truncateText(ctx, t('No sessions recorded in this time range.'), blW - 44),
        pad + 22,
        botY + 74
      );
    } else {
      rows.forEach((item, idx) => {
        const rowY = botY + 60 + idx * 45;
        const cc = (item.country || '--').toUpperCase();
        drawRoundedRect(ctx, pad + 22, rowY - 14, 34, 24, 5);
        ctx.fillStyle = T.pillBg;
        ctx.fill();
        ctx.strokeStyle = T.border;
        ctx.lineWidth = 1;
        ctx.stroke();
        ctx.fillStyle = T.ink;
        ctx.font = `700 11.5px ${MONO}`;
        ctx.textAlign = 'center';
        ctx.fillText(cc, pad + 39, rowY + 2);

        ctx.textAlign = 'left';
        const city =
          item.city || (item.country && countryMap[item.country]) || t('Unknown');
        const primary = isWeb
          ? item.urlPath || '/'
          : item.screenName || item.eventName || t('Session');
        ctx.fillStyle = T.ink;
        ctx.font = `700 14.5px ${SANS}`;
        ctx.fillText(city, pad + 66, rowY);
        const cityW = ctx.measureText(city).width;
        ctx.fillStyle = T.accent;
        ctx.font = `600 13px ${MONO}`;
        ctx.fillText(
          truncateText(ctx, primary, Math.max(40, blW - 142 - cityW)),
          pad + 75 + cityW,
          rowY
        );

        const meta = isWeb
          ? [item.browser, item.os, item.referrerDomain].filter(Boolean).join(' · ')
          : [
              [item.os, item.osVersion].filter(Boolean).join(' '),
              item.version,
              item.eventName,
            ]
              .filter(Boolean)
              .join(' · ');
        ctx.fillStyle = T.muted;
        ctx.font = `500 12px ${MONO}`;
        ctx.fillText(truncateText(ctx, meta || '—', blW - 135), pad + 66, rowY + 17);

        ctx.textAlign = 'right';
        ctx.fillStyle = T.label;
        ctx.font = `600 12px ${MONO}`;
        ctx.fillText(formatRelativeAge(item.createdAt), pad + blW - 22, rowY + 5);
      });
    }
  }

  // Understated bracketless Bottom-Center Traffic Rhythm
  if (options.showRhythm && data.rhythm.length > 0) {
    const bcX = isPortrait ? pad : pad + blW + 28;
    const bcW = isPortrait ? W - pad * 2 : W - pad * 2 - blW - brW - 56;
    const bcH = 98;
    const bcY = isPortrait ? botY - bcH - 18 : H - footerH - bcH - 18;
    if (bcW >= 260) {
      ctx.save();
      ctx.globalAlpha = 0.78;
      const values = data.rhythm.map((pt) => pt.count);
      const peak = Math.max(0, ...values);
      ctx.textAlign = 'left';
      ctx.fillStyle = T.label;
      ctx.font = `600 11.5px ${MONO}`;
      ctx.fillText(
        `${t('Traffic Rhythm').toUpperCase()} · ${rangeLabel}`,
        bcX + 8,
        bcY + 18
      );
      ctx.textAlign = 'right';
      ctx.fillStyle = T.muted;
      ctx.font = `600 11.5px ${MONO}`;
      ctx.fillText(
        `${t('Peak').toUpperCase()} ${formatNumber(peak)}`,
        bcX + bcW - 8,
        bcY + 18
      );

      const sx = bcX + 8;
      const sy = bcY + 30;
      const sw2 = bcW - 16;
      const sh2 = 42;
      const minV = Math.min(...values);
      const maxV = Math.max(...values);
      const span = maxV - minV || 1;
      const pts = values.map((v, idx) => [
        sx + (idx / Math.max(1, values.length - 1)) * sw2,
        sy + sh2 - 4 - ((v - minV) / span) * (sh2 - 8),
      ]);
      const sg = ctx.createLinearGradient(0, sy, 0, sy + sh2);
      sg.addColorStop(
        0,
        isDark ? 'rgba(139,163,191,0.16)' : 'rgba(22,28,45,0.10)'
      );
      sg.addColorStop(1, 'rgba(139,163,191,0)');
      ctx.beginPath();
      pts.forEach((p, idx) =>
        idx === 0 ? ctx.moveTo(p[0], p[1]) : ctx.lineTo(p[0], p[1])
      );
      ctx.lineTo(sx + sw2, sy + sh2);
      ctx.lineTo(sx, sy + sh2);
      ctx.closePath();
      ctx.fillStyle = sg;
      ctx.fill();
      ctx.beginPath();
      pts.forEach((p, idx) =>
        idx === 0 ? ctx.moveTo(p[0], p[1]) : ctx.lineTo(p[0], p[1])
      );
      ctx.strokeStyle = T.muted;
      ctx.lineWidth = 1.6;
      ctx.stroke();
      const lp = pts[pts.length - 1];
      ctx.fillStyle = T.ok;
      ctx.beginPath();
      ctx.arc(lp[0], lp[1], 3, 0, Math.PI * 2);
      ctx.fill();

      const firstLbl = dayjs(data.rhythm[0].date).format(
        data.range === 'live' || data.range === '24h' ? 'HH:mm' : 'MMM DD'
      );
      const lastLbl = t('Now').toUpperCase();
      ctx.fillStyle = T.label;
      ctx.font = `500 10.5px ${MONO}`;
      ctx.textAlign = 'left';
      ctx.fillText(firstLbl, sx, bcY + bcH - 6);
      ctx.textAlign = 'right';
      ctx.fillText(lastLbl, sx + sw2, bcY + bcH - 6);
      ctx.restore();
    }
  }

  // BOTTOM-RIGHT HUD
  const brX = W - pad - brW;
  drawBrackets(ctx, brX, botY, brW, botRowH, 'tl-br', T.bracket);
  ctx.textAlign = 'left';
  ctx.fillStyle = T.label;
  ctx.font = `700 12.5px ${MONO}`;

  if (!selectedNode) {
    const tabTitle = (
      activeTab === 'countries'
        ? t('Countries')
        : activeTab === 'secondary'
          ? isWeb
            ? t('Pages')
            : t('Screens')
          : isWeb
            ? t('Clients')
            : t('Versions')
    ).toUpperCase();
    ctx.fillText(
      `${t('Top Breakdown').toUpperCase()} · ${tabTitle}`,
      brX + 22,
      botY + 28
    );
    const items = data.breakdowns[activeTab].slice(0, 5);
    const topVal = Math.max(1, items[0]?.count ?? 1);
    if (items.length === 0) {
      ctx.fillStyle = T.muted;
      ctx.font = `500 14px ${SANS}`;
      ctx.fillText(
        truncateText(ctx, t('No data in this time range.'), brW - 44),
        brX + 22,
        botY + 74
      );
    } else {
      items.forEach((item, idx) => {
        const y = botY + 58 + idx * 37;
        const label =
          activeTab === 'countries'
            ? `${item.key} · ${countryMap[item.key] || item.label}`
            : item.label;
        ctx.fillStyle = T.ink;
        ctx.font = `600 14.5px ${SANS}`;
        ctx.textAlign = 'left';
        ctx.fillText(truncateText(ctx, label, brW - 115), brX + 22, y);
        ctx.fillStyle = T.muted;
        ctx.font = `700 13.5px ${MONO}`;
        ctx.textAlign = 'right';
        ctx.fillText(formatNumber(item.count), brX + brW - 22, y);

        const barW = brW - 44;
        drawRoundedRect(ctx, brX + 22, y + 7, barW, 4.5, 3);
        ctx.fillStyle = T.track;
        ctx.fill();
        const fillW = Math.max(8, Math.round((item.count / topVal) * barW));
        const bgGrad = ctx.createLinearGradient(
          brX + 22,
          0,
          brX + 22 + fillW,
          0
        );
        bgGrad.addColorStop(0, T.ok);
        bgGrad.addColorStop(1, T.accent);
        drawRoundedRect(ctx, brX + 22, y + 7, fillW, 4.5, 3);
        ctx.fillStyle = bgGrad;
        ctx.fill();
      });
    }
  } else {
    ctx.fillText(
      (isWeb ? t('Session Telemetry') : t('App Session Telemetry')).toUpperCase(),
      brX + 22,
      botY + 28
    );
    const fields: Array<[string, string]> = isWeb
      ? [
          [selectedNode.browser || '—', t('Browser').toUpperCase()],
          [
            [selectedNode.os, selectedNode.osVersion].filter(Boolean).join(' ') ||
              '—',
            t('OS & Version').toUpperCase(),
          ],
          [selectedNode.device || '—', t('Device').toUpperCase()],
          [selectedNode.screen || '—', t('Screen').toUpperCase()],
          [selectedNode.urlPath || '/', t('Entry URL').toUpperCase()],
          [
            selectedNode.referrerDomain || t('Direct'),
            t('Referrer').toUpperCase(),
          ],
        ]
      : [
          [
            [selectedNode.os, selectedNode.osVersion].filter(Boolean).join(' ') ||
              '—',
            t('OS & Version').toUpperCase(),
          ],
          [selectedNode.version || '—', t('App Version').toUpperCase()],
          [selectedNode.sdkVersion || '—', t('Tianji SDK').toUpperCase()],
          [selectedNode.language || '—', t('Locale').toUpperCase()],
          [selectedNode.screenName || '—', t('Screen Name').toUpperCase()],
          [selectedNode.eventName || '—', t('Event Name').toUpperCase()],
        ];

    fields.forEach(([val, label], idx) => {
      const col = idx % 2;
      const row = Math.floor(idx / 2);
      const fx = brX + 22 + col * ((brW - 44) / 2);
      const fy = botY + 66 + row * 58;
      ctx.fillStyle = T.ink;
      ctx.font = `700 16.5px ${MONO}`;
      ctx.textAlign = 'left';
      ctx.fillText(truncateText(ctx, val, (brW - 56) / 2), fx, fy);
      ctx.fillStyle = T.label;
      ctx.font = `700 10.5px ${MONO}`;
      ctx.fillText(truncateText(ctx, label, (brW - 56) / 2), fx, fy + 16);
    });
  }

  // BOTTOM FOOTER
  if (options.showBrand) {
    const fy = H - 20;
    ctx.strokeStyle = T.border;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(pad, H - footerH);
    ctx.lineTo(W - pad, H - footerH);
    ctx.stroke();

    const bGrad = ctx.createLinearGradient(pad, fy - 14, pad + 18, fy + 4);
    bGrad.addColorStop(0, T.ok);
    bGrad.addColorStop(1, T.accent);
    drawRoundedRect(ctx, pad, fy - 14, 18, 18, 4);
    ctx.fillStyle = bGrad;
    ctx.fill();

    const stamp = `${new Date().toISOString().replace('T', ' ').slice(0, 19)} UTC`;
    const rightFooter = `${stamp}  ·  © OpenStreetMap`;
    ctx.font = `500 12.5px ${MONO}`;
    const rightFooterW = ctx.measureText(rightFooter).width;

    ctx.textAlign = 'left';
    ctx.fillStyle = T.ink;
    ctx.font = `800 15px ${SANS}`;
    ctx.fillText('Tianji', pad + 26, fy);
    ctx.fillStyle = T.muted;
    ctx.font = `500 13px ${MONO}`;
    const leftMaxW = Math.max(120, W - pad * 2 - 82 - rightFooterW - 24);
    ctx.fillText(
      truncateText(
        ctx,
        `${t('Live Visitor Telemetry')}  ·  ${data.title}`,
        leftMaxW
      ),
      pad + 82,
      fy
    );

    ctx.textAlign = 'right';
    ctx.fillStyle = T.label;
    ctx.font = `500 12.5px ${MONO}`;
    ctx.fillText(rightFooter, W - pad, fy);
  }

  const blob = await new Promise<Blob>((resolve, reject) => {
    canvas.toBlob((res) => {
      if (res) {
        resolve(res);
      } else {
        reject(new Error('Failed to encode poster PNG'));
      }
    }, 'image/png');
  });

  return { blob, width: W, height: H };
}
