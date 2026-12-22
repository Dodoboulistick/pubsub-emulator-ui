import { describe, expect, test } from 'vitest';
import { formatCompact, formatCount, formatRate, formatTime } from '../web/lib/format.ts';

describe('formatCount', () => {
  test('is singular only for exactly 1', () => {
    expect(formatCount(0, 'message')).toBe('0 messages');
    expect(formatCount(1, 'message')).toBe('1 message');
    expect(formatCount(2, 'message')).toBe('2 messages');
    expect(formatCount(1, 'topic')).toBe('1 topic');
    expect(formatCount(12_345, 'subscription')).toBe('12,345 subscriptions');
  });
});

describe('formatCompact', () => {
  test('is exact up to 9,999 and compact above', () => {
    expect(formatCompact(0)).toBe('0');
    expect(formatCompact(1)).toBe('1');
    expect(formatCompact(2)).toBe('2');
    expect(formatCompact(9999)).toBe('9,999');
    expect(formatCompact(10_000)).toBe('10K');
    expect(formatCompact(12_400)).toBe('12.4K');
    expect(formatCompact(1_250_000)).toBe('1.3M');
  });
});

describe('formatRate', () => {
  test('has one decimal below 10 and none from 10 up', () => {
    expect(formatRate(0)).toBe('0');
    expect(formatRate(0.4)).toBe('0.4');
    expect(formatRate(9.9)).toBe('9.9');
    expect(formatRate(10)).toBe('10');
    expect(formatRate(12.3)).toBe('12');
  });

  test('a value that rounds up to 10 is shown as 10, not 10.0', () => {
    expect(formatRate(9.96)).toBe('10');
  });
});

describe('formatTime', () => {
  test('is local 24 hour HH:mm:ss', () => {
    expect(formatTime(new Date(2026, 11, 22, 14, 2, 11).toISOString())).toBe('14:02:11');
    expect(formatTime(new Date(2026, 11, 22, 0, 5, 9).toISOString())).toBe('00:05:09');
  });
});
