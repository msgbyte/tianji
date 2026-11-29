type StructuredJsonResult =
  | { parsed: true; data: Record<string, unknown> | unknown[] }
  | { parsed: false; source?: string };

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function unwrapMarkdownJsonFence(trimmed: string): string | null {
  if (
    trimmed.length < 6 ||
    !trimmed.startsWith('```') ||
    !trimmed.endsWith('```')
  ) {
    return null;
  }

  const body = trimmed.slice(3, -3);
  if (!body) {
    return null;
  }

  const firstNewline = body.indexOf('\n');
  if (firstNewline !== -1) {
    const header = body.slice(0, firstNewline).trim();
    if (header === '' || header.toLowerCase() === 'json') {
      return body.slice(firstNewline + 1).trim();
    }
  }

  const normalized = body.trimStart();
  if (normalized.startsWith('{') || normalized.startsWith('[')) {
    return normalized.trim();
  }

  if (/^json(?:\s|$)/i.test(normalized)) {
    return normalized.slice(4).trim();
  }

  return null;
}

function extractJsonCandidate(value: string): string | null {
  const trimmed = value.trim();
  if (!trimmed) {
    return null;
  }

  if (
    trimmed.startsWith('{') ||
    trimmed.startsWith('[') ||
    trimmed.startsWith('"')
  ) {
    return trimmed;
  }

  const unfenced = unwrapMarkdownJsonFence(trimmed);
  if (unfenced && (unfenced.startsWith('{') || unfenced.startsWith('['))) {
    return unfenced;
  }

  return null;
}

export function tryParseStructuredJson(
  value: unknown,
  maxDepth = 2
): StructuredJsonResult {
  let current: unknown = value;

  for (let depth = 0; depth < maxDepth; depth++) {
    if (typeof current !== 'string') {
      break;
    }

    const candidate = extractJsonCandidate(current);
    if (!candidate) {
      return { parsed: false };
    }

    try {
      current = JSON.parse(candidate);
    } catch {
      return { parsed: false };
    }

    if (typeof current === 'object' && current !== null) {
      // Keep the source if displaying a native number would rewrite its literal.
      const tokens = /"(?:\\.|[^"\\])*"|(-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)/g;
      for (const [, number] of candidate.matchAll(tokens)) {
        if (number !== undefined && String(Number(number)) !== number) {
          return { parsed: false, source: candidate };
        }
      }

      return {
        parsed: true,
        data: current as Record<string, unknown> | unknown[],
      };
    }
  }

  return { parsed: false };
}

function extractPlainTextParts(parts: unknown[]): string | null {
  let text = '';

  for (const part of parts) {
    if (typeof part === 'string') {
      text += part;
      continue;
    }

    if (
      isRecord(part) &&
      (part.type === 'text' || part.type === 'output_text') &&
      typeof part.text === 'string'
    ) {
      text += part.text;
      continue;
    }

    return null;
  }

  return text;
}

export function parseAIGatewayResponseContent(content: unknown): unknown {
  const text = Array.isArray(content)
    ? extractPlainTextParts(content)
    : content;
  const result = tryParseStructuredJson(text);
  return result.parsed ? result.data : (result.source ?? content);
}

function extractOpenAIResponsesOutputText(
  output: unknown[]
): string | undefined {
  let text = '';
  let foundText = false;

  for (const item of output) {
    if (!isRecord(item) || !Array.isArray(item.content)) {
      continue;
    }

    for (const part of item.content) {
      if (!isRecord(part)) {
        continue;
      }

      if (typeof part.text === 'string') {
        text += part.text;
        foundText = true;
      } else if (isRecord(part.text) && typeof part.text.value === 'string') {
        text += part.text.value;
        foundText = true;
      }
    }
  }

  return foundText ? text : undefined;
}

function extractGeminiResponseText(response: unknown): string | undefined {
  const chunks = Array.isArray(response) ? response : [response];
  let text = '';
  let foundText = false;

  for (const chunk of chunks) {
    if (!isRecord(chunk) || !Array.isArray(chunk.candidates)) {
      continue;
    }

    const primaryCandidate =
      chunk.candidates.find(
        (candidate) => isRecord(candidate) && candidate.index === 0
      ) ?? chunk.candidates[0];

    if (!isRecord(primaryCandidate) || !isRecord(primaryCandidate.content)) {
      continue;
    }

    const parts = primaryCandidate.content.parts;
    if (!Array.isArray(parts)) {
      continue;
    }

    for (const part of parts) {
      if (
        isRecord(part) &&
        part.thought !== true &&
        typeof part.text === 'string'
      ) {
        text += part.text;
        foundText = true;
      }
    }
  }

  return foundText ? text : undefined;
}

export function extractAIGatewayResponseContent(
  responsePayload: unknown
): unknown {
  if (typeof responsePayload === 'string') {
    return responsePayload;
  }

  if (!isRecord(responsePayload)) {
    return undefined;
  }

  if (responsePayload.content !== undefined) {
    return responsePayload.content;
  }

  const nestedResponse = isRecord(responsePayload.response)
    ? responsePayload.response
    : responsePayload;

  if (Array.isArray(nestedResponse.choices)) {
    const primaryChoice =
      nestedResponse.choices.find(
        (choice) => isRecord(choice) && choice.index === 0
      ) ?? nestedResponse.choices[0];
    const messageContent =
      isRecord(primaryChoice) && isRecord(primaryChoice.message)
        ? primaryChoice.message.content
        : undefined;

    if (
      (typeof messageContent === 'string' && messageContent.length > 0) ||
      (Array.isArray(messageContent) && messageContent.length > 0)
    ) {
      return messageContent;
    }
  }

  if (
    typeof nestedResponse.output_text === 'string' &&
    nestedResponse.output_text.length > 0
  ) {
    return nestedResponse.output_text;
  }

  if (Array.isArray(nestedResponse.output)) {
    const outputText = extractOpenAIResponsesOutputText(nestedResponse.output);
    if (outputText !== undefined && outputText.length > 0) {
      return outputText;
    }
  }

  if (
    Array.isArray(nestedResponse.content) &&
    nestedResponse.content.length > 0
  ) {
    return nestedResponse.content;
  }

  const geminiText = extractGeminiResponseText(
    responsePayload.response !== undefined
      ? responsePayload.response
      : responsePayload
  );
  if (geminiText !== undefined && geminiText.length > 0) {
    return geminiText;
  }

  return undefined;
}
