// @vitest-environment jsdom
import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

class FakeSocket {
  public connected = false;
  public readonly emit = vi.fn();
  public readonly emitWithAck = vi.fn(async () => undefined);
  public readonly connect = vi.fn(() => {
    this.connected = true;
  });
  public readonly disconnect = vi.fn(() => {
    this.connected = false;
  });
  private readonly listeners = new Map<string, Set<(...args: any[]) => void>>();

  get disconnected() {
    return !this.connected;
  }

  on = vi.fn((event: string, listener: (...args: any[]) => void) => {
    let set = this.listeners.get(event);
    if (!set) {
      set = new Set();
      this.listeners.set(event, set);
    }
    set.add(listener);
    return this;
  });

  off = vi.fn((event: string, listener?: (...args: any[]) => void) => {
    if (!listener) {
      this.listeners.delete(event);
      return this;
    }
    this.listeners.get(event)?.delete(listener);
    return this;
  });

  removeAllListeners = vi.fn(() => {
    this.listeners.clear();
    return this;
  });

  trigger(event: string, ...args: any[]) {
    if (event === 'connect') {
      this.connected = true;
    } else if (event === 'disconnect') {
      this.connected = false;
    }

    for (const listener of Array.from(this.listeners.get(event) ?? [])) {
      listener(...args);
    }
  }
}

const mocks = vi.hoisted(() => ({
  createdSockets: [] as FakeSocket[],
  io: vi.fn(),
  isLogined: true,
}));

vi.mock('socket.io-client', () => ({
  io: mocks.io,
}));

vi.mock('../store/user', () => ({
  useIsLogined: () => mocks.isLogined,
}));

import {
  createSocketIOClient,
  disconnectSocketIOClient,
  useSocket,
  useSocketConnected,
  useSocketSubscribeData,
  useSocketSubscribeList,
} from './socketio';

