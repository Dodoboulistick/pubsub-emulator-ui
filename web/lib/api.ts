// The requests that change something. Each one is sent once: a second try could publish a message twice.
import type { PublishedDto, PublishRequest } from '../../shared/types.ts';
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

/** What to show for a failure; `prefix` says what could not be done. */
export function failureText(failure: ApiFailure, prefix: string): string {
  if (failure.kind === 'rejected') return `${prefix} ${failure.message}`;
  return failure.kind === 'unreachable' ? UNREACHABLE : UNANSWERED;
}

async function post<T>(path: string, body: unknown): Promise<ApiResult<T>> {
  try {
    const res = await fetch(path, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!res.ok) {
      // The Vite proxy answers without a text while the API is down.
      const message = (await res.text()).trim() || `The UI server answered ${res.status}.`;
      return { ok: false, failure: { kind: 'rejected', status: res.status, message } };
    }
    return { ok: true, value: (await res.json()) as T };
  } catch (e) {
    // A request that failed may still have arrived, unless the server was already known to be gone.
    const timedOut = e instanceof DOMException && e.name === 'TimeoutError';
    const kind = !timedOut && !useLive.getState().reachable ? 'unreachable' : 'unanswered';
    const message = kind === 'unreachable' ? UNREACHABLE : UNANSWERED;
    return { ok: false, failure: { kind, status: null, message } };
  }
}

export function publishMessage(topicId: string, request: PublishRequest): Promise<ApiResult<PublishedDto>> {
  return post(`/api/topics/${encodeURIComponent(topicId)}/messages`, request);
}

/** Publishes a held message again. The server takes the bytes from its own memory, never from the page. */
export function replayMessage(seq: number, messageId: string): Promise<ApiResult<PublishedDto>> {
  return post(`/api/messages/${seq}/replay`, { messageId });
}
