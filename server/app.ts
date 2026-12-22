import type { Server } from 'node:http';
import { resolve } from 'node:path';
import { serve } from '@hono/node-server';
import type { Config } from './config.ts';
import { createGateway } from './gateway.ts';
import { createHttpApp } from './http.ts';
import { Observer } from './observer.ts';
import { MessageStore } from './store.ts';

const WEB_ROOT = resolve(import.meta.dirname, '../dist/web');

export async function startApp(config: Config): Promise<{ url: string; stop(): Promise<void> }> {
  const gateway = createGateway({ projectId: config.projectId, emulatorHost: config.emulatorHost });
  const store = new MessageStore(config);
  const observer = new Observer(gateway, store, config);
  const app = createHttpApp(observer, WEB_ROOT);

  let server: Server;
  try {
    server = await new Promise<Server>((resolveListen, reject) => {
      const s = serve({ fetch: app.fetch, port: config.port, hostname: '127.0.0.1' }, () =>
        resolveListen(s),
      ) as Server;
      s.once('error', reject);
    });
  } catch (e) {
    await gateway.close().catch(() => {});
    throw e;
  }
  observer.start();

  const address = server.address();
  const port = typeof address === 'object' && address ? address.port : config.port;
  return {
    url: `http://127.0.0.1:${port}`,
    async stop() {
      // Taps first, while the emulator can still be asked to delete them.
      await observer.stop();
      await gateway.close().catch(() => {});
      // Open SSE streams would otherwise keep the HTTP server, and so the process, alive.
      await new Promise<void>((r) => {
        server.close(() => r());
        server.closeAllConnections();
      });
    },
  };
}
