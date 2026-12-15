import { EventEmitter } from 'eventemitter-strict';
import type { Server as SocketIOServer, Socket } from 'socket.io';
import {
  MaybePromise,
  PlaygroundWebhookRequestPayload,
  ServerStatusInfo,
} from '../../types/index.js';
import { FeedEvent, FeedState, MonitorData } from '@prisma/client';
import { Serialize } from '../types/utils.js';
import { logger } from '../utils/logger.js';

type SubscribeEventFn<T> = (workspaceId: string, eventData: T) => void;

export interface SubscribeEventMap {
  onServerStatusUpdate: SubscribeEventFn<Record<string, ServerStatusInfo>>;
  onMonitorReceiveNewData: SubscribeEventFn<MonitorData>;
  onReceiveFeedEvent: SubscribeEventFn<Serialize<FeedEvent>>;
  onReceiveFeedState: SubscribeEventFn<Serialize<FeedState>>;
  onReceivePlaygroundWebhookRequest: SubscribeEventFn<PlaygroundWebhookRequestPayload>;
  onSurveyClassifyWorkCompleted: SubscribeEventFn<{
    surveyId: string;
    analysisCount: number;
    processedCount: number;
    categorys: string[];
    effectCount: number;
  }>;
  onSurveyTranslationWorkCompleted: SubscribeEventFn<{
    surveyId: string;
    analysisCount: number;
    processedCount: number;
    effectCount: number;
  }>;
}

export const SUBSCRIBE_EVENT_NAMES = [
  'onServerStatusUpdate',
  'onMonitorReceiveNewData',
  'onReceiveFeedEvent',
  'onReceiveFeedState',
  'onReceivePlaygroundWebhookRequest',
  'onSurveyClassifyWorkCompleted',
  'onSurveyTranslationWorkCompleted',
] as const satisfies readonly (keyof SubscribeEventMap)[];

const subscribeEventNameSet = new Set<string>(SUBSCRIBE_EVENT_NAMES);

export function isSubscribeEventName(
  name: unknown
): name is keyof SubscribeEventMap {
  return typeof name === 'string' && subscribeEventNameSet.has(name);
}

export function getSubscribeRoomName(
  workspaceId: string,
  name: keyof SubscribeEventMap
): string {
  return `${workspaceId}:${name}`;
}

type SocketEventFn<T, U = unknown> = (
  eventData: T,
  socket: Socket,
  callback?: (payload: U) => void
) => void;

export interface SocketEventMap {
  // test: SocketEventFn<number, number>
  $subscribe: SocketEventFn<{ name: keyof SubscribeEventMap }, void>;
  $unsubscribe: SocketEventFn<{ name: keyof SubscribeEventMap }, void>;
}

export const socketEventBus = new EventEmitter<SocketEventMap>(); // for system
export const subscribeEventBus = new EventEmitter<SubscribeEventMap>(); // for business

// Unlike socketEventBus, these events must never come from a client.
export const workspaceEventBus = new EventEmitter<{
  memberRemoved: (workspaceId: string, userId: string, source?: 'remote') => void;
}>();

type SubscribeInitializerFn<
  T extends keyof SubscribeEventMap = keyof SubscribeEventMap,
> = (
  workspaceId: string,
  socket: Socket
) => MaybePromise<Parameters<SubscribeEventMap[T]>[1]> | MaybePromise<void>;
const subscribeInitializerList: [
  keyof SubscribeEventMap,
  SubscribeInitializerFn,
][] = [];

const socketSubscriptionsMap = new WeakMap<
  Socket,
  Map<keyof SubscribeEventMap, number>
>();
const socketOpQueueMap = new WeakMap<Socket, Promise<void>>();
let subscriptionVersionSeq = 0;

function enqueueSocketOp(socket: Socket, task: () => Promise<void>): Promise<void> {
  const prev = socketOpQueueMap.get(socket) ?? Promise.resolve();
  const next = prev.then(task, task);
  const tracked = next.catch(() => {});
  socketOpQueueMap.set(socket, tracked);
  return next;
}

function getSocketSubscriptionVersion(
  socket: Socket,
  name: keyof SubscribeEventMap
): number | undefined {
  if (socket.disconnected) {
    return undefined;
  }

  return socketSubscriptionsMap.get(socket)?.get(name);
}

