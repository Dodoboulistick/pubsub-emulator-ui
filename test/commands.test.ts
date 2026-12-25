// The routes that change something, against the emulator through real gRPC.
import { request as httpRequest } from 'node:http';
import type { Message } from '@google-cloud/pubsub';
import { PubSub } from '@google-cloud/pubsub';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { startApp } from '../server/app.ts';
import type { MessageDto, PublishedDto, Snapshot, TopicDto } from '../shared/types.ts';
import { emptyDraft, toPublishRequest } from '../web/lib/publish-draft.ts';
import { startFakeEmulator } from './fake-emulator.ts';
import { openEvents, startTarget, type Target, waitFor } from './helpers.ts';

type Events = Awaited<ReturnType<typeof openEvents>>;
type Reply = { status: number; body: string };

const appConfig = (emulatorHost: string, projectId: string) => ({
  emulatorHost,
  projectId,
  port: 0,
  maxMessages: 1000,
  maxBytes: 32 * 1024 * 1024,
});

const base64 = (text: string) => Buffer.from(text).toString('base64');

const seenOn = (feed: Events) =>
  feed.events.filter((e) => e.event === 'messages').flatMap((e) => e.data as MessageDto[]);

const observedOn = (feed: Events, id: string) => {
  const last = [...feed.events].reverse().find((e) => e.event === 'topics' || e.event === 'snapshot');
  const topics =
    last?.event === 'snapshot' ? (last.data as Snapshot).topics : (last?.data as TopicDto[] | undefined);
  return topics?.some((t) => t.id === id && t.observingSince !== null);
};

/** node:http rather than fetch: fetch cannot send a foreign Origin. */
function post(url: string, body: string, headers: Record<string, string> = {}): Promise<Reply> {
  const u = new URL(url);
  return new Promise((resolve, reject) => {
    const req = httpRequest(
      {
        hostname: u.hostname,
        port: u.port,
        path: u.pathname,
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'content-length': String(Buffer.byteLength(body)),
          ...headers,
        },
      },
      (res) => {
        let text = '';
        res.setEncoding('utf8');
        res.on('data', (d) => {
          text += d;
        });
        res.on('end', () => resolve({ status: res.statusCode ?? 0, body: text }));
      },
    );
    req.on('error', reject);
    req.end(body);
  });
}

/** An app subscription that keeps what it receives. */
async function appSubscription(target: Target, topicId: string, name: string, ordering = false) {
  const [subscription] = await target.admin
    .topic(topicId)
    .createSubscription(name, { enableMessageOrdering: ordering });
  const received: Message[] = [];
  subscription.on('message', (m) => {
    received.push(m);
    m.ack();
  });
  return { received, close: () => subscription.close() };
}

