import { z } from 'zod';
import {
  ServerStatusInfo,
  ServerStatusRequestContext,
} from '../../types/index.js';
import { promServerCounter } from '../utils/prometheus/client.js';
import { createSubscribeInitializer, subscribeEventBus } from '../ws/shared.js';
import { isServerOnline } from '@tianji/shared';
import { getCacheManager } from '../cache/index.js';
import { logger } from '../utils/logger.js';

export const UNSAFE_SERVER_KEYS = new Set([
  '__proto__',
  'constructor',
  'prototype',
]);

const nonNegativeFiniteNumber = z.number().finite().min(0);

export const safeServerKeySchema = z
  .string()
  .trim()
  .min(1)
  .refine((val) => !UNSAFE_SERVER_KEYS.has(val), {
    message: 'Invalid server key',
  });

export const serverStatusDockerPortSchema = z.object({
  IP: z.string().optional().default(''),
  PrivatePort: z.number().int(),
  PublicPort: z.number().int().optional().default(0),
  Type: z.string(),
});

export const serverStatusDockerContainerSchema = z.object({
  id: z.string(),
  image: z.string(),
  imageId: z.string(),
  ports: z
    .array(serverStatusDockerPortSchema)
    .nullable()
    .optional()
    .transform((val) => val ?? []),
  createdAt: z.number().finite(),
  state: z.string(),
  status: z.string(),
  cpuPercent: z.number().finite(),
  memory: z.number().finite(),
  memLimit: z.number().finite(),
  memPercent: z.number().finite(),
  storageWriteSize: z.number().finite(),
  storageReadSize: z.number().finite(),
  networkRx: z.number().finite(),
  networkTx: z.number().finite(),
  ioRead: z.number().finite(),
  ioWrite: z.number().finite(),
});

export const serverStatusProcessSchema = z.object({
  pid: z.number().int(),
  name: z.string(),
  cpu: nonNegativeFiniteNumber,
  memory: nonNegativeFiniteNumber,
});

export const serverStatusPayloadSchema = z.object({
  uptime: nonNegativeFiniteNumber,
  load: nonNegativeFiniteNumber,
  memory_total: nonNegativeFiniteNumber,
  memory_used: nonNegativeFiniteNumber,
  swap_total: nonNegativeFiniteNumber.optional().default(0),
  swap_used: nonNegativeFiniteNumber.optional().default(0),
  hdd_total: nonNegativeFiniteNumber,
  hdd_used: nonNegativeFiniteNumber,
  cpu: nonNegativeFiniteNumber,
  network_tx: nonNegativeFiniteNumber,
  network_rx: nonNegativeFiniteNumber,
  network_in: nonNegativeFiniteNumber,
  network_out: nonNegativeFiniteNumber,
  top_cpu_processes: z
    .array(serverStatusProcessSchema)
    .nullable()
    .optional()
    .transform((val) => val ?? undefined),
  top_memory_processes: z
    .array(serverStatusProcessSchema)
    .nullable()
    .optional()
    .transform((val) => val ?? undefined),
  docker: z
    .array(serverStatusDockerContainerSchema)
    .nullable()
    .optional()
    .transform((val) => val ?? undefined),
});

export const serverStatusReportSchema = z.object({
  workspaceId: z.string().trim().min(1),
  name: safeServerKeySchema,
  hostname: z.string().trim().min(1),
  timeout: z.number().int().min(0).optional().default(50),
  payload: serverStatusPayloadSchema,
});

// Helper function to get cache key for server map
function getServerMapCacheKey(workspaceId: string): string {
  return `server_map:${workspaceId}`;
}

// Helper function to get server map from cache
export async function getServerMapFromCache(
  workspaceId: string
): Promise<Record<string, ServerStatusInfo>> {
  const cacheManager = await getCacheManager();
  const key = getServerMapCacheKey(workspaceId);

  const cachedValue = await cacheManager.get(key);
  if (cachedValue) {
    try {
      const parsed = JSON.parse(String(cachedValue));
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return parsed;
      }

      return {};
    } catch (err) {
      logger.error('[ServerStatus] Error parsing cached server map:', err);
      return {};
    }
  }

  return {};
}

