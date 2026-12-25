import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, test } from 'vitest';
import type { MessageDto } from '../shared/types.ts';
import { TooltipProvider } from '../web/components/ui/tooltip.tsx';
import {
  currentFetched,
  type Detail,
  describeDetail,
  MessageDrawerView,
  PayloadBlock,
  VIEW_STEP,
} from '../web/feed/message-drawer.tsx';
import { decodePayload } from '../web/feed/payload.ts';

const msg = (over: Partial<MessageDto> = {}): MessageDto => ({
  seq: 7,
  topicId: 'orders',
  messageId: 'abcdef123456',
  publishTime: new Date(2026, 11, 22, 14, 2, 11, 42).toISOString(),
  receivedAt: new Date(2026, 11, 22, 14, 2, 11, 90).toISOString(),
  orderingKey: '',
  attributes: {},
  preview: '{"a":1}',
  encoding: 'utf8',
  size: 7,
  truncated: false,
  retained: true,
  ...over,
});

const bytes = (text: string) => new TextEncoder().encode(text);

const detail = (over: Partial<Detail> = {}): Detail => ({
  message: msg(),
  bytes: bytes('{"a":1}'),
  status: 'complete',
  retry: () => {},
  ...over,
});

const render = (d: Detail) =>
  renderToStaticMarkup(
    <TooltipProvider>
      <MessageDrawerView detail={d} onClose={() => {}} />
    </TooltipProvider>,
  );

describe('MessageDrawerView', () => {
  test('shows None for a missing ordering key and attributes, and the real values when present', () => {
    const none = render(detail());
    expect(none).toContain('Ordering key');
    expect(none.match(/>None</g)?.length).toBe(2);
    expect(none).toContain('2026-12-22 14:02:11.042');
    expect(none).toContain('14:02:11.090');
    expect(none).toContain('>orders<');
    expect(none).toContain('abcdef123456');

    const full = render(
      detail({ message: msg({ orderingKey: 'user-7', attributes: { source: 'checkout', trace: 'x y' } }) }),
    );
    expect(full).not.toContain('>None<');
    expect(full).toContain('user-7');
    expect(full).toContain('source');
    expect(full).toContain('checkout');
  });

  test('an empty payload says Empty payload', () => {
    const out = render(detail({ message: msg({ preview: '', size: 0 }), bytes: new Uint8Array(0) }));
    expect(out).toContain('Empty payload');
    expect(out).not.toContain('data-testid="payload-view"');
  });

  test('payload text is escaped, never markup', () => {
    const evil = '<img src=x onerror=alert(1)><script>alert(2)</script>';
    const out = render(detail({ message: msg({ preview: evil, size: evil.length }), bytes: bytes(evil) }));
    expect(out).not.toContain('<img');
    expect(out).not.toContain('<script');
    expect(out).toContain('&lt;img src=x onerror=alert(1)&gt;');
    const attr = render(detail({ message: msg({ attributes: { '"><b>': '<i>x</i>' } }) }));
    expect(attr).not.toContain('<b>');
    expect(attr).not.toContain('<i>');
  });

  test('JSON opens in the pretty view; text and binary open as text and base64 with their notices', () => {
    const json = render(detail());
    expect(json).toContain('aria-label="Payload view"');
    expect(json).not.toContain('Not valid JSON');
    expect(json).toContain('pj-container');

    const textBytes = bytes('plain text');
    const text = render(detail({ message: msg({ preview: 'plain text', size: 10 }), bytes: textBytes }));
    expect(text).toContain('Not valid JSON. Showing as text.');
    expect(text).toContain('plain text');
    // Pretty is disabled, not hidden, with its reason.
    expect(text).toMatch(
      /aria-disabled="true"[^>]*title="Not valid JSON"|title="Not valid JSON"[^>]*aria-disabled="true"/,
    );

    const binary = new Uint8Array([0xff, 0xfe, 0x00, 0x80]);
    const bin = render(
      detail({ message: msg({ preview: '//4AgA==', encoding: 'base64', size: 4 }), bytes: binary }),
    );
    expect(bin).toContain('Binary payload. Showing base64.');
    expect(bin).toContain('//4AgA==');
  });

  test('Text, Base64 and Hex are always selectable', () => {
    const out = render(detail());
    for (const label of ['Pretty', 'Text', 'Base64', 'Hex']) expect(out).toContain(`>${label}</button>`);
    expect(out).not.toContain('aria-disabled="true"');
  });

  test('while the full payload loads the preview stays with a skeleton', () => {
    const out = render(
      detail({
        bytes: undefined,
        status: 'loading',
        message: msg({ preview: 'first part', size: 9000, truncated: true }),
      }),
    );
    expect(out).toContain('first part');
    expect(out).toContain('data-testid="payload-skeleton"');
  });

  test('without the message at all, a loading drawer is skeletons only', () => {
    const out = render({ message: undefined, bytes: undefined, status: 'loading', retry: () => {} });
    expect(out).toContain('data-testid="drawer-skeleton"');
    expect(out).toContain('data-testid="payload-skeleton"');
    expect(out).not.toContain('Try again');
  });

  test('a failed load shows the documented error with Try again and keeps the preview', () => {
    const out = render(
      detail({
        bytes: undefined,
        status: 'error',
        message: msg({ preview: 'first part', size: 9000, truncated: true }),
      }),
    );
    expect(out).toContain('Could not load the full payload. Showing the first 2 KB.');
    expect(out).toContain('Try again');
    expect(out).toContain('first part');
  });

  test('a message that is gone says so and keeps the preview', () => {
    const out = render(
      detail({
        bytes: undefined,
        status: 'gone',
        message: msg({ preview: 'first part', size: 9000, truncated: true }),
      }),
    );
    expect(out).toContain(
      'This message is no longer in memory. The history cap dropped it or the UI server restarted.',
    );
    expect(out).toContain('first part');
    const bare = render({ message: undefined, bytes: undefined, status: 'gone', retry: () => {} });
    expect(bare).toContain('This message is no longer in memory.');
    expect(bare).not.toContain('Try again');
  });

  test('a message too large to keep shows its preview, the truncated badge and the notice', () => {
    const out = render(
      detail({
        bytes: undefined,
        status: 'unretained',
        message: msg({ preview: 'x'.repeat(100), size: 5_000_000, truncated: true, retained: false }),
      }),
    );
    expect(out).toContain('>truncated<');
    expect(out).toContain('Payload truncated at 2 KB. The rest was not kept in memory.');
    expect(out).toContain('x'.repeat(100));
    expect(out).toContain('4.8 MB');
  });
});

