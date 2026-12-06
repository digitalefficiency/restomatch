// INV-01 · the payment block's words (SPEC §4.6; WORKPLAN slice 9, acceptance 7).
import { describe, expect, it } from 'vitest';
import type { InvoiceDetail } from '@/lib/invoices/types';
import { paymentWords } from '../screen-model';

type D = Parameters<typeof paymentWords>[0];
const detail = (over: Partial<D>): D =>
  ({
    payment: { status: 'held', reasons: ['decision'], onlyOpenGap: true },
    allocation: { required: false, number: null, valid: false, missing: false, vatAtRiskAgorot: null },
    reconciliation: { linesMatchSubtotal: true, vatMatches: true },
    queueOpenCount: 1,
    consolidated: false,
    ...over,
  }) as D;
const off = { fieldMounted: false, locale: 'he' as const };

describe('the status and its one sentence', () => {
  it('held by the open gap alone: "בהשהיה" and the release sentence', () => {
    const w = paymentWords(detail({}), off);
    expect(w.status).toEqual({ key: 'held', text: 'בהשהיה', pill: true });
    expect(w.line).toBe('ההחלטה על הפער תשחרר את החשבונית לתשלום.');
  });

  it('held for another reason too: never the release sentence, the reasons in their words', () => {
    const w = paymentWords(detail({ payment: { status: 'held', reasons: ['decision', 'duplicate'], onlyOpenGap: false } as InvoiceDetail['payment'] }), off);
    expect(w.line).toBe('פער פתוח מחכה להחלטה · כפולה אפשרית');
    expect(w.line).not.toContain('תשחרר');
  });

  it('a reason the screen says elsewhere is not said again (page question, included page, VAT, review)', () => {
    const w = paymentWords(
      detail({ payment: { status: 'held', reasons: ['page_question', 'included_in', 'missing_allocation', 'awaiting_review'], onlyOpenGap: false } as InvoiceDetail['payment'] }),
      off,
    );
    expect(w.status?.key).toBe('held');
    expect(w.line).toBeNull();
  });

  it('a pending link says the order (or the delivery notes of a consolidated invoice)', () => {
    const held = { status: 'held', reasons: ['pending_link'], onlyOpenGap: false } as InvoiceDetail['payment'];
    expect(paymentWords(detail({ payment: held }), off).line).toBe('מחכה לשיוך להזמנה');
    expect(paymentWords(detail({ payment: held, consolidated: true }), off).line).toBe('השיוך לתעודות המשלוח עוד לא פעיל');
  });

  it('payable with no open gap: the quiet word and "אין פער פתוח…"', () => {
    const w = paymentWords(detail({ payment: { status: 'payable', reasons: [], onlyOpenGap: false } as InvoiceDetail['payment'], queueOpenCount: 0 }), off);
    expect(w.status).toEqual({ key: 'payable', text: 'ניתן לשלם', pill: false });
    expect(w.line).toBe('אין פער פתוח, והחשבונית בין אלה שניתן לשלם.');
  });

  it('no payment facts (no state yet): no status, no sentence', () => {
    const w = paymentWords(detail({ payment: null }), off);
    expect(w.status).toBeNull();
    expect(w.line).toBeNull();
  });
});

describe('the check: no percentage, ever', () => {
  it('both agree', () => {
    const [check] = paymentWords(detail({}), off).checks;
    expect(check).toEqual({ key: 'lines', text: 'השורות מסתכמות בסכום שלפני מע״מ, והמע״מ תואם.', ok: true });
    expect(check!.text).not.toMatch(/%/);
  });

  it('says which part disagrees', () => {
    const text = (linesMatchSubtotal: boolean, vatMatches: boolean) =>
      paymentWords(detail({ reconciliation: { linesMatchSubtotal, vatMatches } }), off).checks[0]!.text;
    expect(text(true, false)).toBe('השורות מסתכמות בסכום שלפני מע״מ, והמע״מ אינו תואם.');
    expect(text(false, true)).toBe('השורות אינן מסתכמות בסכום שלפני מע״מ, והמע״מ תואם.');
    expect(text(false, false)).toBe('השורות אינן מסתכמות בסכום שלפני מע״מ, והמע״מ אינו תואם.');
  });

  it('a check that failed is not drawn as passed (no tick beside "אינו תואם")', () => {
    const ok = (linesMatchSubtotal: boolean, vatMatches: boolean) =>
      paymentWords(detail({ reconciliation: { linesMatchSubtotal, vatMatches } }), off).checks[0]!.ok;
    expect(ok(true, true)).toBe(true);
    expect(ok(true, false)).toBe(false);
    expect(ok(false, true)).toBe(false);
    expect(ok(false, false)).toBe(false);
  });

  it('no check before a match', () => {
    expect(paymentWords(detail({ reconciliation: null }), off).checks.map((c) => c.key)).not.toContain('lines');
  });
});

describe('the allocation fact is said once', () => {
  const required = (over: object) => ({ required: true, number: null, valid: false, missing: false, vatAtRiskAgorot: null, ...over }) as InvoiceDetail['allocation'];
  const allocationLine = (d: D, fieldMounted: boolean) =>
    paymentWords(d, { fieldMounted, locale: 'he' }).checks.find((c) => c.key === 'allocation')?.text ?? null;

  it('not required: the block says so, mounted field or not', () => {
    expect(allocationLine(detail({}), false)).toBe('מספר הקצאה לא נדרש בסכום הזה.');
    expect(allocationLine(detail({}), true)).toBe('מספר הקצאה לא נדרש בסכום הזה.');
  });

  it('where the field is mounted, the number and "missing" are the field\'s to say', () => {
    expect(allocationLine(detail({ allocation: required({ missing: true }) }), true)).toBeNull();
    expect(allocationLine(detail({ allocation: required({ number: '123456789', valid: true }) }), true)).toBeNull();
  });

  it('where it is not, the block says the number or that it is missing', () => {
    expect(allocationLine(detail({ allocation: required({ missing: true }) }), false)).toBe('חסר מספר הקצאה.');
    expect(allocationLine(detail({ allocation: required({ number: '123456789', valid: true }) }), false)).toBe('מספר הקצאה 123456789');
  });

  it('a missing number waits for an action (an amber dot, never a tick); "not required" and a number pass', () => {
    const ok = (d: D) => paymentWords(d, { fieldMounted: false, locale: 'he' }).checks.find((c) => c.key === 'allocation')?.ok;
    expect(ok(detail({ allocation: required({ missing: true }) }))).toBe(false);
    expect(ok(detail({ allocation: required({}) }))).toBe(false);
    expect(ok(detail({ allocation: required({ number: '123456789', valid: true }) }))).toBe(true);
    expect(ok(detail({}))).toBe(true);
  });
});

describe('English', () => {
  it('has every sentence', () => {
    const w = paymentWords(detail({}), { fieldMounted: false, locale: 'en' });
    expect(w.status?.text).toBe('On hold');
    expect(w.line).toBe('Deciding the gap releases the invoice for payment.');
    expect(w.checks.map((c) => c.text)).toEqual(['The lines add up to the pre-VAT total, and VAT matches.', 'No allocation number is needed for this amount.']);
  });
});
