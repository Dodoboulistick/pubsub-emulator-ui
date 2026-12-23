import { describe, expect, test } from 'vitest';
import {
  formatBytes,
  formatCompact,
  formatCount,
  formatDateTimeMs,
  formatDuration,
  formatRate,
  formatTime,
  formatTimeMs,
  shortId,
} from '../web/lib/format.ts';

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

describe('formatBytes', () => {
  test('uses B below 1 KB and one decimal above, without a trailing .0', () => {
    expect(formatBytes(0)).toBe('0 B');
    expect(formatBytes(148)).toBe('148 B');
    expect(formatBytes(1023)).toBe('1023 B');
    expect(formatBytes(2150)).toBe('2.1 KB');
    expect(formatBytes(2048)).toBe('2 KB');
    expect(formatBytes(1.5 * 1024 * 1024)).toBe('1.5 MB');
  });
});

describe('formatTimeMs and formatDateTimeMs', () => {
  test('are local, 24 hour, with milliseconds', () => {
    const iso = new Date(2026, 11, 22, 9, 5, 7, 42).toISOString();
    expect(formatTimeMs(iso)).toBe('09:05:07.042');
    expect(formatDateTimeMs(iso)).toBe('2026-12-22 09:05:07.042');
  });
});

describe('shortId', () => {
  test('keeps 8 characters and marks the cut', () => {
    expect(shortId('12345678')).toBe('12345678');
    expect(shortId('123456789')).toBe('12345678\u2026');
    expect(shortId('')).toBe('');
  });
});

describe('formatDuration', () => {
  test('is seconds, and whole days as days', () => {
    expect(formatDuration(10)).toBe('10 s');
    expect(formatDuration(600)).toBe('600 s');
    expect(formatDuration(86_400)).toBe('1 day');
    expect(formatDuration(86_400 * 31)).toBe('31 days');
    expect(formatDuration(86_400 + 1)).toBe('86,401 s');
    expect(formatDuration(0)).toBe('0 s');
  });
});
