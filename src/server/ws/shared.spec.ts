import { afterEach, describe, expect, test, vi } from 'vitest';

type SharedModule = typeof import('./shared.js');
type SubscribeName = keyof import('./shared.js').SubscribeEventMap;

function createSocket(workspaceId: string) {
  const rooms = new Set<string>();
  return {
    id: `socket-${workspaceId}-${Math.random()}`,
    disconnected: false,
    data: { workspaceId },
    rooms,
    emit: vi.fn(),
    join: vi.fn(async (room: string) => {
      rooms.add(room);
    }),
    leave: vi.fn(async (room: string) => {
      rooms.delete(room);
    }),
  } as any;
}

async function importShared(): Promise<SharedModule> {
  vi.resetModules();
  return import('./shared.js');
}

async function subscribe(
  shared: SharedModule,
  socket: any,
  name: SubscribeName
) {
  await new Promise<void>((resolve) => {
    shared.socketEventBus.emit('$subscribe', { name }, socket, () => {
      resolve();
    });
  });
}

async function unsubscribe(
  shared: SharedModule,
  socket: any,
  name: SubscribeName
) {
  await new Promise<void>((resolve) => {
    shared.socketEventBus.emit('$unsubscribe', { name }, socket, () => {
      resolve();
    });
  });
}

afterEach(() => {
  vi.resetModules();
  vi.restoreAllMocks();
});

