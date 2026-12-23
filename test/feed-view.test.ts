import { defaultParseSearch, defaultStringifySearch } from '@tanstack/react-router';
import { beforeEach, describe, expect, test } from 'vitest';
import type { MessageDto } from '../shared/types.ts';
import {
  advanceView,
  type FeedFilter,
  matches,
  NO_FILTER,
  openView,
  refilterView,
} from '../web/feed/feed-view.ts';
import { parseFeedSearch, topicsOf } from '../web/feed/search.ts';
import { MessageBuffer } from '../web/lib/message-buffer.ts';
import { clearFeed, initialLive, reduceLive, useLive } from '../web/live.ts';

const msg = (seq: number, over: Partial<MessageDto> = {}): MessageDto => ({
  seq,
  topicId: 'a',
  messageId: `id-${seq}`,
  publishTime: '2026-12-22T10:00:00.000Z',
  receivedAt: '2026-12-22T10:00:00.000Z',
  orderingKey: '',
  attributes: {},
  preview: `payload ${seq}`,
  encoding: 'utf8',
  size: 9,
  truncated: false,
  retained: true,
  ...over,
});

const seqs = (list: readonly MessageDto[]) => list.map((m) => m.seq);
const query = (q: string, topics: string[] | null = null): FeedFilter => ({ query: q, topics });

describe('MessageBuffer', () => {
  test('appends ascending, ignores old seq and keeps the capacity', () => {
    const b = new MessageBuffer(3);
    expect(b.lastSeq).toBe(0);
    expect(b.append([msg(1), msg(2)])).toBe(2);
    expect(b.append([msg(2), msg(3), msg(4)])).toBe(2);
    expect(seqs(b.toArray())).toEqual([2, 3, 4]);
    expect(b.size).toBe(3);
    expect(b.lastSeq).toBe(4);
    expect(seqs(b.since(2))).toEqual([3, 4]);
    expect(seqs(b.since(99))).toEqual([]);
    expect(b.find(3)?.seq).toBe(3);
    expect(b.find(1)).toBeUndefined();
  });

  test('stays correct over many appends past the capacity', () => {
    const b = new MessageBuffer(50);
    for (let i = 1; i <= 1000; i++) b.append([msg(i)]);
    expect(b.size).toBe(50);
    expect(b.toArray()[0]?.seq).toBe(951);
    expect(seqs(b.since(990))).toEqual([991, 992, 993, 994, 995, 996, 997, 998, 999, 1000]);
    expect(b.find(960)?.seq).toBe(960);
    expect(b.find(900)).toBeUndefined();
  });

  test('merge is a union by seq, and keepTopics drops other topics but not lastSeq', () => {
    const b = new MessageBuffer(10);
    b.append([msg(1), msg(3, { topicId: 'b' })]);
    b.merge([msg(2), msg(3, { topicId: 'b' }), msg(5)]);
    expect(seqs(b.toArray())).toEqual([1, 2, 3, 5]);
    expect(b.lastSeq).toBe(5);
    expect(b.keepTopics(new Set(['a']))).toBe(true);
    expect(seqs(b.toArray())).toEqual([1, 2, 5]);
    expect(b.keepTopics(new Set(['a']))).toBe(false);
    b.keepTopics(new Set());
    expect(b.size).toBe(0);
    expect(b.lastSeq).toBe(5);
  });
});

describe('matches', () => {
  const m = msg(1, {
    messageId: 'AbC-123',
    orderingKey: 'User-7',
    attributes: { Source: 'Checkout', v: '2' },
    preview: '{"Order":42}',
  });

  test('is case-insensitive over preview, id, ordering key, attribute keys and values', () => {
    for (const q of ['order', 'ABC-1', 'user-7', 'source', 'CHECKOUT']) {
      expect(matches(m, query(q)), q).toBe(true);
    }
    expect(matches(m, query('nothing'))).toBe(false);
  });

  test('an empty query matches everything, and the topic filter combines with the query', () => {
    expect(matches(m, NO_FILTER)).toBe(true);
    expect(matches(m, query('', ['a']))).toBe(true);
    expect(matches(m, query('', ['b']))).toBe(false);
    expect(matches(m, query('order', ['a']))).toBe(true);
    expect(matches(m, query('order', ['b']))).toBe(false);
    expect(matches(m, query('zzz', ['a']))).toBe(false);
  });

  test('a field boundary is not a match', () => {
    expect(matches(msg(2, { preview: 'ab', messageId: 'cd' }), query('abcd'))).toBe(false);
  });
});

