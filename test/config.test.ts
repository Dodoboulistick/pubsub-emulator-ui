import { describe, expect, test } from 'vitest';
import { ConfigError, loadConfig } from '../server/config.ts';

const load = (argv: string[] = [], env: NodeJS.ProcessEnv = {}) => loadConfig(argv, env);

describe('defaults and precedence', () => {
  test('no args and empty env give the documented defaults', () => {
    expect(load()).toMatchObject({
      emulatorHost: 'localhost:8085',
      projectId: 'local-project',
      port: 4780,
      maxMessages: 1000,
      maxBytes: 16 * 1024 * 1024,
    });
  });

  test('--emulator-host beats PUBSUB_EMULATOR_HOST', () => {
    const c = load(['--emulator-host', '127.0.0.1:9000'], { PUBSUB_EMULATOR_HOST: 'localhost:9100' });
    expect(c.emulatorHost).toBe('127.0.0.1:9000');
    expect(load([], { PUBSUB_EMULATOR_HOST: 'localhost:9100' }).emulatorHost).toBe('localhost:9100');
  });

  test('project: flag, then PUBSUB_PROJECT_ID, then GOOGLE_CLOUD_PROJECT, then GCLOUD_PROJECT', () => {
    const env = {
      PUBSUB_PROJECT_ID: 'a',
      GOOGLE_CLOUD_PROJECT: 'b',
      GCLOUD_PROJECT: 'c',
    };
    expect(load(['--project', 'flag'], env).projectId).toBe('flag');
    expect(load([], env).projectId).toBe('a');
    expect(load([], { GOOGLE_CLOUD_PROJECT: 'b', GCLOUD_PROJECT: 'c' }).projectId).toBe('b');
    expect(load([], { GCLOUD_PROJECT: 'c' }).projectId).toBe('c');
  });

  test('--port beats PUBSUB_UI_PORT, and the generic PORT is ignored', () => {
    expect(load(['--port', '5000'], { PUBSUB_UI_PORT: '6000' }).port).toBe(5000);
    expect(load([], { PUBSUB_UI_PORT: '6000' }).port).toBe(6000);
    expect(load([], { PORT: '3000' }).port).toBe(4780);
  });

  test('an empty env value counts as unset', () => {
    const c = load([], { PUBSUB_EMULATOR_HOST: '', PUBSUB_PROJECT_ID: '', PUBSUB_UI_PORT: '' });
    expect(c).toMatchObject({ emulatorHost: 'localhost:8085', projectId: 'local-project', port: 4780 });
  });

  test('UI port 0 stays valid', () => {
    expect(load(['--port', '0']).port).toBe(0);
  });

  test('caps can be set by flag', () => {
    expect(load(['--max-messages', '50', '--max-bytes', '1024'])).toMatchObject({
      maxMessages: 50,
      maxBytes: 1024,
    });
  });
});

describe('loopback guard', () => {
  test.each([
    ['localhost', 'localhost:8085'],
    ['localhost:9000', 'localhost:9000'],
    ['LOCALHOST:9000', 'localhost:9000'],
    ['127.0.0.1', '127.0.0.1:8085'],
    ['127.0.0.1:8085', '127.0.0.1:8085'],
    ['127.1.2.3:1234', '127.1.2.3:1234'],
    ['http://localhost:8085', 'localhost:8085'],
    ['http://127.0.0.1', '127.0.0.1:8085'],
    ['http://localhost:8085/', 'localhost:8085'],
    ['[::1]', 'localhost:8085'],
    ['[::1]:8085', 'localhost:8085'],
    ['[::1]:9000', 'localhost:9000'],
  ])('accepts %s as %s', (input, expected) => {
    expect(load(['--emulator-host', input]).emulatorHost).toBe(expected);
  });

  test.each([
    '10.0.0.5:8085',
    'pubsub.googleapis.com',
    'pubsub.googleapis.com:443',
    'localhost.evil.example:8085',
    'evil.example/localhost',
    'localhost@evil.example:8085',
    '0.0.0.0:8085',
    'https://localhost:8085',
    'https://pubsub.googleapis.com',
    'ftp://localhost:8085',
    '127.0.0.1.evil.example:8085',
    '128.0.0.1:8085',
    '127.0.0.256:8085',
    '::1:8085',
    'localhost:0',
    'localhost:65536',
    'localhost:abc',
    'localhost:',
  ])('refuses %j', (input) => {
    expect(() => load(['--emulator-host', input])).toThrow(ConfigError);
  });

  test('the same guard applies to PUBSUB_EMULATOR_HOST', () => {
    expect(() => load([], { PUBSUB_EMULATOR_HOST: '10.0.0.5:8085' })).toThrow(ConfigError);
  });

  test('the error names the refused host and says only a local emulator is supported', () => {
    expect(() => load(['--emulator-host', 'pubsub.googleapis.com:443'])).toThrow(
      /pubsub\.googleapis\.com.*only a local emulator is supported/s,
    );
  });
});

describe('other validation', () => {
  test.each(['-1', '65536', 'abc', '1.5', '80x'])('refuses UI port %s', (p) => {
    expect(() => load(['--port', p])).toThrow(ConfigError);
    expect(() => load([], { PUBSUB_UI_PORT: p })).toThrow(ConfigError);
  });

  test.each([
    ['--max-messages', '0'],
    ['--max-messages', '-5'],
    ['--max-messages', 'many'],
    ['--max-bytes', '0'],
    ['--max-bytes', '-1'],
    ['--max-bytes', '1.5'],
  ])('refuses %s %s', (flag, value) => {
    expect(() => load([flag, value])).toThrow(ConfigError);
  });

  test('refuses unknown flags and positional arguments', () => {
    expect(() => load(['--allow-remote'])).toThrow(ConfigError);
    expect(() => load(['--unknown', 'x'])).toThrow(ConfigError);
    expect(() => load(['stray'])).toThrow(ConfigError);
  });

  test('reports which source supplied the project ID', () => {
    expect(load(['--project', 'x']).projectIdSource).toBe('--project');
    expect(load([], { PUBSUB_PROJECT_ID: 'x' }).projectIdSource).toBe('PUBSUB_PROJECT_ID');
    expect(load([], { GOOGLE_CLOUD_PROJECT: 'x' }).projectIdSource).toBe('GOOGLE_CLOUD_PROJECT');
    expect(load([], { GCLOUD_PROJECT: 'x' }).projectIdSource).toBe('GCLOUD_PROJECT');
    expect(load().projectIdSource).toBe('default');
  });
});
