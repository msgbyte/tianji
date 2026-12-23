import type { LookupAddress } from 'node:dns';
import dns from 'node:dns/promises';
import http from 'node:http';
import https from 'node:https';
import { isIP, type LookupFunction } from 'node:net';
import type { Duplex } from 'node:stream';
import axios, { type AxiosRequestConfig } from 'axios';
import ipaddr from 'ipaddr.js';

export class SsrfBlockedError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'SsrfBlockedError';
  }
}

export interface OutboundUrlOptions {
  allowPrivate?: boolean;
  blockCluster?: boolean;
}

const PUBLIC_ADDRESS_REQUIRED =
  'Outbound URL must resolve to a public IP address.';
const PROTOCOL_REQUIRED = 'Outbound URL must use HTTP or HTTPS.';

const globalIPv6 = ipaddr.IPv6.parseCIDR('2000::/3');
// Always-blocked cloud metadata / platform ranges even when private network access is opted in.
const linkLocalIPv4 = ipaddr.IPv4.parseCIDR('169.254.0.0/16');
const alibabaMetadataIPv4 = ipaddr.IPv4.parseCIDR('100.100.100.200/32');
const azurePlatformIPv4 = ipaddr.IPv4.parseCIDR('168.63.129.16/32');
const awsInternalIPv6 = ipaddr.IPv6.parseCIDR('fd00:ec2::/32');

export const FORBIDDEN_AXIOS_CONFIG_KEYS = [
  'socketPath',
  'allowedSocketPaths',
  'proxy',
  'httpAgent',
  'httpsAgent',
  'transport',
  'adapter',
  'lookup',
  'allowAbsoluteUrls',
  'beforeRedirect',
  'fetchOptions',
  'env',
  'httpVersion',
] as const;

export function isPrivateNetworkAllowed(): boolean {
  const value = process.env.ALLOW_PRIVATE_NETWORK_REQUESTS;
  return value === '1' || value === 'true';
}

function resolveAllowPrivate(options?: OutboundUrlOptions): boolean {
  if (options?.blockCluster) return false;
  return options?.allowPrivate ?? isPrivateNetworkAllowed();
}

function assertOutsideCluster(host: string) {
  const name = host.toLowerCase().replace(/\.$/, '');
  const service = process.env.KUBERNETES_SERVICE_HOST?.toLowerCase().replace(
    /^\[|\]$|\.$/g,
    ''
  );
  if (
    (!isIP(name) &&
      (!name.includes('.') ||
        /(^|\.)svc(\.|$)|(^|\.)kubernetes\.default$|\.(cluster\.local|internal)$/.test(
          name
        ))) ||
    name === service ||
    (service &&
      isIP(service) &&
      isIP(name) &&
      ipaddr.process(name).toString() === ipaddr.process(service).toString())
  ) {
    throw new SsrfBlockedError(PUBLIC_ADDRESS_REQUIRED);
  }
}

export function assertSafeIpAddress(
  address: string,
  allowPrivate = isPrivateNetworkAllowed()
): void {
  let ip: ipaddr.IPv4 | ipaddr.IPv6;
  try {
    ip = ipaddr.parse(address);
  } catch (cause) {
    throw new SsrfBlockedError(PUBLIC_ADDRESS_REQUIRED, { cause });
  }

  if (ip instanceof ipaddr.IPv6 && ip.isIPv4MappedAddress()) {
    ip = ip.toIPv4Address();
  }

  if (
    (ip instanceof ipaddr.IPv4 &&
      (ip.match(linkLocalIPv4) ||
        ip.match(alibabaMetadataIPv4) ||
        ip.match(azurePlatformIPv4))) ||
    (ip instanceof ipaddr.IPv6 && ip.match(awsInternalIPv6))
  ) {
    throw new SsrfBlockedError(PUBLIC_ADDRESS_REQUIRED);
  }

  const range = ip.range();
  if (
    allowPrivate &&
    (range === 'private' || range === 'loopback' || range === 'uniqueLocal')
  ) {
    return;
  }

  if (
    range !== 'unicast' ||
    (ip instanceof ipaddr.IPv6 && !ip.match(globalIPv6))
  ) {
    throw new SsrfBlockedError(PUBLIC_ADDRESS_REQUIRED);
  }
}

