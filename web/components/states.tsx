import { Link } from '@tanstack/react-router';
import { ActivityIcon, EraserIcon, HashIcon, InboxIcon, SearchXIcon } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from '@/components/ui/empty';
import { Skeleton } from '@/components/ui/skeleton';
import { formatCount, formatTime } from '@/lib/format';

/** Shown by the sidebar list and the dashboard table when the emulator has no topics. */
export function NoTopics({
  emulatorHost,
  projectId,
  compact = false,
}: {
  emulatorHost: string;
  projectId: string;
  /** For the narrow sidebar: no icon, smaller heading and text. */
  compact?: boolean;
}) {
  return (
    <Empty className={compact ? 'gap-2 p-2' : undefined}>
      <EmptyHeader>
        {!compact && (
          <EmptyMedia variant="icon">
            <HashIcon className="size-5" aria-hidden="true" />
          </EmptyMedia>
        )}
        <EmptyTitle className={compact ? 'text-sm font-semibold' : 'text-lg font-semibold'}>
          No topics yet
        </EmptyTitle>
        <EmptyDescription className={compact ? 'text-xs' : undefined}>
          Topics show up here as soon as an app creates one on{' '}
          <span className="font-mono text-xs">{emulatorHost}</span> in project{' '}
          <span className="font-mono text-xs">{projectId}</span>. If your apps use another project, restart
          with --project &lt;id&gt;.
        </EmptyDescription>
      </EmptyHeader>
    </Empty>
  );
}

/** Shown by the Subscriptions page when the emulator has none besides the UI's own taps. */
export function NoSubscriptions() {
  return (
    <Empty>
      <EmptyHeader>
        <EmptyMedia variant="icon">
          <InboxIcon className="size-5" aria-hidden="true" />
        </EmptyMedia>
        <EmptyTitle className="text-lg font-semibold">No subscriptions</EmptyTitle>
        <EmptyDescription>
          Subscriptions made by your apps or with Create subscription appear here. The UI's own tap
          subscriptions are hidden.
        </EmptyDescription>
      </EmptyHeader>
    </Empty>
  );
}

/** Quick-list rows before the first snapshot: same 32px rows as the real list, no text. */
export function TopicListSkeleton() {
  return (
    <div className="flex flex-col gap-1 p-2" aria-hidden="true">
      {[0, 1, 2, 3].map((i) => (
        <Skeleton key={i} className="h-8 w-full" />
      ))}
    </div>
  );
}

function EmptyIcon({ children }: { children: React.ReactNode }) {
  return <EmptyMedia variant="icon">{children}</EmptyMedia>;
}

/** An empty feed of one topic. */
export function NoMessages({ topicId, observingSince }: { topicId: string; observingSince: string | null }) {
  return (
    <Empty>
      <EmptyHeader>
        <EmptyIcon>
          <HashIcon className="size-5" aria-hidden="true" />
        </EmptyIcon>
        <EmptyTitle className="text-lg font-semibold">No messages yet</EmptyTitle>
        <EmptyDescription>
          Observing <span className="font-mono text-xs">{topicId}</span>
          {observingSince ? ` since ${formatTime(observingSince)}` : ''}. Messages published before that are
          not visible. Publish to this topic and it appears here within about a second.
        </EmptyDescription>
      </EmptyHeader>
    </Empty>
  );
}

/** An empty All topics feed. */
export function WaitingForMessages() {
  return (
    <Empty>
      <EmptyHeader>
        <EmptyIcon>
          <ActivityIcon className="size-5" aria-hidden="true" />
        </EmptyIcon>
        <EmptyTitle className="text-lg font-semibold">Waiting for messages</EmptyTitle>
        <EmptyDescription>
          Publish to any topic and it appears here within about a second. Messages from before a topic was
          observed are not shown.
        </EmptyDescription>
      </EmptyHeader>
    </Empty>
  );
}

/** The search or topic filter hides every message of the view. */
export function NoMatches({ total, query, onClear }: { total: number; query: string; onClear: () => void }) {
  return (
    <Empty>
      <EmptyHeader>
        <EmptyIcon>
          <SearchXIcon className="size-5" aria-hidden="true" />
        </EmptyIcon>
        <EmptyTitle className="text-lg font-semibold">No messages match</EmptyTitle>
        <EmptyDescription>
          {query === ''
            ? `None of the ${formatCount(total, 'message')} in this view are in the selected topics. Clear the filter to see everything.`
            : `None of the ${formatCount(total, 'message')} in this view contain "${query}". Clear the search to see everything.`}
        </EmptyDescription>
      </EmptyHeader>
      <Button variant="outline" size="sm" onClick={onClear}>
        Clear search
      </Button>
    </Empty>
  );
}

/** After Clear feed: nothing newer than the watermark has arrived yet. */
export function FeedCleared() {
  return (
    <Empty>
      <EmptyHeader>
        <EmptyIcon>
          <EraserIcon className="size-5" aria-hidden="true" />
        </EmptyIcon>
        <EmptyTitle className="text-lg font-semibold">Feed cleared</EmptyTitle>
        <EmptyDescription>
          New messages appear here. Clearing only hides messages in this tab; the UI server still holds its
          history.
        </EmptyDescription>
      </EmptyHeader>
    </Empty>
  );
}

/** A topic route whose topic is not on the emulator (any more). */
export function TopicNotFound({ topicId }: { topicId: string }) {
  return (
    <Empty>
      <EmptyHeader>
        <EmptyIcon>
          <HashIcon className="size-5" aria-hidden="true" />
        </EmptyIcon>
        <EmptyTitle className="text-lg font-semibold">Topic not found</EmptyTitle>
        <EmptyDescription>
          <span className="font-mono text-xs">{topicId}</span> no longer exists on the emulator.
        </EmptyDescription>
      </EmptyHeader>
      <Button variant="outline" size="sm" render={<Link to="/topics" />}>
        Back to topics
      </Button>
    </Empty>
  );
}

/** Rows of the final height before the first snapshot, so nothing jumps when the data arrives. */
export function FeedSkeleton({ rows = 12 }: { rows?: number }) {
  return (
    <div aria-hidden="true" data-testid="feed-skeleton">
      {Array.from({ length: rows }, (_, i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: static placeholders
        <div key={i} className="flex h-10 items-center border-b px-3">
          <Skeleton className="h-4 w-full" />
        </div>
      ))}
    </div>
  );
}
