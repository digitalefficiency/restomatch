import { describe, expect, it } from 'vitest';
import { monthlyReportEmail, monthlyReportWhatsApp, showsReportPct, type MonthlyReportData } from '../reports/monthly';

/** DS3-08 (owner 01.01.2027): what is sent follows the screen's rule. No percent while few invoices were checked. */
const data = (checkedInvoiceCount?: number): MonthlyReportData => ({
  version: 1,
  month: '2026-10',
  restaurantName: 'כפר הזיתים',
  leakAgorot: 75954,
  spendAgorot: 4226335,
  leakPct: 0.018,
  caughtAgorot: 0,
  claimedAgorot: 46354,
  returnedAgorot: 0,
  outstandingAgorot: 46400,
  invoiceCount: 37,
  checkedInvoiceCount,
  invoicesWithLeak: 3,
  pendingLinkCount: 2,
  topSuppliers: [{ name: 'קצביית הכרם', nameEn: 'HaKerem Butchery', leakAgorot: 23132, leakPct: 0.021 }],
  topIssues: [{ type: 'PRICE_HIGHER', count: 7, amountAgorot: 40082 }],
  nextActions: [{ code: 'talkToSupplier', params: { supplier: 'קצביית הכרם', supplierEn: 'HaKerem Butchery', pct: 0.021 } }],
  generatedAt: '2026-11-01T05:45:00.000Z',
});
const words = (html: string) => html.replace(/<style[\s\S]*?<\/style>/g, '').replace(/<[^>]+>/g, ' ');
const all = (d: MonthlyReportData, locale: 'he' | 'en') => {
  const mail = monthlyReportEmail(d, { locale });
  return [mail.subject, words(mail.html), mail.text, monthlyReportWhatsApp(d, { locale })];
};

describe('the percent in the e-mail and the WhatsApp text', () => {
  it.each(['he', 'en'] as const)('%s: none of them gives a percent with 4 checked invoices, and the amounts stay', (locale) => {
    for (const text of all(data(4), locale)) {
      expect(text).not.toMatch(/%/);
      expect(text).toMatch(/759\.54|760/);
    }
  });
  it.each(['he', 'en'] as const)('%s: with 5 checked invoices, and in a report closed before the count was kept, it stays', (locale) => {
    for (const d of [data(5), data(undefined)]) for (const text of all(d, locale)) expect(text).toMatch(/1\.8%/);
  });
  it('nothing checked has no share at all', () => {
    expect(showsReportPct({ spendAgorot: 0, leakPct: null })).toBe(false);
  });
});
