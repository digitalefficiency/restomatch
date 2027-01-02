// The phone's card and the plain table: one form for every list, and nothing of a row is left out of its card.
import '../../__tests__/reactGlobal';
import { createElement, type ReactElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { I18nProvider } from '@/lib/i18n/client';
import { namedValue } from '../cells';
import { deskCopy } from '../copy';
import { DataTable } from '../DataTable';
import { MobileCardList, cardColumns } from '../MobileCardList';
import { PlainTable, type PlainColumn, type PlainTableProps } from '../PlainTable';
import { RowCard, type RowCardProps } from '../RowCard';
import type { ColumnDef } from '../types';

vi.mock('next/navigation', () => ({ useSearchParams: () => new URLSearchParams() }));

const h = createElement as unknown as (type: unknown, props?: unknown, ...children: unknown[]) => ReactElement;
const html = (el: ReactElement) => renderToStaticMarkup(h(I18nProvider, { locale: 'he' }, el));
/** What is read, tag by tag. */
const read = (s: string) => s.replace(/<[^>]+>/g, '\n').split('\n').map((x) => x.trim()).filter(Boolean);
const card = (props: Partial<RowCardProps>) => html(h(RowCard, { title: 'תנובה', ...props }));
const openTag = (s: string) => s.match(/<(?:a|button)[^>]*data-card-open[^>]*>/)?.[0] ?? '';

describe('RowCard', () => {
  it('the name opens the row: 44 px high, and the whole card answers', () => {
    const tag = openTag(card({ href: '/x' }));
    expect(tag).toMatch(/^<a /);
    expect(tag).toContain('href="/x"');
    for (const c of ['min-h-11', 'after:absolute', 'after:inset-0']) expect(tag).toContain(c);
  });

  it('a card with fields of its own answers only by its name', () => {
    const tag = openTag(card({ href: '/x', reach: 'name' }));
    expect(tag).toContain('min-h-11');
    expect(tag).not.toContain('after:inset-0');
  });

  it('a row that opens in place is a button that says whether it is open', () => {
    const tag = openTag(card({ onOpen: () => undefined, expanded: true, openLabel: 'הסתרת פירוט: מאי' }));
    expect(tag).toMatch(/^<button type="button"/);
    expect(tag).toContain('aria-expanded="true"');
    expect(tag).toContain('aria-label="הסתרת פירוט: מאי"');
  });

  it('a row that leads nowhere has nothing to press', () => {
    const out = card({ end: 'נשלחה' });
    expect(out).not.toMatch(/<a |<button/);
    expect(read(out)).toEqual(['תנובה', 'נשלחה']);
  });

  it('ties every value to its name, figures first and then the lines', () => {
    const out = card({
      figures: [{ id: 'sum', name: 'סכום', value: '12 ₪' }],
      lines: [{ id: 'due', name: 'לתשלום', value: '01.01.2027' }],
    });
    expect(read(out)).toEqual(['תנובה', 'סכום', '12 ₪', 'לתשלום:', '01.01.2027']);
    expect(out.match(/<dt/g)).toHaveLength(2);
    expect(out.match(/<dd/g)).toHaveLength(2);
  });
});

interface Dish {
  id: string;
  name: string;
  cost: string;
  share: string;
  state: string;
  supplier: string | null;
}
const dishes: Dish[] = [
  { id: 'b', name: 'שניצל', cost: '18.20 ₪', share: '31.5%', state: 'תקין', supplier: 'קצביית הכרם' },
  { id: 'a', name: 'סלט קצוץ עם גבינה בולגרית', cost: '1,234,567.89 ₪', share: '27%', state: 'לבדיקה', supplier: null },
];
const columns: PlainColumn<Dish>[] = [
  { id: 'name', header: 'מנה', identity: true, cell: (d) => d.name },
  { id: 'cost', header: 'עלות', kind: 'money', cell: (d) => d.cost },
  { id: 'share', header: 'עלות מזון', kind: 'number', cell: (d) => d.share },
  { id: 'state', header: 'מצב', kind: 'status', mobile: 'primary', fold: true, cell: (d) => d.state },
  { id: 'supplier', header: 'ספק', fold: true, cell: (d) => d.supplier },
  { id: 'edit', header: 'פעולה', quiet: true, cell: () => 'עריכה' },
];
const plain = (props: Partial<PlainTableProps<Dish>> = {}) =>
  html(h(PlainTable, { caption: 'מנות', rows: dishes, rowKey: (d: Dish) => d.id, columns, testId: 'dishes', ...props }));
const tableOf = (s: string) => s.slice(s.indexOf('<table'), s.indexOf('</table>'));
const cardsOf = (s: string) => s.slice(s.indexOf('<ul'));
const ids = (s: string) => [...s.matchAll(/data-row-id="([^"]+)"/g)].map((m) => m[1]);

describe('PlainTable', () => {
  it('the cards are the rows of the table: the same ones, in the same order, with the same values', () => {
    const out = plain();
    expect(ids(tableOf(out))).toEqual(['b', 'a']);
    expect(ids(cardsOf(out))).toEqual(['b', 'a']);
    const words = read(cardsOf(out));
    for (const d of dishes) for (const v of [d.name, d.cost, d.share, d.state, d.supplier]) if (v) expect(words).toContain(v);
  });

  it('a phone sees the cards, a wider screen and paper see the table', () => {
    const out = plain();
    const box = out.slice(0, out.indexOf('<table'));
    for (const c of ['hidden', 'md:block', 'print:block']) expect(box).toContain(c);
    for (const c of ['md:hidden', 'print:hidden']) expect(cardsOf(out).slice(0, 200)).toContain(c);
  });

  it('numbers stand at the physical right, the header over them too', () => {
    const t = tableOf(plain());
    expect(t).toMatch(/<th[^>]*data-col="cost"[^>]*text-right/);
    expect(t).toMatch(/<td class="[^"]*text-right[^"]*">18\.20 ₪/);
    expect(t).not.toContain('text-end');
  });

  it('a column that folds is there twice, and only one of the two is ever shown', () => {
    const t = tableOf(plain());
    expect(t).toMatch(/<td class="[^"]*hidden \[@container\(min-width:66em\)\]:table-cell[^"]*">קצביית הכרם/);
    expect(t).toMatch(/\[@container\(min-width:66em\)\]:hidden[^"]*"><span data-fact="state"/);
    // A row with no supplier says nothing about it.
    expect(t.match(/data-fact="supplier"/g)).toHaveLength(1);
    // A state is known by its look: its name is only heard.
    expect(t).toMatch(/<span class="sr-only">מצב: <\/span>/);
  });

  it('a row leads somewhere by its name, in the table and in the card', () => {
    const out = plain({ href: (d) => `/dishes/${d.id}` });
    const links = tableOf(out).match(/<a [^>]*>/g)!;
    expect(links).toHaveLength(dishes.length);
    // Facts stand under these names: 44 px for a finger without a higher row.
    for (const a of links) expect(a).toContain('data-row-link="inline"');
    expect(links[0]).toContain('href="/dishes/b"');
    // Nothing under the name: the row's own height holds the 44 px.
    const bare = tableOf(plain({ href: () => '/x', columns: columns.filter((c) => !c.fold) }));
    expect(bare.match(/<a [^>]*>/)![0]).toContain('data-row-link=""');
    expect(openTag(cardsOf(out))).toContain('href="/dishes/b"');
    expect(plain()).not.toContain('<a ');
  });

  it('a column of buttons has a name to hear, and no value on the card', () => {
    const out = plain();
    expect(tableOf(out)).toContain('<span class="sr-only">פעולה</span>');
    expect(read(cardsOf(out))).not.toContain('עריכה');
  });

  it('the whole stands first, with the marks of its figures', () => {
    const out = plain({ total: { label: 'סה״כ', testId: 'sum', cells: { cost: '99 ₪', state: 'הכול' } } });
    const t = tableOf(out);
    expect(t.indexOf('data-testid="sum"')).toBeLessThan(t.indexOf('data-row-id'));
    expect(t).toMatch(/data-testid="sum-cost">99 ₪/);
    expect(t).not.toContain('data-testid="sum-share"');
    expect(read(cardsOf(out)).slice(0, 5)).toEqual(['סה״כ', 'עלות', '99 ₪', 'מצב', 'הכול']);
  });

  it('a row that asks for a look is amber in the table and on its card, and no other row is', () => {
    const out = plain({ flagged: (d) => d.id === 'a' });
    const amber = (s: string) => [...s.matchAll(/<(?:tr|li)[^>]*data-row-id="([^"]+)"[^>]*>/g)].filter((m) => m[0].includes('var(--c-warn)')).map((m) => m[1]);
    expect(amber(tableOf(out))).toEqual(['a']);
    expect(amber(cardsOf(out))).toEqual(['a']);
    expect(amber(plain())).toEqual([]);
  });

  it('a row that could not be read shows why, and none of its cells is asked for', () => {
    const asked: string[] = [];
    const out = plain({
      columns: columns.map((c) => (c.identity ? c : { ...c, cell: (d: Dish) => (asked.push(d.id), c.cell(d)) as ReactNode })),
      instead: (d) => (d.id === 'a' ? 'לא נטען' : null),
    });
    expect(asked).not.toContain('a');
    expect(read(tableOf(out))).toContain('לא נטען');
    expect(read(cardsOf(out))).toContain('לא נטען');
  });

  it('what opens under a row opens inside its card', () => {
    const out = plain({ under: (d) => (d.id === 'b' ? 'התייקר ב-12%' : null) });
    expect(read(tableOf(out)).filter((x) => x === 'התייקר ב-12%')).toHaveLength(1);
    expect(read(cardsOf(out).split('</li>')[0]!)).toContain('התייקר ב-12%');
  });
});

describe('the cards of a DataTable', () => {
  interface R { id: string; name: string; sum: number | null; share: number; note: string }
  const row: R = { id: '1', name: 'תנובה', sum: 1_234_567_89, share: 3, note: '' };
  const cols: ColumnDef<R>[] = [
    { id: 'name', header: 'ספק', identity: true, value: (r) => r.name },
    { id: 'sum', header: 'סכום', kind: 'money', value: (r) => r.sum },
    { id: 'share', header: 'תעודות', kind: 'number', value: (r) => r.share },
    { id: 'note', header: 'הערה', value: (r) => r.note },
    { id: 'extra', header: 'מספר', defaultHidden: true, value: () => 'x' },
  ];
  const list = (columns: ColumnDef<R>[], r: R = row) =>
    read(
      html(h(MobileCardList, { rows: [r], columns, rowKey: (x: R) => x.id, status: 'ready', caption: 'x' })).replace(/[\u200e\u200f\u2066-\u2069]/g, '').replace(/\u00a0/g, ' '),
    );

  it('keep every column, except one that is off until somebody asks for it', () => {
    expect(cardColumns(cols).map((c) => c.id)).toEqual(['name', 'sum', 'share', 'note']);
    expect(cardColumns(cols, ['extra']).map((c) => c.id)).toEqual(['name', 'sum', 'share', 'note', 'extra']);
  });

  it('the first sum stands beside the name, and a value that is empty is not drawn', () => {
    expect(list(cardColumns(cols))).toEqual(['תנובה', 'סכום:', '1,234,567.89 ₪', 'תעודות', '3']);
    expect(namedValue(cols[3]!, row, 'he')).toBeNull();
    expect(list(cardColumns(cols), { ...row, sum: null })).toEqual(['תנובה', 'תעודות', '3']);
  });

  it('a value beside the name shows a name when the column gives it one', () => {
    const out = list([cols[0]!, { ...cols[2]!, mobile: 'primary', mobileHeader: 'תעודות החודש' }]);
    expect(out).toEqual(['תנובה', 'תעודות החודש', '3']);
  });

  it('the only action of a row stands in its last line; two are buttons of their own', () => {
    const act = (id: string, label: string) => ({ id, label, onRun: () => undefined });
    const out = (...actions: object[]) =>
      cardsOf(html(h(DataTable, { id: 't', caption: 'x', rows: [row], columns: cols, rowKey: (x: R) => x.id, rowActions: () => actions })));
    const buttons = (s: string) => s.match(/<button[^>]*>/g) ?? [];
    const one = buttons(out(act('fix', 'תיקון כמות')));
    expect(one).toHaveLength(1);
    expect(one[0]).toContain('h-11');
    expect(one[0]).not.toContain('border');
    const two = buttons(out(act('yes', 'אישור'), act('no', 'דחייה')));
    expect(two).toHaveLength(2);
    for (const tag of two) expect(tag).toContain('h-12');
  });

  it('with an address the name is a link in the table; on a card it stays plain text inside the button', () => {
    const out = (props: object) =>
      html(h(DataTable, { id: 't', caption: 'x', rows: [row], columns: cols, rowKey: (x: R) => x.id, onOpen: () => undefined, ...props }));
    const linked = out({ href: (r: R) => `/suppliers/${r.id}` });
    const links = linked.match(/<a [^>]*>/g)!;
    expect(links).toHaveLength(1);
    expect(tableOf(linked)).toContain(links[0]);
    expect(links[0]).toContain('href="/suppliers/1"');
    expect(links[0]).toContain('data-row-link=""');
    // Two letters are a name too: a width of its own would win over the 44 px of `data-row-link`.
    expect(links[0]).not.toMatch(/\bmin-[wh]-/);
    // With values under the name its 44 px start at the name: above it lies the table's header.
    const folded = html(h(DataTable, { id: 't', caption: 'x', rows: [row], rowKey: (x: R) => x.id, href: () => '/x', columns: cols.map((c) => ({ ...c, fold: !c.identity })) }));
    expect(tableOf(folded)).toContain('data-row-link="first-line"');
    expect(openTag(cardsOf(linked))).toMatch(/^<button/);
    expect(out({})).not.toContain('<a ');
  });

  it('until the page is awake the rows stand in both forms, and a message once', () => {
    const first = (rows: R[], status: 'ready' | 'error' = 'ready') =>
      html(h(DataTable, { id: 't', caption: 'x', rows, columns: cols, rowKey: (x: R) => x.id, status }));
    const times = (out: string, words: string) => read(out).filter((x) => x === words).length;
    const copy = deskCopy('he');
    expect(first([row])).toContain('data-mobile-cards=""');
    expect(times(first([row]), 'תנובה')).toBe(2);
    expect(times(first([]), copy.empty)).toBe(1);
    expect(times(first([], 'error'), copy.loadError)).toBe(1);
  });
});
