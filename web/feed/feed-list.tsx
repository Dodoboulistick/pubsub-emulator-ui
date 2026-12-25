import { useVirtualizer } from '@tanstack/react-virtual';
import { TagIcon } from 'lucide-react';
import { memo, useCallback, useEffect, useImperativeHandle, useRef, useState } from 'react';
import { ReplayedBadge } from '@/components/replayed-badge';
import { Badge } from '@/components/ui/badge';
import { formatBytes, formatTimeMs, shortId } from '@/lib/format';
import { cn } from '@/lib/utils';
import type { MessageDto } from '../../shared/types.ts';

export const ROW_HEIGHT = 40;
export const HEADER_HEIGHT = 32;
const OVERSCAN = 10;
/** The list counts as scrolled away from the top beyond this many pixels. */
export const TOP_SLACK = 4;
const PREVIEW_CHARS = 400;

// Whole class strings, so Tailwind sees them. The ordering key column is hidden when the list itself is
// narrow (a container query: the docked drawer takes width from the list, not from the window).
const GRID_ALL =
  'grid-cols-[96px_160px_112px_80px_minmax(0,1fr)_64px] @[900px]:grid-cols-[96px_160px_112px_80px_128px_minmax(0,1fr)_64px]';
const GRID_TOPIC =
  'grid-cols-[96px_112px_80px_minmax(0,1fr)_64px] @[740px]:grid-cols-[96px_112px_80px_128px_minmax(0,1fr)_64px]';
const gridClass = (showTopic: boolean) =>
  cn('grid items-center gap-x-2 px-3', showTopic ? GRID_ALL : GRID_TOPIC);

const keyColumn = (showTopic: boolean) =>
  showTopic ? 'hidden min-w-0 @[900px]:block' : 'hidden min-w-0 @[740px]:block';

function preview(text: string): string {
  return text.slice(0, PREVIEW_CHARS).replace(/\s+/g, ' ').trim();
}

/**
 * The cells of one row. It depends on the message alone, so rows that merely shift position (a new
 * message above them) are not rendered again.
 */
export const FeedRowCells = memo(function FeedRowCells({
  message: m,
  showTopic,
}: {
  message: MessageDto;
  showTopic: boolean;
}) {
  const attributeCount = Object.keys(m.attributes).length;
  return (
    <>
      <td className="block truncate font-mono text-xs text-muted-foreground tabular-nums">
        {formatTimeMs(m.publishTime)}
      </td>
      {showTopic && (
        <td className="block min-w-0" title={m.topicId}>
          <Badge variant="secondary" className="max-w-full justify-start truncate font-mono">
            {m.topicId}
          </Badge>
        </td>
      )}
      <td className="block truncate font-mono text-xs" title={m.messageId}>
        {shortId(m.messageId)}
      </td>
      <td className="block min-w-0">
        {attributeCount > 0 && (
          <Badge
            variant="outline"
            className="font-mono tabular-nums"
            title={`${attributeCount} ${attributeCount === 1 ? 'attribute' : 'attributes'}`}
          >
            <TagIcon aria-hidden="true" />
            {attributeCount}
          </Badge>
        )}
      </td>
      <td className={keyColumn(showTopic)} title={m.orderingKey || undefined}>
        {m.orderingKey !== '' && (
          <Badge variant="outline" className="max-w-full justify-start truncate font-mono">
            {m.orderingKey}
          </Badge>
        )}
      </td>
      <td className="flex min-w-0 items-center gap-1 font-mono text-xs">
        <ReplayedBadge topicId={m.topicId} messageId={m.messageId} />
        {m.encoding === 'base64' && (
          <Badge variant="outline" className="shrink-0">
            base64
          </Badge>
        )}
        <span className="min-w-0 flex-1 truncate">{preview(m.preview)}</span>
        {m.truncated && (
          <Badge variant="outline" className="shrink-0">
            truncated
          </Badge>
        )}
      </td>
      <td className="block truncate text-right font-mono text-xs text-muted-foreground tabular-nums">
        {formatBytes(m.size)}
      </td>
    </>
  );
});

