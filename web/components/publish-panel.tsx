import { BracesIcon, PlusIcon, SendIcon, XIcon } from 'lucide-react';
import { type Ref, useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import { FanOutLine } from '@/components/fan-out';
import { RequestError } from '@/components/request-error';
import { PanelContent, SidePanel } from '@/components/side-panel';
import { TopicPicker } from '@/components/topic-picker';
import { Button } from '@/components/ui/button';
import { Field, FieldDescription, FieldError, FieldLabel, FieldTitle } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { Spinner } from '@/components/ui/spinner';
import { Textarea } from '@/components/ui/textarea';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import { failureText, publishMessage, UNREACHABLE } from '@/lib/api';
import { shortId } from '@/lib/format';
import {
  type AttributeRow,
  type DraftErrors,
  errorField,
  type PublishDraft,
  payloadStatus,
  switchMode,
  textModeAllowed,
  toPublishRequest,
  validateDraft,
  visibleErrors,
} from '@/lib/publish-draft';
import { closePanel, markReplayed, type Panel, resetDraft, updateDraft, useUi } from '@/lib/ui-store';
import { cn } from '@/lib/utils';
import type { SubscriptionDto } from '../../shared/types.ts';
import { formatJson } from '../feed/payload.ts';
import { type LiveState, useLive } from '../live.ts';

const LABEL = 'text-xs font-semibold';
const MONO_INPUT = 'font-mono text-xs md:text-xs';

/** The panel is mounted once, so fixed ids are unique. */
const ID = {
  topic: 'publish-topic',
  topicError: 'publish-topic-error',
  payload: 'publish-payload',
  payloadStatus: 'publish-payload-status',
  orderingKey: 'publish-ordering-key',
  orderingKeyHelp: 'publish-ordering-key-help',
  key: (rowId: number) => `publish-key-${rowId}`,
  rowError: (rowId: number) => `publish-attribute-error-${rowId}`,
};

/** Why nothing can be sent right now, or null. */
export function blockedReason({ reachable, status }: Pick<LiveState, 'reachable' | 'status'>): string | null {
  if (!reachable) return UNREACHABLE;
  if (status?.state !== 'waiting') return null;
  return `Waiting for emulator at ${status.emulatorHost}. Start it and try again; your values are kept.`;
}

export type PublishFormViewProps = {
  draft: PublishDraft;
  topics: readonly string[];
  subscriptions: readonly SubscriptionDto[];
  /** The reason the button is disabled, shown next to it; see blockedReason. */
  blocked: string | null;
  /** Only the errors that are due to show. */
  errors: DraftErrors;
  failure: string | null;
  /** The last success, repeated for screen readers: an open modal panel hides the toaster from them. */
  announcement: string;
  pending: boolean;
  onChange: (patch: Partial<PublishDraft>) => void;
  /** A field lost focus; see errorField for the names. */
  onBlur: (field: string) => void;
  onSubmit: () => void;
  pickerRef?: Ref<HTMLInputElement>;
  textareaRef?: Ref<HTMLTextAreaElement>;
  /** Why the form is in Base64, shown under the mode toggle while it is. */
  base64Notice?: string;
  /** Leave the picker empty for a topic that is not listed, instead of naming it. */
  hideGoneTopic?: boolean;
};

type PayloadFieldProps = Pick<
  PublishFormViewProps,
  'draft' | 'onChange' | 'onBlur' | 'textareaRef' | 'base64Notice'
> & { error: string | undefined };

function PayloadField({ draft, error, onChange, onBlur, textareaRef, base64Notice }: PayloadFieldProps) {
  const status = payloadStatus(draft);
  // Base64 that does not decode is an error as soon as it is typed.
  const invalid = error ?? (status?.tone === 'error' ? status.text : undefined);
  const line = invalid ?? status?.text;
  const textAllowed = textModeAllowed(draft);
  // One line under the toggle: the notice says the same as the reason Text is off, and more.
  let toggleNote = draft.mode === 'base64' ? base64Notice : undefined;
  if (toggleNote === undefined && !textAllowed && status?.tone !== 'error') {
    toggleNote = 'These bytes cannot be edited as text without changing them.';
  }
  return (
    <Field>
      <div className="flex items-center gap-2">
        <FieldLabel htmlFor={ID.payload} className={cn(LABEL, 'mr-auto')}>
          Payload
        </FieldLabel>
        {draft.mode === 'text' && (
          <Button
            variant="ghost"
            disabled={status?.text !== 'Valid JSON'}
            onClick={() => onChange({ payload: formatJson(draft.payload) })}
          >
            <BracesIcon aria-hidden="true" />
            Format JSON
          </Button>
        )}
        <ToggleGroup
          value={[draft.mode]}
          onValueChange={(next) => {
            const mode = next[0] as PublishDraft['mode'] | undefined;
            if (mode) onChange(switchMode(draft, mode));
          }}
          variant="outline"
          spacing={0}
          aria-label="Payload mode"
        >
          <ToggleGroupItem value="text" disabled={!textAllowed}>
            Text
          </ToggleGroupItem>
          <ToggleGroupItem value="base64">Base64</ToggleGroupItem>
        </ToggleGroup>
      </div>
      {toggleNote !== undefined && <FieldDescription className="text-xs">{toggleNote}</FieldDescription>}
      <Textarea
        id={ID.payload}
        ref={textareaRef}
        value={draft.payload}
        onChange={(e) => onChange({ payload: e.target.value })}
        onBlur={() => onBlur(errorField.payload)}
        aria-invalid={invalid !== undefined || undefined}
        aria-describedby={line === undefined ? undefined : ID.payloadStatus}
        spellCheck={false}
        autoCorrect="off"
        autoCapitalize="off"
        autoComplete="off"
        className={cn('max-h-[40vh] min-h-40', MONO_INPUT)}
      />
      {line !== undefined && (
        <p
          id={ID.payloadStatus}
          className={cn(
            'text-xs [overflow-wrap:anywhere]',
            invalid
              ? 'text-destructive'
              : status?.tone === 'warning'
                ? 'text-warning'
                : 'text-muted-foreground',
          )}
        >
          {line}
        </p>
      )}
    </Field>
  );
}

type AttributesFieldProps = Pick<PublishFormViewProps, 'draft' | 'onChange' | 'onBlur'> & {
  errors: Record<number, string> | undefined;
};

function AttributesField({ draft, errors, onChange, onBlur }: AttributesFieldProps) {
  const rows = draft.attributes;
  // The row whose key takes focus once it is on the page.
  const added = useRef<number | null>(null);
  const addButton = useRef<HTMLButtonElement>(null);

  const edit = (id: number, patch: Partial<AttributeRow>) =>
    onChange({ attributes: rows.map((row) => (row.id === id ? { ...row, ...patch } : row)) });
  const add = () => {
    const id = Math.max(0, ...rows.map((row) => row.id)) + 1;
    added.current = id;
    onChange({ attributes: [...rows, { id, key: '', value: '' }] });
  };
  const remove = (id: number) => {
    onChange({ attributes: rows.filter((row) => row.id !== id) });
    addButton.current?.focus();
  };

  return (
    <Field>
      <FieldTitle className={LABEL}>Attributes</FieldTitle>
      {rows.map((row, index) => {
        const error = errors?.[row.id];
        return (
          // The row is checked when focus leaves it, not between its key and its value.
          // biome-ignore lint/a11y/noStaticElementInteractions: it only watches the focus of its inputs
          <div
            key={row.id}
            className="flex flex-col gap-2"
            onBlur={(e) => {
              if (!e.currentTarget.contains(e.relatedTarget)) onBlur(errorField.attribute(row.id));
            }}
          >
            <div className="flex gap-2">
              <Input
                id={ID.key(row.id)}
                ref={(element) => {
                  if (element && added.current === row.id) {
                    added.current = null;
                    element.focus();
                  }
                }}
                value={row.key}
                onChange={(e) => edit(row.id, { key: e.target.value })}
                aria-label="Attribute key"
                aria-invalid={error !== undefined || undefined}
                aria-describedby={error === undefined ? undefined : ID.rowError(row.id)}
                placeholder="Key"
                autoComplete="off"
                autoCapitalize="off"
                spellCheck={false}
                className={MONO_INPUT}
              />
              <Input
                value={row.value}
                onChange={(e) => edit(row.id, { value: e.target.value })}
                aria-label="Attribute value"
                placeholder="Value"
                autoComplete="off"
                autoCapitalize="off"
                spellCheck={false}
                className={MONO_INPUT}
              />
              <Button
                variant="ghost"
                size="icon"
                aria-label={`Remove attribute ${row.key || index + 1}`}
                onClick={() => remove(row.id)}
              >
                <XIcon aria-hidden="true" />
              </Button>
            </div>
            {error !== undefined && (
              <FieldError id={ID.rowError(row.id)} className="text-xs">
                {error}
              </FieldError>
            )}
          </div>
        );
      })}
      <div>
        <Button ref={addButton} variant="ghost" onClick={add}>
          <PlusIcon aria-hidden="true" />
          Add attribute
        </Button>
      </div>
    </Field>
  );
}

/** The publish form under the panel's header, from props only. */
export function PublishFormView({
  draft,
  topics,
  subscriptions,
  blocked,
  errors,
  failure,
  announcement,
  pending,
  onChange,
  onBlur,
  onSubmit,
  pickerRef,
  textareaRef,
  base64Notice,
  hideGoneTopic,
}: PublishFormViewProps) {
  // A topic that is gone is as good as none picked: nothing can be said about who receives it.
  const listed = draft.topicId !== null && topics.includes(draft.topicId) ? draft.topicId : null;
  return (
    <PanelContent
      error={failure && <RequestError>{failure}</RequestError>}
      footer={
        <>
          <div className="mr-auto flex min-w-0 flex-col gap-1">
            <FanOutLine topicId={listed} subscriptions={subscriptions} />
            {blocked !== null && <p className="text-xs text-warning [overflow-wrap:anywhere]">{blocked}</p>}
          </div>
          <Button className="shrink-0" onClick={onSubmit} disabled={pending || blocked !== null}>
            {pending ? <Spinner aria-hidden="true" role="presentation" /> : <SendIcon aria-hidden="true" />}
            {pending ? 'Publishing\u2026' : 'Publish message'}
          </Button>
        </>
      }
    >
      <Field>
        <FieldLabel htmlFor={ID.topic} className={LABEL}>
          Topic
        </FieldLabel>
        <TopicPicker
          id={ID.topic}
          inputRef={pickerRef}
          topics={topics}
          value={hideGoneTopic ? listed : draft.topicId}
          onChange={(topicId) => onChange({ topicId })}
          onBlur={() => onBlur(errorField.topic)}
          invalid={errors.topic !== undefined}
          describedBy={errors.topic === undefined ? undefined : ID.topicError}
        />
        {errors.topic !== undefined && (
          <FieldError id={ID.topicError} className="text-xs [overflow-wrap:anywhere]">
            {errors.topic}
          </FieldError>
        )}
      </Field>
      <PayloadField
        draft={draft}
        error={errors.payload}
        onChange={onChange}
        onBlur={onBlur}
        textareaRef={textareaRef}
        base64Notice={base64Notice}
      />
      <AttributesField draft={draft} errors={errors.attributes} onChange={onChange} onBlur={onBlur} />
      <Field>
        <FieldLabel htmlFor={ID.orderingKey} className={LABEL}>
          Ordering key
        </FieldLabel>
        <Input
          id={ID.orderingKey}
          value={draft.orderingKey}
          onChange={(e) => onChange({ orderingKey: e.target.value })}
          aria-describedby={ID.orderingKeyHelp}
          autoComplete="off"
          autoCapitalize="off"
          spellCheck={false}
          className={MONO_INPUT}
        />
        <FieldDescription id={ID.orderingKeyHelp} className="text-xs">
          Leave empty for an unordered message.
        </FieldDescription>
      </Field>
      <p role="status" className="sr-only">
        {announcement}
      </p>
    </PanelContent>
  );
}

/**
 * The publish panel on the right, for a new message and for edit and republish. Mounted once; the draft
 * of a new message stays while it is closed.
 */
export function PublishPanel() {
  const panel = useUi((s) => s.panel);
  const shared = useUi((s) => s.draft);
  // The other panels are not this one's to show.
  const mine = panel?.kind === 'publish' || panel?.kind === 'republish' ? panel : null;
  // What was shown last, so that the panel does not change its content while it slides away.
  const last = useRef<Extract<Panel, { kind: 'publish' | 'republish' }>>({ kind: 'publish' });
  if (mine) last.current = mine;
  const open = mine !== null;
  const republish = last.current.kind === 'republish' ? last.current : null;
  const draft = republish ? republish.draft : shared;
  const source = republish?.source;
  const topics = useLive((s) => s.topics);
  const subscriptions = useLive((s) => s.subscriptions);
  const blocked = useLive(blockedReason);
  /** The fields that are due to show their error. */
  const [shown, setShown] = useState<ReadonlySet<string>>(new Set());
  const [failure, setFailure] = useState<string | null>(null);
  const [announcement, setAnnouncement] = useState('');
  const [pending, setPending] = useState(false);
  // Set before React re-renders, so a second press in the same tick sends nothing.
  const inFlight = useRef(false);
  const picker = useRef<HTMLInputElement>(null);
  const textarea = useRef<HTMLTextAreaElement>(null);

  const topicIds = topics.map((t) => t.id);
  const errors = validateDraft(draft, topicIds);
  // The topic of the message can be gone before the form is even seen: say so from the start.
  const gone = republish !== null && draft.topicId !== null && !topicIds.includes(draft.topicId);

  // A panel that is opened again starts without errors: an old failure may be about another topic.
  useEffect(() => {
    if (!open) return;
    setShown(new Set());
    setFailure(null);
    setAnnouncement('');
  }, [open]);

  // A failure belongs to the form it happened in.
  // biome-ignore lint/correctness/useExhaustiveDependencies: reset when another form is shown
  useEffect(() => setFailure(null), [source]);

  const show = (...fields: string[]) => setShown((before) => new Set([...before, ...fields]));

  const onBlur = (field: string) => {
    // An empty payload is judged on submit only: an attribute may still be on its way.
    if (field === errorField.payload && draft.payload === '') return;
    // Only a field that has an error now is marked; from then on it is checked on every change.
    if (Object.keys(visibleErrors(errors, new Set([field]))).length > 0) show(field);
  };

  const submit = async () => {
    // Cmd/Ctrl+Enter gets here too, so the disabled button's reasons are checked again.
    if (inFlight.current || blocked !== null) return;
    setFailure(null);
    const rows = draft.attributes.filter((row) => errors.attributes?.[row.id] !== undefined);
    const [first] = [
      ...(errors.topic ? [{ field: errorField.topic, id: ID.topic }] : []),
      ...(errors.payload ? [{ field: errorField.payload, id: ID.payload }] : []),
      ...rows.map((row) => ({ field: errorField.attribute(row.id), id: ID.key(row.id) })),
    ];
    if (first) {
      show(errorField.topic, errorField.payload, ...rows.map((row) => errorField.attribute(row.id)));
      document.getElementById(first.id)?.focus();
      return;
    }
    const { topicId } = draft;
    if (topicId === null) return;
    inFlight.current = true;
    setPending(true);
    setAnnouncement('');
    const result = await publishMessage(topicId, toPublishRequest(draft));
    inFlight.current = false;
    setPending(false);
    // The panel may show another form by now, and the reply is about the one that was sent.
    const now = useUi.getState().panel;
    // No source means a new message, which only the publish panel shows: not a closed or create panel.
    const stillShown = source ? now?.kind === 'republish' && now.source === source : now?.kind === 'publish';
    const notify = (text: string) =>
      toast(<span className="min-w-0 [overflow-wrap:anywhere]">{text}</span>, { position: 'bottom-left' });
    if (!result.ok) {
      const text = failureText(result.failure, `Could not publish to ${topicId}.`);
      if (stillShown) setFailure(text);
      else notify(text);
      return;
    }
    // Only a copy of a message is marked, never a new one.
    if (source) markReplayed(result.value.topicId, result.value.messageId);
    const text = `Published ${result.value.messageId} to ${topicId}`;
    if (stillShown) setAnnouncement(text);
    notify(text);
  };

  return (
    <SidePanel
      open={open}
      title={republish ? 'Edit and republish' : 'Publish message'}
      subtitle={republish && `From message ${shortId(republish.source.messageId)}`}
      headerAction={
        // Reset form empties the shared draft, which this form is not.
        !republish && (
          <Button
            variant="ghost"
            onClick={() => {
              resetDraft();
              setShown(new Set());
              setFailure(null);
              setAnnouncement('');
            }}
          >
            Reset form
          </Button>
        )
      }
      initialFocus={() => (draft.topicId === null || gone ? picker.current : textarea.current)}
      onSubmit={submit}
      onClose={closePanel}
    >
      <PublishFormView
        draft={draft}
        topics={topicIds}
        subscriptions={subscriptions}
        blocked={blocked}
        errors={visibleErrors(errors, gone ? new Set([...shown, errorField.topic]) : shown)}
        failure={failure}
        announcement={announcement}
        pending={pending}
        onChange={(patch) => {
          updateDraft(patch);
          setFailure(null);
        }}
        onBlur={onBlur}
        onSubmit={submit}
        pickerRef={picker}
        textareaRef={textarea}
        base64Notice={republish?.startedInBase64 ? 'Opened in Base64 to keep the exact bytes.' : undefined}
        hideGoneTopic={republish !== null}
      />
    </SidePanel>
  );
}
