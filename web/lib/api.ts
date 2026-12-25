// The requests that change something. Each one is sent once: a second try could publish a message twice.
import type {
  CreatedDto,
  CreateSubscriptionRequest,
  PublishedDto,
  PublishRequest,
} from '../../shared/types.ts';
import { useLive } from '../live.ts';

export type ApiFailure = {
  /** rejected: the server said no. unreachable: it was not there. unanswered: the outcome is unknown. */
  kind: 'rejected' | 'unreachable' | 'unanswered';
  status: number | null;
  message: string;
};

export type ApiResult<T> = { ok: true; value: T } | { ok: false; failure: ApiFailure };

const TIMEOUT_MS = 15_000;
export const UNREACHABLE =
  'Could not reach the UI server. Check that npm start is still running, then try again.';
const UNANSWERED =
  'No answer from the UI server. The message may have been sent; check the feed before retrying.';

/** What the UI server answers when it cannot say whether a publish reached the emulator. */
const UNCONFIRMED_STATUS = 504;

/** What to show for a failure; `prefix` says what could not be done, when that is known. */
export function failureText(failure: ApiFailure, prefix: string): string {
  if (failure.kind === 'rejected') return `${prefix} ${failure.message}`;
  if (failure.kind === 'unreachable') return UNREACHABLE;
  // With a status the UI server did answer, and its text says what is not known.
  return failure.status === null ? UNANSWERED : failure.message;
}

/**
 * The same for a create or a delete. A second try of those is safe (it can only find the thing already there,
 * or already gone), so one that got no answer just says the server could not be reached.
 */
export function commandFailureText(failure: ApiFailure, prefix: string): string {
  return failure.kind === 'rejected' ? `${prefix} ${failure.message}` : UNREACHABLE;
}

async function send<T>(method: 'POST' | 'DELETE', path: string, body?: unknown): Promise<ApiResult<T>> {
  try {
    const res = await fetch(path, {
      method,
      ...(body === undefined
        ? {}
        : { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!res.ok) {
      // The Vite proxy answers without a text while the API is down.
      const message = (await res.text()).trim() || `The UI server answered ${res.status}.`;
      const kind = res.status === UNCONFIRMED_STATUS ? 'unanswered' : 'rejected';
      return { ok: false, failure: { kind, status: res.status, message } };
    }
    return { ok: true, value: (res.status === 204 ? undefined : await res.json()) as T };
  } catch (e) {
    // A request that failed may still have arrived, unless the server was already known to be gone.
    const timedOut = e instanceof DOMException && e.name === 'TimeoutError';
    const kind = !timedOut && !useLive.getState().reachable ? 'unreachable' : 'unanswered';
    const message = kind === 'unreachable' ? UNREACHABLE : UNANSWERED;
    return { ok: false, failure: { kind, status: null, message } };
  }
}

export function publishMessage(topicId: string, request: PublishRequest): Promise<ApiResult<PublishedDto>> {
  return send('POST', `/api/topics/${encodeURIComponent(topicId)}/messages`, request);
}

/** Publishes a held message again. The server takes the bytes from its own memory, never from the page. */
export function replayMessage(seq: number, messageId: string): Promise<ApiResult<PublishedDto>> {
  return send('POST', `/api/messages/${seq}/replay`, { messageId });
}

export function createTopic(name: string): Promise<ApiResult<CreatedDto>> {
  return send('POST', '/api/topics', { name });
}

export function createSubscription(request: CreateSubscriptionRequest): Promise<ApiResult<CreatedDto>> {
  return send('POST', '/api/subscriptions', request);
}

export function deleteTopic(topicId: string): Promise<ApiResult<void>> {
  return send('DELETE', `/api/topics/${encodeURIComponent(topicId)}`);
}

export function deleteSubscription(id: string): Promise<ApiResult<void>> {
  return send('DELETE', `/api/subscriptions/${encodeURIComponent(id)}`);
}
