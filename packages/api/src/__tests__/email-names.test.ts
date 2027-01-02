import { describe, expect, it } from 'vitest';
import { allocationBrief } from '../briefs/allocation';
import { consolidatedReceivedBrief } from '../briefs/consolidatedReceived';
import { lateTruckManagerBrief, lateTruckReceiverBrief } from '../briefs/lateTruck';
import { matchAlertBrief } from '../briefs/matchAlert';
import { orderReminderBrief } from '../briefs/orderReminder';
import { receiverMorningBrief } from '../briefs/receiverMorning';
import { missingDocsEmail } from '../missingDocs/email';
import { bidiName, fill, FSI, PDI } from '../notifications/copy';
import { approvalNeededEmail, orderNotPlacedEmail, supplierDelayEmail } from '../notifications/templates';
import { recoveryReminderEmail } from '../recovery/reminders';
import { monthlyReportEmail, monthlyReportWhatsApp } from '../reports/monthly';

/**
 * A number that comes right after a name written in the other direction joins the name's run and is drawn on
 * its other side: "Coca-Cola · 3 בקשות" was read "3 · Coca-Cola בקשות", and "ירקות השרון (12 lines)" the same in
 * English. So in every mail such a name stands in an isolate.
 */
const base = { restaurantId: 'r', baseUrl: 'https://app.test' };
const at = new Date('2026-12-28T04:00:00Z');
type Mail = { subject: string; text: string; html: string };

function mails(locale: 'he' | 'en', supplierName: string): Array<[string, Mail]> {
  const late = { ...base, locale, poId: 'p', poRef: '1A2B3C4D', supplierName, restaurantName: 'כפר הזיתים', expectedAt: at, daysLate: 3, lineCount: 4 };
  const debt = (kind: 'no_reply' | 'acknowledged', count: number) => ({ supplierId: kind, supplierName, supplierNameEn: null, kind, count, outstandingAgorot: 214_000, latestLetterAt: at });
  const gone = { supplierId: 's', name: supplierName, nameEn: null, notesWithoutInvoice: [{}, {}, {}], invoicesWithoutNote: [{}, {}], missingAllocation: [{}], creditsOwed: { count: 2 } };
  const report = {
    version: 1, month: '2026-12', restaurantName: supplierName, leakAgorot: 1_275_954, spendAgorot: 42_263_350, leakPct: 0.03, caughtAgorot: 0, claimedAgorot: 1, returnedAgorot: 1,
    outstandingAgorot: 1, invoiceCount: 137, invoicesWithLeak: 43, pendingLinkCount: 2, topSuppliers: [{ name: supplierName, nameEn: null, leakAgorot: 323_132, leakPct: 0.02 }],
    topIssues: [], nextActions: [{ code: 'talkToSupplier', params: { supplier: supplierName, supplierEn: supplierName, pct: 0.02 } }], generatedAt: '2027-01-01T05:45:00.000Z',
  };
  const out: Array<[string, Mail | null]> = [
    ['recovery', recoveryReminderEmail({ locale, appUrl: 'https://app.test', restaurantId: 'r', suppliers: [debt('no_reply', 3), debt('acknowledged', 2)] } as never)],
    ['missing docs', missingDocsEmail({ month: '2026-12', openItems: 8, totals: { notes: { count: 3, valueExclAgorot: 1 }, invoices: { count: 2, totalInclAgorot: 1 }, allocation: { count: 1, vatAgorot: 1 }, credits: { count: 2, owed: { excl: 1, incl: 0, vat: 0 } } }, suppliers: [gone] } as never, { ...base, locale })],
    ['morning', receiverMorningBrief({ ...base, locale, ilDate: '2026-12-28', deliveries: [{ supplierName, expectedAt: at, lineCount: 12 }, { supplierName, expectedAt: null, lineCount: 3 }] })],
    ['match', matchAlertBrief({ ...base, locale, invoiceId: 'i', invoiceRef: '4471', supplierName, newKeys: ['a', 'b', 'c'], leakAgorot: 123_456 })],
    ['consolidated', consolidatedReceivedBrief({ ...base, locale, invoiceId: 'i', supplierName, deliveryNotes: 3, periodStart: null, periodEnd: null })],
    ['allocation', allocationBrief({ ...base, locale, ilDate: '2026-12-08', items: [{ invoiceId: 'i', supplierName, invoiceNumber: '4471', vatAtRisk: 900, deductionDeadline: '2026-12-31', daysLeft: 7 }] as never })],
    ['late', lateTruckManagerBrief(late)],
    ['late, receiver', lateTruckReceiverBrief({ ...late, daysLate: 1 })],
    ['order day', orderReminderBrief({ ...base, locale, ilDate: '2026-12-27', supplierId: 's', supplierName, orderDayLabel: '27.12', cutoffLabel: '16:00', draftPoId: 'd' })],
    ['delay', supplierDelayEmail({ supplierName, expectedAtLabel: '20.6', daysLate: 2, lineCount: 4, poUrl: 'u', locale })],
    ['order', orderNotPlacedEmail({ supplierName, orderDayLabel: '20.6', cutoffLabel: '12:00', ordersUrl: 'u', locale })],
    ['approval', approvalNeededEmail({ supplierName, discrepancyCount: 3, atRiskIls: '\u200f1,240 \u200f₪', approvalsUrl: 'u', locale })],
    ['monthly', monthlyReportEmail(report as never, { locale, reportUrl: 'u' })],
    ['monthly, WhatsApp', { subject: '', html: '', text: monthlyReportWhatsApp(report as never, { locale }) }],
  ];
  return out.filter((m): m is [string, Mail] => m[1] !== null);
}

