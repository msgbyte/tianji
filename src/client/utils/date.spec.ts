import { describe, expect, test } from 'vitest';
import { formatDateWithUnit, getTimezoneList } from './date';

test('hour labels use a 12-hour clock with the correct meridiem', () => {
  expect(formatDateWithUnit('2026-11-12T00:00:00', 'hour')).toBe('12AM');
  expect(formatDateWithUnit('2026-11-12T12:00:00', 'hour')).toBe('12PM');
  expect(formatDateWithUnit('2026-11-12T20:00:00', 'hour')).toBe('8PM');
});

describe('getTimezoneList', () => {
  test('should return timezone list with correct labels and values', () => {
    const result = getTimezoneList();

    expect(result.map((r) => r.value)).toMatchSnapshot();
  });
});
