import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { serveStatic } from '@hono/node-server/serve-static';
import { type Context, Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { streamSSE } from 'hono/streaming';
import type { LiveEvents } from '../shared/types.ts';
import {
  CommandError,
  parseCreateSubscription,
  parseCreateTopic,
  parsePublish,
  parseReplay,
  refuseDuplicate,
  resourceId,
  toCommandError,
  unconfirmedPublish,
  userSubscriptionId,
} from './commands.ts';
import type { Observer } from './observer.ts';

/** What the HTTP layer needs from the observer: a snapshot, one message, the commands and the events. */
export type LiveSource = Pick<
  Observer,
  | 'snapshot'
  | 'message'
  | 'publish'
  | 'replay'
  | 'createTopic'
  | 'deleteTopic'
  | 'createSubscription'
  | 'deleteSubscription'
  | 'on'
  | 'off'
>;

const ALLOWED_HOSTNAMES = new Set(['localhost', '127.0.0.1', '[::1]']);
const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);
const BODY_METHODS = new Set(['POST', 'PUT', 'PATCH']);
const HEARTBEAT_MS = 15_000;
const MAX_QUEUED_EVENTS = 200;
/** A seq is a positive integer; 15 digits stay exact in JSON and far exceed any real count. */
const SEQ_PATTERN = /^[1-9]\d{0,14}$/;
/** 10 MB is the largest Pub/Sub message, and base64 makes it a third longer. */
const MAX_BODY = 16 * 1024 * 1024;
const NOT_HELD = 'This message is no longer in memory, so its original bytes cannot be replayed.';

/**
 * Runs one command on the JSON body of a request. A failure is answered with its status and one line of
 * plain text. Nothing about the body is ever logged.
 */
async function command(
  c: Context,
  notFound: string,
  run: (body: unknown) => Promise<object>,
  status: 200 | 201 = 200,
) {
  let body: unknown;
  try {
    body = await c.req.json();
  } catch {
    return c.text('The request body is not valid JSON.', 400);
  }
  try {
    return c.json(await run(body), status);
  } catch (e) {
    return refuse(c, e, notFound);
  }
}

function refuse(c: Context, e: unknown, notFound: string) {
  const failure = toCommandError(e, notFound);
  return c.text(failure.message, failure.status);
}

/** Runs a command that has no body to read and nothing to answer: 204, or the same error as `command`. */
async function removal(c: Context, notFound: string, run: () => Promise<void>) {
  try {
    await run();
    return c.body(null, 204);
  } catch (e) {
    return refuse(c, e, notFound);
  }
}

function parseHost(host: string | undefined): URL | undefined {
  if (!host) return undefined;
  try {
    const url = new URL(`http://${host}`);
    // Reject anything that is not a bare host[:port] (paths, credentials, ...).
    return url.host.toLowerCase() === host.toLowerCase() ? url : undefined;
  } catch {
    return undefined;
  }
}

function originMatchesHost(origin: string, host: string): boolean {
  try {
    return new URL(origin).host.toLowerCase() === host.toLowerCase();
  } catch {
    return false;
  }
}

type Queued = { event: keyof LiveEvents; data: string } | { heartbeat: true };

