import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { startApp } from '../server/app.ts';
import { createGateway, isTap, TAP_PREFIX, tapName } from '../server/gateway.ts';
import type { ConnectionStatus, MessageDto, TopicDto } from '../shared/types.ts';
import { startFakeEmulator } from './fake-emulator.ts';
import { openEvents, startTarget, type Target, waitFor } from './helpers.ts';

const LIMITS = { maxMessages: 1000, maxBytes: 16 * 1024 * 1024 };
const realEmulator = Boolean(process.env.E2E_EMULATOR_HOST);

type Running = Awaited<ReturnType<typeof startApp>>;

async function api(app: Running): Promise<{ status: ConnectionStatus; topics: TopicDto[] }> {
  const res = await fetch(`${app.url}/api/topics`);
  return (await res.json()) as { status: ConnectionStatus; topics: TopicDto[] };
}

function observedSince(app: Running, topicId: string): () => Promise<string | null> {
  return async () => (await api(app)).topics.find((t) => t.id === topicId)?.observingSince ?? null;
}

async function untilAsync<T>(probe: () => Promise<T | undefined | false | null>, ms: number, what: string) {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    const v = await probe();
    if (v) return v;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error(`Timed out after ${ms} ms waiting for ${what}`);
}

async function tapIds(target: Pick<Target, 'admin'>): Promise<string[]> {
  const [subs] = await target.admin.getSubscriptions();
  return subs.map((s) => s.name.slice(s.name.lastIndexOf('/') + 1)).filter((n) => n.startsWith(TAP_PREFIX));
}

function messagesFor(feed: Awaited<ReturnType<typeof openEvents>>, messageId?: string): MessageDto[] {
  const out: MessageDto[] = [];
  for (const e of feed.events) {
    if (e.event === 'messages') out.push(...(e.data as MessageDto[]));
    if (e.event === 'snapshot') out.push(...(e.data as { messages: MessageDto[] }).messages);
  }
  return messageId ? out.filter((m) => m.messageId === messageId) : out;
}

describe('topics that come and go', () => {
  let target: Target;
  let app: Running;
  let feed: Awaited<ReturnType<typeof openEvents>>;

  beforeEach(async () => {
    target = await startTarget();
    app = await startApp({ emulatorHost: target.host, projectId: target.projectId, port: 0, ...LIMITS });
    feed = await openEvents(`${app.url}/api/events`);
  });

  afterEach(async () => {
    feed.close();
    await app.stop();
    await target.stop();
  });

  test('a topic created after startup is listed and its messages arrive', async () => {
    const topic = target.admin.topic('late-topic');
    await topic.create();
    const since = await untilAsync(observedSince(app, 'late-topic'), 5000, 'late-topic to be observed');
    expect(Date.parse(since)).not.toBeNaN();

    const id = await topic.publishMessage({ json: { n: 1 } });
    const msg = await waitFor(() => messagesFor(feed, id)[0], 3000, 'the message');
    expect(msg.topicId).toBe('late-topic');
  });

  test('a deleted topic leaves the list and no tap for it remains', async () => {
    const topic = target.admin.topic('short-lived');
    await topic.create();
    await untilAsync(observedSince(app, 'short-lived'), 5000, 'short-lived to be observed');
    expect(await tapIds(target)).toContain(`${TAP_PREFIX}short-lived`);

    await topic.delete();

    await untilAsync(
      async () => !(await api(app)).topics.some((t) => t.id === 'short-lived'),
      5000,
      'short-lived to leave the list',
    );
    await untilAsync(async () => (await tapIds(target)).length === 0, 5000, 'the tap to be deleted');
  });

  test('a topic deleted and recreated right away keeps feeding messages', async () => {
    const topic = target.admin.topic('flaky');
    await topic.create();
    const first = await untilAsync(observedSince(app, 'flaky'), 5000, 'flaky to be observed');

    await topic.delete();
    await target.admin.topic('flaky').create();

    const second = await untilAsync(
      async () => {
        const s = await observedSince(app, 'flaky')();
        return s && s > first ? s : null;
      },
      5000,
      'flaky to be observed again with a later observingSince',
    );
    expect(second > first).toBe(true);

    const id = await target.admin.topic('flaky').publishMessage({ json: { again: true } });
    await waitFor(() => messagesFor(feed, id)[0], 3000, 'a message after the recreation');
  });
});

