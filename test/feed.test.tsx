import { createMemoryHistory, Outlet, RouterProvider } from '@tanstack/react-router';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { startApp } from '../server/app.ts';
import type { LiveEvents, MessageDto } from '../shared/types.ts';
import {
  FeedCleared,
  NoMatches,
  NoMessages,
  TopicNotFound,
  WaitingForMessages,
} from '../web/components/states.tsx';
import { FeedRowCells } from '../web/feed/feed-list.tsx';
import { FeedFooter, FeedToolbar } from '../web/feed/feed-toolbar.tsx';
import { NO_FILTER, openView } from '../web/feed/feed-view.ts';
import { markReplayed, useUi } from '../web/lib/ui-store.ts';
import { initialLive, type LiveAction, reduceLive, useLive } from '../web/live.ts';
import { createAppRouter } from '../web/router.tsx';
import { openEvents, startTarget, type Target, waitFor } from './helpers.ts';

const msg = (over: Partial<MessageDto> = {}): MessageDto => ({
  seq: 1,
  topicId: 'orders',
  messageId: '1234567890',
  publishTime: new Date(2026, 11, 22, 14, 2, 11, 42).toISOString(),
  receivedAt: new Date(2026, 11, 22, 14, 2, 11, 50).toISOString(),
  orderingKey: '',
  attributes: {},
  preview: '{"a":1}',
  encoding: 'utf8',
  size: 7,
  truncated: false,
  retained: true,
  ...over,
});

const cells = (m: MessageDto, showTopic = false) =>
  renderToStaticMarkup(<FeedRowCells message={m} showTopic={showTopic} />);

describe('FeedRowCells', () => {
  test('a message without attributes, ordering key and payload has no chip and no undefined', () => {
    const out = cells(msg({ attributes: {}, orderingKey: '', preview: '', size: 0 }));
    expect(out).not.toContain('undefined');
    expect(out).not.toContain('null');
    // Badges are the only rounded-4xl elements: none for attributes, key, encoding or truncation.
    expect(out).not.toContain('rounded-4xl');
    expect(out).not.toContain('<svg');
    expect(out).toContain('0 B');
    expect(out).toContain('14:02:11.042');
  });

  test('shows the attribute count, the ordering key and a shortened id with the full one as title', () => {
    const out = cells(msg({ attributes: { a: '1', b: '2', c: '3' }, orderingKey: 'user-7' }));
    expect(out).toContain('>3<');
    expect(out).toContain('user-7');
    expect(out).toContain('12345678\u2026');
    expect(out).toContain('title="1234567890"');
  });

  test('base64 and truncated messages carry their badge, and the topic badge only in all topics', () => {
    const out = cells(msg({ encoding: 'base64', truncated: true, preview: '/+8=' }), true);
    expect(out).toContain('>base64<');
    expect(out).toContain('>truncated<');
    expect(out).toContain('>orders<');
    expect(cells(msg())).not.toContain('>orders<');
  });

  test('a marked message starts its Payload cell with the replayed badge, and no other message has it', () => {
    const marked = msg({ encoding: 'base64', preview: '/+8=', messageId: 'copy-1' });
    expect(cells(marked)).not.toContain('replayed');

    markReplayed(marked.topicId, marked.messageId);
    // renderToStaticMarkup reads a store's initial state, so the mark is put there for this test.
    const initial = useUi.getInitialState().replayed as Set<string>;
    for (const key of useUi.getState().replayed) initial.add(key);
    try {
      const out = cells(marked);
      expect(out).toContain('replayed');
      expect(out.indexOf('replayed')).toBeLessThan(out.indexOf('>base64<'));
      expect(cells(msg({ messageId: 'other' }))).not.toContain('replayed');
      expect(cells({ ...marked, topicId: 'users' })).not.toContain('replayed');
    } finally {
      initial.clear();
      useUi.setState({ replayed: new Set() });
    }
  });

  test('a preview is one line with whitespace collapsed, and payload text is escaped', () => {
    const out = cells(msg({ preview: '{\n  "a":   "<img src=x onerror=alert(1)>"\n}' }));
    expect(out).toContain('{ &quot;a&quot;: &quot;&lt;img src=x onerror=alert(1)&gt;&quot; }');
    expect(out).not.toContain('<img');
  });
});

