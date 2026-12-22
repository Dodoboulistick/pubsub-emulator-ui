import { useEffect, useRef, useState } from 'react';
import type { MessageBuffer } from '../lib/message-buffer.ts';
import { EMPTY_FEED, type Feed, type FeedScope, feedOf, scopeKey, useLive } from '../live.ts';
import { advanceView, type FeedFilter, type FeedView, openView, refilterView } from './feed-view.ts';

type Memo = {
  key: string;
  buffer: MessageBuffer;
  rev: number;
  epoch: number;
  watermark: number;
  filterKey: string;
  held: boolean;
  view: FeedView;
};

/**
 * What a feed screen shows. The view is derived while rendering from the previous view and the buffer's
 * `rev`, so a frame costs the size of its batch. It is opened again (a full read of the buffer) only when
 * the scope, the watermark or the buffer changes, when a hold ends, or after a resync while following.
 */
export function useFeed(
  scope: FeedScope,
  filter: FeedFilter,
  held: boolean,
): { view: FeedView; feed: Feed; watermark: number } {
  const key = scopeKey(scope);
  const feed = useLive((s) => feedOf(s, scope) ?? EMPTY_FEED);
  const watermark = useLive((s) => s.watermarks[key] ?? 0);
  const memo = useRef<Memo | undefined>(undefined);
  const filterKey = JSON.stringify([filter.query, filter.topics]);

  const prev = memo.current;
  let view: FeedView;
  if (
    !prev ||
    prev.key !== key ||
    prev.buffer !== feed.buffer ||
    prev.watermark !== watermark ||
    (prev.held && !held) ||
    (!held && prev.epoch !== feed.epoch)
  ) {
    view = openView(feed.buffer, filter, watermark);
  } else {
    view = prev.view;
    if (prev.filterKey !== filterKey) view = refilterView(view, filter, feed.buffer);
    if (prev.rev !== feed.rev) view = advanceView(view, feed.buffer, filter, held);
  }
  memo.current = {
    key,
    buffer: feed.buffer,
    rev: feed.rev,
    epoch: feed.epoch,
    watermark,
    filterKey,
    held,
    view,
  };
  return { view, feed, watermark };
}

function shallowEqual(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false;
  const ka = Object.keys(a);
  if (ka.length !== Object.keys(b).length) return false;
  return ka.every((k) => Object.is((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k]));
}

/**
 * A value that follows `value` at most every `ms`, for counters that must not flicker. Plain objects are
 * compared field by field, so a new object with the same numbers does not start a timer.
 */
export function useThrottled<T>(value: T, ms = 250): T {
  const [shown, setShown] = useState(value);
  const latest = useRef(value);
  latest.current = value;
  const last = useRef(0);
  const same = shallowEqual(shown, value);
  useEffect(() => {
    if (same) return;
    const timer = setTimeout(
      () => {
        last.current = Date.now();
        setShown(latest.current);
      },
      Math.max(0, last.current + ms - Date.now()),
    );
    return () => clearTimeout(timer);
  }, [same, ms]);
  return shown;
}
