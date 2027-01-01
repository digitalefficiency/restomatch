import { describe, expect, it } from 'vitest';
import { formatIls } from '@/lib/money';
import type { DecisionRecord } from '@/lib/invoices/types';
import { buildPayRun, type Group } from '../model';
import {
  creditLineAmount,
  csvColumns,
  decidedToday,
  rowActionOf,
  dueText,
  groupFileTitle,
  groupTitle,
  heldCsvRow,
  noteText,
  payableCsvRow,
  payRunT,
  rowWhy,
  sentenceText,
  totalText,
  type Ctx,
} from '../text';
import { countWords } from '@/lib/copy/words';
import { claim, decisionHold, demo, DEMO_NOW, entry, holding, row, TZ } from './fixtures';

const strip = (s: string) => s.replace(/[\u2068\u2069]/g, '').replace(/\u00a0/g, ' ');
const ilsHe = (v: number) => strip(formatIls(v, { locale: 'he', maximumFractionDigits: 2 }));
/** ₪ in an export cell: no direction marks (the CSV's `plain`). */
const csvIls = (v: number) => ilsHe(v).replace(/[\u200e\u200f]/g, '');
const he: Ctx = { t: payRunT('he'), locale: 'he', now: DEMO_NOW, timeZone: TZ, today: '2026-10-25' };
const en: Ctx = { t: payRunT('en'), locale: 'en', now: DEMO_NOW, timeZone: TZ, today: '2026-10-25' };
/** A payable row with a credit of `excl` agorot before VAT (and `vat` on VAT), as `payRun.list` returns it. */
const creditRow = (excl: number, vat = 0) =>
  row({
    number: 'CR-1',
    total: 500,
    creditIls: (excl + vat) / 100,
    claims: [...(excl ? [claim({ amount: excl / 100, basis: 'excl' })] : []), ...(vat ? [claim({ amount: vat / 100, basis: 'vat', type: 'VAT_MISMATCH' })] : [])],
  });

function decision(p: Partial<DecisionRecord> = {}): DecisionRecord {
  return {
    gapId: 'g',
    result: 'credit',
    at: new Date('2026-10-25T07:30:00Z'),
    role: 'owner',
    inPlaceOf: null,
    amountAgorot: 3870,
    basis: 'excl',
    reasonCode: null,
    reasonText: null,
    byYou: true,
    ...p,
  } as DecisionRecord;
}

describe('the reference\'s own lines on the demo day (25.10.2026)', () => {
  const d = demo('owner');
  const m = buildPayRun(d.rows, d.entries);
  const why = (g: Group) => g.rows.map((r) => rowWhy(r, g, he)).map((w) => ({ line: strip(w.line), sub: w.sub && strip(w.sub), also: w.also }));

  it('the group names, by the viewer', () => {
    expect(m.groups.map((g) => groupTitle(g, 'owner', he))).toEqual([
      'מחכות להחלטה שלכם',
      'מחכות להחלטה של הניהול',
      'ממתינות לשיוך',
      'חסר מספר הקצאה',
    ]);
    const dm = demo('manager');
    const mm = buildPayRun(dm.rows, dm.entries);
    expect(mm.groups.map((g) => groupTitle(g, 'manager', he)).slice(0, 2)).toEqual(['מחכות להחלטה שלכם', 'מחכות להחלטה של הבעלים']);
    expect(m.groups.map((g) => groupTitle(g, 'owner', en))).toEqual([
      'Waiting for your decision',
      'Waiting for a decision by management',
      'Awaiting link',
      'Missing allocation number',
    ]);
  });

  it('a row held for a decision: "פער של ₪X לפני מע״מ · N ימים" and the rule\'s phrase under it', () => {
    expect(why(m.groups[0]!)).toEqual([
      { line: `פער של ${ilsHe(38.7)} לפני מע״מ · 10 ימים`, sub: 'חיוב על יותר ממה שהתקבל חוסם תשלום.', also: '' },
      { line: `פער של ${ilsHe(104.8)} לפני מע״מ · 4 ימים`, sub: 'עליית מחיר של 10% ומעלה חוסמת תשלום.', also: '' },
    ]);
    expect(why(m.groups[1]!)).toEqual([
      { line: `פער של ${ilsHe(100)} לפני מע״מ · 6 ימים`, sub: `הפערים בחשבונית בין ${strip(formatIls(50, { locale: 'he' }))} ל־${strip(formatIls(300, { locale: 'he' }))} לפני מע״מ.`, also: '' },
      { line: `פער של ${ilsHe(52.5)} לפני מע״מ · 5 ימים`, sub: `הפערים בחשבונית בין ${strip(formatIls(50, { locale: 'he' }))} ל־${strip(formatIls(300, { locale: 'he' }))} לפני מע״מ.`, also: '' },
    ]);
  });

  it('waiting to be linked: the delivery-notes sentence only on a consolidated invoice', () => {
    expect(why(m.groups[2]!).map((w) => w.line)).toEqual(['השיוך לתעודות המשלוח עוד לא פעיל.', 'מחכה לשיוך להזמנה.']);
  });

  it('a missing allocation number asks the supplier, with its own VAT', () => {
    expect(why(m.groups[3]!).map((w) => w.line)).toEqual([`בקשו את המספר מהספק, כדי לקזז ${ilsHe(1123.2)} מע״מ.`]);
  });

  it('the sentence: ₪296.00 before VAT holds ₪10,148.93 including VAT', () => {
    const s = sentenceText(m.sentence, he);
    expect(strip(s.text)).toBe(`פערים של ${ilsHe(296)} לפני מע״מ מחזיקים חשבוניות של ${ilsHe(10148.93)} כולל מע״מ.`);
    expect(s.amounts.map(strip)).toEqual([ilsHe(296), ilsHe(10148.93)]);
    expect(strip(sentenceText(m.sentence, en).text)).toBe('Gaps of ₪296.00 before VAT hold invoices of ₪10,148.93 incl. VAT.');
  });

  it('the due date as text with its quiet remainder', () => {
    const sh = d.ids.sh24121;
    expect(dueText(sh, he)).toEqual({ date: '14.11.2026', rest: 'נותרו 20 ימים', notices: [] });
    expect(dueText(sh, en)).toEqual({ date: '14.11.2026', rest: '20 days left', notices: [] });
  });

  it('the groups\' names count their invoices ("מחכה" for one, "מחכות" for two or more)', () => {
    const g = m.groups[1]!;
    expect(groupTitle({ ...g, count: 1 }, 'owner', he)).toBe('מחכה להחלטה של הניהול');
    expect(groupTitle({ ...g, count: 2 }, 'owner', he)).toBe('מחכות להחלטה של הניהול');
    expect(groupTitle({ ...g, count: 1234 }, 'owner', he)).toBe('מחכות להחלטה של הניהול');
    expect(groupTitle({ ...m.groups[0]!, count: 1 }, 'owner', he)).toBe('מחכה להחלטה שלכם');
  });

  it('the totals row of what can be paid', () => {
    expect(totalText(8, he)).toBe('סך הכול, 8 חשבוניות');
    expect(totalText(1, he)).toBe('סך הכול, חשבונית אחת');
    expect(totalText(8, en)).toBe('Total, 8 invoices');
  });
});

