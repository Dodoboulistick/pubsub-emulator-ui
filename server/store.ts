import { type MessageDto, PREVIEW_BYTES } from '../shared/types.ts';

export type StoredMessage = {
  seq: number;
  topicId: string;
  messageId: string;
  publishTime: Date;
  receivedAt: Date;
  orderingKey: string;
  attributes: Record<string, string>;
  data: Buffer;
  /** False when the message was too large to keep: it was sent live, but a later lookup finds nothing. */
  retained: boolean;
};

export type NewMessage = Omit<StoredMessage, 'seq' | 'receivedAt' | 'retained'>;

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
    retained: m.retained,
  };
}

type TopicHistory = { items: StoredMessage[]; bytes: number };

/** Retained size of a message: payload plus the UTF-8 length of every attribute key and value. */
function sizeOf(m: Pick<StoredMessage, 'data' | 'attributes'>): number {
  let n = m.data.length;
  for (const [k, v] of Object.entries(m.attributes)) n += Buffer.byteLength(k) + Buffer.byteLength(v);
  return n;
}

export class MessageStore {
  #topics = new Map<string, TopicHistory>();
  #seq = 0;
  #maxMessages: number;
  #maxBytes: number;

  constructor(limits: { maxMessages: number; maxBytes: number }) {
    this.#maxMessages = limits.maxMessages;
    this.#maxBytes = limits.maxBytes;
  }

  /** Returns the stored message even when it is too big to retain, so it can still be sent live. */
  append(msg: NewMessage): StoredMessage {
    const stored: StoredMessage = { ...msg, seq: ++this.#seq, receivedAt: new Date(), retained: true };
    let h = this.#topics.get(msg.topicId);
    if (!h) {
      h = { items: [], bytes: 0 };
      this.#topics.set(msg.topicId, h);
    }
    h.items.push(stored);
    h.bytes += sizeOf(stored);
    // Both caps hold after every append; a message larger than maxBytes evicts itself.
    while (h.items.length > this.#maxMessages || h.bytes > this.#maxBytes) {
      const old = h.items.shift();
      if (!old) break;
      h.bytes -= sizeOf(old);
    }
    stored.retained = h.items.at(-1) === stored;
    return stored;
  }

  /**
   * A retained message by its seq, which is unique across topics. Every history is ascending by seq,
   * so each topic costs a binary search. A message that was evicted, or never retained, is not found.
   */
  get(seq: number): StoredMessage | undefined {
    for (const h of this.#topics.values()) {
      let lo = 0;
      let hi = h.items.length;
      while (lo < hi) {
        const mid = (lo + hi) >>> 1;
        if ((h.items[mid] as StoredMessage).seq < seq) lo = mid + 1;
        else hi = mid;
      }
      const hit = h.items[lo];
      if (hit && hit.seq === seq) return hit;
    }
    return undefined;
  }

  /** Last `n` messages of a topic, oldest first. */
  tail(topicId: string, n: number): StoredMessage[] {
    const h = this.#topics.get(topicId);
    return h ? h.items.slice(-n) : [];
  }

  topicIds(): string[] {
    return [...this.#topics.keys()];
  }

  /** Forget a topic's whole history, so short-lived topics do not accumulate memory. */
  drop(topicId: string): void {
    this.#topics.delete(topicId);
  }

  usage(topicId: string): { count: number; bytes: number } {
    const h = this.#topics.get(topicId);
    return { count: h?.items.length ?? 0, bytes: h?.bytes ?? 0 };
  }
}
