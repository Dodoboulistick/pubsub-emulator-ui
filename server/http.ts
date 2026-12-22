import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { serveStatic } from '@hono/node-server/serve-static';
import { Hono } from 'hono';
import { streamSSE } from 'hono/streaming';
import type { LiveEvents } from '../shared/types.ts';
import type { Observer } from './observer.ts';

/** What the HTTP layer needs from the observer: a snapshot and its events. */
export type LiveSource = Pick<Observer, 'snapshot' | 'on' | 'off'>;

const ALLOWED_HOSTNAMES = new Set(['localhost', '127.0.0.1', '[::1]']);
const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);
const BODY_METHODS = new Set(['POST', 'PUT', 'PATCH']);
const HEARTBEAT_MS = 15_000;
const MAX_QUEUED_EVENTS = 200;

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

  app.get('/api/topics', (c) => {
    const { status, topics } = observer.snapshot();
    return c.json({ status, topics });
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
      const onMessages = (p: LiveEvents['messages']) => send('messages', p);
      const onStats = (p: LiveEvents['stats']) => send('stats', p);

      // Subscribe before taking the snapshot so no message falls between the two.
      observer.on('status', onStatus);
      observer.on('topics', onTopics);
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