describe('the sentence\'s forms', () => {
  it('one gap holds one invoice', () => {
    const s = sentenceText({ kind: 'sum', gaps: 1, open: { excl: 3870, incl: 0, vat: 0 }, invoices: 1, invoiceAgorot: 83358, unknownInvoices: 0 }, he);
    expect(strip(s.text)).toBe(`פער של ${ilsHe(38.7)} לפני מע״מ מחזיק חשבונית של ${ilsHe(833.58)} כולל מע״מ.`);
    expect(strip(sentenceText({ kind: 'sum', gaps: 1, open: { excl: 3870, incl: 0, vat: 0 }, invoices: 1, invoiceAgorot: 83358, unknownInvoices: 0 }, en).text)).toBe(
      'A gap of ₪38.70 before VAT holds an invoice of ₪833.58 incl. VAT.',
    );
  });

  it('two gaps on one invoice: the verb follows the gaps, the noun the invoices', () => {
    const s = sentenceText({ kind: 'sum', gaps: 2, open: { excl: 9000, incl: 0, vat: 0 }, invoices: 1, invoiceAgorot: 50000, unknownInvoices: 0 }, he);
    expect(strip(s.text)).toBe(`פערים של ${ilsHe(90)} לפני מע״מ מחזיקים חשבונית של ${ilsHe(500)} כולל מע״מ.`);
  });

  it('no invoice held for a decision', () => {
    expect(sentenceText({ kind: 'none' }, he).text).toBe('אין פער שמחזיק חשבונית.');
    expect(sentenceText({ kind: 'none' }, en).text).toBe('No gap holds an invoice.');
  });

  it('some holdings did not load: no sum, never "none"', () => {
    expect(sentenceText({ kind: 'unknown', unread: 2 }, he)).toEqual({ text: 'לא כל הפרטים נטענו, רעננו את הדף.', amounts: [] });
    expect(sentenceText({ kind: 'unknown', unread: 2 }, en).text).toBe('Not every detail loaded, refresh the page.');
  });

  it('never ₪0: gaps with no ₪ are counted, not priced', () => {
    const s = sentenceText({ kind: 'sum', gaps: 2, open: { excl: 0, incl: 0, vat: 0 }, invoices: 2, invoiceAgorot: 120000, unknownInvoices: 0 }, he);
    expect(strip(s.text)).toBe(`2 פערים מחזיקים חשבוניות של ${ilsHe(1200)} כולל מע״מ.`);
    expect(strip(s.text)).not.toMatch(/(^|[^\d,.])0\.00/);
  });

  it('an invoice without a total is never summed as known: the count, then how many have no amount', () => {
    const all = sentenceText({ kind: 'sum', gaps: 1, open: { excl: 3870, incl: 0, vat: 0 }, invoices: 1, invoiceAgorot: 0, unknownInvoices: 1 }, he);
    expect(strip(all.text)).toBe(`פער של ${ilsHe(38.7)} לפני מע״מ מחזיק חשבונית ללא סכום ידוע.`);
    expect(all.amounts).toEqual([formatIls(38.7, { locale: 'he', maximumFractionDigits: 2 })]);
    expect(strip(all.text)).not.toContain('0.00');
    const two = sentenceText({ kind: 'sum', gaps: 2, open: { excl: 9000, incl: 0, vat: 0 }, invoices: 2, invoiceAgorot: 0, unknownInvoices: 2 }, he);
    expect(strip(two.text)).toBe(`פערים של ${ilsHe(90)} לפני מע״מ מחזיקים 2 חשבוניות ללא סכום ידוע.`);
    // Some known, some not: never the known part alone as if it were all.
    const some = sentenceText({ kind: 'sum', gaps: 3, open: { excl: 9000, incl: 0, vat: 0 }, invoices: 3, invoiceAgorot: 50000, unknownInvoices: 1 }, he);
    expect(strip(some.text)).toBe(`פערים של ${ilsHe(90)} לפני מע״מ מחזיקים 3 חשבוניות, 1 ללא סכום ידוע.`);
    expect(strip(some.text)).not.toContain(ilsHe(500));
    expect(strip(sentenceText({ kind: 'sum', gaps: 1, open: { excl: 3870, incl: 0, vat: 0 }, invoices: 1, invoiceAgorot: 0, unknownInvoices: 1 }, en).text)).toBe(
      'A gap of ₪38.70 before VAT holds 1 invoice of unknown amount.',
    );
    expect(strip(sentenceText({ kind: 'sum', gaps: 3, open: { excl: 9000, incl: 0, vat: 0 }, invoices: 3, invoiceAgorot: 50000, unknownInvoices: 1 }, en).text)).toBe(
      'Gaps of ₪90.00 before VAT hold 3 invoices, 1 of unknown amount.',
    );
  });

  it('every form stays one line of at most 12 words, on three VAT bases too (README)', () => {
    const open = { excl: 3870, incl: 117000, vat: 900 };
    for (const c of [he, en]) {
      for (const [invoices, invoiceAgorot, unknownInvoices] of [
        [3, 200358, 0],
        [3, 0, 3],
        [3, 100000, 1],
      ] as const) {
        const text = sentenceText({ kind: 'sum', gaps: 3, open, invoices, invoiceAgorot, unknownInvoices }, c).text;
        expect(countWords(text), text).toBeLessThanOrEqual(12);
      }
    }
  });

  it('mixed bases are each printed with their own basis (a duplicate\'s ₪ includes VAT)', () => {
    const s = sentenceText({ kind: 'sum', gaps: 2, open: { excl: 3870, incl: 117000, vat: 0 }, invoices: 2, invoiceAgorot: 200358, unknownInvoices: 0 }, he);
    expect(strip(s.text)).toBe(
      `פערים של ${ilsHe(38.7)} לפני מע״מ · ${ilsHe(1170)} כולל מע״מ מחזיקים חשבוניות של ${ilsHe(2003.58)} כולל מע״מ.`,
    );
  });
});

