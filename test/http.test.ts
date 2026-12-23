import { EventEmitter } from 'node:events';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { request as httpRequest, type Server } from 'node:http';
import { connect } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { serve } from '@hono/node-server';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { startApp } from '../server/app.ts';
import { createHttpApp, type LiveSource } from '../server/http.ts';
import type { MessageDetailDto, MessageDto, Snapshot, TopicDto } from '../shared/types.ts';
import { openEvents, startTarget, type Target, waitFor } from './helpers.ts';

type Reply = { status: number; headers: Record<string, string | string[] | undefined>; body: string };

/** node:http lets us set any Host header, which fetch forbids. */
function raw(
  url: string,
  opts: { method?: string; host?: string; headers?: Record<string, string>; body?: string } = {},
): Promise<Reply> {
  const u = new URL(url);
  return new Promise((resolve, reject) => {
    const req = httpRequest(
      {
        hostname: u.hostname,
        port: u.port,
        path: u.pathname + u.search,
        method: opts.method ?? 'GET',
        headers: { ...(opts.host ? { host: opts.host } : {}), ...opts.headers },
      },
      (res) => {
        let body = '';
        res.setEncoding('utf8');
        res.on('data', (d) => {
          body += d;
        });
        res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body }));
      },
    );
    req.on('error', reject);
    req.end(opts.body);
  });
}

