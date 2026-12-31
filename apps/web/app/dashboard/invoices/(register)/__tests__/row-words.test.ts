import { describe, expect, it } from 'vitest';
import { stripIsolates } from '@/lib/i18n/translate';
import type { DecisionRecord, GapReason, GapRole, Holding } from '@/lib/invoices/types';
import { formatIls } from '@/lib/money';
import type { RegisterRow, UnreadReason } from '../model';
import { asSentence, whoText, whoWords } from '../row-words';
import { agorot, context, daysAgo, makeDecision, makeOpenRow, makeRow, NOW } from './make-row';

/**
 * INV-02 · the cell "אצל מי ולמה" (SPEC §2.2, §3.6; §8, point 3): an open gap, a decided one, an
 * invoice that waits to be linked, or nothing. The clock is NOW, 31.12.2026 09:30 in Israel.
 */

/** The rule whose phrase the owner approved: a bill for more than was received. */
const BILLED_OVER_RECEIVED: GapReason = {
  ruleId: 'severity-block',
  kind: 'billed_over_received',
  blockPricePercent: null,
  bandAgorot: null,
};

/** The state of an invoice that waits to be linked to its order. */
const TO_LINK = { state: 'awaiting_link', tab: 'awaiting', place: 'wait' } as const satisfies Partial<RegisterRow>;

/** An invoice that waits to be linked, with no gap. */
const waitingRow = (over: Partial<RegisterRow> = {}) => makeRow({ ...TO_LINK, ...over });

/** "₪30.00 לפני מע״מ" as `formatIls` prints it (the Hebrew text carries direction marks). */
const beforeVat = (shekels: number) => `${formatIls(shekels, { maximumFractionDigits: 2, locale: 'he' })} לפני מע״מ`;

/** An invoice whose gap was decided. */
const decidedRow = (over: Partial<DecisionRecord> = {}) =>
  makeRow({ state: 'claim_open', gapAgorot: 10_000, lastDecision: makeDecision(over) });

describe('an open gap', () => {
  it("the viewer's own: with you, how long, and why", () => {
    expect(whoWords(makeOpenRow({ reason: BILLED_OVER_RECEIVED }), context())).toEqual({
      kind: 'open',
      mine: true,
      who: 'אצלכם',
      wait: '10 ימים',
      reason: 'חיוב על יותר ממה שהתקבל חוסם תשלום',
      waiting: null,
    });
  });

  it.each<[GapRole, string]>([
    ['owner', 'אצל הבעלים'],
    ['manager', 'אצל הניהול'],
    ['bookkeeper', 'אצל הנהלת החשבונות'],
  ])('of the %s, for another viewer: the role by name, and not mine even when the viewer may decide it', (role, who) => {
    const row = makeOpenRow({ role, mine: false, decideGapId: 'gap-1' });
    expect(whoWords(row, context())).toMatchObject({ kind: 'open', mine: false, who });
  });

  it.each<[string, Date, string]>([
    ['today', NOW, 'מהיום'],
    ['yesterday', daysAgo(1), 'יום אחד'],
    ['two days ago', daysAgo(2), 'יומיים'],
  ])('that started %s says so in words', (_when, since, wait) => {
    expect(whoWords(makeOpenRow({ since }), context())).toMatchObject({ wait });
  });

  it("counts its days on the restaurant's calendar", () => {
    // 22:30 UTC on 30.12 is already 00:30 on 31.12 in Israel.
    const row = makeOpenRow({ since: new Date('2026-12-30T22:30:00Z') });
    expect(whoWords(row, context())).toMatchObject({ wait: 'מהיום' });
    expect(whoWords(row, context({ timeZone: 'UTC' }))).toMatchObject({ wait: 'יום אחד' });
  });

  it('that the manager passed on says so, and waits from that day', () => {
    const row = makeOpenRow({
      since: NOW,
      reason: BILLED_OVER_RECEIVED,
      passedOn: { byRole: 'manager', at: NOW, waitedDays: 3, carried: false },
    });
    expect(whoWords(row, context())).toMatchObject({ who: 'אצלכם', wait: 'מהיום', reason: 'הניהול העביר אחרי 3 ימים' });
  });

  it.each<[string, Partial<Holding>]>([
    ['a rule whose phrase the owner has not read', {}],
    [
      'a pass-on whose day is not known (the invoice was checked again)',
      { reason: BILLED_OVER_RECEIVED, passedOn: { byRole: 'manager', at: null, waitedDays: null, carried: true } },
    ],
  ])('with %s gives no reason', (_why, holding) => {
    expect(whoWords(makeOpenRow(holding), context())).toMatchObject({ kind: 'open', wait: '10 ימים', reason: null });
  });

  it('wins over an older decision on the same invoice', () => {
    const row = makeOpenRow({ role: 'manager', mine: false }, { lastDecision: makeDecision({ at: daysAgo(3) }) });
    expect(whoWords(row, context())).toMatchObject({ kind: 'open', who: 'אצל הניהול' });
  });

  it('on an invoice that waits to be linked says both: who holds it, and what the invoice waits for', () => {
    expect(whoWords(makeOpenRow({ openAgorot: agorot() }, TO_LINK), context())).toMatchObject({
      kind: 'open',
      who: 'אצלכם',
      wait: '10 ימים',
      waiting: 'מחכה לשיוך להזמנה',
    });
  });
});

