import { beforeEach, describe, expect, test, vi } from 'vitest';

const esbuildMocks = vi.hoisted(() => ({
  transform: vi.fn(),
}));

vi.mock('esbuild', () => ({
  transform: esbuildMocks.transform,
}));

import {
  clearTransformCache,
  getTransformCacheStats,
  TRANSFORM_CACHE_MAX_ENTRY_BYTES,
  TRANSFORM_CACHE_MAX_SIZE,
  TRANSFORM_CACHE_MAX_TOTAL_BYTES,
  transformTypescriptCode,
  transformWorkerModuleCode,
  writeTransformCache,
} from './utils.js';

describe('vm esbuild transform cache', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    clearTransformCache();
  });

  test('caches identical ESM and CJS transforms separately', async () => {
    esbuildMocks.transform
      .mockResolvedValueOnce({ code: 'export const x = 1;' })
      .mockResolvedValueOnce({ code: 'module.exports = { x: 1 };' });

    const source = 'export const x: number = 1;';

    await expect(transformTypescriptCode(source)).resolves.toBe(
      'export const x = 1;'
    );
    await expect(transformTypescriptCode(source)).resolves.toBe(
      'export const x = 1;'
    );
    await expect(transformWorkerModuleCode(source)).resolves.toBe(
      'module.exports = { x: 1 };'
    );
    await expect(transformWorkerModuleCode(source)).resolves.toBe(
      'module.exports = { x: 1 };'
    );

    expect(esbuildMocks.transform).toHaveBeenCalledTimes(2);
    expect(esbuildMocks.transform).toHaveBeenNthCalledWith(
      1,
      source,
      expect.objectContaining({ format: 'esm' })
    );
    expect(esbuildMocks.transform).toHaveBeenNthCalledWith(
      2,
      source,
      expect.objectContaining({ format: 'cjs' })
    );
  });

  test('does not cache failed transforms', async () => {
    esbuildMocks.transform
      .mockRejectedValueOnce(new Error('syntax error'))
      .mockResolvedValueOnce({ code: 'const ok = true;' });

    await expect(transformTypescriptCode('const x: = 1;')).rejects.toThrow(
      'syntax error'
    );
    await expect(transformTypescriptCode('const x: = 1;')).resolves.toBe(
      'const ok = true;'
    );

    expect(esbuildMocks.transform).toHaveBeenCalledTimes(2);
  });

  test('deduplicates concurrent in-flight transforms and cleans up on error', async () => {
    let resolvePending!: (value: { code: string }) => void;
    const pendingPromise = new Promise<{ code: string }>((resolve) => {
      resolvePending = resolve;
    });

    esbuildMocks.transform.mockReturnValueOnce(pendingPromise);

    const source = 'export const concurrent: number = 42;';
    const p1 = transformTypescriptCode(source);
    const p2 = transformTypescriptCode(source);

    expect(esbuildMocks.transform).toHaveBeenCalledTimes(1);
    expect(getTransformCacheStats().inFlightSize).toBe(1);

    resolvePending({ code: 'export const concurrent = 42;' });

    await expect(Promise.all([p1, p2])).resolves.toEqual([
      'export const concurrent = 42;',
      'export const concurrent = 42;',
    ]);
    expect(getTransformCacheStats().inFlightSize).toBe(0);
    expect(getTransformCacheStats().size).toBe(1);

    // Concurrent failures must reject all waiters without caching the error.
    let rejectPending!: (err: Error) => void;
    const failingPromise = new Promise<{ code: string }>((_, reject) => {
      rejectPending = reject;
    });
    esbuildMocks.transform
      .mockReturnValueOnce(failingPromise)
      .mockResolvedValueOnce({ code: 'export const recovered = true;' });

    const failingSource = 'export const broken: = 1;';
    const f1 = transformTypescriptCode(failingSource);
    const f2 = transformTypescriptCode(failingSource);

    expect(esbuildMocks.transform).toHaveBeenCalledTimes(2);
    expect(getTransformCacheStats().inFlightSize).toBe(1);

    rejectPending(new Error('concurrent syntax error'));

    await expect(f1).rejects.toThrow('concurrent syntax error');
    await expect(f2).rejects.toThrow('concurrent syntax error');
    expect(getTransformCacheStats().inFlightSize).toBe(0);
    expect(getTransformCacheStats().size).toBe(1);

    await expect(transformTypescriptCode(failingSource)).resolves.toBe(
      'export const recovered = true;'
    );
    expect(esbuildMocks.transform).toHaveBeenCalledTimes(3);
  });

  test('refreshes LRU order on duplicate write at capacity without evicting unrelated entries', async () => {
    esbuildMocks.transform.mockImplementation(async (source: string) => ({
      code: `out:${source}`,
    }));

    for (let i = 0; i < TRANSFORM_CACHE_MAX_SIZE; i += 1) {
      await transformTypescriptCode(`const v${i} = ${i};`);
    }
    expect(getTransformCacheStats().size).toBe(TRANSFORM_CACHE_MAX_SIZE);
    expect(esbuildMocks.transform).toHaveBeenCalledTimes(
      TRANSFORM_CACHE_MAX_SIZE
    );

    // Duplicate write for an existing key at capacity must keep size at MAX_SIZE and refresh LRU.
    const key0 = `esm:${'const v0 = 0;'.length}:${(await import('node:crypto'))
      .createHash('sha256')
      .update('const v0 = 0;')
      .digest('hex')}`;
    writeTransformCache(key0, 'out:const v0 = 0;');
    expect(getTransformCacheStats().size).toBe(TRANSFORM_CACHE_MAX_SIZE);

    // Inserting one new entry should evict v1 (now oldest), NOT v0.
    await transformTypescriptCode('const vExtra = 999;');
    expect(getTransformCacheStats().size).toBe(TRANSFORM_CACHE_MAX_SIZE);

    const callsBeforeCheck = esbuildMocks.transform.mock.calls.length;
    await expect(transformTypescriptCode('const v0 = 0;')).resolves.toBe(
      'out:const v0 = 0;'
    );
    expect(esbuildMocks.transform).toHaveBeenCalledTimes(callsBeforeCheck);

    await expect(transformTypescriptCode('const v1 = 1;')).resolves.toBe(
      'out:const v1 = 1;'
    );
    expect(esbuildMocks.transform).toHaveBeenCalledTimes(callsBeforeCheck + 1);
  });

  test('enforces per-entry byte limit and total cache byte limit', async () => {
    const oversizedCode = 'x'.repeat(TRANSFORM_CACHE_MAX_ENTRY_BYTES + 1);
    esbuildMocks.transform
      .mockResolvedValueOnce({ code: oversizedCode })
      .mockResolvedValueOnce({ code: oversizedCode });

    const oversizedSource = 'export const huge = "...";';
    await expect(transformTypescriptCode(oversizedSource)).resolves.toBe(
      oversizedCode
    );
    expect(getTransformCacheStats()).toEqual({
      size: 0,
      totalBytes: 0,
      inFlightSize: 0,
    });

    // Repeat call must re-run esbuild because oversized entries are skipped.
    await expect(transformTypescriptCode(oversizedSource)).resolves.toBe(
      oversizedCode
    );
    expect(esbuildMocks.transform).toHaveBeenCalledTimes(2);

    // Total byte cap: write entries under the per-entry cap until totalBytes > MAX_TOTAL_BYTES.
    const chunkBytes = 200 * 1024;
    const chunkCode = 'a'.repeat(chunkBytes);
    const totalEntries =
      Math.floor(TRANSFORM_CACHE_MAX_TOTAL_BYTES / chunkBytes) + 5;

    esbuildMocks.transform.mockImplementation(async (src: string) => ({
      code: `${src.slice(0, 8)}${chunkCode.slice(8)}`,
    }));

    for (let i = 0; i < totalEntries; i += 1) {
      await transformTypescriptCode(`const id_${String(i).padStart(4, '0')} = 1;`);
    }

    const stats = getTransformCacheStats();
    expect(stats.totalBytes).toBeLessThanOrEqual(
      TRANSFORM_CACHE_MAX_TOTAL_BYTES
    );
    expect(stats.size).toBeLessThan(totalEntries);
    expect(stats.size).toBe(
      Math.floor(TRANSFORM_CACHE_MAX_TOTAL_BYTES / chunkBytes)
    );

    // Verify oldest entry was evicted while newest entry remains cached.
    const callsBefore = esbuildMocks.transform.mock.calls.length;
    await transformTypescriptCode(
      `const id_${String(totalEntries - 1).padStart(4, '0')} = 1;`
    );
    expect(esbuildMocks.transform).toHaveBeenCalledTimes(callsBefore);

    await transformTypescriptCode('const id_0000 = 1;');
    expect(esbuildMocks.transform).toHaveBeenCalledTimes(callsBefore + 1);
  });
});
