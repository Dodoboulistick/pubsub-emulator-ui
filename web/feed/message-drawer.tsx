import { CheckIcon, CopyIcon, XIcon } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { JsonView } from 'react-json-view-lite';
import { ReplayedBadge } from '@/components/replayed-badge';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { Table, TableBody, TableCell, TableRow } from '@/components/ui/table';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { formatBytes, formatDateTimeMs, formatTimeMs } from '@/lib/format';
import type { MessageDetailDto, MessageDto } from '../../shared/types.ts';
import { type LiveState, useLive } from '../live.ts';
import { MessageActions } from './message-actions.tsx';
import {
  type Decoded,
  decodePayload,
  formatJson,
  fromBase64,
  type PayloadView,
  PREVIEW_BYTES,
  previewAsBytes,
  previewBytes,
  sliceHex,
  sliceText,
  viewText,
} from './payload.ts';

/** Characters of a text view rendered at first, and added each time the block is scrolled near its end. */
export const VIEW_STEP = 256 * 1024;
/** Above this many bytes the pretty view starts collapsed one level down, so a huge document stays cheap. */
const BIG_PAYLOAD = 100 * 1024;
const COPIED_MS = 1500;

export type DetailStatus = 'complete' | 'loading' | 'error' | 'gone' | 'unretained';

export type Detail = {
  message: MessageDto | undefined;
  /** The whole payload, when it is known. */
  bytes: Uint8Array | undefined;
  status: DetailStatus;
  retry: () => void;
};

export type Fetched =
  | { seq: number; status: 'loading' }
  | { seq: number; status: 'error' }
  | { seq: number; status: 'gone' }
  | { seq: number; status: 'done'; dto: MessageDetailDto };

/** The message with this seq in the live buffers, searched in All topics first and then in each topic. */
function findInBuffers(state: Pick<LiveState, 'all' | 'feeds'>, seq: number): MessageDto | undefined {
  const hit = state.all.buffer.find(seq);
  if (hit) return hit;
  for (const feed of state.feeds.values()) {
    const m = feed.buffer.find(seq);
    if (m) return m;
  }
  return undefined;
}

/**
 * What the drawer can show and whether it must ask the server. `bytes` is the complete payload when it is
 * known. A message the server never kept has nothing more to ask for, so the preview is all there is.
 */
export function describeDetail(input: {
  seq: number | null;
  message: MessageDto | undefined;
  bytes: Uint8Array | undefined;
  fetched: Fetched | null;
}): { bytes: Uint8Array | undefined; status: DetailStatus; needsFetch: boolean } {
  const { seq, message, bytes, fetched } = input;
  const unretained = message !== undefined && !message.retained && bytes === undefined;
  const needsFetch = seq !== null && bytes === undefined && !unretained;
  let status: DetailStatus;
  if (bytes !== undefined) status = 'complete';
  else if (unretained) status = 'unretained';
  else if (fetched?.status === 'gone') status = 'gone';
  else if (fetched?.status === 'error') status = 'error';
  else status = 'loading';
  return { bytes, status, needsFetch };
}

/**
 * The fetched state that belongs to the message shown under this seq. A seq restarts with the server, so
 * a payload fetched before a restart is dropped once the buffers hold another message with the same seq:
 * `known` is that message, or undefined when only the server's reply can tell.
 */
export function currentFetched(
  fetched: Fetched | null,
  seq: number | null,
  known: MessageDto | undefined,
): Fetched | null {
  if (!fetched || fetched.seq !== seq) return null;
  if (fetched.status !== 'done' || !known) return fetched;
  const { topicId, messageId, receivedAt } = fetched.dto;
  // receivedAt too: the emulator's message IDs start again when it restarts along with the server.
  const same = topicId === known.topicId && messageId === known.messageId && receivedAt === known.receivedAt;
  return same ? fetched : null;
}

