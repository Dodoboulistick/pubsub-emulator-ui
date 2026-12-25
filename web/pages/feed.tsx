import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { toast } from 'sonner';
import {
  FeedCleared,
  FeedSkeleton,
  NoMatches,
  NoMessages,
  TopicNotFound,
  WaitingForMessages,
} from '@/components/states';
import { ResizableHandle, ResizablePanel, ResizablePanelGroup } from '@/components/ui/resizable';
import { Sheet, SheetContent, SheetTitle } from '@/components/ui/sheet';
import { formatCount } from '@/lib/format';
import { openRepublish } from '@/lib/ui-store';
import type { MessageDto } from '../../shared/types.ts';
import { FeedList, type FeedListHandle, isTypingTarget } from '../feed/feed-list.tsx';
import { FeedFooter, FeedToolbar } from '../feed/feed-toolbar.tsx';
import type { FeedFilter } from '../feed/feed-view.ts';
import { MessageDrawer } from '../feed/message-drawer.tsx';
import { type FeedSearch, topicsOf } from '../feed/search.ts';
import { useFeed, useThrottled } from '../feed/use-feed.ts';
import { clearFeed, type FeedScope, scopeKey, useLive } from '../live.ts';

export type FeedPageProps = {
  scope: FeedScope;
  search: FeedSearch;
  /** Writes search params to the URL (replacing the history entry); `undefined` removes a param. */
  onSearchChange: (patch: Partial<FeedSearch>) => void;
};

const QUERY_DEBOUNCE_MS = 150;
const WIDE_QUERY = '(min-width: 1024px)';

/** True from 1024px up, where the drawer docks next to the list; below that it is a sheet. */
function useWide(): boolean {
  return useSyncExternalStore(
    (notify) => {
      const mql = window.matchMedia(WIDE_QUERY);
      mql.addEventListener('change', notify);
      return () => mql.removeEventListener('change', notify);
    },
    () => window.matchMedia(WIDE_QUERY).matches,
    () => true,
  );
}

const label = (scope: FeedScope) =>
  scope.kind === 'all' ? 'Messages from all topics' : `Messages for ${scope.topicId}`;

