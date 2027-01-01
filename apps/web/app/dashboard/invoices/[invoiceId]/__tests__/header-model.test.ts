// INV-01 · the header and the stepping (SPEC §4.3; WORKPLAN S4, acceptance 12, 14, 15).
import { describe, expect, it } from 'vitest';
import type { PlaceRowInput } from '@/lib/invoices/places';
import type { InvoiceDetail } from '@/lib/invoices/types';
import { calendarDay, headerFacts, placeOf, stepAction, stepTarget } from '../screen-model';

const row = (id: string, place: PlaceRowInput['place'], over: Partial<PlaceRowInput> = {}): PlaceRowInput =>
  ({
    id,
    place,
    tab: 'review',
    state: 'flagged_open',
    invoiceDate: new Date('2026-11-10T08:00:00Z'),
    holding: null,
    hasAllocation: true,
    allocationMissing: false,
    ...over,
  }) as PlaceRowInput;

const key = (code: string, mods: Partial<{ ctrlKey: boolean; metaKey: boolean; altKey: boolean }> = {}) => ({
  code,
  ctrlKey: false,
  metaKey: false,
  altKey: false,
  ...mods,
});
const free = { typing: false, singleKeys: true, dialogOpen: false };

describe('stepAction: [ and ] by the physical key', () => {
  it('[ steps back and ] steps on', () => {
    expect(stepAction(key('BracketLeft'), free)).toBe('prev');
    expect(stepAction(key('BracketRight'), free)).toBe('next');
    expect(stepAction(key('KeyJ'), free)).toBeNull();
  });

  it('is silent while typing, while the whole-screen dialog is open, with single keys off and with a modifier', () => {
    expect(stepAction(key('BracketLeft'), { ...free, typing: true })).toBeNull();
    expect(stepAction(key('BracketRight'), { ...free, dialogOpen: true })).toBeNull();
    expect(stepAction(key('BracketRight'), { ...free, singleKeys: false })).toBeNull();
    expect(stepAction(key('BracketLeft', { ctrlKey: true }), free)).toBeNull();
    expect(stepAction(key('BracketLeft', { metaKey: true }), free)).toBeNull();
    expect(stepAction(key('BracketLeft', { altKey: true }), free)).toBeNull();
  });
});

describe('stepTarget: the keys and the two buttons go through it', () => {
  const place = { prevId: 'a', nextId: 'c' };
  it('goes to the neighbour', () => {
    expect(stepTarget('prev', place, false)).toBe('a');
    expect(stepTarget('next', place, false)).toBe('c');
  });

  it('does nothing while the stepping is held (screen.holdStep)', () => {
    expect(stepTarget('prev', place, true)).toBeNull();
    expect(stepTarget('next', place, true)).toBeNull();
  });

  it('does nothing at an end, or with no place', () => {
    expect(stepTarget('prev', { prevId: null, nextId: 'c' }, false)).toBeNull();
    expect(stepTarget('next', null, false)).toBeNull();
    expect(stepTarget(null, place, false)).toBeNull();
  });
});

describe('placeOf: "חשבונית N מתוך M שנמצא בהן פער"', () => {
  const rows = [
    row('o1', 'r-owner', { invoiceDate: new Date('2026-11-12T08:00:00Z') }),
    row('o2', 'r-owner', { invoiceDate: new Date('2026-11-11T08:00:00Z') }),
    row('m1', 'r-manager'),
    row('k1', 'ok', { state: 'clean' }),
    row('w1', 'wait', { state: 'awaiting_link' }),
  ];

  it('walks the place the person came from, with the gap words for a role place', () => {
    const p = placeOf(rows, 'owner', 'r-owner', 'o2');
    expect(p).toMatchObject({ index: 2, total: 2, prevId: 'o1', nextId: null, gaps: true });
  });

  it('an old view value resolves to its places ("review" is the role places)', () => {
    const p = placeOf(rows, 'owner', 'review', 'm1');
    expect(p?.total).toBe(3);
    expect(p?.gaps).toBe(true);
  });

  it('a place with no gap has no gap words', () => {
    expect(placeOf(rows, 'owner', 'ok', 'k1')).toMatchObject({ index: 1, total: 1, gaps: false });
  });

  it('an invoice outside the view walks the whole month, with no gap words', () => {
    const p = placeOf(rows, 'owner', 'r-owner', 'k1');
    expect(p?.total).toBe(5);
    expect(p?.gaps).toBe(false);
  });

  it('is null for an invoice the month does not hold', () => {
    expect(placeOf(rows, 'owner', null, 'elsewhere')).toBeNull();
  });

  it('an included invoice opened from the list has no place: no line, no buttons, no keys (acceptance 12)', () => {
    // The demo has no such invoice: a unit case on a fixture.
    const withIncluded = [...rows, row('i1', null, { tab: 'included', state: 'included' } as Partial<PlaceRowInput>)];
    expect(placeOf(withIncluded, 'owner', null, 'i1')).toBeNull();
    expect(placeOf(withIncluded, 'owner', 'review', 'i1')).toBeNull();
    expect(stepTarget('next', placeOf(withIncluded, 'owner', null, 'i1'), false)).toBeNull();
    expect(stepTarget('prev', placeOf(withIncluded, 'owner', null, 'i1'), false)).toBeNull();
    // and the month walked from another invoice leaves it out
    expect(placeOf(withIncluded, 'owner', null, 'k1')?.total).toBe(rows.length);
  });
});

