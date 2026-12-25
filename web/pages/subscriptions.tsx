import { Link } from '@tanstack/react-router';
import { Trash2Icon } from 'lucide-react';
import { useState } from 'react';
import { CreateButton } from '@/components/create-button';
import { DeleteDialog, type DeleteTarget, deleteTarget } from '@/components/delete-dialog';
import { DELETE_ICON, RowAction } from '@/components/row-action';
import { NoSubscriptions } from '@/components/states';
import { SubscriptionPanel } from '@/components/subscription-panel';
import { Truncated, TruncatedAs } from '@/components/truncated';
import { Badge } from '@/components/ui/badge';
import { Card, CardHeader, CardTitle } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { formatDuration } from '@/lib/format';
import { openCreateSubscription } from '@/lib/ui-store';
import type { SubscriptionDto, TopicDto } from '../../shared/types.ts';
import { useLive } from '../live.ts';

/** Pub/Sub's own name for the topic of a subscription whose topic was deleted. */
export const DELETED_TOPIC = '_deleted-topic_';
export const DASH = '\u2014';

const HEAD = 'text-xs font-semibold text-muted-foreground';
/** A link inside a row that is itself clickable: it sits above the row's stretched button. */
const CELL_LINK = 'relative z-10 block truncate text-primary hover:underline';

/** The search params of /subscriptions: `s` is the name of the subscription whose panel is open. */
export type SubscriptionsSearch = { s?: string };

/**
 * The router parses a value that looks like JSON, so a subscription named `true` or `null` arrives as a
 * boolean or null. Names start with a letter, so no name is turned into a number. Anything else is dropped.
 */
export function parseSubscriptionsSearch(raw: Record<string, unknown>): SubscriptionsSearch {
  const v = raw.s;
  const text =
    typeof v === 'string'
      ? v
      : typeof v === 'boolean' || typeof v === 'number'
        ? String(v)
        : v === null
          ? 'null'
          : '';
  return text === '' ? {} : { s: text };
}

const byId = (a: { id: string }, b: { id: string }) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

function TopicCell({ topicId }: { topicId: string | null }) {
  if (topicId === null) return <span className="text-muted-foreground">{DELETED_TOPIC}</span>;
  return (
    <TruncatedAs
      text={topicId}
      element={<Link to="/topics/$topicId" params={{ topicId }} className={CELL_LINK} />}
    />
  );
}

/** A link when the dead-letter topic is one the emulator lists; plain text otherwise, never a made-up link. */
function DeadLetterCell({ name, known }: { name: string | null; known: ReadonlySet<string> }) {
  if (name === null) return <span className="text-muted-foreground">{DASH}</span>;
  if (!known.has(name)) return <Truncated text={name} />;
  return (
    <TruncatedAs
      text={name}
      element={<Link to="/topics/$topicId" params={{ topicId: name }} className={CELL_LINK} />}
    />
  );
}

/** The subscription whose panel is open: none when `s` names one that does not exist (any more). */
export function selectedSubscription(
  subscriptions: readonly SubscriptionDto[],
  name: string | null | undefined,
): SubscriptionDto | undefined {
  if (name === null || name === undefined) return undefined;
  return subscriptions.find((s) => s.id === name);
}

export type SubscriptionsTableProps = {
  subscriptions: SubscriptionDto[];
  topics: TopicDto[];
  /** The name of the subscription whose panel is open. */
  selected?: string | null;
  onSelect?: (name: string) => void;
  onCreate?: () => void;
  onDelete?: (name: string) => void;
};

/**
 * One row per subscription, alphabetical. The name is a button stretched over its row, so a click
 * anywhere or Enter on it selects; the links in the row sit above it and keep working.
 */