describe('rows the mock-up does not draw', () => {
  it('an undecided duplicate: today\'s sentence and its ₪ including VAT, never "פער של … לפני מע״מ"', () => {
    const dup = row({ number: 'DUP-1', total: 1170, holds: [{ kind: 'duplicate', ils: 1170 }] });
    const h = holding({ role: 'bookkeeper', viewer: 'bookkeeper', since: '2026-10-20T08:00:00Z', incl: 117000, kind: 'duplicate', severity: 'block' });
    const m = buildPayRun([dup], new Map([[dup.invoiceId, entry(dup, h)]]));
    const w = rowWhy(m.groups[0]!.rows[0]!, m.groups[0]!, he);
    expect(strip(w.line)).toBe(`עותק כפול · לא לשלם · ${ilsHe(1170)} כולל מע״מ · 5 ימים`);
    expect(w.sub).toBeNull();
    expect(w.line).not.toContain('לפני מע״מ');
    expect(groupTitle(m.groups[0]!, 'bookkeeper', he)).toBe('מחכה להחלטה שלכם');
    expect(groupTitle(m.groups[0]!, 'owner', he)).toBe('מחכה להחלטה שלכם');
  });

  it('a gap with no ₪ is counted, never priced at ₪0', () => {
    const r = row({ number: 'Z-1', total: 100, holds: [decisionHold()] });
    const m = buildPayRun([r], new Map([[r.invoiceId, entry(r, holding({ role: 'owner', viewer: 'owner', since: '2026-10-21T08:00:00Z' }))]]));
    expect(rowWhy(m.groups[0]!.rows[0]!, m.groups[0]!, he).line).toBe('פער אחד · 4 ימים');
  });

  it('a decision with a missing number says the number as its second reason', () => {
    const r = row({ number: 'DA-1', total: 900, holds: [decisionHold(), { kind: 'missing_allocation', vatIls: 137.29 }] });
    const m = buildPayRun([r], new Map([[r.invoiceId, entry(r, holding({ role: 'manager', viewer: 'manager', since: '2026-10-22T08:00:00Z', excl: 3000 }))]]));
    expect(strip(rowWhy(m.groups[0]!.rows[0]!, m.groups[0]!, he).also)).toBe(`חסר מספר הקצאה · ${ilsHe(137.29)} מע״מ · בקשו מהספק`);
  });

  it('an open page keeps today\'s sentence and says with whom its gap is', () => {
    const r = row({ number: 'PQ-1', total: 1000, holds: [{ kind: 'page_question' }] });
    const h = holding({ role: 'owner', viewer: 'manager', since: '2026-10-20T08:00:00Z', excl: 5000 });
    const m = buildPayRun([r], new Map([[r.invoiceId, entry(r, h, { pageQuestionOpen: true })]]));
    const w = rowWhy(m.groups[0]!.rows[0]!, m.groups[0]!, he);
    expect(w.line).toBe('עמוד של החשבונית מחכה להחלטה בתיבת הקליטה');
    expect(w.sub).toBe('אצל הבעלים 5 ימים.');
    expect(groupTitle(m.groups[0]!, 'manager', he)).toBe('מסיבות אחרות');
  });

  it('a decision whose holding could not be read names no role', () => {
    const r = row({ number: 'NOH-1', total: 400, holds: [decisionHold(20, 400)] });
    const m = buildPayRun([r], new Map());
    expect(rowWhy(m.groups[0]!.rows[0]!, m.groups[0]!, he)).toEqual({ line: 'ממתינה להחלטה על פער', sub: null, also: '' });
  });

  it('a decision decided between the two reads says what was decided, never that it still waits', () => {
    const r = row({ number: 'DEC-1', total: 400, holds: [decisionHold(20, 400)] });
    const d = decision({ result: 'as_billed', at: new Date('2026-10-22T10:00:00Z') });
    const m = buildPayRun([r], new Map([[r.invoiceId, entry(r, null, { lastDecision: d })]]));
    expect(rowWhy(m.groups[0]!.rows[0]!, m.groups[0]!, he)).toEqual({ line: 'הפער: שולם כפי שחויב · 22.10.2026', sub: null, also: '' });
  });

  it('with whom a gap is is said once: a second reason that is a decision says it, not the line under the first', () => {
    const r = row({ number: 'NB-1', total: 400, holds: [{ kind: 'note_billed_twice', ils: 12 }, decisionHold()] });
    const h = holding({ role: 'owner', viewer: 'manager', since: '2026-10-20T08:00:00Z', excl: 5000 });
    const m = buildPayRun([r], new Map([[r.invoiceId, entry(r, h)]]));
    const w = rowWhy(m.groups[0]!.rows[0]!, m.groups[0]!, he);
    expect(w.sub).toBeNull();
    expect(w.also).toBe('אצל הבעלים 5 ימים.');
  });

  it('a missing number names no gap that does not hold payment (as a payable row)', () => {
    const r = row({ number: 'AL-1', total: 400, holds: [{ kind: 'missing_allocation', vatIls: 61.02 }] });
    const h = holding({ role: 'owner', viewer: 'owner', since: '2026-10-20T08:00:00Z', excl: 0, severity: 'info' });
    const m = buildPayRun([r], new Map([[r.invoiceId, entry(r, h)]]));
    expect(rowWhy(m.groups[0]!.rows[0]!, m.groups[0]!, he).sub).toBeNull();
  });

  it('waiting to be linked with a routed gap still names who holds the gap (SPEC §8.3)', () => {
    const r = row({ number: 'L-1', total: 700, holds: [{ kind: 'pending_link' }] });
    const h = holding({ role: 'owner', viewer: 'manager', since: '2026-10-20T08:00:00Z', excl: 4000 });
    const m = buildPayRun([r], new Map([[r.invoiceId, entry(r, h)]]));
    expect(rowWhy(m.groups[0]!.rows[0]!, m.groups[0]!, he)).toEqual({ line: 'מחכה לשיוך להזמנה.', sub: 'אצל הבעלים 5 ימים.', also: '' });
  });

  it('an included invoice keeps main\'s sentence', () => {
    const r = row({ number: 'PAGE-2', total: 800, holds: [{ kind: 'included_in', invoiceId: 'c' }] });
    const m = buildPayRun([r], new Map());
    const g = m.groups[0]!;
    expect(rowWhy(g.included[0]!, g, he).line).toBe('נכללת בחשבונית אחרת שמשולמת, ולא משולמת לחוד');
  });

  it('a held copy with nothing left to decide keeps today\'s duplicate sentence', () => {
    const r = row({ number: 'DUP-2', total: 500, holds: [{ kind: 'duplicate', ils: 500 }] });
    const m = buildPayRun([r], new Map([[r.invoiceId, entry(r, null)]]));
    expect(rowWhy(m.groups[0]!.rows[0]!, m.groups[0]!, he).line).toBe('עותק כפול · לא לשלם');
  });
});

