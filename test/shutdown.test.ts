import { type ChildProcess, spawn } from 'node:child_process';
import { PubSub } from '@google-cloud/pubsub';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { TAP_PREFIX } from '../server/gateway.ts';
import { startFakeEmulator } from './fake-emulator.ts';
import { openEvents, startTarget, type Target, waitFor } from './helpers.ts';

const ROOT = new URL('..', import.meta.url).pathname;

type Child = {
  proc: ChildProcess;
  url: string;
  exited: Promise<{ code: number | null; signal: NodeJS.Signals | null; at: number }>;
};

const children: ChildProcess[] = [];

async function startChild(target: Pick<Target, 'host' | 'projectId'>): Promise<Child> {
  const proc = spawn(
    process.execPath,
    ['server/index.ts', '--emulator-host', target.host, '--project', target.projectId, '--port', '0'],
    { cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'] },
  );
  children.push(proc);
  const exited = new Promise<{ code: number | null; signal: NodeJS.Signals | null; at: number }>(
    (resolve) => {
      proc.once('exit', (code, signal) => resolve({ code, signal, at: Date.now() }));
    },
  );
  let out = '';
  let err = '';
  proc.stderr?.on('data', (d) => {
    err += String(d);
  });
  const url = await new Promise<string>((resolve, reject) => {
    proc.stdout?.on('data', (d) => {
      out += String(d);
      const m = /Pub\/Sub UI (http:\/\/127\.0\.0\.1:\d+)/.exec(out);
      if (m?.[1]) resolve(m[1]);
    });
    proc.once('exit', () => reject(new Error(`child exited before listening: ${err || out}`)));
  });
  return { proc, url, exited };
}

async function subIdsOf(admin: PubSub): Promise<string[]> {
  const [subs] = await admin.getSubscriptions();
  return subs.map((s) => s.name.slice(s.name.lastIndexOf('/') + 1));
}

async function tapIdsOf(admin: PubSub): Promise<string[]> {
  return (await subIdsOf(admin)).filter((n) => n.startsWith(TAP_PREFIX));
}

const tapIds = (target: Pick<Target, 'admin'>) => tapIdsOf(target.admin);
const subIds = (target: Pick<Target, 'admin'>) => subIdsOf(target.admin);

async function until(probe: () => Promise<boolean>, ms: number, what: string): Promise<void> {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    if (await probe()) return;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error(`Timed out after ${ms} ms waiting for ${what}`);
}

let target: Target;

beforeEach(async () => {
  target = await startTarget();
  await target.admin.createTopic('orders');
  await target.admin.topic('orders').createSubscription('orders-worker');
});

afterEach(async () => {
  for (const p of children.splice(0)) {
    if (p.exitCode === null && p.signalCode === null) p.kill('SIGKILL');
  }
  await target.stop();
});

async function observed(child: Child): Promise<void> {
  await until(async () => (await tapIds(target)).includes(`${TAP_PREFIX}orders`), 5000, 'the tap to exist');
  // The stream must be open too, or there is nothing that needs closing.
  await new Promise((r) => setTimeout(r, 200));
  expect(child.proc.exitCode).toBeNull();
}

describe('signals', () => {
  for (const signal of ['SIGINT', 'SIGTERM'] as const) {
    test(`${signal} exits with code 0 within 3 s, removes every tap and keeps the user subscription`, async () => {
      const child = await startChild(target);
      await observed(child);

      const sentAt = Date.now();
      child.proc.kill(signal);
      const result = await child.exited;

      expect(result.code).toBe(0);
      expect(result.at - sentAt).toBeLessThan(3000);
      expect(await tapIds(target)).toEqual([]);
      expect(await subIds(target)).toContain('orders-worker');
    });
  }

  test.skipIf(Boolean(process.env.E2E_EMULATOR_HOST))(
    'a second SIGINT 50 ms after the first does not interrupt the cleanup',
    async () => {
      // Deletes take 400 ms here, so the cleanup is still running when the second signal arrives.
      const slow = await startFakeEmulator(0, { deleteDelayMs: 400 });
      const admin = new PubSub({ projectId: 'slow-project', apiEndpoint: slow.host });
      try {
        await admin.createTopic('orders');
        await admin.topic('orders').createSubscription('orders-worker');
        const child = await startChild({ host: slow.host, projectId: 'slow-project' });
        await until(async () => (await tapIdsOf(admin)).length === 1, 5000, 'the tap to exist');
        await new Promise((r) => setTimeout(r, 200));

        child.proc.kill('SIGINT');
        await new Promise((r) => setTimeout(r, 50));
        if (child.proc.exitCode === null) child.proc.kill('SIGINT');
        const result = await child.exited;

        expect(result.code).toBe(0);
        expect(result.signal).toBeNull();
        expect(await tapIdsOf(admin)).toEqual([]);
        expect(await subIdsOf(admin)).toContain('orders-worker');
      } finally {
        await admin.close();
        await slow.stop();
      }
    },
  );

  test.skipIf(Boolean(process.env.E2E_EMULATOR_HOST))(
    'SIGINT with the emulator already stopped still exits within 4 s',
    async () => {
      const child = await startChild(target);
      await observed(child);
      await target.stop();

      const sentAt = Date.now();
      child.proc.kill('SIGINT');
      const result = await child.exited;

      expect(result.code).toBe(0);
      expect(result.at - sentAt).toBeLessThan(4000);
    },
  );

  test('SIGINT with a browser stream open still exits within 4 s', async () => {
    const child = await startChild(target);
    await observed(child);
    const feed = await openEvents(`${child.url}/api/events`);
    await waitFor(() => feed.events.length > 0, 2000, 'the snapshot');

    const sentAt = Date.now();
    child.proc.kill('SIGINT');
    const result = await child.exited;
    feed.close();

    expect(result.code).toBe(0);
    expect(result.at - sentAt).toBeLessThan(4000);
  });
});

describe('crash', () => {
  test('after SIGKILL the taps remain and a new process sweeps them, sparing the user subscription', async () => {
    await target.admin.createTopic('doomed');
    const first = await startChild(target);
    await until(async () => (await tapIds(target)).length === 2, 5000, 'two taps');

    first.proc.kill('SIGKILL');
    await first.exited;
    expect((await tapIds(target)).sort()).toEqual([`${TAP_PREFIX}doomed`, `${TAP_PREFIX}orders`]);

    // The topic goes away while nothing is watching, leaving its tap behind.
    await target.admin.topic('doomed').delete();
    expect(await tapIds(target)).toContain(`${TAP_PREFIX}doomed`);

    const second = await startChild(target);
    await until(
      async () => {
        const taps = await tapIds(target);
        return taps.length === 1 && taps[0] === `${TAP_PREFIX}orders`;
      },
      5000,
      'the orphan tap to be swept',
    );
    expect(await subIds(target)).toContain('orders-worker');

    second.proc.kill('SIGINT');
    await second.exited;
    expect(await tapIds(target)).toEqual([]);
  });
});
