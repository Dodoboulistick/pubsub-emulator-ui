import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, test } from 'vitest';
import { ReplayDialogBody } from '../web/components/replay-dialog.tsx';
import { TooltipProvider } from '../web/components/ui/tooltip.tsx';
import { type ActionsInput, MessageActionBar, messageActions } from '../web/feed/message-actions.tsx';
import { sub } from './helpers.ts';

const body = (subscriptions: number) =>
  renderToStaticMarkup(
    <ReplayDialogBody
      messageId="abcdef123456"
      topicId="orders"
      subscriptions={[
        ...Array.from({ length: subscriptions }, (_, i) => sub(`worker-${i}`, 'orders')),
        sub('elsewhere', 'users'),
      ]}
    />,
  );

const EVERY = 'Every subscription on the topic receives it, not only the one you are debugging.';

describe('ReplayDialogBody', () => {
  test('says which copy goes where', () => {
    expect(body(1)).toContain(
      'Publish a copy of abcdef12\u2026 to orders with the same payload, attributes and ordering key.',
    );
  });

  test('counts the subscriptions of the topic and warns that all of them receive it', () => {
    expect(body(0)).toContain('Will be delivered to 0 subscriptions');
    expect(body(0)).not.toContain(EVERY);
    expect(body(1)).toContain('Will be delivered to 1 subscription<');
    expect(body(1)).toContain(EVERY);
    expect(body(2)).toContain('Will be delivered to 2 subscriptions');
    expect(body(2)).toContain(EVERY);
  });
});

const input = (over: Partial<ActionsInput> = {}): ActionsInput => ({
  topicId: 'orders',
  retained: true,
  status: 'complete',
  topicListed: true,
  connected: true,
  ...over,
});

describe('messageActions', () => {
  test('with the whole payload, a listed topic and a connection, both actions are on', () => {
    expect(messageActions(input())).toEqual({ replay: true, edit: true, reason: null });
  });

  test.each<[string, Partial<ActionsInput>, boolean, boolean, string]>([
    [
      'a message the server did not keep',
      { retained: false, status: 'unretained' },
      false,
      false,
      'Only a preview was kept, so the original bytes cannot be sent again.',
    ],
    ['a message that is gone', { status: 'gone' }, false, false, 'This message is no longer in memory.'],
    [
      'a topic that is not listed',
      { topicListed: false },
      false,
      true,
      'orders no longer exists on the emulator.',
    ],
    ['no connection', { connected: false }, false, true, 'Waiting for the connection.'],
    ['a payload that is still loading', { status: 'loading' }, true, false, 'Loading the full payload.'],
    [
      'a payload that could not be loaded',
      { status: 'error' },
      true,
      false,
      'Load the full payload to edit this message.',
    ],
  ])('%s', (_what, over, replay, edit, reason) => {
    expect(messageActions(input(over))).toEqual({ replay, edit, reason });
  });

  test('a button is on only when every row allows it, and the first matching row gives the reason', () => {
    expect(messageActions(input({ topicListed: false, status: 'loading' }))).toEqual({
      replay: false,
      edit: false,
      reason: 'orders no longer exists on the emulator.',
    });
    expect(messageActions(input({ retained: false, connected: false, topicListed: false }))).toEqual({
      replay: false,
      edit: false,
      reason: 'Only a preview was kept, so the original bytes cannot be sent again.',
    });
  });
});

const bar = (over: Partial<Parameters<typeof MessageActionBar>[0]> = {}) =>
  renderToStaticMarkup(
    <TooltipProvider>
      <MessageActionBar replay edit reason={null} onReplay={() => {}} onEdit={() => {}} {...over} />
    </TooltipProvider>,
  );

const button = (out: string, text: string) =>
  (out.match(/<button[^>]*>(?:(?!<\/button>).)*<\/button>/g) ?? []).find((b) => b.includes(text)) ?? '';

describe('MessageActionBar', () => {
  test('both buttons on, and no reason', () => {
    const out = bar();
    expect(button(out, 'Replay message')).not.toBe('');
    expect(button(out, 'Edit and republish')).not.toBe('');
    expect(out).not.toContain('disabled=""');
    // Not '<p': the icons draw with <path>.
    expect(out).not.toMatch(/<p[ >]/);
  });

  test('the reason is visible text, and only the buttons that are off are disabled', () => {
    const replayOff = bar({ replay: false, reason: 'Waiting for the connection.' });
    expect(replayOff).toMatch(/<p[^>]*>Waiting for the connection\.<\/p>/);
    expect(button(replayOff, 'Replay message')).toContain('disabled=""');
    expect(button(replayOff, 'Edit and republish')).not.toContain('disabled=""');

    const editOff = bar({ edit: false, reason: 'Loading the full payload.' });
    expect(button(editOff, 'Replay message')).not.toContain('disabled=""');
    expect(button(editOff, 'Edit and republish')).toContain('disabled=""');
  });

  test('without an edit handler there is no edit button', () => {
    expect(bar({ onEdit: undefined })).not.toContain('Edit and republish');
  });
});