function FeedScreen({ scope, search, onSearchChange }: FeedPageProps) {
  // One hold mechanism: paused by the user, or scrolled away from the top. Held rows are frozen.
  const [paused, setPaused] = useState(false);
  const [scrolledAway, setScrolledAway] = useState(false);
  const [scrollToTop, setScrollToTop] = useState(0);
  const held = paused || scrolledAway;

  const selectedTopics = useMemo(() => topicsOf(search.topics), [search.topics]);
  const query = search.q ?? '';
  const filter = useMemo<FeedFilter>(
    () => ({ query, topics: scope.kind === 'all' ? selectedTopics : null }),
    [query, selectedTopics, scope.kind],
  );
  const { view, feed, watermark } = useFeed(scope, filter, held);

  const topicIds = useLive((s) => s.topics);
  const topic = scope.kind === 'topic' ? topicIds.find((t) => t.id === scope.topicId) : undefined;
  const available = useMemo(() => topicIds.map((t) => t.id), [topicIds]);
  const rate = useLive((s) =>
    scope.kind === 'all'
      ? (s.stats?.rate ?? 0)
      : (s.stats?.topics.find((t) => t.id === scope.topicId)?.rate ?? 0),
  );

  // The search field is ahead of the URL by the debounce; the URL stays the source for everything else.
  const [text, setText] = useState(query);
  const written = useRef(query);
  const searchRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (query !== written.current) {
      written.current = query;
      setText(query);
    }
  }, [query]);
  useEffect(() => {
    if (text === written.current) return;
    const timer = setTimeout(() => {
      written.current = text;
      onSearchChange({ q: text === '' ? undefined : text });
    }, QUERY_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [text, onSearchChange]);

  const counts = useThrottled({
    shown: view.rows.length,
    total: view.base.length,
    size: feed.buffer.size,
    pending: view.pending,
  });

  const resume = () => {
    setPaused(false);
    setScrollToTop((n) => n + 1);
  };
  const togglePause = () => (paused ? resume() : setPaused(true));
  const clear = () => {
    const hidden = clearFeed(scope);
    toast(`Cleared ${formatCount(hidden, 'message')} from this view`);
  };
  const clearSearch = () => {
    written.current = '';
    setText('');
    onSearchChange({ q: undefined, topics: undefined });
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (isTypingTarget(e)) return;
      if (e.key === '/') {
        e.preventDefault();
        searchRef.current?.focus();
        searchRef.current?.select();
      } else if (e.key === 'p') {
        e.preventDefault();
        if (paused) {
          setPaused(false);
          setScrollToTop((n) => n + 1);
        } else setPaused(true);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [paused]);

  let empty: React.ReactNode;
  if (view.base.length > 0) {
    empty = <NoMatches total={view.base.length} query={query} onClear={clearSearch} />;
  } else if (watermark > 0) empty = <FeedCleared />;
  else if (scope.kind === 'topic') {
    empty = <NoMessages topicId={scope.topicId} observingSince={topic?.observingSince ?? null} />;
  } else empty = <WaitingForMessages />;

  const showPill = scrolledAway && !paused && counts.pending > 0;

  // The drawer: the `m` param is the only state. Closing returns focus to the row, or to the grid.
  const wide = useWide();
  const selected = search.m ?? null;
  const listRef = useRef<FeedListHandle>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const close = useCallback(() => {
    if (selected === null) return;
    const seq = selected;
    onSearchChange({ m: undefined });
    requestAnimationFrame(() => listRef.current?.focusRow(seq));
  }, [selected, onSearchChange]);
  useEffect(() => {
    if (selected === null || !wide) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !isTypingTarget(e)) close();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [selected, wide, close]);

  const edit = useCallback(
    (message: MessageDto, bytes: Uint8Array) => {
      if (wide) {
        openRepublish(message, bytes);
        return;
      }
      // Below 1024px the message is a sheet: it closes first, and focus later goes back to its row.
      const { seq } = message;
      onSearchChange({ m: undefined });
      requestAnimationFrame(() => openRepublish(message, bytes, () => listRef.current?.focusRow(seq)));
    },
    [wide, onSearchChange],
  );

  const feedColumn = (
    <div className="flex h-full min-h-0 flex-col">
      <FeedToolbar
        paused={paused}
        pending={counts.pending}
        query={text}
        onQueryChange={setText}
        onQueryEscape={() => {
          written.current = '';
          setText('');
          onSearchChange({ q: undefined });
          searchRef.current?.blur();
        }}
        searchRef={searchRef}
        topicFilter={
          scope.kind === 'all'
            ? {
                available,
                selected: selectedTopics ?? [],
                onChange: (ids) => onSearchChange({ topics: ids.length > 0 ? ids.join(',') : undefined }),
              }
            : undefined
        }
        canClear={view.base.length > 0 || view.pending > 0}
        onClear={clear}
        onTogglePause={togglePause}
      />
      <div className="relative flex min-h-0 flex-1 flex-col">
        <FeedList
          rows={view.rows}
          showTopic={scope.kind === 'all'}
          label={label(scope)}
          selectedSeq={selected}
          onSelect={(seq) => onSearchChange({ m: seq })}
          onScrolledAwayChange={setScrolledAway}
          scrollToTop={scrollToTop}
          empty={empty}
          listRef={listRef}
        />
        {showPill && (
          <button
            type="button"
            onClick={() => setScrollToTop((n) => n + 1)}
            className="absolute top-10 left-1/2 z-20 h-6 -translate-x-1/2 rounded-full bg-primary px-3 text-xs font-semibold text-primary-foreground tabular-nums shadow-md outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
          >
            {new Intl.NumberFormat('en-US').format(counts.pending)} new
          </button>
        )}
      </div>
      <FeedFooter
        shown={counts.shown}
        total={counts.total}
        capped={counts.size >= feed.buffer.capacity}
        capacity={feed.buffer.capacity}
        rate={rate}
      />
    </div>
  );

  // The feed panel keeps its place in the tree, so opening the drawer never remounts the list.
  return (
    <>
      <ResizablePanelGroup orientation="horizontal" className="h-full">
        <ResizablePanel id="feed" minSize={320}>
          {feedColumn}
        </ResizablePanel>
        {selected !== null && wide && (
          <>
            <ResizableHandle withHandle />
            <ResizablePanel id="drawer" defaultSize={480} minSize={360} maxSize={720}>
              <MessageDrawer seq={selected} onClose={close} onEdit={edit} />
            </ResizablePanel>
          </>
        )}
      </ResizablePanelGroup>
      {!wide && (
        <Sheet open={selected !== null} onOpenChange={(open) => !open && close()}>
          <SheetContent
            side="right"
            showCloseButton={false}
            initialFocus={closeRef}
            className="w-full gap-0 p-0 data-[side=right]:sm:max-w-[100vw]"
          >
            <SheetTitle className="sr-only">Message</SheetTitle>
            {selected !== null && (
              <MessageDrawer seq={selected} onClose={close} closeRef={closeRef} onEdit={edit} />
            )}
          </SheetContent>
        </Sheet>
      )}
    </>
  );
}

/** One screen for every scope: all topics, or a single topic. */
export function FeedPage(props: FeedPageProps) {
  const { scope } = props;
  const loaded = useLive((s) => s.startedAt !== null);
  const known = useLive((s) => scope.kind === 'all' || s.topics.some((t) => t.id === scope.topicId));
  if (!loaded) return <FeedSkeleton />;
  if (!known && scope.kind === 'topic') return <TopicNotFound topicId={scope.topicId} />;
  // A new scope starts with a fresh screen: no leftover scroll, hold or typed text.
  return <FeedScreen key={scopeKey(scope)} {...props} />;
}
