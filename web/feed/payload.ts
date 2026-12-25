import { type MessageDto, PREVIEW_BYTES } from '../../shared/types.ts';

export { PREVIEW_BYTES };

const encoder = new TextEncoder();

/** Bytes of a base64 string, or null when it is not base64. Line breaks and missing padding are fine. */
export function parseBase64(text: string): Uint8Array | null {
  try {
    const binary = atob(text);
    const out = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
    return out;
  } catch {
    return null;
  }
}

/** Bytes of a base64 string. Never throws: text that is not base64 gives an empty array. */
export function fromBase64(text: string): Uint8Array {
  return parseBase64(text) ?? new Uint8Array(0);
}

/** A control character other than tab and newline. */
const UNSAFE_CONTROL = /[^\P{Cc}\t\n]/u;

/**
 * True when the bytes can be edited as text and come back the same: valid UTF-8 with no control character
 * but tab and newline. A textarea rewrites `\r\n`, so a carriage return is not safe either.
 */
export function isSafeText(bytes: Uint8Array): boolean {
  try {
    return !UNSAFE_CONTROL.test(new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes));
  } catch {
    return false;
  }
}

const CHUNK = 0x8000;

/** Base64 of bytes, built in chunks so a large payload does not overflow the argument limit. */
export function toBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i += CHUNK) {
    binary += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
  }
  return btoa(binary);
}

/** The preview as bytes, complete or not: what the browser holds without asking the server. */
export function previewAsBytes(m: Pick<MessageDto, 'preview' | 'encoding'>): Uint8Array {
  return m.encoding === 'base64' ? fromBase64(m.preview) : encoder.encode(m.preview);
}

/**
 * The whole payload when the preview already is it, otherwise undefined. The decision compares byte
 * lengths with `size` instead of trusting `truncated`: the server's text decoder drops a byte order
 * mark, so a payload that starts with one has a shorter preview and must be fetched.
 */
export function previewBytes(m: Pick<MessageDto, 'preview' | 'encoding' | 'size'>): Uint8Array | undefined {
  const bytes = previewAsBytes(m);
  return bytes.length === m.size ? bytes : undefined;
}

const LINE = 16;

/** `00000010  68 65 6c ...` : an offset column and 16 bytes per line; the last line may be shorter. */
export function hexDump(bytes: Uint8Array, from = 0, to = bytes.length): string {
  const lines: string[] = [];
  const end = Math.min(to, bytes.length);
  for (let i = from; i < end; i += LINE) {
    const row: string[] = [];
    for (let j = i; j < Math.min(i + LINE, end); j++)
      row.push((bytes[j] as number).toString(16).padStart(2, '0'));
    lines.push(`${i.toString(16).padStart(8, '0')}  ${row.join(' ')}`);
  }
  return lines.join('\n');
}

/** Characters of one hex line plus its newline: offset, two spaces, 16 bytes of 3 characters. */
export const HEX_LINE_CHARS = 8 + 2 + LINE * 3;

/**
 * Re-indents JSON text without parsing it, by scanning strings and brackets. Every number, string and
 * literal is copied as written, so what is copied from the pretty view is what was published.
 */