/**
 * The message behind a seq. It comes from the live buffer when it is there, and from the server only
 * when its payload is longer than the preview or the buffer does not hold it. What it holds stays when
 * the message later leaves the buffer, and a reply for another seq than the current one is ignored.
 */
export function useMessageDetail(seq: number | null): Detail {
  const found = useLive((s) => (seq === null ? undefined : findInBuffers(s, seq)));
  const kept = useRef<{ seq: number; message: MessageDto } | null>(null);
  if (found && seq !== null) kept.current = { seq, message: found };
  const remembered = kept.current && kept.current.seq === seq ? kept.current.message : undefined;

  const [fetched, setFetched] = useState<Fetched | null>(null);
  const [attempt, setAttempt] = useState(0);
  const mine = currentFetched(fetched, seq, found ?? remembered);
  const done = mine?.status === 'done' ? mine.dto : undefined;

  const message: MessageDto | undefined = found ?? remembered ?? done;
  const preview = useMemo(() => (message ? previewBytes(message) : undefined), [message]);
  const fullBytes = useMemo(() => (done ? fromBase64(done.data) : undefined), [done]);
  const { bytes, status, needsFetch } = describeDetail({
    seq,
    message,
    bytes: fullBytes ?? preview,
    fetched: mine,
  });

  // biome-ignore lint/correctness/useExhaustiveDependencies: `attempt` restarts the request on Try again
  useEffect(() => {
    if (seq === null || !needsFetch) return;
    const ctrl = new AbortController();
    setFetched({ seq, status: 'loading' });
    fetch(`/api/messages/${seq}`, { signal: ctrl.signal })
      .then(async (res) => {
        if (ctrl.signal.aborted) return;
        if (res.status === 404) setFetched({ seq, status: 'gone' });
        else if (!res.ok) setFetched({ seq, status: 'error' });
        else {
          const dto = (await res.json()) as MessageDetailDto;
          if (!ctrl.signal.aborted) setFetched({ seq, status: 'done', dto });
        }
      })
      .catch(() => {
        if (!ctrl.signal.aborted) setFetched({ seq, status: 'error' });
      });
    return () => ctrl.abort();
  }, [seq, needsFetch, attempt]);

  return { message, bytes, status, retry: () => setAttempt((n) => n + 1) };
}

/** An icon button that copies text and shows a check for 1.5 s. */
function CopyButton({ getText, label }: { getText: () => string; label: string }) {
  const [copied, setCopied] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={label}
            onClick={() => {
              void navigator.clipboard?.writeText(getText());
              setCopied(true);
              clearTimeout(timer.current);
              timer.current = setTimeout(() => setCopied(false), COPIED_MS);
            }}
          />
        }
      >
        {copied ? <CheckIcon aria-hidden="true" /> : <CopyIcon aria-hidden="true" />}
      </TooltipTrigger>
      <TooltipContent>{copied ? 'Copied' : label}</TooltipContent>
    </Tooltip>
  );
}

/** A value that copies itself when clicked. */
function CopyValue({ value }: { value: string }) {
  const [copied, setCopied] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  return (
    <button
      type="button"
      title="Copy value"
      className="inline-flex max-w-full items-start gap-1 rounded-sm text-left font-mono text-xs [overflow-wrap:anywhere] outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring"
      onClick={() => {
        void navigator.clipboard?.writeText(value);
        setCopied(true);
        clearTimeout(timer.current);
        timer.current = setTimeout(() => setCopied(false), COPIED_MS);
      }}
    >
      <span>{value === '' ? '\u00a0' : value}</span>
      {copied && <CheckIcon className="size-3 shrink-0" aria-label="Copied" />}
    </button>
  );
}