const d14 = () => row({ number: 'D-14', total: 1, due: '2026-11-14', bucket: 'later', daysToDue: 20 });

describe('the one link a held row keeps, in any group', () => {
  it('is chosen over all its reasons in main\'s order: the carrier, the open page, the questions, the reading', () => {
    expect(rowActionOf({ first: { kind: 'included_in', invoiceId: 'c' }, others: [] }, true)).toBe('carrier');
    expect(rowActionOf({ first: { kind: 'page_question' }, others: [{ kind: 'awaiting_question' }] }, true)).toBe('inbox');
    // A second reason keeps its link (it was read from the first reason only).
    expect(rowActionOf({ first: { kind: 'note_billed_twice', ils: 5 }, others: [{ kind: 'awaiting_review' }] }, true)).toBe('invoice');
    expect(rowActionOf({ first: { kind: 'note_billed_twice', ils: 5 }, others: [{ kind: 'awaiting_question' }] }, true)).toBe('questions');
    // The bookkeeper answers no question (payRun.list's canAnswer).
    expect(rowActionOf({ first: { kind: 'awaiting_question' }, others: [] }, false)).toBeNull();
    expect(rowActionOf({ first: { kind: 'duplicate', ils: 500 }, others: [] }, true)).toBeNull();
    // A consolidated invoice that waits leads the owner and management to its release; nobody else, and no other invoice.
    const waits = (consolidated: boolean) => ({ first: { kind: 'pending_link' as const }, others: [], entry: { consolidated } as never });
    expect(rowActionOf(waits(true), true, true)).toBe('release');
    expect(rowActionOf(waits(true), true, false)).toBeNull();
    expect(rowActionOf(waits(false), true, true)).toBeNull();
    expect(rowActionOf({ ...waits(true), others: [{ kind: 'page_question' }] }, true, true)).toBe('inbox');
    // The server's own order puts several flags on one invoice (holdReasonsOf): each keeps its link.
    expect(rowActionOf({ first: { kind: 'awaiting_count' }, others: [{ kind: 'awaiting_question' }] }, true)).toBe('questions');
    expect(rowActionOf({ first: { kind: 'awaiting_count' }, others: [{ kind: 'awaiting_question' }] }, false)).toBeNull();
    expect(rowActionOf({ first: { kind: 'pending_link' }, others: [{ kind: 'awaiting_review' }] }, true)).toBe('invoice');
    expect(rowActionOf({ first: { kind: 'duplicate', ils: 500 }, others: [{ kind: 'awaiting_question' }] }, true)).toBe('questions');
  });
});

