import { describe, expect, test } from 'vitest';
import type { ConnectionStatus, MessageDto, Snapshot, StatsDto, TopicDto } from '../shared/types.ts';
import { initialLive, type LiveState, MAX_PER_TOPIC, reduceLive } from '../web/live.ts';

const status: ConnectionStatus = { state: 'connected', emulatorHost: 'localhost:8085', projectId: 'p' };
const topic = (id: string): TopicDto => ({ id, observingSince: '2026-12-22T10:00:00.000Z' });
const msg = (seq: number, topicId = 'a'): MessageDto => ({
  seq,
  topicId,
  messageId: `id-${seq}`,
  publishTime: '2026-12-22T10:00:00.000Z',
  receivedAt: '2026-12-22T10:00:00.000Z',
  orderingKey: '',
  attributes: {},
  preview: `p${seq}`,
  encoding: 'utf8',
  size: 2,
  truncated: false,
});

const stats = (observed = 0): StatsDto => ({
  at: '2026-12-22T10:00:00.000Z',
  subscriptionCount: 0,
  observed,
  rate: 0,
  buckets: new Array<number>(60).fill(0),
  topics: [],
});
const snap = (over: Partial<Snapshot> & Pick<Snapshot, 'messages'>): Snapshot => ({
  startedAt: '2026-12-22T09:00:00.000Z',
  status,
  topics: [topic('a'), topic('b')],
  stats: stats(),
  ...over,
});
const snapshot = (messages: MessageDto[], topics = [topic('a'), topic('b')]) =>
  reduceLive(initialLive, { type: 'snapshot', snapshot: snap({ messages, topics }) });

describe('reduceLive', () => {
  test('a snapshot replaces everything', () => {
    const before: LiveState = snapshot([msg(1), msg(2, 'b')]);
    const after = reduceLive(before, {
      type: 'snapshot',
      snapshot: snap({
        status: { ...status, state: 'waiting' },
        topics: [topic('c')],
        messages: [msg(9, 'c')],
      }),
    });
    expect(after.topics.map((t) => t.id)).toEqual(['c']);
    expect(after.messages).toEqual({ c: [msg(9, 'c')] });
    expect(after.status?.state).toBe('waiting');
  });

  test('messages are grouped per topic in seq order', () => {
    const s = snapshot([msg(3), msg(1, 'b'), msg(2)]);
    expect(s.messages.a?.map((m) => m.seq)).toEqual([2, 3]);
    expect(s.messages.b?.map((m) => m.seq)).toEqual([1]);
  });

  test('a batch is one update and a duplicate seq is ignored', () => {
    const s = snapshot([msg(1), msg(2)]);
    const next = reduceLive(s, { type: 'messages', messages: [msg(2), msg(3), msg(4, 'b')] });
    expect(next.messages.a?.map((m) => m.seq)).toEqual([1, 2, 3]);
    expect(next.messages.b?.map((m) => m.seq)).toEqual([4]);
    expect(reduceLive(next, { type: 'messages', messages: [msg(3)] })).toBe(next);
  });

  test('keeps the latest 500 per topic', () => {
    const many = Array.from({ length: MAX_PER_TOPIC + 25 }, (_, i) => msg(i + 1));
    const fromSnapshot = snapshot(many);
    expect(fromSnapshot.messages.a).toHaveLength(MAX_PER_TOPIC);
    expect(fromSnapshot.messages.a?.[0]?.seq).toBe(26);

    let s = snapshot([]);
    s = reduceLive(s, { type: 'messages', messages: many.slice(0, MAX_PER_TOPIC) });
    s = reduceLive(s, { type: 'messages', messages: many.slice(MAX_PER_TOPIC) });
    expect(s.messages.a).toHaveLength(MAX_PER_TOPIC);
    expect(s.messages.a?.at(-1)?.seq).toBe(MAX_PER_TOPIC + 25);
    expect(s.messages.a?.[0]?.seq).toBe(26);
  });

  test('messages of a topic that is gone are dropped with it', () => {
    const s = snapshot([msg(1), msg(2, 'b')]);
    const next = reduceLive(s, { type: 'topics', topics: [topic('b')] });
    expect(next.topics.map((t) => t.id)).toEqual(['b']);
    expect(Object.keys(next.messages)).toEqual(['b']);
  });

  test('a message for a topic named like an Object.prototype key is kept', () => {
    const s = reduceLive(initialLive, {
      type: 'snapshot',
      snapshot: snap({ topics: [topic('constructor')], messages: [msg(1, 'constructor')] }),
    });
    const key = 'constructor';
    expect(s.messages[key]).toHaveLength(1);
    const next = reduceLive(s, { type: 'messages', messages: [msg(2, 'constructor')] });
    expect(next.messages[key]?.map((m) => m.seq)).toEqual([1, 2]);
  });

  test('the reachable flag goes off on error and on again with the next snapshot', () => {
    const s = snapshot([msg(1)]);
    expect(s.reachable).toBe(true);
    const down = reduceLive(s, { type: 'unreachable' });
    expect(down.reachable).toBe(false);
    // Last known data stays visible while the stream retries.
    expect(down.messages.a).toHaveLength(1);
    expect(reduceLive(down, { type: 'unreachable' })).toBe(down);
    const up = reduceLive(down, {
      type: 'snapshot',
      snapshot: snap({ topics: [topic('a')], messages: [msg(1)] }),
    });
    expect(up.reachable).toBe(true);
  });

  test('a status event keeps topics and messages', () => {
    const s = snapshot([msg(1)]);
    const next = reduceLive(s, { type: 'status', status: { ...status, state: 'waiting' } });
    expect(next.status?.state).toBe('waiting');
    expect(next.messages).toBe(s.messages);
    expect(next.topics).toBe(s.topics);
  });

  test('a snapshot carries startedAt and stats, and a stats event replaces only the stats', () => {
    const s = reduceLive(initialLive, {
      type: 'snapshot',
      snapshot: snap({ messages: [msg(1)], stats: stats(5) }),
    });
    expect(s.startedAt).toBe('2026-12-22T09:00:00.000Z');
    expect(s.stats?.observed).toBe(5);
    const next = reduceLive(s, { type: 'stats', stats: stats(6) });
    expect(next.stats?.observed).toBe(6);
    expect(next.messages).toBe(s.messages);
    expect(next.topics).toBe(s.topics);
  });
});
