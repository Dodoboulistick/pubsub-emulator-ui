import { afterEach, describe, expect, test } from 'vitest';
import {
  type Gateway,
  type ReceivedMessage,
  TAP_PREFIX,
  type TapStream,
  tapName,
} from '../server/gateway.ts';
import { Observer } from '../server/observer.ts';
import { MessageStore } from '../server/store.ts';
import type { StatsDto, SubscriptionDto } from '../shared/types.ts';
import { sub, waitFor } from './helpers.ts';

type Opened = { tapId: string; onMessage: (m: ReceivedMessage) => void; onError: (e: Error) => void };

function stubGateway(topicIds: string[]) {
  const taps = new Map<string, string | null>();
  const opened: Opened[] = [];
  const created: string[] = [];
  /** The user's own subscriptions, and a switch that makes every listing fail like a stopped emulator. */
  const users = new Map<string, SubscriptionDto>();
  const control = { down: false };
  const gateway: Gateway = {
    async listTopicIds() {
      if (control.down) throw new Error('unreachable');
      return [...topicIds];
    },
    async listSubscriptions() {
      if (control.down) throw new Error('unreachable');
      return [...[...taps].map(([id, topicId]) => sub(id, topicId)), ...users.values()];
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
    async publish() {
      return '1';
    },
    async createTopic(topicId) {
      topicIds.push(topicId);
    },
    async deleteTopic(topicId) {
      const at = topicIds.indexOf(topicId);
      if (at >= 0) topicIds.splice(at, 1);
      // Like the emulator: its subscriptions stay, on a deleted topic.
      for (const [id, on] of taps) if (on === topicId) taps.set(id, null);
    },
    async createSubscription(request) {
      users.set(request.name, sub(request.name, request.topicId));
    },
    async deleteSubscription(id) {
      users.delete(id);
    },
    async close() {},
  };
  return { gateway, taps, opened, created, users, control };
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
  stub.gateway.listSubscriptions = async () => [...(await baseList()), sub('orders-worker', 'orders')];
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

describe('subscriptions event', () => {
  async function started() {
    const stub = stubGateway(['orders']);
    const store = new MessageStore({ maxMessages: 100, maxBytes: 1_000_000 });
    observer = new Observer(stub.gateway, store, config, { pollMs: 15 });
    const events: SubscriptionDto[][] = [];
    observer.on('subscriptions', (list: SubscriptionDto[]) => events.push(list));
    return { stub, events, start: () => (observer as Observer).start() };
  }
  const settle = () => new Promise((r) => setTimeout(r, 150));

  test('the list holds the user subscriptions only, sorted by id, and is in the snapshot', async () => {
    const { stub, events, start } = await started();
    stub.users.set('b-worker', sub('b-worker', 'orders'));
    stub.users.set('a-worker', sub('a-worker', 'orders', { ackDeadlineSeconds: 30 }));
    start();
    await waitFor(() => events.length >= 1, 2000, 'the first list');

    expect(events[0]?.map((s) => s.id)).toEqual(['a-worker', 'b-worker']);
    expect(observer?.snapshot().subscriptions.map((s) => s.id)).toEqual(['a-worker', 'b-worker']);
    expect(events.flat().some((s) => s.id.startsWith(TAP_PREFIX))).toBe(false);
  });

  test('an unchanged list emits nothing', async () => {
    const { stub, events, start } = await started();
    stub.users.set('w', sub('w', 'orders'));
    start();
    await waitFor(() => events.length === 1, 2000, 'the first list');
    await settle();
    expect(events).toHaveLength(1);
  });

  test('a changed ack deadline, a new subscription and a deleted one each emit once', async () => {
    const { stub, events, start } = await started();
    stub.users.set('w', sub('w', 'orders'));
    start();
    await waitFor(() => events.length === 1, 2000, 'the first list');

    stub.users.set('w', sub('w', 'orders', { ackDeadlineSeconds: 60 }));
    await waitFor(() => events.length === 2, 2000, 'the changed deadline');
    expect(events[1]?.[0]?.ackDeadlineSeconds).toBe(60);

    stub.users.set('x', sub('x', 'orders'));
    await waitFor(() => events.length === 3, 2000, 'the new subscription');
    expect(events[2]?.map((s) => s.id)).toEqual(['w', 'x']);

    stub.users.delete('w');
    await waitFor(() => events.length === 4, 2000, 'the deleted subscription');
    expect(events[3]?.map((s) => s.id)).toEqual(['x']);

    await settle();
    expect(events).toHaveLength(4);
  });

  test('the list survives an emulator outage and is not re-emitted when it returns unchanged', async () => {
    const { stub, events, start } = await started();
    stub.users.set('w', sub('w', 'orders'));
    start();
    await waitFor(() => events.length === 1, 2000, 'the first list');

    stub.control.down = true;
    await waitFor(() => observer?.snapshot().status.state === 'waiting', 2000, 'the waiting state');
    expect(observer?.snapshot().subscriptions.map((s) => s.id)).toEqual(['w']);

    stub.control.down = false;
    await waitFor(() => observer?.snapshot().status.state === 'connected', 2000, 'the emulator back');
    await settle();
    expect(events).toHaveLength(1);
  });
});

test('commands and the poll loop never run gateway calls at the same time, and stop waits', async () => {
  const stub = stubGateway(['orders']);
  let busy = 0;
  let most = 0;
  /** Takes 50 ms and counts how many of the slow calls overlap. */
  const slow = async <T>(work: () => Promise<T>) => {
    busy += 1;
    most = Math.max(most, busy);
    await new Promise((r) => setTimeout(r, 50));
    busy -= 1;
    return work();
  };
  const list = stub.gateway.listTopicIds;
  stub.gateway.listTopicIds = () => slow(list);
  const create = stub.gateway.createTopic;
  const asked: string[] = [];
  stub.gateway.createTopic = (id) => {
    asked.push(id);
    return slow(() => create(id));
  };

  const store = new MessageStore({ maxMessages: 100, maxBytes: 1_000_000 });
  const running = new Observer(stub.gateway, store, config, { pollMs: 5 });
  running.start();
  await waitFor(() => stub.opened.length === 1, 2000, 'the first tap');

  const first = running.createTopic('one');
  let secondDone = false;
  const second = running.createTopic('two').then((reply) => {
    secondDone = true;
    return reply;
  });
  await expect(first).resolves.toEqual({ id: 'one' });
  // The tap is there when the reply goes out.
  expect(stub.created).toContain('one');

  await waitFor(() => asked.includes('two'), 2000, 'the second command to start');
  await running.stop();

  expect(secondDone).toBe(true);
  await expect(second).resolves.toEqual({ id: 'two' });
  expect(most).toBe(1);
  expect(stub.taps.size).toBe(0);
  await expect(running.createTopic('three')).rejects.toMatchObject({
    status: 503,
    message: 'The UI server is stopping.',
  });
});

describe('deleting a topic', () => {
  async function watching(pollMs = 15) {
    const stub = stubGateway(['orders']);
    const calls: string[] = [];
    const { createTap, deleteTap, deleteTopic } = stub.gateway;
    stub.gateway.createTap = (id) => {
      calls.push(`createTap ${id}`);
      return createTap(id);
    };
    stub.gateway.deleteTap = (id) => {
      calls.push(`deleteTap ${id}`);
      return deleteTap(id);
    };
    stub.gateway.deleteTopic = (id) => {
      calls.push(`deleteTopic ${id}`);
      return deleteTopic(id);
    };
    const store = new MessageStore({ maxMessages: 100, maxBytes: 1_000_000 });
    const running = new Observer(stub.gateway, store, config, { pollMs });
    observer = running;
    return { stub, store, calls, running };
  }
  const settle = () => new Promise((r) => setTimeout(r, 120));

  test('the tap goes before the topic, and the topic leaves the lists with its history', async () => {
    const { stub, store, calls, running } = await watching();
    running.start();
    const tap = await waitFor(() => stub.opened[0], 2000, 'the tap');
    tap.onMessage(message('1'));

    await running.deleteTopic('orders');

    expect(calls.slice(-2)).toEqual([`deleteTap ${tapName('orders')}`, 'deleteTopic orders']);
    expect(running.snapshot().topics).toEqual([]);
    expect(store.tail('orders', 10)).toEqual([]);
    expect(running.snapshot().stats.topics).toEqual([]);
  });

  test('a delete during a listing that has the topic leaves no tap and none is made again', async () => {
    const { stub, calls, running } = await watching(5);
    const list = stub.gateway.listTopicIds;
    let listing = 0;
    // The answer is taken when the call starts and arrives 50 ms later.
    stub.gateway.listTopicIds = async () => {
      listing += 1;
      const ids = await list();
      await new Promise((r) => setTimeout(r, 50));
      return ids;
    };
    running.start();
    await waitFor(() => listing === 1, 2000, 'a listing in flight');

    await running.deleteTopic('orders');
    await settle();

    expect(stub.taps.has(tapName('orders'))).toBe(false);
    const after = calls.slice(calls.indexOf('deleteTopic orders') + 1);
    expect(after.filter((c) => c.startsWith('createTap'))).toEqual([]);
  });

  test('a topic delete that fails ends with a tap again', async () => {
    const { stub, running } = await watching();
    stub.gateway.deleteTopic = async () => {
      throw new Error('refused');
    };
    running.start();
    await waitFor(() => stub.opened.length === 1, 2000, 'the tap');

    await expect(running.deleteTopic('orders')).rejects.toThrow('refused');

    expect(stub.taps.get(tapName('orders'))).toBe('orders');
    expect(stub.opened).toHaveLength(2);
    expect(running.snapshot().topics.map((t) => t.id)).toEqual(['orders']);
  });

  test('a topic delete whose reply is lost still takes the history with it', async () => {
    const { stub, store, running } = await watching();
    const { deleteTopic } = stub.gateway;
    stub.gateway.deleteTopic = async (id) => {
      await deleteTopic(id);
      throw new Error('deadline exceeded');
    };
    running.start();
    const tap = await waitFor(() => stub.opened[0], 2000, 'the tap');
    tap.onMessage(message('1'));

    await expect(running.deleteTopic('orders')).rejects.toThrow('deadline exceeded');

    expect(running.snapshot().topics).toEqual([]);
    expect(store.tail('orders', 10)).toEqual([]);
    expect(running.snapshot().stats.topics).toEqual([]);
  });

  test('messages received just before the delete are not emitted after the topic is gone', async () => {
    const { stub, running } = await watching();
    const emitted: unknown[] = [];
    running.on('messages', (batch) => emitted.push(...(batch as unknown[])));
    running.start();
    const tap = await waitFor(() => stub.opened[0], 2000, 'the tap');

    tap.onMessage(message('1'));
    await running.deleteTopic('orders');
    await settle();

    expect(emitted).toEqual([]);
    expect(running.snapshot().messages).toEqual([]);
  });
});
