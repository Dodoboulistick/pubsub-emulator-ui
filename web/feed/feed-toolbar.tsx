import { EraserIcon, PauseIcon, PlayIcon, SearchIcon } from 'lucide-react';
import type { Ref } from 'react';
import { Button } from '@/components/ui/button';
import {
  Combobox,
  ComboboxContent,
  ComboboxEmpty,
  ComboboxInput,
  ComboboxItem,
  ComboboxList,
} from '@/components/ui/combobox';
import { InputGroup, InputGroupAddon, InputGroupInput } from '@/components/ui/input-group';
import { Kbd } from '@/components/ui/kbd';
import { formatCount, formatRate } from '@/lib/format';
import { cn } from '@/lib/utils';

export type FeedFooterProps = {
  shown: number;
  total: number;
  /** The browser buffer is at its capacity: older messages were dropped. */
  capped: boolean;
  capacity: number;
  rate: number;
};

/** The 32px bar under the list: counts on the left, this view's rate on the right. */
export function FeedFooter({ shown, total, capped, capacity, rate }: FeedFooterProps) {
  const cap = new Intl.NumberFormat('en-US').format(capacity);
  return (
    <footer className="flex h-8 shrink-0 items-center justify-between gap-4 border-t bg-card px-3 text-xs font-semibold text-muted-foreground">
      <span className="min-w-0 truncate tabular-nums">
        Showing {new Intl.NumberFormat('en-US').format(shown)} of {formatCount(total, 'message')}
        {capped && `. The browser keeps the latest ${cap}; older messages are dropped.`}
      </span>
      <span className="shrink-0 tabular-nums">{formatRate(rate)} msg/s</span>
    </footer>
  );
}

export type FeedToolbarProps = {
  paused: boolean;
  /** Matching messages that arrived while the list was held. */
  pending: number;
  /** The text in the search field, which may be ahead of the URL by the debounce. */
  query: string;
  onQueryChange: (text: string) => void;
  /** Esc in the search field: clear the text and leave the field. */
  onQueryEscape: () => void;
  searchRef?: Ref<HTMLInputElement>;
  /** Present on All topics only. */
  topicFilter?: {
    available: readonly string[];
    selected: readonly string[];
    onChange: (ids: string[]) => void;
  };
  canClear: boolean;
  onClear: () => void;
  onTogglePause: () => void;
};

function LiveIndicator({ paused }: { paused: boolean }) {
  return (
    <div className="flex shrink-0 items-center gap-2 text-xs font-semibold" data-testid="live-indicator">
      <span
        className={cn('size-2 rounded-full', paused ? 'bg-muted-foreground' : 'bg-success')}
        aria-hidden="true"
      />
      <span className={paused ? 'text-muted-foreground' : undefined}>{paused ? 'Paused' : 'Live'}</span>
    </div>
  );
}

/** The 48px bar over the list: live state, search, topic filter, Clear feed and Pause feed. */
export function FeedToolbar({
  paused,
  pending,
  query,
  onQueryChange,
  onQueryEscape,
  searchRef,
  topicFilter,
  canClear,
  onClear,
  onTogglePause,
}: FeedToolbarProps) {
  return (
    <div className="flex h-12 shrink-0 items-center gap-2 border-b bg-card px-3">
      <LiveIndicator paused={paused} />
      <InputGroup className="w-80 shrink">
        <InputGroupAddon>
          <SearchIcon aria-hidden="true" />
        </InputGroupAddon>
        <InputGroupInput
          ref={searchRef}
          type="text"
          value={query}
          placeholder="Search payload, attributes, IDs"
          aria-label="Search messages"
          autoComplete="off"
          spellCheck={false}
          onChange={(e) => onQueryChange(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Escape') {
              e.preventDefault();
              e.stopPropagation();
              onQueryEscape();
            }
          }}
        />
        <InputGroupAddon align="inline-end">
          <Kbd aria-hidden="true">/</Kbd>
        </InputGroupAddon>
      </InputGroup>
      {topicFilter && <TopicFilter {...topicFilter} />}
      <div className="ml-auto flex shrink-0 items-center gap-2">
        <Button variant="ghost" onClick={onClear} disabled={!canClear}>
          <EraserIcon aria-hidden="true" />
          Clear feed
        </Button>
        {paused ? (
          <Button variant="default" onClick={onTogglePause}>
            <PlayIcon aria-hidden="true" />
            {`Resume feed (${new Intl.NumberFormat('en-US').format(pending)} new)`}
          </Button>
        ) : (
          <Button variant="outline" onClick={onTogglePause}>
            <PauseIcon aria-hidden="true" />
            Pause feed
          </Button>
        )}
      </div>
    </div>
  );
}

/** Multi-select over the topics; nothing selected means every topic. */
function TopicFilter({ available, selected, onChange }: NonNullable<FeedToolbarProps['topicFilter']>) {
  const placeholder =
    selected.length === 0
      ? 'All topics'
      : selected.length === 1
        ? (selected[0] as string)
        : `${selected.length} topics`;
  return (
    <Combobox
      multiple
      items={[...available]}
      value={[...selected]}
      onValueChange={(next) => onChange(next as string[])}
    >
      <ComboboxInput placeholder={placeholder} aria-label="Filter by topic" className="w-52 shrink-0" />
      <ComboboxContent>
        <ComboboxEmpty>No topics found</ComboboxEmpty>
        <ComboboxList>
          {(id: string) => (
            <ComboboxItem key={id} value={id}>
              <span className="truncate font-mono text-xs">{id}</span>
            </ComboboxItem>
          )}
        </ComboboxList>
      </ComboboxContent>
    </Combobox>
  );
}
