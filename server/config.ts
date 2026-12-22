import { parseArgs } from 'node:util';

export class ConfigError extends Error {}

export type Config = {
  emulatorHost: string;
  projectId: string;
  port: number;
  maxMessages: number;
  maxBytes: number;
  /** Where the project ID came from, for the startup log. */
  projectIdSource?: string;
};

const DEFAULTS = {
  emulatorHost: 'localhost:8085',
  projectId: 'local-project',
  port: 4780,
  maxMessages: 1000,
  maxBytes: 16 * 1024 * 1024,
};
const DEFAULT_EMULATOR_PORT = 8085;

function nonEmpty(v: string | undefined): string | undefined {
  return v === undefined || v === '' ? undefined : v;
}

function parsePort(raw: string, what: string, min: number): number {
  if (!/^\d{1,5}$/.test(raw)) throw new ConfigError(`${what} must be a whole number, got "${raw}".`);
  const n = Number(raw);
  if (n < min || n > 65535) throw new ConfigError(`${what} must be between ${min} and 65535, got "${raw}".`);
  return n;
}

function parsePositiveInt(raw: string, what: string): number {
  if (!/^\d+$/.test(raw) || Number(raw) < 1 || !Number.isSafeInteger(Number(raw))) {
    throw new ConfigError(`${what} must be a positive whole number, got "${raw}".`);
  }
  return Number(raw);
}

function isLoopbackV4(host: string): boolean {
  const m = /^127\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  return m?.slice(1).every((o) => Number(o) <= 255) ?? false;
}

/** Accept only a loopback emulator. Compares the parsed hostname exactly, never by prefix or substring. */
function normalizeEmulatorHost(raw: string): string {
  const refuse = (): never => {
    throw new ConfigError(
      `Refusing emulator host "${raw}": only a local emulator is supported (localhost, 127.0.0.0/8 or [::1]).`,
    );
  };
  let rest = raw.trim();
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(rest)) {
    if (!/^http:\/\//i.test(rest)) refuse();
    rest = rest.replace(/^http:\/\//i, '');
  }
  rest = rest.replace(/\/+$/, '');

  let host: string;
  let portRaw: string | undefined;
  if (rest.startsWith('[')) {
    const m = /^\[([^\]]+)\](?::(.*))?$/.exec(rest);
    if (!m) return refuse();
    host = `[${m[1]}]`;
    portRaw = m[2];
  } else {
    const parts = rest.split(':');
    if (parts.length > 2) return refuse();
    host = parts[0] ?? '';
    portRaw = parts[1];
  }
  host = host.toLowerCase();

  let normalized: string;
  if (host === 'localhost' || isLoopbackV4(host)) normalized = host;
  else if (host === '[::1]') normalized = 'localhost';
  else return refuse();

  let port = DEFAULT_EMULATOR_PORT;
  if (portRaw !== undefined) {
    if (!/^\d{1,5}$/.test(portRaw) || Number(portRaw) < 1 || Number(portRaw) > 65535) return refuse();
    port = Number(portRaw);
  }
  return `${normalized}:${port}`;
}

export function loadConfig(argv: string[], env: NodeJS.ProcessEnv): Config {
  let values: Record<string, string | undefined>;
  try {
    values = parseArgs({
      args: argv,
      strict: true,
      allowPositionals: false,
      options: {
        'emulator-host': { type: 'string' },
        project: { type: 'string' },
        port: { type: 'string' },
        'max-messages': { type: 'string' },
        'max-bytes': { type: 'string' },
      },
    }).values;
  } catch (e) {
    throw new ConfigError(e instanceof Error ? e.message : String(e));
  }

  const projectCandidates: [string, string | undefined][] = [
    ['--project', values.project],
    ['PUBSUB_PROJECT_ID', env.PUBSUB_PROJECT_ID],
    ['GOOGLE_CLOUD_PROJECT', env.GOOGLE_CLOUD_PROJECT],
    ['GCLOUD_PROJECT', env.GCLOUD_PROJECT],
  ];
  const project = projectCandidates.find(([, v]) => nonEmpty(v) !== undefined);

  const portRaw = nonEmpty(values.port) ?? nonEmpty(env.PUBSUB_UI_PORT);
  const maxMessagesRaw = nonEmpty(values['max-messages']);
  const maxBytesRaw = nonEmpty(values['max-bytes']);

  return {
    emulatorHost: normalizeEmulatorHost(
      nonEmpty(values['emulator-host']) ?? nonEmpty(env.PUBSUB_EMULATOR_HOST) ?? DEFAULTS.emulatorHost,
    ),
    projectId: project?.[1] ?? DEFAULTS.projectId,
    projectIdSource: project?.[0] ?? 'default',
    port: portRaw === undefined ? DEFAULTS.port : parsePort(portRaw, 'UI port', 0),
    maxMessages:
      maxMessagesRaw === undefined
        ? DEFAULTS.maxMessages
        : parsePositiveInt(maxMessagesRaw, '--max-messages'),
    maxBytes: maxBytesRaw === undefined ? DEFAULTS.maxBytes : parsePositiveInt(maxBytesRaw, '--max-bytes'),
  };
}
