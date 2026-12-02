import { afterEach, describe, expect, test, vi } from 'vitest';
import puppeteer from 'puppeteer';
import { SsrfBlockedError } from '../ssrf.js';
import { generateLighthouse } from './lighthouse.js';

vi.mock('puppeteer', () => ({
  default: {
    launch: vi.fn(),
  },
}));

vi.mock('lighthouse', () => ({
  default: vi.fn(),
  generateReport: vi.fn(),
}));

afterEach(() => {
  vi.clearAllMocks();
});

describe('generateLighthouse SSRF protection', () => {
  test('blocks cloud metadata, loopback, private, and non-HTTP URLs before launching Chromium', async () => {
    for (const target of [
      'http://169.254.169.254/latest/meta-data/',
      'http://127.0.0.1:12345/_prom/metrics',
      'http://10.0.0.1/internal',
      'file:///etc/passwd',
    ]) {
      await expect(generateLighthouse(target)).rejects.toThrow(
        SsrfBlockedError
      );
    }

    expect(puppeteer.launch).not.toHaveBeenCalled();
  });
});
