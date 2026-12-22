import { CircleAlertIcon, TriangleAlertIcon } from 'lucide-react';
import { toast } from 'sonner';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Spinner } from '@/components/ui/spinner';
import { cn } from '@/lib/utils';
import type { ConnectionStatus } from '../../shared/types.ts';
import { type LiveState, useLive } from '../live.ts';

/** What the pill and the banner need: whether the UI server answers, and what the emulator status says. */
export type ConnectionInput = { reachable: boolean; status: ConnectionStatus | null };

export type ConnectionView = {
  label: string;
  tone: 'success' | 'warning' | 'destructive' | 'muted';
  /** The UI server is gone and the browser is trying again. */
  retrying: boolean;
};

export function connectionView({ reachable, status }: ConnectionInput): ConnectionView {
  if (!reachable) return { label: 'UI server unreachable', tone: 'destructive', retrying: true };
  if (!status) return { label: 'Connecting', tone: 'muted', retrying: false };
  if (status.state === 'waiting') return { label: 'Waiting for emulator', tone: 'warning', retrying: false };
  return { label: 'Connected', tone: 'success', retrying: false };
}

const DOT: Record<ConnectionView['tone'], string> = {
  success: 'bg-success',
  warning: 'bg-warning',
  destructive: 'bg-destructive',
  muted: 'bg-muted-foreground',
};

export function StatusPill(input: ConnectionInput) {
  const view = connectionView(input);
  return (
    <div
      role="status"
      aria-live="polite"
      className="inline-flex h-6 items-center gap-2 rounded-full border px-2 text-xs font-semibold"
    >
      {view.retrying ? (
        <Spinner className="size-3" aria-hidden="true" role="presentation" />
      ) : (
        <span className={cn('size-2 rounded-full', DOT[view.tone])} aria-hidden="true" />
      )}
      {view.label}
    </div>
  );
}

/** Under the header, in the two error states only. It pushes content down and never hides data. */
export function ConnectionBanner({ reachable, status }: ConnectionInput) {
  if (!reachable) {
    return (
      <Alert variant="destructive" className="rounded-none border-x-0 border-t-0 bg-background">
        <CircleAlertIcon aria-hidden="true" />
        <AlertDescription>
          Lost connection to the UI server. Retrying automatically. If it keeps failing, check that npm start
          is still running.
        </AlertDescription>
      </Alert>
    );
  }
  if (status?.state === 'waiting') {
    return (
      <Alert className="rounded-none border-x-0 border-t-0 bg-background text-warning">
        <TriangleAlertIcon aria-hidden="true" />
        <AlertDescription className="text-warning">
          Waiting for emulator at {status.emulatorHost}. The last topics and messages stay visible. Start the
          emulator and this page reconnects by itself.
        </AlertDescription>
      </Alert>
    );
  }
  return null;
}

/** The slice of live state that decides whether a recovery toast is due. */
export type ConnectionTrack = {
  reachable: boolean;
  state: ConnectionStatus['state'] | null;
  startedAt: string | null;
  /** The emulator was connected at some point under this same server process. */
  hadConnection: boolean;
};

/**
 * The toast owed for a change from `prev` to `next`, or null. A UI server recovery wins: a restarted
 * server starts out waiting, and its own first connection to the emulator is not a recovery.
 */
export function recoveryToast(prev: ConnectionTrack | null, next: ConnectionTrack): string | null {
  if (!prev) return null;
  if (!prev.reachable && next.reachable) {
    // Nothing to announce if the page never had a working server before.
    return prev.state === null && prev.startedAt === null ? null : 'Reconnected to the UI server';
  }
  if (
    prev.reachable &&
    next.reachable &&
    prev.startedAt === next.startedAt &&
    prev.hadConnection &&
    prev.state === 'waiting' &&
    next.state === 'connected'
  ) {
    return 'Reconnected to the emulator';
  }
  return null;
}

/** Shows a toast when the connection comes back. Call once; returns the unsubscribe function. */
export function watchRecovery(): () => void {
  let prev: ConnectionTrack | null = null;
  const track = (s: LiveState): ConnectionTrack => ({
    reachable: s.reachable,
    state: s.status?.state ?? null,
    startedAt: s.startedAt,
    hadConnection: s.status?.state === 'connected' || (prev?.startedAt === s.startedAt && prev.hadConnection),
  });
  return useLive.subscribe((state) => {
    const next = track(state);
    const message = recoveryToast(prev, next);
    if (message) toast(message, { duration: 4000 });
    prev = next;
  });
}
