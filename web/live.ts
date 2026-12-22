import { create } from 'zustand';
import type { ConnectionStatus, LiveEvents, MessageDto, StatsDto, TopicDto } from '../shared/types.ts';

/** Messages kept in the browser per topic. */
export const MAX_PER_TOPIC = 500;

export type LiveState = {
  /** False between a stream error and the next snapshot. */
  reachable: boolean;
  /** The server process these numbers come from; null until the first snapshot. */
  startedAt: string | null;
  status: ConnectionStatus | null;
  topics: TopicDto[];
  /** Per topic, ascending by seq, at most MAX_PER_TOPIC. */
  messages: Record<string, MessageDto[]>;
  /** Null until the first snapshot. */
  stats: StatsDto | null;
};

export type LiveAction =
  | { type: 'snapshot'; snapshot: LiveEvents['snapshot'] }
  | { type: 'status'; status: LiveEvents['status'] }
  | { type: 'topics'; topics: LiveEvents['topics'] }
  | { type: 'messages'; messages: LiveEvents['messages'] }
  | { type: 'stats'; stats: LiveEvents['stats'] }
  | { type: 'unreachable' };

export const initialLive: LiveState = {
  reachable: true,
  startedAt: null,
  status: null,
  topics: [],
  messages: {},
  stats: null,
};

function cap(list: MessageDto[]): MessageDto[] {
  return list.length > MAX_PER_TOPIC ? list.slice(list.length - MAX_PER_TOPIC) : list;
}

function group(messages: MessageDto[]): Record<string, MessageDto[]> {
  const out: Record<string, MessageDto[]> = {};
  for (const m of [...messages].sort((a, b) => a.seq - b.seq)) {
    // Own-property check: a topic named "constructor" must not hit Object.prototype.
    const list = Object.hasOwn(out, m.topicId) ? (out[m.topicId] as MessageDto[]) : [];
    list.push(m);
    out[m.topicId] = list;
  }
  for (const id of Object.keys(out)) out[id] = cap(out[id] as MessageDto[]);
  return out;
}

export function reduceLive(state: LiveState, action: LiveAction): LiveState {
  switch (action.type) {
    case 'snapshot':
      return {
        reachable: true,
        startedAt: action.snapshot.startedAt,
        status: action.snapshot.status,
        topics: action.snapshot.topics,
        messages: group(action.snapshot.messages),
        stats: action.snapshot.stats,
      };
    case 'stats':
      return { ...state, stats: action.stats };
    case 'status':
      return { ...state, status: action.status };
    case 'topics': {
      const keep = new Set(action.topics.map((t) => t.id));
      const messages: Record<string, MessageDto[]> = {};
      for (const [id, list] of Object.entries(state.messages)) if (keep.has(id)) messages[id] = list;
      return { ...state, topics: action.topics, messages };
    }
    case 'messages': {
      const messages = { ...state.messages };
      const touched = new Map<string, MessageDto[]>();
      for (const m of action.messages) {
        const current =
          touched.get(m.topicId) ?? (Object.hasOwn(messages, m.topicId) ? messages[m.topicId] : []);
        if (!current) continue;
        // seq values already present (a batch that overlaps the snapshot) are skipped.
        if (current.some((x) => x.seq === m.seq)) continue;
        touched.set(m.topicId, [...current, m]);
      }
      if (touched.size === 0) return state;
      for (const [id, list] of touched) {
        messages[id] = cap([...list].sort((a, b) => a.seq - b.seq));
      }
      return { ...state, messages };
    }
    case 'unreachable':
      return state.reachable ? { ...state, reachable: false } : state;
  }
}

/** The page's live state. Components subscribe with narrow selectors: `useLive((s) => s.stats)`. */
export const useLive = create<LiveState>(() => initialLive);

function apply(action: LiveAction): void {
  useLive.setState((state) => reduceLive(state, action));
}

const REOPEN_MS = 2000;

/**
 * Opens the page's single EventSource, feeds the store, and returns a function that closes it.
 * A browser stops retrying when the stream answers with an error status (the Vite proxy does that
 * while the API restarts), so a CLOSED stream is replaced by a new one after a short pause.
 */
export function connectLive(): () => void {
  let es: EventSource | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let stopped = false;

  const open = () => {
    const source = new EventSource('/api/events');
    es = source;
    const on = <K extends keyof LiveEvents>(name: K, make: (payload: LiveEvents[K]) => LiveAction) =>
      source.addEventListener(name, (e) => apply(make(JSON.parse((e as MessageEvent<string>).data))));
    on('snapshot', (snapshot) => ({ type: 'snapshot', snapshot }));
    on('status', (status) => ({ type: 'status', status }));
    on('topics', (topics) => ({ type: 'topics', topics }));
    on('messages', (messages) => ({ type: 'messages', messages }));
    on('stats', (stats) => ({ type: 'stats', stats }));
    source.onerror = () => {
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
    es?.close();
  };
}