export function formatJson(text: string, indent = '  '): string {
  const out: string[] = [];
  let depth = 0;
  let i = 0;
  const n = text.length;
  const newline = () => `\n${indent.repeat(depth)}`;
  const nextSignificant = (from: number) => {
    let j = from;
    while (j < n && /\s/.test(text[j] as string)) j++;
    return j;
  };
  while (i < n) {
    const ch = text[i] as string;
    if (ch === '"') {
      let j = i + 1;
      while (j < n && text[j] !== '"') j += text[j] === '\\' ? 2 : 1;
      out.push(text.slice(i, j + 1));
      i = j + 1;
    } else if (ch === '{' || ch === '[') {
      const close = ch === '{' ? '}' : ']';
      const next = nextSignificant(i + 1);
      if (text[next] === close) {
        out.push(ch + close);
        i = next + 1;
      } else {
        depth++;
        out.push(ch, newline());
        i++;
      }
    } else if (ch === '}' || ch === ']') {
      depth = Math.max(0, depth - 1);
      out.push(newline(), ch);
      i++;
    } else if (ch === ',') {
      out.push(',', newline());
      i++;
    } else if (ch === ':') {
      out.push(': ');
      i++;
    } else if (/\s/.test(ch)) {
      i++;
    } else {
      // A number or literal: copied up to the next structural character.
      let j = i;
      while (j < n && !/[\s,:{}[\]"]/.test(text[j] as string)) j++;
      out.push(text.slice(i, j));
      i = j;
    }
  }
  return out.join('');
}

/** JSON.parse that gives integers beyond the safe range as BigInt, so the viewer keeps every digit. */
function parseExact(text: string): unknown {
  return JSON.parse(text, (_key, value, context?: { source?: string }) => {
    if (
      typeof value === 'number' &&
      context?.source !== undefined &&
      /^-?\d+$/.test(context.source) &&
      !Number.isSafeInteger(value)
    ) {
      return BigInt(context.source);
    }
    return value;
  });
}

export type Decoded = {
  bytes: Uint8Array;
  /** No payload at all. */
  empty: boolean;
  /** The payload as UTF-8 text, or null when it is not valid UTF-8. */
  utf8: string | null;
  /** Parsed JSON, present when the payload is JSON; `value` may be a scalar such as 42 or "x". */
  json: { value: unknown } | null;
  /** The view the drawer opens with. */
  defaultView: 'pretty' | 'text' | 'base64';
};

/** Decodes a payload for display. Never throws, whatever the bytes are. */
export function decodePayload(bytes: Uint8Array): Decoded {
  if (bytes.length === 0) return { bytes, empty: true, utf8: '', json: null, defaultView: 'text' };
  let utf8: string | null = null;
  try {
    // ignoreBOM keeps a leading byte order mark in the text, so copying gives the original characters.
    utf8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    utf8 = null;
  }
  let json: Decoded['json'] = null;
  if (utf8 !== null) {
    try {
      json = { value: parseExact(utf8) };
    } catch {
      json = null;
    }
  }
  return {
    bytes,
    empty: false,
    utf8,
    json,
    defaultView: json ? 'pretty' : utf8 !== null ? 'text' : 'base64',
  };
}

export type PayloadView = 'pretty' | 'text' | 'base64' | 'hex';

/** Text of a view for binary data that is not UTF-8: replacement characters instead of an error. */
function lossyText(bytes: Uint8Array): string {
  return new TextDecoder('utf-8', { ignoreBOM: true }).decode(bytes);
}

/** The complete text of a view, which is what the copy button copies. */
export function viewText(d: Decoded, view: PayloadView): string {
  switch (view) {
    case 'pretty':
      return d.utf8 !== null && d.json ? formatJson(d.utf8) : (d.utf8 ?? '');
    case 'text':
      return d.utf8 ?? lossyText(d.bytes);
    case 'base64':
      return toBase64(d.bytes);
    case 'hex':
      return hexDump(d.bytes);
  }
}

/** The first `limit` characters of a text, and whether more follows. */
export function sliceText(full: string, limit: number): { text: string; more: boolean } {
  if (full.length <= limit) return { text: full, more: false };
  // Do not cut a surrogate pair in half.
  const code = full.charCodeAt(limit - 1);
  const cut = code >= 0xd800 && code <= 0xdbff ? limit - 1 : limit;
  return { text: full.slice(0, cut), more: true };
}

/** The first lines of a hex dump that fit in about `limit` characters, and whether more follows. */
export function sliceHex(bytes: Uint8Array, limit: number): { text: string; more: boolean } {
  const count = Math.max(LINE, Math.floor(limit / HEX_LINE_CHARS) * LINE);
  return { text: hexDump(bytes, 0, count), more: count < bytes.length };
}