describe('views', () => {
  test('open reads everything after the watermark, filtered', () => {
    const b = new MessageBuffer(100);
    b.append([msg(1), msg(2, { preview: 'order' }), msg(3)]);
    const v = openView(b, query('order'), 1);
    expect(seqs(v.base)).toEqual([2, 3]);
    expect(seqs(v.rows)).toEqual([2]);
    expect(v.pending).toBe(0);
    expect(v.lastSeq).toBe(3);
  });

  test('a following view takes in only the new messages, matching ones as rows', () => {
    const b = new MessageBuffer(100);
    b.append([msg(1, { preview: 'order a' })]);
    const filter = query('order');
    let v = openView(b, filter, 0);
    b.append([msg(2), msg(3, { preview: 'order b' })]);
    v = advanceView(v, b, filter, false);
    expect(seqs(v.base)).toEqual([1, 2, 3]);
    expect(seqs(v.rows)).toEqual([1, 3]);
    const same = advanceView(v, b, filter, false);
    expect(same).toBe(v);
  });

  test('a view never outgrows the buffer capacity', () => {
    const b = new MessageBuffer(5);
    let v = openView(b, NO_FILTER, 0);
    for (let i = 1; i <= 20; i++) {
      b.append([msg(i)]);
      v = advanceView(v, b, NO_FILTER, false);
    }
    expect(seqs(v.rows)).toEqual([16, 17, 18, 19, 20]);
    expect(seqs(v.base)).toEqual([16, 17, 18, 19, 20]);
  });

  test('held: rows stay untouched, only matching arrivals raise pending, release shows everything', () => {
    const b = new MessageBuffer(100);
    b.append([msg(1, { preview: 'order' })]);
    const filter = query('order');
    const held0 = openView(b, filter, 0);
    b.append([msg(2), msg(3, { preview: 'order' }), msg(4, { preview: 'ORDER again' })]);
    const held1 = advanceView(held0, b, filter, true);
    expect(held1.rows).toBe(held0.rows);
    expect(held1.base).toBe(held0.base);
    expect(held1.pending).toBe(2);
    expect(held1.lastSeq).toBe(4);
    const released = openView(b, filter, 0);
    expect(seqs(released.rows)).toEqual([1, 3, 4]);
    expect(released.pending).toBe(0);
  });

  test('held rows stay complete even when the buffer has dropped them', () => {
    const b = new MessageBuffer(3);
    b.append([msg(1), msg(2), msg(3)]);
    let v = openView(b, NO_FILTER, 0);
    for (let i = 4; i <= 9; i++) {
      b.append([msg(i)]);
      v = advanceView(v, b, NO_FILTER, true);
    }
    expect(seqs(v.rows)).toEqual([1, 2, 3]);
    expect(v.pending).toBe(6);
  });

  test('changing the filter while held filters the frozen list, recounts pending and lets no new row in', () => {
    const b = new MessageBuffer(100);
    b.append([msg(1, { preview: 'alpha' }), msg(2, { preview: 'beta' })]);
    let v = openView(b, NO_FILTER, 0);
    b.append([msg(3, { preview: 'alpha 2' }), msg(4, { preview: 'beta 2' }), msg(5, { preview: 'beta 3' })]);
    v = advanceView(v, b, NO_FILTER, true);
    expect(v.pending).toBe(3);

    const alpha = query('alpha');
    v = refilterView(v, alpha, b);
    expect(seqs(v.rows)).toEqual([1]);
    expect(v.pending).toBe(1);

    const beta = query('beta');
    v = refilterView(v, beta, b);
    expect(seqs(v.rows)).toEqual([2]);
    expect(v.pending).toBe(2);
  });

  test('changing the filter of a following view refilters everything shown', () => {
    const b = new MessageBuffer(100);
    b.append([msg(1, { preview: 'alpha' }), msg(2, { preview: 'beta' })]);
    let v = openView(b, NO_FILTER, 0);
    v = refilterView(v, query('beta'), b);
    expect(seqs(v.rows)).toEqual([2]);
    expect(v.pending).toBe(0);
    b.append([msg(3, { preview: 'beta again' })]);
    v = advanceView(v, b, query('beta'), false);
    expect(seqs(v.rows)).toEqual([2, 3]);
  });

  test('a topic filter narrows an all-topics view', () => {
    const b = new MessageBuffer(100);
    b.append([msg(1), msg(2, { topicId: 'b' }), msg(3, { topicId: 'c' })]);
    const v = openView(b, query('', ['b', 'c']), 0);
    expect(seqs(v.rows)).toEqual([2, 3]);
    expect(v.base).toHaveLength(3);
  });

  test('a watermark at the newest seq empties the view, later messages appear', () => {
    const b = new MessageBuffer(100);
    b.append([msg(1), msg(2)]);
    let v = openView(b, NO_FILTER, b.lastSeq);
    expect(v.rows).toEqual([]);
    expect(v.base).toEqual([]);
    b.append([msg(3)]);
    v = advanceView(v, b, NO_FILTER, false);
    expect(seqs(v.rows)).toEqual([3]);
  });

  test('clear while paused stays paused with nothing pending', () => {
    const b = new MessageBuffer(100);
    b.append([msg(1)]);
    let v = openView(b, NO_FILTER, 0);
    b.append([msg(2), msg(3)]);
    v = advanceView(v, b, NO_FILTER, true);
    expect(v.pending).toBe(2);
    // Clear: the watermark becomes the buffer's newest seq and the held view is opened again.
    v = openView(b, NO_FILTER, b.lastSeq);
    expect(v.pending).toBe(0);
    expect(v.rows).toEqual([]);
    b.append([msg(4)]);
    v = advanceView(v, b, NO_FILTER, true);
    expect(v.pending).toBe(1);
    expect(v.rows).toEqual([]);
  });
});

