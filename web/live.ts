import { create } from 'zustand';
import type {
  ConnectionStatus,
  LiveEvents,
  MessageDto,
  StatsDto,
  SubscriptionDto,
  TopicDto,
} from '../shared/types.ts';
import { MessageBuffer } from './lib/message-buffer.ts';

/** Messages kept in the browser per topic. */
export const MAX_PER_TOPIC = 500;
/** Messages kept in the browser for the All topics feed. */
export const MAX_ALL = 2000;

export type FeedScope = { kind: 'all' } | { kind: 'topic'; topicId: string };

/** `all` or `topic:<id>`: the key of a scope in maps and in the watermarks record. */
export function scopeKey(scope: FeedScope): string {
  return scope.kind === 'all' ? 'all' : `topic:${scope.topicId}`;
}

/**
 * A buffer plus a counter that changes on every update. The buffer is mutated in place (an append costs
 * the size of the batch), so the Feed object is what React and zustand compare: a new object per change.
 * `epoch` goes up when the buffer was resynced from a snapshot, which can add messages below `lastSeq`.
 */
export type Feed = { buffer: MessageBuffer; rev: number; epoch: number };

export type LiveState = {
  /** False between a stream error and the next snapshot. */
  reachable: boolean;
  /** The server process these numbers come from; null until the first snapshot. */
  startedAt: string | null;
  status: ConnectionStatus | null;
  topics: TopicDto[];
  /** The user's subscriptions with their config, sorted by id; the UI's own taps are not in it. */
  subscriptions: SubscriptionDto[];
  /** Every topic merged, ascending by seq, at most MAX_ALL. */
  all: Feed;
  /** Per topic, ascending by seq, at most MAX_PER_TOPIC. Only topics that had a message are present. */
  feeds: ReadonlyMap<string, Feed>;
  /** Per scopeKey: messages up to this seq were hidden by Clear feed. Kept for the page's lifetime. */
  watermarks: Readonly<Record<string, number>>;
  /** Null until the first snapshot. */
  stats: StatsDto | null;
};

export type LiveAction =
  | { type: 'snapshot'; snapshot: LiveEvents['snapshot'] }
  | { type: 'status'; status: LiveEvents['status'] }
  | { type: 'topics'; topics: LiveEvents['topics'] }
  | { type: 'subscriptions'; subscriptions: LiveEvents['subscriptions'] }
  | { type: 'messages'; messages: LiveEvents['messages'] }
  | { type: 'stats'; stats: LiveEvents['stats'] }
  | { type: 'clear'; scope: FeedScope }
  | { type: 'unreachable' };

const newFeed = (capacity: number): Feed => ({ buffer: new MessageBuffer(capacity), rev: 0, epoch: 0 });
const bump = (feed: Feed, resync = false): Feed => ({
  buffer: feed.buffer,
  rev: feed.rev + 1,
  epoch: resync ? feed.epoch + 1 : feed.epoch,
});

/** Shown for a topic that has no feed yet. Never mutated: nothing is appended to it. */
export const EMPTY_FEED: Feed = newFeed(MAX_PER_TOPIC);

export const initialLive: LiveState = {
  reachable: true,
  startedAt: null,
  status: null,
  topics: [],
  subscriptions: [],
  all: newFeed(MAX_ALL),
  feeds: new Map(),
  watermarks: {},
  stats: null,
};

function byTopic(messages: readonly MessageDto[]): Map<string, MessageDto[]> {
  const out = new Map<string, MessageDto[]>();
  for (const m of messages) {
    const list = out.get(m.topicId);
    if (list) list.push(m);
    else out.set(m.topicId, [m]);
  }
  return out;
}

/** The feed of a scope, or undefined when a topic has none yet. */
export function feedOf(state: Pick<LiveState, 'all' | 'feeds'>, scope: FeedScope): Feed | undefined {
  return scope.kind === 'all' ? state.all : state.feeds.get(scope.topicId);
}

/**
 * The reducer. The buffers inside `Feed` are updated in place, so it is pure only as far as the Feed
 * objects go; every change returns new Feed objects (and a new state), and a state that did not change
 * is returned as it was.
 */
