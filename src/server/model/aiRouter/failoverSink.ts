import { type Response } from 'express';
import {
  inspectAIGatewayJsonContent,
  type AIGatewayProtocol,
  type AIGatewayResponseSink,
  type AIGatewayResponseSinkError,
  type AIGatewayStreamEventSignals,
} from '../aiGateway/streamSink.js';

export interface AIRouterBufferedResponseSnapshot {
  statusCode: number;
  headers: Record<string, number | string | string[]>;
  chunks: Buffer[];
  jsonBody?: unknown;
  wroteBody: boolean;
  bodyStartedBeforeFailure: boolean;
  ended: boolean;
}

export interface AIRouterChatStreamMeta {
  id?: string;
  created?: number;
  model?: string;
}

export interface AIRouterFailoverAttemptOutcome {
  ok: boolean;
  committed: boolean;
  streamedToClient?: boolean;
  gatewayId: string;
  logId?: string;
  statusCode?: number;
  response?: AIRouterBufferedResponseSnapshot;
  deferredStreamTrailingChunk?: Buffer;
  chatStreamMeta?: AIRouterChatStreamMeta;
  failure?: {
    message: string;
    errorType?: 'network' | 'timeout' | 'upstream' | 'unknown' | string;
  };
}

export class AIRouterAttemptTimeoutError extends Error {
  constructor(timeoutMs: number) {
    super(`AI Router gateway attempt timed out after ${timeoutMs}ms`);
  }
}

export interface CreateAIRouterFailoverSinkArgs {
  res: Response;
  protocol: AIGatewayProtocol;
  stream: boolean;
  failOnEmptyContent: boolean;
  deferStreamEnd?: boolean;
  onDeferredStreamEnd?: (trailingChunk?: Buffer) => void;
  getErrorStatusCode: (error: unknown) => number;
  onCommit: (options: { canWriteHeartbeat?: () => boolean }) => void;
  writeStreamError: (
    res: Response,
    protocol: AIGatewayProtocol,
    error: unknown
  ) => void;
}

export class AIRouterFailoverSink implements AIGatewayResponseSink {
  private readonly res: Response;
  private readonly protocol: AIGatewayProtocol;
  private readonly stream: boolean;
  private readonly failOnEmptyContent: boolean;
  private readonly deferStreamEnd: boolean;
  private readonly onDeferredStreamEnd?: (trailingChunk?: Buffer) => void;
  private readonly getErrorStatusCode: (error: unknown) => number;
  private readonly onCommit: (options: {
    canWriteHeartbeat?: () => boolean;
  }) => void;
  private readonly writeStreamError: (
    res: Response,
    protocol: AIGatewayProtocol,
    error: unknown
  ) => void;

  private readonly abortController = new AbortController();
  private readonly disconnectCallbacks = new Set<() => void>();
  private readonly onRealClose?: () => void;
  private resolveClientDisconnect?: () => void;
  public readonly clientDisconnectPromise: Promise<void>;

  private canWriteHeartbeat?: () => boolean;
  private bufferedChunks: Buffer[] = [];
  private deferredStreamTrailingChunk?: Buffer;
  private chatStreamMeta?: AIRouterChatStreamMeta;
  private committed = false;
  private closed = false;
  private timedOut = false;
  private timeoutMs?: number;
  private clientDisconnected = false;
  private streamStarted = false;
  private streamEnded = false;
  private receivedAnyStreamChunk = false;
  private streamRecognized = false;
  private streamHasNonEmptyText = false;
  private streamHasToolWork = false;
  private streamErrorMessage: string | null = null;
  private jsonResponse?: {
    statusCode: number;
    body: unknown;
    contentType?: string;
    rawBody?: string;
  };
  private errorInfo?: AIGatewayResponseSinkError;

  constructor(args: CreateAIRouterFailoverSinkArgs) {
    this.res = args.res;
    this.protocol = args.protocol;
    this.stream = args.stream;
    this.failOnEmptyContent = args.failOnEmptyContent;
    this.deferStreamEnd = args.deferStreamEnd === true;
    this.onDeferredStreamEnd = args.onDeferredStreamEnd;
    this.getErrorStatusCode = args.getErrorStatusCode;
    this.onCommit = args.onCommit;
    this.writeStreamError = args.writeStreamError;

    this.clientDisconnectPromise = new Promise<void>((resolve) => {
      this.resolveClientDisconnect = resolve;
    });

    if (this.res.destroyed) {
      this.handleClientDisconnect();
    } else {
      this.onRealClose = () => {
        if (!this.res.writableEnded) {
          this.handleClientDisconnect();
        }
      };
      this.res.on?.('close', this.onRealClose);
    }
  }