describe.skipIf(realEmulator)('an emulator that comes and goes (fake only)', () => {
  test('the app started before the emulator waits, then connects and delivers', async () => {
    // Reserve a port, free it, then start the app against the empty address.
    const probe = await startFakeEmulator();
    const port = probe.port;
    await probe.stop();

    const app = await startApp({ emulatorHost: `127.0.0.1:${port}`, projectId: 'p1', port: 0, ...LIMITS });
    let fake: Awaited<ReturnType<typeof startFakeEmulator>> | undefined;
    let admin: Target['admin'] | undefined;
    const feed = await openEvents(`${app.url}/api/events`);
    try {
      await untilAsync(async () => (await api(app)).status.state === 'waiting', 3000, 'waiting state');

      fake = await startFakeEmulator(port);
      const { PubSub } = await import('@google-cloud/pubsub');
      admin = new PubSub({ projectId: 'p1', apiEndpoint: `127.0.0.1:${port}` });
      await admin.createTopic('orders');

      await untilAsync(
        async () => (await api(app)).status.state === 'connected' && (await observedSince(app, 'orders')()),
        5000,
        'connected and observing',
      );
      const id = await admin.topic('orders').publishMessage({ json: { hi: 1 } });
      await waitFor(() => messagesFor(feed, id)[0], 3000, 'the message after connecting');
    } finally {
      feed.close();
      await app.stop();
      await admin?.close();
      await fake?.stop();
    }
  });

  test('after the emulator restarts empty, a recreated topic delivers a repeated messageId', async () => {
    const { PubSub } = await import('@google-cloud/pubsub');
    let fake = await startFakeEmulator();
    const port = fake.port;
    const host = `127.0.0.1:${port}`;
    let admin = new PubSub({ projectId: 'p2', apiEndpoint: host });
    const app = await startApp({ emulatorHost: host, projectId: 'p2', port: 0, ...LIMITS });
    const feed = await openEvents(`${app.url}/api/events`);
    try {
      await admin.createTopic('orders');
      await untilAsync(observedSince(app, 'orders'), 5000, 'orders to be observed');
      const firstId = await admin.topic('orders').publishMessage({ json: { n: 1 } });
      await waitFor(() => messagesFor(feed, firstId)[0], 3000, 'the first message');
      const before = messagesFor(feed, firstId).length;

      await admin.close();
      await fake.stop();
      await untilAsync(
        async () => (await api(app)).status.state === 'waiting',
        5000,
        'waiting after the stop',
      );
      // History stays visible while waiting.
      expect((await api(app)).topics.some((t) => t.id === 'orders')).toBe(true);

      fake = await startFakeEmulator(port);
      admin = new PubSub({ projectId: 'p2', apiEndpoint: host });
      await admin.createTopic('orders');
      await untilAsync(
        async () => (await api(app)).status.state === 'connected' && (await observedSince(app, 'orders')()),
        8000,
        'connected again',
      );

      const secondId = await admin.topic('orders').publishMessage({ json: { n: 2 } });
      expect(secondId).toBe(firstId);
      await waitFor(() => messagesFor(feed, secondId).length > before, 4000, 'the repeated messageId');
    } finally {
      feed.close();
      await app.stop();
      await admin.close();
      await fake.stop();
    }
  });
});

describe('listing taps', () => {
  test('listSubscriptions follows every page, keeps user subscriptions and maps a deleted topic to null', async () => {
    const target = await startTarget();
    const gateway = createGateway({ projectId: target.projectId, emulatorHost: target.host });
    try {
      const ids = Array.from({ length: 130 }, (_, i) => `t${String(i).padStart(3, '0')}`);
      for (const id of ids) await target.admin.createTopic(id);
      await Promise.all(ids.map((id) => gateway.createTap(id)));
      await target.admin.createTopic('user-topic');
      await target.admin.topic('user-topic').createSubscription('user-sub');

      await target.admin.topic('t000').delete();
      const listed = await gateway.listSubscriptions();
      const taps = listed.filter((s) => isTap(s.id));

      expect(listed).toHaveLength(131);
      expect(taps).toHaveLength(130);
      expect(taps.find((t) => t.id === tapName('t000'))?.topicId).toBeNull();
      expect(taps.find((t) => t.id === tapName('t129'))?.topicId).toBe('t129');
      expect(listed.find((t) => t.id === 'user-sub')?.topicId).toBe('user-topic');
    } finally {
      await Promise.all(
        (await gateway.listSubscriptions())
          .filter((t) => isTap(t.id))
          .map((t) => gateway.deleteTap(t.id).catch(() => {})),
      );
      await gateway.close();
      await target.stop();
    }
  });

  test('listSubscriptions maps push, a foreign dead-letter topic, retain and expiration to the DTO', async () => {
    const target = await startTarget();
    const gateway = createGateway({ projectId: target.projectId, emulatorHost: target.host });
    try {
      await target.admin.createTopic('events');
      await target.admin.topic('events').createSubscription('events-push', {
        pushEndpoint: 'http://localhost:9999/hook',
        retainAckedMessages: true,
        expirationPolicy: { ttl: { seconds: 86_400 * 31 } },
        deadLetterPolicy: { deadLetterTopic: 'projects/elsewhere/topics/dead', maxDeliveryAttempts: 5 },
      });

      const listed = await gateway.listSubscriptions();
      expect(listed.find((s) => s.id === 'events-push')).toEqual({
        id: 'events-push',
        topicId: 'events',
        pushEndpoint: 'http://localhost:9999/hook',
        ackDeadlineSeconds: 10,
        ordering: false,
        filter: null,
        deadLetterTopic: 'projects/elsewhere/topics/dead',
        maxDeliveryAttempts: 5,
        retryMinSeconds: null,
        retryMaxSeconds: null,
        retainAcked: true,
        expirationSeconds: 86_400 * 31,
      });
    } finally {
      await gateway.close();
      await target.stop();
    }
  });
});
