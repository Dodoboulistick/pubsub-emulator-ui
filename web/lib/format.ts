const exact = new Intl.NumberFormat('en-US');
const compact = new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 1 });

/** `0 messages`, `1 message`, `2 messages`: singular only for exactly 1. */
export function formatCount(n: number, noun: string): string {
  return `${exact.format(n)} ${noun}${n === 1 ? '' : 's'}`;
}

/** Exact up to 9,999, then `12.4K`. The exact value belongs in a tooltip. */
export function formatCompact(n: number): string {
  return n > 9999 ? compact.format(n) : exact.format(n);
}

/** One decimal below 10 (`0.4`), none from 10 up (`12`), and a plain `0`. */
export function formatRate(rate: number): string {
  const tenth = Math.round(rate * 10) / 10;
  if (tenth >= 10) return String(Math.round(rate));
  return tenth === 0 ? '0' : tenth.toFixed(1);
}

const pad = (n: number) => String(n).padStart(2, '0');

/** Local 24 hour `HH:mm:ss`. */
export function formatTime(iso: string): string {
  const d = new Date(iso);
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

const pad3 = (n: number) => String(n).padStart(3, '0');

/** Local 24 hour `HH:mm:ss.SSS`, for feed rows. */
export function formatTimeMs(iso: string): string {
  const d = new Date(iso);
  return `${formatTime(iso)}.${pad3(d.getMilliseconds())}`;
}

/** Local `yyyy-MM-dd HH:mm:ss.SSS`, for the message drawer. */
export function formatDateTimeMs(iso: string): string {
  const d = new Date(iso);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${formatTimeMs(iso)}`;
}

/** `148 B`, `2.1 KB`, `2 KB`, `1.5 MB`: one decimal, dropped when it is zero. */
export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  const unit = (value: number, suffix: string) => `${String(Math.round(value * 10) / 10)} ${suffix}`;
  if (n < 1024 * 1024) return unit(n / 1024, 'KB');
  return unit(n / (1024 * 1024), 'MB');
}

/** The first 8 characters of an id, with an ellipsis when something was cut. */
export function shortId(id: string): string {
  return id.length > 8 ? `${id.slice(0, 8)}\u2026` : id;
}

/** `10 s`, and whole days as `1 day` or `31 days`. A number that is not a whole count of seconds is rounded. */
export function formatDuration(seconds: number): string {
  const n = Math.round(seconds);
  if (n > 0 && n % 86_400 === 0) {
    const days = n / 86_400;
    return `${days} day${days === 1 ? '' : 's'}`;
  }
  return `${exact.format(n)} s`;
}
