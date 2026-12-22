import { useEffect, useState } from 'react';
import type { ConnectionStatus, MessageDto, Snapshot, TopicDto } from '../shared/types.ts';

const MAX_PER_TOPIC = 1000;

export function App() {
  const [status, setStatus] = useState<ConnectionStatus | null>(null);
  const [topics, setTopics] = useState<TopicDto[]>([]);
  const [messages, setMessages] = useState<MessageDto[]>([]);
  const [selected, setSelected] = useState<string | null>(null);

  useEffect(() => {
    const es = new EventSource('/api/events');
    es.addEventListener('snapshot', (e) => {
      const s: Snapshot = JSON.parse(e.data);
      setStatus(s.status);
      setTopics(s.topics);
      setMessages(s.messages);
    });
    es.addEventListener('status', (e) => setStatus(JSON.parse(e.data)));
    es.addEventListener('topics', (e) => setTopics(JSON.parse(e.data)));
    es.addEventListener('messages', (e) => {
      const batch: MessageDto[] = JSON.parse(e.data);
      setMessages((prev) => [...prev, ...batch].slice(-MAX_PER_TOPIC * 10));
    });
    return () => es.close();
  }, []);

  const current = selected ?? topics[0]?.id ?? null;
  const shown = messages.filter((m) => m.topicId === current).reverse();

  return (
    <div className="app">
      <nav className="side">
        <strong>Topics</strong>
        <span className="meta">{status ? `${status.state} · ${status.emulatorHost}` : 'connecting…'}</span>
        {topics.map((t) => (
          <button key={t.id} type="button" aria-pressed={t.id === current} onClick={() => setSelected(t.id)}>
            {t.id}
          </button>
        ))}
      </nav>
      <main className="main">
        {current === null ? (
          <p className="meta">No topics yet.</p>
        ) : (
          shown.map((m) => (
            <article className="msg" key={m.seq}>
              <div className="meta">
                {m.messageId} · {m.publishTime}
              </div>
              {Object.keys(m.attributes).length > 0 && (
                <div className="meta">
                  {Object.entries(m.attributes)
                    .map(([k, v]) => `${k}=${v}`)
                    .join(' ')}
                </div>
              )}
              <pre>{m.preview}</pre>
            </article>
          ))
        )}
      </main>
    </div>
  );
}