describe('the due date', () => {
  it('reads "היום האחרון" on the day and "באיחור" once it has passed; nothing without a date', () => {
    expect(dueText(row({ number: 'D-0', total: 1, due: '2026-10-25', bucket: 'this_week', daysToDue: 0 }), he).rest).toBe('היום האחרון');
    expect(dueText(row({ number: 'D-1', total: 1, due: '2026-10-20', bucket: 'overdue', daysToDue: -5 }), he)).toMatchObject({ date: '20.10.2026', rest: 'באיחור' });
    expect(dueText(row({ number: 'D-1', total: 1, due: '2026-10-20', bucket: 'overdue', daysToDue: -5 }), en).rest).toBe('Overdue');
    expect(dueText(row({ number: 'D-2', total: 1, due: null }), he)).toEqual({ date: null, rest: null, notices: [] });
  });

  it('counts from the server\'s own day, so the words always match its bucket and daysToDue', () => {
    // 23:30 UTC is already the 26th in Israel; the server's day is still the 25th.
    const late: Ctx = { ...he, now: new Date('2026-10-25T23:30:00Z') };
    expect(dueText(row({ number: 'D-4', total: 1, due: '2026-10-26', bucket: 'this_week', daysToDue: 1 }), late).rest).toBe('נותר יום אחד');
    expect(dueText(row({ number: 'D-5', total: 1, due: '2026-10-25', bucket: 'this_week', daysToDue: 0 }), late).rest).toBe('היום האחרון');
  });

  it('a due day is a calendar day, never shifted by a far zone', () => {
    const far: Ctx = { ...he, timeZone: 'Pacific/Kiritimati' };
    expect(dueText(d14(), far).date).toBe('14.11.2026');
  });

  it('keeps its notices as quiet words', () => {
    const r = row({
      number: 'D-3',
      total: 1,
      due: '2026-11-30',
      exceedsLawLimit: true,
      termsCheck: { verdict: 'shorter', agreedDue: '2026-11-30', printedDue: '2026-11-15', printedSource: 'date' },
    });
    expect(dueText(r, he).notices).toEqual(['מעבר לתקרת החוק', 'תנאים קצרים מהמוסכם · בחשבונית 15.11.2026 · מוסכם 30.11.2026']);
  });
});

