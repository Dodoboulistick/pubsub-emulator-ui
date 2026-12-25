// What the page remembers beside the live data: the copies it sent again.
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import {
  closePanel,
  isReplayed,
  markReplayed,
  openPublish,
  openRepublish,
  updateDraft,
  useUi,
  watchReplayed,
} from '../web/lib/ui-store.ts';
import { initialLive, type LiveAction, reduceLive, useLive } from '../web/live.ts';

const marked = (topicId: string, messageId: string) => isReplayed(useUi.getState(), topicId, messageId);

const apply = (action: LiveAction) => useLive.setState((s) => reduceLive(s, action));

const status = (state: 'waiting' | 'connected'): LiveAction => ({
  type: 'status',
  status: { state, emulatorHost: 'localhost:8085', projectId: 'demo' },
});

let unwatch = () => {};

beforeEach(() => {
  useUi.setState(useUi.getInitialState(), true);
  useLive.setState({ ...initialLive }, true);
  unwatch = watchReplayed();
});
afterEach(() => unwatch());

describe('replayed messages', () => {
  test('a mark holds for its topic and message ID only', () => {
    expect(marked('orders', '7')).toBe(false);
    markReplayed('orders', '7');
    expect(marked('orders', '7')).toBe(true);
    expect(marked('users', '7')).toBe(false);
    expect(marked('orders', '8')).toBe(false);
  });

  test('a mark is a new set, so selectors notice, and it can name a message before or after it arrives', () => {
    const before = useUi.getState().replayed;
    markReplayed('orders', 'early');
    expect(useUi.getState().replayed).not.toBe(before);
    expect(before.size).toBe(0);

    apply(status('connected'));
    expect(marked('orders', 'early')).toBe(true);
    markReplayed('orders', 'late');
    expect(marked('orders', 'late')).toBe(true);
    expect(marked('orders', 'early')).toBe(true);
  });

  test('the marks go when the emulator goes to waiting, whose message IDs then start again', () => {
    apply(status('connected'));
    markReplayed('orders', '7');
    apply(status('waiting'));
    expect(marked('orders', '7')).toBe(false);
  });

  test('the marks stay when only the UI server becomes unreachable', () => {
    apply(status('connected'));
    markReplayed('orders', '7');
    apply({ type: 'unreachable' });
    expect(marked('orders', '7')).toBe(true);
  });
});

describe('edit and republish', () => {
  const message = {
    topicId: 'orders',
    messageId: '42',
    attributes: { source: 'app' },
    orderingKey: 'user-7',
  };
  const republish = () => {
    const { panel } = useUi.getState();
    if (panel?.kind !== 'republish') throw new Error('the republish panel is not open');
    return panel;
  };

  test('it has its own draft, made from the message, and leaves the shared one alone', () => {
    openPublish('users');
    updateDraft({ payload: 'typed before' });
    closePanel();
    const shared = useUi.getState().draft;

    openRepublish(message, new TextEncoder().encode('{"a":1}'));
    expect(republish().source).toEqual({ topicId: 'orders', messageId: '42' });
    expect(republish().draft.topicId).toBe('orders');
    expect(republish().draft.payload).toBe('{"a":1}');
    expect(useUi.getState().draft).toBe(shared);

    updateDraft({ payload: 'changed', topicId: 'billing' });
    expect(republish().draft.payload).toBe('changed');
    expect(republish().draft.topicId).toBe('billing');
    expect(republish().draft.orderingKey).toBe('user-7');
    expect(useUi.getState().draft).toBe(shared);

    closePanel();
    expect(useUi.getState().panel).toBe(null);
    openPublish();
    expect(useUi.getState().panel).toEqual({ kind: 'publish' });
    expect(useUi.getState().draft).toBe(shared);
    expect(shared.payload).toBe('typed before');
    expect(shared.topicId).toBe('users');
  });

  test('a draft that started in Base64 says so', () => {
    openRepublish(message, new Uint8Array([0xff]));
    expect(republish().startedInBase64).toBe(true);
    closePanel();
    openRepublish(message, new TextEncoder().encode('text'));
    expect(republish().startedInBase64).toBe(false);
  });
});