const jsonStyles = {
  container: 'pj-container',
  basicChildStyle: 'pj-child',
  childFieldsContainer: 'pj-children',
  label: 'pj-label',
  clickableLabel: 'pj-label pj-clickable',
  nullValue: 'pj-muted',
  undefinedValue: 'pj-muted',
  stringValue: 'pj-string',
  booleanValue: 'pj-muted',
  numberValue: 'pj-muted',
  otherValue: 'pj-muted',
  punctuation: 'pj-punct',
  expandIcon: 'pj-icon pj-expand',
  collapseIcon: 'pj-icon pj-collapse',
  collapsedContent: 'pj-collapsed',
  noQuotesForStringValues: false,
  quotesForFieldNames: true,
  ariaLables: { collapseJson: 'Collapse JSON', expandJson: 'Expand JSON' },
  stringifyStringValues: true,
};

/** The payload in one view. Text views render in steps of VIEW_STEP characters, so nothing is cut. */
export function PayloadBlock({ decoded, view }: { decoded: Decoded; view: PayloadView }) {
  const [limit, setLimit] = useState(VIEW_STEP);
  // A new view or a new payload starts at the first step again.
  // biome-ignore lint/correctness/useExhaustiveDependencies: reset on view or payload change
  useEffect(() => setLimit(VIEW_STEP), [view, decoded]);

  const full = useMemo(
    () => (view === 'hex' || view === 'pretty' ? '' : viewText(decoded, view)),
    [decoded, view],
  );

  const block = 'max-h-[60vh] overflow-auto rounded-md bg-muted p-3 font-mono text-xs';
  if (view === 'pretty' && decoded.json) {
    const value = decoded.json.value;
    if (typeof value !== 'object' || value === null) {
      // A scalar (42, "x", null, true) has nothing to expand.
      const text = decoded.utf8 ?? '';
      return (
        <div className={block} data-testid="payload-view">
          <span className={typeof value === 'string' ? 'pj-string' : 'pj-muted'}>{text}</span>
        </div>
      );
    }
    const depth = decoded.bytes.length > BIG_PAYLOAD ? 1 : 3;
    return (
      <div className={block} data-testid="payload-view">
        <JsonView
          data={value as object}
          style={jsonStyles}
          shouldExpandNode={(level) => level < depth}
          clickToExpandNode
        />
      </div>
    );
  }
  const { text, more } = view === 'hex' ? sliceHex(decoded.bytes, limit) : sliceText(full, limit);
  return (
    <pre
      className={`${block} whitespace-pre-wrap [overflow-wrap:anywhere]`}
      data-testid="payload-view"
      data-view={view}
      onScroll={(e) => {
        const el = e.currentTarget;
        if (more && el.scrollTop + el.clientHeight >= el.scrollHeight - 200) setLimit((n) => n + VIEW_STEP);
      }}
    >
      {text}
    </pre>
  );
}

function Field({ caption, children }: { caption: string; children: React.ReactNode }) {
  return (
    <div className="min-w-0">
      <div className="text-xs font-semibold text-muted-foreground">{caption}</div>
      <div className="font-mono text-xs [overflow-wrap:anywhere]">{children}</div>
    </div>
  );
}

const VIEWS: { id: PayloadView; label: string }[] = [
  { id: 'pretty', label: 'Pretty' },
  { id: 'text', label: 'Text' },
  { id: 'base64', label: 'Base64' },
  { id: 'hex', label: 'Hex' },
];

