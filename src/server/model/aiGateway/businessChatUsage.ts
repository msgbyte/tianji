import type OpenAI from 'openai';
import modelEncodings from 'tiktoken/model_to_encoding.json' with { type: 'json' };
import { calcMessagesToken, calcOpenAIToken } from '../openai.js';

interface ChatPayload {
  messages: OpenAI.Chat.Completions.ChatCompletionMessageParam[];
  [key: string]: unknown;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export function reportedTokens(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
    ? value
    : undefined;
}

async function estimateInput(payload: ChatPayload, model: string) {
  if (
    payload.tools != null &&
    !(
      Array.isArray(payload.tools) &&
      payload.tools.every((tool) => tool?.type === 'function')
    )
  )
    return;
  for (const message of payload.messages) {
    if (!isObject(message)) return;
    const content = message.content;
    if (
      content != null &&
      typeof content !== 'string' &&
      !(
        Array.isArray(content) &&
        content.every(
          (part) => part?.type === 'text' && typeof part.text === 'string'
        )
      )
    )
      return;
    if (message.audio != null) return;
  }

  const messages = await calcMessagesToken(payload.messages, model);
  const instructions = Object.fromEntries(
    ['tools', 'tool_choice', 'response_format']
      .filter((key) => payload[key] != null)
      .map((key) => [key, payload[key]])
  );
  return (
    messages +
    (Object.keys(instructions).length
      ? await calcOpenAIToken(JSON.stringify(instructions), model)
      : 0)
  );
}

async function estimateOutput(
  payload: ChatPayload,
  choices: unknown,
  model: string
) {
  // Hidden reasoning and non-text modalities cannot be recovered from visible completions.
  if (
    /^o\d/.test(model) ||
    (payload.reasoning_effort && payload.reasoning_effort !== 'none')
  )
    return;
  if (!Array.isArray(choices) || choices.length !== (payload.n ?? 1)) return;

  const indices = new Set<number>();
  const parts: string[] = [];
  for (const [position, choice] of choices.entries()) {
    if (!isObject(choice) || !isObject(choice.message)) return;
    const index = reportedTokens(choice.index ?? position);
    if (index === undefined || index >= choices.length || indices.has(index))
      return;
    indices.add(index);

    const message = choice.message;
    if (
      message.audio ||
      message.images ||
      message.function_call ||
      message.reasoning_details
    )
      return;
    const start = parts.length;
    for (const key of [
      'content',
      'refusal',
      'reasoning',
      'reasoning_content',
    ]) {
      const value = message[key];
      if (value != null && typeof value !== 'string') return;
      if (typeof value === 'string' && value) parts.push(value);
    }
    if (message.tool_calls != null) {
      if (!Array.isArray(message.tool_calls)) return;
      for (const call of message.tool_calls) {
        if (
          call?.type !== 'function' ||
          typeof call.function?.name !== 'string' ||
          !call.function.name ||
          typeof call.function.arguments !== 'string'
        )
          return;
        parts.push(call.function.name, call.function.arguments);
      }
    }
    if (parts.length === start) return;
  }

  let tokens = 0;
  for (const part of parts) tokens += await calcOpenAIToken(part, model);
  return tokens;
}

export async function getBusinessChatTokens(
  payload: ChatPayload,
  choices: unknown,
  model: string,
  usage: Record<string, unknown> | undefined
) {
  const reportedInput = reportedTokens(
    usage?.prompt_tokens ?? usage?.input_tokens
  );
  const reportedOutput = reportedTokens(
    usage?.completion_tokens ?? usage?.output_tokens
  );
  const tokenizerModel = model.replace(/^openai\//, '');
  const supported = Object.hasOwn(modelEncodings, tokenizerModel);
  const [inputToken, outputToken] = await Promise.all([
    reportedInput ??
      (supported
        ? estimateInput(payload, tokenizerModel).catch(() => undefined)
        : undefined),
    reportedOutput ??
      (supported
        ? estimateOutput(payload, choices, tokenizerModel).catch(
            () => undefined
          )
        : undefined),
  ]);
  return { inputToken, outputToken };
}