// Helper function to save server map to cache
async function saveServerMapToCache(
  workspaceId: string,
  serverMap: Record<string, ServerStatusInfo>
): Promise<void> {
  const cacheManager = await getCacheManager();
  const key = getServerMapCacheKey(workspaceId);

  try {
    await cacheManager.set(key, JSON.stringify(serverMap));
  } catch (err) {
    logger.error('[ServerStatus] Error saving server map to cache:', err);
  }
}

// Helper function to get cache key for server history
function getServerHistoryCacheKey(workspaceId: string, name: string): string {
  return `server_history:${workspaceId}:${name}`;
}

// Helper function to get server history from cache
async function getServerHistoryFromCache(
  workspaceId: string,
  name: string
): Promise<ServerStatusInfo[]> {
  const cacheManager = await getCacheManager();
  const key = getServerHistoryCacheKey(workspaceId, name);

  const cachedValue = await cacheManager.get(key);
  if (cachedValue) {
    try {
      return JSON.parse(String(cachedValue));
    } catch (err) {
      logger.error('[ServerStatus] Error parsing cached history:', err);
      return [];
    }
  }

  return [];
}

// Helper function to save server history to cache
async function saveServerHistoryToCache(
  workspaceId: string,
  name: string,
  history: ServerStatusInfo[]
): Promise<void> {
  const cacheManager = await getCacheManager();
  const key = getServerHistoryCacheKey(workspaceId, name);

  try {
    await cacheManager.set(key, JSON.stringify(history));
  } catch (err) {
    logger.error('[ServerStatus] Error saving history to cache:', err);
  }
}

createSubscribeInitializer('onServerStatusUpdate', async (workspaceId) => {
  return await getServerMapFromCache(workspaceId);
});

export async function recordServerStatus(
  info: unknown,
  requestContext: ServerStatusRequestContext = {}
): Promise<boolean> {
  const parsed = serverStatusReportSchema.safeParse(info);
  if (!parsed.success) {
    logger.warn(
      '[ServerStatus] Invalid server status payload, request will be ignored',
      parsed.error.issues
    );
    return false;
  }

  const { workspaceId, name, hostname, timeout, payload } = parsed.data;

  // Update current server status
  const serverKey = name || hostname;
  if (UNSAFE_SERVER_KEYS.has(serverKey)) {
    return false;
  }

  // Get current server map from cache
  const serverMap = await getServerMapFromCache(workspaceId);

  serverMap[serverKey] = {
    workspaceId,
    name,
    hostname,
    timeout,
    updatedAt: Date.now(),
    payload: {
      ...requestContext,
      ...payload,
    },
  };

  // Save updated server map to cache
  await saveServerMapToCache(workspaceId, serverMap);

  // Update server history using cache
  const history = await getServerHistoryFromCache(workspaceId, serverKey);
  history.push(serverMap[serverKey]);

  // Keep only the last 20 records
  if (history.length > 20) {
    history.shift();
  }

  saveServerHistoryToCache(workspaceId, serverKey, history).catch((err) => {
    logger.error('[ServerStatus] Error saving history to cache:', err);
  });

  promServerCounter.set(
    {
      workspaceId,
    },
    Object.keys(serverMap).length
  );

  subscribeEventBus.emit('onServerStatusUpdate', workspaceId, serverMap);

  return true;
}

export async function clearOfflineServerStatus(workspaceId: string) {
  const serverMap = await getServerMapFromCache(workspaceId);

  if (!serverMap || Object.keys(serverMap).length === 0) {
    return serverMap;
  }

  const offlineNode: string[] = [];
  Object.entries(serverMap).forEach(([key, info]) => {
    if (!info || !isServerOnline(info)) {
      offlineNode.push(key);
    }
  });

  for (const node of offlineNode) {
    delete serverMap[node];
  }

  // Save updated server map to cache
  await saveServerMapToCache(workspaceId, serverMap);

  subscribeEventBus.emit('onServerStatusUpdate', workspaceId, serverMap);

  return serverMap;
}

export async function getServerCount(workspaceId: string): Promise<number> {
  const serverMap = await getServerMapFromCache(workspaceId);
  return Object.keys(serverMap).length;
}

export async function getServerStatusHistory(
  workspaceId: string,
  name: string
): Promise<ServerStatusInfo[]> {
  return await getServerHistoryFromCache(workspaceId, name);
}
