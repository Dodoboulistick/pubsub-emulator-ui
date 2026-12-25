import { readFileSync } from 'node:fs';
import { describe, expect, test } from 'vitest';
import { resolveTheme } from '../web/lib/theme.ts';

describe('resolveTheme', () => {
  test('system follows the OS flag', () => {
    expect(resolveTheme('system', true)).toBe('dark');
    expect(resolveTheme('system', false)).toBe('light');
  });

  test('light and dark win over the OS', () => {
    expect(resolveTheme('light', true)).toBe('light');
    expect(resolveTheme('dark', false)).toBe('dark');
  });

  test('an unknown stored value counts as system', () => {
    expect(resolveTheme('purple', true)).toBe('dark');
    expect(resolveTheme(null, false)).toBe('light');
    expect(resolveTheme(undefined, true)).toBe('dark');
  });
});

const css = readFileSync(new URL('../web/styles.css', import.meta.url), 'utf8');

function block(selector: string): Record<string, string> {
  const start = css.indexOf(`\n${selector} {`);
  const end = css.indexOf('\n}', start);
  const out: Record<string, string> = {};
  for (const m of css.slice(start, end).matchAll(/--([a-z0-9-]+):\s*(#[0-9a-f]{6});/gi)) {
    out[m[1] as string] = m[2] as string;
  }
  return out;
}

function luminance(hex: string): number {
  const channel = (i: number) => {
    const c = Number.parseInt(hex.slice(1 + i * 2, 3 + i * 2), 16) / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(0) + 0.7152 * channel(1) + 0.0722 * channel(2);
}

function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
}

// Every text-on-surface pair of the UI-SPEC Color section. Success is a dot and never text, and destructive
// text sits on the page background only (4.8:1 in light; on the card tint it would fall to 4.4:1).
const PAIRS: [string, string][] = [
  ['foreground', 'background'],
  ['foreground', 'card'],
  ['foreground', 'muted'],
  ['foreground', 'accent'],
  ['foreground', 'sidebar'],
  ['muted-foreground', 'background'],
  ['muted-foreground', 'card'],
  ['muted-foreground', 'muted'],
  ['muted-foreground', 'sidebar'],
  ['primary-foreground', 'primary'],
  ['primary', 'background'],
  ['primary', 'card'],
  ['warning', 'background'],
  ['warning', 'card'],
  ['destructive', 'background'],
  ['sidebar-accent-foreground', 'sidebar-accent'],
  ['popover-foreground', 'popover'],
  // Phase 3: the solid delete button, and muted text in panels and dialogs.
  ['background', 'destructive'],
  ['muted-foreground', 'popover'],
];

describe.each([
  ['light', ':root'],
  ['dark', '.dark'],
])('contrast in the %s theme', (_name, selector) => {
  const tokens = block(selector);

  test('the block defines every token the pairs use', () => {
    for (const [fg, bg] of PAIRS) {
      expect(tokens[fg], fg).toMatch(/^#/);
      expect(tokens[bg], bg).toMatch(/^#/);
    }
  });

  test.each(PAIRS)('%s on %s is at least 4.5:1', (fg, bg) => {
    expect(contrast(tokens[fg] as string, tokens[bg] as string)).toBeGreaterThanOrEqual(4.5);
  });
});