describe('client socketio subscriptions', () => {
  beforeEach(() => {
    mocks.createdSockets = [];
    mocks.isLogined = true;
    mocks.io.mockReset();
    mocks.io.mockImplementation(() => {
      const socket = new FakeSocket();
      mocks.createdSockets.push(socket);
      return socket;
    });
  });

  afterEach(() => {
    disconnectSocketIOClient();
  });

  test('connects to default namespace with auth.workspaceId and ref-counts subscriptions', () => {
    createSocketIOClient('workspace-a');
    expect(mocks.io).toHaveBeenCalledWith('/', {
      transports: ['websocket'],
      reconnectionDelayMax: 10000,
      forceNew: true,
      auth: {
        workspaceId: 'workspace-a',
      },
    });

    const socket = mocks.createdSockets[0];
    act(() => {
      socket.trigger('connect');
    });

    const { result } = renderHook(() => useSocket());
    const listenerA = vi.fn();
    const listenerB = vi.fn();

    let unsubA!: () => void;
    let unsubB!: () => void;
    act(() => {
      unsubA = result.current.subscribe(
        'onReceivePlaygroundWebhookRequest',
        listenerA
      );
      unsubB = result.current.subscribe(
        'onReceivePlaygroundWebhookRequest',
        listenerB
      );
    });

    expect(socket.emit).toHaveBeenCalledTimes(1);
    expect(socket.emit).toHaveBeenCalledWith('$subscribe', {
      name: 'onReceivePlaygroundWebhookRequest',
    });

    const payload1 = {
      id: 'req#1',
      headers: {},
      body: '{"ok":true}',
      method: 'POST',
      url: '/webhook/1',
      createdAt: 1700000000000,
    };
    const payload2 = {
      ...payload1,
      id: 'req#2',
      url: '/webhook/2',
    };

    act(() => {
      socket.trigger('onReceivePlaygroundWebhookRequest', payload1);
    });

    expect(listenerA).toHaveBeenCalledWith(payload1);
    expect(listenerB).toHaveBeenCalledWith(payload1);

    act(() => {
      unsubA();
    });
    expect(socket.emit).not.toHaveBeenCalledWith('$unsubscribe', {
      name: 'onReceivePlaygroundWebhookRequest',
    });

    act(() => {
      socket.trigger('onReceivePlaygroundWebhookRequest', payload2);
    });
    expect(listenerA).toHaveBeenCalledTimes(1);
    expect(listenerB).toHaveBeenCalledTimes(2);

    act(() => {
      unsubB();
    });
    expect(socket.emit).toHaveBeenCalledWith('$unsubscribe', {
      name: 'onReceivePlaygroundWebhookRequest',
    });
  });

  test('replays cached snapshot for late useSocketSubscribeData subscribers without re-subscribing', () => {
    createSocketIOClient('workspace-a');
    const socket = mocks.createdSockets[0];
    act(() => {
      socket.trigger('connect');
    });

    const first = renderHook(() =>
      useSocketSubscribeData<Record<string, unknown>>(
        'onServerStatusUpdate',
        {}
      )
    );

    act(() => {
      socket.trigger('onServerStatusUpdate', { node1: { status: 'up' } });
    });
    expect(first.result.current).toEqual({ node1: { status: 'up' } });

    const second = renderHook(() =>
      useSocketSubscribeData<Record<string, unknown>>(
        'onServerStatusUpdate',
        {}
      )
    );

    expect(second.result.current).toEqual({ node1: { status: 'up' } });
    expect(
      socket.emit.mock.calls.filter(([event]) => event === '$subscribe')
    ).toHaveLength(1);
  });

  test('does not replay historical events for late useSocketSubscribeList subscribers', () => {
    createSocketIOClient('workspace-a');
    const socket = mocks.createdSockets[0];
    act(() => {
      socket.trigger('connect');
    });

    const payload1 = {
      id: 'req#1',
      headers: {},
      body: '{"ok":true}',
      method: 'POST',
      url: '/webhook/1',
      createdAt: 1700000000000,
    };
    const payload2 = {
      ...payload1,
      id: 'req#2',
      url: '/webhook/2',
    };

    const first = renderHook(() =>
      useSocketSubscribeList('onReceivePlaygroundWebhookRequest')
    );

    act(() => {
      socket.trigger('onReceivePlaygroundWebhookRequest', payload1);
    });
    expect(first.result.current).toEqual([payload1]);

    const second = renderHook(() =>
      useSocketSubscribeList('onReceivePlaygroundWebhookRequest')
    );
    expect(second.result.current).toEqual([]);

    act(() => {
      socket.trigger('onReceivePlaygroundWebhookRequest', payload2);
    });
    expect(first.result.current).toEqual([payload1, payload2]);
    expect(second.result.current).toEqual([payload2]);
  });

  test('resubscribes active channels automatically after reconnect and workspace switch', () => {
    // Subscribe before client initialization to confirm deferred binding works.
    const dataHook = renderHook(() =>
      useSocketSubscribeData<Record<string, unknown>>(
        'onServerStatusUpdate',
        {}
      )
    );
    const connectedHook = renderHook(() => useSocketConnected());
    expect(connectedHook.result.current).toBe(false);

    act(() => {
      createSocketIOClient('workspace-a');
    });
    const socketA = mocks.createdSockets[0];

    act(() => {
      socketA.trigger('connect');
    });
    expect(connectedHook.result.current).toBe(true);
    expect(socketA.emit).toHaveBeenCalledWith('$subscribe', {
      name: 'onServerStatusUpdate',
    });

    act(() => {
      socketA.trigger('onServerStatusUpdate', { wsA: true });
    });
    expect(dataHook.result.current).toEqual({ wsA: true });

    // Disconnect and reconnect on same socket
    act(() => {
      socketA.trigger('disconnect');
    });
    expect(connectedHook.result.current).toBe(false);

    act(() => {
      socketA.trigger('connect');
    });
    expect(connectedHook.result.current).toBe(true);
    expect(
      socketA.emit.mock.calls.filter(([event]) => event === '$subscribe')
    ).toHaveLength(2);

    // Switch workspace: old socket disconnects, state resets, new socket subscribes
    act(() => {
      createSocketIOClient('workspace-b');
    });
    const socketB = mocks.createdSockets[1];
    expect(socketA.disconnect).toHaveBeenCalledTimes(1);
    expect(dataHook.result.current).toEqual({});

    act(() => {
      socketB.trigger('connect');
    });
    expect(socketB.emit).toHaveBeenCalledWith('$subscribe', {
      name: 'onServerStatusUpdate',
    });

    act(() => {
      socketB.trigger('onServerStatusUpdate', { wsB: true });
    });
    expect(dataHook.result.current).toEqual({ wsB: true });
  });

  test('reuses the existing socket when createSocketIOClient is called again for the same workspace', () => {
    act(() => {
      createSocketIOClient('workspace-a');
    });
    const socketA = mocks.createdSockets[0];
    act(() => {
      socketA.trigger('connect');
    });

    act(() => {
      createSocketIOClient('workspace-a');
    });

    expect(mocks.createdSockets).toHaveLength(1);
    expect(socketA.disconnect).not.toHaveBeenCalled();
    expect(socketA.connect).not.toHaveBeenCalled();

    act(() => {
      socketA.trigger('disconnect');
      createSocketIOClient('workspace-a');
    });

    expect(mocks.createdSockets).toHaveLength(1);
    expect(socketA.connect).toHaveBeenCalledTimes(1);
  });
});