  get signal(): AbortSignal {
    return this.abortController.signal;
  }

  get disconnected(): boolean {
    return this.closed || this.clientDisconnected || Boolean(this.res.destroyed);
  }

  get isCommitted(): boolean {
    return this.committed;
  }

  get isClientDisconnected(): boolean {
    return this.clientDisconnected;
  }

  onDisconnect(callback: () => void): () => void {
    if (this.disconnected) {
      callback();
      return () => {};
    }

    this.disconnectCallbacks.add(callback);
    return () => {
      this.disconnectCallbacks.delete(callback);
    };
  }

  private detachRealClose() {
    if (this.onRealClose) {
      this.res.off?.('close', this.onRealClose);
    }
  }

  private notifyDisconnectCallbacks() {
    for (const callback of this.disconnectCallbacks) {
      try {
        callback();
      } catch {
        // Ignore cleanup callback errors on disconnect/timeout.
      }
    }
    this.disconnectCallbacks.clear();
  }

  private handleClientDisconnect() {
    if (this.clientDisconnected) {
      return;
    }

    this.clientDisconnected = true;
    this.closed = true;
    this.detachRealClose();
    if (!this.abortController.signal.aborted) {
      this.abortController.abort(new Error('Client disconnected'));
    }
    this.notifyDisconnectCallbacks();
    this.resolveClientDisconnect?.();
  }

  markTimedOut(timeoutMs: number) {
    if (this.closed || this.committed) {
      return;
    }

    this.timedOut = true;
    this.timeoutMs = timeoutMs;
    this.closed = true;
    this.detachRealClose();
    if (!this.abortController.signal.aborted) {
      this.abortController.abort(new AIRouterAttemptTimeoutError(timeoutMs));
    }
    this.notifyDisconnectCallbacks();
  }

  dispose() {
    this.detachRealClose();
    this.closed = true;
    this.disconnectCallbacks.clear();
  }

  onStreamStart(options?: { canWriteHeartbeat?: () => boolean }) {
    if (this.closed) {
      return;
    }

    this.streamStarted = true;
    this.canWriteHeartbeat = options?.canWriteHeartbeat;
  }

  onStreamChunk(
    chunk: string | Buffer,
    signals?: AIGatewayStreamEventSignals
  ) {
    if (this.closed) {
      return;
    }

    const buffer = toBuffer(chunk);
    if (buffer.length > 0 && !isHeartbeatOnlyBuffer(buffer)) {
      this.receivedAnyStreamChunk = true;
      if (
        this.deferStreamEnd &&
        this.protocol === 'openai-chat' &&
        !hasCompleteChatStreamMeta(this.chatStreamMeta)
      ) {
        this.chatStreamMeta = captureChatStreamMetaFromText(
          buffer.toString('utf8'),
          this.chatStreamMeta
        );
      }
    }

    if (signals?.recognized) {
      this.streamRecognized = true;
    }
    if (signals?.hasNonEmptyText) {
      this.streamHasNonEmptyText = true;
    }
    if (signals?.hasToolWork) {
      this.streamHasToolWork = true;
    }
    if (signals?.errorMessage) {
      this.streamErrorMessage ??= signals.errorMessage;
    }

    if (this.committed) {
      if (!this.res.writableEnded && !this.res.destroyed) {
        this.res.write(buffer);
        this.res.flush?.();
      }
      return;
    }

    this.bufferedChunks.push(buffer);

    if (
      this.stream &&
      this.streamErrorMessage === null &&
      !this.res.writableEnded &&
      !this.res.destroyed &&
      this.shouldCommitOnSignals(signals)
    ) {
      this.commitToClient();
    }
  }