describe('the note of a decided gap on a payable row', () => {
  it('a credit request, decided today: the invoice\'s credit with its basis', () => {
    const r = creditRow(3870);
    expect(strip(noteText({ row: r, decision: decision() }, he)!)).toBe(`${ilsHe(38.7)} בבקשת זיכוי, לפני מע״מ · הוחלט היום`);
    expect(strip(noteText({ row: r, decision: decision() }, en)!)).toBe('₪38.70 in the credit request, before VAT · Decided today');
    expect(decidedToday(decision(), he)).toBe(true);
  });

  it('two credits on one invoice: the whole credit to offset, never only the last decision\'s', () => {
    const r = creditRow(3870 + 5000);
    expect(strip(noteText({ row: r, decision: decision({ amountAgorot: 5000 }) }, he)!)).toBe(`${ilsHe(88.7)} בבקשת זיכוי, לפני מע״מ · הוחלט היום`);
  });

  it('a credit on two bases: a part per basis', () => {
    const r = creditRow(10000, 1700);
    expect(strip(noteText({ row: r, decision: decision() }, he)!)).toBe(
      `${ilsHe(100)} בבקשת זיכוי, לפני מע״מ · ${ilsHe(17)} בבקשת זיכוי, מע״מ · הוחלט היום`,
    );
  });

  it('a credit whose basis cannot be proved says that the bases differ', () => {
    const r = row({ number: 'CR-9', total: 500, creditIls: 30, claims: [claim({ amount: 30, basis: 'excl', resolutionStatus: 'open' }), claim({ amount: 5, basis: 'vat' })] });
    expect(strip(noteText({ row: r, decision: null }, he)!)).toBe(`${ilsHe(30)} בבקשת זיכוי, בסיסי מע״מ שונים`);
  });

  it('a credit beside a last decision of another kind: both, and when', () => {
    const r = creditRow(3870);
    const d = decision({ result: 'as_billed', at: new Date('2026-10-22T10:00:00Z') });
    expect(strip(noteText({ row: r, decision: d }, he)!)).toBe(`${ilsHe(38.7)} בבקשת זיכוי, לפני מע״מ · הפער: שולם כפי שחויב · 22.10.2026`);
  });

  it('a credit decision with nothing left to offset prints no amount (never ₪0)', () => {
    const r = row({ number: 'CR-0', total: 500 });
    expect(noteText({ row: r, decision: decision() }, he)).toBe('הפער: נוסף לבקשת הזיכוי · הוחלט היום');
  });

  it('paid as billed, decided on an earlier day (the date, never "היום")', () => {
    const d = decision({ result: 'as_billed', at: new Date('2026-10-22T10:00:00Z') });
    expect(noteText({ row: row({ number: 'AB-1', total: 1 }), decision: d }, he)).toBe('הפער: שולם כפי שחויב · 22.10.2026');
    expect(decidedToday(d, he)).toBe(false);
  });

  it('"today" is the restaurant\'s calendar day, as "הוחלט היום" says it', () => {
    const at = (iso: string) => decision({ at: new Date(iso) });
    // 25.10.2026 is the day Israel leaves summer time (02:00 → 01:00): in Israel it runs from
    // 24.10 21:00 UTC (UTC+3) to 25.10 22:00 UTC (UTC+2), 25 hours.
    expect(decidedToday(at('2026-10-24T21:01:00Z'), he)).toBe(true); // 00:01
    expect(decidedToday(at('2026-10-24T20:59:00Z'), he)).toBe(false); // 23:59 the day before
    expect(decidedToday(at('2026-10-25T21:59:00Z'), he)).toBe(true); // 23:59
    // A clock a little behind the decision's: tomorrow's date is never tinted as today.
    expect(decidedToday(at('2026-10-25T22:01:00Z'), he)).toBe(false); // 00:01 the next day
  });

  it('a credit on a row whose holding could not be read: the credit words only, with no "when"', () => {
    expect(strip(noteText({ row: creditRow(3870), decision: null }, he)!)).toBe(`${ilsHe(38.7)} בבקשת זיכוי, לפני מע״מ`);
  });

  it('no decision and no credit, no note', () => {
    expect(noteText({ row: row({ number: 'N-1', total: 1 }), decision: null }, he)).toBeNull();
  });
});