/** Column headers, in the same grid as the rows. */
function HeaderRow({ showTopic }: { showTopic: boolean }) {
  const head = 'block truncate text-left text-xs font-semibold text-muted-foreground';
  return (
    <thead className="sticky top-0 z-10 block bg-card">
      <tr
        aria-rowindex={1}
        className={cn(gridClass(showTopic), 'border-b')}
        style={{ height: HEADER_HEIGHT }}
      >
        <th scope="col" className={head}>
          Time
        </th>
        {showTopic && (
          <th scope="col" className={head}>
            Topic
          </th>
        )}
        <th scope="col" className={head}>
          Message ID
        </th>
        <th scope="col" className={head}>
          Attributes
        </th>
        <th scope="col" className={cn(head, keyColumn(showTopic))}>
          Ordering key
        </th>
        <th scope="col" className={head}>
          Payload
        </th>
        <th scope="col" className={cn(head, 'text-right')}>
          Size
        </th>
      </tr>
    </thead>
  );
}

/** True when a key event belongs to a text field or carries a modifier, so shortcuts must stay out. */
export function isTypingTarget(e: KeyboardEvent): boolean {
  if (e.ctrlKey || e.metaKey || e.altKey) return true;
  const target = e.target;
  if (!(target instanceof HTMLElement)) return false;
  return (
    target.isContentEditable ||
    target.closest(
      'input, textarea, select, [role="combobox"], [role="listbox"], [role="dialog"], [role="alertdialog"]',
    ) !== null
  );
}

export type FeedListProps = {
  /** Ascending: the newest message is last, and shown on top. */
  rows: readonly MessageDto[];
  showTopic: boolean;
  label: string;
  selectedSeq: number | null;
  onSelect: (seq: number) => void;
  onScrolledAwayChange: (away: boolean) => void;
  /** Goes up whenever the list must jump back to the newest message. */
  scrollToTop: number;
  /** Shown instead of rows when there are none. */
  empty?: React.ReactNode;
  /** Set by the page so Esc and the drawer can return focus to a row. */
  listRef?: React.Ref<FeedListHandle>;
};

export type FeedListHandle = {
  /** Focuses the row of this message, or the grid when the row is not on screen. */
  focusRow(seq: number): void;
};

