import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, test } from 'vitest';
import { DeleteSubscriptionBody, DeleteTopicBody } from '../web/components/delete-dialog.tsx';

/** The text a reader sees, one line per element. */
const lines = (out: string) =>
  out
    .split(/<[^>]*>/)
    .map((line) => line.replaceAll('&#x27;', "'"))
    .filter((line) => line !== '');

const TAIL = 'Apps that publish to this topic will get errors. Its messages are removed from this UI.';

describe('DeleteTopicBody', () => {
  test('without subscriptions it says so and shows no list', () => {
    const out = renderToStaticMarkup(<DeleteTopicBody subscriptions={[]} />);
    expect(lines(out)).toEqual(['No subscriptions are attached to it.', TAIL]);
    expect(out).not.toContain('<ul');
  });

  test('one subscription is named in the singular', () => {
    const out = renderToStaticMarkup(<DeleteTopicBody subscriptions={['orders-worker']} />);
    expect(lines(out)).toEqual([
      '1 subscription will be left on a deleted topic and stops receiving messages:',
      'orders-worker',
      TAIL,
    ]);
  });

  test('25 subscriptions are all listed, in a block that scrolls at 160px', () => {
    const names = Array.from({ length: 25 }, (_, i) => `worker-${String(i).padStart(2, '0')}`);
    const out = renderToStaticMarkup(<DeleteTopicBody subscriptions={names} />);
    expect(lines(out)).toEqual([
      '25 subscriptions will be left on a deleted topic and stop receiving messages:',
      ...names,
      TAIL,
    ]);
    expect(out).toMatch(/<ul class="[^"]*max-h-40[^"]*overflow-y-auto/);
    expect(out.match(/<li/g)).toHaveLength(25);
  });
});

describe('DeleteTopicBody for a dead-letter topic', () => {
  test('names the subscriptions that lose their dead-lettering, apart from the attached ones', () => {
    const out = renderToStaticMarkup(
      <DeleteTopicBody subscriptions={[]} deadLettering={['orders-worker']} />,
    );
    expect(lines(out)).toEqual([
      'No subscriptions are attached to it.',
      '1 subscription uses it as its dead-letter topic and can no longer move failed messages there:',
      'orders-worker',
      TAIL,
    ]);
  });

  test('uses the plural for more than one', () => {
    const out = renderToStaticMarkup(<DeleteTopicBody subscriptions={[]} deadLettering={['a', 'b']} />);
    expect(lines(out)).toContain(
      '2 subscriptions use it as their dead-letter topic and can no longer move failed messages there:',
    );
  });
});

describe('DeleteSubscriptionBody', () => {
  test('warns about the app that consumes from it, and names the topic', () => {
    const out = renderToStaticMarkup(<DeleteSubscriptionBody topicId="orders" />);
    expect(lines(out).join('')).toBe(
      'An app consuming from it will get NOT_FOUND errors and stop receiving messages from orders. Messages it has not acknowledged are discarded.',
    );
  });

  test('says when its topic is already deleted', () => {
    const out = renderToStaticMarkup(<DeleteSubscriptionBody topicId={null} />);
    expect(lines(out)).toEqual([
      'Its topic was already deleted. An app consuming from it will get NOT_FOUND errors.',
    ]);
  });
});
