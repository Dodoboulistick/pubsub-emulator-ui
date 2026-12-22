import type { MessageDto } from '../../shared/types.ts';
import type { MessageBuffer } from '../lib/message-buffer.ts';

export type FeedFilter = {
  /** Case-insensitive text; empty matches everything. */
  query: string;
  /** Topic ids to show; null means every topic. */
  topics: readonly string[] | null;
};

export type FeedView = {
  /** Ascending, after the watermark, before the filter. */
  base: readonly MessageDto[];
  /** Ascending, after the filter. What the list shows (newest is last). */
  rows: readonly MessageDto[];
  /** The newest message already accounted for, shown or counted as pending. */
  lastSeq: number;
  /** Matching messages that arrived while the view was held. */
  pending: number;
  /** The newest message in `base`: where a held view froze. Pending is what lies above it. */
  shownSeq: number;
};

export const NO_FILTER: FeedFilter = { query: '', topics: null };

const haystacks = new WeakMap<MessageDto, string>();

/** The lowercased searchable text of a message, built once per message. */
function haystack(m: MessageDto): string {
  let text = haystacks.get(m);
  if (text === undefined) {
    const parts = [m.preview, m.messageId, m.orderingKey];
    for (const [k, v] of Object.entries(m.attributes)) parts.push(k, v);
    text = parts.join('\u0000').toLowerCase();
    haystacks.set(m, text);
  }
  return text;
}

/** Query over preview, message ID, ordering key and attribute keys and values, combined with the topics. */
export function matches(m: MessageDto, filter: FeedFilter): boolean {
  if (filter.topics !== null && !filter.topics.includes(m.topicId)) return false;
  if (filter.query === '') return true;
  return haystack(m).includes(filter.query.toLowerCase());
}

/** Same as `matches`, with the query lowercased once by the caller. */
function matcher(filter: FeedFilter): (m: MessageDto) => boolean {
  const topics = filter.topics === null ? null : new Set(filter.topics);
  const needle = filter.query.toLowerCase();
  return (m) => {
    if (topics !== null && !topics.has(m.topicId)) return false;
    return needle === '' || haystack(m).includes(needle);
  };
}

/** A view of everything in the buffer after the watermark. */
export function openView(buffer: MessageBuffer, filter: FeedFilter, watermark: number): FeedView {
  const base = buffer.since(watermark);
  const match = matcher(filter);
  return {
    base,
    rows: filter.query === '' && filter.topics === null ? base : base.filter(match),
    lastSeq: buffer.lastSeq,
    pending: 0,
    shownSeq: buffer.lastSeq,
  };
}

/**
 * Takes in what the buffer received since the view last looked. It reads only `buffer.since(lastSeq)`,
 * so a frame costs the size of its batch. Held, nothing shown changes: matching arrivals are counted.
 */
export function advanceView(
  view: FeedView,
  buffer: MessageBuffer,
  filter: FeedFilter,
  held: boolean,
): FeedView {
  const fresh = buffer.since(view.lastSeq);
  if (fresh.length === 0) return view;
  const match = matcher(filter);
  if (held) {
    let pending = view.pending;
    for (const m of fresh) if (match(m)) pending++;
    return { ...view, lastSeq: buffer.lastSeq, pending };
  }
  // Older rows leave from the front, so the view never outgrows the buffer behind it.
  const keep = Math.max(0, buffer.capacity - fresh.length);
  const base = view.base.length > keep ? view.base.slice(view.base.length - keep) : view.base;
  const matching = fresh.filter(match);
  const rowsKeep = Math.max(0, buffer.capacity - matching.length);
  const rows = view.rows.length > rowsKeep ? view.rows.slice(view.rows.length - rowsKeep) : view.rows;
  return {
    base: base.concat(fresh),
    rows: rows.concat(matching),
    lastSeq: buffer.lastSeq,
    pending: 0,
    shownSeq: buffer.lastSeq,
  };
}

/**
 * A new filter. The frozen or live list is filtered again from `base`; a held view never lets new rows
 * in, it only recounts the pending ones against the new filter.
 */
export function refilterView(view: FeedView, filter: FeedFilter, buffer: MessageBuffer): FeedView {
  const match = matcher(filter);
  const rows = view.base.filter(match);
  let pending = 0;
  if (view.lastSeq > view.shownSeq) {
    for (const m of buffer.since(view.shownSeq)) if (match(m)) pending++;
  }
  return { ...view, rows, pending };
}
