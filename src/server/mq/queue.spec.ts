import { describe, expect, test } from 'vitest';
import { InProcessMessageQueue, type MQMessage } from './shared.js';

describe('InProcessMessageQueue', () => {
  test('buffers messages sent before a consumer starts and drains in FIFO order', async () => {
    const queue = new InProcessMessageQueue();
    await queue.send(['surveyClassify', '{"step":1}']);
    await queue.send(['surveyTranslation', '{"step":2}']);
    queue.close();

    const received: MQMessage[] = [];
    for await (const msg of queue) {
      received.push(msg);
    }

    expect(received).toEqual([
      ['surveyClassify', '{"step":1}'],
      ['surveyTranslation', '{"step":2}'],
    ]);
  });

  test('delivers messages pushed while a consumer is waiting and exits cleanly on close', async () => {
    const queue = new InProcessMessageQueue();
    const received: MQMessage[] = [];

    const consumer = (async () => {
      for await (const msg of queue) {
        received.push(msg);
      }
    })();

    await queue.send(['surveyClassify', '{"id":"a"}']);
    await queue.send(['surveyTranslation', '{"id":"b"}']);
    queue.close();

    await consumer;

    expect(received).toEqual([
      ['surveyClassify', '{"id":"a"}'],
      ['surveyTranslation', '{"id":"b"}'],
    ]);
  });

  test('rejects sends after close', async () => {
    const queue = new InProcessMessageQueue();
    queue.close();

    await expect(
      queue.send(['surveyClassify', '{"id":"late"}'])
    ).rejects.toThrow('Message queue is closed');
  });
});