export function reduceLive(state: LiveState, action: LiveAction): LiveState {
  switch (action.type) {
    case 'snapshot': {
      const { snapshot } = action;
      const sorted = [...snapshot.messages].sort((a, b) => a.seq - b.seq);
      const base = {
        reachable: true,
        startedAt: snapshot.startedAt,
        status: snapshot.status,
        topics: snapshot.topics,
        subscriptions: snapshot.subscriptions,
        stats: snapshot.stats,
      };
      const grouped = byTopic(sorted);
      if (state.startedAt === snapshot.startedAt) {
        // Same server: seq numbers still mean the same messages, and the snapshot holds only the latest
        // 200 per topic, so it is merged, never allowed to shrink what the browser holds.
        const keep = new Set(snapshot.topics.map((t) => t.id));
        state.all.buffer.merge(sorted);
        state.all.buffer.keepTopics(keep);
        const feeds = new Map<string, Feed>();
        for (const [id, feed] of state.feeds) if (keep.has(id)) feeds.set(id, feed);
        for (const [id, list] of grouped) {
          const feed = feeds.get(id) ?? newFeed(MAX_PER_TOPIC);
          feed.buffer.merge(list);
          feeds.set(id, feed);
        }
        for (const [id, feed] of feeds) feeds.set(id, bump(feed, true));
        return {
          ...state,
          ...base,
          all: bump(state.all, true),
          feeds,
          watermarks: dropVanished(state, keep),
        };
      }
      // A different server process: seq restarted, so the old buffers and watermarks mean nothing.
      const all = newFeed(MAX_ALL);
      all.buffer.merge(sorted);
      const feeds = new Map<string, Feed>();
      for (const [id, list] of grouped) {
        const feed = newFeed(MAX_PER_TOPIC);
        feed.buffer.merge(list);
        feeds.set(id, feed);
      }
      return { ...state, ...base, all: { ...all, rev: state.all.rev + 1 }, feeds, watermarks: {} };
    }
    case 'stats':
      return { ...state, stats: action.stats };
    case 'status':
      return { ...state, status: action.status };
    case 'subscriptions':
      return { ...state, subscriptions: action.subscriptions };
    case 'topics': {
      const keep = new Set(action.topics.map((t) => t.id));
      const feeds = new Map<string, Feed>();
      for (const [id, feed] of state.feeds) if (keep.has(id)) feeds.set(id, feed);
      const removedAll = state.all.buffer.keepTopics(keep);
      return {
        ...state,
        topics: action.topics,
        all: removedAll ? bump(state.all) : state.all,
        feeds: feeds.size === state.feeds.size ? state.feeds : feeds,
        watermarks: dropVanished(state, keep),
      };
    }
    case 'messages': {
      // Before the first snapshot there is no server to attach messages to.
      if (state.startedAt === null) return state;
      const addedAll = state.all.buffer.append(action.messages);
      if (addedAll === 0) return state;
      const feeds = new Map(state.feeds);
      for (const [id, list] of byTopic(action.messages)) {
        const feed = feeds.get(id) ?? newFeed(MAX_PER_TOPIC);
        if (feed.buffer.append(list) > 0 || !feeds.has(id)) feeds.set(id, bump(feed));
      }
      return { ...state, all: bump(state.all), feeds };
    }
    case 'clear': {
      const feed = feedOf(state, action.scope);
      const key = scopeKey(action.scope);
      const newest = feed?.buffer.lastSeq ?? 0;
      if (newest <= (state.watermarks[key] ?? 0)) return state;
      return { ...state, watermarks: { ...state.watermarks, [key]: newest } };
    }
    case 'unreachable':
      return state.reachable ? { ...state, reachable: false } : state;
  }
}

function dropVanished(state: LiveState, keep: ReadonlySet<string>): LiveState['watermarks'] {
  const next: Record<string, number> = {};
  let changed = false;
  for (const [key, seq] of Object.entries(state.watermarks)) {
    if (key.startsWith('topic:') && !keep.has(key.slice('topic:'.length))) changed = true;
    else next[key] = seq;
  }
  return changed ? next : state.watermarks;
}

/** The page's live state. Components subscribe with narrow selectors: `useLive((s) => s.stats)`. */
export const useLive = create<LiveState>(() => initialLive);

function apply(action: LiveAction): void {
  useLive.setState((state) => reduceLive(state, action));
}

/**
 * Hides the messages of a view that exist right now and returns how many were in it. The server's
 * history is untouched and so are the other views; the watermark lives until the page is reloaded.
 */
export function clearFeed(scope: FeedScope): number {
  const state = useLive.getState();
  const feed = feedOf(state, scope);
  if (!feed) return 0;
  const hidden = feed.buffer.since(state.watermarks[scopeKey(scope)] ?? 0).length;
  apply({ type: 'clear', scope });
  return hidden;
}

