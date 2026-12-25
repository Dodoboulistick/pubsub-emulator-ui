// What can be done with the message in the drawer. The replay dialog lives here, inside the drawer's
// tree, so it nests correctly when the drawer is a sheet.
import { RotateCcwIcon, SquarePenIcon } from 'lucide-react';
import { type ReactNode, type Ref, useEffect, useRef, useState } from 'react';
import { ReplayDialog } from '@/components/replay-dialog';
import { Button } from '@/components/ui/button';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { markReplayed, useUi } from '@/lib/ui-store';
import type { MessageDto } from '../../shared/types.ts';
import { useLive } from '../live.ts';
import type { DetailStatus } from './message-drawer.tsx';

export type ActionsInput = {
  topicId: string;
  /** False when the server kept only the preview. */
  retained: boolean;
  status: DetailStatus;
  topicListed: boolean;
  /** The UI server answers and the emulator is connected. */
  connected: boolean;
};

export type Actions = {
  replay: boolean;
  edit: boolean;
  /** Why something is off, or null when nothing is. */
  reason: string | null;
};

type Rule = { applies: boolean; replayOff?: true; editOff?: true; reason: string };

/** A button is on only when every matching rule allows it; the first matching rule gives the reason. */
export function messageActions(input: ActionsInput): Actions {
  const { topicId, retained, status, topicListed, connected } = input;
  const rules: Rule[] = [
    {
      applies: !retained,
      replayOff: true,
      editOff: true,
      reason: 'Only a preview was kept, so the original bytes cannot be sent again.',
    },
    {
      applies: status === 'gone',
      replayOff: true,
      editOff: true,
      reason: 'This message is no longer in memory.',
    },
    { applies: !topicListed, replayOff: true, reason: `${topicId} no longer exists on the emulator.` },
    { applies: !connected, replayOff: true, reason: 'Waiting for the connection.' },
    { applies: status === 'loading', editOff: true, reason: 'Loading the full payload.' },
    { applies: status === 'error', editOff: true, reason: 'Load the full payload to edit this message.' },
  ];
  const matching = rules.filter((rule) => rule.applies);
  return {
    replay: !matching.some((rule) => rule.replayOff),
    edit: !matching.some((rule) => rule.editOff),
    reason: matching[0]?.reason ?? null,
  };
}

/** A disabled button shows no tooltip, so the tooltip only ever names the key of an enabled one. */
function ActionButton({
  label,
  shortcut,
  icon,
  enabled,
  onClick,
  buttonRef,
}: {
  label: string;
  shortcut: string;
  icon: ReactNode;
  enabled: boolean;
  onClick: () => void;
  buttonRef?: Ref<HTMLButtonElement>;
}) {
  return (
    <Tooltip disabled={!enabled}>
      <TooltipTrigger
        render={<Button ref={buttonRef} variant="outline" disabled={!enabled} onClick={onClick} />}
      >
        {icon}
        {label}
      </TooltipTrigger>
      <TooltipContent>
        {label} ({shortcut})
      </TooltipContent>
    </Tooltip>
  );
}

/** The bar under the drawer's header, from props only. Without `onEdit` there is no edit button. */
export function MessageActionBar({
  replay,
  edit,
  reason,
  onReplay,
  onEdit,
  replayRef,
}: Actions & { onReplay: () => void; onEdit?: () => void; replayRef?: Ref<HTMLButtonElement> }) {
  return (
    <div className="shrink-0 border-b bg-card">
      <div className="flex h-12 items-center gap-2 px-4">
        <ActionButton
          label="Replay message"
          shortcut="r"
          icon={<RotateCcwIcon aria-hidden="true" />}
          enabled={replay}
          onClick={onReplay}
          buttonRef={replayRef}
        />
        {onEdit && (
          <ActionButton
            label="Edit and republish"
            shortcut="e"
            icon={<SquarePenIcon aria-hidden="true" />}
            enabled={edit}
            onClick={onEdit}
          />
        )}
      </div>
      {reason !== null && (
        <p className="px-4 pb-2 text-xs text-muted-foreground [overflow-wrap:anywhere]">{reason}</p>
      )}
    </div>
  );
}

/** Keys pressed here belong to the control, not to the drawer. The drawer itself may be a dialog. */
const TAKES_KEYS = 'input, textarea, select, [contenteditable], [role="listbox"], [role="menu"]';

/** A single letter, pressed once without a modifier: Cmd or Ctrl+R must still reload the page. */
function isShortcut(e: KeyboardEvent, letter: string): boolean {
  if (e.key !== letter || e.repeat || e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return false;
  return !(e.target instanceof Element && e.target.closest(TAKES_KEYS));
}

export function MessageActions({
  message,
  status,
  onEdit,
}: {
  message: MessageDto;
  status: DetailStatus;
  onEdit?: () => void;
}) {
  const topicListed = useLive((s) => s.topics.some((t) => t.id === message.topicId));
  const connected = useLive((s) => s.reachable && s.status?.state === 'connected');
  const actions = messageActions({
    topicId: message.topicId,
    retained: message.retained,
    status,
    topicListed,
    connected,
  });
  // The message the dialog was opened for, kept while it closes.
  const [target, setTarget] = useState<MessageDto | null>(null);
  const [open, setOpen] = useState(false);
  const replayButton = useRef<HTMLButtonElement>(null);

  const askToReplay = () => {
    setTarget(message);
    setOpen(true);
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (open || useUi.getState().panel !== null) return;
      if (actions.replay && isShortcut(e, 'r')) {
        e.preventDefault();
        askToReplay();
      } else if (onEdit && actions.edit && isShortcut(e, 'e')) {
        // The payload field takes focus next, and the letter must not be typed into it.
        e.preventDefault();
        onEdit();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  return (
    <>
      <MessageActionBar {...actions} onReplay={askToReplay} onEdit={onEdit} replayRef={replayButton} />
      {target && (
        <ReplayDialog
          message={target}
          open={open}
          onClose={() => setOpen(false)}
          returnFocus={replayButton}
          onReplayed={(reply) => markReplayed(reply.topicId, reply.messageId)}
        />
      )}
    </>
  );
}
