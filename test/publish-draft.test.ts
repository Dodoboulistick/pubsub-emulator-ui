import { describe, expect, test } from 'vitest';
import {
  draftBytes,
  draftFromMessage,
  emptyDraft,
  errorField,
  type PublishDraft,
  payloadStatus,
  switchMode,
  textModeAllowed,
  toPublishRequest,
  validateDraft,
  visibleErrors,
} from '../web/lib/publish-draft.ts';

const draft = (over: Partial<PublishDraft> = {}): PublishDraft => ({
  topicId: 'orders',
  mode: 'text',
  payload: '',
  attributes: [],
  orderingKey: '',
  ...over,
});
const base64 = (bytes: number[] | string) => Buffer.from(bytes as string).toString('base64');
const topics = ['orders', 'audit'];

test('an empty draft: no topic, Text mode, nothing typed, no attribute rows', () => {
  expect(emptyDraft()).toEqual({
    topicId: null,
    mode: 'text',
    payload: '',
    attributes: [],
    orderingKey: '',
  });
});

describe('draftBytes', () => {
  test('Text gives the UTF-8 bytes, Base64 the decoded ones, bad Base64 null', () => {
    expect(Array.from(draftBytes(draft({ payload: 'h\u00e9' })) ?? [])).toEqual([0x68, 0xc3, 0xa9]);
    expect(Array.from(draftBytes(draft({ mode: 'base64', payload: 'AAH/' })) ?? [])).toEqual([0, 1, 255]);
    expect(draftBytes(draft({ mode: 'base64', payload: '%%%' }))).toBeNull();
  });
});

describe('switchMode', () => {
  test('Text to Base64 and back gives the same payload, byte order mark included', () => {
    for (const payload of ['{"a":1}', '\ufeffwith a mark', 'tab\tand\nnewline \u{1f680}', '']) {
      const there = switchMode(draft({ payload }), 'base64');
      expect(there.mode).toBe('base64');
      expect(there.payload).toBe(base64(payload));
      expect(switchMode(there, 'text')).toEqual(draft({ payload }));
    }
  });

  test('Base64 to Text leaves the draft as it is when the bytes are not safe text', () => {
    for (const payload of [base64([0xff, 0x00]), base64('a\r\nb'), base64('nul\u0000'), '%%%', 'A']) {
      const before = draft({ mode: 'base64', payload });
      expect(switchMode(before, 'text')).toBe(before);
      expect(textModeAllowed(before)).toBe(false);
    }
    expect(textModeAllowed(draft({ mode: 'base64', payload: base64('fine') }))).toBe(true);
    expect(textModeAllowed(draft({ payload: 'typed' }))).toBe(true);
  });

  test('switching to the mode it is in changes nothing', () => {
    const before = draft({ payload: 'x' });
    expect(switchMode(before, 'text')).toBe(before);
  });
});

describe('payloadStatus', () => {
  test('says nothing for an empty payload', () => {
    expect(payloadStatus(draft())).toBeNull();
    expect(payloadStatus(draft({ mode: 'base64' }))).toBeNull();
  });

  test('tells valid JSON from plain text', () => {
    for (const payload of ['{"a":1}', ' [1, 2] ', '42', '"x"']) {
      expect(payloadStatus(draft({ payload }))).toEqual({ text: 'Valid JSON', tone: 'muted' });
    }
    expect(payloadStatus(draft({ payload: 'hello {' }))).toEqual({ text: 'Plain text', tone: 'muted' });
  });

  test('warns about broken JSON only for text that starts like an object or a list', () => {
    for (const payload of ['{"a":}', ' [1,']) {
      const status = payloadStatus(draft({ payload }));
      expect(status?.tone).toBe('warning');
      expect(status?.text).toMatch(/^Invalid JSON: .+[^.]\. It will be sent as text\.$/s);
    }
  });

  test('gives the decoded size in Base64, or says it is not Base64', () => {
    expect(payloadStatus(draft({ mode: 'base64', payload: 'AAH/' }))).toEqual({
      text: '3 B after decoding',
      tone: 'muted',
    });
    expect(payloadStatus(draft({ mode: 'base64', payload: '%%%' }))).toEqual({
      text: 'Not valid Base64.',
      tone: 'error',
    });
  });

  test('stops checking JSON above 256 KB of text', () => {
    const payload = `"${'x'.repeat(256 * 1024)}"`;
    expect(payloadStatus(draft({ payload }))).toEqual({
      text: 'Large payload. JSON check is off.',
      tone: 'muted',
    });
  });
});

