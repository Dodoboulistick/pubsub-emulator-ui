import { describe, expect, test, vi } from 'vitest';
import type { ConnectionStatus, MessageDto, Snapshot, StatsDto, TopicDto } from '../shared/types.ts';
import {
  createFlusher,
  HIDDEN_FLUSH_MS,
  initialLive,
  type LiveState,
  MAX_ALL,
  MAX_PER_TOPIC,
  reduceLive,
  type Scheduler,
  scopeKey,
} from '../web/live.ts';
import { sub } from './helpers.ts';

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
  retained: true,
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
  subscriptions: [],
  stats: stats(),
  ...over,
});
const snapshot = (messages: MessageDto[], topics = [topic('a'), topic('b')]) =>
  reduceLive(initialLive, { type: 'snapshot', snapshot: snap({ messages, topics }) });

const seqs = (list: readonly MessageDto[] | undefined) => list?.map((m) => m.seq);
const ofTopic = (s: LiveState, id: string) => s.feeds.get(id)?.buffer.toArray();

describe('reduceLive', () => {
  test('a snapshot replaces everything', () => {
    const before: LiveState = snapshot([msg(1), msg(2, 'b')]);
    const after = reduceLive(before, {
      type: 'snapshot',
      snapshot: snap({
        startedAt: '2026-12-22T11:00:00.000Z',
        status: { ...status, state: 'waiting' },
        topics: [topic('c')],
        messages: [msg(9, 'c')],
      }),
    });
    expect(after.topics.map((t) => t.id)).toEqual(['c']);
    expect([...after.feeds.keys()]).toEqual(['c']);
    expect(seqs(ofTopic(after, 'c'))).toEqual([9]);
    expect(seqs(after.all.buffer.toArray())).toEqual([9]);
    expect(after.status?.state).toBe('waiting');
  });

  test('messages are grouped per topic and merged for all topics in seq order', () => {
    const s = snapshot([msg(3), msg(1, 'b'), msg(2)]);
    expect(seqs(ofTopic(s, 'a'))).toEqual([2, 3]);
    expect(seqs(ofTopic(s, 'b'))).toEqual([1]);
    expect(seqs(s.all.buffer.toArray())).toEqual([1, 2, 3]);
  });

  test('a batch is one update and a duplicate seq is ignored', () => {
    const s = snapshot([msg(1), msg(2)]);
    const next = reduceLive(s, { type: 'messages', messages: [msg(2), msg(3), msg(4, 'b')] });
    expect(seqs(ofTopic(next, 'a'))).toEqual([1, 2, 3]);
    expect(seqs(ofTopic(next, 'b'))).toEqual([4]);
    expect(next.all.rev).toBe(s.all.rev + 1);
    expect(reduceLive(next, { type: 'messages', messages: [msg(3)] })).toBe(next);
  });

  test('keeps the latest 500 per topic and 2,000 for all topics', () => {
    const many = Array.from({ length: MAX_PER_TOPIC + 25 }, (_, i) => msg(i + 1));
    const fromSnapshot = snapshot(many);
    expect(ofTopic(fromSnapshot, 'a')).toHaveLength(MAX_PER_TOPIC);
    expect(ofTopic(fromSnapshot, 'a')?.[0]?.seq).toBe(26);

    let s = snapshot([]);
    s = reduceLive(s, { type: 'messages', messages: many.slice(0, MAX_PER_TOPIC) });
    s = reduceLive(s, { type: 'messages', messages: many.slice(MAX_PER_TOPIC) });
    expect(ofTopic(s, 'a')).toHaveLength(MAX_PER_TOPIC);
    expect(ofTopic(s, 'a')?.at(-1)?.seq).toBe(MAX_PER_TOPIC + 25);
    expect(ofTopic(s, 'a')?.[0]?.seq).toBe(26);

    // All topics: several topics together exceed 2,000.
    let all = snapshot([]);
    const topics = ['a', 'b', 'c', 'd', 'e'];
    const batch = Array.from({ length: MAX_ALL + 100 }, (_, i) => msg(i + 1, topics[i % 5]));
    for (let i = 0; i < batch.length; i += 100) {
      all = reduceLive(all, { type: 'messages', messages: batch.slice(i, i + 100) });
    }
    expect(all.all.buffer.size).toBe(MAX_ALL);
    expect(all.all.buffer.toArray()[0]?.seq).toBe(101);
    expect(all.all.buffer.lastSeq).toBe(MAX_ALL + 100);
  });

  test('a snapshot of the same server merges, so a resync never shrinks what the browser holds', () => {
    let s = snapshot([msg(1), msg(2)]);
    s = reduceLive(s, { type: 'messages', messages: [msg(3), msg(4)] });
    const after = reduceLive(s, { type: 'snapshot', snapshot: snap({ messages: [msg(4), msg(5)] }) });
    expect(seqs(ofTopic(after, 'a'))).toEqual([1, 2, 3, 4, 5]);
    expect(seqs(after.all.buffer.toArray())).toEqual([1, 2, 3, 4, 5]);
    expect(after.all.epoch).toBe(s.all.epoch + 1);
  });

  test('a snapshot of a new server replaces the buffers and clears the watermarks', () => {
    let s = snapshot([msg(1), msg(2)]);
    s = reduceLive(s, { type: 'clear', scope: { kind: 'all' } });
    expect(s.watermarks.all).toBe(2);
    const after = reduceLive(s, {
      type: 'snapshot',
      snapshot: snap({ startedAt: '2026-12-22T12:00:00.000Z', messages: [msg(1), msg(2)] }),
    });
    expect(after.watermarks).toEqual({});
    expect(after.all.buffer).not.toBe(s.all.buffer);
    expect(seqs(after.all.buffer.toArray())).toEqual([1, 2]);
  });

  test('messages of a topic that is gone are dropped with it, from both buffers', () => {
    const s = snapshot([msg(1), msg(2, 'b')]);
    const marked = reduceLive(s, { type: 'clear', scope: { kind: 'topic', topicId: 'a' } });
    const next = reduceLive(marked, { type: 'topics', topics: [topic('b')] });
    expect(next.topics.map((t) => t.id)).toEqual(['b']);
    expect([...next.feeds.keys()]).toEqual(['b']);
    expect(seqs(next.all.buffer.toArray())).toEqual([2]);
    expect(next.watermarks).toEqual({});
  });

  test('a message for a topic named like an Object.prototype key is kept', () => {
    const s = reduceLive(initialLive, {
      type: 'snapshot',
      snapshot: snap({ topics: [topic('constructor')], messages: [msg(1, 'constructor')] }),
    });
    expect(ofTopic(s, 'constructor')).toHaveLength(1);
    const next = reduceLive(s, { type: 'messages', messages: [msg(2, 'constructor')] });
    expect(seqs(ofTopic(next, 'constructor'))).toEqual([1, 2]);
    const cleared = reduceLive(next, { type: 'clear', scope: { kind: 'topic', topicId: 'constructor' } });
    expect(cleared.watermarks[scopeKey({ kind: 'topic', topicId: 'constructor' })]).toBe(2);
  });

  test('the reachable flag goes off on error and on again with the next snapshot', () => {
    const s = snapshot([msg(1)]);
    expect(s.reachable).toBe(true);
    const down = reduceLive(s, { type: 'unreachable' });
    expect(down.reachable).toBe(false);
    // Last known data stays visible while the stream retries.
    expect(ofTopic(down, 'a')).toHaveLength(1);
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
    expect(next.all).toBe(s.all);
    expect(next.feeds).toBe(s.feeds);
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
    expect(next.all).toBe(s.all);
    expect(next.feeds).toBe(s.feeds);
    expect(next.topics).toBe(s.topics);
  });

  test('a snapshot carries the subscriptions, and a subscriptions event replaces only them', () => {
    const s = reduceLive(initialLive, {
      type: 'snapshot',
      snapshot: snap({ messages: [msg(1)], subscriptions: [sub('w', 'a')] }),
    });
    expect(s.subscriptions.map((x) => x.id)).toEqual(['w']);
    const next = reduceLive(s, { type: 'subscriptions', subscriptions: [sub('w', 'a'), sub('x', 'b')] });
    expect(next.subscriptions.map((x) => x.id)).toEqual(['w', 'x']);
    expect(next.all).toBe(s.all);
    expect(next.feeds).toBe(s.feeds);
    expect(next.topics).toBe(s.topics);
  });

  test('clear stores the newest seq of the scope, leaves the others alone and is a no-op when nothing is new', () => {
    const s = snapshot([msg(1), msg(2, 'b'), msg(3)]);
    const a = reduceLive(s, { type: 'clear', scope: { kind: 'topic', topicId: 'a' } });
    expect(a.watermarks).toEqual({ 'topic:a': 3 });
    expect(reduceLive(a, { type: 'clear', scope: { kind: 'topic', topicId: 'a' } })).toBe(a);
    const all = reduceLive(a, { type: 'clear', scope: { kind: 'all' } });
    expect(all.watermarks).toEqual({ 'topic:a': 3, all: 3 });
  });
});