describe('a decided gap', () => {
  it('says the result, that it was today, and the role that decided', () => {
    expect(whoWords(decidedRow(), context())).toEqual({
      kind: 'decided',
      result: 'הפער: נוסף לבקשת הזיכוי',
      when: 'הוחלט היום',
      by: 'בעלים',
    });
  });

  it.each<[string, DecisionRecord['result'], string]>([
    ['paid as billed', 'as_billed', 'הפער: שולם כפי שחויב'],
    ['a duplicate that was waived', 'not_duplicate', 'הפער: שולם כפי שחויב'],
    ['a copy that is held', 'duplicate_held', 'העותק מוחזק · לא ישולם'],
    ['a gap marked as checked', 'reviewed', 'סומן כנבדק'],
  ])('%s has its own result', (_what, result, words) => {
    expect(whoWords(decidedRow({ result }), context())).toMatchObject({ kind: 'decided', result: words });
  });

  it("of an earlier day gives the date of the decision, on the restaurant's calendar", () => {
    // 22:30 UTC on 29.12 is already 30.12 in Israel.
    const row = decidedRow({ at: new Date('2026-12-29T22:30:00Z') });
    expect(whoWords(row, context())).toMatchObject({ when: '30.12.2026' });
    expect(whoWords(row, context({ timeZone: 'UTC' }))).toMatchObject({ when: '29.12.2026' });
  });

  it("names the decision's own role, not the viewer's", () => {
    expect(whoWords(decidedRow({ role: 'manager' }), context({ viewer: 'owner' }))).toMatchObject({ by: 'ניהול' });
  });

  it('of another role says in whose place it was decided', () => {
    expect(whoWords(decidedRow({ inPlaceOf: 'manager' }), context())).toMatchObject({ by: 'בעלים, במקום הניהול' });
  });

  it('is still said on an invoice that was paid since', () => {
    const row = makeRow({ state: 'paid', tab: 'paid', place: 'paid', lastDecision: makeDecision({ at: daysAgo(9) }) });
    expect(whoWords(row, context())).toMatchObject({ result: 'הפער: נוסף לבקשת הזיכוי', when: '22.12.2026' });
  });

  it('with no recorded role names nobody', () => {
    expect(whoWords(decidedRow({ role: null }), context())).toMatchObject({ kind: 'decided', by: null });
  });

  it.each<[string, Partial<DecisionRecord>, string]>([
    ['a credit', { result: 'credit', amountAgorot: 3_000 }, `נוסף לבקשת הזיכוי, ${beforeVat(30)}`],
    ['paid as billed', { result: 'as_billed', amountAgorot: 2_000 }, `הפער של ${beforeVat(20)} נסגר, שולם כפי שחויב`],
  ])('that is only a part of the gap on a credit request says its own ₪: %s', (_what, over, result) => {
    const row = makeRow({ state: 'claim_open', gapAgorot: 5_000, lastDecision: makeDecision(over) });
    expect(stripIsolates((whoWords(row, context()) as { result: string }).result)).toBe(result);
  });

  it.each<[string, Partial<RegisterRow>, Partial<DecisionRecord>]>([
    ['the whole gap', { state: 'claim_open', gapAgorot: 5_000 }, { amountAgorot: 5_000 }],
    ['with no ₪ recorded', { state: 'claim_open', gapAgorot: 5_000 }, { amountAgorot: 0 }],
    ['on a paid invoice, whose credit is behind it', { state: 'paid', tab: 'paid', place: 'paid', gapAgorot: 5_000 }, { amountAgorot: 3_000 }],
  ])('names no ₪ beside the gap of the row when it is %s', (_when, over, decision) => {
    const row = makeRow({ ...over, lastDecision: makeDecision(decision) });
    expect(whoWords(row, context())).toMatchObject({ result: 'הפער: נוסף לבקשת הזיכוי' });
  });

  it('is a part too when the rest of the gap is the same ₪ on another VAT basis', () => {
    const lastDecision = makeDecision({ basis: 'vat', amountAgorot: 1_700 });
    const row = makeRow({ state: 'claim_open', gapAgorot: 3_400, lastDecision });
    const vat = formatIls(17, { maximumFractionDigits: 2, locale: 'he' });
    expect(stripIsolates((whoWords(row, context()) as { result: string }).result)).toBe(`נוסף לבקשת הזיכוי, ${vat} מע״מ`);
  });

  it('is only what a person decided: a credit with no decision on the row says nothing', () => {
    expect(whoWords(makeRow({ state: 'claim_open', gapAgorot: 10_000 }), context())).toBeNull();
  });
});

