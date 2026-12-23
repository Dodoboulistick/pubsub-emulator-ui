import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { startApp } from '../server/app.ts';
import type { LiveEvents, MessageDto, Snapshot, StatsDto } from '../shared/types.ts';
import { advanceView, type FeedFilter, openView } from '../web/feed/feed-view.ts';
import { initialLive, MAX_ALL, MAX_PER_TOPIC, reduceLive, useLive } from '../web/live.ts';
import { openEvents, startTarget, type Target, waitFor } from './helpers.ts';

describe('load, server side', () => {
  let target: Target;
  let app: Awaited<ReturnType<typeof startApp>>;

  beforeAll(async () => {
    target = await startTarget();
  });
  afterAll(async () => {
    await app?.stop();
    await target.stop();
  });

  test('about 1,000 messages per second for 3 s over 5 topics all arrive, and stats.observed counts them', async () => {
    const topics = ['t0', 't1', 't2', 't3', 't4'].map((id) => target.admin.topic(id));
    for (const t of topics) await t.create();
    app = await startApp({
      emulatorHost: target.host,
      projectId: target.projectId,
      port: 0,
      maxMessages: 1000,
      maxBytes: 16 * 1024 * 1024,
    });
    const feed = await openEvents(`${app.url}/api/events`);
    try {
      await waitFor(
        () => {
          const snap = feed.events.find((e) => e.event === 'snapshot');
          const last = [...feed.events].reverse().find((e) => e.event === 'topics' || e.event === 'snapshot');
          const list =
            last?.event === 'snapshot'
              ? (last.data as Snapshot).topics
              : (last?.data as LiveEvents['topics'] | undefined);
          return snap && list?.filter((t) => t.observingSince !== null).length === 5;
        },
        8000,
        'five topics to be observed',
      );

      const TICK_MS = 50;
      const PER_TICK = 50;
      const TICKS = 60;
      let published = 0;
      const pending: Promise<unknown>[] = [];
      await new Promise<void>((resolve) => {
        let tick = 0;
        const timer = setInterval(() => {
          for (let i = 0; i < PER_TICK; i++) {
            const topic = topics[(tick * PER_TICK + i) % topics.length] as (typeof topics)[number];
            pending.push(topic.publishMessage({ json: { n: published++ } }));
          }
          if (++tick === TICKS) {
            clearInterval(timer);
            resolve();
          }
        }, TICK_MS);
      });
      await Promise.all(pending);
      expect(published).toBe(3000);

      const seen = () => {
        const seqs = new Set<number>();
        for (const e of feed.events) {
          if (e.event === 'messages') for (const m of e.data as MessageDto[]) seqs.add(m.seq);
          if (e.event === 'snapshot') for (const m of (e.data as Snapshot).messages) seqs.add(m.seq);
        }
        return seqs;
      };
      await waitFor(() => seen().size >= 3000, 15_000, 'all 3000 messages on the stream');
      expect(seen().size).toBe(3000);

      const observed = await waitFor(
        () => {
          const last = [...feed.events].reverse().find((e) => e.event === 'stats');
          const stats = last?.data as StatsDto | undefined;
          return stats?.observed === 3000 ? stats.observed : undefined;
        },
        4000,
        'stats.observed to reach the number published',
      );
      expect(observed).toBe(published);
    } finally {
      feed.close();
    }
  }, 40_000);
});

describe('load, client side', () => {
  const topics = ['t0', 't1', 't2', 't3', 't4'];
  const snapshot: Snapshot = {
    startedAt: 'load',
    status: { state: 'connected', emulatorHost: 'h', projectId: 'p' },
    topics: topics.map((id) => ({ id, observingSince: null })),
    subscriptions: [],
    messages: [],
    stats: {
      at: '2026-12-22T10:00:00.000Z',
      subscriptionCount: 0,
      observed: 0,
      rate: 0,
      buckets: [],
      topics: [],
    },
  };
  const words = ['order', 'paid', 'failed', 'status', 'user', 'signup', 'email', 'audit'];

  test('10,000 messages in 600 flushes with an open view and an active query average under 4 ms per flush', () => {
    useLive.setState(initialLive, true);
    useLive.setState((s) => reduceLive(s, { type: 'snapshot', snapshot }));
    const filter: FeedFilter = { query: '"status":2', topics: null };
    let all = openView(useLive.getState().all.buffer, filter, 0);
    let one = openView(
      useLive.getState().feeds.get('t0')?.buffer ?? useLive.getState().all.buffer,
      filter,
      0,
    );

    const TOTAL = 10_000;
    const FLUSHES = 600;
    // Built before the clock starts: the cost measured is the store and the views.
    const batches: MessageDto[][] = [];
    let seq = 0;
    for (let f = 0; f < FLUSHES; f++) {
      const size = Math.floor(((f + 1) * TOTAL) / FLUSHES) - Math.floor((f * TOTAL) / FLUSHES);
      const batch: MessageDto[] = [];
      for (let i = 0; i < size; i++) {
        seq++;
        batch.push({
          seq,
          topicId: topics[seq % topics.length] as string,
          messageId: `m${seq}`,
          publishTime: '2026-12-22T10:00:00.000Z',
          receivedAt: '2026-12-22T10:00:00.000Z',
          orderingKey: '',
          attributes: { source: 'load' },
          preview: JSON.stringify({ id: seq, word: words[seq % words.length], status: seq % 3 }),
          encoding: 'utf8',
          size: 40,
          truncated: false,
          retained: true,
        });
      }
      batches.push(batch);
    }

    const started = performance.now();
    for (const messages of batches) {
      useLive.setState((s) => reduceLive(s, { type: 'messages', messages }));
      const state = useLive.getState();
      all = advanceView(all, state.all.buffer, filter, false);
      const t0 = state.feeds.get('t0');
      if (t0) one = advanceView(one, t0.buffer, filter, false);
    }
    const perFlush = (performance.now() - started) / FLUSHES;

    const state = useLive.getState();
    expect(seq).toBe(TOTAL);
    expect(state.all.buffer.size).toBe(MAX_ALL);
    for (const id of topics) expect(state.feeds.get(id)?.buffer.size).toBe(MAX_PER_TOPIC);
    expect(all.rows.length).toBeGreaterThan(0);
    expect(all.rows.length).toBeLessThanOrEqual(MAX_ALL);
    expect(all.lastSeq).toBe(TOTAL);
    expect(perFlush).toBeLessThan(4);
    useLive.setState(initialLive, true);
  });
});
