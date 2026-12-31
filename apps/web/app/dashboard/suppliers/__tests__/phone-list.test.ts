// UNSLOP-06 · item 14: on a phone every number of the supplier list stands beside its name.
import '../../../../lib/components/__tests__/reactGlobal';
import { createElement, type ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { MobileCardList } from '@/lib/components/table/MobileCardList';
import { sortRows } from '@/lib/components/table/sort';
import { I18nProvider } from '@/lib/i18n/client';
import type { Locale } from '@/lib/i18n/config';
import { suppliers } from '@/lib/i18n/messages/suppliers';
import { createTranslator } from '@/lib/i18n/translate';
import { vendorColumns, type VendorRow } from '../vendor-columns';

const h = createElement as unknown as (type: unknown, props?: Record<string, unknown> | null, ...children: unknown[]) => ReactElement;

const row = (over: Partial<VendorRow> = {}): VendorRow => ({
  supplierId: 'hk',
  name: 'קצביית הכרם',
  nameEn: 'HaKerem Butchery',
  active: true,
  monthSpendAgorot: 1_465_897,
  leakAgorot: 85_688,
  openAgorot: 23_132,
  nextDeliveryAt: '2026-12-31T08:00:00.000Z',
  nextDeliveryTime: null,
  paymentTerms: 'שוטף + 45',
  ...over,
});
const columns = (locale: Locale, phone = true) => vendorColumns(createTranslator(locale, suppliers), locale, phone);
/** The card as the shared table draws it: the columns that a shared link hides are gone, identity stays. */
const card = (rows: VendorRow[], locale: Locale = 'he', only?: string[]) =>
  renderToStaticMarkup(
    h(
      I18nProvider,
      { locale },
      h(MobileCardList, {
        rows,
        columns: columns(locale).filter((c) => !only || c.identity || only.includes(c.id)),
        rowKey: (r: VendorRow) => r.supplierId,
        status: 'ready',
        caption: 'x',
      }),
    ),
  );
/** What is read on the card, tag by tag, without the direction marks around ₪. */
const read = (html: string) =>
  html
    .replace(/<[^>]+>/g, '\n')
    .replace(/[\u200e\u200f\u2066-\u2069]/g, '')
    .replace(/\u00a0/g, ' ')
    .split('\n')
    .map((s) => s.trim())
    .filter(Boolean);

describe('the supplier list on a phone', () => {
  it('writes the five facts with the names of the report, in its order', () => {
    expect(read(card([row()]))).toEqual([
      'קצביית הכרם',
      'פרטים:',
      'רכש החודש', '14,659 ₪',
      'דליפה ב-90 יום', '857 ₪',
      'פתוח לבקשה', '231 ₪',
      'משלוח הבא:', 'ה׳ 31.12.2026',
      'תנאי תשלום:', 'שוטף+45',
    ]);
  });

  it('writes them in English too', () => {
    const text = read(card([row({ nextDeliveryTime: '06:00' })], 'en'));
    expect(text.slice(0, 2)).toEqual(['HaKerem Butchery', 'Details:']);
    expect(text.filter((s) => !/\d/.test(s))).toEqual(['HaKerem Butchery', 'Details:', 'Bought this month', 'Open to request', 'Next delivery:', 'Payment terms:']);
    expect(text).toContain('Thu 31/12/2026 · 06:00');
  });

  it('a supplier with nothing yet has names and values, not gaps', () => {
    expect(read(card([row({ monthSpendAgorot: 0, leakAgorot: 0, openAgorot: 0, nextDeliveryAt: null, paymentTerms: null })])).slice(2)).toEqual([
      'רכש החודש', '0 ₪',
      'דליפה ב-90 יום', '0 ₪',
      'פתוח לבקשה', '0 ₪',
      'משלוח הבא:', '—',
      'תנאי תשלום:', '—',
    ]);
  });

  it('a cell stands inside a paragraph, so it holds no list or block element', () => {
    const paragraph = card([row()]).match(/<p\b[^>]*>(.*?)<\/p>/s)![1]!;
    expect(paragraph).toContain('vendor-facts');
    expect(paragraph).not.toMatch(/<(dl|dt|dd|div|ul|p)\b/);
  });

  it('a shared link that names columns leaves the facts on the card', () => {
    expect(read(card([row()], 'he', ['leak'])).length).toBe(12);
  });

  it('the list still sorts by its columns, and the desk keeps the six columns it had', () => {
    const rows = [row({ supplierId: 'a', leakAgorot: 100 }), row({ supplierId: 'b', leakAgorot: 900 })];
    expect(sortRows(rows, columns('he'), { id: 'leak', desc: true }, 'he').map((r) => r.supplierId)).toEqual(['b', 'a']);
    expect(columns('he', false).map((c) => c.id)).toEqual(['name', 'monthSpend', 'leak', 'open', 'nextDelivery', 'terms']);
  });
});
