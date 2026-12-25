import { describe, expect, test } from 'vitest';
import { toDto } from '../server/store.ts';
import type { MessageDto } from '../shared/types.ts';
import {
  decodePayload,
  formatJson,
  fromBase64,
  hexDump,
  isSafeText,
  parseBase64,
  previewAsBytes,
  previewBytes,
  sliceHex,
  sliceText,
  toBase64,
  viewText,
} from '../web/feed/payload.ts';

const bytes = (text: string) => new TextEncoder().encode(text);

/** A DTO the way the server makes it, so the preview rules are the real ones. */
function dto(data: Buffer): MessageDto {
  return toDto({
    seq: 1,
    topicId: 't',
    messageId: 'm',
    publishTime: new Date(0),
    receivedAt: new Date(0),
    orderingKey: '',
    attributes: {},
    data,
    retained: true,
  });
}

describe('previewBytes', () => {
  test('gives the payload when the preview is complete, byte for byte', () => {
    const data = Buffer.from('{"a":"h\u00e9llo"}');
    expect(Buffer.from(previewBytes(dto(data)) as Uint8Array).equals(data)).toBe(true);
    const binary = Buffer.from([0xff, 0x00, 0x80, 0x10]);
    const m = dto(binary);
    expect(m.encoding).toBe('base64');
    expect(Buffer.from(previewBytes(m) as Uint8Array).equals(binary)).toBe(true);
    expect(previewBytes(dto(Buffer.alloc(0)))).toEqual(new Uint8Array(0));
  });

  test('gives nothing when the preview is not complete', () => {
    const big = dto(Buffer.alloc(5000, 'a'));
    expect(big.truncated).toBe(true);
    expect(previewBytes(big)).toBeUndefined();
    // Cut in the middle of a multi-byte character.
    const cut = dto(Buffer.from('\u00e9'.repeat(1500)));
    expect(previewBytes(cut)).toBeUndefined();
    expect(previewAsBytes(cut).length).toBeLessThanOrEqual(2048);
  });

  test('gives nothing for a payload that starts with a byte order mark, whose preview lost it', () => {
    const data = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('{"a":1}')]);
    const m = dto(data);
    expect(m.truncated).toBe(false);
    expect(m.size).toBe(data.length);
    expect(previewBytes(m)).toBeUndefined();
  });
});

describe('decodePayload', () => {
  test('JSON gives a pretty view, other UTF-8 gives text, the rest gives base64', () => {
    const json = decodePayload(bytes('{"a":[1,2]}'));
    expect(json.json?.value).toEqual({ a: [1, 2] });
    expect(json.defaultView).toBe('pretty');
    const text = decodePayload(bytes('plain text'));
    expect(text.json).toBeNull();
    expect(text.utf8).toBe('plain text');
    expect(text.defaultView).toBe('text');
    const binary = decodePayload(new Uint8Array([0xff, 0xfe, 0x00, 0x80]));
    expect(binary.utf8).toBeNull();
    expect(binary.json).toBeNull();
    expect(binary.defaultView).toBe('base64');
  });

  test('an empty payload is reported as empty, and nothing throws on odd input', () => {
    const empty = decodePayload(new Uint8Array(0));
    expect(empty.empty).toBe(true);
    expect(viewText(empty, 'text')).toBe('');
    expect(viewText(empty, 'base64')).toBe('');
    expect(viewText(empty, 'hex')).toBe('');
    for (const odd of ['', '{', '[1,', 'nul', '"unterminated', '\u0000', '\ufeff{"a":1}']) {
      expect(() => decodePayload(bytes(odd))).not.toThrow();
    }
    const withBom = decodePayload(bytes('\ufeff{"a":1}'));
    expect(withBom.json).toBeNull();
    expect(withBom.utf8).toBe('\ufeff{"a":1}');
  });

  test('a JSON scalar such as 42 or "x" is JSON', () => {
    expect(decodePayload(bytes('42')).json?.value).toBe(42);
    expect(decodePayload(bytes('"x"')).json?.value).toBe('x');
    expect(decodePayload(bytes('null')).json?.value).toBeNull();
    expect(decodePayload(bytes('true')).defaultView).toBe('pretty');
  });

  test('integers beyond the safe range keep all their digits in the pretty view', () => {
    const d = decodePayload(bytes('{"id":12345678901234567890,"small":12,"f":1.5,"neg":-9007199254740993}'));
    const value = d.json?.value as Record<string, unknown>;
    expect(value.id).toBe(12345678901234567890n);
    expect(value.neg).toBe(-9007199254740993n);
    expect(value.small).toBe(12);
    expect(value.f).toBe(1.5);
  });
});

