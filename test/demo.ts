// One command that runs a fake emulator, steady traffic and the UI, so the dashboard can be watched
// without Java or gcloud: `npm run demo -- --rate 50`. Ctrl+C stops everything.
import { parseArgs } from 'node:util';
import { PubSub } from '@google-cloud/pubsub';
import { startApp } from '../server/app.ts';
import { startFakeEmulator } from './fake-emulator.ts';

const NAMES = ['orders.created', 'orders.paid', 'users.signup', 'emails.send', 'audit.log'];
// Uneven on purpose: some topics are busy and some are quiet.
const WEIGHTS = [8, 5, 3, 2, 1];
const TICK_MS = 100;

let values: { rate?: string; topics?: string; port?: string };
try {
  values = parseArgs({
    options: { rate: { type: 'string' }, topics: { type: 'string' }, port: { type: 'string' } },
    strict: true,
    allowPositionals: false,
  }).values;
} catch (e) {
  console.error(e instanceof Error ? e.message : String(e));
  process.exit(1);
}

function whole(raw: string | undefined, fallback: number, what: string, min: number, max: number): number {
  if (raw === undefined) return fallback;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < min || n > max) {
    console.error(`${what} must be a whole number from ${min} to ${max}, got "${raw}".`);
    process.exit(1);
  }
  return n;
}

const rate = whole(values.rate, 20, '--rate', 0, 5000);
const topicCount = whole(values.topics, 5, '--topics', 1, 50);
const uiPort = whole(values.port, 4780, '--port', 0, 65535);

const topicNames = Array.from({ length: topicCount }, (_, i) => NAMES[i] ?? `demo.topic-${i + 1}`);
const weights = topicNames.map((_, i) => WEIGHTS[i] ?? 1);
const totalWeight = weights.reduce((a, b) => a + b, 0);

function pickTopic(): number {
  let r = Math.random() * totalWeight;
  for (const [i, w] of weights.entries()) {
    r -= w;
    if (r < 0) return i;
  }
  return 0;
}

const pick = <T>(list: T[]): T => list[Math.floor(Math.random() * list.length)] as T;

type Payload = { data: Buffer; attributes: Record<string, string> };

function bigDocument(): Buffer {
  // Over 20 KB, to see the truncated preview.
  const items = Array.from({ length: 400 }, (_, i) => ({ index: i, note: 'x'.repeat(40), ok: i % 2 === 0 }));
  return Buffer.from(JSON.stringify({ kind: 'big', items }));
}
const BIG = bigDocument();

function payload(): Payload {
  const r = Math.random();
  const source = pick(['checkout', 'billing', 'mobile', 'cron']);
  if (r < 0.55) {
    return {
      data: Buffer.from(
        JSON.stringify({
          id: Math.floor(Math.random() * 1e6),
          status: pick(['new', 'paid', 'failed']),
          amount: Math.round(Math.random() * 10_000) / 100,
        }),
      ),
      attributes: { source, version: '2' },
    };
  }
  if (r < 0.7) return { data: Buffer.from(`plain text event ${Date.now()}`), attributes: { source } };
  if (r < 0.8) {
    // Not valid UTF-8, so the UI has to fall back to base64.
    return {
      data: Buffer.from([
        0xff,
        0xfe,
        0x00,
        0x80,
        ...Array.from({ length: 8 }, () => Math.floor(Math.random() * 256)),
      ]),
      attributes: {},
    };
  }
  if (r < 0.9) return { data: Buffer.alloc(0), attributes: { source, reason: 'attributes only' } };
  if (r < 0.92) return { data: BIG, attributes: { source } };
  return {
    data: Buffer.from(JSON.stringify({ ordered: true, n: Math.floor(Math.random() * 100) })),
    attributes: { source },
  };
}

const emulator = await startFakeEmulator();
const projectId = 'demo-project';
const admin = new PubSub({ projectId, apiEndpoint: emulator.host });
const topics = topicNames.map((name) => admin.topic(name, { messageOrdering: true }));
for (const t of topics) await t.create();

// One user subscription with a consumer that acks, like an app under test.
const [worker] = await (topics[0] as (typeof topics)[number]).createSubscription('orders-worker');
worker.on('message', (m) => m.ack());
worker.on('error', () => {});

// More subscriptions with every kind of config, so the Topics and Subscriptions screens have something
// to show: a push one, a filtered one, and one with a dead-letter topic and a retry policy. The fake
// emulator does not push or filter, so the pull ones just ack what they get.
const extras: { close(): Promise<void> }[] = [];
const [first, second, third] = topics;
const lastTopic = topics[topics.length - 1] as (typeof topics)[number];
if (first) {
  await first.createSubscription('orders-webhook', {
    pushEndpoint: 'http://localhost:9000/hooks/orders',
    ackDeadlineSeconds: 60,
  });
}
if (second) {
  const [filtered] = await second.createSubscription('payments-refunds', {
    filter: 'attributes.source = "billing" AND hasPrefix(attributes.version, "2")',
    enableMessageOrdering: true,
  });
  filtered.on('message', (m) => m.ack());
  filtered.on('error', () => {});
  extras.push(filtered);
}
if (third) {
  const [retrying] = await third.createSubscription('signup-welcome', {
    ackDeadlineSeconds: 30,
    deadLetterPolicy: { deadLetterTopic: lastTopic.name, maxDeliveryAttempts: 5 },
    retryPolicy: { minimumBackoff: { seconds: 10 }, maximumBackoff: { seconds: 600 } },
    expirationPolicy: { ttl: { seconds: 86_400 * 31 } },
  });
  retrying.on('message', (m) => m.ack());
  retrying.on('error', () => {});
  extras.push(retrying);
}

const app = await startApp({
  emulatorHost: emulator.host,
  projectId,
  port: uiPort,
  maxMessages: 1000,
  maxBytes: 16 * 1024 * 1024,
});

let budget = 0;
let sent = 0;
let warned = false;
const publisher = setInterval(() => {
  budget += (rate * TICK_MS) / 1000;
  while (budget >= 1) {
    budget -= 1;
    const topic = topics[pickTopic()] as (typeof topics)[number];
    const p = payload();
    // About one message in ten carries an ordering key.
    const orderingKey =
      p.data.length > 0 && Math.random() < 0.1 ? pick(['user-1', 'user-2', 'order-77']) : undefined;
    topic
      .publishMessage({ data: p.data, attributes: p.attributes, orderingKey })
      .then(() => {
        sent++;
      })
      .catch((e: unknown) => {
        if (!warned) {
          warned = true;
          console.warn(`demo: publish failed: ${e instanceof Error ? e.message : String(e)}`);
        }
        // An ordering key stays failed until resumed.
        if (orderingKey) topic.resumePublishing(orderingKey);
      });
  }
}, TICK_MS);

console.log(`Pub/Sub UI demo: ${app.url}`);
console.log(
  `fake emulator ${emulator.host}, ${topicCount} topics, about ${rate} messages per second. Ctrl+C stops it.`,
);

let stopping = false;
async function stop(): Promise<void> {
  if (stopping) return;
  stopping = true;
  // A stuck shutdown must not hold Ctrl+C hostage.
  setTimeout(() => process.exit(0), 5000).unref();
  clearInterval(publisher);
  await worker.close().catch(() => {});
  await Promise.all(extras.map((s) => s.close().catch(() => {})));
  await app.stop().catch(() => {});
  await admin.close().catch(() => {});
  await emulator.stop().catch(() => {});
  console.log(`demo stopped after ${sent} messages`);
  process.exit(0);
}
process.on('SIGINT', () => void stop());
process.on('SIGTERM', () => void stop());