describe('headerFacts: the total with its basis, and the days left by the Israeli day', () => {
  const detail = (over: Partial<InvoiceDetail>) =>
    ({ totalInclVatAgorot: 83358, state: 'flagged_open', payBy: { date: '2026-12-06', source: 'agreed', late: false }, ...over }) as InvoiceDetail;
  const TZ = 'Asia/Jerusalem';

  it('counts the days on the restaurant\'s calendar, not UTC', () => {
    // 22:30 UTC on 05.12 is already 06.12 in Israel: the last day, not "one day left".
    const lateEvening = new Date('2026-12-05T22:30:00Z');
    expect(headerFacts(detail({}), lateEvening, 'he', TZ).payBy).toEqual({ date: '06.12.2026', remainder: 'היום האחרון' });
    const dayBefore = new Date('2026-12-05T12:00:00Z');
    expect(headerFacts(detail({}), dayBefore, 'he', TZ).payBy?.remainder).toBe('נותר יום אחד');
    const twentyBefore = new Date('2026-11-16T12:00:00Z');
    expect(headerFacts(detail({}), twentyBefore, 'he', TZ).payBy?.remainder).toBe('נותרו 20 ימים');
  });

  it('a late invoice says "באיחור" beside its date, as the list and the pay run do; a paid one says nothing', () => {
    const after = new Date('2026-12-09T12:00:00Z');
    const late = { payBy: { date: '2026-12-06', source: 'agreed', late: true } } as const;
    expect(headerFacts(detail(late), after, 'he', TZ).payBy).toEqual({ date: '06.12.2026', remainder: 'באיחור' });
    expect(headerFacts(detail({ ...late, state: 'paid' }), after, 'he', TZ).payBy).toEqual({ date: '06.12.2026', remainder: null });
    expect(headerFacts(detail({ state: 'paid' }), new Date('2026-11-16T12:00:00Z'), 'he', TZ).payBy?.remainder).toBeNull();
  });

  it('no date to pay by: none from the server, or a page included in another invoice, or a copy of one', () => {
    expect(headerFacts({ ...detail({ state: 'held_duplicate' }), confirmedCopy: true }, new Date(), 'he', TZ).payBy).toBeNull();
    expect(headerFacts({ ...detail({ state: 'awaiting_link' }), notPurchase: true }, new Date(), 'he', TZ).payBy).toBeNull();
    expect(headerFacts(detail({ payBy: null }), new Date(), 'he', TZ).payBy).toBeNull();
    expect(headerFacts(detail({ state: 'included' }), new Date(), 'he', TZ).payBy).toBeNull();
  });

  it('an unknown total is no fact, never ₪0', () => {
    expect(headerFacts(detail({ totalInclVatAgorot: null }), new Date(), 'he', TZ).totalAgorot).toBeNull();
  });

  it('writes a calendar day as dd.MM.yyyy in both languages', () => {
    expect(calendarDay('2026-01-31')).toBe('31.01.2026');
    expect(calendarDay('nonsense')).toBe('');
    expect(headerFacts(detail({}), new Date('2026-11-16T12:00:00Z'), 'en', TZ).payBy).toEqual({ date: '06.12.2026', remainder: '20 days left' });
  });
});
