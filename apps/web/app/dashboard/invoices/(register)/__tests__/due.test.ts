import { describe, expect, it } from 'vitest';
import { dueOf } from '../due';
import type { RegisterRow } from '../model';
import { context, makeRow } from './make-row';

/** INV-02 · "לתשלום עד" (SPEC §2.3, §3.6): the clock is NOW, 31.12.2026 09:30 in Israel. */
const payBy = (date: string, late = false): Partial<RegisterRow> => ({ payBy: { date, source: 'agreed', late } });

describe('the pay-by date and what is left', () => {
  it.each([
    ['thirty days', '2027-01-30', '30.01.2027', 'נותרו 30 ימים', '30 days left'],
    ['two days', '2027-01-02', '02.01.2027', 'נותרו יומיים', '2 days left'],
    ['one day', '2027-01-01', '01.01.2027', 'נותר יום אחד', '1 day left'],
    ['the day itself', '2026-12-31', '31.12.2026', 'היום האחרון', 'Last day'],
  ])('%s', (_left, day, date, he, en) => {
    expect(dueOf(makeRow(payBy(day)), context())).toEqual({ date, left: he });
    expect(dueOf(makeRow(payBy(day)), context({ locale: 'en' }))).toEqual({ date, left: en });
  });

  it('a day that has passed is "באיחור", the word of the pay run', () => {
    expect(dueOf(makeRow(payBy('2026-12-22', true)), context())).toEqual({ date: '22.12.2026', left: 'באיחור' });
    expect(dueOf(makeRow(payBy('2026-12-22', true)), context({ locale: 'en' }))?.left).toBe('Overdue');
  });

  it.each<[string, Partial<RegisterRow>]>([
    ['a paid invoice', { state: 'paid', tab: 'paid', place: 'paid' }],
    ['a credit note', { totalInclVatAgorot: -35_400 }],
  ])('%s waits for no payment: the date with no countdown, and it is late for nobody', (_what, over) => {
    expect(dueOf(makeRow({ ...payBy('2027-01-30'), ...over }), context())).toEqual({ date: '30.01.2027', left: null });
    expect(dueOf(makeRow({ ...payBy('2026-12-22', true), ...over }), context())).toEqual({ date: '22.12.2026', left: null });
  });

  it('an invoice whose total was not read still has its countdown: it is to be paid all the same', () => {
    expect(dueOf(makeRow({ ...payBy('2027-01-30'), totalInclVatAgorot: 0 }), context())?.left).toBe('נותרו 30 ימים');
  });

  it('a copy that is held has none, as nobody is to pay it; while that is still to be decided it has', () => {
    const copy = { ...payBy('2027-01-30'), state: 'held_duplicate', tab: 'held' } as const;
    expect(dueOf(makeRow({ ...copy, place: 'dup' }), context())).toBeNull();
    expect(dueOf(makeRow({ ...copy, place: 'r-bookkeeper' }), context())).toEqual({ date: '30.01.2027', left: 'נותרו 30 ימים' });
  });

  it("counts the days on the restaurant's calendar", () => {
    // 22:30 UTC on 31.12 is already 1 January in Israel.
    const now = new Date('2026-12-31T22:30:00Z');
    expect(dueOf(makeRow(payBy('2027-01-01')), context({ now }))?.left).toBe('היום האחרון');
    expect(dueOf(makeRow(payBy('2027-01-01')), context({ now, timeZone: 'UTC' }))?.left).toBe('נותר יום אחד');
  });

  it('is the date of the pay run (payBy), never the one a person typed (dueDate)', () => {
    expect(dueOf(makeRow({ payBy: null, dueDate: new Date('2027-01-30T10:00:00Z') }), context())).toBeNull();
  });
});
