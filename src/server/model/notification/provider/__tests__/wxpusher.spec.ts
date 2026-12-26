import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { type ContentToken, token } from '../../token/index.js';
import { wxpusher } from '../wxpusher.js';

const fetchMock = vi.fn<typeof fetch>();
const send = (
  simplePushToken: string,
  title = 'Backup',
  message: ContentToken[] = [
    token.text('Finished'),
    token.newline(),
    token.text('Listo'),
  ]
) =>
  wxpusher.send(
    {
      name: 'Monitor',
      type: 'wxpusher',
      payload: { simplePushToken },
    },
    title,
    message
  );

async function sentContent(title: string, message: ContentToken[]) {
  fetchMock.mockResolvedValueOnce(
    Response.json({ code: 1000, data: [{ code: 1000 }] })
  );
  await send('SPT_demo', title, message);
  return JSON.parse(String(fetchMock.mock.calls[0][1]?.body)).content;
}

describe('WxPusher notification provider', () => {
  beforeEach(() => {
    vi.stubGlobal('fetch', fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    fetchMock.mockReset();
  });

  test('sends one plain text alert to the fixed endpoint', async () => {
    fetchMock.mockResolvedValueOnce(
      Response.json({ code: 1000, data: [{ code: 1000 }] })
    );
    await send(' SPT_demo ');

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledWith(
      'https://wxpusher.zjiecode.com/api/send/message/simple-push',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          spt: 'SPT_demo',
          content: 'Backup\n\nFinished\nListo',
          contentType: 1,
        }),
        redirect: 'error',
        signal: expect.any(AbortSignal),
      }
    );
  });

  test.each([
    ['Certificate expires', 'Certificate expires', 'Certificate expires'],
    ['Up', 'Up\nTime: 12:00', 'Up\nTime: 12:00'],
    ['Down', 'Down\r\nError: timeout', 'Down\r\nError: timeout'],
    ['Down\r', 'Down\r\nError: timeout', 'Down\r\nError: timeout'],
    ['Up', 'Updates available', 'Up\n\nUpdates available'],
  ])('only adds a distinct title: %j', async (title, body, expected) => {
    expect(await sentContent(title, [token.text(body)])).toBe(expected);
  });

  test('keeps links in feed reports, including nested lists', async () => {
    const content = await sentContent('Feed', [
      token.list([
        [token.text('Event'), token.url('https://example.com/event', '[→]')],
        [
          token.list([
            [token.text('State'), token.url('https://example.com/state')],
          ]),
        ],
      ]),
    ]);
    expect(content).toBe(
      'Feed\n\nEvent https://example.com/event\nState https://example.com/state'
    );
  });

  test.each([
    '',
    'SPT_',
    'AT_demo',
    'SPT_a,SPT_b',
    'https://example.com/SPT_demo',
  ])('rejects invalid input before any request: %s', async (input) => {
    await expect(send(input)).rejects.toThrow('Invalid WxPusher');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  test.each([
    null,
    { code: 1001, data: [{ code: 1000 }] },
    { code: 1000 },
    { code: 1000, data: [] },
    { code: 1000, data: [null] },
    { code: 1000, data: [{ code: 1001, status: 'SPT_demo' }] },
    { code: 1000, data: [{ code: 1000 }, { code: 1000 }] },
  ])('checks the envelope and the single target: %j', async (body) => {
    fetchMock.mockResolvedValueOnce(Response.json(body));
    await expect(send('SPT_demo')).rejects.toThrow(
      /^WxPusher did not accept the notification$/
    );
  });

  test('does not expose errors or response text', async () => {
    fetchMock
      .mockRejectedValueOnce(new Error('SPT_demo'))
      .mockResolvedValueOnce(new Response('SPT_demo', { status: 503 }))
      .mockResolvedValueOnce(new Response('SPT_demo'));

    for (let i = 0; i < 3; i++) {
      await expect(send('SPT_demo')).rejects.toThrow(
        /^WxPusher notification request failed$/
      );
    }
  });
});
