const PAD = 1;

/** Points scaled to the series' own maximum: zero sits on the bottom edge, the maximum on the top. */
export function sparklinePoints(buckets: number[], width: number, height: number): [number, number][] {
  const max = Math.max(0, ...buckets);
  const bottom = height - PAD;
  const span = height - 2 * PAD;
  const step = buckets.length > 1 ? width / (buckets.length - 1) : 0;
  return buckets.map((v, i) => [i * step, max === 0 ? bottom : bottom - (v / max) * span]);
}

/**
 * A tiny inline polyline, one per table row: no Recharts here. It is decoration; the row's text
 * carries the rate, so it is hidden from assistive technology.
 */
export function Sparkline({
  buckets,
  width = 96,
  height = 24,
}: {
  buckets: number[];
  width?: number;
  height?: number;
}) {
  const points = sparklinePoints(buckets, width, height)
    .map(([x, y]) => `${Math.round(x * 100) / 100},${Math.round(y * 100) / 100}`)
    .join(' ');
  return (
    <svg
      width={width}
      height={height}
      viewBox={`0 0 ${width} ${height}`}
      aria-hidden="true"
      focusable="false"
      className="block"
    >
      <polyline
        points={points}
        fill="none"
        strokeWidth={1.5}
        strokeLinejoin="round"
        strokeLinecap="round"
        className="stroke-primary"
      />
    </svg>
  );
}
