import { register } from 'prom-client';
import { afterEach, expect, test, vi } from 'vitest';
import { promCloudflareChatImageDownloadDuration } from '../../utils/prometheus/client.js';
import { getCloudflareChatImageRequest } from './cloudflareChatImages.js';

const cf =
  'https://api.cloudflare.com/client/v4/accounts/0123456789abcdef0123456789abcdef/ai/v1';
const url = 'https://cdn.example.com/frame.webp';
const inline = 'data:image/webp;base64,YWJj';
const part = (url: string) => ({
  type: 'image_url',
  image_url: { url, detail: 'high' },
});
const messages = (...urls: string[]) => [
  { role: 'user', content: urls.map(part) },
];
const mib = 1024 * 1024;

afterEach(() => vi.unstubAllGlobals());

async function expectImageCounts(processing: number, queued: number) {
  const metric = register.getSingleMetric(
    'tianji_ai_gateway_cloudflare_chat_images'
  )!;
  const { values } = await metric.get();
  const counts = Object.fromEntries(
    values.map(({ labels, value }) => [labels.state, value])
  );
  expect(counts).toEqual({ processing, queued });
}

test('only downloads remote image parts on the Workers AI v1 route', () => {
  for (const base of [
    undefined,
    'https://provider.invalid/v1',
    cf + '/other',
    cf.replace('api.', 'gateway.'),
  ]) {
    expect(getCloudflareChatImageRequest(base, messages(url))).toBeUndefined();
  }
  expect(getCloudflareChatImageRequest(cf, messages(inline))).toBeUndefined();
});

test('downloads images from unrelated HTTP and HTTPS hosts without configuration', async () => {
  const other = 'http://images.example.org/frame.png?size=large';
  const fetch = vi
    .fn()
    .mockResolvedValueOnce(
      new Response('abc', { headers: { 'content-type': 'image/webp' } })
    )
    .mockResolvedValueOnce(
      new Response('def', { headers: { 'content-type': 'image/png' } })
    );
  vi.stubGlobal('fetch', fetch);
  const request = getCloudflareChatImageRequest(cf, [
    ...messages(url, inline),
    ...messages(other),
  ])!;
  try {
    await expectImageCounts(0, 0);
    const result = await request.download(new AbortController().signal);
    await expectImageCounts(2, 0);
    expect(fetch.mock.calls.map(([source]) => source.href)).toEqual([
      url,
      other,
    ]);
    expect(result).toEqual([
      ...messages(inline, inline),
      ...messages('data:image/png;base64,ZGVm'),
    ]);
  } finally {
    request.release();
  }
  await expectImageCounts(0, 0);
});

test('rejects a malformed remote image URL before contacting the provider', () => {
  expect(() => getCloudflareChatImageRequest(cf, messages('https://'))).toThrow(
    expect.objectContaining({ status: 400 })
  );
});

test('records seconds per successful remote image even when a later download fails', async () => {
  const duration = promCloudflareChatImageDownloadDuration;
  duration.reset();
  vi.useFakeTimers({ toFake: ['hrtime'] });
  const fetch = vi.fn((target: URL) => {
    vi.advanceTimersByTime(250);
    return Promise.resolve(
      new Response(target.search ? '' : 'abc', {
        headers: { 'content-type': 'image/webp' },
      })
    );
  });
  vi.stubGlobal('fetch', fetch);
  const request = getCloudflareChatImageRequest(
    cf,
    messages(url, inline, url, url + '?empty')
  )!;
  try {
    await expect(
      request.download(new AbortController().signal)
    ).rejects.toThrow('Empty or incomplete chat image.');
    const { name, values } = await duration.get();
    expect(values).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ metricName: name + '_count', value: 2 }),
        expect.objectContaining({ metricName: name + '_sum', value: 0.5 }),
      ])
    );
  } finally {
    request.release();
    vi.useRealTimers();
  }
});

test('encodes arbitrary stream boundaries and changes only the outbound image part', async () => {
  const bytes = Buffer.alloc(100_001);
  for (let i = 0; i < bytes.length; i++) bytes[i] = i % 251;
  const stream = new ReadableStream({
    start(controller) {
      for (const chunk of [
        bytes.subarray(0, 1),
        bytes.subarray(1, 65_537),
        bytes.subarray(65_537),
      ])
        controller.enqueue(chunk);
      controller.close();
    },
  });
  const fetch = vi.fn().mockResolvedValue(
    new Response(stream, {
      headers: {
        'content-type': 'image/webp',
        'content-encoding': 'gzip',
        'content-length': '37',
      },
    })
  );
  vi.stubGlobal('fetch', fetch);
  const input = [{ role: 'system', content: 'Draw' }, ...messages(url, inline)];
  const request = getCloudflareChatImageRequest(cf + '/', input)!;
  try {
    const output = await request.download(new AbortController().signal);
    expect(output[0]).toBe(input[0]);
    expect(output[1].content[0]).toEqual(
      part('data:image/webp;base64,' + bytes.toString('base64'))
    );
    expect(output[1].content[1]).toBe(input[1].content[1]);
    expect(input[1].content[0]).toEqual(part(url));
    expect(fetch).toHaveBeenCalledTimes(1);
  } finally {
    request.release();
  }
});

