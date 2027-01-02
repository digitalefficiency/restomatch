import * as React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import type { ReconciliationLine } from '@/app/showcase/receiver/_mock';
import { lineKey, type LineMark } from '@/app/showcase/receiver/_state';
import type { AppLocale } from '@/lib/i18n/config';
import { I18nProvider } from '@/lib/i18n/client';

/** What leaves for the supplier is Hebrew on every screen language, like the order and every letter. */
const slip = {
  enabled: true,
  header: { poRef: 'A1B2C3D4', supplierName: 'ירקות השדה', supplierNameEn: 'Field Greens', supplierWhatsapp: null, receivedAt: new Date('2027-01-02T08:05:00Z'), receiverName: null },
  invoice: { number: '5501', duplicateOfNumber: null },
  engine: { receiptClosed: true, ready: true, holdReason: null, lines: [] },
};
vi.mock('@/lib/trpc/client', () => ({ trpc: { receiving: { dockSlip: { useQuery: () => ({ data: slip, isLoading: false, refetch: () => undefined }) } } } }));
(globalThis as unknown as { React?: unknown }).React = React;
const { DockSlip } = await import('../dock-slip');

const line = { invoiceLineIndex: 0, poLineId: 'pl1', productId: 'p1', productName: 'עגבניות שרי', productNameEn: 'Cherry tomatoes', poQty: 10, poUnit: 'ק״ג', invoiceQty: 8, invoiceUnit: 'ק״ג', poUnitPrice: 10, invoiceUnitPrice: 10, status: 'matched', deltaIls: 0 } as ReconciliationLine;
const mark = { poLineId: 'pl1', invoiceLineIndex: 0, productId: 'p1', productName: 'עגבניות שרי', qtyReceived: 8, qtyRejected: 0, condition: 'ok', touched: true } as LineMark;

const render = (locale: AppLocale, m: LineMark = mark) => {
  const html = renderToStaticMarkup(
    React.createElement(
      I18nProvider as React.ComponentType<{ locale: AppLocale }>,
      { locale },
      React.createElement(DockSlip, { grId: 'g', invoiceId: 'i', lines: [line], marks: { [lineKey(line)]: m }, duplicateNumber: null, fallbackSupplierName: '', tolerance: { qtyPercent: 0.03, qtyAbsolute: 1 } }),
    ),
  );
  return { html, text: /data-slip-text="([^"]*)"/.exec(html)?.[1] };
};

it.each(['he', 'en', 'ar', 'th'] as const)('on a %s screen the message is in Hebrew, and ends with the question about the stock', (locale) => {
  const { html, text } = render(locale);
  expect(text?.replace(/[\u2068\u2069]/g, '').split('\n')).toEqual([
    'תעודת פערים — ירקות השדה',
    'הזמנה: A1B2C3D4 · חשבונית: 5501',
    expect.stringMatching(/^מועד: 02\.01\.2027 · \d\d:05$/),
    '',
    '• עגבניות שרי: חסר: הוזמן 10 ק״ג, התקבל 8 ק״ג',
    '',
    'האם יש אצלכם חוסר במלאי, ומתי אפשר לקבל את מה שחסר?',
  ]);
  // The screen itself stays in the reader's language.
  expect(html.includes('האם יש אצלכם חוסר במלאי, ומתי אפשר לקבל את מה שחסר?</p>')).toBe(locale === 'he');
});

it('everything came: no slip and no question', () => {
  expect(render('he', { ...mark, qtyReceived: 10 }).html).not.toContain('חוסר במלאי');
});
