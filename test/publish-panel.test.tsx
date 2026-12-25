import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, test, vi } from 'vitest';
import type { SubscriptionDto } from '../shared/types.ts';
import { FanOutLine, fanOut } from '../web/components/fan-out.tsx';
import {
  blockedReason,
  PublishFormView,
  type PublishFormViewProps,
} from '../web/components/publish-panel.tsx';
import { TooltipProvider } from '../web/components/ui/tooltip.tsx';
import { failureText, publishMessage } from '../web/lib/api.ts';
import { emptyDraft, type PublishDraft } from '../web/lib/publish-draft.ts';
import { useLive } from '../web/live.ts';
import { sub } from './helpers.ts';

const noop = () => {};

const draft = (over: Partial<PublishDraft> = {}): PublishDraft => ({
  ...emptyDraft(),
  topicId: 'orders',
  ...over,
});

const render = (over: Partial<PublishFormViewProps> = {}) =>
  renderToStaticMarkup(
    <TooltipProvider>
      <PublishFormView
        draft={draft()}
        topics={['orders']}
        subscriptions={[]}
        blocked={null}
        errors={{}}
        failure={null}
        announcement=""
        pending={false}
        onChange={noop}
        onBlur={noop}
        onSubmit={noop}
        {...over}
      />
    </TooltipProvider>,
  );

/** The footer button, found by its text. */
const button = (out: string, text: string) =>
  (out.match(/<button[^>]*>(?:(?!<\/button>).)*<\/button>/g) ?? []).find((b) => b.includes(text)) ?? '';

describe('PublishFormView', () => {
  test('shows the four fields with their defaults', () => {
    const out = render({ draft: emptyDraft() });
    for (const text of ['Topic', 'Payload', 'Attributes', 'Ordering key', 'Add attribute']) {
      expect(out).toContain(text);
    }
    expect(out).toContain('Leave empty for an unordered message.');
    expect(out).toContain('Pick a topic');
    expect(out).toContain('Format JSON');
    expect(out).not.toContain('Remove attribute');
    expect(out).not.toContain('aria-invalid="true"');
  });

  test('Format JSON is for valid JSON in Text mode only', () => {
    expect(button(render({ draft: draft({ payload: 'plain' }) }), 'Format JSON')).toContain('disabled=""');
    expect(button(render({ draft: draft({ payload: '{"a":1}' }) }), 'Format JSON')).not.toContain(
      'disabled=""',
    );
    expect(render({ draft: draft({ mode: 'base64', payload: 'AAH/' }) })).not.toContain('Format JSON');
  });

  test('bytes that are not safe text disable Text and say why', () => {
    const out = render({ draft: draft({ mode: 'base64', payload: 'AAH/' }) });
    expect(out).toContain('These bytes cannot be edited as text without changing them.');
    expect(out).toContain('3 B after decoding');
    expect(render({ draft: draft({ mode: 'base64', payload: 'aGk=' }) })).not.toContain(
      'These bytes cannot be edited',
    );
  });

  test('an attribute error is marked on its row, with its text', () => {
    const out = render({
      draft: draft({ attributes: [{ id: 3, key: 'source', value: 'ui' }] }),
      errors: { attributes: { 3: 'This key is already used.' } },
    });
    expect(out).toContain('aria-invalid="true"');
    expect(out).toContain('aria-describedby=');
    expect(out).toContain('This key is already used.');
    expect(out).toContain('aria-label="Remove attribute source"');
  });

  test('topic and payload errors are under their fields', () => {
    const out = render({
      errors: { topic: 'Pick a topic.', payload: 'Add a payload or at least one attribute.' },
    });
    expect(out).toContain('Pick a topic.');
    expect(out).toContain('Add a payload or at least one attribute.');
    expect(out.match(/aria-invalid="true"/g)?.length).toBeGreaterThanOrEqual(2);
  });

  test('a topic name, a key and a failure with markup are escaped', () => {
    const name = '<img src=x onerror=alert(1)>';
    const out = render({
      draft: draft({ topicId: name, attributes: [{ id: 1, key: name, value: name }] }),
      topics: [name],
      failure: name,
    });
    expect(out).not.toContain('<img');
    expect(out).toContain('&lt;img src=x onerror=alert(1)&gt;');
  });

  test('while pending the button is disabled and says Publishing', () => {
    const out = render({ pending: true });
    expect(button(out, 'Publishing\u2026')).toContain('disabled=""');
    expect(button(render(), 'Publish message')).not.toContain('disabled=""');
  });

  test('announces the last success to screen readers', () => {
    const out = render({ announcement: 'Published 12 to orders' });
    expect(out).toMatch(/<[a-z]+ role="status" class="sr-only">Published 12 to orders</);
  });
});

const line = (topicId: string | null, subscriptions: SubscriptionDto[]) =>
  renderToStaticMarkup(<FanOutLine topicId={topicId} subscriptions={subscriptions} />)
    .replace(/<\/p>/g, '\n')
    .replace(/<[^>]+>/g, '')
    .trim()
    .split('\n');