const toolbar = (over: Partial<Parameters<typeof FeedToolbar>[0]> = {}) =>
  renderToStaticMarkup(
    <FeedToolbar
      paused={false}
      pending={0}
      query=""
      onQueryChange={() => {}}
      onQueryEscape={() => {}}
      canClear
      onClear={() => {}}
      onTogglePause={() => {}}
      {...over}
    />,
  );

describe('FeedToolbar copy', () => {
  test('following: Live, Pause feed, Clear feed and the search placeholder', () => {
    const out = toolbar();
    expect(out).toContain('>Live<');
    expect(out).toContain('Pause feed');
    expect(out).toContain('Clear feed');
    expect(out).toContain('placeholder="Search payload, attributes, IDs"');
    expect(out).not.toContain('Resume feed');
    expect(out).not.toContain('Filter by topic');
  });

  test('paused: Paused, and Resume feed with the count of new messages as the only filled button', () => {
    const out = toolbar({ paused: true, pending: 1234 });
    expect(out).toContain('>Paused<');
    expect(out).toContain('Resume feed (1,234 new)');
    expect(out).not.toContain('Pause feed');
    expect(out.match(/bg-primary text-primary-foreground/g)).toHaveLength(1);
  });

  test('the topic combobox is on All topics only', () => {
    const out = toolbar({ topicFilter: { available: ['a', 'b'], selected: [], onChange: () => {} } });
    expect(out).toContain('aria-label="Filter by topic"');
    expect(out).toContain('placeholder="All topics"');
    const two = toolbar({ topicFilter: { available: ['a', 'b'], selected: ['a', 'b'], onChange: () => {} } });
    expect(two).toContain('placeholder="2 topics"');
  });
});

describe('FeedFooter and empty states copy', () => {
  test('the footer counts, names the cap once it is reached and shows the rate', () => {
    const base = { shown: 1, total: 1, capacity: 2000, rate: 4.2 };
    const out = renderToStaticMarkup(<FeedFooter {...base} capped={false} />);
    expect(out).toContain('Showing 1 of 1 message');
    expect(out).not.toContain('older messages');
    expect(out).toContain('4.2 msg/s');
    const capped = renderToStaticMarkup(<FeedFooter {...base} shown={2000} total={2000} capped />);
    expect(capped).toContain(
      'Showing 2,000 of 2,000 messages. The browser keeps the latest 2,000; older messages are dropped.',
    );
    const topic = renderToStaticMarkup(<FeedFooter {...base} capacity={500} capped />);
    expect(topic).toContain('The browser keeps the latest 500;');
  });

  test('empty states use the documented words', () => {
    const waiting = renderToStaticMarkup(<WaitingForMessages />);
    expect(waiting).toContain('Waiting for messages');
    expect(waiting).toContain(
      'Publish to any topic and it appears here within about a second. Messages from before a topic was observed are not shown.',
    );
    const none = renderToStaticMarkup(
      <NoMessages topicId="orders" observingSince={new Date(2026, 11, 22, 14, 2, 11).toISOString()} />,
    );
    expect(none).toContain('No messages yet');
    expect(none).toContain('since 14:02:11');
    expect(none).toContain('Publish to this topic and it appears here within about a second.');
    const noMatch = renderToStaticMarkup(<NoMatches total={3} query="zzz" onClear={() => {}} />);
    expect(noMatch).toContain('No messages match');
    expect(noMatch).toContain(
      'None of the 3 messages in this view contain &quot;zzz&quot;. Clear the search to see everything.',
    );
    expect(noMatch).toContain('Clear search');
    const cleared = renderToStaticMarkup(<FeedCleared />);
    expect(cleared).toContain('Feed cleared');
    expect(cleared).toContain(
      'New messages appear here. Clearing only hides messages in this tab; the UI server still holds its history.',
    );
  });

  test('an unknown topic says so and links back', async () => {
    const router = createAppRouter({
      history: createMemoryHistory({ initialEntries: ['/'] }),
      root: () => <TopicNotFound topicId="ghost" />,
    });
    await router.load();
    const out = renderToStaticMarkup(<RouterProvider router={router} />);
    expect(out).toContain('Topic not found');
    expect(out).toContain('ghost');
    expect(out).toContain('no longer exists on the emulator.');
    expect(out).toContain('Back to topics');
  });
});