describe('guards on the real app', () => {
  let target: Target;
  let app: Awaited<ReturnType<typeof startApp>>;

  beforeAll(async () => {
    target = await startTarget();
    app = await startApp({
      emulatorHost: target.host,
      projectId: target.projectId,
      port: 0,
      maxMessages: 1000,
      maxBytes: 16 * 1024 * 1024,
    });
  });

  afterAll(async () => {
    await app?.stop();
    await target.stop();
  });

  test('listens on 127.0.0.1 only', async () => {
    const u = new URL(app.url);
    expect(u.hostname).toBe('127.0.0.1');
    await expect(
      new Promise((resolve, reject) => {
        const s = connect({ host: '::1', port: Number(u.port) }, () => {
          s.destroy();
          resolve('connected');
        });
        s.on('error', reject);
      }),
    ).rejects.toThrow();
  });

  test.each(['/', '/api/topics', '/api/events'])('a foreign Host gets 403 on %s', async (path) => {
    for (const host of [
      'evil.example',
      'evil.example:80',
      'localhost.evil.example',
      '127.0.0.1.evil.example',
    ]) {
      const res = await raw(`${app.url}${path}`, { host });
      expect(res.status, host).toBe(403);
    }
  });

  test('localhost, 127.0.0.1 and [::1] are allowed with any port', async () => {
    for (const host of ['localhost', 'localhost:5173', '127.0.0.1:4780', '[::1]:9999', 'LOCALHOST:5173']) {
      const res = await raw(`${app.url}/api/topics`, { host });
      expect(res.status, host).toBe(200);
    }
  });

  test('unsafe requests need a matching Origin and a JSON body', async () => {
    const url = `${app.url}/api/nothing-here`;
    const host = new URL(app.url).host;
    const post = (headers: Record<string, string>, body = '{}') =>
      raw(url, { method: 'POST', headers, body });

    expect((await post({ origin: 'http://evil.example', 'content-type': 'application/json' })).status).toBe(
      403,
    );
    expect((await post({ origin: 'http://localhost:3000', 'content-type': 'application/json' })).status).toBe(
      403,
    );
    expect((await post({ origin: 'null', 'content-type': 'application/json' })).status).toBe(403);
    expect((await post({ origin: `http://${host}`, 'content-type': 'text/plain' }, 'hi')).status).toBe(415);
    expect((await post({ 'content-type': 'text/plain' }, 'hi')).status).toBe(415);
    expect((await post({ origin: `http://${host}`, 'content-type': 'application/json' })).status).toBe(404);
    expect(
      (await post({ origin: `http://${host}`, 'content-type': 'application/json; charset=utf-8' })).status,
    ).toBe(404);
    expect((await post({ 'content-type': 'application/json' })).status).toBe(404);
  });

  test('no response carries an access-control-allow-origin header', async () => {
    const replies = [
      await raw(`${app.url}/api/topics`, { headers: { origin: 'http://evil.example' } }),
      await raw(`${app.url}/api/topics`, { headers: { origin: app.url } }),
      await raw(`${app.url}/`, { headers: { origin: 'http://evil.example' } }),
      await raw(`${app.url}/api/nothing-here`, {
        method: 'POST',
        headers: { origin: 'http://evil.example', 'content-type': 'application/json' },
        body: '{}',
      }),
      await raw(`${app.url}/api/topics`, {
        method: 'OPTIONS',
        headers: {
          origin: 'http://evil.example',
          'access-control-request-method': 'POST',
          'access-control-request-headers': 'content-type',
        },
      }),
      await raw(`${app.url}/api/topics`, {
        host: 'evil.example',
        headers: { origin: 'http://evil.example' },
      }),
    ];
    for (const r of replies) {
      expect(Object.keys(r.headers).filter((h) => h.startsWith('access-control-'))).toEqual([]);
    }
  });

  test('the event stream is not cacheable or transformable', async () => {
    const ctrl = new AbortController();
    const res = await fetch(`${app.url}/api/events`, { signal: ctrl.signal });
    expect(res.headers.get('cache-control')).toBe('no-cache, no-transform');
    expect(res.headers.get('content-type')).toContain('text/event-stream');
    ctrl.abort();
  });

  test('two streams both receive a message and a reconnect snapshot contains it', async () => {
    const topic = target.admin.topic('fanout');
    await topic.create();
    const a = await openEvents(`${app.url}/api/events`);
    const b = await openEvents(`${app.url}/api/events`);
    const observed = (events: { event: string; data: unknown }[]) => {
      const last = [...events].reverse().find((e) => e.event === 'topics');
      const topics = (last?.data as TopicDto[] | undefined) ?? [];
      return topics.some((t) => t.id === 'fanout' && t.observingSince !== null);
    };
    try {
      await waitFor(() => observed(a.events) && observed(b.events), 5000, 'fanout to be observed');
      const id = await topic.publishMessage({ json: { n: 1 } });
      const sees = (events: { event: string; data: unknown }[]) =>
        events.some(
          (e) => e.event === 'messages' && (e.data as MessageDto[]).some((m) => m.messageId === id),
        );
      await waitFor(() => sees(a.events) && sees(b.events), 3000, 'both streams to receive the message');

      const c = await openEvents(`${app.url}/api/events`);
      try {
        const first = await waitFor(() => c.events[0], 2000, 'first event of a new stream');
        expect(first.event).toBe('snapshot');
        expect((first.data as Snapshot).messages.some((m) => m.messageId === id)).toBe(true);
      } finally {
        c.close();
      }
    } finally {
      a.close();
      b.close();
    }
  });
});

