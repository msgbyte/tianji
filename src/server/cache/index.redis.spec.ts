import net from 'node:net';
import { once } from 'node:events';
import Keyv from 'keyv';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { logger } from '../utils/logger.js';
import {
  createRedisCacheStore,
  createRedisReconnectStrategy,
  REDIS_CACHE_RECONNECT_MAX_DELAY_MS,
} from './index.js';
import { createWorkerCacheManager } from './worker.js';

function waitForEvent(
  emitter: { once: (event: string, listener: (...args: any[]) => void) => void },
  event: string,
  timeoutMs = 5_000
): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`Timed out waiting for event "${event}"`));
    }, timeoutMs);
    emitter.once(event, () => {
      clearTimeout(timer);
      resolve();
    });
  });
}

function parseRespCommands(buffer: Buffer): {
  commands: string[][];
  remainder: Buffer;
} {
  const commands: string[][] = [];
  let offset = 0;

  while (offset < buffer.length) {
    if (buffer[offset] !== 0x2a /* '*' */) {
      break;
    }

    const headerEnd = buffer.indexOf('\r\n', offset);
    if (headerEnd === -1) {
      break;
    }

    const argCount = Number(buffer.subarray(offset + 1, headerEnd).toString());
    let cursor = headerEnd + 2;
    const args: string[] = [];
    let incomplete = false;

    for (let i = 0; i < argCount; i += 1) {
      if (cursor >= buffer.length || buffer[cursor] !== 0x24 /* '$' */) {
        incomplete = true;
        break;
      }

      const lenEnd = buffer.indexOf('\r\n', cursor);
      if (lenEnd === -1) {
        incomplete = true;
        break;
      }

      const len = Number(buffer.subarray(cursor + 1, lenEnd).toString());
      const argStart = lenEnd + 2;
      const argEnd = argStart + len;
      if (argEnd + 2 > buffer.length) {
        incomplete = true;
        break;
      }

      args.push(buffer.subarray(argStart, argEnd).toString('utf8'));
      cursor = argEnd + 2;
    }

    if (incomplete) {
      break;
    }

    commands.push(args);
    offset = cursor;
  }

  return {
    commands,
    remainder: buffer.subarray(offset),
  };
}

class MockRedisServer {
  private server: net.Server | undefined;
  private readonly sockets = new Set<net.Socket>();
  readonly store = new Map<string, string>();
  port = 0;

  async start(port = 0): Promise<number> {
    const server = net.createServer((socket) => {
      this.sockets.add(socket);
      let pending = Buffer.alloc(0);

      socket.on('close', () => {
        this.sockets.delete(socket);
      });
      socket.on('error', () => {
        this.sockets.delete(socket);
      });
      socket.on('data', (chunk) => {
        pending = Buffer.concat([pending, chunk]);
        const { commands, remainder } = parseRespCommands(pending);
        pending = Buffer.from(remainder);

        for (const args of commands) {
          this.handleCommand(socket, args);
        }
      });
    });

    server.listen(port, '127.0.0.1');
    await once(server, 'listening');
    this.server = server;
    const address = server.address();
    if (!address || typeof address === 'string') {
      throw new Error('Failed to bind mock Redis server');
    }
    this.port = address.port;
    return this.port;
  }

  private handleCommand(socket: net.Socket, args: string[]) {
    const cmd = (args[0] ?? '').toUpperCase();
    if (cmd === 'PING') {
      socket.write('+PONG\r\n');
      return;
    }
    if (cmd === 'CLIENT' || cmd === 'SELECT' || cmd === 'AUTH') {
      socket.write('+OK\r\n');
      return;
    }
    if (cmd === 'SET') {
      const [, key, value] = args;
      this.store.set(key, value);
      socket.write('+OK\r\n');
      return;
    }
    if (cmd === 'GET') {
      const value = this.store.get(args[1]);
      if (value === undefined) {
        socket.write('$-1\r\n');
      } else {
        const bytes = Buffer.byteLength(value, 'utf8');
        socket.write(`$${bytes}\r\n${value}\r\n`);
      }
      return;
    }
    if (cmd === 'DEL' || cmd === 'UNLINK') {
      let deleted = 0;
      for (const key of args.slice(1)) {
        if (this.store.delete(key)) {
          deleted += 1;
        }
      }
      socket.write(`:${deleted}\r\n`);
      return;
    }
    if (cmd === 'QUIT') {
      socket.write('+OK\r\n');
      socket.end();
      return;
    }

    socket.write(`-ERR unsupported command '${cmd}'\r\n`);
  }

  resetAllSockets() {
    for (const socket of this.sockets) {
      socket.resetAndDestroy();
    }
    this.sockets.clear();
  }

  async stop() {
    this.resetAllSockets();
    const server = this.server;
    this.server = undefined;
    if (!server) {
      return;
    }
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
    });
  }
}