const BLOCKS = new Set(['li', 'p', 'h1', 'td', 'tr', 'div', 'a']);

/** What a reader of the mail sees, a line for each block. Markup has no direction of its own; <bdi> is the isolate of HTML. */
function shownLines(html: string): string[] {
  const [before = '', ...rest] = html.split('<');
  let shown = before;
  let inStyle = false;
  for (const piece of rest) {
    const end = piece.indexOf('>');
    const tag = /^\/?[a-z0-9]*/i.exec(piece)![0].toLowerCase();
    if (tag === 'style' || tag === '/style') inStyle = tag === 'style';
    if (inStyle) continue;
    shown += tag === 'bdi' ? FSI : tag === '/bdi' ? PDI : BLOCKS.has(tag) ? '\n' : '';
    shown += piece.slice(end + 1);
  }
  return shown.split('\n');
}

describe('a name in the other direction does not take the number after it', () => {
  it.each([
    ['he', 'Coca-Cola'],
    ['en', 'ירקות השרון'],
  ] as const)('every mail in %s, supplier "%s"', (locale, name) => {
    const list = mails(locale, name);
    expect(list).toHaveLength(14);
    const pulled = new RegExp(`${name}[^\\p{L}\\p{N}\\u200E\\u200F\\u2066-\\u2069]*\\p{Nd}`, 'u');
    for (const [which, m] of list) {
      for (const text of [m.subject, ...m.text.split('\n'), ...shownLines(m.html)]) {
        // What stands in an isolate is one neutral character for the text around it.
        expect(text.replace(new RegExp(`${FSI}[^${PDI}]*${PDI}`, 'g'), ' '), which).not.toMatch(pulled);
      }
    }
    expect(list.some(([, m]) => m.text.includes(FSI + name + PDI))).toBe(true);
  });

  it('the same name alone, before a word or before a ₪ sum is left as it is', () => {
    const c = (tpl: string, vars: Record<string, string | number>) => fill(tpl, vars, { locale: 'he' });
    expect(c('{s} · {n} בקשות', { s: 'Coca-Cola', n: 3 })).toBe(`${FSI}Coca-Cola${PDI} · 3 בקשות`);
    expect(c('{s} · בקשה אחת', { s: 'Coca-Cola' })).toBe('Coca-Cola · בקשה אחת');
    expect(c('{s} · {ils}', { s: 'Coca-Cola', ils: '\u200f1,240 \u200f₪' })).toBe('Coca-Cola · \u200f1,240 \u200f₪');
    expect(c('{s} · {n} בקשות', { s: 'תנובה', n: 3 })).toBe('תנובה · 3 בקשות');
    expect(fill('{s} · {n}', { s: 'A&B', n: 3 }, { locale: 'he', html: true, strong: ['s'] })).toBe('<strong><bdi>A&amp;B</bdi></strong> · 3');
    expect(bidiName('תנובה', 'he')).toBe('תנובה');
    expect(bidiName(bidiName('Coca-Cola', 'he'), 'he')).toBe(`${FSI}Coca-Cola${PDI}`);
  });
});
