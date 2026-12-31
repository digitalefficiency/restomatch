// UNSLOP-06 · item 14: on a phone every number of the supplier list stands beside its name.
import '../../../../lib/components/__tests__/reactGlobal';
import { createElement, type ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { MobileCardList } from '@/lib/components/table/MobileCardList';
import type { ColumnDef } from '@/lib/components/table/types';
import { I18nProvider } from '@/lib/i18n/client';
import { suppliers } from '@/lib/i18n/messages/suppliers';
import { createTranslator } from '@/lib/i18n/translate';

const h = createElement as unknown as (type: unknown, props?: Record<string, unknown> | null, ...children: unknown[]) => ReactElement;
const t = createTranslator('he', suppliers);

interface Row {
  id: string;
  name: string;
  spend: number;
  leak: number;
  open: number;
}
const rows: Row[] = [{ id: 'hk', name: 'קצביית הכרם', spend: 1_465_897, leak: 85_688, open: 23_132 }];

/** The same five facts as vendor-table.tsx; `named` = with the phone names. */
const columns = (named: boolean): ColumnDef<Row>[] => {
  const phone = (label: string) => (named ? { mobileLabel: label } : {});
  return [
    { id: 'name', header: t('table.supplier'), identity: true, value: (r) => r.name },
    { id: 'monthSpend', header: t('table.monthSpend'), kind: 'money', decimals: 0, value: (r) => r.spend, ...phone(t('table.phoneMonthSpend')) },
    { id: 'leak', header: t('table.leak'), kind: 'money', decimals: 0, value: (r) => r.leak, ...phone(t('table.phoneLeak')) },
    { id: 'open', header: t('table.open'), kind: 'money', decimals: 0, value: (r) => r.open, ...phone(t('table.phoneOpen')) },
    { id: 'nextDelivery', header: t('table.nextDelivery'), kind: 'date', cell: () => 'ה׳ 31.12.2026' },
    { id: 'terms', header: t('table.terms'), value: () => 'שוטף+45' },
  ];
};
const markup = (named: boolean) =>
  renderToStaticMarkup(
    h(I18nProvider, { locale: 'he' }, h(MobileCardList, { rows, columns: columns(named), rowKey: (r: Row) => r.id, status: 'ready', caption: t('table.caption') })),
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
    expect(read(markup(true))).toEqual([
      'קצביית הכרם',
      'רכש החודש', '14,659 ₪',
      'דליפה ב-90 יום', '857 ₪',
      'פתוח לבקשה', '231 ₪',
      'משלוח הבא:', 'ה׳ 31.12.2026',
      'תנאי תשלום:', 'שוטף+45',
    ]);
  });

  it('the names are the terms of a list, tied to their values, never for a screen reader only', () => {
    const html = markup(true);
    expect(html.match(/<dt/g)).toHaveLength(5);
    expect(html.match(/<dd/g)).toHaveLength(5);
    expect(html).not.toContain('sr-only');
  });

  it('a table that names no column keeps its two-line card', () => {
    const html = markup(false);
    expect(html).not.toContain('<dl');
    expect(read(html).slice(0, 2)).toEqual(['קצביית הכרם', '14,659 ₪']);
  });
});