export function parseOutboundUrl(
  value: string,
  options?: OutboundUrlOptions
): URL {
  if (typeof value !== 'string' || !value.trim()) {
    throw new SsrfBlockedError(PROTOCOL_REQUIRED);
  }

  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch (cause) {
    throw new SsrfBlockedError(`Invalid outbound URL: ${value}`, { cause });
  }

  if (
    !/^https?:\/\//i.test(value.trim()) ||
    !['http:', 'https:'].includes(parsed.protocol)
  ) {
    throw new SsrfBlockedError(PROTOCOL_REQUIRED);
  }

  const allowPrivate = resolveAllowPrivate(options);
  const hostname = parsed.hostname.replace(/^\[|\]$/g, '');

  if (options?.blockCluster) assertOutsideCluster(hostname);
  if (isIP(hostname)) {
    assertSafeIpAddress(hostname, allowPrivate);
  } else if (!allowPrivate && /(^|\.)localhost\.?$/i.test(hostname)) {
    throw new SsrfBlockedError(PUBLIC_ADDRESS_REQUIRED);
  }

  return parsed;
}

export async function resolveSafeAddresses(
  hostname: string,
  options?: OutboundUrlOptions
): Promise<LookupAddress[]> {
  const allowPrivate = resolveAllowPrivate(options);
  const cleanHost = hostname.replace(/^\[|\]$/g, '');
  if (options?.blockCluster) assertOutsideCluster(cleanHost);
  const ipVersion = isIP(cleanHost);
  if (ipVersion) {
    assertSafeIpAddress(cleanHost, allowPrivate);
    return [{ address: cleanHost, family: ipVersion }];
  }

  let addresses: LookupAddress[];
  try {
    addresses = await dns.lookup(cleanHost, { all: true });
  } catch (cause) {
    throw new SsrfBlockedError(PUBLIC_ADDRESS_REQUIRED, { cause });
  }

  if (!addresses.length) {
    throw new SsrfBlockedError(PUBLIC_ADDRESS_REQUIRED);
  }

  for (const { address } of addresses) {
    assertSafeIpAddress(address, allowPrivate);
    if (options?.blockCluster) assertOutsideCluster(address);
  }

  return addresses;
}

export async function validateOutboundUrl(
  value: string,
  options?: OutboundUrlOptions
): Promise<URL> {
  const parsed = parseOutboundUrl(value, options);
  const hostname = parsed.hostname.replace(/^\[|\]$/g, '');
  if (!isIP(hostname)) {
    await resolveSafeAddresses(hostname, options);
  }
  return parsed;
}

export function createSafeLookup(policy?: OutboundUrlOptions): LookupFunction {
  return (host, options, callback) => {
    resolveSafeAddresses(host, policy).then(
      (addresses) => {
        const rawFamily =
          typeof options === 'number' ? options : options?.family;
        const family =
          rawFamily === 'IPv6' ? 6 : rawFamily === 'IPv4' ? 4 : rawFamily;
        const all =
          typeof options === 'object' &&
          options !== null &&
          Boolean(options.all);
        const candidates = family
          ? addresses.filter((entry) => entry.family === family)
          : addresses;
        if (!candidates.length) {
          callback(
            new SsrfBlockedError(
              'No matching address family for the outbound URL.'
            ),
            ''
          );
        } else if (all) {
          callback(null, candidates);
        } else {
          callback(null, candidates[0].address, candidates[0].family);
        }
      },
      (error: Error) => callback(error, '')
    );
  };
}

function assertSafeConnectionTarget(
  options: Record<string, unknown>,
  policy: OutboundUrlOptions
): void {
  if (
    options.socketPath ||
    (typeof options.path === 'string' && options.path.length > 0)
  ) {
    throw new SsrfBlockedError('Request option "socketPath" is not allowed.');
  }

  const rawHost =
    typeof options.host === 'string' && options.host.trim()
      ? options.host
      : typeof options.hostname === 'string' && options.hostname.trim()
        ? options.hostname
        : '';

  if (!rawHost) {
    throw new SsrfBlockedError(PUBLIC_ADDRESS_REQUIRED);
  }

  const cleanHost = rawHost.trim().replace(/^\[|\]$/g, '');
  const allowPrivate = resolveAllowPrivate(policy);

  if (policy.blockCluster) {
    assertOutsideCluster(cleanHost);
  }

  if (isIP(cleanHost)) {
    assertSafeIpAddress(cleanHost, allowPrivate);
  } else if (!allowPrivate && /(^|\.)localhost\.?$/i.test(cleanHost)) {
    throw new SsrfBlockedError(PUBLIC_ADDRESS_REQUIRED);
  }
}

type AgentCreateConnection = (
  options: Record<string, unknown>,
  callback?: (err: Error | null, stream: Duplex) => void
) => Duplex;

const baseHttpCreateConnection = (
  http.Agent.prototype as unknown as { createConnection: AgentCreateConnection }
).createConnection;
const baseHttpsCreateConnection = (
  https.Agent.prototype as unknown as {
    createConnection: AgentCreateConnection;
  }
).createConnection;

