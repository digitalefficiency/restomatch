import { describe, expect, it, vi } from 'vitest';
import { makeOpen, makePlace, makeRow } from './make-row';
import { readMonth, readOver, type MonthAsked, type MonthRead, type MonthSource } from '../read-month';

/**
 * INV-02 · a month of the list as it is read, by the page and again by the browser (`use-month.ts`): which month,
 * what stands in for a part that could not be read, and the words of "להשלמת שורות".
 */

type List = Awaited<ReturnType<MonthSource['list']>>;
type Needs = Awaited<ReturnType<MonthSource['needsLines']>>;
type Need = Needs['rows'][number];

/** The server's answer for a month with these many invoices. */
const month = (invoices: number, over: Partial<List> = {}): List => ({
  rows: Array.from({ length: invoices }, () => makeRow()),
  counts: { review: 0, awaiting: 0, matched: invoices, held: 0, paid: 0, noAllocation: 0, allocationMissing: 0, intake: 4 },
  totals: { totalInclVatAgorot: invoices * 118_000, gapAgorot: 0 },
  places: [makePlace('ok', { count: invoices })],
  open: makeOpen({}),
  earlier: null,
  timeZone: 'Asia/Jerusalem',
  ...over,
});
const need = (over: Partial<Need> = {}): Need => ({
  id: 'invoice-1',
  supplierName: 'ספק א',
  supplierNameEn: 'Supplier A',
  // 1.12.2026 in Israel, still 30.11 in UTC.
  invoiceDate: new Date('2026-11-30T22:30:00Z'),
  invoiceNumber: 'T-1001',
  supplierId: 'supplier-a',
  reason: 'ocr_failed',
  reviewReasons: [],
  ...over,
});
const needs = (...rows: Need[]): Needs => ({ count: rows.length, rows });

const LATE_DECEMBER = new Date('2026-12-31T07:30:00Z');
const EARLY_JANUARY = new Date('2027-01-02T08:00:00Z');

/** Reads with a server that holds these months; `asked` lists the months it was asked for. */
async function read({ months = {}, lines = needs(), ...over }: { months?: Record<number, List | Error>; lines?: Needs | Error } & Partial<MonthAsked> = {}) {
  const onFailure = vi.fn();
  const asked: number[] = [];
  const answer = await readMonth(
    {
      list: async ({ monthOffset }) => {
        asked.push(monthOffset);
        const found = months[monthOffset] ?? month(0);
        if (found instanceof Error) throw found;
        return found;
      },
      needsLines: async () => {
        if (lines instanceof Error) throw lines;
        return lines;
      },
    },
    { month: null, viewer: 'owner', locale: 'he', now: LATE_DECEMBER, ...over },
    onFailure,
  );
  return { ...answer, asked, onFailure };
}

describe('which month is read', () => {
  it('the one in the address, once', async () => {
    const october = month(3);
    const got = await read({ month: '-2', months: { [-2]: october } });
    expect(got.asked).toEqual([-2]);
    expect(got).toMatchObject({ monthOffset: -2, monthLabel: 'אוקטובר 2026', fellBack: false, nowMs: LATE_DECEMBER.getTime() });
    expect(got.list?.rows).toBe(october.rows);
  });

  it.each([null, ''])('this month when the address names none (%j)', async (param) => {
    const got = await read({ month: param, months: { 0: month(1) } });
    expect(got.asked).toEqual([0]);
    expect(got).toMatchObject({ monthOffset: 0, monthLabel: 'דצמבר 2026', fellBack: false });
  });

  it('an empty month late in it stays: only its first days open the previous one', async () => {
    const got = await read();
    expect(got.asked).toEqual([0]);
    expect(got).toMatchObject({ monthOffset: 0, fellBack: false });
    expect(got.list?.rows).toEqual([]);
  });

  it('the previous one in the first days of an empty month, with a way back', async () => {
    const december = month(5);
    const got = await read({ now: EARLY_JANUARY, months: { [-1]: december } });
    expect(got.asked).toEqual([0, -1]);
    expect(got).toMatchObject({ monthOffset: -1, monthLabel: 'דצמבר 2026', fellBack: true });
    expect(got.list?.rows).toBe(december.rows);
  });

  it('the present one when the previous one is empty too: a restaurant that has just started', async () => {
    const empty = month(0, { earlier: { monthOffset: -3, count: 2 } });
    const got = await read({ now: EARLY_JANUARY, months: { 0: empty } });
    expect(got.asked).toEqual([0, -1]);
    expect(got).toMatchObject({ monthOffset: 0, monthLabel: 'ינואר 2027', fellBack: false });
    // It keeps its own answer: where the gaps of an earlier month are.
    expect(got.list?.earlier).toEqual({ monthOffset: -3, count: 2 });
  });

  it('the previous one has its own answer: what the empty month said of earlier ones does not go along', async () => {
    const empty = month(0, { earlier: { monthOffset: -1, count: 5 } });
    expect((await read({ now: EARLY_JANUARY, months: { 0: empty, [-1]: month(5) } })).list?.earlier).toBeNull();
    // Asked for by name, the empty month stays, and says where the gaps are.
    expect((await read({ month: '0', now: EARLY_JANUARY, months: { 0: empty } })).list?.earlier).toEqual({ monthOffset: -1, count: 5 });
  });

  it('read again, the previous month stays when the first invoice of the new one has come in', async () => {
    const months = { 0: month(1), [-1]: month(5) };
    const again = await read({ now: EARLY_JANUARY, fellBack: true, months });
    expect(again.asked).toEqual([-1]);
    expect(again).toMatchObject({ monthOffset: -1, fellBack: true });
    expect(again.list?.rows).toHaveLength(5);

    // Opened anew it is the new month, and so it is once its first days have passed.
    expect(await read({ now: EARLY_JANUARY, months })).toMatchObject({ asked: [0], monthOffset: 0, fellBack: false });
    expect(await read({ now: new Date('2027-01-06T08:00:00Z'), fellBack: true, months })).toMatchObject({ asked: [0], monthOffset: 0, fellBack: false });
  });

  it('counts from the month of the clock it is given: the address says how many months back', async () => {
    const midnight = new Date('2026-12-31T22:00:00Z');
    expect(await read({ month: '-2', now: new Date(midnight.getTime() - 1) })).toMatchObject({ monthLabel: 'אוקטובר 2026' });
    expect(await read({ month: '-2', now: midnight })).toMatchObject({ monthLabel: 'נובמבר 2026' });
  });
});

