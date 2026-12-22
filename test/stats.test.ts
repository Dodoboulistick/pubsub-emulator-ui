import { describe, expect, test } from 'vitest';
import { StatsAggregator } from '../server/stats.ts';

const sec = (n: number) => n * 1000;

describe('StatsAggregator', () => {
  test('always reports 60 buckets, overall and per topic', () => {
    const s = new StatsAggregator();
    s.record('a', sec(100));
    const dto = s.snapshot(0, sec(101));
    expect(dto.buckets).toHaveLength(60);
    expect(dto.topics[0]?.buckets).toHaveLength(60);
    expect(new StatsAggregator().snapshot(0, sec(5)).buckets).toHaveLength(60);
  });

  test('a message lands in the bucket of its second and leaves after 60 seconds', () => {
    const s = new StatsAggregator();
    s.record('a', sec(100) + 500);
    s.record('a', sec(100) + 900);
    const at101 = s.snapshot(0, sec(101));
    expect(at101.buckets.at(-1)).toBe(2);
    expect(at101.buckets.slice(0, -1).every((n) => n === 0)).toBe(true);
    const at110 = s.snapshot(0, sec(110));
    expect(at110.buckets.at(-10)).toBe(2);
    const at160 = s.snapshot(0, sec(160));
    expect(at160.buckets[0]).toBe(2);
    const at161 = s.snapshot(0, sec(161));
    expect(at161.buckets.every((n) => n === 0)).toBe(true);
    expect(at161.observed).toBe(2);
  });

  test('the running second is in the total but not in the rate or the buckets', () => {
    const s = new StatsAggregator();
    s.record('a', sec(50) + 100);
    const dto = s.snapshot(0, sec(50) + 900);
    expect(dto.observed).toBe(1);
    expect(dto.topics[0]?.total).toBe(1);
    expect(dto.rate).toBe(0);
    expect(dto.buckets.every((n) => n === 0)).toBe(true);
  });

  test('rate is the mean of the last five completed seconds', () => {
    const s = new StatsAggregator();
    for (let i = 0; i < 10; i++) s.record('a', sec(10) + i);
    for (let i = 0; i < 5; i++) s.record('a', sec(12) + i);
    const dto = s.snapshot(0, sec(15));
    // seconds 10..14 completed: 10 + 0 + 5 + 0 + 0
    expect(dto.rate).toBe(3);
    expect(dto.topics[0]?.rate).toBe(3);
  });

  test('a gap without traffic yields zeros', () => {
    const s = new StatsAggregator();
    s.record('a', sec(10));
    s.record('a', sec(100));
    const dto = s.snapshot(0, sec(130));
    expect(dto.buckets.slice(-29).every((n) => n === 0)).toBe(true);
    expect(dto.buckets.at(-30)).toBe(1);
    expect(dto.rate).toBe(0);
  });

  test('drop removes the topic but keeps the overall total', () => {
    const s = new StatsAggregator();
    s.record('a', sec(10));
    s.record('b', sec(10));
    s.drop('a');
    const dto = s.snapshot(0, sec(12));
    expect(dto.topics.map((t) => t.id)).toEqual(['b']);
    expect(dto.observed).toBe(2);
  });

  test('a topic named constructor works, and topics are sorted by id', () => {
    const s = new StatsAggregator();
    s.record('constructor', sec(1));
    s.record('__proto__', sec(1));
    s.record('a', sec(1));
    const dto = s.snapshot(2, sec(3));
    expect(dto.topics.map((t) => t.id)).toEqual(['__proto__', 'a', 'constructor']);
    expect(dto.topics.find((t) => t.id === 'constructor')?.total).toBe(1);
    expect(dto.subscriptionCount).toBe(2);
    expect(dto.at).toBe(new Date(sec(3)).toISOString());
  });
});
