import { expect, test } from 'vitest';
import { MessageStore, type NewMessage } from '../server/store.ts';

function msg(topicId: string, bytes: number, extra: Partial<NewMessage> = {}): NewMessage {
  return {
    topicId,
    messageId: String(Math.random()),
    publishTime: new Date(),
    orderingKey: '',
    attributes: {},
    data: Buffer.alloc(bytes, 'a'),
    ...extra,
  };
}

test('appending past maxMessages evicts the oldest first', () => {
  const store = new MessageStore({ maxMessages: 3, maxBytes: 1_000_000 });
  const ids = [1, 2, 3, 4, 5].map((n) => store.append(msg('t', 1, { messageId: `m${n}` })).messageId);
  expect(ids).toHaveLength(5);
  expect(store.tail('t', 10).map((m) => m.messageId)).toEqual(['m3', 'm4', 'm5']);
  expect(store.usage('t').count).toBe(3);
});

test('appending past maxBytes evicts until the total fits', () => {
  const store = new MessageStore({ maxMessages: 100, maxBytes: 100 });
  for (let n = 1; n <= 5; n++) store.append(msg('t', 40, { messageId: `m${n}` }));
  expect(store.tail('t', 10).map((m) => m.messageId)).toEqual(['m4', 'm5']);
  expect(store.usage('t')).toEqual({ count: 2, bytes: 80 });
  // One big arrival evicts several older ones at once.
  store.append(msg('t', 90, { messageId: 'big' }));
  expect(store.tail('t', 10).map((m) => m.messageId)).toEqual(['big']);
  expect(store.usage('t').bytes).toBe(90);
});

test('attribute keys and values count toward the byte total', () => {
  const store = new MessageStore({ maxMessages: 100, maxBytes: 1000 });
  store.append(msg('t', 10, { attributes: { key: 'valué' } }));
  // 10 payload + 3 key + 6 value bytes (é is two bytes in UTF-8)
  expect(store.usage('t').bytes).toBe(19);
});

test('a single message larger than maxBytes is not retained but is still returned', () => {
  const store = new MessageStore({ maxMessages: 100, maxBytes: 100 });
  store.append(msg('t', 10, { messageId: 'small' }));
  const huge = store.append(msg('t', 500, { messageId: 'huge' }));
  expect(huge.messageId).toBe('huge');
  expect(huge.data).toHaveLength(500);
  expect(store.tail('t', 10)).toEqual([]);
  expect(store.usage('t')).toEqual({ count: 0, bytes: 0 });
});

test('two topics do not affect each other, and drop forgets one of them', () => {
  const store = new MessageStore({ maxMessages: 2, maxBytes: 1_000_000 });
  for (let n = 0; n < 5; n++) store.append(msg('noisy', 1));
  store.append(msg('quiet', 1, { messageId: 'only' }));
  expect(store.usage('noisy').count).toBe(2);
  expect(store.tail('quiet', 10).map((m) => m.messageId)).toEqual(['only']);

  store.drop('noisy');
  expect(store.usage('noisy')).toEqual({ count: 0, bytes: 0 });
  expect(store.tail('noisy', 10)).toEqual([]);
  expect(store.topicIds()).toEqual(['quiet']);
});
