import { useState } from 'react';
import type { MessageDto, TopicDto } from '../shared/types.ts';
import { type LiveState, useLive } from './live.ts';

const MAX_ROWS = 200;

const time = (iso: string) => new Date(iso).toLocaleTimeString();

function stateLabel(live: LiveState): string {
  if (!live.reachable) return 'UI server unreachable, retrying';
  if (!live.status) return 'Connecting';
  return live.status.state === 'connected'
    ? 'Connected'
    : `Waiting for emulator at ${live.status.emulatorHost}`;
}

function Row({ m }: { m: MessageDto }) {
  const attrs = Object.entries(m.attributes);
  return (
    <article className="msg">
      <div className="meta">
        <time dateTime={m.receivedAt}>{time(m.receivedAt)}</time>
        <span>{m.messageId}</span>
        {m.orderingKey !== '' && <span>ordering key {m.orderingKey}</span>}
        {m.encoding === 'base64' && <span className="tag">base64</span>}
        {m.truncated && <span className="tag">truncated</span>}
      </div>
      {attrs.length > 0 && <div className="meta">{attrs.map(([k, v]) => `${k}=${v}`).join(' ')}</div>}
      <pre>{m.preview}</pre>
    </article>
  );
}

function Feed({
  topic,
  messages,
  live,
}: {
  topic: TopicDto | undefined;
  messages: MessageDto[];
  live: LiveState;
}) {
  if (!topic) {
    const host = live.status?.emulatorHost ?? '';
    const project = live.status?.projectId ?? '';
    return (
      <p className="empty">
        {live.status
          ? `No topics in project ${project} on ${host}. Are your apps using a different project ID?`
          : 'Waiting for the first update from the UI server.'}
      </p>
    );
  }
  if (messages.length === 0) {
    return (
      <p className="empty">
        {topic.observingSince
          ? `No messages since ${time(topic.observingSince)}. Messages published before that are not visible.`
          : 'Starting to observe this topic.'}
      </p>
    );
  }
  // Rows are keyed by seq: message IDs repeat after an emulator restart.
  return (
    <>
      {messages
        .slice(-MAX_ROWS)
        .reverse()
        .map((m) => (
          <Row key={m.seq} m={m} />
        ))}
    </>
  );
}

export function App() {
  const live = useLive();
  const [selected, setSelected] = useState<string | null>(null);

  const topic = live.topics.find((t) => t.id === selected) ?? live.topics[0];
  const messages = topic ? (live.messages[topic.id] ?? []) : [];
  const state = stateLabel(live);
  const problem = !live.reachable || live.status?.state === 'waiting';

  return (
    <div className="app">
      <header className="top">
        <strong>Pub/Sub Emulator UI</strong>
        <span className="meta">
          emulator {live.status?.emulatorHost ?? '-'} · project {live.status?.projectId ?? '-'}
        </span>
        <span className={problem ? 'state bad' : 'state'} role="status">
          {state}
        </span>
      </header>
      <nav className="side" aria-label="Topics">
        {live.topics.map((t) => (
          <button
            key={t.id}
            type="button"
            aria-pressed={t.id === topic?.id}
            onClick={() => setSelected(t.id)}
          >
            <span>{t.id}</span>
            <small>{t.observingSince ? `observing since ${time(t.observingSince)}` : 'starting'}</small>
          </button>
        ))}
      </nav>
      <main className="main">
        <Feed topic={topic} messages={messages} live={live} />
      </main>
    </div>
  );
}