  onStreamEnd(trailingChunk?: string | Buffer) {
    if (this.closed) {
      return;
    }

    this.streamEnded = true;

    if (trailingChunk !== undefined) {
      const buffer = toBuffer(trailingChunk);
      if (this.committed) {
        if (this.deferStreamEnd) {
          this.deferredStreamTrailingChunk = buffer;
        } else if (!this.res.writableEnded && !this.res.destroyed) {
          this.res.write(buffer);
        }
      } else {
        this.bufferedChunks.push(buffer);
      }
    }

    if (this.committed) {
      if (this.deferStreamEnd) {
        this.onDeferredStreamEnd?.(this.deferredStreamTrailingChunk);
      } else if (!this.res.writableEnded && !this.res.destroyed) {
        this.res.end();
      }
      this.detachRealClose();
    }
  }

  onJsonResponse(
    body: unknown,
    options?: {
      statusCode?: number;
      contentType?: string;
      rawBody?: string;
    }
  ) {
    if (this.closed) {
      return;
    }

    this.jsonResponse = {
      statusCode: options?.statusCode ?? 200,
      body,
      contentType: options?.contentType,
      rawBody: options?.rawBody,
    };
  }

  onError(errorInfo: AIGatewayResponseSinkError) {
    if (this.closed) {
      return;
    }

    this.errorInfo = errorInfo;

    if (this.committed) {
      if (!this.res.writableEnded && !this.res.destroyed) {
        if (errorInfo.midEvent) {
          if (typeof this.res.destroy === 'function') {
            this.res.destroy();
          } else {
            this.res.end();
          }
        } else {
          this.writeStreamError(this.res, this.protocol, errorInfo.error);
        }
      }
      this.detachRealClose();
    }
  }