describe('an invoice that waits', () => {
  it('to be linked says it waits for its order', () => {
    expect(whoWords(waitingRow(), context())).toEqual({ kind: 'waiting', text: 'מחכה לשיוך להזמנה' });
  });

  it('and is consolidated waits for its delivery notes', () => {
    const row = waitingRow({ consolidated: true });
    expect(whoWords(row, context())).toEqual({ kind: 'waiting', text: 'השיוך לתעודות המשלוח עוד לא פעיל' });
  });

  it.each<[string, UnreadReason, boolean, string]>([
    ['a failed read', 'ocr_failed', false, 'הקריאה נכשלה'],
    ['a read with no lines', 'no_lines', false, 'נקראה בלי שורות'],
    ['a held check', 'held', false, 'ממתינה לבדיקה'],
    ['a held check of a consolidated invoice', 'held', true, 'ממתינה לבדיקה'],
  ])('%s says that, in place of the link', (_what, reason, consolidated, text) => {
    const row = waitingRow({ id: 'a', consolidated });
    expect(whoWords(row, context({ unread: { a: reason } }))).toEqual({ kind: 'waiting', text });
  });

  it('is not told by the failed read of another invoice', () => {
    const ctx = context({ unread: { b: 'ocr_failed' } });
    expect(whoWords(waitingRow({ id: 'a' }), ctx)).toEqual({ kind: 'waiting', text: 'מחכה לשיוך להזמנה' });
  });

  it('and has a gap that somebody holds says both, and the failed read in place of the link there too', () => {
    const row = makeOpenRow({ openAgorot: agorot() }, { ...TO_LINK, id: 'a' });
    expect(whoWords(row, context({ unread: { a: 'ocr_failed' } }))).toMatchObject({ kind: 'open', who: 'אצלכם', waiting: 'הקריאה נכשלה' });
  });
});

