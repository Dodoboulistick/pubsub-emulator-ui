import { startApp } from './app.ts';
import { ConfigError, loadConfig } from './config.ts';

function die(message: string): never {
  console.error(message);
  process.exit(1);
}

let config: ReturnType<typeof loadConfig>;
try {
  config = loadConfig(process.argv.slice(2), process.env);
} catch (e) {
  if (e instanceof ConfigError) die(e.message);
  throw e;
}

let app: Awaited<ReturnType<typeof startApp>>;
try {
  app = await startApp(config);
} catch (e) {
  if (e instanceof Error && 'code' in e && e.code === 'EADDRINUSE') {
    die(`Port ${config.port} is already in use. Pick another one with --port.`);
  }
  throw e;
}

console.log(
  `Pub/Sub UI ${app.url}  emulator ${config.emulatorHost}  project ${config.projectId} (from ${config.projectIdSource ?? 'default'})`,
);

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => {
    void app.stop().finally(() => process.exit(0));
  });
}