describe('the feed routes', () => {
  test('/feed and /topics/$topicId render the same FeedPage with their own scope', async () => {
    const snapshot: LiveEvents['snapshot'] = {
      startedAt: 's1',
      status: { state: 'connected', emulatorHost: 'h', projectId: 'p' },
      topics: [{ id: 'orders', observingSince: null }],
      subscriptions: [],
      messages: [msg()],
      stats: {
        at: new Date().toISOString(),
        subscriptionCount: 0,
        observed: 1,
        rate: 0,
        buckets: [],
        topics: [],
      },
    };
    useLive.setState((s) => reduceLive(s, { type: 'snapshot', snapshot }), true);
    // Zustand renders its initial state on the server, and that is the `initialLive` object itself.
    const original = { ...initialLive };
    Object.assign(initialLive, useLive.getState());
    try {
      const render = async (path: string) => {
        const router = createAppRouter({
          history: createMemoryHistory({ initialEntries: [path] }),
          root: Outlet,
        });
        await router.load();
        return renderToStaticMarkup(<RouterProvider router={router} />);
      };
      const all = await render('/feed');
      const one = await render('/topics/orders');
      expect(all).toContain('aria-label="Messages from all topics"');
      expect(one).toContain('aria-label="Messages for orders"');
      for (const out of [all, one]) {
        expect(out).toContain('role="grid"');
        expect(out).toContain('Showing');
      }
      expect(await render('/topics/ghost')).toContain('Topic not found');
    } finally {
      Object.assign(initialLive, original);
      useLive.setState(initialLive, true);
    }
  });

  test('before the first snapshot a feed shows skeleton rows and no empty state', async () => {
    useLive.setState(initialLive, true);
    const router = createAppRouter({
      history: createMemoryHistory({ initialEntries: ['/feed'] }),
      root: Outlet,
    });
    await router.load();
    const out = renderToStaticMarkup(<RouterProvider router={router} />);
    expect(out).toContain('data-testid="feed-skeleton"');
    expect(out).not.toContain('Waiting for messages');
  });
});

describe('messages of every topic flow into one view (tracer)', () => {
  let target: Target;
  let app: Awaited<ReturnType<typeof startApp>>;

  beforeAll(async () => {
    target = await startTarget();
  });
  afterAll(async () => {
    await app?.stop();
    await target.stop();
  });

  test('two topics, published in turn, end up in one view in seq order, over real gRPC and SSE', async () => {
    const a = target.admin.topic('orders');
    const b = target.admin.topic('users');
    await a.create();
    await b.create();
    app = await startApp({
      emulatorHost: target.host,
      projectId: target.projectId,
      port: 0,
      maxMessages: 1000,
      maxBytes: 16 * 1024 * 1024,
    });
    const feed = await openEvents(`${app.url}/api/events`);
    try {
      const observed = () => {
        const last = [...feed.events].reverse().find((e) => e.event === 'topics' || e.event === 'snapshot');
        const topics =
          last?.event === 'snapshot'
            ? (last.data as LiveEvents['snapshot']).topics
            : (last?.data as LiveEvents['topics'] | undefined);
        return topics?.filter((t) => t.observingSince !== null).length === 2;
      };
      await waitFor(observed, 5000, 'both topics to be observed');

      const first = await a.publishMessage({ json: { n: 1 } });
      const second = await b.publishMessage({ json: { n: 2 } });
      const third = await a.publishMessage({ json: { n: 3 } });

      const all = (): MessageDto[] =>
        feed.events.filter((e) => e.event === 'messages').flatMap((e) => e.data as MessageDto[]);
      await waitFor(() => all().length >= 3, 3000, 'three messages on the stream');

      let state = initialLive;
      for (const e of feed.events) {
        state = reduceLive(state, { type: e.event, [e.event]: e.data } as unknown as LiveAction);
      }
      expect(state.all.buffer.size).toBeGreaterThanOrEqual(3);
      const view = openView(state.all.buffer, NO_FILTER, 0);
      const ids = view.rows.map((m) => m.messageId);
      expect(ids).toEqual(expect.arrayContaining([first, second, third]));
      const seqs = view.rows.map((m) => m.seq);
      expect(seqs).toEqual([...seqs].sort((x, y) => x - y));
      expect(new Set(view.rows.map((m) => m.topicId))).toEqual(new Set(['orders', 'users']));
      expect(state.feeds.get('orders')?.buffer.size).toBe(2);
      expect(state.feeds.get('users')?.buffer.size).toBe(1);
    } finally {
      feed.close();
    }
  });
});