function createSafeAgents(policy: OutboundUrlOptions) {
  const safeLookup = createSafeLookup(policy);

  // Node.js skips Agent lookup callbacks for IP literals (e.g. 127.0.0.1,
  // 169.254.169.254, ::ffff:127.0.0.1), so validate the target host again
  // right before opening a socket.
  class SafeHttpAgent extends http.Agent {
    createConnection(
      options: http.ClientRequestArgs,
      callback?: (err: Error | null, stream: Duplex) => void
    ): Duplex {
      assertSafeConnectionTarget(
        options as unknown as Record<string, unknown>,
        policy
      );
      return baseHttpCreateConnection.call(
        this,
        { ...(options as unknown as Record<string, unknown>), lookup: safeLookup },
        callback
      );
    }
  }

  class SafeHttpsAgent extends https.Agent {
    createConnection(
      options: https.RequestOptions,
      callback?: (err: Error | null, stream: Duplex) => void
    ): Duplex {
      assertSafeConnectionTarget(
        options as unknown as Record<string, unknown>,
        policy
      );
      return baseHttpsCreateConnection.call(
        this,
        { ...(options as unknown as Record<string, unknown>), lookup: safeLookup },
        callback
      );
    }
  }

  const options = { keepAlive: true, lookup: safeLookup };
  return {
    httpAgent: new SafeHttpAgent(options),
    httpsAgent: new SafeHttpsAgent(options),
  };
}

const publicAgents = createSafeAgents({ allowPrivate: false });
const privateAllowedAgents = createSafeAgents({ allowPrivate: true });
const outsideClusterAgents = createSafeAgents({
  allowPrivate: false,
  blockCluster: true,
});

export function getSafeAxiosOptions(
  options?: OutboundUrlOptions
): Pick<
  AxiosRequestConfig,
  'maxRedirects' | 'proxy' | 'httpAgent' | 'httpsAgent'
> {
  const allowPrivate = resolveAllowPrivate(options);
  return {
    maxRedirects: 0,
    proxy: false,
    ...(options?.blockCluster
      ? outsideClusterAgents
      : allowPrivate
        ? privateAllowedAgents
        : publicAgents),
  };
}

function resolveAxiosTargetUrl(config: AxiosRequestConfig): string {
  if (config.url !== undefined && typeof config.url !== 'string') {
    throw new SsrfBlockedError('Request URL must be a string.');
  }
  if (config.baseURL !== undefined && typeof config.baseURL !== 'string') {
    throw new SsrfBlockedError('Request baseURL must be a string.');
  }

  const rawUrl = config.url?.trim() ?? '';
  const rawBase = config.baseURL?.trim() ?? '';

  if (!rawUrl && !rawBase) {
    throw new SsrfBlockedError('Request URL is required.');
  }

  // Absolute URL or protocol-relative URL takes precedence over baseURL.
  if (/^([a-z][a-z\d+\-.]*:|\/\/)/i.test(rawUrl)) {
    return rawUrl;
  }

  if (rawBase) {
    return axios.getUri({ baseURL: rawBase, url: rawUrl });
  }

  return rawUrl;
}

export async function sanitizeAxiosRequestConfig(
  config: AxiosRequestConfig,
  options?: OutboundUrlOptions
): Promise<AxiosRequestConfig> {
  if (!config || typeof config !== 'object' || Array.isArray(config)) {
    throw new SsrfBlockedError('Request config must be an object.');
  }

  const record = config as Record<string, unknown>;
  for (const key of FORBIDDEN_AXIOS_CONFIG_KEYS) {
    if (record[key] !== undefined) {
      throw new SsrfBlockedError(`Request option "${key}" is not allowed.`);
    }
  }

  // Copy own enumerable properties into a plain object once to prevent
  // getter/prototype TOCTOU divergence between validation and execution.
  const sanitized: AxiosRequestConfig = { ...config };
  const sanitizedRecord = sanitized as Record<string, unknown>;
  for (const key of FORBIDDEN_AXIOS_CONFIG_KEYS) {
    if (sanitizedRecord[key] !== undefined) {
      throw new SsrfBlockedError(`Request option "${key}" is not allowed.`);
    }
    delete sanitizedRecord[key];
  }

  const targetUrl = resolveAxiosTargetUrl(sanitized);
  const parsed = await validateOutboundUrl(targetUrl, options);

  // Always send the exact validated URL and strip baseURL so axios cannot
  // re-combine baseURL + url differently (e.g. via allowAbsoluteUrls: false).
  sanitized.url = parsed.href;
  delete sanitized.baseURL;

  return {
    ...sanitized,
    allowAbsoluteUrls: true,
    ...getSafeAxiosOptions(options),
  };
}
