import React, { createElement, isValidElement, type ReactElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { Locale } from '@/lib/i18n/config';
import { createTranslator } from '@/lib/i18n/translate';
import { INBOX_HREF, unreadHref } from '../links';
import type { ExtraViewProps, LinesView } from '../other-views';

// The skeleton is drawn on the server, whose words read the locale cookie: Hebrew here, without a request.
vi.mock('@/lib/i18n/server', () => ({
  getT: async (ns: Parameters<typeof createTranslator>[1]) => createTranslator('he', ns),
}));

// The JSX compiles to React.createElement (classic runtime in vitest): set React first, then import what draws.
(globalThis as unknown as { React?: typeof React }).React = React;
const { ExtraView } = await import('../other-views');
const { RegisterSkeleton } = await import('../register-skeleton');
const { I18nProvider } = await import('@/lib/i18n/client');

/**
 * INV-02 · the two lists that are not a place of the month, as they are drawn (SPEC §3.8): the invoices to complete
 * and the documents that came in; and the list's shape while the month is read (SPEC §3.2).
 */

/* ── Drawing, and reading the markup (there is no DOM here) ───────────────────────────────────── */

const nothing = () => undefined;

type Row = LinesView['rows'][number];

/** An invoice whose reading failed. */
const failed = (over: Partial<Row> = {}): Row => ({
  id: 'invoice-1',
  supplier: 'ספק א',
  meta: '29.10.2026 · T-1001',
  held: false,
  reason: 'הקריאה נכשלה',
  chips: [],
  open: 'להשלמת השורות',
  ...over,
});
/** An invoice that is held for a check, for two reasons. */
const held = (over: Partial<Row> = {}): Row => ({
  id: 'invoice-2',
  supplier: 'Supplier B',
  meta: '27.10.2026 · T-1002',
  held: true,
  reason: null,
  chips: ['נראה כמו קבלה', 'הסכומים לא מסתדרים'],
  open: 'לבדיקה',
  ...over,
});
const linesOf = (...rows: Row[]): LinesView => ({ count: rows.length, rows });

const viewProps = (over: Partial<ExtraViewProps> = {}): ExtraViewProps => ({
  view: 'lines',
  lines: linesOf(failed(), held()),
  more: { lines: 2, intake: { count: 5 } },
  onView: nothing,
  onRetry: nothing,
  ...over,
});

const markupOf = (part: ReactElement, locale: Locale = 'he') =>
  renderToStaticMarkup(createElement(I18nProvider, { locale } as Parameters<typeof I18nProvider>[0], part));
const view = (over: Partial<ExtraViewProps> = {}, locale?: Locale) => markupOf(createElement(ExtraView, viewProps(over)), locale);
const list = (...rows: Row[]) => view({ lines: linesOf(...rows) });

/** Every element with this attribute, as its markup from its tag to its end. */
function all(html: string, attribute: string): string[] {
  return [...html.matchAll(/<(\w+)[^<>]*>/g)]
    .filter(([tag]) => tag.includes(` ${attribute}`))
    .map(({ 1: name, index }) => {
      let depth = 0;
      for (const tag of html.slice(index).matchAll(new RegExp(`<(/?)${name}\\b[^<>]*>`, 'g'))) {
        depth += tag[1] ? -1 : 1;
        if (depth === 0) return html.slice(index, index + tag.index + tag[0].length);
      }
      return html.slice(index);
    });
}
/** The one element with this attribute; none, or two, fails the test. */
function only(html: string, attribute: string): string {
  const [found, ...more] = all(html, attribute);
  if (!found || more.length > 0) throw new Error(`${found ? 1 + more.length : 'no'} elements with ${attribute}`);
  return found;
}
const words = (html: string) =>
  [...html.matchAll(/>([^<>]+)</g)]
    .map(([, text = '']) => text.trim())
    .filter(Boolean)
    .join(' ');

const LIST = 'data-testid="register-lines"';
const ROW = 'data-testid="register-lines-row"';
const REASONS = 'data-testid="register-lines-reasons"';
const EMPTY = 'data-testid="register-lines-empty"';
const GROUP = 'role="group"';
const BACK = 'data-fk="whole-month"';
/** The icon and the pill of a read that failed are amber; a check that waits is grey. */
const amber = (html: string) => /text-warn/.test(html);

interface Made {
  onClick?: () => void;
  children?: ReactNode;
  [name: string]: unknown;
}

const plain = (node: ReactNode): string =>
  Array.isArray(node) ? node.map(plain).join('') : isValidElement<Made>(node) ? plain(node.props.children) : typeof node === 'string' ? node : '';

/** The props of the button that says so: a static markup has no handlers. Walked inside a render, where hooks work. */
function button(over: Partial<ExtraViewProps>, label: string): Made {
  const found: Made[] = [];
  const walk = (node: ReactNode): void => {
    if (Array.isArray(node)) return node.forEach(walk);
    if (!isValidElement<Made>(node)) return;
    const { type, props } = node;
    if (props.onClick && plain(props.children).startsWith(label)) found.push(props);
    else walk(typeof type === 'function' ? (type as (props: Made) => ReactNode)(props) : props.children);
  };
  function Walk() {
    walk(createElement(ExtraView, viewProps(over)));
    return null;
  }
  markupOf(createElement(Walk));
  if (!found[0]) throw new Error(`no button "${label}"`);
  return found[0];
}

/* ── Both lists ───────────────────────────────────────────────────────────────────────────────── */

describe.each(['lines', 'intake'] as const)('the head of ?view=%s', (which) => {
  it('is the screen’s one title, which takes the focus, and the way back to the month', () => {
    const html = view({ view: which });
    expect(html.match(/<h1[^<>]*>[^<>]*/g)).toEqual([expect.stringMatching(/^<h1 tabindex="-1" .*>חשבוניות$/i)]);
    expect(words(only(html, BACK))).toBe('לכל חשבוניות החודש');

    const onView = vi.fn();
    button({ view: which, onView }, 'לכל חשבוניות החודש').onClick?.();
    expect(onView.mock.calls).toEqual([[null]]);
  });

  it('has the buttons of the two lists, the one on the screen pressed', () => {
    const group = only(view({ view: which }), GROUP);
    expect(group).toContain('aria-label="רשימות נוספות"');
    expect(all(group, 'type="button"').map(words)).toEqual(['להשלמת שורות 2', 'נכנסות 5']);
    expect(only(group, 'aria-pressed="true"')).toContain(`data-fk="extra-${which}"`);
  });

  it('a second press goes back to the month, the other button to the other list', () => {
    const onView = vi.fn();
    button({ view: which, onView }, 'להשלמת שורות').onClick?.();
    button({ view: which, onView }, 'נכנסות').onClick?.();
    expect(onView.mock.calls).toEqual(which === 'lines' ? [[null], ['intake']] : [['lines'], [null]]);
  });

  it('has no month’s sum: no ₪ stands here', () => {
    expect(view({ view: which })).not.toContain('₪');
  });
});

/** The words of a filled button of the kit (`Button`): white on a strong ground. */
const FILLED = 'text-on-bold';

it.each<[string, Partial<ExtraViewProps>]>([
  ['the invoices to complete', {}],
  ['none of them', { lines: linesOf() }],
  ['a read that failed', { lines: null }],
  ['the documents that came in', { view: 'intake' }],
])('%s: no filled button, the screen’s one is the opening "להחלטה"', (_what, over) => {
  expect(view(over)).not.toContain(FILLED);
});

/* ── Invoices to complete ─────────────────────────────────────────────────────────────────────── */

describe('?view=lines, the invoices that wait for a person', () => {
  it('a row is one link: whose and which, why it waits, what a press does', () => {
    const html = list(failed(), held());
    expect(only(html, LIST)).toMatch(/^<ul aria-label="חשבוניות שממתינות לכם"/);
    const rows = all(html, ROW);
    expect(rows.map((row) => /href="([^"]*)"/.exec(row)?.[1]?.replaceAll('&amp;', '&'))).toEqual([unreadHref('invoice-1'), unreadHref('invoice-2')]);
    expect(rows.map(words)).toEqual([
      'ספק א 29.10.2026 · T-1001 הקריאה נכשלה להשלמת השורות',
      'Supplier B 27.10.2026 · T-1002 נראה כמו קבלה הסכומים לא מסתדרים לבדיקה',
    ]);
  });

  it('a read that failed is amber; a check that waits is grey, with each reason in a chip', () => {
    expect(amber(list(failed()))).toBe(true);
    expect(all(list(failed()), REASONS)).toEqual([]);

    expect(amber(list(held()))).toBe(false);
    expect(words(only(list(held()), REASONS))).toBe('נראה כמו קבלה הסכומים לא מסתדרים');
  });

  it('a failed read that also has open questions says both', () => {
    const html = list(failed({ chips: ['ספק לא מוכר'] }));
    expect(words(only(html, ROW))).toContain('הקריאה נכשלה ספק לא מוכר');
    expect(words(only(html, REASONS))).toBe('ספק לא מוכר');
  });

  it('a name is read as it is written, a date and a number from left to right', () => {
    const html = list(failed());
    expect(html).toContain('<bdi lang="he" dir="auto">ספק א</bdi>');
    expect(all(html, 'dir="ltr"').map(words)).toEqual(expect.arrayContaining(['29.10.2026', 'T-1001']));
    // A Hebrew name keeps to the start of its line in English: the block around it has no direction of its own.
    expect(html).toMatch(/<span class="block text-row-title[^<>]*><bdi/);
  });

  it('nothing waits: says so, with no list; its button stays while it is the list on the screen', () => {
    const html = view({ lines: linesOf(), more: { lines: 0, intake: null } });
    expect(words(only(html, EMPTY))).toBe('אין חשבוניות שממתינות כל החשבוניות נקראו ואין חשבונית שעצרנו לבדיקה.');
    expect(all(html, LIST)).toEqual([]);
    expect(all(only(html, GROUP), 'type="button"').map(words)).toEqual(['להשלמת שורות']);
  });

  it('a read of the list that failed is no "nothing waits": says so, and tries again', () => {
    const over = { lines: null, more: { lines: null, intake: null } };
    const html = view(over);
    expect(words(html)).toContain('לא הצלחנו לטעון את החשבוניות. נסו שוב');
    expect([EMPTY, LIST].flatMap((hook) => all(html, hook))).toEqual([]);

    const onRetry = vi.fn();
    button({ ...over, onRetry }, 'נסו שוב').onClick?.();
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it('speaks English around the words it is given', () => {
    const html = view({ lines: linesOf() }, 'en');
    expect(words(html)).toBe(
      'Invoices All invoices of the month Lines to complete 2 Incoming 5 No invoices waiting Every invoice was read and none is held for review.',
    );
    expect(view({ lines: linesOf(held()) }, 'en')).toContain('aria-label="Invoices waiting for you"');
  });
});

/* ── Documents that came in ───────────────────────────────────────────────────────────────────── */

describe('?view=intake, the documents that came in', () => {
  it('says where they are, with one link to the inbox and no list of its own', () => {
    const html = view({ view: 'intake' });
    expect(html.match(/<a [^<>]*>[^<>]*/g)).toEqual([expect.stringContaining(`href="${INBOX_HREF}"`)]);
    expect(words(html)).toMatch(/לתיבה הנכנסת$/);
    expect([LIST, ROW, EMPTY].flatMap((hook) => all(html, hook))).toEqual([]);
  });
});

/* ── While the month is read ──────────────────────────────────────────────────────────────────── */

describe('the skeleton of the list', () => {
  it('says that it loads and has no title: the shell would give that one the focus, and lose it', async () => {
    const html = renderToStaticMarkup(await RegisterSkeleton());
    expect(html).toMatch(/^<div role="status" aria-label="טוען" data-testid="register-loading"/);
    expect(html).not.toMatch(/<h\d/);
    expect(words(html)).toBe('');
  });

  it('every bar waits its second, also with reduced motion, and none is read out', async () => {
    const html = renderToStaticMarkup(await RegisterSkeleton());
    const bars = all(html, 'aria-hidden="true"');
    // Title, month, search · sentence, button · six cards · count, supplier · the table's head · eight rows.
    expect(bars).toHaveLength(3 + 2 + 6 + 2 + 1 + 8);
    for (const bar of bars) {
      expect(bar).toContain('transition-delay:var(--dur-skeleton-wait');
      expect(bar).toContain('motion-essential');
      expect(bar).toContain('motion-reduce:duration-0');
    }
  });
});
