import type { MessageDto } from '../shared/types.ts';

export type StoredMessage = {
  seq: number;
  topicId: string;
  messageId: string;
  publishTime: Date;
  receivedAt: Date;
  orderingKey: string;
  attributes: Record<string, string>;
  data: Buffer;
};

export type NewMessage = Omit<StoredMessage, 'seq' | 'receivedAt'>;

const PREVIEW_BYTES = 2048;

export function toDto(m: StoredMessage): MessageDto {
  const truncated = m.data.length > PREVIEW_BYTES;
  const head = truncated ? m.data.subarray(0, PREVIEW_BYTES) : m.data;
  let preview: string;
  let encoding: 'utf8' | 'base64';
  try {
    // Streaming: a multi-byte character cut by the preview limit is not an error.
    preview = new TextDecoder('utf-8', { fatal: true }).decode(head, { stream: truncated });
    encoding = 'utf8';
  } catch {
    preview = head.toString('base64');
    encoding = 'base64';
  }
  return {
    seq: m.seq,
    topicId: m.topicId,
    messageId: m.messageId,
    publishTime: m.publishTime.toISOString(),
    receivedAt: m.receivedAt.toISOString(),
    orderingKey: m.orderingKey,
    attributes: m.attributes,
    preview,
    encoding,
    size: m.data.length,
    truncated,
  };
}

type TopicHistory = { items: StoredMessage[]; bytes: number };

export class MessageStore {
  #topics = new Map<string, TopicHistory>();
  #seq = 0;
  #maxMessages: number;
  #maxBytes: number;

  constructor(limits: { maxMessages: number; maxBytes: number }) {
    this.#maxMessages = limits.maxMessages;
    this.#maxBytes = limits.maxBytes;
  }

  append(msg: NewMessage): StoredMessage {
    const stored: StoredMessage = { ...msg, seq: ++this.#seq, receivedAt: new Date() };
    let h = this.#topics.get(msg.topicId);
    if (!h) {
      h = { items: [], bytes: 0 };
      this.#topics.set(msg.topicId, h);
    }
    h.items.push(stored);
    h.bytes += stored.data.length;
    // Always keep the newest message, even when it alone exceeds the byte cap.
    while (h.items.length > 1 && (h.items.length > this.#maxMessages || h.bytes > this.#maxBytes)) {
      const old = h.items.shift();
      if (old) h.bytes -= old.data.length;
    }
    return stored;
  }

  /** Last `n` messages of a topic, oldest first. */
  tail(topicId: string, n: number): StoredMessage[] {
    const h = this.#topics.get(topicId);
    return h ? h.items.slice(-n) : [];
  }

  topicIds(): string[] {
    return [...this.#topics.keys()];
  }
}
