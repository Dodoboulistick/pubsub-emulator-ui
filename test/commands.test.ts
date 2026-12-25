// The routes that change something, against the emulator through real gRPC.
import { request as httpRequest } from 'node:http';
import type { Message } from '@google-cloud/pubsub';
import { PubSub } from '@google-cloud/pubsub';
import { status } from '@grpc/grpc-js';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { startApp } from '../server/app.ts';
import { createHttpApp, type LiveSource } from '../server/http.ts';
import type { MessageDetailDto, MessageDto, PublishedDto, Snapshot, TopicDto } from '../shared/types.ts';
import { draftFromMessage, emptyDraft, toPublishRequest } from '../web/lib/publish-draft.ts';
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
function send(method: string, url: string, body = '', headers: Record<string, string> = {}): Promise<Reply> {
  const u = new URL(url);
  return new Promise((resolve, reject) => {
    const req = httpRequest(
      {
        hostname: u.hostname,
        port: u.port,
        path: u.pathname,
        method,
        headers: {
          // A DELETE has no body, so the page sends no content type with it.
          ...(method === 'POST' ? { 'content-type': 'application/json' } : {}),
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

const post = (url: string, body: string, headers?: Record<string, string>) =>
  send('POST', url, body, headers);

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

const GONE = 'This message is no longer in memory, so its original bytes cannot be replayed.';

/** What an app can tell two deliveries of the same message apart by, without the ID and the time. */
const sent = (m: Message) => ({
  data: m.data.toString('base64'),
  attributes: { ...m.attributes },
  orderingKey: m.orderingKey ?? '',
});

describe('POST /api/messages/:seq/replay', () => {
  let target: Target;
  let app: Awaited<ReturnType<typeof startApp>>;
  let feed: Events;

  const replay = (seq: number | string, body: unknown, headers?: Record<string, string>) =>
    post(`${app.url}/api/messages/${seq}/replay`, JSON.stringify(body), headers);
  const inFeed = (messageId: string) =>
    waitFor(() => seenOn(feed).find((m) => m.messageId === messageId), 3000, 'the message on /api/events');

  /** A topic with an app subscription, watched by the UI. */
  async function watched(topicId: string) {
    await target.admin.topic(topicId).create();
    const sub = await appSubscription(target, topicId, `${topicId}-worker`, true);
    await waitFor(() => observedOn(feed, topicId), 5000, `${topicId} to be observed`);
    return sub;
  }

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

  test('the app receives the same bytes, attributes and ordering key again, under a new ID', async () => {
    const sub = await watched('replayed');
    const producer = target.admin.topic('replayed', { messageOrdering: true });
    const cases: [string, Buffer, Record<string, string>, string][] = [
      ['binary', Buffer.from([0xff, 0x00, 0x0d, 0x0a]), { kind: 'binary' }, 'k1'],
      ['CRLF', Buffer.from('a\r\nb'), {}, 'k2'],
      ['byte order mark', Buffer.from('\ufeff{"a":1}'), { kind: 'bom' }, ''],
      ['plain text', Buffer.from('just text'), { source: 'app', empty: '', lines: 'a\nb' }, 'k3'],
      ['no payload', Buffer.alloc(0), { only: 'attributes' }, ''],
      ['longer than the preview', Buffer.alloc(30 * 1024, 'x'), {}, 'k4'],
    ];
    try {
      for (const [what, data, attributes, orderingKey] of cases) {
        const originalId = await producer.publishMessage({
          data,
          attributes,
          ...(orderingKey === '' ? {} : { orderingKey }),
        });
        const original = await inFeed(originalId);

        const res = await replay(original.seq, { messageId: originalId });
        expect(res.status, `${what}: ${res.body}`).toBe(200);
        const reply = JSON.parse(res.body) as PublishedDto;
        expect(reply.topicId).toBe('replayed');
        expect(reply.messageId).not.toBe(originalId);

        const copy = await waitFor(
          () => sub.received.find((m) => m.id === reply.messageId),
          3000,
          `the replay of ${what}`,
        );
        expect(sent(copy), what).toEqual({ data: data.toString('base64'), attributes, orderingKey });
        expect((await inFeed(reply.messageId)).topicId).toBe('replayed');
      }
      expect(sub.received).toHaveLength(cases.length * 2);
    } finally {
      await sub.close();
    }
  });

  test('a request that does not name a held message replays nothing', async () => {
    const sub = await watched('held');
    try {
      const originalId = await target.admin.topic('held').publishMessage({ data: Buffer.from('once') });
      const { seq } = await inFeed(originalId);
      const right = { messageId: originalId };

      expect(await replay(seq, { messageId: `${originalId}0` })).toEqual({ status: 404, body: GONE });
      expect(await replay(999_999, right)).toEqual({ status: 404, body: GONE });
      expect(await replay('abc', right)).toEqual({ status: 404, body: GONE });
      for (const body of [{}, { messageId: '' }, { messageId: 7 }, null]) {
        expect(await replay(seq, body), JSON.stringify(body)).toEqual({
          status: 400,
          body: 'messageId must be text.',
        });
      }
      expect((await replay(seq, right, { origin: 'http://evil.example' })).status).toBe(403);
      expect((await replay(seq, right, { 'content-type': 'text/plain' })).status).toBe(415);

      // What the producer sends now comes after anything the requests above could have published.
      const sentinel = await target.admin.topic('held').publishMessage({ data: Buffer.from('sentinel') });
      await waitFor(() => sub.received.some((m) => m.id === sentinel), 3000, 'the sentinel');
      expect(sub.received.map((m) => String(m.data))).toEqual(['once', 'sentinel']);
    } finally {
      await sub.close();
    }
  });

  test('an edit-and-republish form left unchanged delivers the same message again', async () => {
    const sub = await watched('edited');
    const producer = target.admin.topic('edited', { messageOrdering: true });
    const cases: [string, Buffer][] = [
      ['binary', Buffer.from([0xff, 0x00, 0x0d, 0x0a])],
      ['CRLF', Buffer.from('a\r\nb')],
      ['byte order mark', Buffer.from('\ufeff{"a":1}')],
      ['plain text', Buffer.from('just text')],
    ];
    const attributes = { source: 'app', empty: '', lines: 'a\nb' };
    try {
      for (const [what, data] of cases) {
        const originalId = await producer.publishMessage({ data, attributes, orderingKey: 'k' });
        const { seq } = await inFeed(originalId);
        const detail = (await (await fetch(`${app.url}/api/messages/${seq}`)).json()) as MessageDetailDto;

        // What the page does: the drawer's bytes into the form, and the form into a publish.
        const draft = draftFromMessage(detail, new Uint8Array(Buffer.from(detail.data, 'base64')));
        const res = await post(
          `${app.url}/api/topics/edited/messages`,
          JSON.stringify(toPublishRequest(draft)),
        );
        expect(res.status, `${what}: ${res.body}`).toBe(200);
        const { messageId } = JSON.parse(res.body) as PublishedDto;

        const copy = await waitFor(
          () => sub.received.find((m) => m.id === messageId),
          3000,
          `the copy of ${what}`,
        );
        expect(sent(copy), what).toEqual({ data: data.toString('base64'), attributes, orderingKey: 'k' });
      }
    } finally {
      await sub.close();
    }
  });

  test('a topic that went away before the publish is 404 with its own text', async () => {
    // The observer forgets a deleted topic's messages within a second, so this window is made by hand.
    const source = {
      replay: async () => {
        throw Object.assign(new Error('5 NOT_FOUND: Topic not found'), { code: 5 });
      },
    };
    const res = await createHttpApp(source as unknown as LiveSource, '/nonexistent').request(
      '/api/messages/1/replay',
      {
        method: 'POST',
        headers: { host: 'localhost', 'content-type': 'application/json' },
        body: JSON.stringify({ messageId: '1' }),
      },
    );
    expect(res.status).toBe(404);
    expect(await res.text()).toBe('The topic no longer exists on the emulator.');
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

describe('a publish that ran out of time or was cancelled', () => {
  test.each([
    ['publish', '/api/topics/orders/messages', { data: 'eA==', attributes: {} }],
    ['replay', '/api/messages/1/replay', { messageId: '1' }],
  ])('%s answers 504 and says the message may have been sent', async (name, path, body) => {
    for (const code of [status.CANCELLED, status.DEADLINE_EXCEEDED]) {
      const source = {
        [name]: async () => {
          throw Object.assign(new Error('no reply'), { code });
        },
      };
      const res = await createHttpApp(source as unknown as LiveSource, '/nonexistent').request(path, {
        method: 'POST',
        headers: { host: 'localhost', 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
      expect(res.status).toBe(504);
      expect(await res.text()).toBe(
        'The emulator did not answer in time. The message may have been sent; check the feed before retrying.',
      );
    }
  });
});

// Only the in-process fake can be told to refuse a publish.
describe.skipIf(process.env.E2E_EMULATOR_HOST)('publishing that the emulator refuses', () => {
  test.each([
    ['INTERNAL', status.INTERNAL],
    ['RESOURCE_EXHAUSTED', status.RESOURCE_EXHAUSTED],
  ])('%s is answered with the emulator text, after one call', async (_name, code) => {
    let calls = 0;
    const fake = await startFakeEmulator(0, {
      refusePublish: () => {
        calls += 1;
        return { code, message: 'the publish was refused' };
      },
    });
    const admin = new PubSub({ projectId: 'refusing', apiEndpoint: fake.host });
    const app = await startApp(appConfig(fake.host, 'refusing'));
    try {
      await admin.topic('orders').create();
      const body = JSON.stringify({ data: base64('x'), attributes: {} });
      const res = await post(`${app.url}/api/topics/orders/messages`, body);
      expect(res).toEqual({ status: 502, body: 'the publish was refused' });
      expect(calls).toBe(1);
    } finally {
      await app.stop();
      await admin.close();
      await fake.stop();
    }
  });
});

describe('POST /api/topics', () => {
  let target: Target;
  let app: Awaited<ReturnType<typeof startApp>>;
  let feed: Events;

  const create = (body: unknown, headers?: Record<string, string>) =>
    post(`${app.url}/api/topics`, JSON.stringify(body), headers);
  const topicNames = async () => {
    const [topics] = await target.admin.getTopics();
    return topics.map((t) => t.name.slice(t.name.lastIndexOf('/') + 1)).sort();
  };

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

  test('a created topic is observed by the time of the reply, so the next message shows', async () => {
    const res = await create({ name: 'fresh' });
    expect(res).toEqual({ status: 201, body: '{"id":"fresh"}' });

    // No wait: the tap has to be there already.
    const messageId = await target.admin.topic('fresh').publishMessage({ data: Buffer.from('first') });
    await waitFor(() => seenOn(feed).some((m) => m.messageId === messageId), 3000, 'the first message');
    expect(observedOn(feed, 'fresh')).toBe(true);
  });

  test('a name that exists is 409', async () => {
    expect((await create({ name: 'twice' })).status).toBe(201);
    expect(await create({ name: 'twice' })).toEqual({
      status: 409,
      body: 'A topic named twice already exists.',
    });
  });

  test('a name the rules refuse is 400 with the rule, and nothing is created', async () => {
    const before = await topicNames();
    const cases: [unknown, string][] = [
      [{ name: 'pubsub-ui-tap--x' }, 'Names starting with "pubsub-ui-tap--" are reserved for this UI.'],
      [{ name: 'goog-x' }, 'Names cannot start with "goog".'],
      [{ name: 'ab' }, 'Use 3 to 255 characters.'],
      [{ name: 'projects/other/topics/x' }, 'Use letters, numbers and - _ . ~ + % only.'],
      [{}, 'Enter a name.'],
      [{ name: 7 }, 'Enter a name.'],
      [null, 'Enter a name.'],
    ];
    for (const [body, reason] of cases) {
      expect(await create(body), JSON.stringify(body)).toEqual({ status: 400, body: reason });
    }
    expect(await topicNames()).toEqual(before);
  });

  test('a foreign Origin gets 403 and creates nothing', async () => {
    const res = await create({ name: 'forged' }, { origin: 'http://evil.example' });
    expect(res.status).toBe(403);
    expect((await create({ name: 'forged' }, { 'content-type': 'text/plain' })).status).toBe(415);
    expect(await topicNames()).not.toContain('forged');
  });
});

describe('DELETE /api/topics/:topicId and /api/subscriptions/:id', () => {
  let target: Target;
  let app: Awaited<ReturnType<typeof startApp>>;
  let feed: Events;

  const remove = (kind: 'topics' | 'subscriptions', id: string, headers?: Record<string, string>) =>
    send('DELETE', `${app.url}/api/${kind}/${encodeURIComponent(id)}`, '', headers);
  const observed = (topicId: string) =>
    waitFor(() => observedOn(feed, topicId), 5000, `${topicId} to be observed`);
  const shortName = (name: string) => name.slice(name.lastIndexOf('/') + 1);
  const topicNames = async () => (await target.admin.getTopics())[0].map((t) => shortName(t.name));
  const subNames = async () => (await target.admin.getSubscriptions())[0].map((s) => shortName(s.name));
  /** The subscriptions as the page has them: the last list it was sent. */
  const listed = () => {
    const last = [...feed.events]
      .reverse()
      .find((e) => e.event === 'subscriptions' || e.event === 'snapshot');
    return last?.event === 'snapshot'
      ? (last.data as Snapshot).subscriptions
      : ((last?.data ?? []) as Snapshot['subscriptions']);
  };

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

  test('a deleted topic takes its tap with it and leaves its subscriptions in place', async () => {
    await target.admin.topic('doomed').create();
    await target.admin.topic('doomed').createSubscription('doomed-worker');
    await observed('doomed');
    await waitFor(() => listed().some((s) => s.id === 'doomed-worker'), 5000, 'the subscription');

    expect(await remove('topics', 'doomed')).toEqual({ status: 204, body: '' });

    expect(await topicNames()).not.toContain('doomed');
    expect(await subNames()).toContain('doomed-worker');
    expect(await subNames()).not.toContain('pubsub-ui-tap--doomed');
    await waitFor(
      () => listed().find((s) => s.id === 'doomed-worker')?.topicId === null,
      3000,
      'the subscription to lose its topic',
    );
    // Already gone counts as done.
    expect((await remove('topics', 'doomed')).status).toBe(204);
  });

  test('a subscription is deleted, and deleting it again or twice at once is fine', async () => {
    await target.admin.topic('kept').create();
    await target.admin.topic('kept').createSubscription('gone-worker');
    await target.admin.topic('kept').createSubscription('raced-worker');

    expect(await remove('subscriptions', 'gone-worker')).toEqual({ status: 204, body: '' });
    expect(await subNames()).not.toContain('gone-worker');
    expect((await remove('subscriptions', 'gone-worker')).status).toBe(204);

    const both = await Promise.all([1, 2].map(() => remove('subscriptions', 'raced-worker')));
    expect(both.map((r) => r.status)).toEqual([204, 204]);
    expect(await subNames()).not.toContain('raced-worker');
    expect(await topicNames()).toContain('kept');
  });

  test('two deletes of one topic at once are both 204', async () => {
    await target.admin.topic('raced').create();
    await observed('raced');
    const both = await Promise.all([1, 2].map(() => remove('topics', 'raced')));
    expect(both.map((r) => r.status)).toEqual([204, 204]);
    expect(await topicNames()).not.toContain('raced');
    expect(await subNames()).not.toContain('pubsub-ui-tap--raced');
  });

  test('a tap cannot be deleted by any name, and goes on delivering', async () => {
    await target.admin.topic('watched').create();
    await observed('watched');
    const tap = 'pubsub-ui-tap--watched';

    expect(await remove('subscriptions', tap)).toEqual({
      status: 403,
      body: 'This subscription belongs to the UI and cannot be deleted.',
    });
    expect(await remove('subscriptions', `projects/${target.projectId}/subscriptions/${tap}`)).toEqual({
      status: 400,
      body: 'Not a valid name.',
    });
    expect(await subNames()).toContain(tap);

    const messageId = await target.admin.topic('watched').publishMessage({ data: Buffer.from('still') });
    await waitFor(() => seenOn(feed).some((m) => m.messageId === messageId), 3000, 'the message');
  });

  test('a foreign Origin gets 403 and deletes nothing', async () => {
    await target.admin.topic('safe').create();
    await target.admin.topic('safe').createSubscription('safe-worker');
    const evil = { origin: 'http://evil.example' };

    expect((await remove('topics', 'safe', evil)).status).toBe(403);
    expect((await remove('subscriptions', 'safe-worker', evil)).status).toBe(403);
    expect((await remove('topics', 'projects/other/topics/safe')).status).toBe(400);
    expect(await topicNames()).toContain('safe');
    expect(await subNames()).toContain('safe-worker');
  });
});

describe('POST /api/subscriptions', () => {
  let target: Target;
  let app: Awaited<ReturnType<typeof startApp>>;
  let feed: Events;

  const create = (body: unknown, headers?: Record<string, string>) =>
    post(`${app.url}/api/subscriptions`, JSON.stringify(body), headers);
  /** The subscription as the page is told about it. */
  const listed = (id: string) =>
    waitFor(
      () =>
        [...feed.events]
          .reverse()
          .filter((e) => e.event === 'subscriptions')
          .flatMap((e) => e.data as Snapshot['subscriptions'])
          .find((s) => s.id === id),
      3000,
      `${id} in the list`,
    );

  beforeAll(async () => {
    target = await startTarget();
    app = await startApp(appConfig(target.host, target.projectId));
    feed = await openEvents(`${app.url}/api/events`);
    await target.admin.topic('orders').create();
    await target.admin.topic('orders-dead').create();
  });

  afterAll(async () => {
    feed?.close();
    await app?.stop();
    await target.stop();
  });

  test('a subscription has every option that was chosen', async () => {
    const res = await create({
      name: 'full-worker',
      topicId: 'orders',
      pushEndpoint: 'http://localhost:3000/pubsub',
      ordering: true,
      ackDeadlineSeconds: 30,
      filter: 'attributes.type = "order"',
      deadLetterTopic: 'orders-dead',
      maxDeliveryAttempts: 7,
      retryMinSeconds: 5,
      retryMaxSeconds: 60,
    });
    expect(res).toEqual({ status: 201, body: '{"id":"full-worker"}' });
    expect(await listed('full-worker')).toEqual({
      id: 'full-worker',
      topicId: 'orders',
      pushEndpoint: 'http://localhost:3000/pubsub',
      ackDeadlineSeconds: 30,
      ordering: true,
      filter: 'attributes.type = "order"',
      deadLetterTopic: 'orders-dead',
      maxDeliveryAttempts: 7,
      retryMinSeconds: 5,
      retryMaxSeconds: 60,
      retainAcked: false,
      expirationSeconds: expect.toSatisfy((v: unknown) => v === null || typeof v === 'number'),
    });
  });

  test('with only a name and a topic, the optional settings stay unset', async () => {
    expect((await create({ name: 'bare-worker', topicId: 'orders' })).status).toBe(201);
    expect(await listed('bare-worker')).toMatchObject({
      topicId: 'orders',
      pushEndpoint: null,
      ordering: false,
      filter: null,
      deadLetterTopic: null,
      maxDeliveryAttempts: null,
      retryMinSeconds: null,
      retryMaxSeconds: null,
    });
  });

  test('a name that exists is 409 and the first settings stay', async () => {
    const first = { name: 'once-worker', topicId: 'orders', ackDeadlineSeconds: 20 };
    expect((await create(first)).status).toBe(201);
    expect(await create({ ...first, ackDeadlineSeconds: 40 })).toEqual({
      status: 409,
      body: 'A subscription named once-worker already exists.',
    });
    const [meta] = await target.admin.subscription('once-worker').getMetadata();
    expect(meta.ackDeadlineSeconds).toBe(20);
  });

  test('two creates of one name at once give one 201 and one 409', async () => {
    const body = { name: 'raced-worker', topicId: 'orders' };
    const both = await Promise.all([create(body), create(body)]);
    expect(both.map((r) => r.status).sort()).toEqual([201, 409]);
  });

  test('a missing topic is 404', async () => {
    expect(await create({ name: 'lost-worker', topicId: 'nowhere' })).toEqual({
      status: 404,
      body: 'The topic or the dead-letter topic no longer exists on the emulator.',
    });
  });

  test('a field the rules refuse is 400 with its name, and nothing is created', async () => {
    const ok = { name: 'checked-worker', topicId: 'orders' };
    const cases: [unknown, string][] = [
      [
        { ...ok, name: 'pubsub-ui-tap--orders' },
        'name: Names starting with "pubsub-ui-tap--" are reserved for this UI.',
      ],
      [{ topicId: 'orders' }, 'name: Enter a name.'],
      [{ name: 'checked-worker' }, 'topicId: Pick a topic.'],
      [{ ...ok, topicId: 'projects/other/topics/orders' }, 'topicId: Not a valid name.'],
      [{ ...ok, pushEndpoint: 'localhost:3000' }, 'pushEndpoint: Enter an http or https URL.'],
      [{ ...ok, pushEndpoint: 7 }, 'pushEndpoint: Enter an http or https URL.'],
      [{ ...ok, ordering: 'yes' }, 'ordering: Must be true or false.'],
      [{ ...ok, ackDeadlineSeconds: 5 }, 'ackDeadlineSeconds: Enter a whole number from 10 to 600.'],
      [{ ...ok, ackDeadlineSeconds: '30' }, 'ackDeadlineSeconds: Enter a whole number from 10 to 600.'],
      [{ ...ok, filter: {} }, 'filter: Must be text.'],
      [{ ...ok, deadLetterTopic: 'a/b' }, 'deadLetterTopic: Not a valid name.'],
      [
        { ...ok, deadLetterTopic: 'orders-dead', maxDeliveryAttempts: 4 },
        'maxDeliveryAttempts: Enter a whole number from 5 to 100.',
      ],
      [{ ...ok, retryMinSeconds: null }, 'retryMinSeconds: Enter a whole number from 0 to 600.'],
      [{ ...ok, retryMaxSeconds: 601 }, 'retryMaxSeconds: Enter a whole number from 0 to 600.'],
      [
        { ...ok, retryMinSeconds: 60, retryMaxSeconds: 5 },
        'retryMaxSeconds: The minimum cannot be larger than the maximum.',
      ],
    ];
    for (const [body, reason] of cases) {
      expect(await create(body), JSON.stringify(body)).toEqual({ status: 400, body: reason });
    }
    expect((await create(ok, { origin: 'http://evil.example' })).status).toBe(403);
    const [subs] = await target.admin.getSubscriptions();
    expect(subs.map((s) => s.name).filter((n) => n.includes('checked-worker'))).toEqual([]);
  });

  // Only the fake is known to check a filter; see test/EMULATOR.md.
  test.skipIf(process.env.E2E_EMULATOR_HOST)(
    'a filter the emulator refuses is 400 with its text',
    async () => {
      expect(await create({ name: 'quoted-worker', topicId: 'orders', filter: 'attributes.a = "x' })).toEqual(
        {
          status: 400,
          body: 'invalid filter: unbalanced double quotes',
        },
      );
    },
  );
});
