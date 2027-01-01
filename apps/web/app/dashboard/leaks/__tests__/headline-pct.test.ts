import { describe, expect, it } from 'vitest';
import { createTranslator } from '@/lib/i18n/translate';
import { overview } from '@/lib/i18n/messages/overview';
import { reports } from '@/lib/i18n/messages/reports';
import { headlinePct } from '../headline-pct';
import { openHintKey, pctState } from '../../reports/monthly/logic';

const th = createTranslator('he', overview);
const hero = (over: object) => ({ leakIls: 87, spendIls: 3100, leakPct: 0.028, invoiceCount: 2, matchedInvoiceCount: 2, pendingLinkCount: 0, ...over });
const say = (over: object) => headlinePct(hero(over), 'he', th, (pct) => `${pct} מההוצאה`);

describe('the headline percent follows the home', () => {
  it('few checked invoices: the home\'s words, no percent', () => {
    expect(say({})).toBe('מוקדם לאחוז: נבדקו רק 2 חשבוניות');
    expect(say({ matchedInvoiceCount: 1 })).toBe('מוקדם לאחוז: נבדקה רק חשבונית אחת');
  });
  it('five or more: the percent; nothing bought: no sentence', () => {
    expect(say({ matchedInvoiceCount: 5 })).toBe('2.8% מההוצאה');
    expect(say({ matchedInvoiceCount: 9, spendIls: 0, leakPct: null })).toBeNull();
    expect(say({ matchedInvoiceCount: 0, spendIls: 0, leakPct: null })).toBeNull();
  });
});

describe('the monthly report', () => {
  it('goes by the checked invoices, not by all of them', () => {
    expect(pctState({ spendAgorot: 310000, leakPct: 0.028, checkedInvoiceCount: 2 })).toBe('thin');
    expect(pctState({ spendAgorot: 310000, leakPct: 0.028, checkedInvoiceCount: 5 })).toBe('pct');
    expect(pctState({ spendAgorot: 0, leakPct: null, checkedInvoiceCount: 0 })).toBe('none');
  });
  it('a report closed before the count was kept stays as it was sent', () => {
    expect(pctState({ spendAgorot: 310000, leakPct: 0.028 })).toBe('pct');
  });
  it('a month that has ended and is not closed yet is not "still open"', () => {
    const now = new Date('2027-01-01T08:00:00Z');
    expect(openHintKey('2027-01', now)).toBe('status.openHint');
    expect(openHintKey('2026-12', now)).toBe('status.endedHint');
    expect(reports.he.status.endedHint).toBe('הדוח עוד לא נסגר, והמספרים יכולים לזוז.');
  });
});
