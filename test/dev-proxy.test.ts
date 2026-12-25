import { expect, test } from 'vitest';
import config from '../vite.config.ts';

test('the dev proxy keeps the Host header, so the origin guard accepts writes', () => {
  expect(config.server?.proxy?.['/api']).toMatchObject({ changeOrigin: false });
});
