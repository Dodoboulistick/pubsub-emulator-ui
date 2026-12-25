// In-process fake of the Pub/Sub emulator: just enough of google.pubsub.v1 for the end-to-end tests.
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import * as grpc from '@grpc/grpc-js';
import * as protoLoader from '@grpc/proto-loader';

const require = createRequire(import.meta.url);
// Package.json files of these packages are not exported, so resolve the main entry and walk to ../protos.
const protoDirs = ['@google-cloud/pubsub', 'google-gax'].map((p) =>
  join(dirname(require.resolve(p)), '../protos'),
);

const definition = protoLoader.loadSync('google/pubsub/v1/pubsub.proto', {
  keepCase: false,
  longs: String,
  enums: String,
  defaults: true,
  oneofs: true,
  includeDirs: protoDirs,
});
// biome-ignore lint/suspicious/noExplicitAny: the generated package object is untyped
const pkg = grpc.loadPackageDefinition(definition) as any;
const v1 = pkg.google.pubsub.v1;

const DELETED_TOPIC = '_deleted-topic_';

type Attributes = Record<string, string>;
type PubsubMessage = {
  data: Buffer;
  attributes: Attributes;
  messageId: string;
  publishTime: { seconds: string; nanos: number };
  orderingKey: string;
};
type Received = { ackId: string; message: PubsubMessage; deliveryAttempt: number };
type Duration = { seconds: string; nanos: number } | null;
/** What a client may configure on a subscription, stored and returned as the emulator does. */
type SubscriptionConfig = {
  pushConfig: { pushEndpoint: string } | null;
  filter: string;
  deadLetterPolicy: { deadLetterTopic: string; maxDeliveryAttempts: number } | null;
  retryPolicy: { minimumBackoff: Duration; maximumBackoff: Duration } | null;
  retainAckedMessages: boolean;
  expirationPolicy: { ttl: Duration } | null;
};
type Sub = SubscriptionConfig & {
  name: string;
  topic: string;
  ackDeadlineSeconds: number;
  enableMessageOrdering: boolean;
  queue: Received[];
  outstanding: Map<string, Received>;
  streams: Set<Stream>;
};
type Stream = grpc.ServerDuplexStream<{ subscription?: string; ackIds?: string[] }, unknown>;

function fail(code: grpc.status, message: string): grpc.ServiceError {
  return Object.assign(new Error(message), { code, details: message, metadata: new grpc.Metadata() });
}

export type FakeEmulator = { port: number; host: string; stop(): Promise<void> };