describe('what the month holds', () => {
  it('is what the server sent, untouched: the rows, the places, the open gaps, the earlier month that still holds some, and the total', async () => {
    const sent = month(2, { open: makeOpen({ owner: { count: 1, agorot: { excl: 14_350 } } }), earlier: { monthOffset: -2, count: 7 }, timeZone: 'Asia/Dubai' });
    const got = await read({ months: { 0: sent } });
    expect(got.list).toEqual({ rows: sent.rows, places: sent.places, open: sent.open, earlier: { monthOffset: -2, count: 7 }, totalInclVatAgorot: 236_000 });
    expect(got).toMatchObject({ intakeCount: 4, timeZone: 'Asia/Dubai' });
    expect(got.onFailure).not.toHaveBeenCalled();
  });

  it('a month that could not be read is no empty month: nothing stands for it, and the reason is passed on', async () => {
    const down = new Error('down');
    const got = await read({ month: '-2', months: { [-2]: down }, lines: needs(need()) });
    expect(got).toMatchObject({ list: null, intakeCount: null, monthOffset: -2, monthLabel: 'אוקטובר 2026' });
    expect(got.onFailure.mock.calls).toEqual([[down]]);
    // The other read stands by itself.
    expect(got.lines?.count).toBe(1);
  });

  it('when the previous month is the one that could not be read, it is named, with the way back', async () => {
    const got = await read({ now: EARLY_JANUARY, months: { [-1]: new Error('down') } });
    expect(got).toMatchObject({ list: null, monthOffset: -1, monthLabel: 'דצמבר 2026', fellBack: true });
  });

  it('invoices to complete that could not be read are not "none", and leave the month as it is', async () => {
    const got = await read({ months: { 0: month(2) }, lines: new Error('down') });
    expect(got).toMatchObject({ lines: null, unread: {} });
    expect(got.list?.rows).toHaveLength(2);
    expect(got.onFailure).not.toHaveBeenCalled();
  });

  it('a refusal thrown by the page goes through it', async () => {
    const refused = new Error('not found');
    const source: MonthSource = { list: () => Promise.reject(new Error('forbidden')), needsLines: async () => needs() };
    const reading = readMonth(source, { month: null, viewer: 'owner', locale: 'he', now: LATE_DECEMBER }, () => {
      throw refused;
    });
    await expect(reading).rejects.toBe(refused);
  });
});

