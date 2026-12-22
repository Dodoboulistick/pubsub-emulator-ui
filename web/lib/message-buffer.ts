import type { MessageDto } from '../../shared/types.ts';

/**
 * Messages in ascending seq order, never more than `capacity`.
 *
 * The server assigns seq on append and sends in order, so a live batch only has to be compared with
 * `lastSeq`: an append costs the size of the batch. The oldest messages are dropped by moving a head
 * index, and the array is compacted once the dead part is as large as the capacity.
 */
export class MessageBuffer {
  #items: MessageDto[] = [];
  #head = 0;
  #lastSeq = 0;
  readonly capacity: number;

  constructor(capacity: number) {
    this.capacity = capacity;
  }

  get size(): number {
    return this.#items.length - this.#head;
  }

  /** The highest seq ever added, 0 when nothing was. It survives eviction and `keepTopics`. */
  get lastSeq(): number {
    return this.#lastSeq;
  }

  /** Adds messages newer than everything seen so far and returns how many were added. */
  append(batch: readonly MessageDto[]): number {
    let added = 0;
    for (const m of batch) {
      if (m.seq <= this.#lastSeq) continue;
      this.#items.push(m);
      this.#lastSeq = m.seq;
      added++;
    }
    if (added > 0) this.#trim();
    return added;
  }

  /** Union by seq, for a snapshot of the same server: it never shrinks what is already held. */
  merge(messages: readonly MessageDto[]): void {
    if (messages.length === 0) return;
    const bySeq = new Map<number, MessageDto>();
    for (let i = this.#head; i < this.#items.length; i++) {
      const m = this.#items[i] as MessageDto;
      bySeq.set(m.seq, m);
    }
    for (const m of messages) bySeq.set(m.seq, m);
    const merged = [...bySeq.values()].sort((a, b) => a.seq - b.seq);
    this.#items = merged;
    this.#head = 0;
    const newest = merged.at(-1);
    if (newest && newest.seq > this.#lastSeq) this.#lastSeq = newest.seq;
    this.#trim();
  }

  /** Messages with a seq above `seq`, ascending. */
  since(seq: number): MessageDto[] {
    return this.#items.slice(this.#firstAbove(seq));
  }

  toArray(): MessageDto[] {
    return this.#items.slice(this.#head);
  }

  find(seq: number): MessageDto | undefined {
    const i = this.#firstAbove(seq - 1);
    const m = this.#items[i];
    return m && m.seq === seq ? m : undefined;
  }

  /** Drops the messages of topics not in `ids`. Returns true when something was removed. */
  keepTopics(ids: ReadonlySet<string>): boolean {
    let kept = 0;
    for (let i = this.#head; i < this.#items.length; i++) {
      if (ids.has((this.#items[i] as MessageDto).topicId)) kept++;
    }
    if (kept === this.size) return false;
    this.#items = this.#items.slice(this.#head).filter((m) => ids.has(m.topicId));
    this.#head = 0;
    return true;
  }

  /** Index of the first message above `seq` in `#items`, searched between the head and the end. */
  #firstAbove(seq: number): number {
    let lo = this.#head;
    let hi = this.#items.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if ((this.#items[mid] as MessageDto).seq <= seq) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  }

  #trim(): void {
    const excess = this.size - this.capacity;
    if (excess > 0) this.#head += excess;
    if (this.#head >= this.capacity) {
      this.#items = this.#items.slice(this.#head);
      this.#head = 0;
    }
  }
}