  buildAttemptResult(args: {
    gatewayId: string;
    logId?: string;
    thrownError?: unknown;
  }): AIRouterFailoverAttemptOutcome {
    if (this.clientDisconnected) {
      return {
        ok: false,
        committed: this.committed,
        streamedToClient: this.committed,
        gatewayId: args.gatewayId,
        logId: args.logId,
        statusCode: 499,
        failure: {
          message: 'Client disconnected before completing the response',
          errorType: 'client_aborted',
        },
      };
    }

    if (
      this.timedOut ||
      args.thrownError instanceof AIRouterAttemptTimeoutError
    ) {
      const message =
        args.thrownError instanceof Error
          ? args.thrownError.message
          : this.timeoutMs !== undefined
            ? `AI Router gateway attempt timed out after ${this.timeoutMs}ms`
            : 'AI Router gateway attempt timed out';

      return {
        ok: false,
        committed: this.committed,
        streamedToClient: this.committed,
        gatewayId: args.gatewayId,
        logId: args.logId,
        statusCode: 504,
        failure: {
          message,
          errorType: 'timeout',
        },
      };
    }

    if (args.thrownError !== undefined) {
      if (this.committed && !this.res.writableEnded && !this.res.destroyed) {
        if (typeof this.res.destroy === 'function') {
          this.res.destroy();
        } else {
          this.res.end();
        }
      }

      const statusCode = this.getErrorStatusCode(args.thrownError);
      return {
        ok: false,
        committed: this.committed,
        streamedToClient: this.committed,
        gatewayId: args.gatewayId,
        logId: args.logId,
        statusCode,
        failure: {
          message:
            this.streamErrorMessage ??
            (args.thrownError instanceof Error
              ? args.thrownError.message
              : 'Unknown error'),
          errorType: 'unknown',
        },
      };
    }

    if (this.errorInfo) {
      const message = extractSinkErrorMessage(this.errorInfo);
      const response = this.committed
        ? undefined
        : buildErrorResponseSnapshot(this.protocol, this.errorInfo);

      return {
        ok: false,
        committed: this.committed,
        streamedToClient: this.committed,
        gatewayId: args.gatewayId,
        logId: args.logId,
        statusCode: this.errorInfo.statusCode,
        failure: {
          message,
          errorType: 'upstream',
        },
        response,
      };
    }

    if (this.streamErrorMessage) {
      return {
        ok: false,
        committed: this.committed,
        streamedToClient: this.committed,
        gatewayId: args.gatewayId,
        logId: args.logId,
        statusCode: 502,
        failure: {
          message: this.streamErrorMessage,
          errorType: 'upstream',
        },
      };
    }

    if (this.streamStarted) {
      if (!this.streamEnded) {
        return {
          ok: false,
          committed: this.committed,
          streamedToClient: this.committed,
          gatewayId: args.gatewayId,
          logId: args.logId,
          statusCode: 500,
          failure: {
            message: this.committed
              ? 'AI Gateway attempt ended after partial output'
              : 'AI Gateway attempt ended before completing the response',
            errorType: 'upstream',
          },
        };
      }

      if (this.committed) {
        return {
          ok: true,
          committed: true,
          streamedToClient: true,
          gatewayId: args.gatewayId,
          logId: args.logId,
          statusCode: 200,
          ...(this.deferredStreamTrailingChunk && {
            deferredStreamTrailingChunk: this.deferredStreamTrailingChunk,
          }),
          ...(this.chatStreamMeta && {
            chatStreamMeta: this.chatStreamMeta,
          }),
        };
      }

      const emptyContent =
        this.failOnEmptyContent &&
        (!this.receivedAnyStreamChunk ||
          (this.streamRecognized &&
            !this.streamHasNonEmptyText &&
            !this.streamHasToolWork));

      const snapshot: AIRouterBufferedResponseSnapshot = {
        statusCode: 200,
        headers: {
          'content-type': 'text/event-stream',
        },
        chunks: [...this.bufferedChunks],
        wroteBody: this.bufferedChunks.length > 0,
        bodyStartedBeforeFailure: false,
        ended: true,
      };

      if (emptyContent) {
        return {
          ok: false,
          committed: false,
          streamedToClient: false,
          gatewayId: args.gatewayId,
          logId: args.logId,
          statusCode: 502,
          failure: {
            message: 'AI Router gateway returned empty content',
            errorType: 'empty_content',
          },
          response: snapshot,
        };
      }

      return {
        ok: true,
        committed: true,
        streamedToClient: false,
        gatewayId: args.gatewayId,
        logId: args.logId,
        statusCode: 200,
        response: snapshot,
        ...(this.chatStreamMeta && {
          chatStreamMeta: this.chatStreamMeta,
        }),
      };
    }

    if (this.jsonResponse) {
      const { statusCode, body, contentType, rawBody } = this.jsonResponse;
      const serialized = rawBody ?? JSON.stringify(body);
      const snapshot: AIRouterBufferedResponseSnapshot = {
        statusCode,
        headers: {
          'content-type': contentType ?? 'application/json; charset=utf-8',
        },
        chunks: [Buffer.from(serialized)],
        jsonBody: body,
        wroteBody: true,
        bodyStartedBeforeFailure: false,
        ended: true,
      };
      const ok = statusCode >= 200 && statusCode < 300;

      if (ok && this.failOnEmptyContent) {
        const inspection = inspectAIGatewayJsonContent(this.protocol, body);
        if (inspection.parsed && inspection.empty) {
          return {
            ok: false,
            committed: false,
            streamedToClient: false,
            gatewayId: args.gatewayId,
            logId: args.logId,
            statusCode: 502,
            failure: {
              message: 'AI Router gateway returned empty content',
              errorType: 'empty_content',
            },
            response: snapshot,
          };
        }
      }

      return {
        ok,
        committed: ok,
        streamedToClient: false,
        gatewayId: args.gatewayId,
        logId: args.logId,
        statusCode,
        failure: ok
          ? undefined
          : {
              message:
                readJsonMessage(body) ??
                `AI Gateway attempt failed with status ${statusCode}`,
              errorType: 'upstream',
            },
        response: snapshot,
      };
    }

    return {
      ok: false,
      committed: false,
      streamedToClient: false,
      gatewayId: args.gatewayId,
      logId: args.logId,
      statusCode: 500,
      failure: {
        message: 'AI Gateway attempt did not produce a response',
        errorType: 'unknown',
      },
    };
  }

  private shouldCommitOnSignals(signals?: AIGatewayStreamEventSignals): boolean {
    if (this.failOnEmptyContent) {
      return this.streamHasNonEmptyText || this.streamHasToolWork;
    }

    return Boolean(signals?.hasOutputDelta || signals?.hasToolWork);
  }