describe('stream health with a controlled source', () => {
  class FakeSource extends EventEmitter {
    messages: MessageDto[] = [];
    snapshot(): Snapshot {
      return {
        startedAt: '2026-12-22T10:00:00.000Z',
        status: { state: 'connected', emulatorHost: 'localhost:8085', projectId: 'p' },
        topics: [{ id: 't', observingSince: new Date().toISOString() }],
        subscriptions: [],
        messages: this.messages.slice(-2),
        stats: {
          at: new Date().toISOString(),
          subscriptionCount: 0,
          observed: 0,
          rate: 0,
          buckets: [],
          topics: [],
        },
      };
    }
    emitMessage(id: string, preview = ''): void {
      const m = { seq: this.messages.length + 1, topicId: 't', messageId: id, preview } as MessageDto;
      this.messages.push(m);
      this.emit('messages', [m]);
    }
  }

  let source: FakeSource;
  let server: Server;
  let port: number;

  beforeAll(async () => {
    source = new FakeSource();
    const app = createHttpApp(source as unknown as LiveSource, '/nonexistent/dist/web');
    server = await new Promise<Server>((resolve) => {
      const s = serve({ fetch: app.fetch, port: 0, hostname: '127.0.0.1' }, () => resolve(s as Server));
    });
    const addr = server.address();
    port = typeof addr === 'object' && addr ? addr.port : 0;
  });

  afterAll(async () => {
    server.closeAllConnections();
    await new Promise<void>((r) => server.close(() => r()));
  });

  test('a missing build answers / with 503 and a hint', async () => {
    const res = await raw(`http://127.0.0.1:${port}/`);
    expect(res.status).toBe(503);
    expect(res.body).toContain('npm run build');
    // The API keeps working without the build.
    expect((await raw(`http://127.0.0.1:${port}/api/topics`)).status).toBe(200);
  });

  test('closing a stream removes its listeners from the observer', async () => {
    const before = ['status', 'topics', 'subscriptions', 'messages'].map((e) => source.listenerCount(e));
    const feed = await openEvents(`http://127.0.0.1:${port}/api/events`);
    await waitFor(() => feed.events.length > 0, 2000, 'first event');
    expect(source.listenerCount('messages')).toBe((before[3] ?? 0) + 1);
    feed.close();
    await waitFor(
      () =>
        ['status', 'topics', 'subscriptions', 'messages'].every(
          (e, i) => source.listenerCount(e) === before[i],
        ),
      2000,
      'listeners to be removed',
    );
  });

  test('a subscriptions event is forwarded to the stream as it is', async () => {
    const feed = await openEvents(`http://127.0.0.1:${port}/api/events`);
    try {
      await waitFor(() => feed.events.some((e) => e.event === 'snapshot'), 2000, 'the snapshot');
      source.emit('subscriptions', [{ id: 'orders-worker', topicId: 't' }]);
      const hit = await waitFor(
        () => feed.events.find((e) => e.event === 'subscriptions'),
        2000,
        'the subscriptions event',
      );
      expect(hit.data).toEqual([{ id: 'orders-worker', topicId: 't' }]);
    } finally {
      feed.close();
    }
  });

  test('a client that stops reading gets a fresh snapshot after resuming, with bounded backlog', async () => {
    const socket = connect({ host: '127.0.0.1', port });
    let received = '';
    socket.setEncoding('utf8');
    socket.on('data', (d: string) => {
      received += d;
    });
    socket.write(`GET /api/events HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nAccept: text/event-stream\r\n\r\n`);
    await waitFor(() => received.includes('event: snapshot'), 2000, 'initial snapshot');

    socket.pause();
    const total = 600;
    const payload = 'x'.repeat(64 * 1024);
    for (let i = 0; i < total; i++) {
      source.emitMessage(`m-${i}`, payload);
      await new Promise((r) => setTimeout(r, 1));
    }
    source.emitMessage('m-last', 'tail');

    received = '';
    socket.resume();
    await waitFor(
      () => received.includes('m-last') && received.includes('event: snapshot'),
      10_000,
      'resync',
    );
    // Something was dropped: far fewer events than were published reached the client.
    const delivered = received.split('event: messages').length - 1;
    expect(delivered).toBeLessThan(total);
    // The last snapshot reflects the latest state.
    const lastSnapshot = received.slice(received.lastIndexOf('event: snapshot'));
    expect(lastSnapshot).toContain('m-last');
    socket.destroy();
    await waitFor(() => source.listenerCount('messages') === 0, 3000, 'listeners to be removed');
  });
});

