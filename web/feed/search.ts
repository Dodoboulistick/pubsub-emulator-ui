/** The search params of the feed routes, all optional and all part of a shareable URL. */
export type FeedSearch = {
  /** Search text. */
  q?: string;
  /** Topic ids, comma separated (All topics only). */
  topics?: string;
  /** Seq of the selected message. */
  m?: number;
};

const MAX_SEQ_DIGITS = 15;

/**
 * The router parses a value that looks like JSON, so `q=123` arrives as the number 123 and `q=true` as a
 * boolean. Text is turned back into text; anything that is not a plain value is dropped.
 */
export function parseFeedSearch(raw: Record<string, unknown>): FeedSearch {
  const out: FeedSearch = {};
  const text = (v: unknown): string | undefined => {
    if (typeof v === 'string') return v;
    if (typeof v === 'number' || typeof v === 'boolean') return String(v);
    if (Array.isArray(v) && v.every((x) => typeof x === 'string' || typeof x === 'number')) {
      return v.map(String).join(',');
    }
    return undefined;
  };
  const q = text(raw.q);
  if (q !== undefined && q !== '') out.q = q;
  const topics = text(raw.topics);
  if (topics?.split(',').some((t) => t !== '')) out.topics = topics;
  const m = raw.m;
  const digits = typeof m === 'number' ? String(m) : typeof m === 'string' ? m : '';
  if (/^[1-9]\d*$/.test(digits) && digits.length <= MAX_SEQ_DIGITS) out.m = Number(digits);
  return out;
}

/** The topic ids of a `topics` param; null means no topic filter. */
export function topicsOf(topics: string | undefined): string[] | null {
  if (topics === undefined) return null;
  const list = topics.split(',').filter((t) => t !== '');
  return list.length > 0 ? list : null;
}
