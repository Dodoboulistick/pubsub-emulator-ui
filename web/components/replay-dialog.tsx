// The one confirmation before a plain replay: what is sent, where to, and who receives it.
import { RotateCcwIcon } from 'lucide-react';
import { type RefObject, useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import { FanOutLine, fanOut } from '@/components/fan-out';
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
import { failureText, replayMessage } from '@/lib/api';
import { shortId } from '@/lib/format';
import type { MessageDto, PublishedDto, SubscriptionDto } from '../../shared/types.ts';
import { useLive } from '../live.ts';

/** A button that stays focusable while disabled has no `disabled` attribute to style. */
const WAITING = 'data-disabled:pointer-events-none data-disabled:opacity-50';

/** The dialog's text, from props only. */
export function ReplayDialogBody({
  messageId,
  topicId,
  subscriptions,
}: {
  messageId: string;
  topicId: string;
  subscriptions: readonly SubscriptionDto[];
}) {
  return (
    <div className="flex min-w-0 flex-col gap-2 [overflow-wrap:anywhere]">
      <p>
        Publish a copy of {shortId(messageId)} to {topicId} with the same payload, attributes and ordering
        key.
      </p>
      <FanOutLine topicId={topicId} subscriptions={subscriptions} />
      {fanOut(topicId, subscriptions).count > 0 && (
        <p>Every subscription on the topic receives it, not only the one you are debugging.</p>
      )}
    </div>
  );
}

export type ReplayDialogProps = {
  /** The message the dialog was opened for. It stays the same while the feed moves on. */
  message: MessageDto;
  open: boolean;
  onClose: () => void;
  /** Where focus goes when the dialog closes. */
  returnFocus: RefObject<HTMLButtonElement | null>;
  onReplayed?: (reply: PublishedDto) => void;
};

export function ReplayDialog({ message, open, onClose, returnFocus, onReplayed }: ReplayDialogProps) {
  const subscriptions = useLive((s) => s.subscriptions);
  const [failure, setFailure] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  // Set before React re-renders, so a second press in the same tick sends nothing.
  const inFlight = useRef(false);
  const confirm = useRef<HTMLButtonElement>(null);

  // A dialog that is opened again starts without the last failure.
  useEffect(() => {
    if (open) setFailure(null);
  }, [open]);

  const replay = async () => {
    if (inFlight.current) return;
    inFlight.current = true;
    setPending(true);
    setFailure(null);
    const result = await replayMessage(message.seq, message.messageId);
    inFlight.current = false;
    setPending(false);
    if (!result.ok) {
      setFailure(failureText(result.failure, 'Could not replay the message.'));
      return;
    }
    onReplayed?.(result.value);
    onClose();
    const text = `Replayed to ${result.value.topicId} as ${result.value.messageId}`;
    toast(<span className="min-w-0 [overflow-wrap:anywhere]">{text}</span>, { position: 'bottom-left' });
  };

  return (
    <AlertDialog open={open} onOpenChange={(next) => !next && !inFlight.current && onClose()}>
      <AlertDialogContent initialFocus={confirm} finalFocus={returnFocus}>
        <AlertDialogHeader className="min-w-0">
          <AlertDialogTitle className="text-sm font-semibold">Replay message</AlertDialogTitle>
          <AlertDialogDescription render={<div />} className="min-w-0 text-left">
            <ReplayDialogBody
              messageId={message.messageId}
              topicId={message.topicId}
              subscriptions={subscriptions}
            />
          </AlertDialogDescription>
        </AlertDialogHeader>
        {failure !== null && <RequestError>{failure}</RequestError>}
        <AlertDialogFooter>
          {/* Focusable while disabled: focus that fell to the page would let Esc act behind the dialog. */}
          <Button
            variant="outline"
            className={WAITING}
            disabled={pending}
            focusableWhenDisabled
            onClick={onClose}
          >
            Don&apos;t replay
          </Button>
          <AlertDialogAction
            ref={confirm}
            className={WAITING}
            disabled={pending}
            focusableWhenDisabled
            onClick={replay}
          >
            {pending ? (
              <Spinner aria-hidden="true" role="presentation" />
            ) : (
              <RotateCcwIcon aria-hidden="true" />
            )}
            {pending ? 'Replaying\u2026' : 'Replay message'}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
