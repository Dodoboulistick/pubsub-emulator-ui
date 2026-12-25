import { EventEmitter } from 'node:events';
import type {
  ConnectionStatus,
  CreatedDto,
  CreateSubscriptionRequest,
  LiveEvents,
  MessageDetailDto,
  MessageDto,
  PublishedDto,
  Snapshot,
  SubscriptionDto,
  TopicDto,
} from '../shared/types.ts';
import { CommandError } from './commands.ts';
import type { Config } from './config.ts';
import {
  type Gateway,
  isTap,
  type OutgoingMessage,
  type ReceivedMessage,
  type TapStream,
  tapName,
} from './gateway.ts';
import { StatsAggregator } from './stats.ts';
import { type MessageStore, toDto } from './store.ts';

const DEFAULT_POLL_MS = 1000;
const DEFAULT_STATS_MS = 1000;
const FLUSH_MS = 50;
const SNAPSHOT_PER_TOPIC = 200;
const SEEN_LIMIT = 10_000;
const CLOSE_TIMEOUT_MS = 1500;

type Listed = SubscriptionDto;

/**
 * One topic's tap. The seen-ID set lives and dies with the handle: emulator message IDs are small
 * counters that restart with the emulator, so a longer-lived set would swallow new messages.
 */
type Handle = {
  topicId: string;
  tapId: string;
  stream: TapStream;
  since: string;
  seen: Set<string>;
  closed: boolean;
  failed: boolean;
};

function errorText(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

async function closeStream(h: Handle): Promise<void> {
  h.closed = true;
  // A stream whose emulator is gone may never finish closing; do not let it hold the loop.
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, CLOSE_TIMEOUT_MS);
  });
  try {
    await Promise.race([h.stream.close().catch(() => {}), timeout]);
  } finally {
    clearTimeout(timer);
  }
}

export class Observer extends EventEmitter {
  #gateway: Gateway;
  #store: MessageStore;
  #stats = new StatsAggregator();
  #startedAt = new Date().toISOString();
  #subscriptionCount = 0;
  #statsTimer: NodeJS.Timeout | undefined;
  #statsMs: number;
  #handles = new Map<string, Handle>();
  #status: ConnectionStatus;
  #topics: TopicDto[] = [];
  #subscriptions: SubscriptionDto[] = [];
  #subscriptionsJson = '[]';
  #pending: MessageDto[] = [];
  #flushTimer: NodeJS.Timeout | undefined;
  #pollTimer: NodeJS.Timeout | undefined;
  /** The end of the queue of everything that changes the emulator or the taps; see #exclusive. */
  #chain: Promise<unknown> = Promise.resolve();
  #stopped = false;
  #pollMs: number;
  #outageLogged = false;

  constructor(
    gateway: Gateway,
    store: MessageStore,
    config: Pick<Config, 'emulatorHost' | 'projectId'>,
    options: { pollMs?: number; statsMs?: number } = {},
  ) {
    super();
    this.#gateway = gateway;
    this.#store = store;
    this.#pollMs = options.pollMs ?? DEFAULT_POLL_MS;
    this.#statsMs = options.statsMs ?? DEFAULT_STATS_MS;
    this.#status = { state: 'waiting', emulatorHost: config.emulatorHost, projectId: config.projectId };
  }

  start(): void {
    this.#stopped = false;
    this.#schedule(0);
    clearInterval(this.#statsTimer);
    this.#statsTimer = setInterval(() => {
      this.emit('stats', this.#stats.snapshot(this.#subscriptionCount) satisfies LiveEvents['stats']);
    }, this.#statsMs);
  }

  snapshot(): Snapshot {
    const messages = this.#topics.flatMap((t) => this.#store.tail(t.id, SNAPSHOT_PER_TOPIC).map(toDto));
    messages.sort((a, b) => a.seq - b.seq);
    return {
      startedAt: this.#startedAt,
      status: this.#status,
      topics: this.#topics,
      subscriptions: this.#subscriptions,
      messages,
      stats: this.#stats.snapshot(this.#subscriptionCount),
    };
  }

  /** One retained message with its whole payload (base64), or undefined when it is gone. */
  message(seq: number): MessageDetailDto | undefined {
    const stored = this.#store.get(seq);
    return stored ? { ...toDto(stored), data: stored.data.toString('base64') } : undefined;
  }

  /** Publishes one message. It arrives in the feed like any other, through the topic's tap. */
  async publish(topicId: string, message: OutgoingMessage): Promise<PublishedDto> {
    return { topicId, messageId: await this.#gateway.publish(topicId, message) };
  }

  /**
   * Publishes a held message again, from its stored bytes and with nothing added. A seq restarts with
   * this server, so the message ID must match too; undefined when this server does not hold that message.
   */
  async replay(seq: number, messageId: string): Promise<PublishedDto | undefined> {
    const stored = this.#store.get(seq);
    if (stored?.messageId !== messageId) return undefined;
    const { topicId, data, attributes, orderingKey } = stored;
    return this.publish(topicId, { data, attributes, orderingKey });
  }

  /** Creates a topic. It is observed by the time this resolves. */
  createTopic(topicId: string): Promise<CreatedDto> {
    return this.#command(async () => {
      await this.#gateway.createTopic(topicId);
      return { id: topicId };
    });
  }