describe('page routes', () => {
  class Quiet extends EventEmitter {
    snapshot(): Snapshot {
      throw new Error('not used');
    }
  }
  let dir: string;
  let server: Server;
  let base: string;

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'pubsub-ui-web-'));
    mkdirSync(join(dir, 'assets'));
    writeFileSync(join(dir, 'index.html'), '<!doctype html><div id="root"></div>');
    writeFileSync(join(dir, 'assets', 'app.js'), 'console.log(1)');
    const app = createHttpApp(new Quiet() as unknown as LiveSource, dir);
    server = await new Promise<Server>((resolve) => {
      const s = serve({ fetch: app.fetch, port: 0, hostname: '127.0.0.1' }, () => resolve(s as Server));
    });
    const addr = server.address();
    base = `http://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}`;
  });

  afterAll(async () => {
    server.closeAllConnections();
    await new Promise<void>((r) => server.close(() => r()));
    rmSync(dir, { recursive: true, force: true });
  });

  test.each(['/feed', '/topics/orders.created?q=a', '/topics/a%25b', '/topics'])(
    'GET %s answers with the index page, so a reload or a shared link works',
    async (path) => {
      const res = await raw(`${base}${path}`);
      expect(res.status).toBe(200);
      expect(res.body).toContain('<div id="root">');
    },
  );

  test('real files are still served as themselves', async () => {
    const res = await raw(`${base}/assets/app.js`);
    expect(res.status).toBe(200);
    expect(res.body).toBe('console.log(1)');
  });

  test('an unknown API path and an unknown asset answer 404, not the page', async () => {
    expect((await raw(`${base}/api/nope`)).status).toBe(404);
    expect((await raw(`${base}/assets/nope.js`)).status).toBe(404);
  });

  test('POST to a page route answers 404', async () => {
    const res = await raw(`${base}/feed`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{}',
    });
    expect(res.status).toBe(404);
  });

  test('a foreign Host still gets 403 on a page route', async () => {
    expect((await raw(`${base}/feed`, { host: 'evil.example' })).status).toBe(403);
  });
});

const seenOn = (feed: Awaited<ReturnType<typeof openEvents>>) =>
  feed.events.filter((e) => e.event === 'messages').flatMap((e) => e.data as MessageDto[]);

const observedOn = (feed: Awaited<ReturnType<typeof openEvents>>, id: string) => {
  const last = [...feed.events].reverse().find((e) => e.event === 'topics' || e.event === 'snapshot');
  const topics =
    last?.event === 'snapshot' ? (last.data as Snapshot).topics : (last?.data as TopicDto[] | undefined);
  return topics?.some((t) => t.id === id && t.observingSince !== null);
};

// Each describe has its own emulator project: two apps on one project would fight over the same taps.
describe('GET /api/messages/:seq', () => {
  let target: Target;
  let app: Awaited<ReturnType<typeof startApp>>;

  beforeAll(async () => {
    target = await startTarget();
    await target.admin.topic('detail').create();
    app = await startApp({
      emulatorHost: target.host,
      projectId: target.projectId,
      port: 0,
      maxMessages: 1000,
      maxBytes: 16 * 1024 * 1024,
    });
  });

  afterAll(async () => {
    await app?.stop();
    await target.stop();
  });

  test('returns the whole payload byte for byte, a 20 KB one and one that is not UTF-8 included', async () => {
    const feed = await openEvents(`${app.url}/api/events`);
    try {
      await waitFor(() => observedOn(feed, 'detail'), 5000, 'detail to be observed');
      const topic = target.admin.topic('detail');
      const big = Buffer.from(
        JSON.stringify({ items: Array.from({ length: 800 }, (_, i) => ({ i, pad: 'x'.repeat(20) })) }),
      );
      expect(big.length).toBeGreaterThan(20_000);
      const binary = Buffer.from([0xff, 0xfe, 0x00, 0x80, 0x01, 0x02]);
      const text = Buffer.from('h\u00e9llo');
      const payloads = [big, binary, text];
      const ids = await Promise.all(
        payloads.map((data) => topic.publishMessage({ data, attributes: { kind: 'x' } })),
      );
      const messages = await waitFor(
        () => {
          const all = seenOn(feed);
          return ids.every((id) => all.some((m) => m.messageId === id)) ? all : undefined;
        },
        4000,
        'three messages on the stream',
      );
      for (const [i, id] of ids.entries()) {
        const live = messages.find((m) => m.messageId === id) as MessageDto;
        expect(live.retained).toBe(true);
        const res = await raw(`${app.url}/api/messages/${live.seq}`);
        expect(res.status).toBe(200);
        const body = JSON.parse(res.body) as MessageDetailDto;
        expect(Buffer.from(body.data, 'base64').equals(payloads[i] as Buffer)).toBe(true);
        expect(body.seq).toBe(live.seq);
        expect(body.topicId).toBe('detail');
        expect(body.attributes).toEqual({ kind: 'x' });
        expect(body.size).toBe((payloads[i] as Buffer).length);
      }
      const bigLive = messages.find((m) => m.messageId === ids[0]) as MessageDto;
      expect(bigLive.truncated).toBe(true);
      expect(Buffer.byteLength(bigLive.preview)).toBeLessThanOrEqual(2048);
    } finally {
      feed.close();
    }
  });

  test('an unknown seq is 404 and a bad seq is 400', async () => {
    expect((await raw(`${app.url}/api/messages/999999`)).status).toBe(404);
    for (const bad of ['abc', '0', '-1', '1.5', '01', '1e3', '1234567890123456', '%20', '1%2F2']) {
      const res = await raw(`${app.url}/api/messages/${bad}`);
      expect(res.status, bad).toBe(400);
    }
  });

  test('a foreign Host is 403; replies are no-store, nosniff and carry no CORS headers', async () => {
    expect((await raw(`${app.url}/api/messages/1`, { host: 'evil.example' })).status).toBe(403);
    const feed = await openEvents(`${app.url}/api/events`);
    try {
      await waitFor(() => observedOn(feed, 'detail'), 5000, 'detail to be observed');
      const id = await target.admin.topic('detail').publishMessage({ json: { ok: true } });
      const live = await waitFor(() => seenOn(feed).find((m) => m.messageId === id), 3000, 'message');
      for (const path of [live.seq, 'nope', 9_999_999]) {
        const reply = await raw(`${app.url}/api/messages/${path}`, {
          headers: { origin: 'http://evil.example' },
        });
        expect(reply.headers['cache-control'], String(path)).toBe('no-store');
        expect(reply.headers['x-content-type-options'], String(path)).toBe('nosniff');
        expect(Object.keys(reply.headers).filter((h) => h.startsWith('access-control-'))).toEqual([]);
      }
    } finally {
      feed.close();
    }
  });
});

