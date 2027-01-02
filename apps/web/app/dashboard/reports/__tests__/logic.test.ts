import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  coverText,
  legacyTarget,
  deltaOf,
  isOpenMonth,
  monthKey,
  monthOptions,
  monthsBetween,
  nextSteps,
  parseMonth,
  parseTab,
  previousMonth,
  reportHref,
  sentLine,
  statusOf,
  totalsOf,
} from '../monthly/logic';
import { createTranslator } from '@/lib/i18n/translate';
import { LEAK_CLOSE_DAY } from '@restomatch/charts';
import { he as automationsHe } from '@/lib/i18n/messages/automations/he';
import { he as recoveryHe } from '@/lib/i18n/messages/recovery/he';
import { he as reportsHe } from '@/lib/i18n/messages/reports/he';
import { overview } from '@/lib/i18n/messages/overview';
import { formatIls } from '@/lib/money';
import { sameDaysChange } from '../../home/same-days';

// 25.10.2026 09:40 Israel (the lab clock).
const NOW = new Date('2026-10-25T06:40:00Z');

describe('tabs', () => {
  it('has the 3 owner tabs, the proof first', () => {
    expect(parseTab(undefined)).toBe('proof');
    expect(parseTab('by')).toBe('by');
    expect(parseTab('sent')).toBe('sent');
    expect(parseTab(['sent', 'by'])).toBe('sent');
    expect(parseTab('email')).toBe('proof');
  });
  it('keeps the month across a tab change', () => {
    expect(reportHref('by', '2026-09')).toBe('/dashboard/reports/monthly?tab=by&month=2026-09');
  });
});

describe('months (Israel time)', () => {
  it('uses the Israel day, not the UTC day', () => {
    // 31.10 22:30 UTC = 1.11 00:30 Israel (IST, +02:00 after 25.10).
    expect(monthKey(0, new Date('2026-10-31T22:30:00Z'))).toBe('2026-11');
    expect(monthKey(-1, new Date('2026-01-15T10:00:00Z'))).toBe('2025-12');
  });
  it('offers 12 months, newest first', () => {
    const o = monthOptions(NOW);
    expect(o).toHaveLength(12);
    expect(o[0]).toBe('2026-10');
    expect(o[11]).toBe('2025-11');
  });
  it('parses month=, then the old m= offset, inside the window', () => {
    expect(parseMonth({ month: '2026-09' }, NOW)).toBe('2026-09');
    expect(parseMonth({ month: '2024-01' }, NOW)).toBe('2026-10');
    expect(parseMonth({ month: 'nope' }, NOW)).toBe('2026-10');
    expect(parseMonth({ m: '-1' }, NOW)).toBe('2026-09');
    expect(parseMonth({ m: '3' }, NOW)).toBe('2026-10');
    expect(parseMonth({ m: '-40' }, NOW)).toBe('2026-10');
    expect(parseMonth({}, NOW)).toBe('2026-10');
  });
  it('counts months and steps back across a year', () => {
    expect(monthsBetween('2026-10', '2026-09')).toBe(-1);
    expect(monthsBetween('2026-01', '2025-11')).toBe(-2);
    expect(previousMonth('2026-01')).toBe('2025-12');
    expect(previousMonth('2026-10')).toBe('2026-09');
  });
});

describe('status pill', () => {
  it('closed on its date, open until its closing day; the other two carry no date', () => {
    expect(statusOf({ state: 'closed', closedAt: '2026-10-05T01:15:00Z' })).toEqual({ state: 'closed', date: '2026-10-05T01:15:00Z' });
    expect(statusOf({ state: 'open', closesOn: '2026-11-05' })).toEqual({ state: 'open', date: '2026-11-05T12:00:00Z' });
    expect(statusOf({ state: 'due', closesOn: '2026-10-05' })).toEqual({ state: 'due', date: null });
    expect(statusOf({ state: 'updating', closesOn: '2026-10-05' })).toEqual({ state: 'updating', date: null });
  });
  it('the e-mail line: sent, prepared, will go out; nothing for a day that passed with no e-mail', () => {
    const at = { generatedAt: '2026-10-05T04:45:00Z', sentAt: '2026-10-05T04:46:00Z' };
    expect(sentLine(at, '2026-10-05', NOW)).toEqual({ key: 'sent.sentOn', date: at.sentAt });
    expect(sentLine({ ...at, sentAt: null }, '2026-10-05', NOW)).toEqual({ key: 'sent.preparedOn', date: at.generatedAt });
    expect(sentLine(null, '2027-01-05', NOW)?.key).toBe('sent.sendOn');
    expect(sentLine(null, '2026-01-05', NOW)).toBeNull();
  });
});

