import OpenAI from 'openai';
import { inspect } from 'node:util';
import { afterEach, expect, test, vi } from 'vitest';

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

test.each(['', 'event: error\n'])(
  'malformed OpenAI stream events fail without logging their contents (%j)',
  async (event) => {
    vi.stubEnv('DEBUG', 'false');
    const stdout = vi.spyOn(console, 'log').mockImplementation(() => {});
    const stderr = vi.spyOn(console, 'error').mockImplementation(() => {});
    const client = new OpenAI({
      apiKey: 'test',
      fetch: vi.fn().mockResolvedValue(
        new Response(event + 'data: {"private-stream-content"\n\n', {
          headers: { 'content-type': 'text/event-stream' },
        })
      ),
    });
    const stream = await client.chat.completions.create({
      model: 'test',
      messages: [],
      stream: true,
    });

    await expect(stream[Symbol.asyncIterator]().next()).rejects.toThrow(
      SyntaxError
    );
    expect(stdout).not.toHaveBeenCalled();
    expect(stderr).not.toHaveBeenCalled();
  }
);

test('OpenAI debug logs omit request, response and error details', async () => {
  vi.stubEnv('DEBUG', 'true');
  const stdout = vi.spyOn(console, 'log').mockImplementation(() => {});
  const stderr = vi.spyOn(console, 'error').mockImplementation(() => {});
  const client = new OpenAI({
    apiKey: 'test',
    baseURL: 'https://upstream.invalid/private-path',
    defaultHeaders: { 'x-trace': 'private-header' },
    fetch: vi
      .fn()
      .mockResolvedValueOnce(
        new Response(null, {
          status: 503,
          headers: { 'retry-after-ms': '1', 'x-trace': 'private-retry-header' },
        })
      )
      .mockResolvedValueOnce(Response.json({ id: 'private-response' }))
      .mockResolvedValueOnce(new Response('private-error', { status: 400 })),
  });
  const request = { model: 'test', input: 'private-prompt' };

  await expect(client.responses.create(request)).resolves.toMatchObject({
    id: 'private-response',
  });
  await expect(client.responses.create(request)).rejects.toThrow(
    'private-error'
  );
  expect(stdout).toHaveBeenCalledWith('OpenAI:DEBUG:response', 200);
  expect(
    inspect([stdout.mock.calls, stderr.mock.calls], { depth: null })
  ).not.toContain('private-');
});
