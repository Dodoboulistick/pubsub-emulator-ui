// The publish form as pure functions: its two modes, the bytes it will send, the status line, the
// validation and the request. Bytes never change by accident: only typing and Format JSON change them.
import type { MessageDto, PublishRequest } from '../../shared/types.ts';
import { isSafeText, parseBase64, toBase64 } from '../feed/payload.ts';
import { formatBytes } from './format.ts';

/** `id` is stable while rows are added and removed; it keys the row and its error. */
export type AttributeRow = { id: number; key: string; value: string };

export type PublishDraft = {
  topicId: string | null;
  mode: 'text' | 'base64';
  payload: string;
  attributes: AttributeRow[];
  orderingKey: string;
};

export type DraftErrors = { topic?: string; payload?: string; attributes?: Record<number, string> };

export type PayloadStatus = { text: string; tone: 'muted' | 'warning' | 'error' } | null;

/** Above this many characters the text is not parsed as JSON on every keystroke. */
const MAX_JSON_CHECK = 256 * 1024;

const INVALID_BASE64 = 'Not valid Base64.';

export const emptyDraft = (): PublishDraft => ({
  topicId: null,
  mode: 'text',
  payload: '',
  attributes: [],
  orderingKey: '',
});

/** ignoreBOM keeps a leading byte order mark in the text, so encoding it again gives the same bytes. */
const textOf = (bytes: Uint8Array) => new TextDecoder('utf-8', { ignoreBOM: true }).decode(bytes);

/**
 * The form filled from a message. Sent unchanged it publishes the same bytes, attributes and ordering key:
 * Text mode only when the bytes survive a textarea, otherwise Base64.
 */
export function draftFromMessage(
  message: Pick<MessageDto, 'topicId' | 'attributes' | 'orderingKey'>,
  bytes: Uint8Array,
): PublishDraft {
  const safe = isSafeText(bytes);
  return {
    topicId: message.topicId,
    mode: safe ? 'text' : 'base64',
    payload: safe ? textOf(bytes) : toBase64(bytes),
    attributes: Object.entries(message.attributes).map(([key, value], i) => ({ id: i + 1, key, value })),
    orderingKey: message.orderingKey,
  };
}

/** The payload as it will be published, or null when it is not valid Base64. */
export function draftBytes(draft: PublishDraft): Uint8Array | null {
  return draft.mode === 'base64' ? parseBase64(draft.payload) : new TextEncoder().encode(draft.payload);
}

export function payloadStatus(draft: PublishDraft): PayloadStatus {
  if (draft.payload === '') return null;
  if (draft.mode === 'base64') {
    const bytes = parseBase64(draft.payload);
    return bytes
      ? { text: `${formatBytes(bytes.length)} after decoding`, tone: 'muted' }
      : { text: INVALID_BASE64, tone: 'error' };
  }
  if (draft.payload.length > MAX_JSON_CHECK) {
    return { text: 'Large payload. JSON check is off.', tone: 'muted' };
  }
  try {
    JSON.parse(draft.payload);
    return { text: 'Valid JSON', tone: 'muted' };
  } catch (e) {
    // Text that does not start like an object or a list was not meant to be JSON.
    if (!/^\s*[{[]/.test(draft.payload)) return { text: 'Plain text', tone: 'muted' };
    const reason = (e as Error).message.replace(/\.$/, '');
    return { text: `Invalid JSON: ${reason}. It will be sent as text.`, tone: 'warning' };
  }
}

/** Whether the Text mode can show the payload without changing its bytes. */
export function textModeAllowed(draft: PublishDraft): boolean {
  if (draft.mode === 'text') return true;
  const bytes = parseBase64(draft.payload);
  return bytes !== null && isSafeText(bytes);
}

/** The draft in the other mode with the same bytes, or the draft itself when that cannot be done. */
export function switchMode(draft: PublishDraft, mode: PublishDraft['mode']): PublishDraft {
  if (mode === draft.mode) return draft;
  if (mode === 'base64') {
    return { ...draft, mode, payload: toBase64(new TextEncoder().encode(draft.payload)) };
  }
  const bytes = parseBase64(draft.payload);
  if (!bytes || !isSafeText(bytes)) return draft;
  return { ...draft, mode, payload: textOf(bytes) };
}

const isBlank = (row: AttributeRow) => row.key === '' && row.value === '';

/** Everything that stops the draft from being published; `{}` when nothing does. */
export function validateDraft(draft: PublishDraft, topicIds: readonly string[]): DraftErrors {
  const errors: DraftErrors = {};
  if (draft.topicId === null) errors.topic = 'Pick a topic.';
  else if (!topicIds.includes(draft.topicId)) {
    errors.topic = `${draft.topicId} no longer exists on the emulator. Pick another topic.`;
  }

  const bytes = draftBytes(draft);
  if (bytes === null) errors.payload = INVALID_BASE64;
  else if (bytes.length === 0 && draft.attributes.every(isBlank)) {
    errors.payload = 'Add a payload or at least one attribute.';
  }

  const seen = new Set<string>();
  const rows: Record<number, string> = {};
  for (const row of draft.attributes) {
    if (isBlank(row)) continue;
    if (row.key === '') rows[row.id] = 'Enter a key.';
    else if (seen.has(row.key)) rows[row.id] = 'This key is already used.';
    else seen.add(row.key);
  }
  if (Object.keys(rows).length > 0) errors.attributes = rows;
  return errors;
}

/** The names a field's error is shown under. */
export const errorField = {
  topic: 'topic',
  payload: 'payload',
  attribute: (rowId: number) => `attribute:${rowId}`,
};

/** The errors of the fields that are due to show one. */
export function visibleErrors(errors: DraftErrors, shown: ReadonlySet<string>): DraftErrors {
  const out: DraftErrors = {};
  if (errors.topic && shown.has(errorField.topic)) out.topic = errors.topic;
  if (errors.payload && shown.has(errorField.payload)) out.payload = errors.payload;
  const rows = Object.entries(errors.attributes ?? {}).filter(([id]) =>
    shown.has(errorField.attribute(Number(id))),
  );
  if (rows.length > 0) out.attributes = Object.fromEntries(rows);
  return out;
}

/** The request for a draft that passed validateDraft. */
export function toPublishRequest(draft: PublishDraft): PublishRequest {
  return {
    data: toBase64(draftBytes(draft) ?? new Uint8Array(0)),
    attributes: Object.fromEntries(
      draft.attributes.filter((row) => row.key !== '').map((row) => [row.key, row.value]),
    ),
    orderingKey: draft.orderingKey,
  };
}