describe('next steps', () => {
  const ctx = {
    month: '2026-09',
    thisMonth: '2026-10',
    suppliers: [
      { supplierId: 's-1', supplierName: 'תנובה' },
      { supplierId: null, supplierName: 'ללא ספק' },
    ],
  };
  it('maps each action to a T2 row with ₪ and one verb link', () => {
    const s = nextSteps(
      [
        { code: 'chaseOverdue', params: { count: 15, agorot: 85915 } },
        { code: 'decideOpen', params: { count: 4, agorot: 29600 } },
        { code: 'sendClaims', params: { count: 6, agorot: 45088 } },
        { code: 'linkPending', params: { count: 2 } },
      ],
      ctx,
    );
    expect(s.map((x) => [x.code, x.tier, x.agorot, x.count, x.href])).toEqual([
      ['chaseOverdue', 'T2', 85915, 15, '/dashboard/recovery'],
      ['decideOpen', 'T2', 29600, 4, '/dashboard/approvals'],
      ['sendClaims', 'T2', 45088, 6, '/dashboard/leaks/claims'],
      ['linkPending', 'T2', null, 2, '/dashboard/leaks/breakdown?m=-1'],
    ]);
  });
  it('G-08: held invoices ask "is this the same product?" on the mapping screen', () => {
    const [q] = nextSteps([{ code: 'answerQuestions', params: { count: 3 } }], ctx);
    expect(q).toMatchObject({ code: 'answerQuestions', tier: 'T2', agorot: null, count: 3, href: '/dashboard/catalog/mapping' });
  });
  it('invoices waiting for a count open on the month’s waiting invoices', () => {
    const [c] = nextSteps([{ code: 'finishCounts', params: { count: 2 } }], ctx);
    expect(c).toMatchObject({ code: 'finishCounts', tier: 'T2', agorot: null, count: 2, href: '/dashboard/invoices?month=-1&view=awaiting' });
  });
  it('links the supplier step to that supplier when the breakdown names it', () => {
    const [a] = nextSteps([{ code: 'talkToSupplier', params: { supplier: 'תנובה', supplierEn: 'Tnuva', pct: 0.021 } }], ctx);
    expect(a).toMatchObject({ tier: 'T2', href: '/dashboard/suppliers/s-1', supplier: { he: 'תנובה', en: 'Tnuva' }, pct: 0.021 });
    const [b] = nextSteps([{ code: 'talkToSupplier', params: { supplier: 'ללא ספק', pct: 0.03 } }], ctx);
    expect(b!.href).toBe('/dashboard/suppliers');
  });
  it('all clear is the one calm T3 row, also when there are no actions', () => {
    expect(nextSteps([{ code: 'allClear', params: {} }], ctx)).toEqual([{ code: 'allClear', tier: 'T3', agorot: null, count: null, href: null }]);
    expect(nextSteps([], ctx)[0]!.tier).toBe('T3');
  });
  it('links pending invoices to this month without an offset', () => {
    expect(nextSteps([{ code: 'linkPending', params: { count: 1 } }], { month: '2026-10', thisMonth: '2026-10' })[0]!.href).toBe(
      '/dashboard/leaks/breakdown',
    );
  });
});

describe('delta', () => {
  it('is colour-only-when-bad', () => {
    const prev = (leakIls: number | null, matchedInvoiceCount = 1) => ({ leakIls, matchedInvoiceCount });
    expect(deltaOf(76000, prev(746))).toEqual({ agorot: 1400, direction: 'up', bad: true });
    expect(deltaOf(74600, prev(760))).toEqual({ agorot: -1400, direction: 'down', bad: false });
    expect(deltaOf(100, prev(1))).toEqual({ agorot: 0, direction: 'same', bad: false });
    expect(deltaOf(100, null)).toBeNull();
    expect(deltaOf(100, prev(null))).toBeNull();
    // A month without a checked invoice is not a figure to compare with (home/same-days.ts): a first report shows no rise.
    expect(deltaOf(106240, prev(0, 0))).toBeNull();
    expect(deltaOf(106240, prev(0, 1))).toEqual({ agorot: 106240, direction: 'up', bad: true });
  });
});

describe('totals add up to the number, to the agora', () => {
  it('sums in integer agorot (no float drift)', () => {
    // 0.1 + 0.2 in ₪ floats is 0.30000000000000004; in agorot it is exactly 30.
    expect(totalsOf([0.1, 0.2], 30)).toEqual({ sumAgorot: 30, gapAgorot: 0, matches: true });
    expect(totalsOf([853.74 - 400, 400], 85374).matches).toBe(true);
  });
  it('reports the gap when the rows sit above the number (the per-invoice cap)', () => {
    expect(totalsOf([500, 400], 85374)).toEqual({ sumAgorot: 90000, gapAgorot: 4626, matches: false });
  });
});

