import { Link } from '@tanstack/react-router';
import { InfoIcon } from 'lucide-react';
import { Sparkline } from '@/components/sparkline';
import { NoTopics } from '@/components/states';
import { ThroughputChart, ThroughputChartSkeleton } from '@/components/throughput-chart';
import { Card, CardHeader, CardTitle } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { formatCompact, formatRate, formatTime } from '@/lib/format';
import type { StatsDto, TopicDto } from '../../shared/types.ts';
import { useLive } from '../live.ts';

const OBSERVED_HELP =
  "Counted from this UI's own tap subscriptions since the UI started. The emulator keeps no message counts.";

export type StatCardsProps = {
  topics: number;
  subscriptions: number;
  observed: number;
  rate: number;
};

function StatCard({
  caption,
  sub,
  info,
  children,
}: {
  caption: string;
  sub?: string;
  info?: string;
  children: React.ReactNode;
}) {
  return (
    <Card className="gap-1 px-4">
      <div className="flex h-[18px] items-center gap-1 text-xs font-semibold text-muted-foreground">
        {caption}
        {info && (
          <Tooltip>
            <TooltipTrigger
              render={<button type="button" aria-label={info} className="rounded-sm outline-none" />}
            >
              <InfoIcon className="size-4" aria-hidden="true" />
            </TooltipTrigger>
            <TooltipContent>{info}</TooltipContent>
          </Tooltip>
        )}
      </div>
      <div className="text-display font-semibold tabular-nums">{children}</div>
      <div className="h-[18px] text-xs font-semibold text-muted-foreground">{sub}</div>
    </Card>
  );
}

/** Four plain-prop cards, so they render the same in the store-driven page and in tests. */
export function StatCards({ topics, subscriptions, observed, rate }: StatCardsProps) {
  return (
    <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
      <StatCard caption="Topics">{topics}</StatCard>
      <StatCard caption="Subscriptions">{subscriptions}</StatCard>
      <StatCard caption="Messages observed" sub="observed since start" info={OBSERVED_HELP}>
        <Total value={observed} />
      </StatCard>
      <StatCard caption="Messages per second" sub="last 5 seconds">
        {formatRate(rate)}
      </StatCard>
    </div>
  );
}

/** Same height as the real cards, no text. */
export function StatCardsSkeleton() {
  return (
    <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4" aria-hidden="true">
      {[0, 1, 2, 3].map((i) => (
        <Card key={i} className="gap-1 px-4">
          <Skeleton className="h-[18px] w-24" />
          <Skeleton className="h-[31px] w-16" />
          <Skeleton className="h-[18px] w-32" />
        </Card>
      ))}
    </div>
  );
}

const NO_BUCKETS = new Array<number>(60).fill(0);

function Total({ value }: { value: number }) {
  if (value <= 9999) return <>{formatCompact(value)}</>;
  return (
    <Tooltip>
      <TooltipTrigger render={<span className="cursor-default" />}>{formatCompact(value)}</TooltipTrigger>
      <TooltipContent>{value.toLocaleString('en-US')}</TooltipContent>
    </Tooltip>
  );
}

/**
 * One row per topic, alphabetical and never reordered by traffic, so rows do not jump.
 * Topics are matched to their stats through a Map, so a topic named "constructor" is safe.
 */
export function TopicTable({
  topics,
  stats,
  emulatorHost,
  projectId,
}: {
  topics: TopicDto[];
  stats: StatsDto | null;
  emulatorHost: string;
  projectId: string;
}) {
  const byId = new Map((stats?.topics ?? []).map((t) => [t.id, t]));
  const sorted = [...topics].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return (
    <Card className="gap-0 bg-background py-0">
      <CardHeader className="border-b bg-card py-4">
        <CardTitle className="text-sm font-semibold">Topics</CardTitle>
      </CardHeader>
      {sorted.length === 0 ? (
        <div className="p-4">
          <NoTopics emulatorHost={emulatorHost} projectId={projectId} />
        </div>
      ) : (
        <Table>
          <TableHeader className="bg-card">
            <TableRow>
              <TableHead className="text-xs font-semibold text-muted-foreground">Topic</TableHead>
              <TableHead className="text-right text-xs font-semibold text-muted-foreground">
                Observed
              </TableHead>
              <TableHead className="text-right text-xs font-semibold text-muted-foreground">Rate</TableHead>
              <TableHead className="text-xs font-semibold text-muted-foreground">Last 60 s</TableHead>
              <TableHead className="text-xs font-semibold text-muted-foreground">Observing since</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {sorted.map((t) => {
              const s = byId.get(t.id);
              return (
                <TableRow key={t.id} className="relative hover:bg-muted">
                  <TableCell className="max-w-64 font-mono text-xs">
                    <Tooltip>
                      <TooltipTrigger
                        render={
                          <Link
                            to="/topics/$topicId"
                            params={{ topicId: t.id }}
                            className="block truncate text-primary after:absolute after:inset-0 after:content-['']"
                          />
                        }
                      >
                        {t.id}
                      </TooltipTrigger>
                      <TooltipContent>{t.id}</TooltipContent>
                    </Tooltip>
                  </TableCell>
                  <TableCell className="text-right font-mono text-xs tabular-nums">
                    <Total value={s?.total ?? 0} />
                  </TableCell>
                  <TableCell className="text-right font-mono text-xs tabular-nums">
                    {formatRate(s?.rate ?? 0)}
                  </TableCell>
                  <TableCell>
                    <Sparkline buckets={s?.buckets ?? NO_BUCKETS} />
                  </TableCell>
                  <TableCell className="font-mono text-xs text-muted-foreground tabular-nums">
                    {t.observingSince ? formatTime(t.observingSince) : '—'}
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

function TopicTableSkeleton() {
  return (
    <Card className="gap-0 py-0" aria-hidden="true">
      <CardHeader className="border-b py-4">
        <Skeleton className="h-5 w-16" />
      </CardHeader>
      <div className="flex flex-col gap-2 p-4">
        {[0, 1, 2, 3].map((i) => (
          <Skeleton key={i} className="h-8 w-full" />
        ))}
      </div>
    </Card>
  );
}

export function Dashboard() {
  // Only stats, topics and status: the dashboard renders about once per second.
  const stats = useLive((s) => s.stats);
  const topics = useLive((s) => s.topics);
  const status = useLive((s) => s.status);
  if (!stats || !status) {
    return (
      <div className="flex flex-col gap-6 p-6">
        <StatCardsSkeleton />
        <ThroughputChartSkeleton />
        <TopicTableSkeleton />
      </div>
    );
  }
  return (
    <div className="flex flex-col gap-6 p-6">
      <StatCards
        topics={topics.length}
        subscriptions={stats.subscriptionCount}
        observed={stats.observed}
        rate={stats.rate}
      />
      <ThroughputChart stats={stats} />
      <TopicTable
        topics={topics}
        stats={stats}
        emulatorHost={status.emulatorHost}
        projectId={status.projectId}
      />
    </div>
  );
}
