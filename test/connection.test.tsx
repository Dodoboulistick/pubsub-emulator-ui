import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, test } from 'vitest';
import type { ConnectionStatus } from '../shared/types.ts';
import {
  ConnectionBanner,
  type ConnectionTrack,
  connectionView,
  recoveryToast,
  StatusPill,
} from '../web/components/connection.tsx';

const status = (state: ConnectionStatus['state']): ConnectionStatus => ({
  state,
  emulatorHost: 'localhost:8085',
  projectId: 'p',
});

describe('connectionView', () => {
  test('names each state', () => {
    expect(connectionView({ reachable: false, status: status('connected') }).label).toBe(
      'UI server unreachable',
    );
    expect(connectionView({ reachable: true, status: null }).label).toBe('Connecting');
    expect(connectionView({ reachable: true, status: status('waiting') }).label).toBe('Waiting for emulator');
    expect(connectionView({ reachable: true, status: status('connected') }).label).toBe('Connected');
  });

  test('only an unreachable UI server shows the spinner', () => {
    expect(connectionView({ reachable: false, status: null }).retrying).toBe(true);
    expect(connectionView({ reachable: true, status: status('waiting') }).retrying).toBe(false);
  });
});

const track = (over: Partial<ConnectionTrack>): ConnectionTrack => ({
  reachable: true,
  state: 'connected',
  startedAt: 'a',
  hadConnection: true,
  ...over,
});

describe('recoveryToast', () => {
  test('waiting to connected reconnects the emulator', () => {
    expect(recoveryToast(track({ state: 'waiting' }), track({ state: 'connected' }))).toBe(
      'Reconnected to the emulator',
    );
  });

  test('unreachable to reachable reconnects the UI server', () => {
    expect(recoveryToast(track({ reachable: false }), track({}))).toBe('Reconnected to the UI server');
  });

  test('the first connection gives nothing, whether or not the emulator was waiting first', () => {
    expect(recoveryToast(null, track({ hadConnection: false }))).toBeNull();
    expect(
      recoveryToast(track({ state: 'waiting', hadConnection: false }), track({ hadConnection: false })),
    ).toBeNull();
    expect(
      recoveryToast(
        track({ reachable: false, state: null, startedAt: null, hadConnection: false }),
        track({}),
      ),
    ).toBeNull();
  });

  test('a UI server restart gives only the UI server toast, not both', () => {
    const down = track({ reachable: false });
    const backWaiting = track({ state: 'waiting', startedAt: 'b', hadConnection: false });
    expect(recoveryToast(down, backWaiting)).toBe('Reconnected to the UI server');
    expect(recoveryToast(backWaiting, track({ startedAt: 'b', hadConnection: false }))).toBeNull();
  });

  test('no change gives nothing', () => {
    expect(recoveryToast(track({}), track({}))).toBeNull();
  });
});

describe('banner and pill copy', () => {
  test('the emulator banner names the host and keeps the data promise', () => {
    const out = renderToStaticMarkup(<ConnectionBanner reachable status={status('waiting')} />);
    expect(out).toContain(
      'Waiting for emulator at localhost:8085. The last topics and messages stay visible. Start the emulator and this page reconnects by itself.',
    );
  });

  test('the UI server banner wins over the emulator one', () => {
    const out = renderToStaticMarkup(<ConnectionBanner reachable={false} status={status('waiting')} />);
    expect(out).toContain(
      'Lost connection to the UI server. Retrying automatically. If it keeps failing, check that npm start is still running.',
    );
    expect(out).not.toContain('Waiting for emulator');
  });

  test('no banner when connected or before the first snapshot', () => {
    expect(renderToStaticMarkup(<ConnectionBanner reachable status={status('connected')} />)).toBe('');
    expect(renderToStaticMarkup(<ConnectionBanner reachable status={null} />)).toBe('');
  });

  test('the pill is a polite status region and always carries text', () => {
    const out = renderToStaticMarkup(<StatusPill reachable status={status('connected')} />);
    expect(out).toContain('role="status"');
    expect(out).toContain('aria-live="polite"');
    expect(out).toContain('Connected');
  });
});