export function SubscriptionsTable({
  subscriptions,
  topics,
  selected,
  onSelect,
  onCreate,
  onDelete,
}: SubscriptionsTableProps) {
  const known = new Set(topics.map((t) => t.id));
  const sorted = [...subscriptions].sort(byId);
  return (
    <Card className="gap-0 bg-background py-0">
      <CardHeader className="items-center border-b bg-card py-4">
        <CardTitle className="text-sm font-semibold">Subscriptions</CardTitle>
        <CreateButton label="Create subscription" onClick={onCreate} />
      </CardHeader>
      {sorted.length === 0 ? (
        <div className="p-4">
          <NoSubscriptions />
        </div>
      ) : (
        <Table>
          <TableHeader className="bg-card">
            <TableRow>
              <TableHead className={HEAD}>Subscription</TableHead>
              <TableHead className={HEAD}>Topic</TableHead>
              <TableHead className={HEAD}>Type</TableHead>
              <TableHead className={HEAD}>Ack deadline</TableHead>
              <TableHead className={HEAD}>Ordering</TableHead>
              <TableHead className={HEAD}>Filter</TableHead>
              <TableHead className={HEAD}>Dead letter</TableHead>
              <TableHead>
                <span className="sr-only">Actions</span>
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {sorted.map((s) => (
              <TableRow
                key={s.id}
                data-state={selected === s.id ? 'selected' : undefined}
                className="relative hover:bg-muted"
              >
                <TableCell className="max-w-64 font-mono text-xs">
                  <TruncatedAs
                    text={s.id}
                    element={
                      <button
                        type="button"
                        onClick={() => onSelect?.(s.id)}
                        aria-haspopup="dialog"
                        data-subscription={s.id}
                        className="block w-full cursor-pointer truncate rounded-sm text-left outline-none after:absolute after:inset-0 after:content-[''] focus-visible:after:ring-2 focus-visible:after:ring-ring focus-visible:after:ring-inset"
                      />
                    }
                  />
                </TableCell>
                <TableCell className="max-w-48 font-mono text-xs">
                  <TopicCell topicId={s.topicId} />
                </TableCell>
                <TableCell>
                  <Badge variant="outline">{s.pushEndpoint === null ? 'Pull' : 'Push'}</Badge>
                </TableCell>
                <TableCell className="font-mono text-xs tabular-nums">
                  {s.ackDeadlineSeconds === null ? DASH : formatDuration(s.ackDeadlineSeconds)}
                </TableCell>
                <TableCell className="text-xs">{s.ordering ? 'On' : 'Off'}</TableCell>
                <TableCell className="max-w-56 font-mono text-xs">
                  {s.filter === null ? (
                    <span className="text-muted-foreground">{DASH}</span>
                  ) : (
                    <Truncated text={s.filter} />
                  )}
                </TableCell>
                <TableCell className="max-w-48 font-mono text-xs">
                  <DeadLetterCell name={s.deadLetterTopic} known={known} />
                </TableCell>
                <TableCell>
                  {/* Above the stretched row button, so it never opens the panel. */}
                  <div className="relative z-10 ml-auto flex w-fit">
                    <RowAction
                      label={`Delete subscription ${s.id}`}
                      className={DELETE_ICON}
                      onClick={() => onDelete?.(s.id)}
                    >
                      <Trash2Icon aria-hidden="true" />
                    </RowAction>
                  </div>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
    </Card>
  );
}

/** Rows of the final height before the first snapshot. */
export function SubscriptionsSkeleton() {
  return (
    <Card className="gap-0 py-0" data-testid="subscriptions-skeleton">
      <CardHeader className="items-center border-b py-4">
        <Skeleton className="h-5 w-28" aria-hidden="true" />
        <CreateButton label="Create subscription" />
      </CardHeader>
      <div className="flex flex-col gap-2 p-4" aria-hidden="true">
        {[0, 1, 2, 3].map((i) => (
          <Skeleton key={i} className="h-8 w-full" />
        ))}
      </div>
    </Card>
  );
}

export function SubscriptionsPage({
  selected,
  onSelect,
}: {
  selected?: string | null;
  onSelect?: (name: string | null) => void;
}) {
  const startedAt = useLive((s) => s.startedAt);
  const subscriptions = useLive((s) => s.subscriptions);
  const topics = useLive((s) => s.topics);
  // Held by the page, not the row: the row is gone before the reply to the delete arrives.
  const [deleting, setDeleting] = useState<DeleteTarget | null>(null);
  return (
    <div className="flex flex-col gap-6 p-6">
      {startedAt === null ? (
        <SubscriptionsSkeleton />
      ) : (
        <SubscriptionsTable
          subscriptions={subscriptions}
          topics={topics}
          selected={selected}
          onSelect={onSelect}
          onCreate={() => openCreateSubscription()}
          onDelete={(name) => setDeleting(deleteTarget('subscription', name))}
        />
      )}
      <DeleteDialog target={deleting} onClose={() => setDeleting(null)} />
      <SubscriptionPanel
        subscription={selectedSubscription(subscriptions, selected)}
        onClose={() => onSelect?.(null)}
      />
    </div>
  );
}
