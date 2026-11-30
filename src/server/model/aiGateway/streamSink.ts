import { type Response } from 'express';

export type AIGatewayProtocol =
  | 'openai-chat'
  | 'openai-responses'
  | 'anthropic-messages';

export interface AIGatewayStreamEventSignals {
  recognized?: boolean;
  hasNonEmptyText?: boolean;
  hasOutputDelta?: boolean;
  hasToolWork?: boolean;
  errorMessage?: string | null;
}

export interface AIGatewayContentInspection {
  parsed: boolean;
  empty: boolean;
  hasToolWork: boolean;
  text: string;
}

export interface AIGatewayResponseSinkError {
  statusCode: number;
  error: unknown;
  message: string;
  contentType?: string;
  rawBody?: string;
  /**
   * True when an upstream raw byte stream terminated mid-event or mid-CRLF and
   * cannot safely have an SSE error event appended.
   */
  midEvent?: boolean;
}

export interface AIGatewayResponseSink {
  readonly signal?: AbortSignal;
  readonly disconnected?: boolean;
  onDisconnect?(callback: () => void): () => void;
  onStreamStart?(options?: { canWriteHeartbeat?: () => boolean }): void;
  onStreamChunk(
    chunk: string | Buffer,
    signals?: AIGatewayStreamEventSignals
  ): void;
  onStreamEnd(trailingChunk?: string | Buffer): void;
  onJsonResponse(
    body: unknown,
    options?: {
      statusCode?: number;
      contentType?: string;
      rawBody?: string;
    }
  ): void;
  onError(args: AIGatewayResponseSinkError): void;
}

export interface AIGatewayStreamTransportHelpers {
  setStreamHeaders: (res: Response) => void;
  startStreamKeepAlive: (
    res: Response,
    options?: {
      intervalMs?: number;
      writeInitial?: boolean;
      canWrite?: () => boolean;
    }
  ) => () => void;
  writeOpenAIStreamError: (res: Response, error: unknown) => void;
  writeAnthropicStreamError: (res: Response, error: unknown) => void;
}

export function createDirectExpressAIGatewaySink(args: {
  res: Response;
  protocol: AIGatewayProtocol;
  stream: boolean;
  transport: AIGatewayStreamTransportHelpers;
}): AIGatewayResponseSink & { dispose: () => void } {
  const { res, protocol, stream, transport } = args;
  let stopKeepAlive: (() => void) | undefined;

  const stop = () => {
    stopKeepAlive?.();
    stopKeepAlive = undefined;
  };

  return {
    get disconnected() {
      return Boolean(res.destroyed);
    },

    onDisconnect(callback: () => void) {
      if (res.destroyed) {
        callback();
        return () => {};
      }
      res.once?.('close', callback);
      return () => {
        res.off?.('close', callback);
      };
    },

    onStreamStart(options) {
      transport.setStreamHeaders(res);
      stopKeepAlive = transport.startStreamKeepAlive(res, {
        writeInitial: true,
        canWrite: options?.canWriteHeartbeat,
      });
    },

    onStreamChunk(chunk) {
      res.write(chunk);
      res.flush?.();
    },

    onStreamEnd(trailingChunk) {
      stop();
      if (trailingChunk !== undefined) {
        res.write(trailingChunk);
      }
      res.end();
    },

    onJsonResponse(body, options) {
      stop();
      if (options?.rawBody !== undefined) {
        if (options.statusCode !== undefined) {
          res.status(options.statusCode);
        }
        if (options.contentType) {
          res.setHeader('content-type', options.contentType);
        }
        res.end(options.rawBody);
        return;
      }

      if (options?.statusCode !== undefined) {
        res.status(options.statusCode);
      }
      res.json(body);
    },

    onError({ statusCode, error, message, contentType, rawBody, midEvent }) {
      stop();

      if (protocol === 'anthropic-messages') {
        if (rawBody !== undefined && !(stream && res.headersSent)) {
          res.status(statusCode);
          res.setHeader('content-type', contentType || 'application/json');
          res.end(rawBody);
          return;
        }

        if (!res.headersSent) {
          if (!res.destroyed) {
            res.status(statusCode).json({
              type: 'error',
              error: {
                type: 'server_error',
                message,
              },
            });
          }
          return;
        }

        if (midEvent) {
          res.destroy();
        } else {
          transport.writeAnthropicStreamError(res, error);
        }
        return;
      }

      if (res.headersSent) {
        if (midEvent) {
          res.destroy();
        } else {
          transport.writeOpenAIStreamError(res, error);
        }
        return;
      }

      if (!res.destroyed) {
        res.status(statusCode).json({
          error: {
            message,
            type: 'server_error',
          },
        });
      }
    },

    dispose() {
      stop();
    },
  };
}

