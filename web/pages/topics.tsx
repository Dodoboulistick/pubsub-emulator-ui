import { Link } from '@tanstack/react-router';
import { ListPlusIcon, SendIcon, Trash2Icon } from 'lucide-react';
import { useState } from 'react';
import { CreateButton } from '@/components/create-button';
import { DeleteDialog, type DeleteTarget, deleteTarget } from '@/components/delete-dialog';
import { DELETE_ICON, RowAction } from '@/components/row-action';
import { NoTopics } from '@/components/states';
import { TruncatedAs } from '@/components/truncated';
import { Badge } from '@/components/ui/badge';
import { Card, CardHeader, CardTitle } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { formatCompact, formatRate, formatTime } from '@/lib/format';
import { openCreateSubscription, openCreateTopic, openPublish } from '@/lib/ui-store';
import type { StatsDto, SubscriptionDto, TopicDto } from '../../shared/types.ts';
import { useLive } from '../live.ts';

/** How many subscription names a row shows before `+N`. */
export const MAX_BADGES = 3;

const HEAD = 'text-xs font-semibold text-muted-foreground';
const byId = (a: { id: string }, b: { id: string }) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

/** The subscriptions of every topic in one pass. A Map, so a topic named "constructor" is safe. */
function groupByTopic(subscriptions: readonly SubscriptionDto[]): Map<string, SubscriptionDto[]> {
  const out = new Map<string, SubscriptionDto[]>();
  for (const s of subscriptions) {
    if (s.topicId === null) continue;
    const list = out.get(s.topicId);
    if (list) list.push(s);
    else out.set(s.topicId, [s]);
  }
  return out;
}

/** Up to three names as badges that open the subscription, then `+N`. */
function SubscriptionBadges({ subscriptions }: { subscriptions: SubscriptionDto[] }) {
  const shown = subscriptions.slice(0, MAX_BADGES);
  const rest = subscriptions.length - shown.length;
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-1">
      {shown.map((s) => (
        <Badge
          key={s.id}
          variant="outline"
          className="relative z-10 max-w-40 font-mono"
          render={<Link to="/subscriptions" search={{ s: s.id }} title={s.id} />}
        >
          <span className="truncate">{s.id}</span>
        </Badge>
      ))}
      {rest > 0 && <span className="text-xs text-muted-foreground">+{rest}</span>}
    </div>
  );
}

export type TopicsTableProps = {
  topics: TopicDto[];
  subscriptions: SubscriptionDto[];
  stats: StatsDto | null;
  emulatorHost: string;
  projectId: string;
  onCreate: () => void;
  /** The actions of a row. */
  onPublish: (topicId: string) => void;
  onAddSubscription: (topicId: string) => void;
  onDelete: (topicId: string) => void;
};

