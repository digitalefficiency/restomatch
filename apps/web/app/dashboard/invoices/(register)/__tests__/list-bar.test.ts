import React, { createElement, isValidElement, type ReactElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { Locale } from '@/lib/i18n/config';
import { columnsShown, registerColumns } from '../columns';
import { NO_SUPPLIER, type SupplierOption } from '../filter';
import type { ListBarProps } from '../list-bar';
import type { MoreLists } from '../other-views';
import { context } from './make-row';

// The JSX compiles to React.createElement (classic runtime in vitest): set React first, then import what draws.
(globalThis as unknown as { React?: typeof React }).React = React;
const { ListBar } = await import('../list-bar');
const { I18nProvider } = await import('@/lib/i18n/client');

/**
 * INV-02 · the bar under the cards as it is drawn (SPEC §3.5, §3.8): what it counts, the two lists that are not a
 * place, the table's menus and the supplier filter, and which of them go in a month with no invoice or beside an
 * open summary.
 */

/* ── Drawing, and reading the markup (there is no DOM here) ───────────────────────────────────── */

const nothing = () => undefined;

const SUPPLIERS: SupplierOption[] = [
  { id: 'supplier-a', name: 'ספק א' },
  { id: 'supplier-b', name: 'Supplier B' },
  { id: NO_SUPPLIER, name: null },
];
const NO_INVOICE = { desk: null, phone: null };
const NO_LIST: MoreLists = { lines: 0, intake: null };

const barProps = (over: Partial<ListBarProps> = {}): ListBarProps => ({
  count: { desk: 'כל 37 החשבוניות של החודש', phone: 'מוצגות 8 מתוך 37' },
  view: null,
  onView: nothing,
  more: { lines: 3, intake: { count: 2 } },
  summaryOpen: false,
  columns: registerColumns(context()),
  columnsShown: columnsShown(null),
  onColumns: nothing,
  density: 'default',
  onDensity: nothing,
  onExport: nothing,
  suppliers: SUPPLIERS,
  supplier: null,
  onSupplier: nothing,
  ...over,
});

const markupOf = (part: ReactElement, locale: Locale = 'he') =>
  renderToStaticMarkup(createElement(I18nProvider, { locale } as Parameters<typeof I18nProvider>[0], part));
const bar = (over: Partial<ListBarProps> = {}, locale?: Locale) => markupOf(createElement(ListBar, barProps(over)), locale);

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

const COUNT = 'data-testid="register-count"';
const SUPPLIER = 'data-testid="register-supplier"';
const GROUP = 'role="group"';
const LINES = 'data-fk="extra-lines"';
const INTAKE = 'data-fk="extra-intake"';
const BACK = 'data-fk="clear-view"';
/** The three menus of the table, closed. */
const menus = (html: string) => all(html, 'aria-expanded="false"').map(words);
const hairlines = (html: string) => all(html, 'aria-hidden="true"').filter((el) => el.startsWith('<span') && el.includes('border-line-rule'));

interface Made {
  onClick?: () => void;
  onChange?: (e: { target: { value: string } }) => void;
  children?: ReactNode;
  [name: string]: unknown;
}

/** The props of the element with this name: a static markup has no handlers. Walked inside a render, where hooks work. */
function made(over: Partial<ListBarProps>, name: string, value: string): Made {
  const found: Made[] = [];
  const walk = (node: ReactNode): void => {
    if (Array.isArray(node)) return node.forEach(walk);
    if (!isValidElement<Made>(node)) return;
    const { type, props } = node;
    if (props[name] === value) found.push(props);
    else if (typeof type === 'function') walk((type as (props: Made) => ReactNode)(props));
    else walk(props.children);
  };
  function Walk() {
    walk(createElement(ListBar, barProps(over)));
    return null;
  }
  markupOf(createElement(Walk));
  if (!found[0]) throw new Error(`no element with ${name}="${value}"`);
  return found[0];
}

/* ── The bar ──────────────────────────────────────────────────────────────────────────────────── */

describe('the bar under the cards', () => {
  it('counts what is shown: one line for a desk, one for a phone', () => {
    const [desk = '', phone = '', ...more] = all(bar(), COUNT);
    expect([desk, phone].map(words)).toEqual(['כל 37 החשבוניות של החודש', 'מוצגות 8 מתוך 37']);
    expect(desk).toContain('max-lg:hidden');
    expect(phone).toContain('lg:hidden');
    expect(more).toEqual([]);
  });

  it('stands in the order in which it is read, the supplier filter last', () => {
    const html = bar({ view: 'noAllocation' });
    const parts = [COUNT, BACK, LINES, INTAKE, 'עמודות', 'צפיפות', 'ייצוא', SUPPLIER].map((part) => html.indexOf(part));
    expect(parts).not.toContain(-1);
    expect(parts).toEqual([...parts].sort((a, b) => a - b));
  });

  it('a month with no invoice has nothing to count, to arrange or to filter; the other lists stay', () => {
    const html = bar({ count: NO_INVOICE, suppliers: [] });
    expect(all(html, COUNT)).toEqual([]);
    expect(menus(html)).toEqual([]);
    expect(html).not.toContain('<select');
    expect(words(only(html, GROUP))).toBe('להשלמת שורות 3 נכנסות 2');
    expect(hairlines(html)).toEqual([]);
  });

  it('with nothing to say it is not there', () => {
    expect(bar({ count: NO_INVOICE, more: NO_LIST, suppliers: [] })).toBe('');
  });

  it('beside an open summary the menus make room; the count, the lists and the supplier stay', () => {
    expect(menus(bar())).toEqual(['עמודות', 'צפיפות', 'ייצוא']);
    const html = bar({ summaryOpen: true });
    expect(menus(html)).toEqual([]);
    expect(all(html, COUNT)).toHaveLength(2);
    expect(all(html, LINES)).toHaveLength(1);
    expect(all(html, SUPPLIER)).toHaveLength(1);
  });

  it('speaks English, and leaves a supplier’s name as it is', () => {
    const html = bar({ view: 'noAllocation', count: { desk: 'All 37 invoices of the month', phone: 'Showing 8 of 37' } }, 'en');
    expect(only(html, GROUP)).toContain('aria-label="More lists"');
    expect(words(only(html, GROUP))).toBe('Lines to complete 3 Incoming 2');
    expect(menus(html)).toEqual(['Columns', 'Density', 'Export']);
    expect(only(html, SUPPLIER)).toContain('aria-label="Filter by supplier"');
    expect(words(html).match(/[א-ת].*[א-ת]/g)).toEqual(['ספק א']);
  });
});

/* ── An old address ───────────────────────────────────────────────────────────────────────────── */

describe('?view=noAllocation, which has no card', () => {
  it.each([
    ['', {}],
    [', also in a month with no invoice', { count: NO_INVOICE, more: NO_LIST, suppliers: [] }],
  ])('has its name and the way back%s', (_when, over) => {
    const html = bar({ view: 'noAllocation', ...over });
    expect(html).toContain('ללא מספר הקצאה');
    expect(words(only(html, BACK))).toBe('לכל חשבוניות החודש');
  });

  it('goes back to the whole month', () => {
    const onView = vi.fn();
    made({ view: 'noAllocation', onView }, 'data-fk', 'clear-view').onClick?.();
    expect(onView.mock.calls).toEqual([[null]]);
  });

  it.each([null, 'ok', 'review'] as const)('is not named under %s', (view) => {
    expect(all(bar({ view }), BACK)).toEqual([]);
    expect(bar({ view })).not.toContain('ללא מספר הקצאה');
  });
});

/* ── The lists that are not a place ───────────────────────────────────────────────────────────── */

describe('"להשלמת שורות" and "נכנסות"', () => {
  it.each<[string, MoreLists, string[]]>([
    ['each says how many it holds', { lines: 3, intake: { count: 2 } }, ['להשלמת שורות 3', 'נכנסות 2']],
    ['a number that could not be read is left out', { lines: null, intake: { count: null } }, ['להשלמת שורות', 'נכנסות']],
    ['nothing to complete: that list goes, and an empty inbox has no zero', { lines: 0, intake: { count: 0 } }, ['נכנסות']],
    ['no channel brings documents in: the inbox is not offered', { lines: 3, intake: null }, ['להשלמת שורות 3']],
  ])('%s', (_what, more, buttons) => {
    const html = bar({ more });
    expect(all(only(html, GROUP), 'type="button"').map(words)).toEqual(buttons);
    expect(hairlines(html)).toHaveLength(1);
  });

  it('neither to offer: no group, and no line before it', () => {
    const html = bar({ more: NO_LIST });
    expect(all(html, GROUP)).toEqual([]);
    expect(hairlines(html)).toEqual([]);
    expect(all(html, COUNT)).toHaveLength(2);
  });

  it('are buttons of this screen, none pressed here: no link leaves for the inbox', () => {
    const html = bar();
    expect(html).not.toContain('<a ');
    expect(all(only(html, GROUP), 'aria-pressed="false"')).toHaveLength(2);
  });

  it.each(['lines', 'intake'] as const)('a press opens ?view=%s', (list) => {
    const onView = vi.fn();
    made({ onView }, 'data-fk', `extra-${list}`).onClick?.();
    expect(onView.mock.calls).toEqual([[list]]);
  });
});

/* ── The supplier filter ──────────────────────────────────────────────────────────────────────── */

describe('the supplier filter', () => {
  const options = (html: string) =>
    [...only(html, SUPPLIER).matchAll(/<option value="([^"]*)"([^<>]*)>([^<>]*)</g)].map(([, value, attrs = '', text]) => ({
      value,
      text,
      hebrew: attrs.includes('lang="he"'),
      chosen: attrs.includes('selected'),
    }));

  it('offers all of them, then each of the month, then the invoices whose supplier is not known', () => {
    expect(only(bar(), SUPPLIER)).toContain('aria-label="סינון לפי ספק"');
    expect(options(bar()).map(({ value, text }) => [value, text])).toEqual([
      ['', 'כל הספקים'],
      ['supplier-a', 'ספק א'],
      ['supplier-b', 'Supplier B'],
      [NO_SUPPLIER, 'ספק לא זוהה'],
    ]);
  });

  it('a Hebrew name says its language, and stays at the start of the field in English', () => {
    const html = bar({}, 'en');
    expect(options(html).map(({ text, hebrew }) => [text, hebrew])).toEqual([
      ['All suppliers', false],
      ['ספק א', true],
      ['Supplier B', false],
      ['Supplier not recognised', false],
    ]);
    // A `dir` on the option would move the name to the other side of the closed field.
    expect(only(html, SUPPLIER)).not.toContain('dir=');
  });

  it('shows the supplier in force', () => {
    expect(options(bar()).filter((o) => o.chosen).map((o) => o.value)).toEqual(['']);
    expect(options(bar({ supplier: SUPPLIERS[1] })).filter((o) => o.chosen).map((o) => o.value)).toEqual(['supplier-b']);
  });

  it('hands over the supplier that was picked, or none for all of them', () => {
    const onSupplier = vi.fn();
    const { onChange } = made({ onSupplier }, 'data-testid', 'register-supplier');
    for (const value of ['supplier-b', NO_SUPPLIER, '']) onChange?.({ target: { value } });
    expect(onSupplier.mock.calls).toEqual([[SUPPLIERS[1]], [SUPPLIERS[2]], [null]]);
  });

  it('has one arrow, its own', () => {
    const html = bar();
    expect(only(html, SUPPLIER)).toContain('appearance-none');
    expect(all(html.slice(html.indexOf('</select>')), 'aria-hidden="true"')).toHaveLength(1);
  });
});
