import { formatTime } from '@/lib/format';
import type { MessageDto } from '../../shared/types.ts';
import { useLive } from '../live.ts';

const MAX_ROWS = 200;

function Row({ m }: { m: MessageDto }) {
  const attrs = Object.entries(m.attributes);
  return (
    <article className="rounded-md border p-3">
      <div className="flex flex-wrap gap-x-3 gap-y-1 font-mono text-xs text-muted-foreground">
        <time dateTime={m.receivedAt}>{formatTime(m.receivedAt)}</time>
        <span>{m.messageId}</span>
        {m.orderingKey !== '' && <span>ordering key {m.orderingKey}</span>}
        {m.encoding === 'base64' && <span className="rounded-sm border px-1">base64</span>}
        {m.truncated && <span className="rounded-sm border px-1">truncated</span>}
      </div>
      {attrs.length > 0 && (
        <div className="mt-1 font-mono text-xs text-muted-foreground">
          {attrs.map(([k, v]) => `${k}=${v}`).join(' ')}
        </div>
      )}
      <pre className="mt-1 font-mono text-xs break-words whitespace-pre-wrap [overflow-wrap:anywhere]">
        {m.preview}
      </pre>
    </article>
  );
}

/** The Phase 1 feed of one topic, newest first. Phase 2 plan 02-02 replaces it with the virtualized feed. */
export function TopicFeed({ topicId }: { topicId: string }) {
  const topic = useLive((s) => s.topics.find((t) => t.id === topicId));
  const messages = useLive((s) => (Object.hasOwn(s.messages, topicId) ? s.messages[topicId] : undefined));
  if (!topic) return <p className="p-6 text-muted-foreground">{topicId} does not exist on the emulator.</p>;
  if (!messages || messages.length === 0) {
    return (
      <p className="p-6 text-muted-foreground">
        {topic.observingSince
          ? `No messages since ${formatTime(topic.observingSince)}. Messages published before that are not visible.`
          : 'Starting to observe this topic.'}
      </p>
    );
  }
  // Rows are keyed by seq: message IDs repeat after an emulator restart.
  return (
    <div className="flex flex-col gap-2 p-6">
      {messages
        .slice(-MAX_ROWS)
        .reverse()
        .map((m) => (
          <Row key={m.seq} m={m} />
        ))}
    </div>
  );
}