describe('the invoices to complete', () => {
  const rowOf = async (row: Partial<Need>, over: Partial<MonthAsked> = {}) => (await read({ lines: needs(need(row)), ...over })).lines?.rows[0];

  it('a read that failed or found no lines says so, and is completed', async () => {
    expect(await rowOf({})).toEqual({
      id: 'invoice-1',
      supplier: 'ספק א',
      meta: '01.12.2026 · T-1001',
      held: false,
      reason: 'הקריאה נכשלה',
      chips: [],
      open: 'להשלמת השורות',
    });
    expect(await rowOf({ reason: 'no_lines' })).toMatchObject({ held: false, reason: 'נקראה בלי שורות', open: 'להשלמת השורות' });
  });

  it('one that is held says why in its chips, each reason once, and is checked', async () => {
    const row = await rowOf({ reason: 'held', reviewReasons: ['total_mismatch', 'vat_mismatch', 'missing_total'] });
    expect(row).toMatchObject({ held: true, reason: null, open: 'לבדיקה' });
    expect(row?.chips).toEqual(['הסכומים לא מסתדרים — השוו לסריקה ותקנו', 'חסרים פרטים בקריאה — השלימו מהסריקה']);
  });

  it.each(['ocr_failed', 'held'] as const)('the bookkeeper only looks at it (%s)', async (reason) => {
    expect((await rowOf({ reason }, { viewer: 'bookkeeper' }))?.open).toBe('לצפייה');
    expect((await rowOf({ reason }, { viewer: 'manager' }))?.open).not.toBe('לצפייה');
  });

  it('says what is missing: a supplier, a number, a date', async () => {
    expect(await rowOf({ supplierName: null, supplierNameEn: null, invoiceNumber: null, invoiceDate: null })).toMatchObject({
      supplier: 'ספק לא זוהה',
      meta: 'ללא מספר',
    });
  });

  it('is in English for an English screen, with the name as the supplier has it when there is no other', async () => {
    const english = { locale: 'en' } as const;
    expect(await rowOf({}, english)).toMatchObject({ supplier: 'Supplier A', reason: 'Reading failed', open: 'Complete the lines' });
    expect(await rowOf({ supplierNameEn: null }, english)).toMatchObject({ supplier: 'ספק א' });
    expect(await rowOf({ supplierName: null, supplierNameEn: null }, english)).toMatchObject({ supplier: 'Supplier not recognised' });
  });

  it('gives each invoice its reason, for its row in the month', async () => {
    const lines = needs(need(), need({ id: 'invoice-2', reason: 'held' }), need({ id: 'invoice-3', reason: 'no_lines' }));
    const got = await read({ lines });
    expect(got.unread).toEqual({ 'invoice-1': 'ocr_failed', 'invoice-2': 'held', 'invoice-3': 'no_lines' });
    expect(got.lines?.count).toBe(3);
  });
});

describe('a month that is read again', () => {
  const rows = (...ids: string[]) => ids.map((id) => makeRow({ id }));
  /** What a read brought: the month with these invoices, and one invoice to complete. */
  const got = (ids: string[] | null, over: Partial<MonthRead> = {}): MonthRead => ({
    list: ids && { rows: rows(...ids), places: [], open: makeOpen({}), earlier: null, totalInclVatAgorot: 0 },
    lines: { count: 1, rows: [] },
    unread: { a: 'ocr_failed' },
    intakeCount: 0,
    monthOffset: -2,
    monthLabel: 'אוקטובר 2026',
    fellBack: false,
    timeZone: 'Asia/Jerusalem',
    nowMs: LATE_DECEMBER.getTime(),
    ...over,
  });

  it('is on screen as it is now: an invoice more, one less, another order', () => {
    const shown = got(['a', 'b', 'c']);
    for (const ids of [['a', 'b', 'c', 'd'], ['b', 'c'], ['c', 'a', 'b'], ['c', 'x', 'y']]) {
      const answer = got(ids, { lines: null, unread: {}, intakeCount: 7 });
      const next = got(ids, { ...answer, lines: { count: 0, rows: [] } });
      expect(readOver(shown, next), ids.join()).toEqual({ read: next, older: false });
    }
  });

  it('stays as it was when it could not be read', () => {
    const shown = got(['a', 'b']);
    expect(readOver(shown, got(null, { lines: { count: 5, rows: [] }, monthLabel: 'נובמבר 2026' }))).toEqual({ read: shown, older: true });
    // Nor was there anything before.
    const nothing = got(null);
    expect(readOver(nothing, got(null, { nowMs: 1 }))).toEqual({ read: nothing, older: true });
  });

  it('is on screen when it could not be read before', () => {
    const answer = got(['a']);
    expect(readOver(got(null), answer)).toEqual({ read: answer, older: false });
    expect(readOver(got(null), got([]))).toMatchObject({ older: false });
  });

  it('keeps the invoices to complete that could not be read, with their reasons, and says that a part is older', () => {
    const shown = got(['a', 'b'], { lines: { count: 2, rows: [] }, unread: { a: 'ocr_failed', b: 'held' } });
    const answer = got(['a'], { lines: null, unread: {}, intakeCount: 3 });
    expect(readOver(shown, answer)).toEqual({ read: { ...answer, lines: shown.lines, unread: shown.unread }, older: true });
    // They were not there before either: nothing on screen is older.
    expect(readOver({ ...shown, lines: null, unread: {} }, answer)).toEqual({ read: answer, older: false });
  });

  it.each<[string, string[], string[]]>([
    ['all of them others', ['a', 'b'], ['x', 'y']],
    ['none any more', ['a', 'b'], []],
    ['the first ones', [], ['x']],
  ])('none of its invoices came back (%s): it is another month or another branch, and the page is to be loaded anew', (_case, before, after) => {
    expect(readOver(got(before), got(after))).toBeNull();
  });

  it('an empty month that is still empty is the same one', () => {
    const answer = got([], { monthLabel: 'נובמבר 2026' });
    expect(readOver(got([]), answer)).toEqual({ read: answer, older: false });
  });

  it('the same month keeps its name when the clock of this device was put right meanwhile', () => {
    const answer = got(['b', 'c'], { monthLabel: 'נובמבר 2026' });
    expect(readOver(got(['a', 'b']), answer)?.read).toEqual({ ...answer, monthLabel: 'אוקטובר 2026' });
  });
});
