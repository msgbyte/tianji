import { io, Socket } from 'socket.io-client';
import type { SubscribeEventMap, SocketEventMap } from '../../server/ws/shared';
import { create } from 'zustand';
import { useEvent } from '../hooks/useEvent';
import { useEffect, useReducer, useRef, useState } from 'react';
import { useIsLogined } from '../store/user';

const useSocketStore = create<{
  socket: Socket | null;
  workspaceId: string | null;
  connected: boolean;
}>(() => ({
  socket: null,
  workspaceId: null,
  connected: false,
}));

type SocketEventData<Name extends keyof SocketEventMap> = Parameters<
  SocketEventMap[Name]
>[0];

type SocketEventRet<Name extends keyof SocketEventMap> = Parameters<
  NonNullable<Parameters<SocketEventMap[Name]>[2]>
>[0];

type SubscribeEventData<Name extends keyof SubscribeEventMap> = Parameters<
  SubscribeEventMap[Name]
>[1];

export interface SubscribeOptions {
  replayLast?: boolean;
}

interface ChannelState {
  listeners: Set<(data: any) => void>;
  hasLastData: boolean;
  lastData: any;
  handler: (data: any) => void;
  boundSocket: Socket | null;
}

const channels = new Map<keyof SubscribeEventMap, ChannelState>();

function getOrCreateChannel(name: keyof SubscribeEventMap): ChannelState {
  const existing = channels.get(name);
  if (existing) {
    return existing;
  }

  const state: ChannelState = {
    listeners: new Set(),
    hasLastData: false,
    lastData: undefined,
    boundSocket: null,
    handler: (data: any) => {
      state.hasLastData = true;
      state.lastData = data;
      for (const listener of Array.from(state.listeners)) {
        listener(data);
      }
    },
  };
  channels.set(name, state);
  return state;
}

function bindChannelToSocket(
  socket: Socket,
  name: keyof SubscribeEventMap,
  state: ChannelState
) {
  if (state.boundSocket === socket) {
    return;
  }

  if (state.boundSocket) {
    state.boundSocket.off(name, state.handler);
  }

  socket.on(name, state.handler);
  state.boundSocket = socket;
}

function unbindChannelFromSocket(
  name: keyof SubscribeEventMap,
  state: ChannelState
) {
  if (state.boundSocket) {
    state.boundSocket.off(name, state.handler);
    state.boundSocket = null;
  }
}

function syncSubscriptionsOnSocket(socket: Socket) {
  if (useSocketStore.getState().socket !== socket) {
    return;
  }

  for (const [name, state] of channels.entries()) {
    if (state.listeners.size === 0) {
      continue;
    }

    bindChannelToSocket(socket, name, state);
    socket.emit('$subscribe', { name });
  }
}

function subscribeToEvent<T extends keyof SubscribeEventMap>(
  name: T,
  onData: (data: SubscribeEventData<T>) => void,
  options: SubscribeOptions = {}
) {
  const state = getOrCreateChannel(name);
  const wasEmpty = state.listeners.size === 0;
  state.listeners.add(onData);

  const socket = useSocketStore.getState().socket;
  if (wasEmpty && socket) {
    bindChannelToSocket(socket, name, state);
    if (socket.connected) {
      socket.emit('$subscribe', { name });
    }
  } else if (!wasEmpty && options.replayLast && state.hasLastData) {
    onData(state.lastData);
  }

  let active = true;
  return () => {
    if (!active) {
      return;
    }
    active = false;

    state.listeners.delete(onData);
    if (state.listeners.size === 0) {
      const currentSocket = useSocketStore.getState().socket;
      unbindChannelFromSocket(name, state);
      if (currentSocket?.connected) {
        currentSocket.emit('$unsubscribe', { name });
      }
      if (channels.get(name) === state) {
        channels.delete(name);
      }
    }
  };
}

export function disconnectSocketIOClient() {
  const prev = useSocketStore.getState().socket;

  for (const [name, state] of channels.entries()) {
    unbindChannelFromSocket(name, state);
  }
  channels.clear();

  if (prev) {
    prev.removeAllListeners();
    prev.disconnect();
  }

  useSocketStore.setState({
    socket: null,
    workspaceId: null,
    connected: false,
  });
}