test.each([
  ['large chunked image', 4 * mib + 1, {}, 413],
  ['large declared image', 1, { 'content-length': String(4 * mib + 1) }, 413],
  ['truncated image', 1, { 'content-length': '2' }, 400],
  ['empty image', 0, {}, 400],
  ['non-image', 10, { 'content-type': 'text/html' }, 400],
] as const)('rejects %s', async (_label, size, headers, status) => {
  vi.stubGlobal(
    'fetch',
    vi.fn().mockResolvedValue(
      new Response(new Uint8Array(size), {
        headers: { 'content-type': 'image/png', ...headers },
      })
    )
  );
  const request = getCloudflareChatImageRequest(cf, messages(url))!;
  try {
    await expect(
      request.download(new AbortController().signal)
    ).rejects.toMatchObject({ status });
  } finally {
    request.release();
  }
});

test('enforces per-request image count and total byte limits', async () => {
  expect(() =>
    getCloudflareChatImageRequest(cf, messages(...Array(9).fill(url)))
  ).toThrow('eight');
  const fetch = vi.fn(() =>
    Promise.resolve(
      new Response(new Uint8Array(4 * mib), {
        headers: { 'content-type': 'image/png' },
      })
    )
  );
  vi.stubGlobal('fetch', fetch);
  const request = getCloudflareChatImageRequest(cf, messages(url, url, url))!;
  try {
    await expect(
      request.download(new AbortController().signal)
    ).rejects.toMatchObject({ status: 413 });
    expect(fetch).toHaveBeenCalledTimes(2);
  } finally {
    request.release();
  }
  await expectImageCounts(0, 0);
});

function startImageRequest(index: number, ...extraUrls: string[]) {
  const controller = new AbortController();
  const request = getCloudflareChatImageRequest(
    cf,
    messages(url + '?' + index, ...extraUrls)
  )!;
  return {
    controller,
    download: request.download(controller.signal),
    release: request.release,
  };
}

function mockImageFetch() {
  const fetch = vi.fn((_target: URL) =>
    Promise.resolve(
      new Response('abc', { headers: { 'content-type': 'image/png' } })
    )
  );
  vi.stubGlobal('fetch', fetch);
  return fetch;
}

test('admits eight requests, then serves waiting clients in order and skips disconnects', async () => {
  const fetch = mockImageFetch();
  const active = Array.from({ length: 8 }, (_, i) => startImageRequest(i));
  await Promise.all(active.map((request) => request.download));
  const first = startImageRequest(8);
  const cancelled = startImageRequest(9, url, inline);
  const last = startImageRequest(10);
  try {
    await expectImageCounts(8, 4);
    cancelled.controller.abort();
    await expect(cancelled.download).rejects.toMatchObject({
      name: 'AbortError',
    });
    cancelled.release();
    await expectImageCounts(8, 2);
    expect(fetch).toHaveBeenCalledTimes(8);
    active[0].release();
    active[0].release();
    await first.download;
    await expectImageCounts(8, 1);
    expect(fetch.mock.calls.map(([target]) => target.search)).toEqual(
      Array.from({ length: 9 }, (_, i) => '?' + i)
    );
    first.release();
    await last.download;
    await expectImageCounts(8, 0);
    expect(fetch.mock.calls.at(-1)![0].search).toBe('?10');
  } finally {
    active.forEach((request) => request.release());
    first.release();
    last.release();
  }
  await expectImageCounts(0, 0);
});

test('bounds the waiting queue and frees expired entries without downloading', async () => {
  vi.useFakeTimers();
  const fetch = mockImageFetch();
  const active = Array.from({ length: 8 }, (_, i) => startImageRequest(i));
  try {
    await Promise.all(active.map((request) => request.download));
    const waiting = Array.from({ length: 32 }, (_, i) =>
      startImageRequest(8 + i)
    );
    const expired = Promise.all(
      waiting.map((request) =>
        expect(request.download).rejects.toMatchObject({
          status: 503,
          message: expect.stringContaining('timed out'),
        })
      )
    );
    await expect(startImageRequest(40).download).rejects.toMatchObject({
      status: 503,
      message: expect.stringContaining('full'),
    });
    await expectImageCounts(8, 32);
    await vi.advanceTimersByTimeAsync(30_000);
    await expired;
    await expectImageCounts(8, 0);
    expect(fetch).toHaveBeenCalledTimes(8);
    const next = startImageRequest(41);
    active[0].release();
    await next.download;
    next.release();
    expect(fetch.mock.calls.at(-1)![0].search).toBe('?41');
  } finally {
    active.forEach((request) => request.release());
    vi.useRealTimers();
  }
});
