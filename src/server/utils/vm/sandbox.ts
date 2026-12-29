import axios, { AxiosRequestConfig } from 'axios';
import EventEmitter from 'events';
import ivm, { Context } from 'isolated-vm';
import { types } from 'node:util';
import { env } from '../env.js';
import { sanitizeAxiosRequestConfig, SsrfBlockedError } from '../ssrf.js';

function isTransferable(data: any): data is ivm.Transferable {
  const dataType = typeof data;

  if (data === ivm) {
    return true;
  }

  if (data === null) {
    return true;
  }

  if (
    ['undefined', 'string', 'number', 'boolean', 'function'].includes(dataType)
  ) {
    return true;
  }

  if (dataType !== 'object') {
    return false;
  }

  return (
    data instanceof ivm.Isolate ||
    data instanceof ivm.Context ||
    data instanceof ivm.Script ||
    data instanceof ivm.ExternalCopy ||
    data instanceof ivm.Callback ||
    data instanceof ivm.Reference
  );
}

export function createSandboxProxy(
  obj: Record<string, any>,
  forbiddenKeys: string[] = []
): Record<string, any> {
  return copyObject({
    isProxy: true,
    get: (key: string) => {
      if (forbiddenKeys.includes(key)) {
        return undefined;
      }

      const value = obj[key];

      if (typeof value === 'function') {
        return new ivm.Reference(async (...args: any[]) => {
          const result = (obj[key] as any)(...args);

          if (result && result instanceof Promise) {
            return new Promise(async (resolve, reject) => {
              try {
                const awaitedResult = await result;
                resolve(makeTransferable(awaitedResult));
              } catch (e) {
                reject(e);
              }
            });
          }

          return makeTransferable(result);
        });
      }

      return makeTransferable(value);
    },
  });
}

// Semi-transferable data can be copied with an ivm.ExternalCopy without needing any manipulation.
function isSemiTransferable(data: any) {
  return data instanceof ArrayBuffer;
}

export function copyObject(
  obj: Record<string, any> | any[]
): Record<string, any> | any[] {
  if (Array.isArray(obj)) {
    return obj.map((data) => copyData(data));
  }

  if (obj instanceof Response) {
    return createSandboxProxy(obj, ['clone']);
  }

  if (isSemiTransferable(obj)) {
    return obj;
  }

  if (typeof obj[Symbol.iterator as any] === 'function') {
    return copyObject(Array.from(obj as any));
  }

  if (obj instanceof EventEmitter) {
    return {};
  }

  const keys = Object.keys(obj);

  return {
    ...Object.fromEntries(
      keys.map((key) => {
        const data = obj[key];

        if (typeof data === 'function') {
          return [key, new ivm.Callback((...args: any[]) => obj[key](...args))];
        }

        return [key, copyData(data)];
      })
    ),
  };
}

function copyData<T extends ivm.Transferable | Record<string, any> | any[]>(
  data: T
) {
  return isTransferable(data) ? data : copyObject(data);
}

const MAX_DIRECT_COPY_DEPTH = 64;

function isDirectCopyPrimitive(value: unknown): boolean {
  if (value === null) {
    return true;
  }

  const valueType = typeof value;
  return (
    valueType === 'string' ||
    valueType === 'number' ||
    valueType === 'boolean' ||
    valueType === 'undefined'
  );
}

function canDirectExternalCopyValue(
  value: unknown,
  depth: number,
  active: Set<object>,
  verified: Set<object>
): boolean {
  if (depth > MAX_DIRECT_COPY_DEPTH) {
    return false;
  }

  if (value === null || typeof value !== 'object') {
    return isDirectCopyPrimitive(value);
  }

  if (verified.has(value)) {
    return true;
  }

  if (active.has(value) || types.isProxy(value)) {
    return false;
  }

  active.add(value);
  let isValid = false;
  try {
    const prototype = Object.getPrototypeOf(value);

    if (Array.isArray(value)) {
      if (prototype !== Array.prototype) {
        return false;
      }

      // Reject sparse arrays and arrays with enumerable expando properties
      // (which ExternalCopy preserves, unlike copyObject's array.map).
      if (Object.keys(value).length !== value.length) {
        return false;
      }

      for (let index = 0; index < value.length; index += 1) {
        const descriptor = Object.getOwnPropertyDescriptor(value, index);
        if (!descriptor || !descriptor.enumerable || !('value' in descriptor)) {
          return false;
        }

        if (
          !canDirectExternalCopyValue(
            descriptor.value,
            depth + 1,
            active,
            verified
          )
        ) {
          return false;
        }
      }

      isValid = true;
      return true;
    }

    if (prototype !== Object.prototype && prototype !== null) {
      return false;
    }

    if (Symbol.iterator in value) {
      return false;
    }

    const record = value as Record<string, unknown>;
    for (const key in record) {
      if (!Object.prototype.hasOwnProperty.call(record, key)) {
        continue;
      }

      const descriptor = Object.getOwnPropertyDescriptor(record, key);
      if (!descriptor || !descriptor.enumerable || !('value' in descriptor)) {
        return false;
      }

      if (
        !canDirectExternalCopyValue(
          descriptor.value,
          depth + 1,
          active,
          verified
        )
      ) {
        return false;
      }
    }

    isValid = true;
    return true;
  } finally {
    active.delete(value);
    if (isValid) {
      verified.add(value);
    }
  }
}

