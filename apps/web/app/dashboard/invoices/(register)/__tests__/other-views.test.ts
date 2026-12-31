import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { control, lostSpaces, markupOf, nothing, onPaper, parse, piece, pieces, tagged, textIn, tidy, wordsIn } from './markup';
import type { Locale } from '@/lib/i18n/config';
import { createTranslator } from '@/lib/i18n/translate';
import { INBOX_HREF, unreadHref } from '../links';
import { ExtraView, type ExtraViewProps, type LinesView } from '../other-views';
import { RegisterSkeleton } from '../register-skeleton';

// The skeleton is drawn on the server, whose words read the locale cookie: Hebrew here, without a request.
vi.mock('@/lib/i18n/server', () => ({
  getT: async (ns: Parameters<typeof createTranslator>[1]) => createTranslator('he', ns),
}));

/**
 * INV-02 · the two lists that are not a place of the month, as they are drawn (SPEC §3.8): the invoices to complete
 * and the documents that came in; and the list's shape while the month is read (SPEC §3.2).
 */

/* ── Drawing ──────────────────────────────────────────────────────────────────────────────────── */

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
  older: false,
  more: { lines: 2, intake: { count: 5 } },
  onView: nothing,
  onRetry: nothing,
  ...over,
});

const view = (over: Partial<ExtraViewProps> = {}, locale?: Locale) => markupOf(createElement(ExtraView, viewProps(over)), locale);
const list = (...rows: Row[]) => view({ lines: linesOf(...rows) });

const LIST = 'data-testid="register-lines"';
const ROW = 'data-testid="register-lines-row"';
const REASONS = 'data-testid="register-lines-reasons"';
const EMPTY = 'data-testid="register-lines-empty"';
const GROUP = 'role="group"';
const BACK = 'data-fk="whole-month"';
/** The icon and the pill of a read that failed are amber; a check that waits is grey. */
const amber = (html: string) => /text-warn/.test(html);

/** What a press on the control with these words does. */
const press = (over: Partial<ExtraViewProps>, words: string) => control(createElement(ExtraView, viewProps(over)), words).onClick?.();

/* ── Both lists ───────────────────────────────────────────────────────────────────────────────── */