export function createHttpApp(observer: LiveSource, webRoot: string): Hono {
  const app = new Hono();

  // Guard in front of every route, static files included. No CORS headers are ever sent.
  app.use('*', async (c, next) => {
    const host = c.req.header('host');
    const parsed = parseHost(host);
    if (!parsed || !ALLOWED_HOSTNAMES.has(parsed.hostname)) return c.text('Forbidden host', 403);

    const method = c.req.method.toUpperCase();
    if (!SAFE_METHODS.has(method)) {
      const origin = c.req.header('origin');
      if (origin !== undefined && !originMatchesHost(origin, host as string)) {
        return c.text('Forbidden origin', 403);
      }
      if (BODY_METHODS.has(method)) {
        const type = (c.req.header('content-type') ?? '').split(';')[0]?.trim().toLowerCase();
        if (type !== 'application/json') return c.text('Content-Type must be application/json', 415);
      }
    }
    await next();
  });

  app.use(
    '/api/*',
    bodyLimit({
      maxSize: MAX_BODY,
      onError: (c) => c.text('The message is too large. Pub/Sub accepts at most 10 MB.', 413),
    }),
  );

  app.post('/api/topics', (c) =>
    command(
      c,
      'The emulator does not know this project.',
      async (body) => {
        const name = parseCreateTopic(body);
        return refuseDuplicate(observer.createTopic(name), `A topic named ${name} already exists.`);
      },
      201,
    ),
  );

  // The body can hold a push endpoint, and such a URL can carry a token: nothing of it is logged.
  app.post('/api/subscriptions', (c) =>
    command(
      c,
      'The topic or the dead-letter topic no longer exists on the emulator.',
      async (body) => {
        const request = parseCreateSubscription(body);
        const text = `A subscription named ${request.name} already exists.`;
        return refuseDuplicate(observer.createSubscription(request), text);
      },
      201,
    ),
  );

  app.delete('/api/topics/:topicId', (c) => {
    const topicId = c.req.param('topicId');
    return removal(c, `${topicId} no longer exists on the emulator.`, async () =>
      observer.deleteTopic(resourceId(topicId)),
    );
  });

  app.delete('/api/subscriptions/:id', (c) => {
    const id = c.req.param('id');
    return removal(c, `${id} no longer exists on the emulator.`, async () =>
      observer.deleteSubscription(userSubscriptionId(id)),
    );
  });

  app.post('/api/topics/:topicId/messages', (c) => {
    const topicId = c.req.param('topicId');
    return command(c, `${topicId} no longer exists on the emulator.`, async (body) =>
      unconfirmedPublish(observer.publish(resourceId(topicId), parsePublish(body))),
    );
  });

  app.post('/api/messages/:seq/replay', (c) => {
    const raw = c.req.param('seq');
    return command(c, 'The topic no longer exists on the emulator.', async (body) => {
      if (!SEQ_PATTERN.test(raw)) throw new CommandError(404, NOT_HELD);
      const published = await unconfirmedPublish(observer.replay(Number(raw), parseReplay(body)));
      if (!published) throw new CommandError(404, NOT_HELD);
      return published;
    });
  });

  app.get('/api/topics', (c) => {
    const { status, topics } = observer.snapshot();
    return c.json({ status, topics });
  });

  // Keyed by seq, which is unique across topics. No-store: seq starts again after a server restart, so
  // the same URL can name another message later. nosniff: the payload is data, never a page.
  app.get('/api/messages/:seq', (c) => {
    c.header('Cache-Control', 'no-store');
    c.header('X-Content-Type-Options', 'nosniff');
    const raw = c.req.param('seq');
    if (!SEQ_PATTERN.test(raw)) return c.text('seq must be a positive integer', 400);
    const message = observer.message(Number(raw));
    if (!message) return c.text('No such message. It may have been dropped from memory.', 404);
    return c.json(message);
  });

  app.get('/api/events', (c) => {
    const response = streamSSE(c, async (stream) => {
      const queue: Queued[] = [];
      let writing = false;
      let closed = false;

      const pump = async () => {
        if (writing) return;
        writing = true;
        try {
          while (!closed) {
            const item = queue.shift();
            if (!item) break;
            if ('heartbeat' in item) await stream.write(': keepalive\n\n');
            else await stream.writeSSE({ event: item.event, data: item.data });
          }
        } catch {
          closed = true;
        } finally {
          writing = false;
        }
      };

      const push = (item: Queued) => {
        if (closed) return;
        queue.push(item);
        // A client that cannot keep up gets one fresh snapshot instead of a growing backlog.
        if (queue.length > MAX_QUEUED_EVENTS) {
          queue.length = 0;
          queue.push({ event: 'snapshot', data: JSON.stringify(observer.snapshot()) });
        }
        void pump();
      };
      const send = <K extends keyof LiveEvents>(event: K, payload: LiveEvents[K]) =>
        push({ event, data: JSON.stringify(payload) });

      const onStatus = (p: LiveEvents['status']) => send('status', p);
      const onTopics = (p: LiveEvents['topics']) => send('topics', p);
      const onSubscriptions = (p: LiveEvents['subscriptions']) => send('subscriptions', p);
      const onMessages = (p: LiveEvents['messages']) => send('messages', p);
      const onStats = (p: LiveEvents['stats']) => send('stats', p);

      // Subscribe before taking the snapshot so no message falls between the two.
      observer.on('status', onStatus);
      observer.on('topics', onTopics);
      observer.on('subscriptions', onSubscriptions);
      observer.on('messages', onMessages);
      observer.on('stats', onStats);
      const heartbeat = setInterval(() => {
        if (!writing && queue.length === 0) push({ heartbeat: true });
      }, HEARTBEAT_MS);
      send('snapshot', observer.snapshot());

      await new Promise<void>((resolve) => stream.onAbort(resolve));
      closed = true;
      clearInterval(heartbeat);
      observer.off('status', onStatus);
      observer.off('topics', onTopics);
      observer.off('subscriptions', onSubscriptions);
      observer.off('messages', onMessages);
      observer.off('stats', onStats);
    });
    // streamSSE sets plain "no-cache"; proxies must also leave the stream untouched.
    response.headers.set('Cache-Control', 'no-cache, no-transform');
    return response;
  });

  const indexFile = join(webRoot, 'index.html');
  app.use('*', async (c, next) => {
    if (!c.req.path.startsWith('/api/') && !existsSync(indexFile)) {
      return c.text('The web page is not built yet. Run `npm run build`, then reload.\n', 503);
    }
    await next();
  });
  app.use('*', serveStatic({ root: webRoot }));
  // A page route (/feed, /topics/orders.created) is answered by the page itself, so a reload or a shared
  // link works. Never decided by file extension: topic names contain dots. The Host guard is above.
  app.get(
    '*',
    (c, next) => {
      const path = c.req.path;
      if (path.startsWith('/api/') || path.startsWith('/assets/')) return c.notFound();
      return next();
    },
    serveStatic({ root: webRoot, path: 'index.html' }),
  );
  return app;
}