describe('clearFeed', () => {
  beforeEach(() => useLive.setState(initialLive, true));

  test('hides the messages of one view, reports their count and leaves the other views alone', () => {
    const snapshot = {
      startedAt: 's',
      subscriptions: [],
      status: { state: 'connected' as const, emulatorHost: 'h', projectId: 'p' },
      topics: [
        { id: 'a', observingSince: null },
        { id: 'b', observingSince: null },
      ],
      messages: [msg(1), msg(2, { topicId: 'b' }), msg(3)],
      stats: {
        at: '2026-12-22T10:00:00.000Z',
        subscriptionCount: 0,
        observed: 0,
        rate: 0,
        buckets: [],
        topics: [],
      },
    };
    useLive.setState((s) => reduceLive(s, { type: 'snapshot', snapshot }));
    expect(clearFeed({ kind: 'topic', topicId: 'a' })).toBe(2);
    expect(useLive.getState().watermarks).toEqual({ 'topic:a': 3 });
    // Nothing new since: nothing to hide.
    expect(clearFeed({ kind: 'topic', topicId: 'a' })).toBe(0);
    expect(clearFeed({ kind: 'all' })).toBe(3);
    useLive.setState((s) =>
      reduceLive(s, { type: 'messages', messages: [msg(4), msg(5, { topicId: 'b' })] }),
    );
    expect(clearFeed({ kind: 'all' })).toBe(2);
    expect(clearFeed({ kind: 'topic', topicId: 'zzz' })).toBe(0);
  });
});

describe('feed search params', () => {
  const roundTrip = (search: Record<string, unknown>) =>
    parseFeedSearch(defaultParseSearch(defaultStringifySearch(search)));

  test('q, topics and m survive a round trip through the URL', () => {
    const search = { q: 'order paid', topics: 'orders.created,orders.paid', m: 42 };
    expect(roundTrip(search)).toEqual(search);
    expect(roundTrip({ q: 'a&b=c#d "quoted"' })).toEqual({ q: 'a&b=c#d "quoted"' });
  });

  test('q=123 stays the text 123, and so do other values the router would turn into numbers or booleans', () => {
    expect(parseFeedSearch(defaultParseSearch('?q=123'))).toEqual({ q: '123' });
    expect(parseFeedSearch(defaultParseSearch('?q=true'))).toEqual({ q: 'true' });
    expect(roundTrip({ q: '123' })).toEqual({ q: '123' });
    expect(parseFeedSearch(defaultParseSearch('?topics=7'))).toEqual({ topics: '7' });
  });

  test('an invalid m is ignored, a valid one is a positive integer', () => {
    for (const raw of ['abc', '0', '-1', '1.5', '', '[1]', '1234567890123456']) {
      expect(parseFeedSearch(defaultParseSearch(`?m=${raw}`)).m, raw).toBeUndefined();
    }
    expect(parseFeedSearch(defaultParseSearch('?m=7'))).toEqual({ m: 7 });
    expect(parseFeedSearch({ m: '12' })).toEqual({ m: 12 });
    expect(parseFeedSearch({ m: 123456789012345 })).toEqual({ m: 123456789012345 });
    expect(parseFeedSearch({ q: { evil: 1 }, topics: {}, m: {} })).toEqual({});
  });

  test('topics is a comma list and an empty one means no filter', () => {
    expect(topicsOf('orders.created,orders.paid')).toEqual(['orders.created', 'orders.paid']);
    expect(topicsOf(undefined)).toBeNull();
    expect(topicsOf(',')).toBeNull();
    expect(parseFeedSearch({ topics: ',' })).toEqual({});
    expect(parseFeedSearch({ q: '' })).toEqual({});
  });

  test('/feed?q=order&topics=orders.created starts with that query and topic selected', () => {
    const search = parseFeedSearch(defaultParseSearch('?q=order&topics=orders.created'));
    expect(search).toEqual({ q: 'order', topics: 'orders.created' });
    const filter: FeedFilter = { query: search.q ?? '', topics: topicsOf(search.topics) };
    expect(filter).toEqual({ query: 'order', topics: ['orders.created'] });
    expect(matches(msg(1, { topicId: 'orders.created', preview: 'an order' }), filter)).toBe(true);
    expect(matches(msg(2, { topicId: 'orders.paid', preview: 'an order' }), filter)).toBe(false);
  });
});
