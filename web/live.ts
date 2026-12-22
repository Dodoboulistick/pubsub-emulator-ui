import { useEffect, useReducer } from 'react';
import type { ConnectionStatus, LiveEvents, MessageDto, TopicDto } from '../shared/types.ts';

/** Messages kept in the browser per topic. */
export const MAX_PER_TOPIC = 500;

export type LiveState = {
  /** False between a stream error and the next snapshot. */
  reachable: boolean;
  status: ConnectionStatus | null;
  topics: TopicDto[];
  /** Per topic, ascending by seq, at most MAX_PER_TOPIC. */
  messages: Record<string, MessageDto[]>;
};

export type LiveAction =
  | { type: 'snapshot'; snapshot: LiveEvents['snapshot'] }
  | { type: 'status'; status: LiveEvents['status'] }
  | { type: 'topics'; topics: LiveEvents['topics'] }
  | { type: 'messages'; messages: LiveEvents['messages'] }
  | { type: 'unreachable' };

export const initialLive: LiveState = { reachable: true, status: null, topics: [], messages: {} };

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
        status: action.snapshot.status,
        topics: action.snapshot.topics,
        messages: group(action.snapshot.messages),
      };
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

/** One EventSource for the page; the browser reconnects it by itself. */
export function useLive(): LiveState {
  const [state, dispatch] = useReducer(reduceLive, initialLive);

  useEffect(() => {
    const es = new EventSource('/api/events');
    const on = <K extends keyof LiveEvents>(name: K, make: (payload: LiveEvents[K]) => LiveAction) =>
      es.addEventListener(name, (e) => dispatch(make(JSON.parse((e as MessageEvent<string>).data))));
    on('snapshot', (snapshot) => ({ type: 'snapshot', snapshot }));
    on('status', (status) => ({ type: 'status', status }));
    on('topics', (topics) => ({ type: 'topics', topics }));
    on('messages', (messages) => ({ type: 'messages', messages }));
    es.onerror = () => dispatch({ type: 'unreachable' });
    return () => es.close();
  }, []);

  return state;
}
