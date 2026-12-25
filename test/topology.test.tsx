import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  defaultParseSearch,
  RouterProvider,
} from '@tanstack/react-router';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, test } from 'vitest';
import type { StatsDto, SubscriptionDto, TopicDto } from '../shared/types.ts';
import { NAV_ITEMS } from '../web/components/app-shell.tsx';
import { SubscriptionConfig } from '../web/components/subscription-panel.tsx';
import {
  parseSubscriptionsSearch,
  SubscriptionsSkeleton,
  SubscriptionsTable,
  selectedSubscription,
} from '../web/pages/subscriptions.tsx';
import { TopicsSkeleton, TopicsTable } from '../web/pages/topics.tsx';
import { createAppRouter } from '../web/router.tsx';
import { sub } from './helpers.ts';

async function inRouter(ui: React.ReactNode): Promise<string> {
  const router = createRouter({
    routeTree: createRootRoute({ component: () => ui }),
    history: createMemoryHistory({ initialEntries: ['/'] }),
  });
  await router.load();
  return renderToStaticMarkup(<RouterProvider router={router} />);
}

const topic = (id: string): TopicDto => ({ id, observingSince: null });

describe('SubscriptionsTable', () => {
  const topics = [topic('orders'), topic('orders-dead')];

  test('shows type, deadline, ordering, filter and dead letter, and a link to each topic', async () => {
    const subs: SubscriptionDto[] = [
      sub('orders-audit', 'orders', {
        ackDeadlineSeconds: 30,
        ordering: true,
        filter: 'attributes.kind = "refund"',
        deadLetterTopic: 'orders-dead',
      }),
      sub('orders-hook', 'orders', { pushEndpoint: 'http://localhost:9/hook', ordering: false }),
    ];
    const out = await inRouter(<SubscriptionsTable subscriptions={subs} topics={topics} />);
    for (const text of ['Pull', 'Push', '30 s', 'On', 'Off', 'orders-audit', 'orders-hook']) {
      expect(out).toContain(text);
    }
    expect(out).toContain('attributes.kind = &quot;refund&quot;');
    expect(out).toContain('href="/topics/orders"');
    expect(out).toContain('href="/topics/orders-dead"');
  });

  test('an absent value is an em dash, never undefined, null or an empty cell', async () => {
    const bare = sub('bare', 'orders', { ackDeadlineSeconds: null });
    const out = await inRouter(<SubscriptionsTable subscriptions={[bare]} topics={topics} />);
    // ack deadline, filter and dead letter
    expect(out.match(/\u2014/g)).toHaveLength(3);
    expect(out).not.toContain('undefined');
    expect(out).not.toContain('>null<');
    expect(out).not.toMatch(/<td[^>]*><\/td>/);
  });

  test('a deleted topic is plain text, and a dead letter topic the emulator does not list is not a link', async () => {
    const orphan = sub('orphan', null, { deadLetterTopic: 'projects/elsewhere/topics/dead' });
    const out = await inRouter(<SubscriptionsTable subscriptions={[orphan]} topics={topics} />);
    expect(out).toContain('_deleted-topic_');
    expect(out).not.toContain('href="/topics/_deleted-topic_"');
    expect(out).toContain('projects/elsewhere/topics/dead');
    expect(out).not.toContain('href="/topics/projects');
  });

  test('is alphabetical whatever the order it was given', async () => {
    const out = await inRouter(
      <SubscriptionsTable
        subscriptions={[sub('c-sub', 'orders'), sub('a-sub', 'orders'), sub('b-sub', 'orders')]}
        topics={topics}
      />,
    );
    const order = ['a-sub', 'b-sub', 'c-sub'].map((id) => out.indexOf(`data-subscription="${id}"`));
    expect(order.every((i) => i >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
  });

  test('every row has a delete button, under a header only screen readers see', async () => {
    const out = await inRouter(
      <SubscriptionsTable subscriptions={[sub('a-sub', 'orders'), sub('b-sub', null)]} topics={topics} />,
    );
    for (const id of ['a-sub', 'b-sub']) expect(out).toContain(`aria-label="Delete subscription ${id}"`);
    expect(out).toMatch(/<th[^>]*><span class="sr-only">Actions<\/span><\/th>/);
  });

  test('Create subscription is there with and without rows, and disabled in the skeleton', async () => {
    for (const list of [[sub('a-sub', 'orders')], []]) {
      const out = await inRouter(
        <SubscriptionsTable subscriptions={list} topics={topics} onCreate={() => {}} />,
      );
      expect(buttonTag(out, 'Create subscription')).toContain('data-focus-fallback=""');
      expect(buttonTag(out, 'Create subscription')).not.toContain('disabled=""');
    }
    const skeleton = renderToStaticMarkup(<SubscriptionsSkeleton />);
    expect(buttonTag(skeleton, 'Create subscription')).toContain('disabled=""');
  });

  test('renders No subscriptions for an empty list', async () => {
    const out = await inRouter(<SubscriptionsTable subscriptions={[]} topics={topics} />);
    expect(out).toContain('Subscriptions made by your apps or with Create subscription appear here.');
    expect(out).toContain('No subscriptions');
    expect(out).toContain('The UI&#x27;s own tap subscriptions are hidden.');
  });
});

describe('parseSubscriptionsSearch', () => {
  test('keeps a name as text, also when the router would turn it into a boolean or null', () => {
    expect(parseSubscriptionsSearch({ s: 'orders-worker' })).toEqual({ s: 'orders-worker' });
    expect(parseSubscriptionsSearch({ s: true })).toEqual({ s: 'true' });
    expect(parseSubscriptionsSearch({ s: null })).toEqual({ s: 'null' });
  });

  test('drops an empty or structured value', () => {
    expect(parseSubscriptionsSearch({})).toEqual({});
    expect(parseSubscriptionsSearch({ s: '' })).toEqual({});
    expect(parseSubscriptionsSearch({ s: { a: 1 } })).toEqual({});
    expect(parseSubscriptionsSearch({ s: ['x'] })).toEqual({});
  });
});

const stats = (topics: { id: string; total: number; rate: number }[]): StatsDto => ({
  at: new Date(2026, 11, 22, 14, 5, 0).toISOString(),
  subscriptionCount: 0,
  observed: 0,
  rate: 0,
  buckets: [],
  topics: topics.map((t) => ({ ...t, buckets: [] })),
});

/** The opening tag of the button that reads `label`. */
function buttonTag(out: string, label: string): string {
  const found = [...out.matchAll(/(<button[^>]*>)(.*?)<\/button>/g)].find((m) => m[2]?.endsWith(label));
  return found?.[1] ?? '';
}

const createButton = (out: string) => buttonTag(out, 'Create topic');
describe('TopicsTable', () => {
  const topics: TopicDto[] = [
    { id: 'orders', observingSince: new Date(2026, 11, 22, 14, 2, 11).toISOString() },
    { id: 'audit', observingSince: new Date(2026, 11, 22, 9, 0, 5).toISOString() },
    { id: 'quiet', observingSince: null },
  ];
  const props = {
    emulatorHost: 'localhost:8085',
    projectId: 'demo',
    onCreate: () => {},
    onPublish: () => {},
    onAddSubscription: () => {},
    onDelete: () => {},
  };

  test('lists topics alphabetically with the count of their subscriptions and a link to each feed', async () => {
    const subs = [sub('w1', 'orders'), sub('w2', 'orders'), sub('a1', 'audit')];
    const out = await inRouter(
      <TopicsTable topics={topics} subscriptions={subs} stats={stats([])} {...props} />,
    );
    const order = ['audit', 'orders', 'quiet'].map((id) => out.indexOf(`href="/topics/${id}"`));
    expect(order.every((i) => i >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    for (const text of ['Topic', 'Subscriptions', 'Observing since', 'Observed', 'Rate', '14:02:11']) {
      expect(out).toContain(text);
    }
  });

  test('shows at most 3 subscription names as badges linking to the subscription, then +N', async () => {
    const subs = ['s1', 's2', 's3', 's4', 's5'].map((id) => sub(id, 'orders'));
    const out = await inRouter(
      <TopicsTable topics={[topics[0] as TopicDto]} subscriptions={subs} stats={stats([])} {...props} />,
    );
    expect(out).toContain('href="/subscriptions?s=s1"');
    expect(out).toContain('href="/subscriptions?s=s3"');
    expect(out).not.toContain('href="/subscriptions?s=s4"');
    expect(out).toContain('+2');
    expect(out).toContain('>5<');
  });

  test('a topic without subscriptions shows 0 and no badge', async () => {
    const out = await inRouter(
      <TopicsTable topics={[topics[2] as TopicDto]} subscriptions={[]} stats={stats([])} {...props} />,
    );
    expect(out).toContain('>0<');
    expect(out).not.toContain('/subscriptions?s=');
    expect(out).not.toContain('+');
  });

  test('a subscription whose topic was deleted is not counted for any topic', async () => {
    const out = await inRouter(
      <TopicsTable
        topics={[topics[2] as TopicDto]}
        subscriptions={[sub('orphan', null)]}
        stats={stats([])}
        {...props}
      />,
    );
    expect(out).not.toContain('orphan');
  });

  test('shows the observed total and the rate, compact above 9,999', async () => {
    const out = await inRouter(
      <TopicsTable
        topics={[topics[0] as TopicDto]}
        subscriptions={[]}
        stats={stats([{ id: 'orders', total: 12_400, rate: 4.2 }])}
        {...props}
      />,
    );
    expect(out).toContain('12.4K');
    expect(out).toContain('4.2');
  });

  test('every row has its actions in order, under a header only screen readers see', async () => {
    const out = await inRouter(
      <TopicsTable topics={topics} subscriptions={[]} stats={stats([])} {...props} />,
    );
    for (const id of ['audit', 'orders', 'quiet']) {
      const labels = [`Publish to ${id}`, `Add subscription to ${id}`, `Delete topic ${id}`];
      const at = labels.map((l) => out.indexOf(`aria-label="${l}"`));
      expect(at.every((i) => i >= 0)).toBe(true);
      expect([...at].sort((a, b) => a - b)).toEqual(at);
    }
    expect(out).toMatch(/<th[^>]*><span class="sr-only">Actions<\/span><\/th>/);
  });

  test('Create topic is there with and without rows, and disabled in the skeleton', async () => {
    for (const list of [topics, []]) {
      const out = await inRouter(
        <TopicsTable topics={list} subscriptions={[]} stats={stats([])} {...props} />,
      );
      expect(createButton(out)).toContain('data-focus-fallback=""');
      expect(createButton(out)).not.toContain('disabled=""');
    }
    const skeleton = renderToStaticMarkup(<TopicsSkeleton />);
    expect(createButton(skeleton)).toContain('disabled=""');
  });

  test('no tap appears in either table', async () => {
    const subs = [sub('orders-worker', 'orders')];
    for (const table of [
      <TopicsTable key="t" topics={topics} subscriptions={subs} stats={stats([])} {...props} />,
      <SubscriptionsTable key="s" topics={topics} subscriptions={subs} />,
    ]) {
      expect(await inRouter(table)).not.toContain('pubsub-ui-tap--');
    }
  });

  test('renders No topics yet with zero topics', async () => {
    const out = await inRouter(<TopicsTable topics={[]} subscriptions={[]} stats={stats([])} {...props} />);
    expect(out).toContain('No topics yet');
    expect(out).toContain('localhost:8085');
  });

  test('a topic named like an Object.prototype key is safe', async () => {
    const out = await inRouter(
      <TopicsTable
        topics={[{ id: 'constructor', observingSince: null }]}
        subscriptions={[sub('w', 'constructor')]}
        stats={stats([])}
        {...props}
      />,
    );
    expect(out).toContain('href="/subscriptions?s=w"');
  });
});

describe('SubscriptionConfig', () => {
  const full = sub('orders-audit', 'orders', {
    ackDeadlineSeconds: 30,
    ordering: true,
    filter: 'attributes.kind = "refund"',
    deadLetterTopic: 'orders-dead',
    maxDeliveryAttempts: 7,
    retryMinSeconds: 5,
    retryMaxSeconds: 600,
    retainAcked: true,
    expirationSeconds: 86_400 * 31,
  });

  test('renders every field of the config', () => {
    const out = renderToStaticMarkup(<SubscriptionConfig subscription={full} />);
    for (const caption of [
      'Name',
      'Topic',
      'Delivery type',
      'Ack deadline',
      'Message ordering',
      'Filter',
      'Dead-letter topic',
      'Max delivery attempts',
      'Retry minimum backoff',
      'Retry maximum backoff',
      'Retain acknowledged messages',
      'Expiration',
    ]) {
      expect(out).toContain(caption);
    }
    for (const value of [
      'orders-audit',
      'Pull',
      '30 s',
      'On',
      'orders-dead',
      '>7<',
      '5 s',
      '600 s',
      'Yes',
      '31 days',
    ]) {
      expect(out).toContain(value);
    }
    expect(out).toContain('attributes.kind = &quot;refund&quot;');
    expect(out).not.toContain('Push endpoint');
  });

  test('shows the push endpoint only for a push subscription, as text and not as a link', () => {
    const push = sub('hook', 'orders', { pushEndpoint: 'javascript:alert(1)' });
    const out = renderToStaticMarkup(<SubscriptionConfig subscription={push} />);
    expect(out).toContain('Push');
    expect(out).toContain('Push endpoint');
    expect(out).toContain('javascript:alert(1)');
    expect(out).not.toContain('<a ');
    expect(out).not.toContain('href=');
  });

  test('every absent field is an em dash, and undefined or null never show', () => {
    const bare = sub('bare', null, { ackDeadlineSeconds: null });
    const out = renderToStaticMarkup(<SubscriptionConfig subscription={bare} />);
    // ack deadline, filter, dead-letter topic, max attempts, both backoffs, expiration
    expect(out.match(/\u2014/g)).toHaveLength(7);
    expect(out).toContain('_deleted-topic_');
    expect(out).not.toContain('undefined');
    expect(out).not.toContain('null');
    expect(out).not.toMatch(/<dd[^>]*><\/dd>/);
    expect(out).toContain('No');
  });

  test('wraps long names instead of truncating them', () => {
    const long = sub('x'.repeat(200), 'orders');
    const out = renderToStaticMarkup(<SubscriptionConfig subscription={long} />);
    expect(out).toContain('x'.repeat(200));
    expect(out).toContain('overflow-wrap:anywhere');
  });
});

describe('the selected subscription', () => {
  const subs = [sub('a', 'orders'), sub('true', 'orders')];

  test('is found by name, and a name that does not exist opens no panel', () => {
    expect(selectedSubscription(subs, 'a')?.id).toBe('a');
    expect(selectedSubscription(subs, 'nope')).toBeUndefined();
    expect(selectedSubscription(subs, null)).toBeUndefined();
    expect(selectedSubscription([], 'a')).toBeUndefined();
  });

  test('s survives a round trip through the URL as text', () => {
    // The router parses the query string like JSON; the route's validator turns it back into text.
    for (const name of ['orders-audit', 'true', 'null', 'a.b_c-1~x', 'sub with space']) {
      const url = `?s=${encodeURIComponent(name)}`;
      expect(parseSubscriptionsSearch(defaultParseSearch(url))).toEqual({ s: name });
    }
  });
});

describe('the app', () => {
  test('has the five routes of the UI-SPEC', () => {
    const router = createAppRouter({ history: createMemoryHistory(), root: () => null });
    expect(Object.keys(router.routesByPath).sort()).toEqual(
      ['/', '/feed', '/subscriptions', '/topics', '/topics/$topicId'].sort(),
    );
  });

  test('the sidebar shows Dashboard, All topics, Topics and Subscriptions in that order', () => {
    expect(NAV_ITEMS.map((i) => i.label)).toEqual(['Dashboard', 'All topics', 'Topics', 'Subscriptions']);
    expect(NAV_ITEMS.map((i) => i.to)).toEqual(['/', '/feed', '/topics', '/subscriptions']);
  });

  test('the topic-not-found state sends back to /topics', async () => {
    const { TopicNotFound } = await import('../web/components/states.tsx');
    const out = await inRouter(<TopicNotFound topicId="ghost" />);
    expect(out).toContain('href="/topics"');
  });
});