export function mergeAIGatewayStreamEventSignals(
  current: AIGatewayStreamEventSignals,
  next: AIGatewayStreamEventSignals
): AIGatewayStreamEventSignals {
  return {
    recognized: Boolean(current.recognized || next.recognized),
    hasNonEmptyText: Boolean(current.hasNonEmptyText || next.hasNonEmptyText),
    hasOutputDelta: Boolean(current.hasOutputDelta || next.hasOutputDelta),
    hasToolWork: Boolean(current.hasToolWork || next.hasToolWork),
    errorMessage: current.errorMessage ?? next.errorMessage ?? null,
  };
}

export function createSSETextEventParser(
  onEvent: (event: { eventType: string; data: string }) => void
) {
  let lineBuffer = '';
  let pendingCR = false;
  let currentEventType = '';
  let dataLines: string[] = [];

  const flushEvent = () => {
    if (dataLines.length > 0) {
      const data = dataLines.join('\n');
      const eventType = currentEventType;
      dataLines = [];
      currentEventType = '';
      onEvent({ eventType, data });
    } else {
      currentEventType = '';
    }
  };

  const processLine = (line: string) => {
    if (line === '') {
      flushEvent();
      return;
    }
    if (line.startsWith(':')) {
      return;
    }
    if (line.startsWith('event:')) {
      const rawValue = line.slice('event:'.length);
      currentEventType = (
        rawValue.startsWith(' ') ? rawValue.slice(1) : rawValue
      ).trim();
      return;
    }
    if (line.startsWith('data:')) {
      const rawValue = line.slice('data:'.length);
      dataLines.push(rawValue.startsWith(' ') ? rawValue.slice(1) : rawValue);
    }
  };

  const consumeText = (rawText: string) => {
    let text = rawText;
    if (pendingCR) {
      pendingCR = false;
      if (text.startsWith('\n')) {
        text = text.slice(1);
      }
    }
    if (text.endsWith('\r')) {
      pendingCR = true;
      text = text.slice(0, -1);
    }

    lineBuffer += text.replace(/\r\n?/g, '\n');

    let newlineIndex = lineBuffer.indexOf('\n');
    while (newlineIndex >= 0) {
      const line = lineBuffer.slice(0, newlineIndex);
      lineBuffer = lineBuffer.slice(newlineIndex + 1);
      processLine(line);
      newlineIndex = lineBuffer.indexOf('\n');
    }

    if (pendingCR) {
      processLine(lineBuffer);
      lineBuffer = '';
    }
  };

  return {
    push(text: string) {
      if (text) {
        consumeText(text);
      }
    },
    finish() {
      if (lineBuffer.length > 0) {
        processLine(lineBuffer);
        lineBuffer = '';
      }
      flushEvent();
    },
  };
}

export function readSSEEventErrorMessage(value: unknown): string | null {
  if (!isRecord(value)) {
    return null;
  }

  const error = value.error;

  if (typeof error === 'string' && error) {
    return error;
  }

  if (isRecord(error)) {
    const nestedError = error.error;
    const message =
      error.message ??
      (isRecord(nestedError) ? nestedError.message : undefined);

    if (typeof message === 'string' && message) {
      return message;
    }
  }

  if (value.type === 'error' && typeof value.message === 'string') {
    return value.message;
  }

  return null;
}

export function parseAIGatewaySSEEvents(chunks: Buffer[]): unknown[] {
  const events: unknown[] = [];
  const text = Buffer.concat(chunks).toString('utf8');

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
      events.push(JSON.parse(data));
    } catch {
      continue;
    }
  }

  return events;
}

export function readSSEErrorMessage(chunks: Buffer[]): string | null {
  for (const event of parseAIGatewaySSEEvents(chunks)) {
    const message = readSSEEventErrorMessage(event);

    if (message) {
      return message;
    }
  }

  return null;
}