describe('POST /api/topics/:topicId/messages', () => {
  let target: Target;
  let app: Awaited<ReturnType<typeof startApp>>;
  let feed: Events;

  const publishUrl = (topicId: string) => `${app.url}/api/topics/${encodeURIComponent(topicId)}/messages`;
  const publish = (topicId: string, body: unknown, headers?: Record<string, string>) =>
    post(publishUrl(topicId), JSON.stringify(body), headers);
  const observed = (topicId: string) =>
    waitFor(() => observedOn(feed, topicId), 5000, `${topicId} to be observed`);

  beforeAll(async () => {
    target = await startTarget();
    app = await startApp(appConfig(target.host, target.projectId));
    feed = await openEvents(`${app.url}/api/events`);
  });

  afterAll(async () => {
    feed?.close();
    await app?.stop();
    await target.stop();
  });

  test('a published message arrives in the feed and at the app subscription, byte for byte', async () => {
    await target.admin.topic('orders').create();
    const sub = await appSubscription(target, 'orders', 'orders-worker', true);
    try {
      await observed('orders');
      const data = Buffer.from('h\u00e9llo\r\n{"not": json');
      const res = await publish('orders', {
        data: data.toString('base64'),
        attributes: { source: 'ui', empty: '' },
        orderingKey: 'user-7',
      });
      expect(res.status, res.body).toBe(200);
      const reply = JSON.parse(res.body) as PublishedDto;
      expect(reply.topicId).toBe('orders');
      expect(reply.messageId).not.toBe('');

      const live = await waitFor(
        () => seenOn(feed).find((m) => m.messageId === reply.messageId),
        3000,
        'the message on /api/events',
      );
      expect(live.topicId).toBe('orders');
      expect(live.attributes).toEqual({ source: 'ui', empty: '' });
      expect(live.orderingKey).toBe('user-7');
      const detail = await (await fetch(`${app.url}/api/messages/${live.seq}`)).json();
      expect(Buffer.from((detail as { data: string }).data, 'base64').equals(data)).toBe(true);

      const got = await waitFor(
        () => sub.received.find((m) => m.id === reply.messageId),
        3000,
        'the app subscription to receive it',
      );
      expect(got.data.equals(data)).toBe(true);
      expect(got.attributes).toEqual({ source: 'ui', empty: '' });
      expect(got.orderingKey).toBe('user-7');
      expect(sub.received).toHaveLength(1);
    } finally {
      await sub.close();
    }
  });

  test('the bytes of a Base64 draft reach the app subscription as they are', async () => {
    await target.admin.topic('binary').create();
    const sub = await appSubscription(target, 'binary', 'binary-worker');
    try {
      const data = Buffer.from([0xff, 0x00, 0x0d, 0x0a]);
      const request = toPublishRequest({
        ...emptyDraft(),
        topicId: 'binary',
        mode: 'base64',
        payload: data.toString('base64'),
      });
      const res = await publish('binary', request);
      expect(res.status, res.body).toBe(200);
      const got = await waitFor(() => sub.received[0], 3000, 'the message');
      expect(Array.from(got.data)).toEqual([0xff, 0x00, 0x0d, 0x0a]);
    } finally {
      await sub.close();
    }
  });

  test('a foreign Origin gets 403 and a text/plain body 415, and nothing is published', async () => {
    await target.admin.topic('guarded').create();
    const sub = await appSubscription(target, 'guarded', 'guarded-worker');
    try {
      const body = { data: base64('forged'), attributes: {}, orderingKey: '' };
      expect((await publish('guarded', body, { origin: 'http://evil.example' })).status).toBe(403);
      expect((await publish('guarded', body, { 'content-type': 'text/plain' })).status).toBe(415);

      // What the admin publishes now comes after anything the two requests could have published.
      const sentinel = await target.admin.topic('guarded').publishMessage({ data: Buffer.from('sentinel') });
      await waitFor(() => sub.received.some((m) => m.id === sentinel), 3000, 'the sentinel');
      expect(sub.received.map((m) => String(m.data))).toEqual(['sentinel']);
    } finally {
      await sub.close();
    }
  });

  test('a request the server cannot publish is 400 with its reason', async () => {
    await target.admin.topic('checked').create();
    const ok = { data: base64('x'), attributes: {}, orderingKey: '' };
    const cases: [unknown, string][] = [
      [{ ...ok, data: '%%%' }, 'data must be valid Base64.'],
      [{ ...ok, data: 'QQ' }, 'data must be valid Base64.'],
      [{ ...ok, data: 7 }, 'data must be valid Base64.'],
      [null, 'data must be valid Base64.'],
      [{ ...ok, attributes: { n: 1 } }, 'attributes must be an object with text values.'],
      [{ ...ok, attributes: ['a'] }, 'attributes must be an object with text values.'],
      [{ ...ok, attributes: { '': 'x' } }, 'attributes must be an object with text values.'],
      [{ ...ok, orderingKey: 5 }, 'orderingKey must be text.'],
      [{ ...ok, data: '' }, 'Add a payload or at least one attribute.'],
    ];
    for (const [body, reason] of cases) {
      const res = await publish('checked', body);
      expect(res.status, JSON.stringify(body)).toBe(400);
      expect(res.body).toBe(reason);
    }
    const broken = await post(publishUrl('checked'), '{"data":');
    expect(broken).toEqual({ status: 400, body: 'The request body is not valid JSON.' });
  });

  test('attributes without a payload are published, and __proto__ is an ordinary key', async () => {
    await target.admin.topic('bare').create();
    const sub = await appSubscription(target, 'bare', 'bare-worker');
    try {
      const res = await post(
        publishUrl('bare'),
        '{"data":"","attributes":{"__proto__":"kept","only":"this"}}',
      );
      expect(res.status, res.body).toBe(200);
      const got = await waitFor(() => sub.received[0], 3000, 'the message');
      expect(got.data.length).toBe(0);
      expect(Object.entries(got.attributes).sort()).toEqual([
        ['__proto__', 'kept'],
        ['only', 'this'],
      ]);
    } finally {
      await sub.close();
    }
  });

  test('a body over 16 MiB is 413', async () => {
    const body = JSON.stringify({ data: 'A'.repeat(16 * 1024 * 1024), attributes: {} });
    // fetch here: it reads a reply that arrives while the body is still being sent.
    const res = await fetch(publishUrl('orders'), {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body,
    });
    expect(res.status).toBe(413);
    expect(await res.text()).toBe('The message is too large. Pub/Sub accepts at most 10 MB.');
  });

  test('a topic ID with an encoded slash is 400, so no other project can be reached', async () => {
    const res = await publish('projects/other/topics/orders', {
      data: base64('x'),
      attributes: {},
    });
    expect(res).toEqual({ status: 400, body: 'Not a valid name.' });
    expect((await publish('x'.repeat(256), { data: base64('x'), attributes: {} })).status).toBe(400);
  });

  test('a failed ordered publish does not block its ordering key', async () => {
    const body = { data: base64('later'), attributes: {}, orderingKey: 'k' };
    const missing = await publish('late', body);
    expect(missing).toEqual({ status: 404, body: 'late no longer exists on the emulator.' });

    await target.admin.topic('late').create();
    const res = await publish('late', body);
    expect(res.status, res.body).toBe(200);
  });
});

// Stopping the emulator is only possible with the in-process fake.
describe.skipIf(process.env.E2E_EMULATOR_HOST)('publishing with the emulator stopped', () => {
  test('answers 503 in under 6 seconds', async () => {
    const fake = await startFakeEmulator();
    const admin = new PubSub({ projectId: 'stopped', apiEndpoint: fake.host });
    const app = await startApp(appConfig(fake.host, 'stopped'));
    try {
      await admin.topic('orders').create();
      const url = `${app.url}/api/topics/orders/messages`;
      const body = JSON.stringify({ data: base64('x'), attributes: {} });
      expect((await post(url, body)).status).toBe(200);

      await fake.stop();
      const startedAt = Date.now();
      const res = await post(url, body);
      expect(res).toEqual({ status: 503, body: 'The emulator did not answer.' });
      expect(Date.now() - startedAt).toBeLessThan(6000);
    } finally {
      await app.stop();
      await admin.close();
      await fake.stop();
    }
  });
});