/** Which subscriptions receive from which topic, what has been observed on it, and the actions on it. */
export function TopicsTable({
  topics,
  subscriptions,
  stats,
  emulatorHost,
  projectId,
  onCreate,
  onPublish,
  onAddSubscription,
  onDelete,
}: TopicsTableProps) {
  const subsByTopic = groupByTopic(subscriptions);
  const statsById = new Map((stats?.topics ?? []).map((t) => [t.id, t]));
  const sorted = [...topics].sort(byId);
  return (
    <Card className="gap-0 bg-background py-0">
      <CardHeader className="items-center border-b bg-card py-4">
        <CardTitle className="text-sm font-semibold">Topics</CardTitle>
        <CreateButton label="Create topic" onClick={onCreate} />
      </CardHeader>
      {sorted.length === 0 ? (
        <div className="p-4">
          <NoTopics emulatorHost={emulatorHost} projectId={projectId} />
        </div>
      ) : (
        <Table>
          <TableHeader className="bg-card">
            <TableRow>
              <TableHead className={HEAD}>Topic</TableHead>
              <TableHead className={HEAD}>Subscriptions</TableHead>
              <TableHead className={HEAD}>Observing since</TableHead>
              <TableHead className={`${HEAD} text-right`}>Observed</TableHead>
              <TableHead className={`${HEAD} text-right`}>Rate</TableHead>
              <TableHead>
                <span className="sr-only">Actions</span>
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {sorted.map((t) => {
              const subs = [...(subsByTopic.get(t.id) ?? [])].sort(byId);
              const s = statsById.get(t.id);
              return (
                <TableRow key={t.id} className="relative hover:bg-muted">
                  <TableCell className="max-w-64 font-mono text-xs">
                    <TruncatedAs
                      text={t.id}
                      element={
                        <Link
                          to="/topics/$topicId"
                          params={{ topicId: t.id }}
                          className="block truncate text-primary after:absolute after:inset-0 after:content-['']"
                        />
                      }
                    />
                  </TableCell>
                  <TableCell>
                    <div className="flex items-center gap-2">
                      <span className="w-6 shrink-0 text-right font-mono text-xs tabular-nums">
                        {subs.length}
                      </span>
                      <SubscriptionBadges subscriptions={subs} />
                    </div>
                  </TableCell>
                  <TableCell className="font-mono text-xs text-muted-foreground tabular-nums">
                    {t.observingSince ? formatTime(t.observingSince) : '\u2014'}
                  </TableCell>
                  <TableCell className="text-right font-mono text-xs tabular-nums">
                    {formatCompact(s?.total ?? 0)}
                  </TableCell>
                  <TableCell className="text-right font-mono text-xs tabular-nums">
                    {formatRate(s?.rate ?? 0)}
                  </TableCell>
                  <TableCell>
                    {/* Above the stretched row link, so an action never follows it. */}
                    <div className="relative z-10 ml-auto flex w-fit gap-1">
                      <RowAction label={`Publish to ${t.id}`} onClick={() => onPublish(t.id)}>
                        <SendIcon aria-hidden="true" />
                      </RowAction>
                      <RowAction
                        label={`Add subscription to ${t.id}`}
                        onClick={() => onAddSubscription(t.id)}
                      >
                        <ListPlusIcon aria-hidden="true" />
                      </RowAction>
                      <RowAction
                        label={`Delete topic ${t.id}`}
                        className={DELETE_ICON}
                        onClick={() => onDelete(t.id)}
                      >
                        <Trash2Icon aria-hidden="true" />
                      </RowAction>
                    </div>
                  </TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      )}
    </Card>
  );
}

/** Rows of the final height before the first snapshot. */
export function TopicsSkeleton() {
  return (
    <Card className="gap-0 py-0" data-testid="topics-skeleton">
      <CardHeader className="items-center border-b py-4">
        <Skeleton className="h-5 w-16" aria-hidden="true" />
        <CreateButton label="Create topic" />
      </CardHeader>
      <div className="flex flex-col gap-2 p-4" aria-hidden="true">
        {[0, 1, 2, 3].map((i) => (
          <Skeleton key={i} className="h-8 w-full" />
        ))}
      </div>
    </Card>
  );
}

export function TopicsPage() {
  const status = useLive((s) => s.status);
  const stats = useLive((s) => s.stats);
  const topics = useLive((s) => s.topics);
  const subscriptions = useLive((s) => s.subscriptions);
  // Held by the page, not the row: the row is gone before the reply to the delete arrives.
  const [deleting, setDeleting] = useState<DeleteTarget | null>(null);
  return (
    <div className="flex flex-col gap-6 p-6">
      {!status || !stats ? (
        <TopicsSkeleton />
      ) : (
        <TopicsTable
          topics={topics}
          subscriptions={subscriptions}
          stats={stats}
          emulatorHost={status.emulatorHost}
          projectId={status.projectId}
          onCreate={openCreateTopic}
          onPublish={openPublish}
          onAddSubscription={openCreateSubscription}
          onDelete={(topicId) => setDeleting(deleteTarget('topic', topicId))}
        />
      )}
      <DeleteDialog target={deleting} onClose={() => setDeleting(null)} />
    </div>
  );
}
