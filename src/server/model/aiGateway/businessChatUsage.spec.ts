import { describe, expect, test } from 'vitest';
import { lookupLLMCostDecimalV2 } from '../../utils/llm.js';

describe('business chat billing', () => {
  test.each([
    [200000, '0.164'],
    [300000, '0.4896'],
  ] as const)(
    'uses the highest matching catalog tier at %i tokens',
    (input, expected) => {
      const cost = lookupLLMCostDecimalV2(
        'alibaba',
        'qwen3-coder-flash',
        input,
        1000,
        0,
        0,
        true,
        input
      );
      expect(cost?.toString()).toBe(expected);
    }
  );
});