describe('describeDetail', () => {
  const m = msg();
  const preview = bytes('{"a":1}');

  test('a complete preview needs no request', () => {
    expect(describeDetail({ seq: 7, message: m, bytes: preview, fetched: null })).toMatchObject({
      status: 'complete',
      needsFetch: false,
    });
  });

  test('an incomplete preview of a kept message is fetched, and shows loading until it answers', () => {
    const big = msg({ size: 9000, truncated: true });
    expect(describeDetail({ seq: 7, message: big, bytes: undefined, fetched: null })).toMatchObject({
      status: 'loading',
      needsFetch: true,
    });
    expect(
      describeDetail({ seq: 7, message: big, bytes: undefined, fetched: { seq: 7, status: 'loading' } })
        .status,
    ).toBe('loading');
  });

  test('a message the server did not keep is never fetched', () => {
    const big = msg({ size: 9000, truncated: true, retained: false });
    expect(describeDetail({ seq: 7, message: big, bytes: undefined, fetched: null })).toMatchObject({
      status: 'unretained',
      needsFetch: false,
    });
  });

  test('a message missing from the buffer is fetched; 404 is gone and other failures are errors', () => {
    expect(describeDetail({ seq: 7, message: undefined, bytes: undefined, fetched: null })).toMatchObject({
      status: 'loading',
      needsFetch: true,
    });
    expect(
      describeDetail({ seq: 7, message: undefined, bytes: undefined, fetched: { seq: 7, status: 'gone' } })
        .status,
    ).toBe('gone');
    expect(
      describeDetail({ seq: 7, message: undefined, bytes: undefined, fetched: { seq: 7, status: 'error' } })
        .status,
    ).toBe('error');
  });

  test('a fetched payload completes the message and ends the request', () => {
    const full = bytes('x'.repeat(9000));
    expect(
      describeDetail({ seq: 7, message: msg({ size: 9000 }), bytes: full, fetched: null }),
    ).toMatchObject({
      status: 'complete',
      needsFetch: false,
    });
  });

  test('no seq means nothing to fetch', () => {
    expect(
      describeDetail({ seq: null, message: undefined, bytes: undefined, fetched: null }).needsFetch,
    ).toBe(false);
  });
});