/** The timing functions of the flusher, so tests drive them by hand. */
export type Scheduler = {
  frame(cb: () => void): unknown;
  cancelFrame(handle: unknown): void;
  timer(cb: () => void, ms: number): unknown;
  cancelTimer(handle: unknown): void;
  hidden(): boolean;
};

/** A hidden tab gets no animation frames, so the queue is emptied by a timer instead. */
export const HIDDEN_FLUSH_MS = 250;

export type Flusher = {
  /** Queues messages; they are applied together on the next frame (or timer tick when hidden). */
  push(batch: readonly MessageDto[]): void;
  /** Applies what is queued now. Called before any other event so old messages never meet a new server. */
  flush(): void;
  /** Call when the document's visibility changed: a pending frame is replaced by the timer. */
  visibilityChanged(): void;
  dispose(): void;
};

/** Collects message batches and applies everything collected so far in one call per frame. */
export function createFlusher(apply: (batch: MessageDto[]) => void, scheduler: Scheduler): Flusher {
  let queue: MessageDto[] = [];
  let kind: 'frame' | 'timer' | undefined;
  let handle: unknown;

  const cancel = () => {
    if (kind === 'frame') scheduler.cancelFrame(handle);
    else if (kind === 'timer') scheduler.cancelTimer(handle);
    kind = undefined;
    handle = undefined;
  };
  const flush = () => {
    cancel();
    if (queue.length === 0) return;
    const batch = queue;
    queue = [];
    apply(batch);
  };
  const run = () => {
    // The scheduled callback is the one that fired, so there is nothing left to cancel.
    kind = undefined;
    handle = undefined;
    flush();
  };
  const scheduleTimer = () => {
    kind = 'timer';
    handle = scheduler.timer(run, HIDDEN_FLUSH_MS);
  };

  return {
    push(batch) {
      for (const m of batch) queue.push(m);
      if (queue.length === 0 || kind) return;
      if (scheduler.hidden()) scheduleTimer();
      else {
        kind = 'frame';
        handle = scheduler.frame(run);
      }
    },
    flush,
    visibilityChanged() {
      if (kind === 'frame' && scheduler.hidden()) {
        scheduler.cancelFrame(handle);
        scheduleTimer();
      }
    },
    dispose() {
      cancel();
      queue = [];
    },
  };
}

const browserScheduler: Scheduler = {
  frame: (cb) => requestAnimationFrame(cb),
  cancelFrame: (h) => cancelAnimationFrame(h as number),
  timer: (cb, ms) => setTimeout(cb, ms),
  cancelTimer: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
  hidden: () => document.hidden,
};

const REOPEN_MS = 2000;

/**
 * Opens the page's single EventSource, feeds the store, and returns a function that closes it.
 * A browser stops retrying when the stream answers with an error status (the Vite proxy does that
 * while the API restarts), so a CLOSED stream is replaced by a new one after a short pause.
 * Message batches are applied once per animation frame; every other event applies at once, after
 * whatever messages were queued before it.
 */
export function connectLive(): () => void {
  let es: EventSource | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let stopped = false;
  const flusher = createFlusher((batch) => apply({ type: 'messages', messages: batch }), browserScheduler);
  const onVisibility = () => flusher.visibilityChanged();
  document.addEventListener('visibilitychange', onVisibility);

  const open = () => {
    const source = new EventSource('/api/events');
    es = source;
    const on = <K extends Exclude<keyof LiveEvents, 'messages'>>(
      name: K,
      make: (payload: LiveEvents[K]) => LiveAction,
    ) =>
      source.addEventListener(name, (e) => {
        flusher.flush();
        apply(make(JSON.parse((e as MessageEvent<string>).data)));
      });
    on('snapshot', (snapshot) => ({ type: 'snapshot', snapshot }));
    on('status', (status) => ({ type: 'status', status }));
    on('topics', (topics) => ({ type: 'topics', topics }));
    on('subscriptions', (subscriptions) => ({ type: 'subscriptions', subscriptions }));
    on('stats', (stats) => ({ type: 'stats', stats }));
    source.addEventListener('messages', (e) => {
      flusher.push(JSON.parse((e as MessageEvent<string>).data) as LiveEvents['messages']);
    });
    source.onerror = () => {
      flusher.flush();
      apply({ type: 'unreachable' });
      if (source.readyState === EventSource.CLOSED && !stopped) {
        source.close();
        timer = setTimeout(open, REOPEN_MS);
      }
    };
  };
  open();

  return () => {
    stopped = true;
    clearTimeout(timer);
    document.removeEventListener('visibilitychange', onVisibility);
    flusher.dispose();
    es?.close();
  };
}
