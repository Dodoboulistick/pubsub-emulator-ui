import { describe, expect, test } from 'vitest';
import {
  emptySubscriptionDraft,
  fieldsToMarkOnBlur,
  type SubscriptionDraft,
  toSubscriptionRequest,
  validateSubscription,
} from '../web/lib/subscription-draft.ts';

/** A draft that only has what a subscription cannot do without. */
const named = (over: Partial<SubscriptionDraft> = {}): SubscriptionDraft => ({
  ...emptySubscriptionDraft('orders'),
  name: 'orders-worker',
  ...over,
});

describe('emptySubscriptionDraft', () => {
  test('starts as a pull subscription with the documented defaults', () => {
    expect(emptySubscriptionDraft('orders')).toEqual({
      name: '',
      topicId: 'orders',
      delivery: 'pull',
      pushEndpoint: '',
      ordering: false,
      ackDeadlineSeconds: '10',
      filter: '',
      deadLetterTopic: null,
      maxDeliveryAttempts: '5',
      retryMinSeconds: '',
      retryMaxSeconds: '',
    });
    expect(emptySubscriptionDraft(null).topicId).toBeNull();
  });
});

describe('toSubscriptionRequest', () => {
  test('leaves every empty optional field out', () => {
    const request = toSubscriptionRequest(named());
    expect(request).toStrictEqual({
      name: 'orders-worker',
      topicId: 'orders',
      ordering: false,
      ackDeadlineSeconds: 10,
    });
  });

  test('sends every field that is set, numbers as numbers', () => {
    const request = toSubscriptionRequest(
      named({
        delivery: 'push',
        pushEndpoint: 'http://localhost:3000/pubsub',
        ordering: true,
        ackDeadlineSeconds: '30',
        filter: 'attributes.type = "order"',
        deadLetterTopic: 'orders-dead',
        maxDeliveryAttempts: '7',
        retryMinSeconds: '0',
        retryMaxSeconds: '60',
      }),
    );
    expect(request).toStrictEqual({
      name: 'orders-worker',
      topicId: 'orders',
      pushEndpoint: 'http://localhost:3000/pubsub',
      ordering: true,
      ackDeadlineSeconds: 30,
      filter: 'attributes.type = "order"',
      deadLetterTopic: 'orders-dead',
      maxDeliveryAttempts: 7,
      retryMinSeconds: 0,
      retryMaxSeconds: 60,
    });
  });

  test('a hidden field that still holds a value is not sent', () => {
    const request = toSubscriptionRequest(
      named({ delivery: 'pull', pushEndpoint: 'http://localhost:3000', maxDeliveryAttempts: '9' }),
    );
    expect(Object.keys(request).sort()).toEqual(['ackDeadlineSeconds', 'name', 'ordering', 'topicId']);
  });
});

describe('validateSubscription', () => {
  test('a draft with a name and a topic has no error', () => {
    expect(validateSubscription(named())).toEqual({});
  });

  test('asks for a name and a topic', () => {
    expect(validateSubscription(emptySubscriptionDraft(null))).toEqual({
      name: 'Enter a name.',
      topicId: 'Pick a topic.',
    });
  });

  test('checks the numbers against their limits', () => {
    const errors = validateSubscription(
      named({
        ackDeadlineSeconds: '9',
        deadLetterTopic: 'orders-dead',
        maxDeliveryAttempts: '101',
        retryMinSeconds: '-1',
        retryMaxSeconds: '601',
      }),
    );
    expect(errors).toEqual({
      ackDeadlineSeconds: 'Enter a whole number from 10 to 600.',
      maxDeliveryAttempts: 'Enter a whole number from 5 to 100.',
      retryMinSeconds: 'Enter a whole number from 0 to 600.',
      retryMaxSeconds: 'Enter a whole number from 0 to 600.',
    });
  });

  test('refuses a minimum backoff above the maximum, only when both are set', () => {
    expect(validateSubscription(named({ retryMinSeconds: '60', retryMaxSeconds: '5' }))).toEqual({
      retryMaxSeconds: 'The minimum cannot be larger than the maximum.',
    });
    expect(validateSubscription(named({ retryMinSeconds: '60' }))).toEqual({});
    expect(validateSubscription(named({ retryMinSeconds: '60', retryMaxSeconds: '60' }))).toEqual({});
  });

  test('says nothing about a field that is not shown', () => {
    const hidden = named({ pushEndpoint: 'nope', maxDeliveryAttempts: '' });
    expect(validateSubscription(hidden)).toEqual({});
    expect(validateSubscription({ ...hidden, delivery: 'push', deadLetterTopic: 'orders-dead' })).toEqual({
      pushEndpoint: 'Enter an http or https URL.',
      maxDeliveryAttempts: 'Enter a whole number from 5 to 100.',
    });
  });
});

describe('fieldsToMarkOnBlur', () => {
  test('leaves a field that is still as the form started for the submit', () => {
    const fresh = emptySubscriptionDraft('orders');
    expect(fieldsToMarkOnBlur(fresh, 'name')).toEqual([]);
    expect(fieldsToMarkOnBlur(emptySubscriptionDraft(null), 'topicId')).toEqual([]);
  });

  test('marks a changed field that has an error', () => {
    expect(fieldsToMarkOnBlur(named({ name: 'ab' }), 'name')).toEqual(['name']);
    expect(fieldsToMarkOnBlur(named({ ackDeadlineSeconds: '' }), 'ackDeadlineSeconds')).toEqual([
      'ackDeadlineSeconds',
    ]);
    expect(fieldsToMarkOnBlur(named(), 'name')).toEqual([]);
  });

  test('leaving the minimum backoff marks the maximum, where the common error sits', () => {
    const reversed = named({ retryMinSeconds: '60', retryMaxSeconds: '5' });
    expect(fieldsToMarkOnBlur(reversed, 'retryMinSeconds')).toEqual(['retryMaxSeconds']);
  });
});