function PayloadSection({ detail }: { detail: Detail }) {
  const { message, bytes, status } = detail;
  const shown = useMemo(() => {
    if (bytes) return bytes;
    return message ? previewAsBytes(message) : undefined;
  }, [bytes, message]);
  const decoded = useMemo(() => (shown ? decodePayload(shown) : undefined), [shown]);
  const [chosen, setChosen] = useState<PayloadView | null>(null);
  // Another message starts with its own default view.
  const seq = message?.seq;
  // biome-ignore lint/correctness/useExhaustiveDependencies: reset on message change
  useEffect(() => setChosen(null), [seq]);

  if (!decoded) {
    return status === 'loading' ? <Skeleton className="h-24 w-full" data-testid="payload-skeleton" /> : null;
  }
  const view: PayloadView = chosen && (chosen !== 'pretty' || decoded.json) ? chosen : decoded.defaultView;
  const isDefault = chosen === null;
  const copyText = () =>
    view === 'pretty' && decoded.utf8 !== null ? formatJson(decoded.utf8) : viewText(decoded, view);

  return (
    <section aria-labelledby="payload-heading" className="flex flex-col gap-2">
      <div className="flex items-center justify-between gap-2">
        <h3 id="payload-heading" className="text-sm font-semibold">
          Payload
        </h3>
        <div className="flex items-center gap-1">
          <ToggleGroup
            value={[view]}
            onValueChange={(next) => {
              const id = next[0] as PayloadView | undefined;
              if (id) setChosen(id);
            }}
            variant="outline"
            size="sm"
            spacing={0}
            aria-label="Payload view"
          >
            {VIEWS.map((v) => (
              <ToggleGroupItem
                key={v.id}
                value={v.id}
                disabled={v.id === 'pretty' && !decoded.json}
                title={v.id === 'pretty' && !decoded.json ? 'Not valid JSON' : undefined}
              >
                {v.label}
              </ToggleGroupItem>
            ))}
          </ToggleGroup>
          <CopyButton getText={copyText} label="Copy payload" />
        </div>
      </div>
      {decoded.empty ? (
        <p className="text-sm text-muted-foreground">Empty payload</p>
      ) : (
        <>
          {isDefault &&
            view === 'text' &&
            !decoded.json &&
            decoded.utf8 !== null &&
            status === 'complete' && (
              <p className="text-xs text-muted-foreground">Not valid JSON. Showing as text.</p>
            )}
          {isDefault && view === 'base64' && status === 'complete' && (
            <p className="text-xs text-muted-foreground">Binary payload. Showing base64.</p>
          )}
          <PayloadBlock decoded={decoded} view={view} />
        </>
      )}
      {status === 'loading' && <Skeleton className="h-4 w-full" data-testid="payload-skeleton" />}
      {status === 'error' && (
        <div className="flex flex-wrap items-center gap-2 text-sm text-destructive" role="alert">
          <span>Could not load the full payload. Showing the first {formatBytes(PREVIEW_BYTES)}.</span>
          <Button variant="outline" size="sm" onClick={detail.retry}>
            Try again
          </Button>
        </div>
      )}
      {status === 'gone' && (
        <p className="text-sm text-muted-foreground" role="status">
          This message is no longer in memory. The history cap dropped it or the UI server restarted.
        </p>
      )}
      {status === 'unretained' && (
        <p className="text-sm text-muted-foreground" role="status">
          Payload truncated at {formatBytes(PREVIEW_BYTES)}. The rest was not kept in memory.
        </p>
      )}
    </section>
  );
}