describe('websocket room subscriptions', () => {
  test('joins workspace and wildcard rooms on subscribe and leaves on unsubscribe', async () => {
    const shared = await importShared();
    const socket = createSocket('workspace-a');

    await subscribe(shared, socket, 'onServerStatusUpdate');

    expect(socket.join).toHaveBeenCalledWith(
      'workspace-a:onServerStatusUpdate'
    );
    expect(socket.join).toHaveBeenCalledWith('*:onServerStatusUpdate');
    expect(socket.rooms.has('workspace-a:onServerStatusUpdate')).toBe(true);
    expect(socket.rooms.has('*:onServerStatusUpdate')).toBe(true);

    await unsubscribe(shared, socket, 'onServerStatusUpdate');

    expect(socket.leave).toHaveBeenCalledWith(
      'workspace-a:onServerStatusUpdate'
    );
    expect(socket.leave).toHaveBeenCalledWith('*:onServerStatusUpdate');
    expect(socket.rooms.size).toBe(0);
  });

  test('ignores unknown event names during subscribe and unsubscribe', async () => {
    const shared = await importShared();
    const socket = createSocket('workspace-a');

    await new Promise<void>((resolve) => {
      shared.socketEventBus.emit(
        '$subscribe',
        { name: 'workspace-b:onServerStatusUpdate' as any },
        socket,
        () => resolve()
      );
    });

    expect(socket.join).not.toHaveBeenCalled();

    await new Promise<void>((resolve) => {
      shared.socketEventBus.emit(
        '$unsubscribe',
        { name: 'unknownEvent' as any },
        socket,
        () => resolve()
      );
    });

    expect(socket.leave).not.toHaveBeenCalled();
  });

  test('emits initial data from registered initializers on subscribe', async () => {
    const shared = await importShared();
    const socket = createSocket('workspace-a');
    shared.createSubscribeInitializer('onServerStatusUpdate', async (wsId) => ({
      node1: { workspaceId: wsId } as any,
    }));

    await subscribe(shared, socket, 'onServerStatusUpdate');

    expect(socket.emit).toHaveBeenCalledWith('onServerStatusUpdate', {
      node1: { workspaceId: 'workspace-a' },
    });
  });

  test('leaves room and skips initializer emission if unsubscribed while join is pending', async () => {
    const shared = await importShared();
    const socket = createSocket('workspace-a');
    const joinResolvers: Array<() => void> = [];
    socket.join = vi.fn(
      (room: string) =>
        new Promise<void>((resolve) => {
          socket.rooms.add(room);
          joinResolvers.push(resolve);
        })
    );
    const initializer = vi.fn(async () => ({ ok: true }) as any);
    shared.createSubscribeInitializer('onServerStatusUpdate', initializer);

    const subscribeDone = new Promise<void>((resolve) => {
      shared.socketEventBus.emit(
        '$subscribe',
        { name: 'onServerStatusUpdate' },
        socket,
        () => resolve()
      );
    });

    // Wait one microtask so the queued join starts before cleanup runs.
    await Promise.resolve();
    expect(joinResolvers).toHaveLength(2);

    shared.cleanupSocketSubscriptions(socket);
    for (const resolve of joinResolvers) {
      resolve();
    }
    await subscribeDone;

    expect(socket.leave).toHaveBeenCalledWith(
      'workspace-a:onServerStatusUpdate'
    );
    expect(socket.leave).toHaveBeenCalledWith('*:onServerStatusUpdate');
    expect(initializer).not.toHaveBeenCalled();
    expect(socket.emit).not.toHaveBeenCalled();
  });

  test('serializes rapid subscribe -> unsubscribe -> subscribe without losing room membership', async () => {
    const shared = await importShared();
    const socket = createSocket('workspace-a');
    const firstJoinResolvers: Array<() => void> = [];
    let callCount = 0;

    socket.join = vi.fn((room: string) => {
      callCount += 1;
      if (callCount <= 2) {
        return new Promise<void>((resolve) => {
          firstJoinResolvers.push(() => {
            socket.rooms.add(room);
            resolve();
          });
        });
      }
      socket.rooms.add(room);
      return Promise.resolve();
    });

    const firstDone = new Promise<void>((resolve) => {
      shared.socketEventBus.emit(
        '$subscribe',
        { name: 'onServerStatusUpdate' },
        socket,
        () => resolve()
      );
    });

    // Wait one microtask so the first join is in flight before enqueueing
    // the rapid unsubscribe + re-subscribe.
    await Promise.resolve();
    expect(firstJoinResolvers).toHaveLength(2);

    const unsubDone = new Promise<void>((resolve) => {
      shared.socketEventBus.emit(
        '$unsubscribe',
        { name: 'onServerStatusUpdate' },
        socket,
        () => resolve()
      );
    });
    const secondDone = new Promise<void>((resolve) => {
      shared.socketEventBus.emit(
        '$subscribe',
        { name: 'onServerStatusUpdate' },
        socket,
        () => resolve()
      );
    });

    for (const resolve of firstJoinResolvers) {
      resolve();
    }

    await Promise.all([firstDone, unsubDone, secondDone]);

    expect(socket.rooms.has('workspace-a:onServerStatusUpdate')).toBe(true);
    expect(socket.rooms.has('*:onServerStatusUpdate')).toBe(true);
  });

  test('bridges subscribeEventBus emissions to Socket.IO rooms and unbinds cleanly', async () => {
    const shared = await importShared();
    const roomEmit = vi.fn();
    const fakeIo = {
      to: vi.fn(() => ({ emit: roomEmit })),
    } as any;

    const unbind = shared.bindSubscribeEventBusToSocketIO(fakeIo);

    shared.subscribeEventBus.emit('onServerStatusUpdate', 'workspace-a', {
      ok: true,
    } as any);
    expect(fakeIo.to).toHaveBeenCalledWith('workspace-a:onServerStatusUpdate');
    expect(roomEmit).toHaveBeenCalledWith('onServerStatusUpdate', { ok: true });

    shared.subscribeEventBus.emit('onServerStatusUpdate', '*', {
      all: true,
    } as any);
    expect(fakeIo.to).toHaveBeenCalledWith('*:onServerStatusUpdate');
    expect(roomEmit).toHaveBeenCalledWith('onServerStatusUpdate', {
      all: true,
    });

    unbind();
    fakeIo.to.mockClear();
    roomEmit.mockClear();

    shared.subscribeEventBus.emit('onServerStatusUpdate', 'workspace-a', {
      ok: false,
    } as any);
    expect(fakeIo.to).not.toHaveBeenCalled();
    expect(roomEmit).not.toHaveBeenCalled();
  });
});
