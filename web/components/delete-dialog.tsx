// The one confirmation before a delete: what goes, and what stops working.
import { Trash2Icon } from 'lucide-react';
import { useRef, useState } from 'react';
import { notify } from '@/components/notify';
import { blockedReason } from '@/components/publish-panel';
import { RequestError } from '@/components/request-error';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Button } from '@/components/ui/button';
import { Spinner } from '@/components/ui/spinner';
import { commandFailureText, deleteSubscription, deleteTopic } from '@/lib/api';
import type { SubscriptionDto } from '../../shared/types.ts';
import { useLive } from '../live.ts';

/** A button that stays focusable while disabled has no `disabled` attribute to style. */
const WAITING = 'data-disabled:pointer-events-none data-disabled:opacity-50';
/** Solid: the shipped destructive variant, a tint, is below AA in the light theme. */
const DESTRUCTIVE = 'bg-destructive text-background hover:bg-destructive hover:brightness-95';
const BODY = 'flex min-w-0 flex-col gap-2 [overflow-wrap:anywhere]';

export type DeleteTarget = {
  kind: 'topic' | 'subscription';
  id: string;
  /** The control that had focus when the dialog was asked for. */
  opener: HTMLElement | null;
};

export function deleteTarget(kind: DeleteTarget['kind'], id: string): DeleteTarget {
  return { kind, id, opener: document.activeElement as HTMLElement | null };
}

function NameList({ names }: { names: readonly string[] }) {
  return (
    <ul className="max-h-40 overflow-y-auto rounded-md bg-muted p-2 font-mono text-xs text-foreground">
      {names.map((name) => (
        <li key={name}>{name}</li>
      ))}
    </ul>
  );
}

/** `subscriptions` are the ones left without a topic, `deadLettering` the ones that lose it as dead-letter topic. */
export function DeleteTopicBody({
  subscriptions,
  deadLettering = [],
}: {
  subscriptions: readonly string[];
  deadLettering?: readonly string[];
}) {
  const count = subscriptions.length;
  return (
    <div className={BODY}>
      <p>
        {count === 0
          ? 'No subscriptions are attached to it.'
          : count === 1
            ? '1 subscription will be left on a deleted topic and stops receiving messages:'
            : `${count} subscriptions will be left on a deleted topic and stop receiving messages:`}
      </p>
      {count > 0 && <NameList names={subscriptions} />}
      {deadLettering.length > 0 && (
        <>
          <p>
            {deadLettering.length === 1
              ? '1 subscription uses it as its dead-letter topic and can no longer move failed messages there:'
              : `${deadLettering.length} subscriptions use it as their dead-letter topic and can no longer move failed messages there:`}
          </p>
          <NameList names={deadLettering} />
        </>
      )}
      <p>Apps that publish to this topic will get errors. Its messages are removed from this UI.</p>
    </div>
  );
}

/** `topicId` is null when the topic was already deleted. */
export function DeleteSubscriptionBody({ topicId }: { topicId: string | null }) {
  return (
    <div className={BODY}>
      {topicId === null ? (
        <p>Its topic was already deleted. An app consuming from it will get NOT_FOUND errors.</p>
      ) : (
        <p>
          An app consuming from it will get NOT_FOUND errors and stop receiving messages from {topicId}.
          Messages it has not acknowledged are discarded.
        </p>
      )}
    </div>
  );
}

type Shown = {
  target: DeleteTarget;
  subscriptions: string[];
  deadLettering: string[];
  topicId: string | null;
};

function describe(
  target: DeleteTarget,
  subscriptions: readonly SubscriptionDto[],
  before: Shown | null,
): Shown {
  if (target.kind === 'topic') {
    const names = (uses: (s: SubscriptionDto) => boolean) =>
      subscriptions
        .filter(uses)
        .map((s) => s.id)
        .sort();
    return {
      target,
      subscriptions: names((s) => s.topicId === target.id),
      deadLettering: names((s) => s.deadLetterTopic === target.id),
      topicId: null,
    };
  }
  const found = subscriptions.find((s) => s.id === target.id);
  // One that someone else deleted keeps what was last known of it.
  if (!found && before?.target === target) return before;
  return { target, subscriptions: [], deadLettering: [], topicId: found?.topicId ?? null };
}

