import { describe, expect, it } from 'vitest';
import { accounting } from '@/lib/i18n/messages/accounting';
import { createTranslator } from '@/lib/i18n/translate';
import { monthOfRange, presetRange } from '../../exports/range';
import { opensOnLastMonth } from '../../opening-month';
import { openingMonth } from '../monthly/logic';

/** Noon in Israel, winter time. */
const at = (day: string) => new Date(`${day}T10:00:00Z`);

describe('the month a screen opens on, in the first days of a month', () => {
  it.each([
    ['2027-01-01', true],
    ['2027-01-02', true],
    ['2027-01-05', true],
    ['2027-01-06', false],
    ['2027-01-28', false],
    ['2027-01-31', false],
  ])('%s with no checked invoice: last month = %s', (day, expected) => {
    expect(opensOnLastMonth(0, at(day))).toBe(expected);
    // one checked invoice is enough to stay, and so is a count that did not load
    expect(opensOnLastMonth(1, at(day))).toBe(false);
    expect(opensOnLastMonth(null, at(day))).toBe(false);
  });

  it('the day is the one in Israel, not in UTC', () => {
    expect(opensOnLastMonth(0, new Date('2027-01-31T22:30:00Z'))).toBe(true); // 1 February, 00:30
    expect(opensOnLastMonth(0, new Date('2027-01-05T22:30:00Z'))).toBe(false); // 6 January, 00:30
  });

  it('the export opens on the whole month that ended, across a change of year', () => {
    expect(presetRange('lastMonth', at('2027-01-01'))).toEqual({ from: '2026-12-01', to: '2026-12-31' });
  });

  it('the report opens there too, and a month in the address always wins', () => {
    const jan1 = at('2027-01-01');
    expect(openingMonth({}, 0, jan1)).toBe('2026-12');
    expect(openingMonth({}, 3, jan1)).toBe('2027-01');
    expect(openingMonth({}, 0, at('2027-01-06'))).toBe('2027-01');
    expect(openingMonth({ month: '2027-01' }, 0, jan1)).toBe('2027-01');
    expect(openingMonth({ m: '0' }, 0, jan1)).toBe('2027-01');
    expect(openingMonth({ m: '-3' }, 0, jan1)).toBe('2026-10');
    // an address that names no real month is as good as none
    expect(openingMonth({ month: 'nope' }, 0, jan1)).toBe('2026-12');
  });
});

describe('the export names the month of its range', () => {
  it('a range inside one month, from its first day', () => {
    expect(monthOfRange('2026-12-01', '2026-12-31')).toBe('2026-12');
    expect(monthOfRange('2027-01-01', '2027-01-01')).toBe('2027-01');
  });
  it('any other range has no month to name', () => {
    expect(monthOfRange('2026-12-15', '2026-12-31')).toBeNull();
    expect(monthOfRange('2026-12-01', '2027-01-01')).toBeNull();
    expect(monthOfRange('', '2027-01-01')).toBeNull();
  });
  it('the reason beside a button that is off', () => {
    expect(createTranslator('he', accounting)('summary.none')).toBe('אין חשבוניות שנבדקו בטווח הזה.');
  });
});
