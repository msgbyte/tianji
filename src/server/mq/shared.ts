export type MQMessageType = 'surveyClassify' | 'surveyTranslation';
export type MQMessage = readonly [type: MQMessageType, payload: string];

export class InProcessMessageQueue {
  private readonly buffer: MQMessage[] = [];
  private readonly waiters: Array<
    (result: IteratorResult<MQMessage, void>) => void
  > = [];
  private closed = false;

  async send(message: MQMessage): Promise<void> {
    if (this.closed) {
      throw new Error('Message queue is closed');
    }

    const waiter = this.waiters.shift();
    if (waiter) {
      waiter({ value: message, done: false });
      return;
    }

    this.buffer.push(message);
  }

  close(): void {
    if (this.closed) {
      return;
    }

    this.closed = true;
    while (this.waiters.length > 0) {
      const waiter = this.waiters.shift();
      waiter?.({ value: undefined, done: true });
    }
  }

  async *[Symbol.asyncIterator](): AsyncIterableIterator<MQMessage> {
    while (true) {
      if (this.buffer.length > 0) {
        yield this.buffer.shift()!;
        continue;
      }

      if (this.closed) {
        return;
      }

      const next = await new Promise<IteratorResult<MQMessage, void>>(
        (resolve) => {
          this.waiters.push(resolve);
        }
      );

      if (next.done) {
        return;
      }

      yield next.value;
    }
  }
}

export const mqChannel = new InProcessMessageQueue();
