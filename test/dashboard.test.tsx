import { createMemoryHistory, createRootRoute, createRouter, RouterProvider } from '@tanstack/react-router';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, test } from 'vitest';
import type { StatsDto, TopicDto } from '../shared/types.ts';
import { Sparkline, sparklinePoints } from '../web/components/sparkline.tsx';
import { throughputPoints } from '../web/components/throughput-chart.tsx';
import { StatCards, TopicTable } from '../web/pages/dashboard.tsx';

// Zustand renders its initial state on the server, so these tests render components that take props.
const html = (props: Parameters<typeof StatCards>[0]) => renderToStaticMarkup(<StatCards {...props} />);

describe('StatCards', () => {
  test('renders the four captions and both sub-captions', () => {
    const out = html({ topics: 3, subscriptions: 2, observed: 120, rate: 4.2 });
    for (const text of [
      'Topics',
      'Subscriptions',
      'Messages observed',
      'observed since start',
      'Messages per second',
      'last 5 seconds',
    ]) {
      expect(out).toContain(text);
    }
    expect(out).toContain('4.2');
  });

  test('shows 0 values as 0', () => {
    const out = html({ topics: 0, subscriptions: 0, observed: 0, rate: 0 });
    expect(out.match(/>0</g)).toHaveLength(4);
  });

  test('a total above 9,999 is compact', () => {
    expect(html({ topics: 1, subscriptions: 1, observed: 12_400, rate: 12.3 })).toContain('12.4K');
  });
});

const zeros = () => new Array<number>(60).fill(0);

const statsFor = (topics: { id: string; total: number; rate: number }[], at: string): StatsDto => ({
  at,
  subscriptionCount: 0,
  observed: topics.reduce((n, t) => n + t.total, 0),
  rate: 0,
  buckets: zeros(),
  topics: topics.map((t) => ({ ...t, buckets: zeros() })),
});

describe('throughputPoints', () => {
  test('returns 60 points, the last one being the last completed second before at', () => {
    const at = new Date(2026, 11, 22, 14, 2, 11, 400);
    const buckets = zeros();
    buckets[59] = 7;
    buckets[0] = 2;
    const points = throughputPoints({ ...statsFor([], at.toISOString()), buckets });
    expect(points).toHaveLength(60);
    expect(points.at(-1)).toMatchObject({ count: 7, time: '14:02:10' });
    expect(points[0]).toMatchObject({ count: 2, time: '14:01:11' });
  });
});

describe('Sparkline', () => {
  test('draws one polyline scaled to its own maximum, zero at the bottom', () => {
    const out = renderToStaticMarkup(<Sparkline buckets={[0, 5, 10]} />);
    expect(out.match(/<polyline/g)).toHaveLength(1);
    expect(sparklinePoints([0, 5, 10], 96, 24)).toEqual([
      [0, 23],
      [48, 12],
      [96, 1],
    ]);
  });

  test('all-zero buckets give a flat baseline without NaN', () => {
    const points = sparklinePoints(zeros(), 96, 24);
    expect(new Set(points.map(([, y]) => y))).toEqual(new Set([23]));
    expect(renderToStaticMarkup(<Sparkline buckets={zeros()} />)).not.toContain('NaN');
    expect(sparklinePoints([], 96, 24).flat().some(Number.isNaN)).toBe(false);
    expect(sparklinePoints([4], 96, 24).flat().some(Number.isNaN)).toBe(false);
  });

  test('is hidden from assistive technology', () => {
    expect(renderToStaticMarkup(<Sparkline buckets={[1, 2]} />)).toContain('aria-hidden="true"');
  });
});

async function inRouter(ui: React.ReactNode): Promise<string> {
  const router = createRouter({
    routeTree: createRootRoute({ component: () => ui }),
    history: createMemoryHistory({ initialEntries: ['/'] }),
  });
  await router.load();
  return renderToStaticMarkup(<RouterProvider router={router} />);
}

describe('TopicTable', () => {
  const topics: TopicDto[] = [
    { id: 'orders.paid', observingSince: new Date(2026, 11, 22, 14, 2, 11).toISOString() },
    { id: 'audit.log', observingSince: new Date(2026, 11, 22, 9, 0, 5).toISOString() },
    { id: 'quiet', observingSince: null },
  ];
  const at = new Date(2026, 11, 22, 14, 5, 0).toISOString();

  test('lists topics alphabetically whatever their traffic', async () => {
    const stats = statsFor(
      [
        { id: 'orders.paid', total: 9000, rate: 40 },
        { id: 'audit.log', total: 1, rate: 0.4 },
      ],
      at,
    );
    const out = await inRouter(<TopicTable topics={topics} stats={stats} emulatorHost="h" projectId="p" />);
    const order = ['audit.log', 'orders.paid', 'quiet'].map((id) => out.indexOf(`>${id}<`));
    expect(order.every((i) => i >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    expect(out).toContain('href="/topics/orders.paid"');
  });

  test('shows 0 for a topic without stats and the observing time', async () => {
    const stats = statsFor([{ id: 'audit.log', total: 12_400, rate: 12.3 }], at);
    const out = await inRouter(<TopicTable topics={topics} stats={stats} emulatorHost="h" projectId="p" />);
    expect(out).toContain('12.4K');
    expect(out).toContain('Observing since');
    expect(out).toContain('09:00:05');
    expect(out).toContain('14:02:11');
    // quiet: total 0, rate 0, no time yet
    expect(out.match(/>0</g)?.length).toBeGreaterThanOrEqual(2);
    expect(out).toContain('—');
  });

  test('renders No topics yet with zero topics', async () => {
    const out = await inRouter(
      <TopicTable topics={[]} stats={statsFor([], at)} emulatorHost="localhost:8085" projectId="demo" />,
    );
    expect(out).toContain('No topics yet');
    expect(out).toContain('localhost:8085');
    expect(out).toContain('demo');
  });
});