export function canDirectExternalCopy(value: unknown, depth = 0): boolean {
  if (depth > MAX_DIRECT_COPY_DEPTH) {
    return false;
  }

  if (value === null || typeof value !== 'object') {
    return isDirectCopyPrimitive(value);
  }

  return canDirectExternalCopyValue(
    value,
    depth,
    new Set<object>(),
    new Set<object>()
  );
}

function makeTransferable(data: any) {
  if (isTransferable(data)) {
    return data;
  }

  if (canDirectExternalCopy(data)) {
    try {
      return new ivm.ExternalCopy(data).copyInto();
    } catch {
      // Fall back to copyObject if an edge-case value cannot be structured-cloned directly.
    }
  }

  return new ivm.ExternalCopy(copyObject(data)).copyInto();
}

interface SandboxGlobals {
  restrictedSignal?: AbortSignal;
  console?: {
    log: (...args: any[]) => void;
    warn: (...args: any[]) => void;
    error: (...args: any[]) => void;
  };
  globals?: Record<string, any>;
  /**
   * Receives one summary line per completed `request()` call, so a later
   * memory-limit failure can point at the response that preceded it.
   */
  requestLog?: string[];
}

function formatBytes(bytes: number | undefined) {
  if (bytes === undefined) return 'unknown size';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

function byteSize(data: unknown) {
  if (typeof data === 'string') return Buffer.byteLength(data);
  if (Buffer.isBuffer(data)) return data.length;
  return undefined;
}

/**
 * isolated-vm disposes the isolate itself when it hits the memory limit and
 * drops the JS stack, so explain the failure with what the host observed.
 */
export function describeDisposedIsolateError(
  error: unknown,
  requestLog: string[],
  requestPayloadBytes?: number
) {
  const message =
    error instanceof Error
      ? error.message
      : String(error ?? 'Isolate was disposed during execution');
  const payload =
    requestPayloadBytes === undefined
      ? ''
      : ` Request payload: ${formatBytes(requestPayloadBytes)}.`;
  const requests = requestLog.length
    ? ` Sandbox requests completed before the failure: ${requestLog.join('; ')}`
    : ' No sandbox request completed before the failure.';
  return new Error(
    `${message} (sandbox memory limit: ${env.sandbox.memoryLimit} MB).${payload}${requests}`
  );
}

const defaultSandboxGlobals = {
  console: {
    log: () => {},
    warn: () => {},
    error: () => {},
  },
};

export interface WorkerLimits {
  trigger: 'test' | 'http';
  deadline: number;
}

// isolated-vm's CPU timeout does not bound time spent awaiting host promises.
export function startWorkerTimer(isolate: ivm.Isolate, limits?: WorkerLimits) {
  if (!limits) return;
  const controller = new AbortController();
  const expire = () => {
    controller.abort(new Error(`Worker ${limits.trigger} timed out`));
    if (!isolate.isDisposed) isolate.dispose();
  };
  const remaining = limits.deadline - Date.now();
  if (remaining <= 0) {
    expire();
    throw controller.signal.reason;
  }
  const timer = setTimeout(expire, remaining);
  return {
    signal: controller.signal,
    close() {
      clearTimeout(timer);
      // Cancel fire-and-forget requests before releasing the execution slot.
      controller.abort();
    },
  };
}

const restrictedRequestOptions: Record<string, true> = {
  url: true,
  baseURL: true,
  method: true,
  headers: true,
  params: true,
  data: true,
  timeout: true,
  auth: true,
  responseType: true,
  validateStatus: true,
};

async function sanitizeRestrictedRequest(
  config: AxiosRequestConfig,
  signal: AbortSignal,
  requestNumber: number
) {
  signal.throwIfAborted();
  if (requestNumber > 10) {
    throw new Error('Worker request limit reached');
  }
  if (!config || typeof config !== 'object' || Array.isArray(config)) {
    throw new SsrfBlockedError('Request config must be an object.');
  }
  for (const key of Object.keys(config)) {
    if (!Object.hasOwn(restrictedRequestOptions, key)) {
      throw new SsrfBlockedError(
        `Request option "${key}" is not allowed in a test or HTTP Worker.`
      );
    }
  }
  if (
    config.headers !== undefined &&
    (!config.headers ||
      typeof config.headers !== 'object' ||
      Array.isArray(config.headers) ||
      Object.entries(config.headers).some(
        ([key, value]) =>
          typeof value !== 'string' ||
          /^(host|:authority|connection|upgrade|proxy-.*|content-length|transfer-encoding)$/i.test(
            key.trim()
          )
      ))
  ) {
    throw new SsrfBlockedError('Invalid Worker request headers.');
  }
  if (
    config.responseType !== undefined &&
    !['json', 'text', 'arraybuffer'].includes(config.responseType)
  ) {
    throw new SsrfBlockedError('Unsupported Worker response type.');
  }
  if (
    config.validateStatus !== undefined &&
    config.validateStatus !== null
  ) {
    throw new SsrfBlockedError(
      'Worker request validateStatus must be null when specified.'
    );
  }
  const safe = await sanitizeAxiosRequestConfig(config, {
    allowPrivate: false,
    blockCluster: true,
  });
  signal.throwIfAborted();
  safe.signal = signal;
  safe.maxBodyLength = 1024 * 1024;
  safe.maxContentLength = 1024 * 1024;
  return safe;
}

export function buildSandbox(context: Context, globals: SandboxGlobals = {}) {
  const jail = context.global;
  let requestCount = 0;
  jail.setSync('global', jail.derefInto());
  jail.setSync('_ivm', ivm);
  for (const [key, value] of Object.entries(globals.globals ?? {})) {
    jail.setSync(key, makeTransferable(value));
  }
  jail.setSync(
    'console',
    makeTransferable(globals.console ?? defaultSandboxGlobals)
  );
  jail.setSync(
    '_request',
    new ivm.Reference(async (config: AxiosRequestConfig) => {
      // Await all validation failures before crossing the isolated-vm bridge.
      const safeConfig = globals.restrictedSignal
        ? await sanitizeRestrictedRequest(
            config,
            globals.restrictedSignal,
            ++requestCount
          )
        : await sanitizeAxiosRequestConfig(config);
      let responseBytes: number | undefined;
      const result = await axios.request({
        ...safeConfig,
        // Count the raw body before axios parses it, so logging the size never
        // re-serializes parsed JSON on the main thread.
        transformResponse: [
          (data) => {
            responseBytes = byteSize(data);
            return data;
          },
          ...[axios.defaults.transformResponse ?? []].flat(),
        ],
      });
      globals.requestLog?.push(
        `${(safeConfig.method ?? 'GET').toUpperCase()} ${
          axios.getUri(safeConfig).split('?')[0]
        } -> ${result.status}, ${formatBytes(responseBytes)}`
      );

      return makeTransferable({
        headers: { ...result.headers },
        data: result.data,
        status: result.status,
      });
    })
  );
}

export const environmentScript = `
const reproxy = (reference) => {
  return new Proxy(reference, {
    get(target, p, receiver) {
      if (target !== reference || p === 'then') {
        return Reflect.get(target, p, receiver);
      }

      const data = reference.get(p);

      if (typeof data === 'object' && data instanceof _ivm.Reference && data.typeof === 'function') {
        return (...args) => data.apply(undefined, args, { arguments: { copy: true }, result: { promise: true } });
      }

      return data;
    }
  });
};

const request = async (...args) => {
  const result = await _request.apply(undefined, args, { arguments: { copy: true }, result: { promise: true } });

  if (result && typeof result === 'object' && result.isProxy) {
    return reproxy(result);
  }

  return result;
};

(() => {
  const consoleBridge = globalThis.console;
  const bridgeLog = consoleBridge.log;
  const bridgeWarn = consoleBridge.warn;
  const bridgeError = consoleBridge.error;
  const arrayIsArray = Array.isArray;
  const arrayBufferIsView = ArrayBuffer.isView;
  const objectCreate = Object.create;
  const objectFreeze = Object.freeze;
  const objectGetOwnPropertyDescriptor = Object.getOwnPropertyDescriptor;
  const objectKeys = Object.keys;
  const objectToString = Function.prototype.call.bind(Object.prototype.toString);
  const reflectApply = Reflect.apply;
  const stringConstructor = String;
  const weakSetDelete = Function.prototype.call.bind(WeakSet.prototype.delete);
  const weakSetHas = Function.prototype.call.bind(WeakSet.prototype.has);
  const weakSetAdd = Function.prototype.call.bind(WeakSet.prototype.add);

  const formatFunction = (value) => {
    let kind = 'Function';
    let name = '';
    try {
      const tag = objectToString(value);
      kind = tag.slice(8, -1) || kind;
      name = typeof value.name === 'string' ? value.name : '';
    } catch {}
    return '[' + kind + (name ? ': ' + name : '') + ']';
  };
  const readProperty = (value, key, seen, depth) => {
    const descriptor = objectGetOwnPropertyDescriptor(value, key);
    if (!descriptor) {
      return undefined;
    }
    if ('value' in descriptor) {
      return copyLogValue(descriptor.value, seen, depth);
    }
    if (descriptor.get && descriptor.set) {
      return '[Getter/Setter]';
    }
    return descriptor.get ? '[Getter]' : '[Setter]';
  };
  const copyLogValue = (value, seen, depth) => {
    const valueType = typeof value;
    if (valueType === 'function') {
      return formatFunction(value);
    }
    if (valueType === 'bigint') {
      return stringConstructor(value) + 'n';
    }
    if (valueType === 'symbol') {
      return stringConstructor(value);
    }
    if (value === null || valueType !== 'object') {
      return value;
    }
    if (depth >= 8) {
      return '[Max Depth]';
    }
    if (weakSetHas(seen, value)) {
      return '[Circular]';
    }

    weakSetAdd(seen, value);
    try {
      if (arrayIsArray(value)) {
        const result = [];
        const length = Math.min(value.length, 100);
        for (let index = 0; index < length; index += 1) {
          result.push(readProperty(value, stringConstructor(index), seen, depth + 1));
        }
        if (value.length > length) {
          result.push('[Truncated ' + (value.length - length) + ' items]');
        }
        return result;
      }

      const tag = objectToString(value);
      if (tag === '[object ArrayBuffer]' || arrayBufferIsView(value)) {
        return value;
      }
      if (tag === '[object Date]') {
        return stringConstructor(value);
      }
      if (tag === '[object RegExp]') {
        return stringConstructor(value);
      }

      const result = objectCreate(null);
      if (tag.endsWith('Error]')) {
        result.name = readProperty(value, 'name', seen, depth + 1) || tag.slice(8, -1);
        result.message = readProperty(value, 'message', seen, depth + 1) || '';
        const stack = readProperty(value, 'stack', seen, depth + 1);
        if (stack !== undefined) {
          result.stack = stack;
        }
      }

      const keys = objectKeys(value);
      const length = Math.min(keys.length, 100);
      for (let index = 0; index < length; index += 1) {
        const key = keys[index];
        result[key] = readProperty(value, key, seen, depth + 1);
      }
      if (keys.length > length) {
        result.__truncated__ = keys.length - length;
      }
      return result;
    } catch (error) {
      return '[Unserializable: ' + (error && error.message ? error.message : 'unknown') + ']';
    } finally {
      weakSetDelete(seen, value);
    }
  };
  const write = (bridge, args) => {
    const copiedArgs = [];
    const seen = new WeakSet();
    for (let index = 0; index < args.length; index += 1) {
      copiedArgs.push(copyLogValue(args[index], seen, 0));
    }
    return reflectApply(bridge, undefined, copiedArgs);
  };

  globalThis.console = objectFreeze(objectCreate(null, {
    log: { value: (...args) => write(bridgeLog, args), enumerable: true },
    warn: { value: (...args) => write(bridgeWarn, args), enumerable: true },
    error: { value: (...args) => write(bridgeError, args), enumerable: true },
  }));
})();
`;