describe('GET /api/messages/:seq with a tiny history', () => {
  let target: Target;
  let app: Awaited<ReturnType<typeof startApp>>;

  beforeAll(async () => {
    target = await startTarget();
    await target.admin.topic('tiny').create();
    // One message and 1 KB: a second message pushes the first out, and 5 KB fits no history at all.
    app = await startApp({
      emulatorHost: target.host,
      projectId: target.projectId,
      port: 0,
      maxMessages: 1,
      maxBytes: 1024,
    });
  });

  afterAll(async () => {
    await app?.stop();
    await target.stop();
  });

  test('an evicted message is 404, an oversized one is sent live with retained false and is never found', async () => {
    const feed = await openEvents(`${app.url}/api/events`);
    try {
      await waitFor(() => observedOn(feed, 'tiny'), 5000, 'tiny to be observed');
      const topic = target.admin.topic('tiny');
      const first = await topic.publishMessage({ data: Buffer.from('one') });
      const firstLive = await waitFor(() => seenOn(feed).find((m) => m.messageId === first), 3000, 'first');
      const second = await topic.publishMessage({ data: Buffer.from('two') });
      const secondLive = await waitFor(
        () => seenOn(feed).find((m) => m.messageId === second),
        3000,
        'second',
      );
      expect((await raw(`${app.url}/api/messages/${firstLive.seq}`)).status).toBe(404);
      expect((await raw(`${app.url}/api/messages/${secondLive.seq}`)).status).toBe(200);

      const huge = await topic.publishMessage({ data: Buffer.alloc(5000, 'z') });
      const hugeLive = await waitFor(() => seenOn(feed).find((m) => m.messageId === huge), 3000, 'huge');
      expect(hugeLive.retained).toBe(false);
      expect(hugeLive.size).toBe(5000);
      expect(hugeLive.truncated).toBe(true);
      expect((await raw(`${app.url}/api/messages/${hugeLive.seq}`)).status).toBe(404);
      expect(secondLive.retained).toBe(true);
    } finally {
      feed.close();
    }
  });
});