describe('formatJson', () => {
  test('re-indents and keeps every number exactly as written', () => {
    const text =
      '{"id":12345678901234567890,"f":1.50,"e":1E+3,"neg":-0.0,"list":[1,2,{"a":null}],"s":"a, b: {c}"}';
    const pretty = formatJson(text);
    expect(pretty).toBe(
      [
        '{',
        '  "id": 12345678901234567890,',
        '  "f": 1.50,',
        '  "e": 1E+3,',
        '  "neg": -0.0,',
        '  "list": [',
        '    1,',
        '    2,',
        '    {',
        '      "a": null',
        '    }',
        '  ],',
        '  "s": "a, b: {c}"',
        '}',
      ].join('\n'),
    );
    // Same data, same digits.
    expect(pretty.replace(/\s+(?=([^"]*"[^"]*")*[^"]*$)/g, '')).toBe(text);
  });

  test('empty containers, escapes and scalars', () => {
    expect(formatJson('{"a":{},"b":[],"c":"q\\"uote"}')).toBe(
      '{\n  "a": {},\n  "b": [],\n  "c": "q\\"uote"\n}',
    );
    expect(formatJson('42')).toBe('42');
    expect(formatJson('"x"')).toBe('"x"');
    expect(formatJson('[ ]')).toBe('[]');
  });
});

describe('hexDump', () => {
  test('an offset column, 16 bytes per line separated by spaces, and a partial last line', () => {
    const data = new Uint8Array(20).map((_, i) => i * 13);
    expect(hexDump(data)).toBe(
      ['00000000  00 0d 1a 27 34 41 4e 5b 68 75 82 8f 9c a9 b6 c3', '00000010  d0 dd ea f7'].join('\n'),
    );
    expect(hexDump(new Uint8Array(0))).toBe('');
    expect(hexDump(new Uint8Array([255]))).toBe('00000000  ff');
    expect(hexDump(new Uint8Array(16)).split('\n')).toHaveLength(1);
    expect(hexDump(new Uint8Array(17)).split('\n')).toHaveLength(2);
  });

  test('a slice keeps real offsets, and sliceHex stops at a line boundary', () => {
    const data = new Uint8Array(100);
    expect(hexDump(data, 32, 48)).toBe(`00000020  ${new Array(16).fill('00').join(' ')}`);
    const slice = sliceHex(new Uint8Array(1_000_000), 256 * 1024);
    expect(slice.more).toBe(true);
    expect(slice.text.length).toBeLessThanOrEqual(256 * 1024);
    expect(slice.text.split('\n').length * 16).toBeGreaterThan(4000);
    expect(sliceHex(new Uint8Array(10), 256 * 1024)).toEqual({
      text: hexDump(new Uint8Array(10)),
      more: false,
    });
  });
});

describe('base64 and text views', () => {
  test('round trip, also for payloads over the chunk size', () => {
    const big = new Uint8Array(100_000).map((_, i) => i % 256);
    expect(fromBase64(toBase64(big))).toEqual(big);
    expect(toBase64(bytes('hi'))).toBe('aGk=');
    expect(fromBase64('***not base64***')).toEqual(new Uint8Array(0));
  });

  test('a binary payload has a lossy text view instead of an error', () => {
    const d = decodePayload(new Uint8Array([0x68, 0x69, 0xff]));
    expect(viewText(d, 'text')).toBe('hi\ufffd');
    expect(viewText(d, 'base64')).toBe('aGn/');
    expect(viewText(d, 'pretty')).toBe('');
  });

  test('sliceText cuts at the limit and never inside a surrogate pair', () => {
    expect(sliceText('abc', 10)).toEqual({ text: 'abc', more: false });
    expect(sliceText('abcdef', 3)).toEqual({ text: 'abc', more: true });
    const emoji = 'a\u{1F600}b';
    expect(sliceText(emoji, 2)).toEqual({ text: 'a', more: true });
    expect(sliceText(emoji, 3)).toEqual({ text: 'a\u{1F600}', more: true });
  });

  test('a 10 MB payload decodes and slices without trouble', () => {
    const big = new Uint8Array(10 * 1024 * 1024).fill(0x61);
    const d = decodePayload(big);
    expect(d.defaultView).toBe('text');
    const first = sliceText(viewText(d, 'text'), 256 * 1024);
    expect(first.text.length).toBe(256 * 1024);
    expect(first.more).toBe(true);
    expect(viewText(d, 'base64').length).toBeGreaterThan(13_000_000);
  });
});

describe('parseBase64', () => {
  test('gives the bytes, also with line breaks inside, and no bytes for no text', () => {
    expect(Array.from(parseBase64('AAH/') ?? [])).toEqual([0, 1, 255]);
    expect(Array.from(parseBase64('AA\nH/\r\n') ?? [])).toEqual([0, 1, 255]);
    expect(parseBase64('')).toEqual(new Uint8Array(0));
  });

  test('is null for what is not base64, where fromBase64 stays empty', () => {
    for (const bad of ['%%%', 'A']) {
      expect(parseBase64(bad)).toBeNull();
      expect(fromBase64(bad)).toEqual(new Uint8Array(0));
    }
  });
});

describe('isSafeText', () => {
  test('is true for text a textarea keeps as it is', () => {
    for (const text of ['plain', '', 'tab\there', 'two\nlines', 'rocket \u{1f680}', '\ufeffmarked']) {
      expect(isSafeText(bytes(text)), JSON.stringify(text)).toBe(true);
    }
  });

  test('is false for control characters and for bytes that are not UTF-8', () => {
    for (const text of ['a\r\nb', 'nul\u0000', 'esc\u001b[0m', 'del\u007f']) {
      expect(isSafeText(bytes(text)), JSON.stringify(text)).toBe(false);
    }
    expect(isSafeText(new Uint8Array([0xff, 0xfe]))).toBe(false);
  });
});