describe('validateDraft', () => {
  test('wants a topic that is listed', () => {
    expect(validateDraft(draft({ topicId: null, payload: 'x' }), topics)).toEqual({
      topic: 'Pick a topic.',
    });
    expect(validateDraft(draft({ topicId: 'gone', payload: 'x' }), topics)).toEqual({
      topic: 'gone no longer exists on the emulator. Pick another topic.',
    });
  });

  test('wants Base64 that decodes', () => {
    expect(validateDraft(draft({ mode: 'base64', payload: '%%%' }), topics)).toEqual({
      payload: 'Not valid Base64.',
    });
  });

  test('wants a payload or an attribute', () => {
    const none = { payload: 'Add a payload or at least one attribute.' };
    expect(validateDraft(draft(), topics)).toEqual(none);
    expect(validateDraft(draft({ attributes: [{ id: 1, key: '', value: '' }] }), topics)).toEqual(none);
    expect(validateDraft(draft({ attributes: [{ id: 1, key: 'a', value: '' }] }), topics)).toEqual({});
  });

  test('wants a key for a value, and flags the later of two equal keys', () => {
    const attributes = [
      { id: 1, key: '', value: 'orphan' },
      { id: 2, key: 'a', value: '1' },
      { id: 3, key: '', value: '' },
      { id: 4, key: 'a', value: '2' },
    ];
    expect(validateDraft(draft({ attributes }), topics)).toEqual({
      attributes: { 1: 'Enter a key.', 4: 'This key is already used.' },
    });
  });

  test('invalid JSON in Text mode is not an error', () => {
    expect(validateDraft(draft({ payload: '{"broken":' }), topics)).toEqual({});
  });
});

test('visibleErrors shows the errors of the marked fields only', () => {
  const errors = { topic: 't', payload: 'p', attributes: { 1: 'a', 2: 'b' } };
  expect(visibleErrors(errors, new Set())).toEqual({});
  expect(visibleErrors(errors, new Set([errorField.topic, errorField.attribute(2)]))).toEqual({
    topic: 't',
    attributes: { 2: 'b' },
  });
  expect(visibleErrors({}, new Set([errorField.payload]))).toEqual({});
});

describe('toPublishRequest', () => {
  test('Text gives Base64 of the exact UTF-8 bytes', () => {
    const payload = '\ufeff{ "n": 1.50 }\n';
    expect(toPublishRequest(draft({ payload, orderingKey: 'user-7' }))).toEqual({
      data: base64(payload),
      attributes: {},
      orderingKey: 'user-7',
    });
  });

  test('Base64 gives the canonical encoding of the decoded bytes', () => {
    expect(toPublishRequest(draft({ mode: 'base64', payload: 'QU\nI' })).data).toBe('QUI=');
    expect(toPublishRequest(draft({ mode: 'base64', payload: '/w' })).data).toBe('/w==');
  });

  test('keeps an empty value, ignores an empty row, and treats __proto__ as a key', () => {
    const attributes = [
      { id: 1, key: 'empty', value: '' },
      { id: 2, key: '', value: '' },
      { id: 3, key: '__proto__', value: 'kept' },
    ];
    const request = toPublishRequest(draft({ attributes }));
    expect(JSON.stringify(request.attributes)).toBe('{"empty":"","__proto__":"kept"}');
  });
});

const original = (over: Partial<Parameters<typeof draftFromMessage>[0]> = {}) => ({
  topicId: 'orders',
  attributes: {},
  orderingKey: '',
  ...over,
});
const utf8 = (text: string) => new TextEncoder().encode(text);

describe('draftFromMessage', () => {
  test('safe text opens in Text mode with exactly that text, byte order mark included', () => {
    for (const text of ['{"a":1}', 'h\u00e9llo\tworld\n', '\ufeff{"a":1}', '\nstarts with a line break']) {
      const draft = draftFromMessage(original(), utf8(text));
      expect(draft.mode, JSON.stringify(text)).toBe('text');
      expect(draft.payload).toBe(text);
    }
  });

  test('CRLF, a control character or invalid UTF-8 opens in Base64', () => {
    const cases = [utf8('a\r\nb'), utf8('bell\u0007'), new Uint8Array([0xff, 0x00, 0x0d, 0x0a])];
    for (const bytes of cases) {
      const draft = draftFromMessage(original(), bytes);
      expect(draft.mode).toBe('base64');
      expect(draft.payload).toBe(Buffer.from(bytes).toString('base64'));
    }
  });

  test('the topic is preselected, and what the message does not have stays empty', () => {
    expect(draftFromMessage(original(), new Uint8Array(0))).toEqual({
      topicId: 'orders',
      mode: 'text',
      payload: '',
      attributes: [],
      orderingKey: '',
    });
  });

  test('an unchanged form publishes the original bytes, attributes and ordering key', () => {
    const attributes = Object.fromEntries([
      ['lines', 'a\nb'],
      ['empty', ''],
      ['__proto__', 'kept'],
    ]);
    const cases = [
      utf8('\ufeffplain'),
      utf8('a\r\nb'),
      new Uint8Array([0xff, 0x00, 0x0d, 0x0a]),
      new Uint8Array(0),
    ];
    for (const bytes of cases) {
      const draft = draftFromMessage(original({ attributes, orderingKey: 'user-7' }), bytes);
      expect(validateDraft(draft, ['orders'])).toEqual({});
      const request = toPublishRequest(draft);
      expect(request.data).toBe(Buffer.from(bytes).toString('base64'));
      expect(Object.entries(request.attributes)).toEqual(Object.entries(attributes));
      expect(request.orderingKey).toBe('user-7');
    }
  });
});