describe('every other invoice', () => {
  it.each<[string, Partial<RegisterRow>]>([
    ['being read', { state: 'in_ocr', tab: 'awaiting', place: 'wait' }],
    ['waiting for the count', { state: 'awaiting_count', tab: 'held', place: 'wait' }],
    ['waiting for the count, with a held check', { id: 'held', state: 'awaiting_count', tab: 'held', place: 'wait' }],
    ['clear', { state: 'clean' }],
    ['clear and consolidated', { state: 'clean', consolidated: true }],
    ['paid', { state: 'paid', tab: 'paid', place: 'paid' }],
  ])('%s: the cell is empty', (_what, over) => {
    expect(whoWords(makeRow(over), context({ unread: { held: 'held' } }))).toBeNull();
  });
});

describe('in English', () => {
  const en = context({ locale: 'en', unread: { unread: 'ocr_failed' } });

  it('an open gap on an invoice that waits to be linked', () => {
    const row = makeOpenRow({ role: 'manager', mine: false, reason: BILLED_OVER_RECEIVED }, TO_LINK);
    expect(whoWords(row, en)).toEqual({
      kind: 'open',
      mine: false,
      who: 'With management',
      wait: '10 days',
      reason: 'a bill for more than was received blocks payment',
      waiting: 'Waiting to be linked to an order',
    });
  });

  it('a decided gap, with the day in the same dd.MM.yyyy', () => {
    expect(whoWords(decidedRow({ at: daysAgo(9) }), en)).toEqual({
      kind: 'decided',
      result: 'The gap: Added to credit request',
      when: '22.12.2026',
      by: 'Owner',
    });
  });

  it('a failed read', () => {
    expect(whoWords(waitingRow({ id: 'unread' }), en)).toEqual({ kind: 'waiting', text: 'Reading failed' });
  });
});

describe('the reason on a line of its own', () => {
  it('is a sentence: a full stop, and in English a capital', () => {
    expect(asSentence('חיוב על יותר ממה שהתקבל חוסם תשלום')).toBe('חיוב על יותר ממה שהתקבל חוסם תשלום.');
    expect(asSentence('a bill for more than was received blocks payment')).toBe('A bill for more than was received blocks payment.');
  });
});

describe('the same cell as one line of text, for the export', () => {
  it.each<[string, RegisterRow, string]>([
    [
      'an open gap with its reason',
      makeOpenRow({ reason: BILLED_OVER_RECEIVED }),
      // A file goes on to others: the viewer's own role is named too.
      'אצל הבעלים · 10 ימים · חיוב על יותר ממה שהתקבל חוסם תשלום',
    ],
    [
      'an open gap with no reason, on an invoice that waits',
      makeOpenRow({ role: 'manager', mine: false }, TO_LINK),
      'אצל הניהול · 10 ימים · מחכה לשיוך להזמנה',
    ],
    ['a decision', decidedRow(), 'הפער: נוסף לבקשת הזיכוי · הוחלט היום · בעלים'],
    ['a decision with no recorded role', decidedRow({ role: null }), 'הפער: נוסף לבקשת הזיכוי · הוחלט היום'],
    ['an invoice that waits', waitingRow(), 'מחכה לשיוך להזמנה'],
    ['an empty cell', makeRow(), ''],
  ])('%s', (_what, row, text) => {
    expect(whoText(row, context())).toBe(text);
  });

  // On the screen the place says it and the cell is empty (SPEC §3.6); a file has no places.
  it('an invoice with no allocation number says so in the file alone, by its place and not by the wider flag', () => {
    const row = makeRow({ place: 'alloc', allocationMissing: true });
    expect(whoText(row, context())).toBe('חסר מספר הקצאה');
    expect(whoText(row, context({ locale: 'en' }))).toBe('Missing allocation number');
    expect(whoWords(row, context())).toBeNull();
    expect(whoText(makeRow({ allocationMissing: true }), context())).toBe('');
  });
});
