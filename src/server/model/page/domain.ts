import { isIP } from 'node:net';
import type { Request } from 'express';
import { TRPCError } from '@trpc/server';
import { env } from '../../utils/env.js';

const DOMAIN_LABEL_REGEX = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const ALPHA_TLD_REGEX = /^[a-z]{2,63}$/;
const PUNYCODE_TLD_REGEX = /^xn--[a-z0-9-]{1,58}[a-z0-9]$/;
const MAX_DOMAIN_LENGTH = 253;

/**
 * Normalize a custom domain string: trim, lowercase, and strip at most one
 * trailing DNS root dot. Returns null for empty or blank input.
 */
export function normalizeCustomDomain(
  value: string | null | undefined
): string | null {
  if (typeof value !== 'string') {
    return null;
  }

  const trimmed = value.trim().toLowerCase();
  if (!trimmed) {
    return null;
  }

  // Strip at most one trailing dot so malformed values like "example.com.." remain invalid.
  const withoutTrailingDot = trimmed.endsWith('.')
    ? trimmed.slice(0, -1)
    : trimmed;

  return withoutTrailingDot || null;
}

/**
 * Validate that a custom domain is a syntactically valid FQDN and not
 * localhost, a *.localhost subdomain, or a raw IPv4/IPv6 address.
 */
export function isValidCustomDomain(
  value: string | null | undefined
): boolean {
  const domain = normalizeCustomDomain(value);
  if (!domain) {
    return false;
  }

  if (domain.length > MAX_DOMAIN_LENGTH) {
    return false;
  }

  if (
    /[\s/:?#@[\]\\]/.test(domain) ||
    domain.startsWith('.') ||
    domain.endsWith('.')
  ) {
    return false;
  }

  if (isIP(domain) !== 0) {
    return false;
  }

  if (domain === 'localhost' || domain.endsWith('.localhost')) {
    return false;
  }

  const labels = domain.split('.');
  if (labels.length < 2) {
    return false;
  }

  for (const label of labels) {
    if (!DOMAIN_LABEL_REGEX.test(label)) {
      return false;
    }
  }

  const tld = labels[labels.length - 1];
  if (!ALPHA_TLD_REGEX.test(tld) && !PUNYCODE_TLD_REGEX.test(tld)) {
    return false;
  }

  return true;
}

function normalizeRawHostname(value: string): string | null {
  const trimmed = value.trim().toLowerCase();
  if (!trimmed) {
    return null;
  }

  const unbracketed =
    trimmed.startsWith('[') && trimmed.endsWith(']')
      ? trimmed.slice(1, -1)
      : trimmed;

  const withoutTrailingDot = unbracketed.endsWith('.')
    ? unbracketed.slice(0, -1)
    : unbracketed;

  return withoutTrailingDot || null;
}

export function extractHostnameFromUrl(
  value: string | null | undefined
): string | null {
  if (typeof value !== 'string') {
    return null;
  }

  const trimmed = value.trim();
  if (!trimmed) {
    return null;
  }

  try {
    const parsed = new URL(
      /^[a-zA-Z][a-zA-Z\d+\-.]*:\/\//.test(trimmed)
        ? trimmed
        : `https://${trimmed}`
    );
    return normalizeRawHostname(parsed.hostname);
  } catch {
    return null;
  }
}

export function extractHostnameFromHostHeader(
  value: string | null | undefined
): string | null {
  if (typeof value !== 'string') {
    return null;
  }

  const trimmed = value.trim();
  if (!trimmed) {
    return null;
  }

  if (trimmed.startsWith('[')) {
    const closeBracket = trimmed.indexOf(']');
    if (closeBracket === -1) {
      return null;
    }
    return normalizeRawHostname(trimmed.slice(1, closeBracket));
  }

  if (/[\s/@]/.test(trimmed)) {
    return null;
  }

  const firstColon = trimmed.indexOf(':');
  const lastColon = trimmed.lastIndexOf(':');
  const hostWithoutPort =
    firstColon !== -1 && firstColon === lastColon
      ? trimmed.slice(0, firstColon)
      : trimmed;

  return normalizeRawHostname(hostWithoutPort);
}

export function getAppPrimaryHostname(): string | null {
  return extractHostnameFromUrl(env.publicUrl);
}

export function isAppPrimaryHostname(
  hostname: string | null | undefined
): boolean {
  const normalized = normalizeCustomDomain(hostname);
  const primaryHostname = getAppPrimaryHostname();
  if (!normalized || !primaryHostname) {
    return false;
  }

  return normalized === primaryHostname;
}

export type HostHeaderRequest = Partial<Pick<Request, 'hostname' | 'headers'>>;

export function extractRequestHostnames(
  req?: HostHeaderRequest,
  origin?: string
): Set<string> {
  const hostnames = new Set<string>();

  const addHostHeaderValue = (raw: string | string[] | undefined) => {
    if (!raw) {
      return;
    }
    const items = Array.isArray(raw) ? raw : [raw];
    for (const item of items) {
      for (const part of item.split(',')) {
        const parsed = extractHostnameFromHostHeader(part);
        if (parsed) {
          hostnames.add(parsed);
        }
      }
    }
  };

  if (req?.hostname) {
    const parsed = extractHostnameFromHostHeader(req.hostname);
    if (parsed) {
      hostnames.add(parsed);
    }
  }

  addHostHeaderValue(req?.headers?.host);
  addHostHeaderValue(req?.headers?.['x-forwarded-host']);

  const originHeader = req?.headers?.origin;
  if (typeof originHeader === 'string') {
    const parsedOrigin = extractHostnameFromUrl(originHeader);
    if (parsedOrigin) {
      hostnames.add(parsedOrigin);
    }
  }

  if (origin) {
    const parsedOrigin = extractHostnameFromUrl(origin);
    if (parsedOrigin) {
      hostnames.add(parsedOrigin);
    }
  }

  return hostnames;
}

/**
 * Normalize and strictly validate a user-supplied custom domain.
 * Returns null when the input is null/undefined/blank (clearing custom domain).
 * Throws TRPCError(BAD_REQUEST) when the domain is malformed or targets the
 * instance primary hostname or any host seen on the current request.
 */
export function validateAndNormalizeCustomDomain(
  rawDomain: string | null | undefined,
  options?: {
    req?: HostHeaderRequest;
    origin?: string;
  }
): string | null {
  if (rawDomain == null) {
    return null;
  }

  if (typeof rawDomain !== 'string') {
    throw new TRPCError({
      code: 'BAD_REQUEST',
      message: 'Invalid custom domain',
    });
  }

  if (rawDomain.trim() === '') {
    return null;
  }

  const normalized = normalizeCustomDomain(rawDomain);
  if (!normalized || !isValidCustomDomain(normalized)) {
    throw new TRPCError({
      code: 'BAD_REQUEST',
      message: 'Invalid custom domain',
    });
  }

  const blockedHostnames = extractRequestHostnames(
    options?.req,
    options?.origin
  );
  const primaryHostname = getAppPrimaryHostname();
  if (primaryHostname) {
    blockedHostnames.add(primaryHostname);
  }

  if (blockedHostnames.has(normalized)) {
    throw new TRPCError({
      code: 'BAD_REQUEST',
      message: 'Cannot bind the application host as a custom domain',
    });
  }

  return normalized;
}