export function classifyAIGatewayStreamEvent(
  protocol: AIGatewayProtocol,
  event: unknown,
  options?: { eventType?: string }
): AIGatewayStreamEventSignals {
  if (!isRecord(event)) {
    return {};
  }

  const errorMessage = readSSEEventErrorMessage(event);
  if (errorMessage) {
    return { errorMessage };
  }

  if (protocol === 'openai-chat') {
    if (!Array.isArray(event.choices)) {
      return {};
    }

    let recognized = false;
    let hasNonEmptyText = false;
    let hasOutputDelta = false;
    let hasToolWork = false;

    for (const choice of event.choices) {
      if (!isRecord(choice) || !isRecord(choice.delta)) {
        continue;
      }

      const delta = choice.delta;

      if (typeof delta.content === 'string') {
        recognized = true;
        if (delta.content.length > 0) {
          hasOutputDelta = true;
          if (delta.content.trim().length > 0) {
            hasNonEmptyText = true;
          }
        }
      }

      if (
        (Array.isArray(delta.tool_calls) && delta.tool_calls.length > 0) ||
        (delta.function_call !== undefined && delta.function_call !== null)
      ) {
        recognized = true;
        hasToolWork = true;
        hasOutputDelta = true;
      }

      if (
        (typeof delta.refusal === 'string' && delta.refusal.length > 0) ||
        (typeof delta.reasoning === 'string' && delta.reasoning.length > 0) ||
        (typeof delta.reasoning_content === 'string' &&
          delta.reasoning_content.length > 0) ||
        (delta.audio !== undefined && delta.audio !== null) ||
        (Array.isArray(delta.images) && delta.images.length > 0)
      ) {
        hasOutputDelta = true;
      }
    }

    return {
      recognized,
      hasNonEmptyText,
      hasOutputDelta,
      hasToolWork,
    };
  }

  const eventType =
    typeof event.type === 'string' ? event.type : (options?.eventType ?? '');

  if (!eventType) {
    return {};
  }

  if (protocol === 'openai-responses') {
    if (eventType === 'response.output_text.delta') {
      const delta = typeof event.delta === 'string' ? event.delta : '';
      return {
        recognized: true,
        hasNonEmptyText: delta.trim().length > 0,
        hasOutputDelta: delta.length > 0,
      };
    }

    if (eventType === 'response.function_call_arguments.delta') {
      return {
        recognized: true,
        hasToolWork: true,
        hasOutputDelta: true,
      };
    }

    if (
      eventType === 'response.output_item.added' ||
      eventType === 'response.output_item.done'
    ) {
      const item = isRecord(event.item)
        ? event.item
        : isRecord(event.output_item)
          ? event.output_item
          : null;

      if (item && isOpenAIResponsesToolWorkType(item.type)) {
        return {
          recognized: true,
          hasToolWork: true,
          hasOutputDelta: true,
        };
      }
    }

    if (
      eventType.startsWith('response.') &&
      eventType.endsWith('.delta') &&
      typeof event.delta === 'string' &&
      event.delta.length > 0
    ) {
      return {
        hasOutputDelta: true,
      };
    }

    return {};
  }

  if (protocol === 'anthropic-messages') {
    if (eventType === 'content_block_delta') {
      const delta = event.delta;

      if (!isRecord(delta)) {
        return {};
      }

      if (delta.type === 'text_delta' && typeof delta.text === 'string') {
        return {
          recognized: true,
          hasNonEmptyText: delta.text.trim().length > 0,
          hasOutputDelta: delta.text.length > 0,
        };
      }

      if (
        (delta.type === 'thinking_delta' &&
          typeof delta.thinking === 'string' &&
          delta.thinking.length > 0) ||
        (delta.type === 'input_json_delta' &&
          typeof delta.partial_json === 'string' &&
          delta.partial_json.length > 0) ||
        delta.type === 'citations_delta'
      ) {
        return {
          hasOutputDelta: true,
        };
      }
    }

    if (eventType === 'content_block_start') {
      const contentBlock = event.content_block;

      if (isRecord(contentBlock)) {
        if (contentBlock.type === 'tool_use') {
          return {
            recognized: true,
            hasToolWork: true,
            hasOutputDelta: true,
          };
        }

        if (contentBlock.type === 'server_tool_use') {
          return {
            hasOutputDelta: true,
          };
        }
      }
    }
  }

  return {};
}

export function inspectAIGatewayJsonContent(
  protocol: AIGatewayProtocol,
  body: unknown
): AIGatewayContentInspection {
  if (protocol === 'openai-chat') {
    return inspectOpenAIChatJsonContent(body);
  }

  if (protocol === 'openai-responses') {
    return inspectOpenAIResponsesJsonContent(body);
  }

  if (protocol === 'anthropic-messages') {
    return inspectAnthropicMessagesJsonContent(body);
  }

  return unparsedContentInspection();
}

export function inspectAIGatewaySSEContent(
  protocol: AIGatewayProtocol,
  chunks: Buffer[]
): AIGatewayContentInspection {
  const events = parseAIGatewaySSEEvents(chunks);

  if (events.length === 0) {
    return unparsedContentInspection();
  }

  let parsed = false;
  let hasToolWork = false;
  let text = '';

  for (const event of events) {
    const signals = classifyAIGatewayStreamEvent(protocol, event);

    if (signals.recognized) {
      parsed = true;
    }
    if (signals.hasToolWork) {
      hasToolWork = true;
    }

    text += extractSSEEventText(protocol, event);
  }

  return parsed || hasToolWork
    ? parsedContentInspection(text, hasToolWork)
    : unparsedContentInspection();
}

