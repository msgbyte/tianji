import { filesize } from 'filesize';
import prettyMilliseconds from 'pretty-ms';

/**
 * Parses a finite numeric value from numbers or non-empty numeric strings.
 */
export function toFiniteNumber(value: unknown): number | null {
  if (typeof value === 'number') {
    return Number.isFinite(value) ? value : null;
  }

  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!trimmed) {
      return null;
    }

    const parsed = Number(trimmed);
    return Number.isFinite(parsed) ? parsed : null;
  }

  return null;
}

/**
 * Formats server uptime (in seconds) into a human-readable duration, returning '-' for invalid values.
 */
export function formatServerUptime(uptimeSeconds: unknown): string {
  const seconds = toFiniteNumber(uptimeSeconds);
  if (seconds === null || seconds < 0) {
    return '-';
  }

  const ms = seconds * 1000;
  if (!Number.isFinite(ms)) {
    return '-';
  }

  return prettyMilliseconds(ms);
}

/**
 * Formats a byte metric with optional multiplier, base, and suffix, returning '-' for invalid values.
 */
export function formatServerFileSize(
  value: unknown,
  options?: {
    base?: 10 | 2;
    multiplier?: number;
    suffix?: string;
  }
): string {
  const num = toFiniteNumber(value);
  if (num === null || num < 0) {
    return '-';
  }

  const multiplier = options?.multiplier ?? 1;
  const bytes = num * multiplier;
  if (!Number.isFinite(bytes) || bytes < 0) {
    return '-';
  }

  const formatted = options?.base
    ? filesize(bytes, { base: options.base })
    : filesize(bytes);

  return `${formatted}${options?.suffix ?? ''}`;
}

/**
 * Formats a percentage metric, returning '-' when the input is missing or non-finite.
 */
export function formatServerPercent(
  value: unknown,
  options?: {
    fractionDigits?: number;
    trimTrailingZeros?: boolean;
  }
): string {
  const num = toFiniteNumber(value);
  if (num === null) {
    return '-';
  }

  if (options?.fractionDigits !== undefined) {
    const formatted = options.trimTrailingZeros
      ? String(Number(num.toFixed(options.fractionDigits)))
      : num.toFixed(options.fractionDigits);
    return `${formatted}%`;
  }

  return `${num}%`;
}

/**
 * Computes a safe non-negative usage ratio from used and total values, returning 0 on invalid inputs.
 */
export function calcUsageRatio(used: unknown, total: unknown): number {
  const usedNum = toFiniteNumber(used);
  const totalNum = toFiniteNumber(total);
  if (usedNum === null || totalNum === null || totalNum <= 0) {
    return 0;
  }

  const ratio = usedNum / totalNum;
  if (!Number.isFinite(ratio)) {
    return 0;
  }

  return Math.max(0, ratio);
}
