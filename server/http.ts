import { serveStatic } from '@hono/node-server/serve-static';
import { Hono } from 'hono';
import { streamSSE } from 'hono/streaming';
import type { LiveEvents } from '../shared/types.ts';
import type { Observer } from './observer.ts';

export function createHttpApp(observer: Observer, webRoot: string): Hono {
  const app = new Hono();

  app.get('/api/topics', (c) => {
    const { status, topics } = observer.snapshot();
    return c.json({ status, topics });
  });

  app.get('/api/events', (c) =>
    streamSSE(c, async (stream) => {
      let queue: Promise<unknown> = Promise.resolve();
      const send = (event: keyof LiveEvents, payload: LiveEvents[keyof LiveEvents]) => {
        queue = queue.then(() => stream.writeSSE({ event, data: JSON.stringify(payload) })).catch(() => {});
      };
      const onStatus = (p: LiveEvents['status']) => send('status', p);
      const onTopics = (p: LiveEvents['topics']) => send('topics', p);
      const onMessages = (p: LiveEvents['messages']) => send('messages', p);

      // Subscribe before taking the snapshot so no message falls between the two.
      observer.on('status', onStatus);
      observer.on('topics', onTopics);
      observer.on('messages', onMessages);
      send('snapshot', observer.snapshot());

      await new Promise<void>((resolve) => stream.onAbort(resolve));
      observer.off('status', onStatus);
      observer.off('topics', onTopics);
      observer.off('messages', onMessages);
    }),
  );

  app.use('*', serveStatic({ root: webRoot }));
  return app;
}