socketEventBus.on('$subscribe', async (eventData, socket, callback) => {
  const workspaceId = socket.data?.workspaceId;
  const name = eventData?.name;

  if (
    typeof workspaceId !== 'string' ||
    !workspaceId ||
    !isSubscribeEventName(name) ||
    socket.disconnected
  ) {
    if (typeof callback === 'function') {
      callback();
    }
    return;
  }

  let subscribedEvents = socketSubscriptionsMap.get(socket);
  if (!subscribedEvents) {
    subscribedEvents = new Map();
    socketSubscriptionsMap.set(socket, subscribedEvents);
  }
  const version = ++subscriptionVersionSeq;
  subscribedEvents.set(name, version);

  const workspaceRoom = getSubscribeRoomName(workspaceId, name);
  const wildcardRoom = getSubscribeRoomName('*', name);

  let joined = false;
  await enqueueSocketOp(socket, async () => {
    if (getSocketSubscriptionVersion(socket, name) !== version) {
      return;
    }

    try {
      await Promise.all([socket.join(workspaceRoom), socket.join(wildcardRoom)]);
    } catch (err) {
      logger.error('[WebSocket] Failed to join subscription room:', err);
      return;
    }

    if (getSocketSubscriptionVersion(socket, name) !== version) {
      await Promise.allSettled([
        socket.leave(workspaceRoom),
        socket.leave(wildcardRoom),
      ]);
      return;
    }

    joined = true;
  });

  if (!joined) {
    if (typeof callback === 'function') {
      callback();
    }
    return;
  }

  for (const [_name, initializer] of subscribeInitializerList) {
    if (_name !== name) {
      continue;
    }

    try {
      const res = await initializer(workspaceId, socket);
      if (
        res !== undefined &&
        getSocketSubscriptionVersion(socket, name) === version
      ) {
        socket.emit(name, res);
      }
    } catch (err) {
      logger.error('[WebSocket] Subscribe initializer failed:', err);
    }
  }

  if (typeof callback === 'function') {
    callback();
  }
});

socketEventBus.on('$unsubscribe', async (eventData, socket, callback) => {
  const workspaceId = socket.data?.workspaceId;
  const name = eventData?.name;

  if (
    typeof workspaceId !== 'string' ||
    !workspaceId ||
    !isSubscribeEventName(name)
  ) {
    if (typeof callback === 'function') {
      callback();
    }
    return;
  }

  const subscribedEvents = socketSubscriptionsMap.get(socket);
  if (subscribedEvents) {
    subscribedEvents.delete(name);
    if (subscribedEvents.size === 0) {
      socketSubscriptionsMap.delete(socket);
    }
  }

  await enqueueSocketOp(socket, async () => {
    if (getSocketSubscriptionVersion(socket, name) !== undefined) {
      return;
    }

    try {
      await Promise.all([
        socket.leave(getSubscribeRoomName(workspaceId, name)),
        socket.leave(getSubscribeRoomName('*', name)),
      ]);
    } catch (err) {
      logger.error('[WebSocket] Failed to leave subscription room:', err);
    }
  });

  if (typeof callback === 'function') {
    callback();
  }
});

export function cleanupSocketSubscriptions(socket: Socket) {
  socketSubscriptionsMap.delete(socket);
}

export function emitSubscribeEventToSocketIO<
  K extends keyof SubscribeEventMap,
>(
  io: Pick<SocketIOServer, 'to'>,
  name: K,
  workspaceId: string,
  data: Parameters<SubscribeEventMap[K]>[1]
) {
  io.to(getSubscribeRoomName(workspaceId, name)).emit(name, data);
}

export function bindSubscribeEventBusToSocketIO(
  io: Pick<SocketIOServer, 'to'>
): () => void {
  const listeners = SUBSCRIBE_EVENT_NAMES.map((name) => {
    const listener = (
      workspaceId: string,
      data: Parameters<SubscribeEventMap[typeof name]>[1]
    ) => {
      emitSubscribeEventToSocketIO(io, name, workspaceId, data);
    };
    subscribeEventBus.on(name, listener as any);
    return [name, listener] as const;
  });

  return () => {
    for (const [name, listener] of listeners) {
      subscribeEventBus.off(name, listener as any);
    }
  };
}

/**
 * Listen for subscribed requests and return results immediately
 */
export function createSubscribeInitializer<T extends keyof SubscribeEventMap>(
  name: T,
  initializer: SubscribeInitializerFn<T>
) {
  subscribeInitializerList.push([name, initializer as SubscribeInitializerFn]);
}