  /**
   * Deletes a topic, its tap first. Its subscriptions are the user's and stay. If the topic cannot be
   * deleted, the reconcile that follows creates the tap again.
   */
  deleteTopic(topicId: string): Promise<void> {
    return this.#command(async () => {
      const handle = this.#handles.get(topicId);
      this.#handles.delete(topicId);
      if (handle) await closeStream(handle);
      await this.#gateway.deleteTap(tapName(topicId));
      await this.#gateway.deleteTopic(topicId);
      this.#forget(topicId);
    });
  }

  createSubscription(request: CreateSubscriptionRequest): Promise<CreatedDto> {
    return this.#command(async () => {
      await this.#gateway.createSubscription(request);
      return { id: request.name };
    });
  }

  deleteSubscription(id: string): Promise<void> {
    return this.#command(() => this.#gateway.deleteSubscription(id));
  }

  /**
   * Ends the loop, waits for a running reconcile or command, closes the streams, then deletes every tap.
   */
  async stop(): Promise<void> {
    this.#stopped = true;
    clearTimeout(this.#pollTimer);
    clearInterval(this.#statsTimer);
    await this.#chain;
    clearTimeout(this.#flushTimer);
    const handles = [...this.#handles.values()];
    this.#handles.clear();
    await Promise.all(handles.map(closeStream));
    // With the emulator gone there is nothing to delete, and each call would only wait for its timeout.
    if (this.#status.state === 'waiting') return;
    await Promise.all(handles.map((h) => this.#gateway.deleteTap(h.tapId).catch(() => {})));
  }

  #schedule(ms: number): void {
    if (this.#stopped) return;
    this.#pollTimer = setTimeout(() => {
      void this.#exclusive(async () => {
        if (!this.#stopped) await this.#refresh();
      }).finally(() => this.#schedule(this.#pollMs));
    }, ms);
  }

  /**
   * Runs one function at a time, in the order asked. A reconcile that listed a topic before a command
   * removed it would otherwise create its tap again afterwards.
   */
  #exclusive<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.#chain.then(fn);
    // The queue goes on after a failure; the caller of this one still gets it.
    this.#chain = run.catch(() => {});
    return run;
  }

  /**
   * A change the user asked for. The lists and taps are up to date when it settles, also after a failure,
   * which may have changed something before it failed.
   */
  #command<T>(fn: () => Promise<T>): Promise<T> {
    return this.#exclusive(async () => {
      if (this.#stopped) throw new CommandError(503, 'The UI server is stopping.');
      try {
        return await fn();
      } finally {
        await this.#refresh();
      }
    });
  }

  /** Drops what is held of a topic that is gone, the messages not yet sent to the pages included. */
  #forget(topicId: string): void {
    this.#store.drop(topicId);
    this.#stats.drop(topicId);
    this.#pending = this.#pending.filter((m) => m.topicId !== topicId);
  }

  /** Lists the emulator and makes the taps and what is shown match it. */
  async #refresh(): Promise<void> {
    let topicIds: string[];
    let listed: Listed[];
    try {
      [topicIds, listed] = await Promise.all([
        this.#gateway.listTopicIds(),
        this.#gateway.listSubscriptions(),
      ]);
    } catch {
      await this.#enterWaiting();
      return;
    }
    if (this.#stopped) return;
    this.#outageLogged = false;
    this.#setStatus('connected');
    // The app's own taps are not the user's subscriptions and are never counted as such.
    const taps = listed.filter((s) => isTap(s.id));
    const mine = listed.filter((s) => !isTap(s.id)).sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    this.#subscriptionCount = mine.length;
    this.#setSubscriptions(mine);
    await this.#reconcile(topicIds, taps);
  }

  /** Emits only when the serialized list differs from the last one. Push endpoints are never logged. */
  #setSubscriptions(list: SubscriptionDto[]): void {
    const json = JSON.stringify(list);
    if (json === this.#subscriptionsJson) return;
    this.#subscriptionsJson = json;
    this.#subscriptions = list;
    this.emit('subscriptions', list satisfies LiveEvents['subscriptions']);
  }

  /** The emulator cannot be listed: forget our handles without touching the emulator, keep what is shown. */
  async #enterWaiting(): Promise<void> {
    if (!this.#outageLogged) {
      this.#outageLogged = true;
      console.log(`waiting for emulator at ${this.#status.emulatorHost}`);
    }
    const handles = [...this.#handles.values()];
    this.#handles.clear();
    this.#setStatus('waiting');
    await Promise.all(handles.map(closeStream));
  }

  #isHealthy(h: Handle | undefined, topicId: string, tapsById: Map<string, Listed>): h is Handle {
    if (!h || h.closed || h.failed) return false;
    return tapsById.get(h.tapId)?.topicId === topicId;
  }

  async #reconcile(topicIds: string[], taps: Listed[]): Promise<void> {
    const wanted = new Set(topicIds);
    const tapsById = new Map(taps.map((t) => [t.id, t]));
    const kept = new Set(topicIds.map(tapName));
    const vanished = [...this.#handles.values()].filter((h) => !wanted.has(h.topicId));
    const vanishedTaps = new Set(vanished.map((h) => h.tapId));
    const orphans = taps.filter((t) => !kept.has(t.id) && !vanishedTaps.has(t.id));

    const work: Promise<void>[] = [];

    for (const h of vanished) {
      work.push(
        this.#attempt(h.topicId, async () => {
          this.#handles.delete(h.topicId);
          await closeStream(h);
          this.#forget(h.topicId);
          await this.#gateway.deleteTap(h.tapId);
        }),
      );
    }
    for (const tap of orphans) {
      work.push(this.#attempt(tap.id, () => this.#gateway.deleteTap(tap.id)));
    }
    for (const topicId of topicIds) {
      const existing = this.#handles.get(topicId);
      if (this.#isHealthy(existing, topicId, tapsById)) continue;
      work.push(this.#attempt(topicId, () => this.#rebuild(topicId, existing, tapsById)));
    }
    await Promise.all(work);
    // By what was listed, not only by handle: a delete whose reply was lost leaves a topic without one.
    for (const { id } of this.#topics) {
      if (!wanted.has(id)) this.#forget(id);
    }

    const topics = [...topicIds]
      .sort()
      .map((id) => ({ id, observingSince: this.#handles.get(id)?.since ?? null }));
    if (JSON.stringify(topics) !== JSON.stringify(this.#topics)) {
      this.#topics = topics;
      this.emit('topics', topics satisfies LiveEvents['topics']);
    }
  }

  /** One topic's failure is logged and retried on the next tick; it never stops the others. */
  async #attempt(what: string, fn: () => Promise<void>): Promise<void> {
    try {
      await fn();
    } catch (e) {
      if (!this.#stopped) console.warn(`observer: ${what}: ${errorText(e)}`);
    }
  }

  async #rebuild(
    topicId: string,
    existing: Handle | undefined,
    tapsById: Map<string, Listed>,
  ): Promise<void> {
    const tapId = tapName(topicId);
    if (existing) {
      this.#handles.delete(topicId);
      await closeStream(existing);
    }
    if (this.#stopped) return;
    // A stale tap may hold a backlog from before we were looking; never replay it.
    if (tapsById.has(tapId)) await this.#gateway.deleteTap(tapId);
    await this.#gateway.createTap(topicId);
    if (this.#stopped) {
      await this.#gateway.deleteTap(tapId).catch(() => {});
      return;
    }
    const handle: Handle = {
      topicId,
      tapId,
      stream: { close: async () => {} },
      since: new Date().toISOString(),
      seen: new Set(),
      closed: false,
      failed: false,
    };
    handle.stream = this.#gateway.openTap(
      tapId,
      (m) => this.#onMessage(handle, m),
      () => {
        // Only mark it: the next reconcile decides from the subscription listing, not from stream events.
        handle.failed = true;
      },
    );
    this.#handles.set(topicId, handle);
  }

  #onMessage(h: Handle, m: ReceivedMessage): void {
    if (h.closed) return;
    if (h.seen.has(m.messageId)) return;
    h.seen.add(m.messageId);
    if (h.seen.size > SEEN_LIMIT) {
      const oldest = h.seen.values().next().value;
      if (oldest !== undefined) h.seen.delete(oldest);
    }
    const stored = this.#store.append({
      topicId: h.topicId,
      messageId: m.messageId,
      publishTime: m.publishTime,
      orderingKey: m.orderingKey,
      attributes: m.attributes,
      data: m.data,
    });
    this.#stats.record(h.topicId);
    this.#pending.push(toDto(stored));
    this.#flushTimer ??= setTimeout(() => this.#flush(), FLUSH_MS);
  }

  #flush(): void {
    this.#flushTimer = undefined;
    if (this.#pending.length === 0) return;
    const batch = this.#pending;
    this.#pending = [];
    this.emit('messages', batch satisfies LiveEvents['messages']);
  }

  #setStatus(state: ConnectionStatus['state']): void {
    if (this.#status.state === state) return;
    this.#status = { ...this.#status, state };
    this.emit('status', this.#status satisfies LiveEvents['status']);
  }
}