type Hand = { frames: (() => void)[]; timers: { cb: () => void; ms: number }[]; hidden: boolean };
function handScheduler(): { hand: Hand; scheduler: Scheduler } {
  const hand: Hand = { frames: [], timers: [], hidden: false };
  const scheduler: Scheduler = {
    frame: (cb) => hand.frames.push(cb) - 1,
    cancelFrame: (h) => {
      hand.frames[h as number] = () => {};
    },
    timer: (cb, ms) => hand.timers.push({ cb, ms }) - 1,
    cancelTimer: (h) => {
      (hand.timers[h as number] as { cb: () => void }).cb = () => {};
    },
    hidden: () => hand.hidden,
  };
  return { hand, scheduler };
}

describe('createFlusher', () => {
  test('many batches in one frame give one store update', () => {
    const { hand, scheduler } = handScheduler();
    const apply = vi.fn();
    const flusher = createFlusher(apply, scheduler);
    for (let i = 0; i < 50; i++) flusher.push([msg(i * 2 + 1), msg(i * 2 + 2)]);
    expect(apply).not.toHaveBeenCalled();
    expect(hand.frames).toHaveLength(1);
    hand.frames[0]?.();
    expect(apply).toHaveBeenCalledTimes(1);
    expect(apply.mock.calls[0]?.[0]).toHaveLength(100);
    // The next batch needs a new frame.
    flusher.push([msg(101)]);
    expect(hand.frames).toHaveLength(2);
  });

  test('a hidden document flushes by timer, and a pending frame is switched over', () => {
    const { hand, scheduler } = handScheduler();
    const apply = vi.fn();
    const flusher = createFlusher(apply, scheduler);
    hand.hidden = true;
    flusher.push([msg(1)]);
    expect(hand.frames).toHaveLength(0);
    expect(hand.timers).toHaveLength(1);
    expect(hand.timers[0]?.ms).toBe(HIDDEN_FLUSH_MS);
    hand.timers[0]?.cb();
    expect(apply).toHaveBeenCalledTimes(1);

    // Visible first, hidden before the frame fires.
    hand.hidden = false;
    flusher.push([msg(2)]);
    expect(hand.frames).toHaveLength(1);
    hand.hidden = true;
    flusher.visibilityChanged();
    hand.frames[0]?.();
    expect(apply).toHaveBeenCalledTimes(1);
    expect(hand.timers).toHaveLength(2);
    hand.timers[1]?.cb();
    expect(apply).toHaveBeenCalledTimes(2);
    expect(apply.mock.calls[1]?.[0]).toEqual([msg(2)]);
  });

  test('flush applies what is queued at once and leaves nothing for the scheduled call', () => {
    const { hand, scheduler } = handScheduler();
    const apply = vi.fn();
    const flusher = createFlusher(apply, scheduler);
    flusher.push([msg(1)]);
    flusher.flush();
    expect(apply).toHaveBeenCalledTimes(1);
    hand.frames[0]?.();
    expect(apply).toHaveBeenCalledTimes(1);
    flusher.flush();
    expect(apply).toHaveBeenCalledTimes(1);
  });
});
