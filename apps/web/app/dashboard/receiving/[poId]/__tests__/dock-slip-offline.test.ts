import * as React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReconciliationLine } from '@/app/showcase/receiver/_mock';
import { lineKey, type LineMark } from '@/app/showcase/receiver/_state';
import type { AppLocale } from '@/lib/i18n/config';
import { I18nProvider } from '@/lib/i18n/client';
import { adaptReconciliation } from '../_adapters';

/**
 * The slip for the driver without a server (no signal at the back door): built from what was counted on
 * this phone and from the few facts that came with the page. What the server adds later never changes
 * what already stands above the send button.
 */
let answer: unknown;
vi.mock('@/lib/trpc/client', () => ({
  trpc: { receiving: { dockSlip: { useQuery: () => ({ data: answer, isLoading: false, dataUpdatedAt: 0, refetch: () => undefined }) } } },
}));
(globalThis as unknown as { React?: unknown }).React = React;
const { DockSlip } = await import('../dock-slip');
type Props = Parameters<typeof DockSlip>[0];

// As the count itself builds it: an order, and no invoice read yet.
const counted = adaptReconciliation({
  po: { id: 'po', supplierId: 's', supplierName: 'ירקות השדה', expectedAt: null, status: 'sent', totalEstimated: null },
  poLines: [{ id: 'pl1', productId: 'p1', rawDescription: 'חצילים', productNameEn: 'Eggplants', qtyOrdered: '9', unit: 'ק״ג', unitPriceExpected: '10' }],
  receiptLines: [],
  invoiceLines: [],
});
const line = counted.result.lines[0]!;
const mark: LineMark = { ...counted.initialMarks[lineKey(line)]!, qtyReceived: 7, touched: true };
/** The same line once an invoice was read beside it: billed in full, at a higher price. */
const billed: ReconciliationLine = { ...line, invoiceQty: 9, invoiceUnit: line.poUnit, poUnitPrice: 10, invoiceUnitPrice: 12 };
const facts = {
  supplierName: 'ירקות השדה',
  supplierNameEn: 'Field Greens',
  supplierWhatsapp: '050-1234567',
  poRef: 'A1B2C3D4',
  receivedAt: '2027-01-02T08:05:00Z',
  receiverName: 'נועם',
  invoiceNumber: null,
};

const render = (props: Partial<Props> = {}, locale: AppLocale = 'he') =>
  renderToStaticMarkup(
    React.createElement(
      I18nProvider as React.ComponentType<{ locale: AppLocale }>,
      { locale },
      React.createElement(
        DockSlip,
        { grId: 'g', invoiceId: null, lines: [line], marks: { [lineKey(line)]: mark }, duplicateNumber: null, fallbackSupplierName: '', showMoney: false, facts, close: 'queued', ...props },
        'children' in props ? props.children : React.createElement('dl', { 'data-testid': 'the-summary' }),
      ),
    ),
  );
const message = (html: string) => /data-slip-text="([^"]*)"/.exec(html)?.[1]?.replace(/[\u2068\u2069]/g, '').split('\n');
/** The buttons with the filled face, in their order. */
const filled = (html: string) =>
  [...html.matchAll(/<(?:a|button)\b[^>]*>/g)]
    .map(([tag]) => tag)
    .filter((tag) => /class="([^"]*)"/.exec(tag)?.[1]?.split(' ').includes('bg-primary-bold'))
    .map((tag) => /data-testid="([^"]*)"/.exec(tag)?.[1]);
const untilSend = (html: string) => html.slice(0, html.lastIndexOf('<a ', html.indexOf('data-testid="dock-slip-whatsapp"')));

beforeEach(() => {
  answer = undefined;
});

