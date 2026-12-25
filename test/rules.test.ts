import { describe, expect, test } from 'vitest';
import { TAP_PREFIX as GATEWAY_PREFIX } from '../server/gateway.ts';
import { endpointError, nameError, TAP_PREFIX, wholeNumberError } from '../shared/rules.ts';

describe('nameError', () => {
  test.each([
    ['', 'Enter a name.'],
    ['ab', 'Use 3 to 255 characters.'],
    ['a'.repeat(256), 'Use 3 to 255 characters.'],
    ['1-orders', 'Start with a letter.'],
    ['orders/eu', 'Use letters, numbers and - _ . ~ + % only.'],
    ['goog-orders', 'Names cannot start with "goog".'],
    [`${TAP_PREFIX}orders`, 'Names starting with "pubsub-ui-tap--" are reserved for this UI.'],
  ])('refuses %j', (name, reason) => {
    expect(nameError(name)).toBe(reason);
  });

  test.each(['abc', 'a'.repeat(255), 'my.topic~1+a%b', 'Under_score-9'])('accepts %j', (name) => {
    expect(nameError(name)).toBeNull();
  });

  test('the server and the forms use one tap prefix', () => {
    expect(GATEWAY_PREFIX).toBe(TAP_PREFIX);
  });
});

describe('wholeNumberError', () => {
  test.each(['', '9', '601', '10.5', '1e2', 'abc'])('refuses %j for 10 to 600', (text) => {
    expect(wholeNumberError(text, 10, 600)).toBe('Enter a whole number from 10 to 600.');
  });

  test.each(['10', '600'])('accepts %j', (text) => {
    expect(wholeNumberError(text, 10, 600)).toBeNull();
  });
});

describe('endpointError', () => {
  test.each(['', 'localhost:3000', 'ftp://x', 'http:', 'http://'])('refuses %j', (url) => {
    expect(endpointError(url)).toBe('Enter an http or https URL.');
  });

  test.each(['http://localhost:3000/pubsub', 'https://example.test'])('accepts %j', (url) => {
    expect(endpointError(url)).toBeNull();
  });
});
