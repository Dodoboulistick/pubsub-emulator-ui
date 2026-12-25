// The create-subscription panel: the everyday settings up front, the rest under Advanced.
import { ChevronRightIcon } from 'lucide-react';
import { type ComponentProps, type Ref, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import {
  CreateFooter,
  LABEL,
  MONO_INPUT,
  NameField,
  useCreateRequest,
} from '@/components/create-topic-panel';
import { blockedReason } from '@/components/publish-panel';
import { RequestError } from '@/components/request-error';
import { PanelContent, SidePanel } from '@/components/side-panel';
import { TopicPicker } from '@/components/topic-picker';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible';
import { Field, FieldError, FieldLabel, FieldTitle } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import { createSubscription } from '@/lib/api';
import {
  emptySubscriptionDraft,
  fieldsToMarkOnBlur,
  type SubscriptionDraft,
  type SubscriptionErrors,
  toSubscriptionRequest,
  validateSubscription,
} from '@/lib/subscription-draft';
import { closePanel, useUi } from '@/lib/ui-store';
import { useLive } from '../live.ts';

type FieldName = keyof SubscriptionDraft;

/** The panel is mounted once, so fixed ids are unique. */
const ID = {
  name: 'create-subscription-name',
  topicId: 'create-subscription-topic',
  pushEndpoint: 'create-subscription-endpoint',
  ordering: 'create-subscription-ordering',
  ackDeadlineSeconds: 'create-subscription-ack-deadline',
  filter: 'create-subscription-filter',
  deadLetterTopic: 'create-subscription-dead-letter',
  maxDeliveryAttempts: 'create-subscription-attempts',
  retryMinSeconds: 'create-subscription-retry-min',
  retryMaxSeconds: 'create-subscription-retry-max',
} as const;

/** The fields that can have an error, in the order of the form: a submit goes to the first one. */
const CHECKED = [
  'name',
  'topicId',
  'pushEndpoint',
  'ackDeadlineSeconds',
  'maxDeliveryAttempts',
  'retryMinSeconds',
  'retryMaxSeconds',
] as const;

const ADVANCED: ReadonlySet<FieldName> = new Set([
  'maxDeliveryAttempts',
  'retryMinSeconds',
  'retryMaxSeconds',
]);

type FormState = {
  draft: SubscriptionDraft;
  /** Only the errors that are due to show. */
  errors: SubscriptionErrors;
  onChange: (patch: Partial<SubscriptionDraft>) => void;
  onBlur: (field: FieldName) => void;
};

function ErrorText({ field, errors }: { field: keyof typeof ID; errors: SubscriptionErrors }) {
  if (errors[field] === undefined) return null;
  return (
    <FieldError id={`${ID[field]}-error`} className="text-xs [overflow-wrap:anywhere]">
      {errors[field]}
    </FieldError>
  );
}

/** One single-line text or number field. A long value scrolls sideways. */
function TextField({
  field,
  label,
  draft,
  errors,
  onChange,
  onBlur,
  ...input
}: FormState & {
  field:
    | 'pushEndpoint'
    | 'ackDeadlineSeconds'
    | 'filter'
    | 'maxDeliveryAttempts'
    | 'retryMinSeconds'
    | 'retryMaxSeconds';
  label: string;
} & Pick<ComponentProps<typeof Input>, 'placeholder' | 'inputMode' | 'disabled'>) {
  const invalid = errors[field] !== undefined;
  return (
    <Field>
      <FieldLabel htmlFor={ID[field]} className={LABEL}>
        {label}
      </FieldLabel>
      <Input
        {...input}
        id={ID[field]}
        value={draft[field]}
        onChange={(e) => onChange({ [field]: e.target.value })}
        onBlur={() => onBlur(field)}
        aria-invalid={invalid || undefined}
        aria-describedby={invalid ? `${ID[field]}-error` : undefined}
        autoComplete="off"
        autoCapitalize="off"
        spellCheck={false}
        className={MONO_INPUT}
      />
      <ErrorText field={field} errors={errors} />
    </Field>
  );
}

export type SubscriptionFormViewProps = FormState & {
  topics: readonly string[];
  advancedOpen: boolean;
  onAdvancedChange: (open: boolean) => void;
  /** The refusal of the name by the server, shown under it. */
  nameTaken: string | null;
  /** The reason the button is disabled, shown next to it. */
  blocked: string | null;
  failure: string | null;
  pending: boolean;
  onSubmit: () => void;
  nameRef?: Ref<HTMLInputElement>;
};

/** The form under the panel's header, from props only. */
export function SubscriptionFormView({
  topics,
  advancedOpen,
  onAdvancedChange,
  nameTaken,
  blocked,
  failure,
  pending,
  onSubmit,
  nameRef,
  ...form
}: SubscriptionFormViewProps) {
  const { draft, errors, onChange, onBlur } = form;
  return (
    <PanelContent
      error={failure && <RequestError>{failure}</RequestError>}
      footer={
        <CreateFooter label="Create subscription" pending={pending} blocked={blocked} onClick={onSubmit} />
      }
    >
      <NameField
        id={ID.name}
        inputRef={nameRef}
        value={draft.name}
        error={nameTaken ?? errors.name ?? null}
        onChange={(name) => onChange({ name })}
        onBlur={() => onBlur('name')}
      />
      <Field>
        <FieldLabel htmlFor={ID.topicId} className={LABEL}>
          Topic
        </FieldLabel>
        <TopicPicker
          id={ID.topicId}
          topics={topics}
          value={draft.topicId}
          onChange={(topicId) => onChange({ topicId })}
          onBlur={() => onBlur('topicId')}
          invalid={errors.topicId !== undefined}
          describedBy={errors.topicId === undefined ? undefined : `${ID.topicId}-error`}
        />
        <ErrorText field="topicId" errors={errors} />
      </Field>
      <Field>
        <FieldTitle className={LABEL}>Delivery type</FieldTitle>
        <ToggleGroup
          value={[draft.delivery]}
          onValueChange={(next) => {
            // Pressing the pressed one would leave none: one always stays.
            const delivery = next[0] as SubscriptionDraft['delivery'] | undefined;
            if (delivery) onChange({ delivery });
          }}
          variant="outline"
          spacing={0}
          aria-label="Delivery type"
        >
          <ToggleGroupItem value="pull">Pull</ToggleGroupItem>
          <ToggleGroupItem value="push">Push</ToggleGroupItem>
        </ToggleGroup>
      </Field>
      {draft.delivery === 'push' && (
        <TextField
          {...form}
          field="pushEndpoint"
          label="Push endpoint"
          placeholder="http://localhost:3000/pubsub"
        />
      )}
      <Field orientation="horizontal">
        <Checkbox
          id={ID.ordering}
          checked={draft.ordering}
          onCheckedChange={(ordering) => onChange({ ordering })}
        />
        <FieldLabel htmlFor={ID.ordering} className={LABEL}>
          Enable message ordering
        </FieldLabel>
      </Field>
      <TextField {...form} field="ackDeadlineSeconds" label="Ack deadline (seconds)" inputMode="numeric" />
      <Collapsible open={advancedOpen} onOpenChange={onAdvancedChange}>
        <CollapsibleTrigger render={<Button variant="ghost" className="group -ml-2.5" />}>
          <ChevronRightIcon
            aria-hidden="true"
            className="transition-transform group-aria-expanded:rotate-90"
          />
          Advanced
        </CollapsibleTrigger>
        <CollapsibleContent className="flex flex-col gap-4 pt-4">
          <TextField {...form} field="filter" label="Filter" placeholder='attributes.type = "order"' />
          <Field>
            <FieldLabel htmlFor={ID.deadLetterTopic} className={LABEL}>
              Dead-letter topic
            </FieldLabel>
            <TopicPicker
              id={ID.deadLetterTopic}
              noneLabel="None"
              topics={topics}
              value={draft.deadLetterTopic}
              onChange={(deadLetterTopic) => onChange({ deadLetterTopic })}
            />
          </Field>
          <TextField
            {...form}
            field="maxDeliveryAttempts"
            label="Max delivery attempts"
            inputMode="numeric"
            disabled={draft.deadLetterTopic === null}
          />
          <TextField
            {...form}
            field="retryMinSeconds"
            label="Retry minimum backoff (seconds)"
            inputMode="numeric"
          />
          <TextField
            {...form}
            field="retryMaxSeconds"
            label="Retry maximum backoff (seconds)"
            inputMode="numeric"
          />
        </CollapsibleContent>
      </Collapsible>
    </PanelContent>
  );
}

/** Mounted once. What was typed is gone when the panel is closed. */
export function CreateSubscriptionPanel() {
  const panel = useUi((s) => s.panel);
  const mine = panel?.kind === 'create-subscription' ? panel : null;
  const topics = useLive((s) => s.topics);
  const blocked = useLive(blockedReason);
  const [draft, setDraft] = useState(() => emptySubscriptionDraft(null));
  /** The fields that are due to show their error. */
  const [shown, setShown] = useState<ReadonlySet<FieldName>>(new Set());
  const [advancedOpen, setAdvancedOpen] = useState(false);
  // The last opening stays while the panel slides away, and with it what it shows.
  const [opening, setOpening] = useState(mine);
  if (mine !== null && mine !== opening) {
    setOpening(mine);
    setDraft(emptySubscriptionDraft(mine.topicId));
    setShown(new Set());
    setAdvancedOpen(false);
  }
  const request = useCreateRequest(opening);
  const nameInput = useRef<HTMLInputElement>(null);

  const errors = validateSubscription(draft);
  const visible: SubscriptionErrors = {};
  for (const field of CHECKED) {
    if (shown.has(field) && errors[field] !== undefined) visible[field] = errors[field];
  }
  const show = (fields: readonly FieldName[]) => setShown((before) => new Set([...before, ...fields]));

  const submit = () => {
    // Cmd/Ctrl+Enter gets here too, so the disabled button's reasons are checked again.
    if (blocked !== null) return;
    const invalid = CHECKED.filter((field) => errors[field] !== undefined);
    const [first] = invalid;
    if (first) {
      // Advanced has to be open and on the page before focus can move into it.
      flushSync(() => {
        show(invalid);
        if (invalid.some((field) => ADVANCED.has(field))) setAdvancedOpen(true);
      });
      document.getElementById(ID[first])?.focus();
      return;
    }
    const { name } = draft;
    void request.submit({
      thing: 'subscription',
      name,
      send: () => createSubscription(toSubscriptionRequest(draft)),
    });
  };

  return (
    <SidePanel
      open={mine !== null}
      title="Create subscription"
      initialFocus={nameInput}
      onSubmit={submit}
      onClose={closePanel}
    >
      <SubscriptionFormView
        draft={draft}
        errors={visible}
        onChange={(patch) => {
          setDraft((before) => ({ ...before, ...patch }));
          request.clearFailure();
        }}
        // A marked field is checked on every change from then on.
        onBlur={(field) => show(fieldsToMarkOnBlur(draft, field))}
        topics={topics.map((t) => t.id)}
        advancedOpen={advancedOpen}
        onAdvancedChange={setAdvancedOpen}
        nameTaken={request.taken?.name === draft.name ? request.taken.message : null}
        blocked={blocked}
        failure={request.failure}
        pending={request.pending}
        onSubmit={submit}
        nameRef={nameInput}
      />
    </SidePanel>
  );
}