/** The drawer's content for a loaded or loading message. It takes everything as props. */
export function MessageDrawerView({
  detail,
  onClose,
  closeRef,
  actions,
  badge,
}: {
  detail: Detail;
  onClose: () => void;
  closeRef?: React.Ref<HTMLButtonElement>;
  /** The action bar under the header, shown when there is a message. */
  actions?: React.ReactNode;
  /** Shown beside the title. */
  badge?: React.ReactNode;
}) {
  const { message, status } = detail;
  const attributes = message ? Object.entries(message.attributes) : [];
  return (
    <div className="flex h-full min-h-0 flex-col bg-background" data-testid="message-drawer">
      <header className="flex h-14 shrink-0 items-center gap-2 border-b px-4">
        <span className="text-sm font-semibold">Message</span>
        {badge}
        {message && (
          <>
            <span
              className="min-w-0 flex-1 truncate font-mono text-xs text-muted-foreground"
              title={message.messageId}
            >
              {message.messageId}
            </span>
            <CopyButton getText={() => message.messageId} label="Copy message ID" />
          </>
        )}
        {!message && <span className="flex-1" />}
        <Tooltip>
          <TooltipTrigger
            render={
              <Button
                ref={closeRef}
                variant="ghost"
                size="icon-sm"
                aria-label="Close message"
                onClick={onClose}
              />
            }
          >
            <XIcon aria-hidden="true" />
          </TooltipTrigger>
          <TooltipContent>Close message (Esc)</TooltipContent>
        </Tooltip>
      </header>
      {message && actions}
      <div className="flex min-h-0 flex-1 flex-col gap-6 overflow-auto p-4">
        {message ? (
          <>
            <div className="grid grid-cols-2 gap-4">
              <Field caption="Topic">{message.topicId}</Field>
              <Field caption="Publish time">
                <span title={message.publishTime}>{formatDateTimeMs(message.publishTime)}</span>
              </Field>
              <Field caption="Received by UI">{formatTimeMs(message.receivedAt)}</Field>
              <Field caption="Ordering key">
                {message.orderingKey === '' ? 'None' : message.orderingKey}
              </Field>
              <Field caption="Size">
                <span className="inline-flex items-center gap-1">
                  {formatBytes(message.size)}
                  {status === 'unretained' && <Badge variant="outline">truncated</Badge>}
                </span>
              </Field>
              <Field caption="Encoding">{message.encoding}</Field>
            </div>
            <section aria-labelledby="attributes-heading" className="flex flex-col gap-2">
              <h3 id="attributes-heading" className="text-sm font-semibold">
                Attributes
              </h3>
              {attributes.length === 0 ? (
                <p className="text-sm text-muted-foreground">None</p>
              ) : (
                <Table>
                  <TableBody>
                    {attributes.map(([key, value]) => (
                      <TableRow key={key}>
                        <TableCell className="w-2/5 align-top font-mono text-xs [overflow-wrap:anywhere] whitespace-normal">
                          {key}
                        </TableCell>
                        <TableCell className="align-top whitespace-normal">
                          <CopyValue value={value} />
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              )}
            </section>
          </>
        ) : status === 'gone' ? null : (
          <div className="flex flex-col gap-4" data-testid="drawer-skeleton">
            <Skeleton className="h-10 w-full" />
            <Skeleton className="h-10 w-full" />
          </div>
        )}
        {message || status !== 'loading' ? (
          <PayloadSection detail={detail} />
        ) : (
          <Skeleton className="h-24 w-full" data-testid="payload-skeleton" />
        )}
        {!message && status === 'gone' && (
          <p className="text-sm text-muted-foreground" role="status">
            This message is no longer in memory. The history cap dropped it or the UI server restarted.
          </p>
        )}
        {!message && status === 'error' && (
          <div className="flex flex-wrap items-center gap-2 text-sm text-destructive" role="alert">
            <span>Could not load the full payload. Showing the first {formatBytes(PREVIEW_BYTES)}.</span>
            <Button variant="outline" size="sm" onClick={detail.retry}>
              Try again
            </Button>
          </div>
        )}
      </div>
    </div>
  );
}

/** The drawer of one message, wired to the live buffers and the server. */
export function MessageDrawer({
  seq,
  onClose,
  closeRef,
  onEdit,
}: {
  seq: number;
  onClose: () => void;
  closeRef?: React.Ref<HTMLButtonElement>;
  /** Asked to change the message and send it again; it gets the whole payload. */
  onEdit?: (message: MessageDto, bytes: Uint8Array) => void;
}) {
  const detail = useMessageDetail(seq);
  const { message, bytes } = detail;
  const edit =
    onEdit &&
    (() => {
      if (message && bytes) onEdit(message, bytes);
    });
  return (
    <MessageDrawerView
      detail={detail}
      onClose={onClose}
      closeRef={closeRef}
      actions={message && <MessageActions message={message} status={detail.status} onEdit={edit} />}
      badge={message && <ReplayedBadge topicId={message.topicId} messageId={message.messageId} />}
    />
  );
}