function extractSSEEventText(
  protocol: AIGatewayProtocol,
  event: unknown
): string {
  if (!isRecord(event)) {
    return '';
  }

  if (protocol === 'openai-chat' && Array.isArray(event.choices)) {
    let text = '';
    for (const choice of event.choices) {
      if (
        isRecord(choice) &&
        isRecord(choice.delta) &&
        typeof choice.delta.content === 'string'
      ) {
        text += choice.delta.content;
      }
    }
    return text;
  }

  if (
    protocol === 'openai-responses' &&
    event.type === 'response.output_text.delta' &&
    typeof event.delta === 'string'
  ) {
    return event.delta;
  }

  if (
    protocol === 'anthropic-messages' &&
    event.type === 'content_block_delta' &&
    isRecord(event.delta) &&
    event.delta.type === 'text_delta' &&
    typeof event.delta.text === 'string'
  ) {
    return event.delta.text;
  }

  return '';
}

function inspectOpenAIChatJsonContent(
  body: unknown
): AIGatewayContentInspection {
  if (!isRecord(body) || !Array.isArray(body.choices)) {
    return unparsedContentInspection();
  }

  let parsed = false;
  let text = '';
  let hasToolWork = false;

  for (const choice of body.choices) {
    if (!isRecord(choice) || !isRecord(choice.message)) {
      continue;
    }

    const message = choice.message;

    if (typeof message.content === 'string') {
      parsed = true;
      text += message.content;
    }

    hasToolWork =
      hasToolWork ||
      (Array.isArray(message.tool_calls) && message.tool_calls.length > 0) ||
      (message.function_call !== undefined && message.function_call !== null);
  }

  return parsed || hasToolWork
    ? parsedContentInspection(text, hasToolWork)
    : unparsedContentInspection();
}

function inspectOpenAIResponsesJsonContent(
  body: unknown
): AIGatewayContentInspection {
  if (!isRecord(body)) {
    return unparsedContentInspection();
  }

  const hasDirectText = typeof body.output_text === 'string';
  let parsed = hasDirectText;
  let text = hasDirectText ? body.output_text : '';
  let hasToolWork = false;

  if (Array.isArray(body.output)) {
    for (const item of body.output) {
      if (!isRecord(item)) {
        continue;
      }

      if (isOpenAIResponsesToolWorkType(item.type)) {
        parsed = true;
        hasToolWork = true;
      }

      if (hasDirectText || !Array.isArray(item.content)) {
        continue;
      }

      for (const content of item.content) {
        const contentText = getOpenAIResponsesContentText(content);

        if (contentText !== null) {
          parsed = true;
          text += contentText;
        }
      }
    }
  }

  return parsed
    ? parsedContentInspection(text, hasToolWork)
    : unparsedContentInspection();
}

function inspectAnthropicMessagesJsonContent(
  body: unknown
): AIGatewayContentInspection {
  if (!isRecord(body) || !Array.isArray(body.content)) {
    return unparsedContentInspection();
  }

  let text = '';
  let hasToolWork = false;
  let parsed = false;

  for (const content of body.content) {
    if (!isRecord(content)) {
      continue;
    }

    if (content.type === 'text' && typeof content.text === 'string') {
      parsed = true;
      text += content.text;
    }

    if (content.type === 'tool_use') {
      parsed = true;
      hasToolWork = true;
    }
  }

  return parsed
    ? parsedContentInspection(text, hasToolWork)
    : unparsedContentInspection();
}

function getOpenAIResponsesContentText(content: unknown): string | null {
  if (!isRecord(content)) {
    return null;
  }

  if (typeof content.text === 'string') {
    return content.text;
  }

  if (isRecord(content.text) && typeof content.text.value === 'string') {
    return content.text.value;
  }

  return null;
}

export function isOpenAIResponsesToolWorkType(type: unknown): boolean {
  return (
    type === 'function_call' ||
    type === 'tool_call' ||
    type === 'web_search_call' ||
    type === 'file_search_call' ||
    type === 'computer_call'
  );
}

function parsedContentInspection(
  text: string,
  hasToolWork: boolean
): AIGatewayContentInspection {
  const trimmedText = text.trim();

  return {
    parsed: true,
    empty: !hasToolWork && trimmedText.length === 0,
    hasToolWork,
    text: trimmedText,
  };
}

function unparsedContentInspection(): AIGatewayContentInspection {
  return {
    parsed: false,
    empty: false,
    hasToolWork: false,
    text: '',
  };
}

function isRecord(value: unknown): value is Record<string, any> {
  return Boolean(value && typeof value === 'object');
}