/** Pass a port to restart an emulator on the address a previous one used; message IDs start again at 1. */
export async function startFakeEmulator(
  listenPort = 0,
  options: {
    deleteDelayMs?: number;
    /** Called for every publish, which is then refused with what it returns. */
    refusePublish?: () => { code: grpc.status; message: string };
  } = {},
): Promise<FakeEmulator> {
  const topics = new Map<string, { name: string }>();
  const subs = new Map<string, Sub>();
  let nextMessageId = 1;
  let nextAckId = 1;

  function flush(sub: Sub): void {
    const stream = [...sub.streams][0];
    if (!stream || sub.queue.length === 0) return;
    const batch = sub.queue.splice(0, sub.queue.length);
    for (const r of batch) sub.outstanding.set(r.ackId, r);
    stream.write({
      receivedMessages: batch,
      acknowledgeConfirmation: null,
      modifyAckDeadlineConfirmation: null,
      subscriptionProperties: {
        exactlyOnceDeliveryEnabled: false,
        messageOrderingEnabled: sub.enableMessageOrdering,
      },
    });
  }

  /** Real emulators page their listings; so does the fake, 100 at a time unless the client asks for less. */
  function paginate<T>(all: T[], req: { pageSize: number; pageToken: string }): { items: T[]; next: string } {
    const size = req.pageSize > 0 ? Math.min(req.pageSize, 100) : 100;
    const from = req.pageToken ? Number(req.pageToken) : 0;
    const items = all.slice(from, from + size);
    return { items, next: from + size < all.length ? String(from + size) : '' };
  }

  type Unary<Req, Res> = (call: { request: Req }) => Res;
  function unary<Req, Res>(fn: Unary<Req, Res>): grpc.handleUnaryCall<Req, Res> {
    return (call, callback) => {
      try {
        callback(null, fn(call));
      } catch (e) {
        callback(e as grpc.ServiceError);
      }
    };
  }

  const publisher = {
    createTopic: unary<{ name: string }, { name: string }>(({ request }) => {
      if (topics.has(request.name)) throw fail(grpc.status.ALREADY_EXISTS, 'topic exists');
      topics.set(request.name, { name: request.name });
      return { name: request.name };
    }),
    getTopic: unary<{ topic: string }, { name: string }>(({ request }) => {
      const t = topics.get(request.topic);
      if (!t) throw fail(grpc.status.NOT_FOUND, 'topic not found');
      return t;
    }),
    listTopics: unary<
      { project: string; pageSize: number; pageToken: string },
      { topics: { name: string }[]; nextPageToken: string }
    >(({ request }) => {
      const all = [...topics.values()].filter((t) => t.name.startsWith(`${request.project}/`));
      const page = paginate(all, request);
      return { topics: page.items, nextPageToken: page.next };
    }),
    deleteTopic: unary<{ topic: string }, Record<string, never>>(({ request }) => {
      if (!topics.delete(request.topic)) throw fail(grpc.status.NOT_FOUND, 'topic not found');
      for (const s of subs.values()) if (s.topic === request.topic) s.topic = DELETED_TOPIC;
      return {};
    }),
    publish: unary<
      { topic: string; messages: { data: Buffer; attributes: Attributes; orderingKey: string }[] },
      { messageIds: string[] }
    >(({ request }) => {
      if (options.refusePublish) {
        const { code, message } = options.refusePublish();
        throw fail(code, message);
      }
      if (!topics.has(request.topic)) throw fail(grpc.status.NOT_FOUND, 'topic not found');
      const ids: string[] = [];
      for (const m of request.messages) {
        const messageId = String(nextMessageId++);
        ids.push(messageId);
        const now = Date.now();
        for (const sub of subs.values()) {
          if (sub.topic !== request.topic) continue;
          sub.queue.push({
            ackId: `ack-${nextAckId++}`,
            deliveryAttempt: 0,
            message: {
              data: m.data,
              attributes: m.attributes,
              messageId,
              orderingKey: m.orderingKey,
              publishTime: { seconds: String(Math.floor(now / 1000)), nanos: (now % 1000) * 1e6 },
            },
          });
          flush(sub);
        }
      }
      return { messageIds: ids };
    }),
  };

  const subscriber = {
    createSubscription: unary<
      {
        name: string;
        topic: string;
        ackDeadlineSeconds: number;
        enableMessageOrdering: boolean;
      } & Partial<SubscriptionConfig>,
      ReturnType<typeof view>
    >(({ request }) => {
      if (subs.has(request.name)) throw fail(grpc.status.ALREADY_EXISTS, 'subscription exists');
      if (!topics.has(request.topic)) throw fail(grpc.status.NOT_FOUND, 'topic not found');
      // Not a filter parser: enough to have one filter that is refused.
      if ((request.filter?.split('"').length ?? 1) % 2 === 0) {
        throw fail(grpc.status.INVALID_ARGUMENT, 'invalid filter: unbalanced double quotes');
      }
      const sub: Sub = {
        name: request.name,
        topic: request.topic,
        ackDeadlineSeconds: request.ackDeadlineSeconds || 10,
        enableMessageOrdering: request.enableMessageOrdering,
        pushConfig: request.pushConfig?.pushEndpoint ? request.pushConfig : null,
        filter: request.filter ?? '',
        deadLetterPolicy: request.deadLetterPolicy?.deadLetterTopic ? request.deadLetterPolicy : null,
        retryPolicy: request.retryPolicy ?? null,
        retainAckedMessages: request.retainAckedMessages ?? false,
        expirationPolicy: request.expirationPolicy ?? null,
        queue: [],
        outstanding: new Map(),
        streams: new Set(),
      };
      subs.set(sub.name, sub);
      return view(sub);
    }),
    getSubscription: unary<{ subscription: string }, ReturnType<typeof view>>(({ request }) => {
      const s = subs.get(request.subscription);
      if (!s) throw fail(grpc.status.NOT_FOUND, 'subscription not found');
      return view(s);
    }),
    listSubscriptions: unary<
      { project: string; pageSize: number; pageToken: string },
      { subscriptions: ReturnType<typeof view>[]; nextPageToken: string }
    >(({ request }) => {
      const all = [...subs.values()].filter((s) => s.name.startsWith(`${request.project}/`));
      const page = paginate(all, request);
      return { subscriptions: page.items.map(view), nextPageToken: page.next };
    }),
    deleteSubscription: ((call, callback) => {
      const run = () => {
        const s = subs.get(call.request.subscription);
        if (!s) return callback(fail(grpc.status.NOT_FOUND, 'subscription not found'));
        subs.delete(call.request.subscription);
        for (const st of s.streams) st.end();
        callback(null, {});
      };
      // A slow emulator makes a cleanup that takes long enough to be interrupted.
      if (options.deleteDelayMs) setTimeout(run, options.deleteDelayMs);
      else run();
    }) as grpc.handleUnaryCall<{ subscription: string }, Record<string, never>>,
    acknowledge: unary<{ subscription: string; ackIds: string[] }, Record<string, never>>(({ request }) => {
      const s = subs.get(request.subscription);
      if (!s) throw fail(grpc.status.NOT_FOUND, 'subscription not found');
      for (const id of request.ackIds) s.outstanding.delete(id);
      return {};
    }),
    modifyAckDeadline: unary<{ subscription: string }, Record<string, never>>(({ request }) => {
      if (!subs.has(request.subscription)) throw fail(grpc.status.NOT_FOUND, 'subscription not found');
      return {};
    }),
    streamingPull: (call: Stream) => {
      let sub: Sub | undefined;
      call.on('data', (req: { subscription?: string; ackIds?: string[] }) => {
        if (!sub && req.subscription) {
          sub = subs.get(req.subscription);
          if (!sub) {
            call.emit('error', fail(grpc.status.NOT_FOUND, 'subscription not found'));
            return;
          }
          sub.streams.add(call);
          call.write({
            receivedMessages: [],
            acknowledgeConfirmation: null,
            modifyAckDeadlineConfirmation: null,
            subscriptionProperties: {
              exactlyOnceDeliveryEnabled: false,
              messageOrderingEnabled: sub.enableMessageOrdering,
            },
          });
          flush(sub);
        }
        if (sub) for (const id of req.ackIds ?? []) sub.outstanding.delete(id);
      });
      const release = () => {
        if (!sub) return;
        sub.streams.delete(call);
        // Unacked messages go back to the queue, like a real redelivery.
        sub.queue.unshift(...sub.outstanding.values());
        sub.outstanding.clear();
      };
      call.on('end', () => {
        release();
        call.end();
      });
      call.on('close', release);
      call.on('error', release);
    },
  };

  function view(s: Sub) {
    return {
      name: s.name,
      topic: s.topic,
      ackDeadlineSeconds: s.ackDeadlineSeconds,
      enableMessageOrdering: s.enableMessageOrdering,
      pushConfig: s.pushConfig,
      filter: s.filter,
      deadLetterPolicy: s.deadLetterPolicy,
      retryPolicy: s.retryPolicy,
      retainAckedMessages: s.retainAckedMessages,
      expirationPolicy: s.expirationPolicy,
    };
  }

  const server = new grpc.Server();
  server.addService(v1.Publisher.service, publisher as unknown as grpc.UntypedServiceImplementation);
  server.addService(v1.Subscriber.service, subscriber as unknown as grpc.UntypedServiceImplementation);
  const port = await new Promise<number>((resolve, reject) => {
    server.bindAsync(`127.0.0.1:${listenPort}`, grpc.ServerCredentials.createInsecure(), (err, p) =>
      err ? reject(err) : resolve(p),
    );
  });
  return {
    port,
    host: `127.0.0.1:${port}`,
    async stop() {
      server.forceShutdown();
    },
  };
}
