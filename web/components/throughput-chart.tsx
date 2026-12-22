import { Area, AreaChart, CartesianGrid, XAxis, YAxis } from 'recharts';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { type ChartConfig, ChartContainer, ChartTooltip } from '@/components/ui/chart';
import { Skeleton } from '@/components/ui/skeleton';
import { formatTime } from '@/lib/format';
import type { StatsDto } from '../../shared/types.ts';

export type ThroughputPoint = { index: number; count: number; time: string };

/** 60 points, oldest first; the last one is the last completed second before `stats.at`. */
export function throughputPoints(stats: StatsDto): ThroughputPoint[] {
  const nowSecond = Math.floor(Date.parse(stats.at) / 1000);
  const first = nowSecond - stats.buckets.length;
  return stats.buckets.map((count, index) => ({
    index,
    count,
    time: formatTime(new Date((first + index) * 1000).toISOString()),
  }));
}

// A fixed key: the chart writes its config into a style element, so a topic name must never become one.
const CONFIG = { count: { label: 'Messages per second', color: 'var(--chart-1)' } } satisfies ChartConfig;

const TICKS = [0, 30, 59];
const TICK_LABELS: Record<number, string> = { 0: '-60s', 30: '-30s', 59: 'now' };

export function ThroughputChart({ stats }: { stats: StatsDto }) {
  const points = throughputPoints(stats);
  const quiet = points.every((p) => p.count === 0);
  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-sm font-semibold">Throughput, last 60 seconds</CardTitle>
      </CardHeader>
      <CardContent className="relative">
        <ChartContainer config={CONFIG} className="aspect-auto h-[160px] w-full">
          <AreaChart data={points} margin={{ top: 8, right: 16, bottom: 0, left: 0 }}>
            <CartesianGrid vertical={false} stroke="var(--border)" />
            <XAxis
              dataKey="index"
              type="number"
              domain={[0, 59]}
              ticks={TICKS}
              tickFormatter={(i: number) => TICK_LABELS[i] ?? ''}
              tickLine={false}
              axisLine={false}
              interval={0}
            />
            <YAxis
              width={32}
              allowDecimals={false}
              domain={[0, (max: number) => Math.max(max, 1)]}
              tickLine={false}
              axisLine={false}
            />
            <ChartTooltip
              cursor={{ stroke: 'var(--border)' }}
              content={({ active, payload }) => {
                const point = payload?.[0]?.payload as ThroughputPoint | undefined;
                if (!active || !point) return null;
                return (
                  <div className="rounded-lg border bg-background px-2.5 py-1.5 font-mono text-xs shadow-md">
                    {point.count} msg/s at {point.time}
                  </div>
                );
              }}
            />
            <Area
              dataKey="count"
              type="linear"
              stroke="var(--color-count)"
              strokeWidth={2}
              fill="var(--color-count)"
              fillOpacity={0.12}
              dot={false}
              activeDot={{ r: 3 }}
              isAnimationActive={false}
            />
          </AreaChart>
        </ChartContainer>
        {quiet && (
          <div className="pointer-events-none absolute inset-x-4 top-2 bottom-6 flex items-center justify-center text-xs font-semibold text-muted-foreground">
            No traffic yet
          </div>
        )}
      </CardContent>
    </Card>
  );
}

/** Same height as the real card, no text. */
export function ThroughputChartSkeleton() {
  return (
    <Card aria-hidden="true">
      <CardHeader>
        <Skeleton className="h-5 w-48" />
      </CardHeader>
      <CardContent>
        <Skeleton className="h-[160px] w-full" />
      </CardContent>
    </Card>
  );
}
