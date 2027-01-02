// Less bold text (DS3 SPEC §3): weight 600 is for titles and totals. In a row the name and the figures are at 500 at
// most; on a phone's card the name is the title. When everything in a list is bold, nothing in it stands out.
import '../../__tests__/reactGlobal';
import { createElement, type ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { I18nProvider } from '@/lib/i18n/client';
import { overview } from '@/lib/i18n/messages/overview';
import { createTranslator } from '@/lib/i18n/translate';
import { stripTags } from '@/test/stripTags';
import { buildBoard } from '@/app/dashboard/home/board';
import { ReceiptsList } from '@/app/dashboard/receiving/receipts-list';
import { LedgerGridTable, SupplierLedgerTable, type LedgerGridData, type SupplierLedgerData } from '@/app/dashboard/suppliers/ledger-ui';
import { vendorColumns, type VendorRow } from '@/app/dashboard/suppliers/vendor-columns';
import { suppliers } from '@/lib/i18n/messages/suppliers';
import { DataTable } from '../DataTable';
import { PlainTable, type PlainColumn } from '../PlainTable';

vi.mock('next/navigation', () => ({ useSearchParams: () => new URLSearchParams() }));

const h = createElement as unknown as (type: unknown, props?: unknown) => ReactElement;
const html = (el: ReactElement) => renderToStaticMarkup(h(I18nProvider, { locale: 'he', children: el }));

/** The classes that draw text at weight 600 or more: the weights themselves, and the type steps that carry one. */
const HEAVY = /(?:^|\s)(?:\S*:)?(?:font-(?:semibold|bold|extrabold|black)|text-(?:title|metric|money)-\S+)(?=\s|$)/;
/** The text of every element that is drawn at 600 or more. */
const heavy = (s: string) =>
  [...s.matchAll(/<(\w+)\b[^>]*?\bclass="([^"]*)"[^>]*>/g)]
    .filter((m) => HEAVY.test(m[2]!))
    .map((m) => stripTags(s.slice(m.index + m[0].length, s.indexOf(`</${m[1]}>`, m.index))).trim());
const bodyOf = (s: string) => s.slice(s.indexOf('<tbody'), s.indexOf('</tbody>'));
const cardsOf = (s: string) => s.slice(s.indexOf('<ul'));

interface Branch {
  id: string;
  name: string;
  leak: string;
  share: string;
}
const branches: Branch[] = [
  { id: 'a', name: 'סניף הנמל', leak: '2,473 ₪', share: '2.3%' },
  { id: 'b', name: 'סניף חדש', leak: '0 ₪', share: '0%' },
];
const columns: PlainColumn<Branch>[] = [
  { id: 'name', header: 'סניף', identity: true, cell: (b) => b.name },
  { id: 'leak', header: 'דליפה', kind: 'money', cell: (b) => b.leak },
  { id: 'share', header: 'אחוז מהרכש', kind: 'number', mobile: 'primary', cell: (b) => b.share },
];

describe('600 is for titles and totals', () => {
  it('a table to read: no row is bold, the whole is', () => {
    const out = html(h(PlainTable, { caption: 'סניפים', rows: branches, rowKey: (b: Branch) => b.id, columns, total: { label: 'סה״כ רשת', cells: { leak: '2,473 ₪' } } }));
    expect(heavy(bodyOf(out))).toEqual([]);
    expect(out).toMatch(/<tr class="[^"]*\bfont-semibold\b[^"]*"[^>]*><th[^>]*>סה״כ רשת/);
    // On a phone: the names of the cards, and the card of the whole with its figures.
    expect(heavy(cardsOf(out))).toEqual([expect.stringContaining('סה״כ רשת'), 'סה״כ רשת', 'סניף הנמל', 'סניף חדש']);
    expect(cardsOf(out)).toMatch(/<li[^>]*class="[^"]*\[&amp;_dd\]:font-semibold/);
  });

  it('the suppliers: the name is the link of its row, and no row is bold', () => {
    const t = createTranslator('he', suppliers);
    const row = { supplierId: 's-1', name: 'תנובה', nameEn: null, active: true, leakAgorot: 41_142, monthSpendAgorot: 1_209_700 } as unknown as VendorRow;
    const out = html(h(DataTable, { id: 't', caption: 'ספקים', rows: [row], columns: vendorColumns(t, 'he'), rowKey: (r: VendorRow) => r.supplierId, href: (r: VendorRow) => `/x/${r.supplierId}`, onOpen: () => undefined }));
    expect(heavy(bodyOf(out))).toEqual([]);
    expect(heavy(cardsOf(out))).toEqual(['תנובה']);
  });

  it('what can be done with a row: a button is at 500, in the table and on the card', () => {
    const rowActions = () => [{ id: 'fix', label: 'תיקון כמות', onRun: () => undefined }];
    const out = html(h(DataTable, { id: 't', caption: 'סניפים', rows: branches, columns: columns.map(({ cell, ...c }) => ({ ...c, cell })), rowKey: (b: Branch) => b.id, rowActions }));
    expect(bodyOf(out)).toContain('תיקון כמות');
    expect(cardsOf(out)).toContain('תיקון כמות');
    expect(heavy(bodyOf(out))).toEqual([]);
    expect(heavy(cardsOf(out))).toEqual(['סניף הנמל', 'סניף חדש']);
  });

  const month = {
    month: '2026-12', from: '', to: '', current: false,
    notes: { count: 3, agorot: 120_000 },
    invoices: { regular: { count: 2, exclVatAgorot: 118_000, inclVatAgorot: 139_240 }, consolidated: { count: 0, exclVatAgorot: 0, inclVatAgorot: 0 } },
    uninvoicedNotes: { count: 0, agorot: 0 },
    invoicesWithoutNote: { count: 0, agorot: 0 },
    leakAgorot: 4_700, creditsAskedAgorot: 0, paidAgorot: 0, openBalanceAgorot: 139_240,
    status: { kind: 'matched' },
  };

  it("a supplier's ledger: neither the month nor its leak", () => {
    const data = { supplierId: 's-1', timezone: 'Asia/Jerusalem', months: [month], detail: {} } as unknown as SupplierLedgerData;
    const out = html(h(SupplierLedgerTable, { data }));
    expect(heavy(bodyOf(out))).toEqual([]);
    expect(heavy(cardsOf(out))).toEqual([expect.stringContaining('2026')]);
  });

  it('the ledger of all suppliers: the leak of a month is at 500', () => {
    const cell = { month: '2026-12', notesAgorot: 120_000, invoicedExclVatAgorot: 118_000, leakAgorot: 4_700, openBalanceAgorot: 139_240, status: { kind: 'matched' } };
    const data = { months: [{ key: '2026-12' }], suppliers: [{ supplierId: 's-1', name: 'תנובה', nameEn: null, cells: [cell] }] } as unknown as LedgerGridData;
    const out = html(h(LedgerGridTable, { data }));
    expect(heavy(bodyOf(out))).toEqual([]);
    expect(bodyOf(out)).toMatch(/<span class="[^"]*\bfont-medium\b[^"]*">דליפה/);
  });

  it('goods received: a list of rows, none of them bold', () => {
    const at = '2026-12-31T07:00:00.000Z';
    const po = { poId: 'p-1', supplierName: 'מחלבות הגליל', supplierNameEn: null, expectedAt: at, hasDeliveryDate: true, lineCount: 5, receiptId: 'g-1', receiptStatus: 'completed', late: false, closedAt: at };
    const received = buildBoard([po] as Parameters<typeof buildBoard>[0], new Date('2026-12-31T09:00:00.000Z')).received;
    expect(received).toHaveLength(1);
    expect(heavy(html(h(ReceiptsList, { received, t: createTranslator('he', overview), locale: 'he' })))).toEqual([]);
  });

  it('the check sees a weight, a step that carries one, and one behind a condition', () => {
    for (const c of ['text-sm font-semibold', 'text-title-sm text-fg', 'hidden md:font-bold', 'text-money-lg']) expect(HEAVY.test(c), c).toBe(true);
    for (const c of ['font-medium text-ink', 'text-base', 'font-normal']) expect(HEAVY.test(c), c).toBe(false);
    expect(heavy('<p class="font-bold">א <b>ב</b></p>')).toEqual(['א ב']);
  });
});
