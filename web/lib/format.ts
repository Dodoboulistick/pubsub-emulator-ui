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
