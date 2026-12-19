import { describe, expect, test } from 'vitest';
import {
  createAIGatewayApiKeyLookup,
  formatShortApiKeyId,
} from './AIGatewayApiKeyLabel';

describe('createAIGatewayApiKeyLookup', () => {
  test('prefers description when present and displays masked prefix otherwise', () => {
    const lookup = createAIGatewayApiKeyLookup(
      [
        {
          apiKeyId: 'key_aaaa1111bbbb2222',
          apiKeyPrefix: 'sk_aaaa1111...',
          description: 'OpenClaw',
          userId: 'user_1',
          active: true,
        },
        {
          apiKeyId: 'key_cccc3333dddd4444',
          apiKeyPrefix: 'sk_cccc3333...',
          description: 'Servicio Antiguo',
          userId: 'user_1',
          active: false,
        },
        {
          apiKeyId: 'key_eeee5555ffff6666',
          apiKeyPrefix: 'sk_eeee5555...',
          description: 'Home Assistant',
          userId: 'user_1',
          active: true,
        },
        {
          apiKeyId: 'key_7777888899990000',
          apiKeyPrefix: 'sk_77778888...',
          description: 'Home Assistant',
          userId: 'user_1',
          active: false,
        },
        {
          apiKeyId: 'key_1234567890abcdef',
          apiKeyPrefix: 'sk_12345678...',
          description: null,
          userId: 'user_1',
          active: true,
        },
        {
          apiKeyId: 'key_fedcba0987654321',
          apiKeyPrefix: 'sk_fedcba09...',
          description: '   ',
          userId: 'user_1',
          active: false,
        },
      ],
      { revokedLabel: 'Revocada' }
    );

    expect(lookup.formatGroupValue('key_aaaa1111bbbb2222')).toBe('OpenClaw');
    expect(lookup.formatGroupValue('key_cccc3333dddd4444')).toBe(
      'Servicio Antiguo (Revocada)'
    );
    expect(lookup.formatGroupValue('key_eeee5555ffff6666')).toBe(
      'Home Assistant (sk_eeee5555...)'
    );
    expect(lookup.formatGroupValue('key_7777888899990000')).toBe(
      'Home Assistant (sk_77778888..., Revocada)'
    );
    expect(lookup.formatGroupValue('key_1234567890abcdef')).toBe(
      'sk_12345678...'
    );
    expect(lookup.formatGroupValue('key_fedcba0987654321')).toBe(
      'sk_fedcba09... (Revocada)'
    );
    expect(lookup.getDisplayPrefix('key_aaaa1111bbbb2222')).toBe(
      'sk_aaaa1111...'
    );
  });

  test('falls back to log description snapshot, masked prefix, or short ID when key is not in lookup', () => {
    const lookup = createAIGatewayApiKeyLookup([]);

    expect(
      lookup.formatLogValue(
        'key_deadbeefcafebabe',
        '  Bot de Facturacion ',
        'sk_deadbeef...'
      )
    ).toBe('Bot de Facturacion');
    expect(
      lookup.formatLogValue('key_deadbeefcafebabe', null, 'sk_deadbeef...')
    ).toBe('sk_deadbeef...');
    expect(lookup.formatLogValue('key_deadbeefcafebabe', null, null)).toBe(
      'key_deadbeef'
    );
    expect(formatShortApiKeyId('sk-ant-api03-a1b2c3d4...s9t0')).toBe(
      'sk-ant-api03-a1b2c3d4...s9t0'
    );
    expect(formatShortApiKeyId('key_short')).toBe('key_short');
  });
});