describe('D11: the cover never shows ₪', () => {
  it('passes month and restaurant text', () => {
    expect(coverText(['דוח החודש', 'אוקטובר 2026', 'כפר הזיתים'])).toHaveLength(3);
  });
  it('throws on a shekel figure', () => {
    expect(() => coverText(['דוח החודש', '₪853.74'])).toThrow(/D11/);
  });
});

describe('legacy month pages land on their tab (308)', () => {
  it('digest → sent, proof → proof, leak report → by; the month is kept only when valid', () => {
    expect(legacyTarget('/dashboard/reports/digest', '2026-09')).toBe('/dashboard/reports/monthly?tab=sent&month=2026-09');
    expect(legacyTarget('/dashboard/reports/digest', undefined)).toBe('/dashboard/reports/monthly?tab=sent');
    expect(legacyTarget('/dashboard/leaks/proof', 'x')).toBe('/dashboard/reports/monthly?tab=proof');
    expect(legacyTarget('/dashboard/leaks/report', '2026-10')).toBe('/dashboard/reports/monthly?tab=by&month=2026-10');
  });
});

describe('partner wording (GLOSSARY §1)', () => {
  it('the reports namespace never demands', async () => {
    const { he } = await import('@/lib/i18n/messages/reports/he');
    const values = (o: unknown): string[] =>
      typeof o === 'string' ? [o] : o && typeof o === 'object' ? Object.values(o).flatMap(values) : [];
    const banned = /דריש|תביע|מחלוק|חוב(?![א-ת])|באיחור|לגבות|לגבייה|ויתרנו/;
    expect(values(he).filter((v) => banned.test(v))).toEqual([]);
  });
});

/**
 * 1.1: the home said "up 743 ₪ vs the same days in December" and the report "down 582.29 ₪ vs December"
 * about the same month. While a month is open both say the ONE sentence of the home.
 */
describe('an open month is compared with the same days, in the home’s own sentence', () => {
  const t = createTranslator('he', overview);
  const plain = (s: string) => s.replace(/[\u2066-\u2069\u200e\u200f]/g, '');
  const figures = (over: object) => ({ leakIls: 0, invoiceCount: 0, matchedInvoiceCount: 0, pendingLinkCount: 0, awaitingQuestionCount: 0, awaitingCountCount: 0, spendIls: 0, invoicesWithLeak: 0, monthStart: '2026-12-31T22:00:00.000Z', ...over });
  const jan1 = figures({ leakIls: 808, invoiceCount: 3, matchedInvoiceCount: 3, spendIls: 9000, invoicesWithLeak: 2 });
  const dec1 = figures({ monthStart: '2026-11-30T22:00:00.000Z', leakIls: 65, invoiceCount: 2, matchedInvoiceCount: 2, spendIls: 700, invoicesWithLeak: 1 });
  const say = (cur: object, prev: object | null) => {
    const c = sameDaysChange(cur as never, prev as never, t, 'he');
    return c && ('none' in c ? c.none : plain(`${c.word} ${c.text}`));
  };
  it('a rise against the same days; no percent on a thin base', () => {
    expect(say(jan1, dec1)).toBe(`עלייה של ${plain(formatIls(743, { locale: 'he' }))} לעומת אותם ימים בדצמבר`);
  });
  it('no checked invoice in the same days: no figure to compare with', () => {
    expect(say(jan1, { ...dec1, matchedInvoiceCount: 0, leakIls: 0 })).toBe('אין נתוני השוואה');
    expect(say(jan1, null)).toBe('אין נתוני השוואה');
  });
  it('nothing checked this month yet: nothing is compared', () => {
    expect(say(figures({}), dec1)).toBeNull();
  });
  it.each([
    ['2026-12-31T22:30:00Z', '2027-01', true], // 1.1 in Israel
    ['2026-12-31T21:30:00Z', '2026-12', true], // still 31.12
    ['2027-01-05T10:00:00Z', '2026-12', false],
    ['2027-01-28T10:00:00Z', '2027-01', true],
  ])('%s: %s is open = %s', (at, month, open) => {
    expect(isOpenMonth(month, new Date(at))).toBe(open);
  });
  it('the home and the report take the figure from the same loader and the sentence from the same function', () => {
    const read = (f: string) => readFileSync(new URL(f, import.meta.url), 'utf8');
    for (const src of [read('../../home/finance.tsx'), read('../monthly/page.tsx')]) {
      expect(src).toContain('loadHeroPair(THIS_MONTH');
      expect(src).toContain('sameDaysChange(');
    }
  });
});

describe('the words name the closing day', () => {
  it('the report, the e-mail settings and the automations list all say LEAK_CLOSE_DAY', () => {
    for (const text of [reportsHe.sent.note, recoveryHe.report.subtitle, automationsHe.items.monthlyReport.when]) {
      expect(text).toMatch(new RegExp(`ב[־-]${LEAK_CLOSE_DAY} `));
    }
  });
});
