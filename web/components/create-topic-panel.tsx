// The create-topic panel, and the parts the create-subscription panel shares with it.
import { PlusIcon } from 'lucide-react';
import { type Ref, useRef, useState } from 'react';
import { notify } from '@/components/notify';
import { blockedReason } from '@/components/publish-panel';
import { RequestError } from '@/components/request-error';
import { SidePanel } from '@/components/side-panel';
import { Button } from '@/components/ui/button';
import { Field, FieldDescription, FieldError, FieldLabel } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { Spinner } from '@/components/ui/spinner';
import { type ApiResult, commandFailureText, createTopic } from '@/lib/api';
import { closePanel, type Panel, useUi } from '@/lib/ui-store';
import { nameError } from '../../shared/rules.ts';
import type { CreatedDto } from '../../shared/types.ts';
import { useLive } from '../live.ts';

export const LABEL = 'text-xs font-semibold';
export const MONO_INPUT = 'font-mono text-xs md:text-xs';

type CreateRequest = {
  /** What is being created, as the toast says it. */
  thing: 'topic' | 'subscription';
  name: string;
  send: () => Promise<ApiResult<CreatedDto>>;
};

/**
 * What both create panels do around their fields. A request is sent once, and its reply goes to the form it
 * came from: when that form is no longer shown, to a toast. `opening` is the panel that is shown, or was
 * last; a new one starts without the failures of the one before.
 */
export function useCreateRequest(opening: Panel | null) {
  const [failure, setFailure] = useState<string | null>(null);
  /** The server's refusal of a name, which holds only while that name is in the field. */
  const [taken, setTaken] = useState<{ name: string; message: string } | null>(null);
  const [sending, setSending] = useState<Panel | null>(null);
  // Set before React re-renders, so a second press in the same tick sends nothing.
  const inFlight = useRef<Panel | null>(null);
  const [current, setCurrent] = useState(opening);
  if (current !== opening) {
    setCurrent(opening);
    setFailure(null);
    setTaken(null);
  }

  const submit = async ({ thing, name, send }: CreateRequest) => {
    const from = useUi.getState().panel;
    if (from === null || inFlight.current === from) return;
    inFlight.current = from;
    setSending(from);
    setFailure(null);
    setTaken(null);
    const result = await send();
    if (inFlight.current === from) inFlight.current = null;
    setSending((now) => (now === from ? null : now));
    const stillShown = useUi.getState().panel === from;
    if (result.ok) {
      if (stillShown) closePanel();
      notify(`Created ${thing} ${name}`);
      return;
    }
    const text = commandFailureText(result.failure, `Could not create ${name}.`);
    if (!stillShown) notify(text);
    else if (result.failure.status === 409) setTaken({ name, message: result.failure.message });
    else setFailure(text);
  };

  return {
    submit,
    failure,
    taken,
    pending: sending !== null && sending === opening,
    clearFailure: () => setFailure(null),
  };
}

export function NameField({
  id,
  value,
  error,
  help,
  onChange,
  onBlur,
  inputRef,
}: {
  id: string;
  value: string;
  error: string | null;
  help?: string;
  onChange: (name: string) => void;
  onBlur: () => void;
  inputRef?: Ref<HTMLInputElement>;
}) {
  const described = [help && `${id}-help`, error && `${id}-error`].filter(Boolean).join(' ');
  return (
    <Field>
      <FieldLabel htmlFor={id} className={LABEL}>
        Name
      </FieldLabel>
      <Input
        id={id}
        ref={inputRef}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        onBlur={onBlur}
        aria-invalid={error !== null || undefined}
        aria-describedby={described || undefined}
        autoComplete="off"
        autoCapitalize="off"
        spellCheck={false}
        className={MONO_INPUT}
      />
      {help && (
        <FieldDescription id={`${id}-help`} className="text-xs">
          {help}
        </FieldDescription>
      )}
      {error !== null && (
        <FieldError id={`${id}-error`} className="text-xs [overflow-wrap:anywhere]">
          {error}
        </FieldError>
      )}
    </Field>
  );
}

/** The footer of a create panel: why nothing can be sent, if so, and the button. */
export function CreateFooter({
  label,
  pending,
  blocked,
  onClick,
}: {
  label: string;
  pending: boolean;
  blocked: string | null;
  onClick: () => void;
}) {
  return (
    <>
      {blocked !== null && (
        <p className="mr-auto min-w-0 text-xs text-warning [overflow-wrap:anywhere]">{blocked}</p>
      )}
      {/* Focusable while disabled, so that focus does not fall to the page while the request is out. */}
      <Button
        className="shrink-0 data-disabled:pointer-events-none data-disabled:opacity-50"
        disabled={pending || blocked !== null}
        focusableWhenDisabled
        onClick={onClick}
      >
        {pending ? <Spinner aria-hidden="true" role="presentation" /> : <PlusIcon aria-hidden="true" />}
        {pending ? 'Creating\u2026' : label}
      </Button>
    </>
  );
}

const NAME_ID = 'create-topic-name';

/** Mounted once. What was typed is gone when the panel is closed. */
export function CreateTopicPanel() {
  const panel = useUi((s) => s.panel);
  const mine = panel?.kind === 'create-topic' ? panel : null;
  const blocked = useLive(blockedReason);
  const [name, setName] = useState('');
  /** Whether the name field is due to show its error. */
  const [checked, setChecked] = useState(false);
  // The last opening stays while the panel slides away, and with it what it shows.
  const [opening, setOpening] = useState(mine);
  if (mine !== null && mine !== opening) {
    setOpening(mine);
    setName('');
    setChecked(false);
  }
  const request = useCreateRequest(opening);
  const input = useRef<HTMLInputElement>(null);

  const invalid = nameError(name);
  const taken = request.taken?.name === name ? request.taken.message : null;

  const submit = () => {
    // Cmd/Ctrl+Enter gets here too, so the disabled button's reasons are checked again.
    if (blocked !== null) return;
    if (invalid !== null) {
      setChecked(true);
      input.current?.focus();
      return;
    }
    void request.submit({ thing: 'topic', name, send: () => createTopic(name) });
  };

  return (
    <SidePanel
      open={mine !== null}
      title="Create topic"
      initialFocus={input}
      onSubmit={submit}
      onClose={closePanel}
      error={request.failure && <RequestError>{request.failure}</RequestError>}
      footer={
        <CreateFooter label="Create topic" pending={request.pending} blocked={blocked} onClick={submit} />
      }
    >
      <NameField
        id={NAME_ID}
        inputRef={input}
        value={name}
        error={taken ?? (checked ? invalid : null)}
        help="3 to 255 characters, starting with a letter."
        onChange={(next) => {
          setName(next);
          request.clearFailure();
        }}
        onBlur={() => {
          if (invalid !== null) setChecked(true);
        }}
      />
    </SidePanel>
  );
}
