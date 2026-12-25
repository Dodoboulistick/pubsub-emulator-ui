// The only module that imports @google-cloud/pubsub. Everything else talks to the Gateway interface.
import { createHash } from 'node:crypto';
import { PubSub } from '@google-cloud/pubsub';
import { TAP_PREFIX } from '../shared/rules.ts';
import type { CreateSubscriptionRequest, SubscriptionDto } from '../shared/types.ts';

export { TAP_PREFIX };

const MAX_NAME = 255;
const ADMIN = { timeout: 2000, maxRetries: 0 };
const ALREADY_EXISTS = 6;
const NOT_FOUND = 5;
const DELETED_TOPIC = '_deleted-topic_';

export type ReceivedMessage = {
  messageId: string;
  publishTime: Date;
  orderingKey: string;
  attributes: Record<string, string>;
  data: Buffer;
};

export type TapStream = { close(): Promise<void> };

/** A message to publish. An empty ordering key means none. */
export type OutgoingMessage = { data: Buffer; attributes: Record<string, string>; orderingKey: string };

export interface Gateway {
  listTopicIds(): Promise<string[]>;
  /** Every subscription, the app's own taps included; tell them apart with isTap. */
  listSubscriptions(): Promise<SubscriptionDto[]>;
  createTap(topicId: string): Promise<void>;
  deleteTap(tapId: string): Promise<void>;
  openTap(tapId: string, onMessage: (m: ReceivedMessage) => void, onError: (e: Error) => void): TapStream;
  /** Publishes one message and returns its ID. */
  publish(topicId: string, message: OutgoingMessage): Promise<string>;
  createTopic(topicId: string): Promise<void>;
  /** Deletes a topic, not its subscriptions. One that is already gone counts as deleted. */
  deleteTopic(topicId: string): Promise<void>;
  /** Creates a subscription of the user's with the options that are set, and no others. */
  createSubscription(request: CreateSubscriptionRequest): Promise<void>;
  /** Deletes a subscription of the user's, never a tap. One that is already gone counts as deleted. */
  deleteSubscription(id: string): Promise<void>;
  close(): Promise<void>;
}

export function isTap(id: string): boolean {
  return id.startsWith(TAP_PREFIX);
}

export function tapName(topicId: string): string {
  const full = TAP_PREFIX + topicId;
  if (full.length <= MAX_NAME) return full;
  const hash = createHash('sha256').update(topicId).digest('hex').slice(0, 12);
  return `${full.slice(0, MAX_NAME - 13)}-${hash}`;
}

function lastSegment(name: string): string {
  return name.slice(name.lastIndexOf('/') + 1);
}

/** Seconds of a Duration whose `seconds` may be a number, a string or a Long; null when absent or zero. */
function durationSeconds(d: { seconds?: unknown; nanos?: unknown } | null | undefined): number | null {
  if (!d) return null;
  const n = Number(d.seconds ?? 0);
  return Number.isFinite(n) && n > 0 ? n : null;
}

/** The short ID of a topic in this project, the whole resource name of one in another project. */
function topicRef(name: string | null | undefined, projectId: string): string | null {
  if (!name) return null;
  const prefix = `projects/${projectId}/topics/`;
  return name.startsWith(prefix) ? name.slice(prefix.length) : name;
}

type Metadata = {
  name?: string | null;
  topic?: string | null;
  pushConfig?: { pushEndpoint?: string | null } | null;
  ackDeadlineSeconds?: number | null;
  enableMessageOrdering?: boolean | null;
  filter?: string | null;
  deadLetterPolicy?: { deadLetterTopic?: string | null; maxDeliveryAttempts?: number | null } | null;
  retryPolicy?: { minimumBackoff?: unknown; maximumBackoff?: unknown } | null;
  retainAckedMessages?: boolean | null;
  expirationPolicy?: { ttl?: { seconds?: unknown } | null } | null;
};

/**
 * What the emulator returned for one subscription, with everything it left out or left empty as null.
 * Durations arrive as objects whose seconds are strings.
 */
export function toSubscriptionDto(
  name: string,
  meta: Metadata | undefined,
  projectId: string,
): SubscriptionDto {
  const m = meta ?? {};
  const topic = m.topic;
  const dead = m.deadLetterPolicy;
  const deadLetter = topicRef(dead?.deadLetterTopic, projectId);
  const attempts = Number(dead?.maxDeliveryAttempts ?? 0);
  const retry = m.retryPolicy;
  const ack = Number(m.ackDeadlineSeconds ?? 0);
  return {
    id: lastSegment(name),
    topicId: topic && lastSegment(topic) !== DELETED_TOPIC ? lastSegment(topic) : null,
    pushEndpoint: m.pushConfig?.pushEndpoint || null,
    ackDeadlineSeconds: ack > 0 ? ack : null,
    ordering: m.enableMessageOrdering === true,
    filter: m.filter || null,
    deadLetterTopic: deadLetter,
    maxDeliveryAttempts: deadLetter !== null && attempts > 0 ? attempts : null,
    retryMinSeconds: durationSeconds(retry?.minimumBackoff as never),
    retryMaxSeconds: durationSeconds(retry?.maximumBackoff as never),
    retainAcked: m.retainAckedMessages === true,
    expirationSeconds: durationSeconds(m.expirationPolicy?.ttl),
  };
}

function assertTap(tapId: string): void {
  if (!isTap(tapId)) {
    throw new Error(`Refusing to touch subscription "${tapId}": not an app-owned tap`);
  }
}