describe('the slip with no answer of the server', () => {
  it.each(['he', 'en', 'ar', 'ru', 'th', 'ti'] as const)('on a %s screen: what was counted, the order, and the message in Hebrew', (locale) => {
    const html = render({}, locale);
    expect(message(html)).toEqual([
      'תעודת פערים — ירקות השדה',
      'הזמנה: A1B2C3D4',
      expect.stringMatching(/^מועד: 02\.01\.2027 · \d\d:05 · מקבל: נועם$/),
      '',
      '• חצילים: חסר: הוזמן 9 ק״ג, התקבל 7 ק״ג',
      '',
      'האם יש אצלכם חוסר במלאי, ומתי אפשר לקבל את מה שחסר?',
    ]);
    expect(html).toContain('href="https://wa.me/972501234567?text=');
    expect(html).not.toContain('₪');
  });

  it('the summary stands under it, and the one filled button is its send button', () => {
    const html = render();
    expect(html.indexOf('data-testid="dock-slip"')).toBeLessThan(html.indexOf('data-testid="the-summary"'));
    expect(filled(html)).toEqual(['dock-slip-whatsapp']);
    // Below the summary (a late finding, a closed receipt opened later) the screen has its own filled button.
    expect(filled(render({ children: null }))).toEqual([]);
  });

  it('a supplier without a number: the same message, and no addressee', () => {
    const html = render({ facts: { ...facts, supplierWhatsapp: null } });
    expect(html).toContain('href="https://wa.me/?text=');
    expect(message(html)?.[0]).toBe('תעודת פערים — ירקות השדה');
  });

  it('who sees amounts reads none that is not known yet, and no promise either', () => {
    const html = render({ showMoney: true, invoiceId: 'i', close: 'sent' });
    expect(html).not.toContain('₪');
    expect(html).not.toMatch(/dock-slip-(total|computing|held|slow|after-close)"/);
  });

  it('a higher price on the invoice: the receiver is told so without an amount, and a billed shortage asks nothing', () => {
    const html = render({ lines: [billed] });
    expect(message(html)?.slice(4)).toEqual(['• חצילים: חסר: הוזמן 9 ק״ג, התקבל 7 ק״ג; המחיר בחשבונית גבוה מהמחיר שרשום אצלנו; חויב 9 ק״ג, התקבל 7 ק״ג']);
    expect(html).not.toContain('₪');
  });

  it('nothing is missing, or the order’s facts are not here: no slip, and the summary stays', () => {
    for (const html of [render({ marks: { [lineKey(line)]: { ...mark, qtyReceived: 9 } } }), render({ facts: null })]) {
      expect(html).not.toContain('data-testid="dock-slip"');
      expect(html).toContain('data-testid="the-summary"');
    }
  });
});

describe('the server answers while the slip is on the screen', () => {
  const header = { poRef: 'A1B2C3D4', supplierName: 'ירקות השדה', supplierNameEn: 'Field Greens', supplierWhatsapp: '050-1234567', receivedAt: new Date('2027-01-02T08:05:00Z'), receiverName: 'נועם', poId: 'po' };
  const late = { discrepancyId: 'd9', type: 'MISSING_PO', poLineId: null, productId: null, productName: 'כוסברה', productNameEn: null, lineDescription: 'כוסברה', lineDescriptionEn: null, expected: null, actual: null, amountIls: null };

  it('nothing above the send button changes, whatever the answer holds', () => {
    const before = render();
    for (const a of [
      { enabled: true, header, invoice: null, engine: { receiptClosed: false, ready: false, holdReason: null, totalIls: null, lines: [] } },
      { enabled: true, header, invoice: { id: 'i', number: '5501', duplicateOfNumber: '5501' }, engine: { receiptClosed: true, ready: true, holdReason: null, totalIls: null, lines: [late] } },
    ]) {
      answer = a;
      expect(untilSend(render())).toBe(untilSend(before));
    }
  });

  it('a repeated invoice number that only the server knows is said below the summary', () => {
    answer = { enabled: true, header, invoice: { id: 'i', number: '5501', duplicateOfNumber: '5501' }, engine: { receiptClosed: true, ready: false, holdReason: null, totalIls: null, lines: [] } };
    const html = render();
    expect(html.indexOf('data-testid="the-summary"')).toBeLessThan(html.indexOf('data-testid="dock-slip-duplicate"'));
    expect(message(html)).toContain('מספר החשבונית 5501 כבר רשום אצלנו — ייתכן שהיא הגיעה פעמיים.');
  });

  it('the flag was turned off meanwhile: no slip, and the summary stays', () => {
    answer = { enabled: false };
    const html = render();
    expect(html).not.toContain('data-testid="dock-slip"');
    expect(html).toContain('data-testid="the-summary"');
  });
});
