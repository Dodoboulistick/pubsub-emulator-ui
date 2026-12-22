import type { Message } from '@google-cloud/pubsub';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { startApp } from '../server/app.ts';
import type { MessageDto, StatsDto } from '../shared/types.ts';
import { openEvents, startTarget, type Target, waitFor } from './helpers.ts';

let target: Target;
let app: Awaited<ReturnType<typeof startApp>>;

beforeAll(async () => {
  target = await startTarget();
});

afterAll(async () => {
  await app?.stop();
  await target.stop();
});

test('a published message reaches the browser feed and the user subscription', async () => {
  const topic = target.admin.topic('orders');
  await topic.create();
  const [userSub] = await topic.createSubscription('orders-worker');
  const received: Message[] = [];
  userSub.on('message', (m) => {
    received.push(m);
    m.ack();
  });

  app = await startApp({
    emulatorHost: target.host,
    projectId: target.projectId,
    port: 0,
    maxMessages: 1000,
    maxBytes: 16 * 1024 * 1024,
  });

  const feed = await openEvents(`${app.url}/api/events`);
  try {
    // The tap exists once the topic is listed with an observingSince timestamp.
    await waitFor(
      () => {
        const t = [...feed.events].reverse().find((e) => e.event === 'topics' || e.event === 'snapshot');
        const topics =
          t?.event === 'topics'
            ? (t.data as { id: string; observingSince: string | null }[])
            : (t?.data as { topics: { id: string; observingSince: string | null }[] } | undefined)?.topics;
        return topics?.some((x) => x.id === 'orders' && x.observingSince !== null);
      },
      5000,
      'the orders topic to be observed',
    );

    const publishedAt = Date.now();
    const id = await topic.publishMessage({ json: { hello: 'world' }, attributes: { source: 'test' } });

    const msg = await waitFor(
      () => {
        for (const e of feed.events) {
          if (e.event !== 'messages') continue;
          const hit = (e.data as MessageDto[]).find((m) => m.messageId === id);
          if (hit) return hit;
        }
      },
      2000,
      'the message on /api/events',
    );
    expect(Date.now() - publishedAt).toBeLessThan(2000);
    expect(msg.topicId).toBe('orders');
    expect(JSON.parse(msg.preview)).toEqual({ hello: 'world' });
    expect(msg.attributes).toEqual({ source: 'test' });
    expect(msg.encoding).toBe('utf8');

    await waitFor(
      () => received.find((m) => m.id === id),
      2000,
      'the user subscription to receive the message',
    );
  } finally {
    feed.close();
    await userSub.close();
  }
});

test('a published message raises the stats counters, and the tap is not counted as a subscription', async () => {
  const topic = target.admin.topic('orders');
  const feed = await openEvents(`${app.url}/api/events`);
  try {
    const first = await waitFor(() => feed.events.find((e) => e.event === 'snapshot'), 2000, 'the snapshot');
    const baseline = (first.data as { stats: StatsDto }).stats.observed;
    await topic.publishMessage({ json: { stats: true } });

    const stats = await waitFor(
      () => {
        for (const e of [...feed.events].reverse()) {
          if (e.event !== 'stats') continue;
          const s = e.data as StatsDto;
          if (s.observed > baseline) return s;
        }
      },
      4000,
      'a stats event that counts the message',
    );
    expect(stats.observed).toBe(baseline + 1);
    expect(stats.topics.find((t) => t.id === 'orders')?.total).toBe(baseline + 1);
    // orders-worker counts, the app's own tap does not.
    expect(stats.subscriptionCount).toBe(1);
    expect(stats.buckets).toHaveLength(60);
  } finally {
    feed.close();
  }
});

test('the built page is served by the same process', async () => {
  const res = await fetch(`${app.url}/`);
  expect(res.status).toBe(200);
  expect(await res.text()).toContain('<div id="root">');
});
