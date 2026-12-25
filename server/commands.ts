// What every route that changes something needs: its input checked, and its failure turned into a status
// and one line of text that the page shows as it is.
import {
  BACKOFF_ORDER,
  endpointError,
  LIMITS,
  nameError,
  TAP_PREFIX,
  wholeNumberError,
} from '../shared/rules.ts';
import type { CreateSubscriptionRequest } from '../shared/types.ts';
import type { OutgoingMessage } from './gateway.ts';

export type CommandStatus = 400 | 403 | 404 | 409 | 502 | 503 | 504;

/** A failure with the HTTP status and the text to answer with. */
export class CommandError extends Error {
  readonly status: CommandStatus;

  constructor(status: CommandStatus, message: string) {
    super(message);
    this.name = 'CommandError';
    this.status = status;
  }
}

const MAX_ID = 255;
const MAX_TEXT = 500;

/**
 * A topic or subscription ID from a request. A slash is refused because the client would take the name
 * as a full resource name and could reach another project.
 */
export function resourceId(raw: string): string {
  if (raw === '' || raw.length > MAX_ID || raw.includes('/')) {
    throw new CommandError(400, 'Not a valid name.');
  }
  return raw;
}

/** The subscription of a delete request. The UI's own taps are refused, whoever asks. */
export function userSubscriptionId(raw: string): string {
  const id = resourceId(raw);
  if (id.startsWith(TAP_PREFIX)) {
    throw new CommandError(403, 'This subscription belongs to the UI and cannot be deleted.');
  }
  return id;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Buffer.from skips what it cannot read, so only text that survives the round trip is base64. */
function fromStrictBase64(value: unknown): Buffer {
  if (typeof value === 'string') {
    const data = Buffer.from(value, 'base64');
    if (data.toString('base64') === value) return data;
  }
  throw new CommandError(400, 'data must be valid Base64.');
}

function textAttributes(value: unknown): Record<string, string> {
  if (isPlainObject(value)) {
    const entries = Object.entries(value);
    if (entries.every((e): e is [string, string] => e[0] !== '' && typeof e[1] === 'string')) {
      // fromEntries defines own properties, so a key such as __proto__ stays an ordinary key.
      return Object.fromEntries(entries);
    }
  }
  throw new CommandError(400, 'attributes must be an object with text values.');
}

/** The body of a publish request, checked field by field. */
export function parsePublish(body: unknown): OutgoingMessage {
  const fields = isPlainObject(body) ? body : {};
  const data = fromStrictBase64(fields.data);
  const attributes = textAttributes(fields.attributes);
  const orderingKey = fields.orderingKey ?? '';
  if (typeof orderingKey !== 'string') throw new CommandError(400, 'orderingKey must be text.');
  if (data.length === 0 && Object.keys(attributes).length === 0) {
    throw new CommandError(400, 'Add a payload or at least one attribute.');
  }
  return { data, attributes, orderingKey };
}

/** The body of a replay request: the ID of the message the page means. */
export function parseReplay(body: unknown): string {
  const messageId = isPlainObject(body) ? body.messageId : undefined;
  if (typeof messageId !== 'string' || messageId === '') {
    throw new CommandError(400, 'messageId must be text.');
  }
  return messageId;
}

/** The body of a create-topic request: the name, checked with the same rules as the form. */
export function parseCreateTopic(body: unknown): string {
  const name = isPlainObject(body) && typeof body.name === 'string' ? body.name : '';
  const error = nameError(name);
  if (error !== null) throw new CommandError(400, error);
  return name;
}

function badField(field: string, error: string): never {
  throw new CommandError(400, `${field}: ${error}`);
}

function isShortId(value: unknown): value is string {
  return typeof value === 'string' && value !== '' && value.length <= MAX_ID && !value.includes('/');
}

/** An optional number of a request: absent, or a whole number within its limits. */
function optionalNumber(
  fields: Record<string, unknown>,
  field: string,
  { min, max }: { min: number; max: number },
): number | undefined {
  const value = fields[field];
  if (value === undefined) return undefined;
  const error = wholeNumberError(typeof value === 'number' ? String(value) : '', min, max);
  if (error !== null) badField(field, error);
  return value as number;
}

/** The body of a create-subscription request, every field checked again with the rules of the form. */
export function parseCreateSubscription(body: unknown): CreateSubscriptionRequest {
  const fields = isPlainObject(body) ? body : {};
  const { topicId, pushEndpoint, ordering, filter, deadLetterTopic } = fields;

  const name = typeof fields.name === 'string' ? fields.name : '';
  const badName = nameError(name);
  if (badName !== null) badField('name', badName);
  if (topicId === undefined || topicId === '') badField('topicId', 'Pick a topic.');
  if (!isShortId(topicId)) badField('topicId', 'Not a valid name.');
  if (pushEndpoint !== undefined) {
    const error = endpointError(typeof pushEndpoint === 'string' ? pushEndpoint : '');
    if (error !== null) badField('pushEndpoint', error);
  }
  if (ordering !== undefined && typeof ordering !== 'boolean') badField('ordering', 'Must be true or false.');
  const ackDeadlineSeconds = optionalNumber(fields, 'ackDeadlineSeconds', LIMITS.ackDeadlineSeconds);
  if (filter !== undefined && typeof filter !== 'string') badField('filter', 'Must be text.');
  if (deadLetterTopic !== undefined && !isShortId(deadLetterTopic)) {
    badField('deadLetterTopic', 'Not a valid name.');
  }
  const maxDeliveryAttempts = optionalNumber(fields, 'maxDeliveryAttempts', LIMITS.maxDeliveryAttempts);
  const retryMinSeconds = optionalNumber(fields, 'retryMinSeconds', LIMITS.retrySeconds);
  const retryMaxSeconds = optionalNumber(fields, 'retryMaxSeconds', LIMITS.retrySeconds);
  if (retryMinSeconds !== undefined && retryMaxSeconds !== undefined && retryMinSeconds > retryMaxSeconds) {
    badField('retryMaxSeconds', BACKOFF_ORDER);
  }

  return {
    name,
    topicId,
    pushEndpoint: pushEndpoint as string | undefined,
    ordering,
    ackDeadlineSeconds,
    filter: filter || undefined,
    deadLetterTopic,
    maxDeliveryAttempts,
    retryMinSeconds,
    retryMaxSeconds,
  };
}

/** A create the emulator refused because the name is taken is 409 with `text`; all else stays as it was. */
export async function refuseDuplicate<T>(work: Promise<T>, text: string): Promise<T> {
  try {
    return await work;
  } catch (e) {
    if ((e as { code?: unknown } | null | undefined)?.code === 6) throw new CommandError(409, text);
    throw e;
  }
}

const UNCONFIRMED =
  'The emulator did not answer in time. The message may have been sent; check the feed before retrying.';

/**
 * A publish that was cancelled or ran out of time may still have reached the emulator, so it is 504, which
 * the page does not show as a refusal. A second try could deliver the message twice.
 */
export async function unconfirmedPublish<T>(work: Promise<T>): Promise<T> {
  try {
    return await work;
  } catch (e) {
    const code = (e as { code?: unknown } | null | undefined)?.code;
    if (code === 1 || code === 4) throw new CommandError(504, UNCONFIRMED);
    throw e;
  }
}

/** gRPC codes whose text is long and unclear: cancelled, deadline exceeded and unavailable. */
const NO_ANSWER = new Set([1, 4, 14]);

function textOf(e: unknown): string {
  const { details, message } = (isPlainObject(e) || e instanceof Error ? e : {}) as {
    details?: unknown;
    message?: unknown;
  };
  const text = [details, message].find((t): t is string => typeof t === 'string' && t !== '') ?? String(e);
  return text.replace(/\s+/g, ' ').trim().slice(0, MAX_TEXT);
}

/** Turns anything a command threw into a CommandError. `notFound` is the text for a missing resource. */
export function toCommandError(e: unknown, notFound: string): CommandError {
  if (e instanceof CommandError) return e;
  const code = (e as { code?: unknown } | null | undefined)?.code;
  if (code === 3 || code === 9) return new CommandError(400, textOf(e));
  if (code === 5) return new CommandError(404, notFound);
  if (code === 6) return new CommandError(409, textOf(e));
  if (typeof code === 'number' && NO_ANSWER.has(code)) {
    return new CommandError(503, 'The emulator did not answer.');
  }
  return new CommandError(502, textOf(e));
}