describe('createRedisCacheStore', () => {
  const servers: MockRedisServer[] = [];
  const cleanups: Array<() => Promise<void>> = [];

  afterEach(async () => {
    vi.restoreAllMocks();
    while (cleanups.length > 0) {
      const fn = cleanups.pop();
      await fn?.();
    }
    while (servers.length > 0) {
      const server = servers.pop();
      await server?.stop();
    }
  });

  it('handles abrupt ECONNRESET without uncaughtException, fails fast while offline, and auto-reconnects when Redis returns', async () => {
    const server = new MockRedisServer();
    servers.push(server);
    const port = await server.start();

    const errorSpy = vi.spyOn(logger, 'error').mockImplementation(() => logger);
    vi.spyOn(logger, 'warn').mockImplementation(() => logger);
    vi.spyOn(logger, 'info').mockImplementation(() => logger);

    const uncaughtErrors: Error[] = [];
    const onUncaught = (err: Error) => {
      uncaughtErrors.push(err);
    };
    process.on('uncaughtException', onUncaught);
    cleanups.push(async () => {
      process.off('uncaughtException', onUncaught);
    });

    const store = createRedisCacheStore(`redis://127.0.0.1:${port}`, {
      connectTimeoutMs: 2_000,
      errorLogIntervalMs: 50,
    });
    cleanups.push(async () => {
      await store.disconnect(true);
    });

    const cacheErrors: unknown[] = [];
    const cacheManager = new Keyv({
      store,
      ttl: 10 * 60 * 1000,
      namespace: 'tianji-cache',
    });
    cacheManager.on('error', (err) => {
      cacheErrors.push(err);
    });
    const workerCacheManager = createWorkerCacheManager(cacheManager);

    // 1. Initial read/write succeeds.
    await expect(cacheManager.set('site:1', 'active')).resolves.toBe(true);
    await expect(cacheManager.get('site:1')).resolves.toBe('active');
    await expect(workerCacheManager.get('site:1')).resolves.toBe('active');

    // 2. Simulate an abrupt Redis drop (TCP RST -> ECONNRESET) and brief downtime.
    const reconnectingPromise = waitForEvent(
      store.client as any,
      'reconnecting'
    );
    await server.stop();
    await reconnectingPromise;

    expect(uncaughtErrors).toEqual([]);
    expect(errorSpy).toHaveBeenCalled();

    // 3. While Redis is offline, shared cache degrades fast and Worker KV rejects fast.
    const startedAt = Date.now();
    await expect(cacheManager.get('site:1')).resolves.toBeUndefined();
    await expect(cacheManager.set('site:2', 'pending')).resolves.toBeDefined();
    await expect(workerCacheManager.get('site:1')).rejects.toThrow();
    expect(Date.now() - startedAt).toBeLessThan(500);
    expect(cacheErrors.length).toBeGreaterThanOrEqual(2);
    expect(server.store.has('tianji-cache::tianji-cache:site:2')).toBe(false);

    // 4. Bring Redis back on the same port and verify automatic recovery.
    const readyPromise = waitForEvent(store.client as any, 'ready');
    await server.start(port);
    await readyPromise;

    await expect(cacheManager.set('site:2', 'recovered')).resolves.toBe(true);
    await expect(cacheManager.get('site:2')).resolves.toBe('recovered');
    await expect(workerCacheManager.get('site:2')).resolves.toBe('recovered');
    expect(uncaughtErrors).toEqual([]);
  });

  it('throttles burst Redis client error logs and resets on ready', () => {
    vi.useFakeTimers();
    try {
      const errorSpy = vi
        .spyOn(logger, 'error')
        .mockImplementation(() => logger);
      vi.spyOn(logger, 'info').mockImplementation(() => logger);

      const onReady = vi.fn();
      const store = createRedisCacheStore('redis://127.0.0.1:6379', {
        errorLogIntervalMs: 5_000,
        onReady,
      });

      const client = store.client as any;
      client.emit('error', new Error('err-1'));
      client.emit('error', new Error('err-2'));
      client.emit('error', new Error('err-3'));

      expect(errorSpy).toHaveBeenCalledTimes(1);
      expect(errorSpy.mock.calls[0][0]).toBe('[Cache] Redis client error:');

      vi.advanceTimersByTime(5_000);
      client.emit('error', new Error('err-4'));

      expect(errorSpy).toHaveBeenCalledTimes(2);
      expect(errorSpy.mock.calls[1][0]).toBe(
        '[Cache] Redis client error (2 similar errors suppressed):'
      );

      // Ready resets the throttle so the next incident logs immediately.
      client.emit('ready');
      expect(onReady).toHaveBeenCalledTimes(1);

      client.emit('error', new Error('err-5'));
      expect(errorSpy).toHaveBeenCalledTimes(3);
      expect(errorSpy.mock.calls[2][0]).toBe('[Cache] Redis client error:');
    } finally {
      vi.useRealTimers();
    }
  });

  it('caps reconnect backoff delay with jitter', () => {
    for (let retries = 0; retries < 10; retries += 1) {
      const delay = createRedisReconnectStrategy(retries);
      expect(delay).toBeGreaterThanOrEqual(100);
      expect(delay).toBeLessThan(REDIS_CACHE_RECONNECT_MAX_DELAY_MS + 100);
    }
  });
});