describe.each(['lines', 'intake'] as const)('the head of ?view=%s', (which) => {
  it('is the screen’s one title, which takes the focus, and the way back to the month', () => {
    const html = view({ view: which });
    expect(html.match(/<h1[^<>]*>[^<>]*/g)).toEqual([expect.stringMatching(/^<h1 tabindex="-1" .*>חשבוניות$/i)]);
    expect(wordsIn(piece(html, BACK))).toBe('לכל חשבוניות החודש');

    const onView = vi.fn();
    press({ view: which, onView }, 'לכל חשבוניות החודש');
    expect(onView.mock.calls).toEqual([[null]]);
  });

  it('has the buttons of the two lists, the one on the screen pressed', () => {
    const group = piece(view({ view: which }), GROUP);
    expect(group).toContain('aria-label="רשימות נוספות"');
    expect(pieces(group, 'type="button"').map(wordsIn)).toEqual(['להשלמת שורות 2', 'נכנסות 5']);
    expect(piece(group, 'aria-pressed="true"')).toContain(`data-fk="extra-${which}"`);
  });

  it('a second press goes back to the month, the other button to the other list', () => {
    const onView = vi.fn();
    press({ view: which, onView }, 'להשלמת שורות');
    press({ view: which, onView }, 'נכנסות');
    expect(onView.mock.calls).toEqual(which === 'lines' ? [[null], ['intake']] : [['lines'], [null]]);
  });

  it.each(['he', 'en'] as const)('loses no space between two texts (%s)', (locale) => {
    expect(lostSpaces(createElement(ExtraView, viewProps({ view: which })), locale)).toEqual([]);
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
    expect(piece(html, LIST)).toMatch(/^<ul aria-label="חשבוניות שממתינות לכם"/);
    const rows = pieces(html, ROW);
    expect(rows.map((row) => /href="([^"]*)"/.exec(row)?.[1]?.replaceAll('&amp;', '&'))).toEqual([unreadHref('invoice-1'), unreadHref('invoice-2')]);
    expect(rows.map(wordsIn)).toEqual([
      'ספק א 29.10.2026 · T-1001 הקריאה נכשלה להשלמת השורות',
      'Supplier B 27.10.2026 · T-1002 נראה כמו קבלה הסכומים לא מסתדרים לבדיקה',
    ]);
  });

  it('a read that failed is amber; a check that waits is grey, with each reason in a chip', () => {
    expect(amber(list(failed()))).toBe(true);
    expect(pieces(list(failed()), REASONS)).toEqual([]);

    expect(amber(list(held()))).toBe(false);
    expect(wordsIn(piece(list(held()), REASONS))).toBe('נראה כמו קבלה הסכומים לא מסתדרים');
  });

  it('a failed read that also has open questions says both', () => {
    const html = list(failed({ chips: ['ספק לא מוכר'] }));
    expect(wordsIn(piece(html, ROW))).toContain('הקריאה נכשלה ספק לא מוכר');
    expect(wordsIn(piece(html, REASONS))).toBe('ספק לא מוכר');
  });

  it('a name is read as it is written, a date and a number from left to right', () => {
    const html = list(failed());
    expect(html).toContain('<bdi lang="he" dir="auto">ספק א</bdi>');
    expect(pieces(html, 'dir="ltr"').map(wordsIn)).toEqual(expect.arrayContaining(['29.10.2026', 'T-1001']));
    // A Hebrew name keeps to the start of its line in English: the block around it has no direction of its own.
    expect(html).toMatch(/<span class="block text-row-title[^<>]*><bdi/);
  });

  it('nothing waits: says so, with no list; its button stays while it is the list on the screen', () => {
    const html = view({ lines: linesOf(), more: { lines: 0, intake: null } });
    expect(wordsIn(piece(html, EMPTY))).toBe('אין חשבוניות שממתינות כל החשבוניות נקראו ואין חשבונית שעצרנו לבדיקה.');
    expect(pieces(html, LIST)).toEqual([]);
    expect(pieces(piece(html, GROUP), 'type="button"').map(wordsIn)).toEqual(['להשלמת שורות 0']);
  });

  it('a read of the list that failed is no "nothing waits": says so, and tries again', () => {
    const over = { lines: null, more: { lines: null, intake: null } };
    const html = view(over);
    expect(wordsIn(html)).toContain('לא הצלחנו לטעון את החשבוניות. נסו שוב');
    expect([EMPTY, LIST].flatMap((hook) => pieces(html, hook))).toEqual([]);

    const onRetry = vi.fn();
    press({ ...over, onRetry }, 'נסו שוב');
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it('one that could not be read again stays, with a line above it that says so, and tries again', () => {
    const html = view({ older: true });
    expect(pieces(html, ROW)).toHaveLength(2);
    expect(wordsIn(html.slice(0, html.indexOf(LIST)))).toMatch(/ הרשימה לא התעדכנה\. נסו שוב$/);
    // Quiet: the list is all there. The red one is for a list that is not.
    expect([html, view({ lines: null })].map((drawn) => /data-banner="(\w+)"/.exec(drawn)?.[1])).toEqual(['neutral', 'danger']);

    const onRetry = vi.fn();
    press({ older: true, onRetry }, 'נסו שוב');
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it('on paper that line stands without its button', () => {
    const line = parse(view({ older: true }));
    expect(textIn(onPaper(line))).toContain('הרשימה לא התעדכנה.');
    expect(tagged(onPaper(line), 'button').map((button) => tidy(textIn(button)))).not.toContain('נסו שוב');
    expect(tagged(line, 'button').map((button) => tidy(textIn(button)))).toContain('נסו שוב');
  });

  it('speaks English around the words it is given', () => {
    const html = view({ lines: linesOf() }, 'en');
    expect(wordsIn(html)).toBe(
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
    expect(wordsIn(html)).toMatch(/לתיבה הנכנסת$/);
    expect([LIST, ROW, EMPTY].flatMap((hook) => pieces(html, hook))).toEqual([]);
  });
});

/* ── While the month is read ──────────────────────────────────────────────────────────────────── */

describe('the skeleton of the list', () => {
  it('says that it loads and has no title: the shell would give that one the focus, and lose it', async () => {
    const html = renderToStaticMarkup(await RegisterSkeleton());
    expect(html).toMatch(/^<div role="status" aria-label="טוען" data-testid="register-loading"/);
    expect(html).not.toMatch(/<h\d/);
    expect(wordsIn(html)).toBe('');
  });

  it('every bar waits its second, also with reduced motion, and none is read out', async () => {
    const html = renderToStaticMarkup(await RegisterSkeleton());
    const bars = pieces(html, 'aria-hidden="true"');
    // Title, month, search · sentence, button · six cards · count, supplier · the table's head · eight rows.
    expect(bars).toHaveLength(3 + 2 + 6 + 2 + 1 + 8);
    for (const bar of bars) {
      expect(bar).toContain('transition-delay:var(--dur-skeleton-wait');
      expect(bar).toContain('motion-essential');
      expect(bar).toContain('motion-reduce:duration-0');
    }
  });
});
