// The create-subscription form as pure functions.
import { BACKOFF_ORDER, endpointError, LIMITS, nameError, wholeNumberError } from '../../shared/rules.ts';
import type { CreateSubscriptionRequest } from '../../shared/types.ts';

export type SubscriptionDraft = {
  name: string;
  topicId: string | null;
  delivery: 'pull' | 'push';
  pushEndpoint: string;
  ordering: boolean;
  /** Number fields are kept as typed until the request is built. */
  ackDeadlineSeconds: string;
  filter: string;
  deadLetterTopic: string | null;
  maxDeliveryAttempts: string;
  retryMinSeconds: string;
  retryMaxSeconds: string;
};

export type SubscriptionErrors = Partial<Record<keyof SubscriptionDraft, string>>;

export function emptySubscriptionDraft(topicId: string | null): SubscriptionDraft {
  return {
    name: '',
    topicId,
    delivery: 'pull',
    pushEndpoint: '',
    ordering: false,
    ackDeadlineSeconds: '10',
    filter: '',
    deadLetterTopic: null,
    maxDeliveryAttempts: '5',
    retryMinSeconds: '',
    retryMaxSeconds: '',
  };
}

/** The error of every field that has one. A field that is not shown, or is disabled, has none. */
export function validateSubscription(draft: SubscriptionDraft): SubscriptionErrors {
  const errors: SubscriptionErrors = {};
  const check = (field: keyof SubscriptionDraft, error: string | null) => {
    if (error !== null) errors[field] = error;
  };
  const number = (field: 'ackDeadlineSeconds' | 'maxDeliveryAttempts', limit: keyof typeof LIMITS) =>
    check(field, wholeNumberError(draft[field], LIMITS[limit].min, LIMITS[limit].max));

  check('name', nameError(draft.name));
  if (draft.topicId === null) errors.topicId = 'Pick a topic.';
  if (draft.delivery === 'push') check('pushEndpoint', endpointError(draft.pushEndpoint));
  number('ackDeadlineSeconds', 'ackDeadlineSeconds');
  if (draft.deadLetterTopic !== null) number('maxDeliveryAttempts', 'maxDeliveryAttempts');

  const { retryMinSeconds: min, retryMaxSeconds: max } = draft;
  const { min: low, max: high } = LIMITS.retrySeconds;
  if (min !== '') check('retryMinSeconds', wholeNumberError(min, low, high));
  if (max !== '') check('retryMaxSeconds', wholeNumberError(max, low, high));
  const both = min !== '' && max !== '' && !errors.retryMinSeconds && !errors.retryMaxSeconds;
  if (both && Number(min) > Number(max)) errors.retryMaxSeconds = BACKOFF_ORDER;
  return errors;
}

/**
 * The fields to mark when `field` loses focus. A field that is still as the form started is left for the
 * submit: an error that appears under Name would move what is below it away from the click that took focus.
 */
export function fieldsToMarkOnBlur(
  draft: SubscriptionDraft,
  field: keyof SubscriptionDraft,
): (keyof SubscriptionDraft)[] {
  if (draft[field] === emptySubscriptionDraft(null)[field]) return [];
  const errors = validateSubscription(draft);
  // The two backoffs are checked together, and their common error sits under the maximum.
  const fields = field === 'retryMinSeconds' ? ([field, 'retryMaxSeconds'] as const) : [field];
  return fields.filter((f) => errors[f] !== undefined);
}

/** The request of a draft without errors. What was left empty, or is not shown, is not in it. */
export function toSubscriptionRequest(draft: SubscriptionDraft): CreateSubscriptionRequest {
  const { retryMinSeconds: min, retryMaxSeconds: max, deadLetterTopic } = draft;
  return {
    name: draft.name,
    topicId: draft.topicId ?? '',
    ...(draft.delivery === 'push' ? { pushEndpoint: draft.pushEndpoint } : {}),
    ordering: draft.ordering,
    ackDeadlineSeconds: Number(draft.ackDeadlineSeconds),
    ...(draft.filter.trim() === '' ? {} : { filter: draft.filter }),
    ...(deadLetterTopic === null
      ? {}
      : { deadLetterTopic, maxDeliveryAttempts: Number(draft.maxDeliveryAttempts) }),
    ...(min === '' ? {} : { retryMinSeconds: Number(min) }),
    ...(max === '' ? {} : { retryMaxSeconds: Number(max) }),
  };
}
