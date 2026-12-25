// The name and field rules of the create forms, shared with the server so both say the same. It runs in
// Node and in the browser, so it imports nothing.

/** The app's own subscriptions start with this. Users cannot create or delete such a name. */
export const TAP_PREFIX = 'pubsub-ui-tap--';

/** Why a topic or subscription cannot have this name, or null. */
export function nameError(name: string): string | null {
  if (name === '') return 'Enter a name.';
  if (name.length < 3 || name.length > 255) return 'Use 3 to 255 characters.';
  if (!/^[A-Za-z]/.test(name)) return 'Start with a letter.';
  if (!/^[A-Za-z0-9._~+%-]+$/.test(name)) return 'Use letters, numbers and - _ . ~ + % only.';
  if (name.startsWith('goog')) return 'Names cannot start with "goog".';
  if (name.startsWith(TAP_PREFIX)) return `Names starting with "${TAP_PREFIX}" are reserved for this UI.`;
  return null;
}

export const LIMITS = {
  ackDeadlineSeconds: { min: 10, max: 600 },
  maxDeliveryAttempts: { min: 5, max: 100 },
  /** Each of the two retry backoffs. */
  retrySeconds: { min: 0, max: 600 },
} as const;

export const BACKOFF_ORDER = 'The minimum cannot be larger than the maximum.';

/** Why this text is not a whole number from `min` to `max`, or null. */
export function wholeNumberError(text: string, min: number, max: number): string | null {
  if (/^\d+$/.test(text) && Number(text) >= min && Number(text) <= max) return null;
  return `Enter a whole number from ${min} to ${max}.`;
}

/** Why this is not an address a push subscription can deliver to, or null. */
export function endpointError(url: string): string | null {
  if (/^https?:\/\//i.test(url) && URL.canParse(url)) return null;
  return 'Enter an http or https URL.';
}