/** Held by the page, so it stays when the row of the deleted item is gone. */
export function DeleteDialog({ target, onClose }: { target: DeleteTarget | null; onClose: () => void }) {
  const subscriptions = useLive((s) => s.subscriptions);
  const blocked = useLive(blockedReason);
  const [failure, setFailure] = useState<{ target: DeleteTarget; text: string } | null>(null);
  const [sending, setSending] = useState<DeleteTarget | null>(null);
  // Set before React re-renders, so a second press in the same tick sends nothing.
  const inFlight = useRef(false);
  const confirmed = useRef<DeleteTarget | null>(null);
  const deleted = useRef<DeleteTarget | null>(null);
  const keep = useRef<HTMLButtonElement>(null);
  // What is on screen. It follows the list until the user confirms: the list changes before the reply
  // arrives, and the names that were agreed to must stay. It also stays while the dialog closes.
  const shown = useRef<Shown | null>(null);
  if (target && confirmed.current !== target) {
    shown.current = describe(target, subscriptions, shown.current);
  }
  const now = shown.current;
  const pending = now !== null && sending === now.target;

  const confirm = async () => {
    if (!target || inFlight.current || blocked !== null) return;
    const { kind, id } = target;
    inFlight.current = true;
    confirmed.current = target;
    setSending(target);
    setFailure(null);
    const result = await (kind === 'topic' ? deleteTopic(id) : deleteSubscription(id));
    inFlight.current = false;
    setSending(null);
    if (!result.ok) {
      confirmed.current = null;
      setFailure({ target, text: commandFailureText(result.failure, `Could not delete ${id}.`) });
      return;
    }
    deleted.current = target;
    onClose();
    notify(`Deleted ${kind} ${id}`);
  };

  /** Back to the row's button; after a delete the row is gone, so to the page's create button. */
  const finalFocus = () => {
    const last = shown.current?.target;
    const opener = last?.opener;
    if (last !== deleted.current && opener?.isConnected && opener !== document.body) return opener;
    return document.querySelector<HTMLElement>('[data-focus-fallback]') ?? true;
  };

  return (
    <AlertDialog open={target !== null} onOpenChange={(next) => !next && !inFlight.current && onClose()}>
      {now && (
        <AlertDialogContent initialFocus={keep} finalFocus={finalFocus}>
          <AlertDialogHeader className="min-w-0">
            <AlertDialogTitle className="w-full min-w-0 text-sm font-semibold [overflow-wrap:anywhere]">
              Delete {now.target.kind} {now.target.id}?
            </AlertDialogTitle>
            {/* A div, not the default paragraph: the list of names is inside it. */}
            <AlertDialogDescription render={<div />} className="w-full min-w-0 text-left">
              {now.target.kind === 'topic' ? (
                <DeleteTopicBody subscriptions={now.subscriptions} deadLettering={now.deadLettering} />
              ) : (
                <DeleteSubscriptionBody topicId={now.topicId} />
              )}
            </AlertDialogDescription>
          </AlertDialogHeader>
          {blocked !== null && <p className="text-xs text-warning [overflow-wrap:anywhere]">{blocked}</p>}
          {failure?.target === now.target && <RequestError>{failure.text}</RequestError>}
          <AlertDialogFooter>
            {/* Focusable while disabled: focus that fell to the page would let Esc act behind the dialog. */}
            <Button
              ref={keep}
              variant="outline"
              className={WAITING}
              disabled={pending}
              focusableWhenDisabled
              onClick={onClose}
            >
              Keep {now.target.kind}
            </Button>
            <AlertDialogAction
              className={`${DESTRUCTIVE} ${WAITING}`}
              disabled={pending || blocked !== null}
              focusableWhenDisabled
              onClick={confirm}
            >
              {pending ? (
                <Spinner aria-hidden="true" role="presentation" />
              ) : (
                <Trash2Icon aria-hidden="true" />
              )}
              {pending ? 'Deleting\u2026' : `Delete ${now.target.kind}`}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      )}
    </AlertDialog>
  );
}