describe('the credit line', () => {
  it('its forms stay within two words of each other (W2-16 counts this line whichever form shows)', () => {
    const line = (credit: Parameters<typeof creditLineAmount>[0]) => `${he.t('desk.credit')}: ${creditLineAmount(credit, he)}`;
    const zero = countWords(he.t('desk.zeroCredit'));
    for (const credit of [
      { agorot: 12000, byBasis: { excl: 12000, incl: 0, vat: 0 } },
      { agorot: 13700, byBasis: { excl: 12000, incl: 0, vat: 1700 } },
      { agorot: 13700, byBasis: null },
    ]) {
      expect(Math.abs(countWords(line(credit)) - zero)).toBeLessThanOrEqual(2);
    }
  });

  it('states its basis, a part per basis, or that the bases differ', () => {
    expect(strip(creditLineAmount({ agorot: 12000, byBasis: { excl: 12000, incl: 0, vat: 0 } }, he)!)).toBe(`${ilsHe(120)} לפני מע״מ`);
    expect(strip(creditLineAmount({ agorot: 13700, byBasis: { excl: 12000, incl: 0, vat: 1700 } }, he)!)).toBe(`${ilsHe(120)} לפני מע״מ · ${ilsHe(17)} מע״מ`);
    expect(strip(creditLineAmount({ agorot: 13700, byBasis: null }, he)!)).toBe(`${ilsHe(137)} · בסיסי מע״מ שונים`);
    expect(creditLineAmount({ agorot: 0, byBasis: { excl: 0, incl: 0, vat: 0 } }, he)).toBeNull();
  });
});

