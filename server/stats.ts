import type { StatsDto, TopicStatsDto } from '../shared/types.ts';

const WINDOW = 60;
const RATE_SECONDS = 5;
// One more slot than the window: the running second needs a slot while the 60 completed ones are still readable.
const SLOTS = WINDOW + 1;

/** A total plus per-second counts in a ring; `secs` says which second each slot currently holds. */
class Series {
  total = 0;
  readonly counts = new Array<number>(SLOTS).fill(0);
  readonly secs = new Array<number>(SLOTS).fill(-1);

  record(second: number): void {
    const slot = second % SLOTS;
    if (this.secs[slot] !== second) {
      this.secs[slot] = second;
      this.counts[slot] = 0;
    }
    this.counts[slot] = (this.counts[slot] ?? 0) + 1;
    this.total += 1;
  }

  /** The 60 seconds before `nowSecond`, oldest first. The running second is not part of it. */
  buckets(nowSecond: number): number[] {
    const out: number[] = [];
    for (let s = nowSecond - WINDOW; s < nowSecond; s++) {
      const slot = ((s % SLOTS) + SLOTS) % SLOTS;
      out.push(this.secs[slot] === s ? (this.counts[slot] ?? 0) : 0);
    }
    return out;
  }
}

function rateOf(buckets: number[]): number {
  let sum = 0;
  for (const n of buckets.slice(-RATE_SECONDS)) sum += n;
  return sum / RATE_SECONDS;
}

/**
 * Message counts the emulator does not keep: a total since start and the last 60 completed seconds,
 * overall and per topic. The clock is an argument so tests need no timers. Memory is fixed per topic.
 */
export class StatsAggregator {
  readonly #overall = new Series();
  // A Map, not an object: a topic may be called "constructor" or "__proto__".
  readonly #topics = new Map<string, Series>();

  record(topicId: string, nowMs: number = Date.now()): void {
    const second = Math.floor(nowMs / 1000);
    this.#overall.record(second);
    let series = this.#topics.get(topicId);
    if (!series) {
      series = new Series();
      this.#topics.set(topicId, series);
    }
    series.record(second);
  }

  /** Forgets a topic's history. The overall total keeps what was counted. */
  drop(topicId: string): void {
    this.#topics.delete(topicId);
  }

  snapshot(subscriptionCount: number, nowMs: number = Date.now()): StatsDto {
    const nowSecond = Math.floor(nowMs / 1000);
    const buckets = this.#overall.buckets(nowSecond);
    const topics: TopicStatsDto[] = [...this.#topics]
      .map(([id, series]) => {
        const b = series.buckets(nowSecond);
        return { id, total: series.total, rate: rateOf(b), buckets: b };
      })
      .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    return {
      at: new Date(nowMs).toISOString(),
      subscriptionCount,
      observed: this.#overall.total,
      rate: rateOf(buckets),
      buckets,
      topics,
    };
  }
}