describe('fan-out', () => {
  const other = sub('audit-worker', 'audit');

  test('counts the listed subscriptions of the picked topic only', () => {
    const subs = [sub('a', 'orders'), sub('b', 'orders', { filter: 'attributes.x = "1"' }), other];
    expect(fanOut('orders', subs)).toEqual({ count: 2, filtered: 1 });
    expect(fanOut('orders', [other, sub('gone', null)])).toEqual({ count: 0, filtered: 0 });
  });

  test('says so before a topic is picked', () => {
    expect(line(null, [other])).toEqual(['Pick a topic to see who receives it.']);
  });

  test('with 0 subscriptions warns that only this UI will see it', () => {
    expect(line('orders', [other])).toEqual([
      'Will be delivered to 0 subscriptions',
      'Only this UI will see it.',
    ]);
    expect(renderToStaticMarkup(<FanOutLine topicId="orders" subscriptions={[]} />)).toContain(
      'text-warning',
    );
  });

  test('uses the singular for exactly 1', () => {
    expect(line('orders', [sub('a', 'orders'), other])).toEqual(['Will be delivered to 1 subscription']);
  });

  test('with 3 uses the plural, and says how many may filter it out', () => {
    const three = [sub('a', 'orders'), sub('b', 'orders'), sub('c', 'orders')];
    expect(line('orders', three)).toEqual(['Will be delivered to 3 subscriptions']);
    const filtered = [...three.slice(1), sub('a', 'orders', { filter: 'attributes.x = "1"' })];
    expect(line('orders', filtered)).toEqual([
      'Will be delivered to 3 subscriptions',
      '1 with a filter may not receive it.',
    ]);
  });

  test('is in the panel footer, and a topic that is gone counts as none picked', () => {
    expect(render({ subscriptions: [sub('a', 'orders')] })).toContain('Will be delivered to 1 subscription');
    expect(render({ draft: draft({ topicId: 'gone' }) })).toContain('Pick a topic to see who receives it.');
  });
});

const UNREACHABLE = 'Could not reach the UI server. Check that npm start is still running, then try again.';
const UNANSWERED =
  'No answer from the UI server. The message may have been sent; check the feed before retrying.';

describe('failureText', () => {
  test('gives the server text after the prefix, or the fixed text of the other two kinds', () => {
    const prefix = 'Could not publish to orders.';
    const rejected = { kind: 'rejected', status: 503, message: 'The emulator did not answer.' } as const;
    expect(failureText(rejected, prefix)).toBe(`${prefix} The emulator did not answer.`);
    expect(failureText({ kind: 'unreachable', status: null, message: '' }, prefix)).toBe(UNREACHABLE);
    expect(failureText({ kind: 'unanswered', status: null, message: '' }, prefix)).toBe(UNANSWERED);
  });
});

describe('publishMessage failures', () => {
  const request = { data: 'eA==', attributes: {}, orderingKey: '' };
  const failureOf = async (fetch: () => Promise<Response>) => {
    const spy = vi.fn(fetch);
    vi.stubGlobal('fetch', spy);
    const result = await publishMessage('orders', request);
    // Never a second try: it could publish the message twice.
    expect(spy).toHaveBeenCalledTimes(1);
    return result.ok ? null : result.failure;
  };

  afterEach(() => {
    vi.unstubAllGlobals();
    useLive.setState({ reachable: true });
  });

  test('a reply that is not 2xx is rejected with its text, or its status', async () => {
    expect(await failureOf(async () => new Response('Nope.\n', { status: 400 }))).toEqual({
      kind: 'rejected',
      status: 400,
      message: 'Nope.',
    });
    expect((await failureOf(async () => new Response('', { status: 500 })))?.message).toBe(
      'The UI server answered 500.',
    );
  });

  test('a 504 is unanswered, and shown in the server words without saying the publish failed', async () => {
    const text = 'The emulator did not answer in time. The message may have been sent.';
    const failure = await failureOf(async () => new Response(text, { status: 504 }));
    expect(failure).toEqual({ kind: 'unanswered', status: 504, message: text });
    if (failure) expect(failureText(failure, 'Could not publish to orders.')).toBe(text);
  });

  test('a fetch that fails is unreachable only when the server is already known to be gone', async () => {
    const offline = async () => Promise.reject(new TypeError('Failed to fetch'));
    expect((await failureOf(offline))?.kind).toBe('unanswered');
    useLive.setState({ reachable: false });
    expect((await failureOf(offline))?.kind).toBe('unreachable');
  });

  test('a timeout is unanswered even then, because the request may have gone out', async () => {
    useLive.setState({ reachable: false });
    const timeout = async () => Promise.reject(new DOMException('too slow', 'TimeoutError'));
    expect((await failureOf(timeout))?.kind).toBe('unanswered');
  });
});

describe('a blocked panel', () => {
  const status = { state: 'connected', emulatorHost: 'localhost:8085', projectId: 'p' } as const;

  test('has a reason while the emulator is waiting or the UI server is unreachable', () => {
    expect(blockedReason({ reachable: true, status })).toBeNull();
    expect(blockedReason({ reachable: true, status: { ...status, state: 'waiting' } })).toBe(
      'Waiting for emulator at localhost:8085. Start it and try again; your values are kept.',
    );
    expect(blockedReason({ reachable: false, status })).toBe(UNREACHABLE);
  });

  test('disables the button and shows the reason', () => {
    for (const reason of [
      'Waiting for emulator at localhost:8085. Start it and try again; your values are kept.',
      UNREACHABLE,
    ]) {
      const out = render({ blocked: reason });
      expect(out).toContain(reason);
      expect(button(out, 'Publish message')).toContain('disabled=""');
    }
  });
});
