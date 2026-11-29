import { describe, expect, test } from 'vitest';
import {
  extractAIGatewayResponseContent,
  parseAIGatewayResponseContent,
  tryParseStructuredJson,
} from './AIGatewayLogDetail.utils';

describe('AIGatewayLogDetail.utils', () => {
  describe('tryParseStructuredJson', () => {
    test('parses JSON object and array strings with surrounding whitespace', () => {
      expect(
        tryParseStructuredJson(
          '  {"plan":{"scenes":[{"id":"A","place":"Entrada de la casa"}]}}  '
        )
      ).toEqual({
        parsed: true,
        data: {
          plan: {
            scenes: [{ id: 'A', place: 'Entrada de la casa' }],
          },
        },
      });

      expect(tryParseStructuredJson('[{"id":"A"},{"id":"B"}]')).toEqual({
        parsed: true,
        data: [{ id: 'A' }, { id: 'B' }],
      });
    });

    test('parses markdown-fenced JSON blocks', () => {
      expect(
        tryParseStructuredJson('```json\n{"plan":{"scenes":[{"id":"A"}]}}\n```')
      ).toEqual({
        parsed: true,
        data: { plan: { scenes: [{ id: 'A' }] } },
      });

      expect(tryParseStructuredJson('```JSON\r\n[{"id":"A"}]\r\n```')).toEqual({
        parsed: true,
        data: [{ id: 'A' }],
      });

      expect(tryParseStructuredJson('```\n{"ok":true}\n```')).toEqual({
        parsed: true,
        data: { ok: true },
      });

      expect(tryParseStructuredJson('```json {"ok":true} ```')).toEqual({
        parsed: true,
        data: { ok: true },
      });
    });

    test('parses double-encoded JSON object strings', () => {
      const doubleEncoded = JSON.stringify(
        JSON.stringify({ plan: { scenes: [{ id: 'A' }] } })
      );

      expect(tryParseStructuredJson(doubleEncoded)).toEqual({
        parsed: true,
        data: { plan: { scenes: [{ id: 'A' }] } },
      });
    });

    test('does not parse primitives, plain text, prose with fences, or invalid JSON', () => {
      expect(tryParseStructuredJson('Respuesta normal')).toEqual({
        parsed: false,
      });
      expect(tryParseStructuredJson('42')).toEqual({ parsed: false });
      expect(tryParseStructuredJson('true')).toEqual({ parsed: false });
      expect(tryParseStructuredJson('null')).toEqual({ parsed: false });
      expect(tryParseStructuredJson('"Hola"')).toEqual({ parsed: false });
      expect(tryParseStructuredJson('{"incomplete": true')).toEqual({
        parsed: false,
      });
      expect(
        tryParseStructuredJson('Resultado:\n```json\n{"ok":true}\n```')
      ).toEqual({
        parsed: false,
      });
      expect(tryParseStructuredJson('```python\n{"ok":true}\n```')).toEqual({
        parsed: false,
      });
      expect(
        tryParseStructuredJson('```json\n{"a":1}\n```\n```json\n{"b":2}\n```')
      ).toEqual({
        parsed: false,
      });
      expect(tryParseStructuredJson(null)).toEqual({ parsed: false });
      expect(tryParseStructuredJson({ already: 'object' })).toEqual({
        parsed: false,
      });
    });
  });

  describe('parseAIGatewayResponseContent', () => {
    test('preserves numeric literals that would change when serialized', () => {
      for (const literal of [
        '9007199254740993',
        '1e400',
        '1e-400',
        '0.1234567890123456789',
      ]) {
        const source = '{"number":' + literal + '}';
        expect(parseAIGatewayResponseContent(source)).toBe(source);
        expect(parseAIGatewayResponseContent(JSON.stringify(source))).toBe(
          source
        );
        expect(
          parseAIGatewayResponseContent([{ type: 'text', text: source }])
        ).toBe(source);
      }
      expect(
        parseAIGatewayResponseContent('{"id":"9007199254740993","cost":2.5}')
      ).toEqual({ id: '9007199254740993', cost: 2.5 });
    });

    test('parses JSON strings and text-only content arrays while leaving mixed arrays intact', () => {
      expect(parseAIGatewayResponseContent('{"ok":true}')).toEqual({
        ok: true,
      });
      expect(
        parseAIGatewayResponseContent([
          { type: 'text', text: '{"plan":{"scenes":[{"id":"A"}]}}' },
        ])
      ).toEqual({
        plan: { scenes: [{ id: 'A' }] },
      });

      const mixed = [
        { type: 'text', text: '{"ok":true}' },
        { type: 'image_url', image_url: { url: 'https://example.com/a.png' } },
      ];
      expect(parseAIGatewayResponseContent(mixed)).toBe(mixed);

      const plainTextBlocks = [{ type: 'text', text: 'Hola mundo' }];
      expect(parseAIGatewayResponseContent(plainTextBlocks)).toBe(
        plainTextBlocks
      );
    });
  });

  describe('extractAIGatewayResponseContent', () => {
    test('extracts content from OpenAI, Responses, Gemini, and string payloads', () => {
      expect(
        extractAIGatewayResponseContent({
          content: '{"direct":true}',
          choices: [{ message: { content: '{"ignored":true}' } }],
        })
      ).toBe('{"direct":true}');

      expect(
        extractAIGatewayResponseContent({
          id: 'chatcmpl_1',
          choices: [
            {
              index: 0,
              message: { role: 'assistant', content: '{"choice":true}' },
            },
          ],
        })
      ).toBe('{"choice":true}');

      expect(
        extractAIGatewayResponseContent({
          id: 'chatcmpl_tool',
          choices: [
            {
              index: 0,
              message: {
                role: 'assistant',
                content: null,
                tool_calls: [{ id: 'call_1' }],
              },
            },
          ],
        })
      ).toBeUndefined();

      expect(
        extractAIGatewayResponseContent({
          id: 'resp_1',
          output: [
            {
              type: 'message',
              role: 'assistant',
              content: [{ type: 'output_text', text: '{"responses":true}' }],
            },
          ],
        })
      ).toBe('{"responses":true}');

      expect(
        extractAIGatewayResponseContent({
          response: [
            {
              candidates: [
                {
                  index: 0,
                  content: {
                    role: 'model',
                    parts: [
                      { text: 'Razonamiento interno', thought: true },
                      { text: '{"gemini":' },
                    ],
                  },
                },
              ],
            },
            {
              candidates: [
                {
                  index: 0,
                  content: {
                    role: 'model',
                    parts: [{ text: 'true}' }],
                  },
                },
              ],
            },
          ],
        })
      ).toBe('{"gemini":true}');

      expect(extractAIGatewayResponseContent('{"rawString":true}')).toBe(
        '{"rawString":true}'
      );
      expect(
        extractAIGatewayResponseContent({ error: 'failed' })
      ).toBeUndefined();
    });
  });
});
