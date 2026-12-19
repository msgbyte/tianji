import { describe, expect, test } from 'vitest';
import { getUserApiKeyPrefix, normalizeApiKeySearchQuery } from './apiKey';

describe('getUserApiKeyPrefix', () => {
  test('masks short, medium, and vendor-prefixed keys with head and tail characters', () => {
    expect(getUserApiKeyPrefix('short')).toBe('***');
    expect(getUserApiKeyPrefix('1234567890')).toBe('123...');
    expect(getUserApiKeyPrefix('sk_1234567890abcdef')).toBe('sk_1...ef');
    expect(
      getUserApiKeyPrefix('sk_a1b2c3d4e5f67890123456789012345678909f2a')
    ).toBe('sk_a1b2c3d4...9f2a');
    expect(
      getUserApiKeyPrefix(`sk-proj-a1b2c3d4${'x'.repeat(20)}o5p6`)
    ).toBe('sk-proj-a1b2c3d4...o5p6');
    expect(
      getUserApiKeyPrefix(`sk-ant-api03-a1b2c3d4${'x'.repeat(28)}s9t0`)
    ).toBe('sk-ant-api03-a1b2c3d4...s9t0');
    expect(
      getUserApiKeyPrefix(`${'AIza'}SyB1c2d3e4${'x'.repeat(21)}p5q6`)
    ).toBe('AIzaSyB1c2d3e4...p5q6');
  });
});

describe('normalizeApiKeySearchQuery', () => {
  test('keeps descriptions, masked identifiers, and partial prefixes untouched', () => {
    expect(normalizeApiKeySearchQuery('   ')).toBe('');
    expect(normalizeApiKeySearchQuery('  OpenClaw  ')).toBe('OpenClaw');
    expect(
      normalizeApiKeySearchQuery('production-billing-service-worker')
    ).toBe('production-billing-service-worker');
    expect(normalizeApiKeySearchQuery('sk_ed84d5da')).toBe('sk_ed84d5da');
    expect(normalizeApiKeySearchQuery('sk-ant-api03-a1b2c3d4')).toBe(
      'sk-ant-api03-a1b2c3d4'
    );
    expect(normalizeApiKeySearchQuery('sk-proj-a1b2c3d4...o5p6')).toBe(
      'sk-proj-a1b2c3d4...o5p6'
    );
  });

  test('redacts pasted full standard-format keys client-side before GET queries', () => {
    const tianjiKey = `sk_99ef0cf2${'x'.repeat(24)}aa17`;
    const openaiKey = `sk-proj-a1b2c3d4${'x'.repeat(20)}o5p6`;
    const anthropicKey = `sk-ant-api03-a1b2c3d4${'x'.repeat(28)}s9t0`;
    const geminiKey = `${'AIza'}SyB1c2d3e4${'x'.repeat(21)}p5q6`;

    expect(normalizeApiKeySearchQuery(`  ${tianjiKey}  `)).toBe(
      'sk_99ef0cf2...aa17'
    );
    expect(normalizeApiKeySearchQuery(openaiKey)).toBe(
      'sk-proj-a1b2c3d4...o5p6'
    );
    expect(normalizeApiKeySearchQuery(anthropicKey)).toBe(
      'sk-ant-api03-a1b2c3d4...s9t0'
    );
    expect(normalizeApiKeySearchQuery(geminiKey)).toBe('AIzaSyB1c2d3e4...p5q6');
  });
});