describe('the export: what the screen shows, with the reason and the basis of every amount', () => {
  const d = demo('owner');
  const m = buildPayRun(d.rows, d.entries);

  it('columns name the basis in their heads', () => {
    expect(csvColumns(he.t).map((c) => c.label)).toEqual([
      'ספק',
      'מספר חשבונית',
      'תאריך',
      'לתשלום עד',
      'קבוצה',
      'סיבה או הערה',
      'סכום החשבונית (כולל מע״מ)',
      'פער פתוח, ₪ לפני מע״מ',
      'פער פתוח, ₪ כולל מע״מ',
      'פער פתוח, ₪ מע״מ',
      'זיכוי לבקש, ₪ לפני מע״מ',
      'זיכוי לבקש, ₪ מע״מ',
    ]);
  });

  /** No direction mark (FSI/PDI, RLM/LRM) in any cell of a file. */
  const MARKS = /[\u200e\u200f\u2066-\u2069]/;

  it('a held row: its group (named by its role in a file), its reason, its total and its open gap by basis, as numbers', () => {
    const g = m.groups[0]!;
    const r = heldCsvRow(g.rows[0]!, g, groupFileTitle(g, 'owner', he), 'ירקות השרון', he);
    expect(r).toEqual({
      supplier: 'ירקות השרון',
      invoice: 'SH-24121',
      date: '2026-10-15',
      due: '2026-11-14',
      group: 'מחכות להחלטה של הבעלים',
      reason: `פער של ${ilsHe(38.7).replace(/\u200f|\u200e/g, '')} לפני מע״מ · 10 ימים · חיוב על יותר ממה שהתקבל חוסם תשלום.`.replace(/\u00a0/g, ' '),
      total: 833.58,
      openExcl: 38.7,
      openIncl: '',
      openVat: '',
      creditExcl: '',
      creditVat: '',
    });
    expect(Object.values(r).some((v) => typeof v === 'string' && MARKS.test(v))).toBe(false);
  });

  it('the viewer\'s own group is never "שלכם" in a file; the others keep their names', () => {
    expect(groupFileTitle(m.groups[0]!, 'owner', he)).toBe('מחכות להחלטה של הבעלים');
    expect(groupFileTitle(m.groups[1]!, 'owner', he)).toBe('מחכות להחלטה של הניהול');
    expect(groupFileTitle(m.groups[0]!, 'owner', en)).toBe('Waiting for a decision by the owner');
    const dup = row({ number: 'DUP-8', total: 500, holds: [{ kind: 'duplicate', ils: 500 }] });
    const bm = buildPayRun([dup], new Map([[dup.invoiceId, entry(dup, holding({ role: 'bookkeeper', viewer: 'bookkeeper', since: '2026-10-20T08:00:00Z', incl: 50000, kind: 'duplicate' }))]]));
    expect(groupFileTitle(bm.groups[0]!, 'bookkeeper', en)).toBe('Waiting for a decision by bookkeeping');
    expect(groupTitle({ ...bm.groups[0]!, count: 3 }, 'bookkeeper', en)).toBe('Waiting for your decision');
  });

  it('a payable row: its note, its total, no open gap', () => {
    const p = { ...m.payable[0]!, row: { ...m.payable[0]!.row, creditIls: 38.7, claims: [claim({ amount: 38.7, basis: 'excl' })] }, decision: decision() };
    const r = payableCsvRow(p, 'ניתן לשלם', 'מאפיית ברנר', he);
    expect(r).toMatchObject({ invoice: 'BR-24121', group: 'ניתן לשלם', total: 596.18, openExcl: '', creditExcl: 38.7, creditVat: '' });
    expect(String(r.reason)).toBe(`${ilsHe(38.7).replace(/\u200f|\u200e/g, '')} בבקשת זיכוי, לפני מע״מ · הוחלט היום`);
    expect(MARKS.test(String(r.reason))).toBe(false);
  });

  it('an undecided duplicate puts its open ₪ in the "including VAT" column only; a gap on two bases fills both', () => {
    const dup = row({ number: 'DUP-9', total: 1170, holds: [{ kind: 'duplicate', ils: 1170 }] });
    const two = row({ number: 'TWO-9', total: 900, holds: [decisionHold(), { kind: 'missing_allocation', vatIls: 61 }] });
    const mm = buildPayRun(
      [dup, two],
      new Map([
        [dup.invoiceId, entry(dup, holding({ role: 'bookkeeper', viewer: 'owner', since: '2026-10-20T08:00:00Z', incl: 117000, kind: 'duplicate' }))],
        [two.invoiceId, entry(two, holding({ role: 'owner', viewer: 'owner', since: '2026-10-21T08:00:00Z', excl: 5000, vat: 900 }))],
      ]),
    );
    const csvOf = (n: string) => {
      const g = mm.groups.find((x) => x.rows.some((r) => r.row.invoiceNumber === n))!;
      return heldCsvRow(g.rows.find((r) => r.row.invoiceNumber === n)!, g, groupFileTitle(g, 'owner', he), 'ספק', he);
    };
    expect(csvOf('DUP-9')).toMatchObject({ openExcl: '', openIncl: 1170, openVat: '' });
    const t = csvOf('TWO-9');
    expect(t).toMatchObject({ openExcl: 50, openIncl: '', openVat: 9 });
    // The second reason is said in the reason cell too.
    expect(String(t.reason)).toContain('חסר מספר הקצאה');
  });

  it('main\'s credit column, by basis; nothing when the split cannot be proved', () => {
    const two = creditRow(10000, 1700);
    const mm = buildPayRun([two], new Map());
    expect(payableCsvRow(mm.payable[0]!, 'ניתן לשלם', 'ספק', he)).toMatchObject({ creditExcl: 100, creditVat: 17 });
    const bad = row({ number: 'CR-8', total: 500, creditIls: 30, claims: [claim({ amount: 30, basis: 'excl', resolutionStatus: 'open' }), claim({ amount: 5, basis: 'vat' })] });
    const mb = buildPayRun([bad], new Map());
    const b = payableCsvRow(mb.payable[0]!, 'ניתן לשלם', 'ספק', he);
    expect(b).toMatchObject({ creditExcl: '', creditVat: '' });
    // The columns stay empty, and the note says the whole credit with no basis guessed.
    expect(String(b.reason)).toContain(`${csvIls(30)} בבקשת זיכוי, בסיסי מע״מ שונים`);
  });

  it('a held row\'s credit: in its columns when the basis is proved, else in its words (never left out)', () => {
    const one = row({ number: 'HC-1', total: 700, creditIls: 38.7, holds: [{ kind: 'awaiting_review' }], claims: [claim({ amount: 38.7, basis: 'excl' })] });
    const mixed = row({
      number: 'HC-2',
      total: 700,
      creditIls: 30,
      holds: [{ kind: 'awaiting_review' }],
      claims: [claim({ amount: 30, basis: 'excl', resolutionStatus: 'open' }), claim({ amount: 5, basis: 'vat', type: 'VAT_MISMATCH' })],
    });
    const mm = buildPayRun([one, mixed], new Map());
    const g = mm.groups.find((x) => x.id === 'other')!;
    const csvOf = (n: string) => heldCsvRow(g.rows.find((r) => r.row.invoiceNumber === n)!, g, 'מסיבות אחרות', 'ספק', he);
    expect(csvOf('HC-1')).toMatchObject({ creditExcl: 38.7, creditVat: '' });
    expect(String(csvOf('HC-1').reason)).not.toContain('זיכוי');
    const m2 = csvOf('HC-2');
    expect(m2).toMatchObject({ creditExcl: '', creditVat: '' });
    expect(String(m2.reason)).toContain(`לבדיקה · ${csvIls(30)} בבקשת זיכוי, בסיסי מע״מ שונים`);
  });

  it('a negative amount stays a number (never a text cell)', () => {
    const neg = row({ number: 'NEG-1', total: -120.5 });
    const mm = buildPayRun([neg], new Map());
    expect(payableCsvRow(mm.payable[0]!, 'ניתן לשלם', 'ספק', he).total).toBe(-120.5);
  });

  it('an included invoice has no amount (its ₪ is its carrier\'s)', () => {
    const page = row({ number: 'PAGE-2', total: 800, holds: [{ kind: 'included_in', invoiceId: 'c' }] });
    const mm = buildPayRun([page], new Map());
    const g = mm.groups[0]!;
    expect(heldCsvRow(g.included[0]!, g, 'מסיבות אחרות', 'ספק', he)).toMatchObject({ total: '', group: 'מסיבות אחרות' });
  });
});
