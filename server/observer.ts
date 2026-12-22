import { EventEmitter } from 'node:events';
import type { ConnectionStatus, LiveEvents, MessageDto, Snapshot, TopicDto } from '../shared/types.ts';
import type { Config } from './config.ts';
import { type Gateway, type ReceivedMessage, type TapStream, tapName } from './gateway.ts';
import { type MessageStore, toDto } from './store.ts';

const POLL_MS = 1000;
const FLUSH_MS = 50;
const SNAPSHOT_PER_TOPIC = 200;

type Handle = { stream: TapStream; since: string };

export class Observer extends EventEmitter {
  #gateway: Gateway;
  #store: MessageStore;
  #handles = new Map<string, Handle>();
  #status: ConnectionStatus;
  #topics: TopicDto[] = [];
  #pending: MessageDto[] = [];
  #flushTimer: NodeJS.Timeout | undefined;
  #pollTimer: NodeJS.Timeout | undefined;
  #running: Promise<void> | undefined;
  #stopped = false;

  constructor(gateway: Gateway, store: MessageStore, config: Pick<Config, 'emulatorHost' | 'projectId'>) {
    super();
    this.#gateway = gateway;
    this.#store = store;
    this.#status = { state: 'waiting', emulatorHost: config.emulatorHost, projectId: config.projectId };
  }

  start(): void {
    this.#stopped = false;
    this.#schedule(0);
  }

  snapshot(): Snapshot {
    const messages = this.#topics.flatMap((t) => this.#store.tail(t.id, SNAPSHOT_PER_TOPIC).map(toDto));
    messages.sort((a, b) => a.seq - b.seq);
    return { status: this.#status, topics: this.#topics, messages };
  }

  async stop(): Promise<void> {
    this.#stopped = true;
    clearTimeout(this.#pollTimer);
    clearTimeout(this.#flushTimer);
    await this.#running;
    const handles = [...this.#handles];
    this.#handles.clear();
    await Promise.all(
      handles.map(async ([topicId, h]) => {
        await h.stream.close().catch(() => {});
        // Best effort: leave no idle tap behind collecting messages nobody reads.
        await this.#gateway.deleteTap(tapName(topicId)).catch(() => {});
      }),
    );
  }

  #schedule(ms: number): void {
    if (this.#stopped) return;
    this.#pollTimer = setTimeout(() => {
      this.#running = this.#tick().finally(() => this.#schedule(POLL_MS));
    }, ms);
  }

  async #tick(): Promise<void> {
    try {
      const topicIds = await this.#gateway.listTopicIds();
      const taps = await this.#gateway.listTaps();
      if (this.#stopped) return;
      await this.#reconcile(topicIds, taps);
      this.#setStatus('connected');
    } catch {
      this.#setStatus('waiting');
    }
  }

  async #reconcile(topicIds: string[], taps: { id: string; topicId: string | null }[]): Promise<void> {
    const wanted = new Set(topicIds);

    // Handles whose topic vanished, or whose stream died: drop them.
    for (const [topicId, h] of [...this.#handles]) {
      if (!wanted.has(topicId)) {
        this.#handles.delete(topicId);
        await h.stream.close().catch(() => {});
        await this.#gateway.deleteTap(tapName(topicId)).catch(() => {});
      }
    }
    // Taps without a live handle (left by a crash, a dead stream, or a deleted topic): delete them.
    for (const tap of taps) {
      if (tap.topicId === null || !this.#handles.has(tap.topicId)) {
        await this.#gateway.deleteTap(tap.id).catch(() => {});
      }
    }
    // Topics without a live handle: fresh tap, no backlog.
    for (const topicId of topicIds) {
      if (this.#handles.has(topicId)) continue;
      await this.#gateway.createTap(topicId);
      const since = new Date().toISOString();
      const stream = this.#gateway.openTap(
        tapName(topicId),
        (m) => this.#onMessage(topicId, m),
        () => this.#dropHandle(topicId),
      );
      this.#handles.set(topicId, { stream, since });
    }

    const topics = [...topicIds]
      .sort()
      .map((id) => ({ id, observingSince: this.#handles.get(id)?.since ?? null }));
    if (JSON.stringify(topics) !== JSON.stringify(this.#topics)) {
      this.#topics = topics;
      this.emit('topics', topics satisfies LiveEvents['topics']);
    }
  }

  #dropHandle(topicId: string): void {
    const h = this.#handles.get(topicId);
    if (!h) return;
    this.#handles.delete(topicId);
    void h.stream.close().catch(() => {});
  }

  #onMessage(topicId: string, m: ReceivedMessage): void {
    const stored = this.#store.append({
      topicId,
      messageId: m.messageId,
      publishTime: m.publishTime,
      orderingKey: m.orderingKey,
      attributes: m.attributes,
      data: m.data,
    });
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