/** A slash would make the client read an ID as a full resource name, which can name another project. */
function assertShortId(id: string): void {
  if (id.includes('/')) throw new Error(`Refusing the ID "${id}": it contains a slash`);
}

function codeOf(e: unknown): number | undefined {
  return typeof e === 'object' && e !== null && 'code' in e ? (e as { code?: number }).code : undefined;
}

export function createGateway(opts: { projectId: string; emulatorHost: string }): Gateway {
  // google-gax forwards every "grpc.*" key to grpc-js; ClientConfig does not declare them.
  const clientOptions = {
    projectId: opts.projectId,
    apiEndpoint: opts.emulatorHost,
    'grpc.initial_reconnect_backoff_ms': 500,
    'grpc.max_reconnect_backoff_ms': 1000,
  };
  const pubsub = new PubSub(clientOptions);
  if (!pubsub.isEmulator) {
    throw new Error(
      `The Pub/Sub client for "${opts.emulatorHost}" did not enter emulator mode; refusing to continue.`,
    );
  }

  return {
    async listTopicIds() {
      const [topics] = await pubsub.getTopics({ autoPaginate: true, gaxOpts: ADMIN });
      return topics.map((t) => lastSegment(t.name));
    },

    async listSubscriptions() {
      const [subs] = await pubsub.getSubscriptions({ autoPaginate: true, gaxOpts: ADMIN });
      return subs.map((s) => toSubscriptionDto(s.name, s.metadata as Metadata | undefined, opts.projectId));
    },

    async createTap(topicId) {
      try {
        await pubsub.topic(topicId).createSubscription(tapName(topicId), {
          enableMessageOrdering: true,
          gaxOpts: ADMIN,
        });
      } catch (e) {
        if (codeOf(e) !== ALREADY_EXISTS) throw e;
      }
    },

    async deleteTap(tapId) {
      assertTap(tapId);
      try {
        await pubsub.subscription(tapId).delete(ADMIN);
      } catch (e) {
        if (codeOf(e) !== NOT_FOUND) throw e;
      }
    },

    openTap(tapId, onMessage, onError) {
      assertTap(tapId);
      const sub = pubsub.subscription(tapId, { streamingOptions: { maxStreams: 1 } });
      sub.on('message', (m) => {
        onMessage({
          messageId: m.id,
          publishTime: m.publishTime,
          orderingKey: m.orderingKey ?? '',
          attributes: { ...m.attributes },
          data: m.data,
        });
        m.ack();
      });
      sub.on('error', (e: Error) => onError(e));
      return {
        async close() {
          sub.removeAllListeners();
          sub.on('error', () => {});
          await sub.close();
        },
      };
    },

    async publish(topicId, message) {
      // A new Topic, so a new publisher, for every call: one that failed an ordered publish refuses that
      // ordering key from then on. And no retry, because a retry could deliver the message twice.
      const topic = pubsub.topic(topicId, {
        messageOrdering: true,
        batching: { maxMessages: 1 },
        // `maxRetries: 0` would not do: google-gax then answers a retryable code with an error of its own.
        gaxOpts: { timeout: 5000, retry: null },
      });
      return topic.publishMessage({
        data: message.data,
        attributes: message.attributes,
        ...(message.orderingKey === '' ? {} : { orderingKey: message.orderingKey }),
      });
    },

    async createTopic(topicId) {
      assertShortId(topicId);
      await pubsub.createTopic(topicId, ADMIN);
    },

    async deleteTopic(topicId) {
      assertShortId(topicId);
      try {
        await pubsub.topic(topicId).delete(ADMIN);
      } catch (e) {
        if (codeOf(e) !== NOT_FOUND) throw e;
      }
    },

    async createSubscription(request) {
      const { name, topicId, pushEndpoint, ackDeadlineSeconds, filter, deadLetterTopic } = request;
      const { maxDeliveryAttempts, retryMinSeconds: min, retryMaxSeconds: max } = request;
      for (const id of [name, topicId, deadLetterTopic ?? '']) assertShortId(id);
      if (isTap(name)) throw new Error(`Refusing to create "${name}": the name is reserved for taps`);
      await pubsub.topic(topicId).createSubscription(name, {
        ...(pushEndpoint === undefined ? {} : { pushConfig: { pushEndpoint } }),
        ...(ackDeadlineSeconds === undefined ? {} : { ackDeadlineSeconds }),
        ...(request.ordering ? { enableMessageOrdering: true } : {}),
        ...(filter === undefined ? {} : { filter }),
        ...(deadLetterTopic === undefined
          ? {}
          : {
              deadLetterPolicy: {
                deadLetterTopic: `projects/${opts.projectId}/topics/${deadLetterTopic}`,
                maxDeliveryAttempts,
              },
            }),
        ...(min === undefined && max === undefined
          ? {}
          : {
              retryPolicy: {
                ...(min === undefined ? {} : { minimumBackoff: { seconds: min } }),
                ...(max === undefined ? {} : { maximumBackoff: { seconds: max } }),
              },
            }),
        gaxOpts: ADMIN,
      });
    },

    async deleteSubscription(id) {
      assertShortId(id);
      // deleteTap stays the only way to remove a tap.
      if (isTap(id)) throw new Error(`Refusing to delete the tap "${id}" as a user subscription`);
      try {
        await pubsub.subscription(id).delete(ADMIN);
      } catch (e) {
        if (codeOf(e) !== NOT_FOUND) throw e;
      }
    },

    async close() {
      await pubsub.close();
    },
  };
}