  private commitToClient() {
    if (this.committed) {
      return;
    }

    this.committed = true;
    const innerCanWriteHeartbeat = this.canWriteHeartbeat;
    this.onCommit({
      canWriteHeartbeat: () =>
        !this.streamEnded &&
        (innerCanWriteHeartbeat ? innerCanWriteHeartbeat() : true),
    });

    const chunksToFlush = this.bufferedChunks;
    this.bufferedChunks = [];

    if (this.res.writableEnded || this.res.destroyed) {
      return;
    }

    for (const item of chunksToFlush) {
      if (this.res.writableEnded || this.res.destroyed) {
        return;
      }
      this.res.write(item);
    }
    this.res.flush?.();
  }
}

function buildErrorResponseSnapshot(
  protocol: AIGatewayProtocol,
  errorInfo: AIGatewayResponseSinkError
): AIRouterBufferedResponseSnapshot {
  if (errorInfo.rawBody !== undefined) {
    let jsonBody: unknown;
    try {
      jsonBody = JSON.parse(errorInfo.rawBody);
    } catch {
      jsonBody = undefined;
    }

    return {
      statusCode: errorInfo.statusCode,
      headers: {
        'content-type': errorInfo.contentType || 'application/json',
      },
      chunks: [Buffer.from(errorInfo.rawBody)],
      jsonBody,
      wroteBody: true,
      bodyStartedBeforeFailure: false,
      ended: true,
    };
  }

  const jsonBody =
    protocol === 'anthropic-messages'
      ? {
          type: 'error',
          error: {
            type: 'server_error',
            message: errorInfo.message,
          },
        }
      : {
          error: {
            message: errorInfo.message,
            type: 'server_error',
          },
        };

  return {
    statusCode: errorInfo.statusCode,
    headers: {
      'content-type': 'application/json; charset=utf-8',
    },
    chunks: [Buffer.from(JSON.stringify(jsonBody))],
    jsonBody,
    wroteBody: true,
    bodyStartedBeforeFailure: false,
    ended: true,
  };
}

function extractSinkErrorMessage(errorInfo: AIGatewayResponseSinkError): string {
  if (errorInfo.rawBody) {
    try {
      const parsed = JSON.parse(errorInfo.rawBody);
      const message = readJsonMessage(parsed);
      if (message) {
        return message;
      }
    } catch {
      // Fall through to raw message.
    }
  }

  return (
    errorInfo.message ||
    `AI Gateway attempt failed with status ${errorInfo.statusCode}`
  );
}

function readJsonMessage(value: unknown): string | null {
  if (!value || typeof value !== 'object') {
    return null;
  }

  const record = value as Record<string, any>;
  const message =
    record.error?.message ??
    record.error?.error?.message ??
    record.message ??
    record.type;

  return typeof message === 'string' && message ? message : null;
}

export function captureChatStreamMetaFromText(
  text: string,
  current?: AIRouterChatStreamMeta
): AIRouterChatStreamMeta | undefined {
  let id = current?.id;
  let created = current?.created;
  let model = current?.model;

  for (const line of text.split(/\r?\n/)) {
    if (!line.startsWith('data:')) {
      continue;
    }

    const rawData = line.slice('data:'.length);
    const data = (rawData.startsWith(' ') ? rawData.slice(1) : rawData).trim();
    if (!data || data === '[DONE]') {
      continue;
    }

    try {
      const parsed = JSON.parse(data) as Record<string, unknown>;
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        continue;
      }

      if (!id && typeof parsed.id === 'string' && parsed.id) {
        id = parsed.id;
      }
      if (
        created === undefined &&
        typeof parsed.created === 'number' &&
        Number.isFinite(parsed.created)
      ) {
        created = parsed.created;
      }
      if (!model && typeof parsed.model === 'string' && parsed.model) {
        model = parsed.model;
      }

      if (id && created !== undefined && model) {
        break;
      }
    } catch {
      continue;
    }
  }

  if (!id && created === undefined && !model) {
    return current;
  }

  return {
    ...(id ? { id } : {}),
    ...(created !== undefined ? { created } : {}),
    ...(model ? { model } : {}),
  };
}

function hasCompleteChatStreamMeta(meta?: AIRouterChatStreamMeta): boolean {
  return Boolean(meta?.id && meta.created !== undefined && meta.model);
}

function isHeartbeatOnlyBuffer(chunk: Buffer): boolean {
  return chunk.every((byte) => byte === 10 || byte === 13);
}

function toBuffer(chunk: string | Buffer): Buffer {
  return Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
}
