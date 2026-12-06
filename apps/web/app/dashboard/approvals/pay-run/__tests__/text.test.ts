import { describe, expect, it } from 'vitest';
import { formatIls } from '@/lib/money';
import type { DecisionRecord } from '@/lib/invoices/types';
import { buildPayRun, type Group } from '../model';
import {
  csvColumns,
  decidedToday,
  dueText,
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
import { decisionHold, demo, DEMO_NOW, entry, holding, row, TZ } from './fixtures';

const strip = (s: string) => s.replace(/[\u2068\u2069]/g, '').replace(/\u00a0/g, ' ');
const ilsHe = (v: number) => strip(formatIls(v, { locale: 'he', maximumFractionDigits: 2 }));
const he: Ctx = { t: payRunT('he'), locale: 'he', now: DEMO_NOW, timeZone: TZ };
const en: Ctx = { t: payRunT('en'), locale: 'en', now: DEMO_NOW, timeZone: TZ };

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

  it('the totals row of what can be paid', () => {
    expect(totalText(8, he)).toBe('סך הכול, 8 חשבוניות');
    expect(totalText(1, he)).toBe('סך הכול, חשבונית אחת');
    expect(totalText(8, en)).toBe('Total, 8 invoices');
  });
});

describe('the sentence\'s three forms', () => {
  it('one gap holds one invoice', () => {
    const s = sentenceText({ gaps: 1, open: { excl: 3870, incl: 0, vat: 0 }, invoices: 1, invoiceAgorot: 83358 }, he);
    expect(strip(s.text)).toBe(`פער של ${ilsHe(38.7)} לפני מע״מ מחזיק חשבונית של ${ilsHe(833.58)} כולל מע״מ.`);
    expect(strip(sentenceText({ gaps: 1, open: { excl: 3870, incl: 0, vat: 0 }, invoices: 1, invoiceAgorot: 83358 }, en).text)).toBe(
      'A gap of ₪38.70 before VAT holds an invoice of ₪833.58 incl. VAT.',
    );
  });

  it('two gaps on one invoice: the verb follows the gaps, the noun the invoices', () => {
    const s = sentenceText({ gaps: 2, open: { excl: 9000, incl: 0, vat: 0 }, invoices: 1, invoiceAgorot: 50000 }, he);
    expect(strip(s.text)).toBe(`פערים של ${ilsHe(90)} לפני מע״מ מחזיקים חשבונית של ${ilsHe(500)} כולל מע״מ.`);
  });

  it('no invoice held for a decision', () => {
    expect(sentenceText(null, he).text).toBe('אין פער שמחזיק חשבונית.');
    expect(sentenceText(null, en).text).toBe('No gap holds an invoice.');
  });

  it('never ₪0: gaps with no ₪ are counted, not priced', () => {
    const s = sentenceText({ gaps: 2, open: { excl: 0, incl: 0, vat: 0 }, invoices: 2, invoiceAgorot: 120000 }, he);
    expect(strip(s.text)).toBe(`2 פערים מחזיקים חשבוניות של ${ilsHe(1200)} כולל מע״מ.`);
    expect(strip(s.text)).not.toMatch(/(^|[^\d,.])0\.00/);
  });

  it('mixed bases are each printed with their own basis (a duplicate\'s ₪ includes VAT)', () => {
    const s = sentenceText({ gaps: 2, open: { excl: 3870, incl: 117000, vat: 0 }, invoices: 2, invoiceAgorot: 200358 }, he);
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

describe('the due date', () => {
  it('reads "היום האחרון" on the day and "באיחור" once it has passed; nothing without a date', () => {
    expect(dueText(row({ number: 'D-0', total: 1, due: '2026-10-25' }), he).rest).toBe('היום האחרון');
    expect(dueText(row({ number: 'D-1', total: 1, due: '2026-10-20' }), he)).toMatchObject({ date: '20.10.2026', rest: 'באיחור' });
    expect(dueText(row({ number: 'D-2', total: 1, due: null }), he)).toEqual({ date: null, rest: null, notices: [] });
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
  it('a credit request, decided today', () => {
    expect(strip(noteText(decision(), he)!)).toBe(`${ilsHe(38.7)} בבקשת זיכוי, לפני מע״מ · הוחלט היום`);
    expect(strip(noteText(decision(), en)!)).toBe('₪38.70 in the credit request, before VAT · Decided today');
    expect(decidedToday(decision(), he)).toBe(true);
  });

  it('paid as billed, decided on an earlier day (the date, never "היום")', () => {
    const d = decision({ result: 'as_billed', at: new Date('2026-10-22T10:00:00Z') });
    expect(noteText(d, he)).toBe('הפער: שולם כפי שחויב · 22.10.2026');
    expect(decidedToday(d, he)).toBe(false);
  });

  it('no decision, no note', () => {
    expect(noteText(null, he)).toBeNull();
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
    ]);
  });

  it('a held row: its group, its reason, its total and its open gap by basis', () => {
    const g = m.groups[0]!;
    const r = heldCsvRow(g.rows[0]!, g, groupTitle(g, 'owner', he), 'ירקות השרון', he);
    expect({ ...r, reason: strip(String(r.reason)) }).toEqual({
      supplier: 'ירקות השרון',
      invoice: 'SH-24121',
      date: '2026-10-15',
      due: '2026-11-14',
      group: 'מחכות להחלטה שלכם',
      reason: `פער של ${ilsHe(38.7)} לפני מע״מ · 10 ימים · חיוב על יותר ממה שהתקבל חוסם תשלום.`,
      total: '833.58',
      openExcl: '38.70',
      openIncl: '',
      openVat: '',
    });
  });

  it('a payable row: its note, its total, no open gap', () => {
    const p = { ...m.payable[0]!, decision: decision() };
    const r = payableCsvRow(p, 'ניתן לשלם', 'מאפיית ברנר', he);
    expect(r).toMatchObject({ invoice: 'BR-24121', group: 'ניתן לשלם', total: '596.18', openExcl: '' });
    expect(strip(String(r.reason))).toBe(`${ilsHe(38.7)} בבקשת זיכוי, לפני מע״מ · הוחלט היום`);
  });

  it('an included invoice has no amount (its ₪ is its carrier\'s)', () => {
    const page = row({ number: 'PAGE-2', total: 800, holds: [{ kind: 'included_in', invoiceId: 'c' }] });
    const mm = buildPayRun([page], new Map());
    const g = mm.groups[0]!;
    expect(heldCsvRow(g.included[0]!, g, 'מסיבות אחרות', 'ספק', he)).toMatchObject({ total: '', group: 'מסיבות אחרות' });
  });
});
