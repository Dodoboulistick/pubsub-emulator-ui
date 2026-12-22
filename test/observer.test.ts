import { afterEach, expect, test } from 'vitest';
import {
  type Gateway,
  type ReceivedMessage,
  TAP_PREFIX,
  type TapStream,
  tapName,
} from '../server/gateway.ts';
import { Observer } from '../server/observer.ts';
import { MessageStore } from '../server/store.ts';
import type { StatsDto } from '../shared/types.ts';
import { waitFor } from './helpers.ts';

type Opened = { tapId: string; onMessage: (m: ReceivedMessage) => void; onError: (e: Error) => void };

function stubGateway(topicIds: string[]) {
  const taps = new Map<string, string | null>();
  const opened: Opened[] = [];
  const created: string[] = [];
  const gateway: Gateway = {
    async listTopicIds() {
      return [...topicIds];
    },
    async listSubscriptions() {
      return [...taps].map(([id, topicId]) => ({ id, topicId }));
    },
    async createTap(topicId) {
      created.push(topicId);
      taps.set(tapName(topicId), topicId);
    },
    async deleteTap(tapId) {
      if (!tapId.startsWith(TAP_PREFIX)) throw new Error('not a tap');
      taps.delete(tapId);
    },
    openTap(tapId, onMessage, onError): TapStream {
      opened.push({ tapId, onMessage, onError });
      return { close: async () => {} };
    },
    async close() {},
  };
  return { gateway, taps, opened, created };
}

function message(messageId: string): ReceivedMessage {
  return {
    messageId,
    publishTime: new Date(),
    orderingKey: '',
    attributes: {},
    data: Buffer.from('x'),
  };
}

const config = { emulatorHost: 'localhost:8085', projectId: 'p' };
let observer: Observer | undefined;

afterEach(async () => {
  await observer?.stop();
  observer = undefined;
});

test('the same messageId twice on one tap yields one message', async () => {
  const stub = stubGateway(['orders']);
  const store = new MessageStore({ maxMessages: 100, maxBytes: 1_000_000 });
  observer = new Observer(stub.gateway, store, config, { pollMs: 20 });
  observer.start();
  const tap = await waitFor(() => stub.opened[0], 2000, 'the tap to be opened');

  tap.onMessage(message('7'));
  tap.onMessage(message('7'));
  tap.onMessage(message('8'));

  expect(store.tail('orders', 10).map((m) => m.messageId)).toEqual(['7', '8']);
});

test('a tap removed behind our back is recreated on the next reconcile', async () => {
  const stub = stubGateway(['orders']);
  const store = new MessageStore({ maxMessages: 100, maxBytes: 1_000_000 });
  observer = new Observer(stub.gateway, store, config, { pollMs: 20 });
  observer.start();
  await waitFor(() => stub.opened.length === 1, 2000, 'the first tap');

  stub.taps.delete(tapName('orders'));

  await waitFor(() => stub.created.length === 2 && stub.opened.length === 2, 2000, 'the tap to be recreated');
  expect(stub.taps.get(tapName('orders'))).toBe('orders');
});

test('a stream error marks the tap unhealthy without an unhandled error, and the tap is rebuilt', async () => {
  const stub = stubGateway(['orders']);
  const store = new MessageStore({ maxMessages: 100, maxBytes: 1_000_000 });
  observer = new Observer(stub.gateway, store, config, { pollMs: 20 });
  observer.start();
  const first = await waitFor(() => stub.opened[0], 2000, 'the first tap');

  first.onError(Object.assign(new Error('gone'), { code: 5 }));

  await waitFor(() => stub.opened.length === 2, 2000, 'a new stream');
  // The old stream is closed and ignored: a late message does not reach the store.
  first.onMessage(message('late'));
  expect(store.tail('orders', 10)).toHaveLength(0);
});

test('a tap pointing at a deleted topic is replaced and an orphan tap is deleted', async () => {
  const stub = stubGateway(['orders']);
  stub.taps.set(tapName('orders'), null);
  stub.taps.set(tapName('gone'), null);
  const store = new MessageStore({ maxMessages: 100, maxBytes: 1_000_000 });
  observer = new Observer(stub.gateway, store, config, { pollMs: 20 });
  observer.start();

  await waitFor(() => stub.opened.length === 1, 2000, 'the replaced tap');
  expect(stub.taps.get(tapName('orders'))).toBe('orders');
  expect(stub.taps.has(tapName('gone'))).toBe(false);
});

test('stats count each deduplicated message, leave taps out of the subscription count, and tick without a poll', async () => {
  const stub = stubGateway(['orders']);
  const baseList = stub.gateway.listSubscriptions;
  stub.gateway.listSubscriptions = async () => [
    ...(await baseList()),
    { id: 'orders-worker', topicId: 'orders' },
  ];
  const store = new MessageStore({ maxMessages: 100, maxBytes: 1_000_000 });
  observer = new Observer(stub.gateway, store, config, { pollMs: 20, statsMs: 25 });
  const ticks: StatsDto[] = [];
  observer.on('stats', (s: StatsDto) => ticks.push(s));
  observer.start();
  const tap = await waitFor(() => stub.opened[0], 2000, 'the tap to be opened');

  tap.onMessage(message('1'));
  tap.onMessage(message('1'));
  tap.onMessage(message('2'));

  const last = await waitFor(
    () => ticks.find((t) => t.observed === 2 && t.subscriptionCount === 1),
    2000,
    'a stats tick with the counts',
  );
  expect(last.topics.find((t) => t.id === 'orders')?.total).toBe(2);
  expect(observer.snapshot().stats.observed).toBe(2);
  expect(Date.parse(observer.snapshot().startedAt)).not.toBeNaN();
});