/** The virtualized message grid. Rows are 40px each, so only the visible ones and a few more exist. */
export function FeedList({
  rows,
  showTopic,
  label,
  selectedSeq,
  onSelect,
  onScrolledAwayChange,
  scrollToTop,
  empty,
  listRef,
}: FeedListProps) {
  const scroller = useRef<HTMLTableElement>(null);
  const [focusSeq, setFocusSeq] = useState<number | null>(null);
  const away = useRef(false);
  const count = rows.length;
  // Index 0 is the newest message, which is the last of the ascending rows.
  const at = useCallback((index: number) => rows[count - 1 - index] as MessageDto, [rows, count]);

  const virtualizer = useVirtualizer({
    count,
    getScrollElement: () => scroller.current,
    estimateSize: () => ROW_HEIGHT,
    overscan: OVERSCAN,
    scrollMargin: HEADER_HEIGHT,
    getItemKey: (index) => at(index).seq,
  });
  const items = virtualizer.getVirtualItems();

  useEffect(() => {
    if (scrollToTop > 0) scroller.current?.scrollTo({ top: 0 });
  }, [scrollToTop]);

  const onScroll = () => {
    const isAway = (scroller.current?.scrollTop ?? 0) > TOP_SLACK;
    if (isAway !== away.current) {
      away.current = isAway;
      onScrolledAwayChange(isAway);
    }
  };

  // A list without rows is at the top, whatever the scroller still says.
  useEffect(() => {
    if (count === 0 && away.current) {
      away.current = false;
      onScrolledAwayChange(false);
    }
  }, [count, onScrolledAwayChange]);

  const indexOfSeq = useCallback(
    (seq: number) => {
      // Rows are ascending by seq: binary search, then flip to the newest-first index.
      let lo = 0;
      let hi = count;
      while (lo < hi) {
        const mid = (lo + hi) >>> 1;
        if ((rows[mid] as MessageDto).seq < seq) lo = mid + 1;
        else hi = mid;
      }
      return rows[lo]?.seq === seq ? count - 1 - lo : -1;
    },
    [rows, count],
  );

  const rowElement = useCallback(
    (seq: number) => scroller.current?.querySelector<HTMLElement>(`[data-seq="${seq}"]`) ?? null,
    [],
  );

  useImperativeHandle(
    listRef,
    () => ({
      focusRow(seq) {
        const el = indexOfSeq(seq) >= 0 ? rowElement(seq) : null;
        if (el) {
          setFocusSeq(seq);
          el.focus({ preventScroll: true });
        } else scroller.current?.focus({ preventScroll: true });
      },
    }),
    [indexOfSeq, rowElement],
  );

  // j and k move the roving focus; Enter and Space on a row are handled by the row.
  const move = useCallback(
    (delta: 1 | -1) => {
      if (count === 0) return;
      const current = focusSeq === null ? -1 : indexOfSeq(focusSeq);
      const next = Math.min(count - 1, Math.max(0, current < 0 ? 0 : current + delta));
      const seq = at(next).seq;
      setFocusSeq(seq);
      virtualizer.scrollToIndex(next, { align: 'auto' });
      requestAnimationFrame(() => rowElement(seq)?.focus({ preventScroll: true }));
    },
    [count, focusSeq, indexOfSeq, at, virtualizer, rowElement],
  );
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (isTypingTarget(e)) return;
      if (e.key === 'j') {
        e.preventDefault();
        move(1);
      } else if (e.key === 'k') {
        e.preventDefault();
        move(-1);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [move]);

  // The focused row scrolled out of the rendered range: the grid takes over, so the keys keep working.
  const renderedFocus = focusSeq !== null && items.some((v) => at(v.index).seq === focusSeq);
  useEffect(() => {
    if (focusSeq !== null && !renderedFocus) {
      setFocusSeq(null);
      if (document.activeElement === document.body) scroller.current?.focus({ preventScroll: true });
    }
  }, [focusSeq, renderedFocus]);

  return (
    <table
      ref={scroller}
      // biome-ignore lint/a11y/noNoninteractiveElementToInteractiveRole: a table whose rows are focusable and selectable is a grid (UI-SPEC Accessibility)
      role="grid"
      aria-label={label}
      aria-rowcount={count + 1}
      tabIndex={renderedFocus ? -1 : 0}
      // Where focus goes when a panel closes and the control that opened it is gone.
      data-focus-fallback=""
      onScroll={onScroll}
      className="@container relative block min-h-0 flex-1 overflow-auto outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
    >
      <HeaderRow showTopic={showTopic} />
      {count === 0 ? (
        <tbody className="block">
          <tr className="block">
            <td className="flex pt-12">{empty}</td>
          </tr>
        </tbody>
      ) : (
        <tbody className="relative block" style={{ height: virtualizer.getTotalSize() }}>
          {items.map((v) => {
            const m = at(v.index);
            const selected = m.seq === selectedSeq;
            return (
              <tr
                key={m.seq}
                data-seq={m.seq}
                aria-rowindex={v.index + 2}
                aria-selected={selected}
                tabIndex={m.seq === focusSeq ? 0 : -1}
                onClick={() => {
                  setFocusSeq(m.seq);
                  onSelect(m.seq);
                }}
                onFocus={() => setFocusSeq(m.seq)}
                onKeyDown={(e) => {
                  if ((e.key === 'Enter' || e.key === ' ') && !e.ctrlKey && !e.metaKey && !e.altKey) {
                    e.preventDefault();
                    onSelect(m.seq);
                  }
                }}
                className={cn(
                  gridClass(showTopic),
                  'absolute top-0 left-0 w-full cursor-pointer border-b outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset',
                  selected
                    ? 'bg-accent before:absolute before:inset-y-0 before:left-0 before:w-1 before:bg-primary'
                    : 'hover:bg-muted',
                )}
                style={{ height: ROW_HEIGHT, transform: `translateY(${v.start - HEADER_HEIGHT}px)` }}
              >
                <FeedRowCells message={m} showTopic={showTopic} />
              </tr>
            );
          })}
        </tbody>
      )}
    </table>
  );
}