describe('PayloadBlock', () => {
  test('a text view renders 256 KB first, so a large payload opens at once', () => {
    const decoded = decodePayload(new Uint8Array(1024 * 1024).fill(0x61));
    const out = renderToStaticMarkup(<PayloadBlock decoded={decoded} view="text" />);
    const body = out.slice(out.indexOf('>', out.indexOf('<pre')) + 1, out.lastIndexOf('</pre>'));
    expect(body.length).toBe(VIEW_STEP);
  });

  test('hex renders whole lines within the step', () => {
    const decoded = decodePayload(new Uint8Array(1024 * 1024));
    const out = renderToStaticMarkup(<PayloadBlock decoded={decoded} view="hex" />);
    const body = out.slice(out.indexOf('>', out.indexOf('<pre')) + 1, out.lastIndexOf('</pre>'));
    expect(body.length).toBeLessThanOrEqual(VIEW_STEP);
    expect(body.startsWith('00000000  00 00')).toBe(true);
    expect(body.split('\n').every((line) => line.length === 57)).toBe(true);
  });

  test('a JSON scalar renders without the tree viewer', () => {
    for (const [text, expected] of [
      ['42', '42'],
      ['"x"', '&quot;x&quot;'],
      ['null', 'null'],
    ] as const) {
      const out = renderToStaticMarkup(<PayloadBlock decoded={decodePayload(bytes(text))} view="pretty" />);
      expect(out).toContain(expected);
      expect(out).not.toContain('pj-container');
    }
  });

  test('big integers keep every digit in the pretty view', () => {
    const out = renderToStaticMarkup(
      <PayloadBlock decoded={decodePayload(bytes('{"id":12345678901234567890}'))} view="pretty" />,
    );
    expect(out).toContain('12345678901234567890');
  });
});

describe('untrusted content', () => {
  test('dangerouslySetInnerHTML appears in exactly one file, the vendored chart', () => {
    const hits: string[] = [];
    const walk = (dir: string) => {
      for (const name of readdirSync(dir)) {
        const path = join(dir, name);
        if (statSync(path).isDirectory()) walk(path);
        else if (
          /\.(tsx?|jsx?)$/.test(name) &&
          readFileSync(path, 'utf8').includes('dangerouslySetInnerHTML')
        ) {
          hits.push(path.replace(`${process.cwd()}/`, ''));
        }
      }
    };
    walk(join(process.cwd(), 'web'));
    expect(hits).toEqual(['web/components/ui/chart.tsx']);
  });
});

describe('currentFetched', () => {
  const done = { seq: 7, status: 'done', dto: { ...msg(), data: 'eyJhIjoxfQ==' } } as const;

  test('keeps a payload that belongs to the message shown, or when nothing else is known', () => {
    expect(currentFetched(done, 7, msg())).toBe(done);
    expect(currentFetched(done, 7, undefined)).toBe(done);
    expect(currentFetched(done, 8, undefined)).toBeNull();
    expect(currentFetched(null, 7, msg())).toBeNull();
  });

  test('drops a payload once another message has the same seq, as after a server restart', () => {
    expect(currentFetched(done, 7, msg({ messageId: 'other' }))).toBeNull();
    expect(currentFetched(done, 7, msg({ topicId: 'payments' }))).toBeNull();
    // The emulator restarted too: the same topic and message ID, received at another time.
    expect(currentFetched(done, 7, msg({ receivedAt: new Date(2026, 11, 23).toISOString() }))).toBeNull();
  });
});
