import { PubSub } from '@google-cloud/pubsub';
import type { LiveEvents, SubscriptionDto } from '../shared/types.ts';
import { startFakeEmulator } from './fake-emulator.ts';

export type Target = {
  host: string;
  projectId: string;
  admin: PubSub;
  real: boolean;
  stop(): Promise<void>;
};

/** Real emulator when E2E_EMULATOR_HOST is set, otherwise the in-process fake. */
export async function startTarget(): Promise<Target> {
  const projectId = `test-${Math.random().toString(36).slice(2, 10)}`;
  const envHost = process.env.E2E_EMULATOR_HOST;
  const fake = envHost ? undefined : await startFakeEmulator();
  const host = envHost ?? (fake as NonNullable<typeof fake>).host;
  const admin = new PubSub({ projectId, apiEndpoint: host });
  return {
    host,
    projectId,
    admin,
    real: Boolean(envHost),
    async stop() {
      await admin.close();
      await fake?.stop();
    },
  };
}

export type SseEvent = { event: string; data: unknown };

export type EventsReader = {
  events: SseEvent[];
  close(): void;
};

/** Read an SSE endpoint with fetch and collect parsed events. */
export async function openEvents(url: string): Promise<EventsReader> {
  const ctrl = new AbortController();
  const res = await fetch(url, { signal: ctrl.signal });
  if (!res.ok || !res.body) throw new Error(`SSE ${url} answered ${res.status}`);
  const events: SseEvent[] = [];
  const decoder = new TextDecoder();
  let buf = '';
  (async () => {
    try {
      for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
        buf += decoder.decode(chunk, { stream: true });
        let i = buf.indexOf('\n\n');
        while (i >= 0) {
          const block = buf.slice(0, i);
          buf = buf.slice(i + 2);
          let event = 'message';
          const data: string[] = [];
          for (const line of block.split('\n')) {
            if (line.startsWith('event:')) event = line.slice(6).trim();
            else if (line.startsWith('data:')) data.push(line.slice(5).trimStart());
          }
          if (data.length) events.push({ event, data: JSON.parse(data.join('\n')) });
          i = buf.indexOf('\n\n');
        }
      }
    } catch {
      // aborted
    }
  })();
  return { events, close: () => ctrl.abort() };
}

export async function waitFor<T>(
  probe: () => T | undefined | false,
  timeoutMs = 2000,
  what = 'condition',
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const v = probe();
    if (v) return v;
    await new Promise((r) => setTimeout(r, 20));
  }
  throw new Error(`Timed out after ${timeoutMs} ms waiting for ${what}`);
}

export type { LiveEvents };

/** A subscription as the gateway lists it: a plain pull subscription unless `over` says otherwise. */
export function sub(
  id: string,
  topicId: string | null,
  over: Partial<SubscriptionDto> = {},
): SubscriptionDto {
  return {
    id,
    topicId,
    pushEndpoint: null,
    ackDeadlineSeconds: 10,
    ordering: false,
    filter: null,
    deadLetterTopic: null,
    maxDeliveryAttempts: null,
    retryMinSeconds: null,
    retryMaxSeconds: null,
    retainAcked: false,
    expirationSeconds: null,
    ...over,
  };
}