export function createSocketIOClient(workspaceId: string) {
  const { socket: prev, workspaceId: prevWorkspaceId } =
    useSocketStore.getState();

  if (prev && prevWorkspaceId === workspaceId) {
    if (prev.disconnected) {
      prev.connect();
    }
    return;
  }

  for (const [name, state] of channels.entries()) {
    unbindChannelFromSocket(name, state);
    state.hasLastData = false;
    state.lastData = undefined;
  }

  if (prev) {
    prev.removeAllListeners();
    prev.disconnect();
  }

  const socket = io('/', {
    transports: ['websocket'],
    reconnectionDelayMax: 10000,
    forceNew: true,
    auth: {
      workspaceId,
    },
  });

  for (const [name, state] of channels.entries()) {
    if (state.listeners.size > 0) {
      bindChannelToSocket(socket, name, state);
    }
  }

  socket.on('connect', () => {
    if (useSocketStore.getState().socket !== socket) {
      return;
    }

    useSocketStore.setState({
      connected: true,
    });
    syncSubscriptionsOnSocket(socket);
  });

  socket.on('disconnect', () => {
    if (useSocketStore.getState().socket !== socket) {
      return;
    }

    useSocketStore.setState({
      connected: false,
    });
  });

  socket.on('connect_error', () => {
    if (useSocketStore.getState().socket !== socket) {
      return;
    }

    useSocketStore.setState({
      connected: false,
    });
  });

  useSocketStore.setState({
    socket,
    workspaceId,
    connected: socket.connected,
  });

  if (socket.connected) {
    syncSubscriptionsOnSocket(socket);
  }
}

export function useSocket() {
  const socket = useSocketStore((state) => state.socket);

  const emit = useEvent(
    async <T extends keyof SocketEventMap>(
      eventName: T,
      eventData: SocketEventData<T>
    ): Promise<SocketEventRet<T>> => {
      if (!socket) {
        throw new Error('Socketio not init');
      }

      return await socket.emitWithAck(eventName, eventData);
    }
  );

  const subscribe = useEvent(
    <T extends keyof SubscribeEventMap>(
      name: T,
      onData: (data: SubscribeEventData<T>) => void,
      options?: SubscribeOptions
    ) => {
      return subscribeToEvent(name, onData, options);
    }
  );

  return { socket, emit, subscribe };
}

export function useSocketSubscribe<K extends keyof SubscribeEventMap>(
  name: K,
  cb: (data: SubscribeEventData<K>) => void
) {
  const { subscribe } = useSocket();

  const fn = useEvent(cb);

  useEffect(() => {
    const unsubscribe = subscribe(name, fn);

    return () => {
      unsubscribe();
    };
  }, [name]);
}

export function useSocketSubscribeData<T>(
  name: keyof SubscribeEventMap,
  defaultData: T
): T {
  const { subscribe } = useSocket();
  const workspaceId = useSocketStore((state) => state.workspaceId);
  const [data, setData] = useState<T>(defaultData);
  const prevWorkspaceIdRef = useRef<string | null>(workspaceId);

  const cb = useEvent((_data) => {
    setData(_data ?? defaultData);
  });

  useEffect(() => {
    const prevWorkspaceId = prevWorkspaceIdRef.current;
    prevWorkspaceIdRef.current = workspaceId;
    if (prevWorkspaceId !== null && prevWorkspaceId !== workspaceId) {
      setData(defaultData);
    }
  }, [workspaceId]);

  useEffect(() => {
    const unsubscribe = subscribe(name, cb, { replayLast: true });

    return () => {
      unsubscribe();
    };
  }, [name]);

  return data;
}

export function useSocketConnected() {
  return useSocketStore((state) => state.connected);
}

interface UseSocketSubscribeListOptions<K, T> {
  filter?: (data: T) => boolean;
}
const defaultFilter = () => true;
export function useSocketSubscribeList<
  K extends keyof SubscribeEventMap = keyof SubscribeEventMap,
  T = SubscribeEventData<K>,
>(name: K, options: UseSocketSubscribeListOptions<K, T> = {}): T[] {
  const { filter = defaultFilter } = options;
  const { subscribe } = useSocket();
  const isLogined = useIsLogined();
  const workspaceId = useSocketStore((state) => state.workspaceId);
  const prevWorkspaceIdRef = useRef<string | null>(workspaceId);
  const [list, dispatch] = useReducer(
    (state: T[], action: { type: 'push'; data: T } | { type: 'reset' }) =>
      action.type === 'reset' ? [] : [...state, action.data],
    [] as T[]
  );

  const cb = useEvent((_data) => {
    if (filter(_data)) {
      dispatch({ type: 'push', data: _data });
    }
  });

  useEffect(() => {
    const prevWorkspaceId = prevWorkspaceIdRef.current;
    prevWorkspaceIdRef.current = workspaceId;
    if (prevWorkspaceId !== null && prevWorkspaceId !== workspaceId) {
      dispatch({ type: 'reset' });
    }
  }, [workspaceId]);

  useEffect(() => {
    if (!isLogined) {
      console.warn('Skip socket subscribe login because of not login');
      return;
    }

    const unsubscribe = subscribe(name, cb);

    return () => {
      unsubscribe();
    };
  }, [name, isLogined]);

  return list;
}
