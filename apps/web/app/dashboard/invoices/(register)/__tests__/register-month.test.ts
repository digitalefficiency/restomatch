import { describe, expect, it } from 'vitest';
import { ilDayAndMonth, monthInText, monthName, OLDEST_MONTH_OFFSET, pickRegisterMonth } from '../month';

/** 00:05 on 1.11.2026, Israel time (UTC+2 after the October clock change). */
const FIRST_0005 = new Date('2026-11-01T00:05:00+02:00');

describe('register month on the first days of a month', () => {
  it('at 00:05 on the 1st with an empty current month, opens the previous month and flags it', () => {
    expect(pickRegisterMonth({ param: undefined, now: FIRST_0005, currentMonthCount: 0 })).toEqual({ monthOffset: -1, fellBack: true });
  });
  it('the current month as soon as it has an invoice', () => {
    expect(pickRegisterMonth({ param: undefined, now: FIRST_0005, currentMonthCount: 1 })).toEqual({ monthOffset: 0, fellBack: false });
  });
  it('day 5 still falls back, day 6 does not (Israel time, not UTC)', () => {
    expect(pickRegisterMonth({ param: undefined, now: new Date('2026-11-05T23:30:00+02:00'), currentMonthCount: 0 }).fellBack).toBe(true);
    // 2026-11-05T22:30Z is already 6.11 00:30 in Israel.
    expect(pickRegisterMonth({ param: undefined, now: new Date('2026-11-05T22:30:00Z'), currentMonthCount: 0 })).toEqual({ monthOffset: 0, fellBack: false });
  });
  it('an explicit ?month= always wins (?month=0 = the current month, even when empty)', () => {
    expect(pickRegisterMonth({ param: '0', now: FIRST_0005, currentMonthCount: 0 })).toEqual({ monthOffset: 0, fellBack: false });
    expect(pickRegisterMonth({ param: '-3', now: FIRST_0005, currentMonthCount: 0 })).toEqual({ monthOffset: -3, fellBack: false });
    expect(pickRegisterMonth({ param: '7', now: FIRST_0005, currentMonthCount: 0 }).monthOffset).toBe(0);
  });
});

describe('the oldest month of the list', () => {
  const offsetOf = (param: string) => pickRegisterMonth({ param, now: FIRST_0005, currentMonthCount: 1 }).monthOffset;

  it('is two years back, the oldest one the server answers', () => {
    expect(OLDEST_MONTH_OFFSET).toBe(-24);
    expect(offsetOf('-24')).toBe(-24);
  });

  it.each(['-25', '-999'])('an address that asks for an older one (%s) opens it', (param) => {
    expect(offsetOf(param)).toBe(-24);
  });
});

describe('the day and the month in Israel', () => {
  /** Months in a row: the year times twelve, and the month from zero. */
  const monthOf = (year: number, month: number) => year * 12 + (month - 1);

  it('change at midnight in Israel, not in UTC', () => {
    // Winter time is UTC+2, summer time UTC+3.
    expect(ilDayAndMonth(new Date('2026-11-30T21:59:59Z'))).toEqual({ day: 30, ym: monthOf(2026, 11) });
    expect(ilDayAndMonth(new Date('2026-11-30T22:00:00Z'))).toEqual({ day: 1, ym: monthOf(2026, 12) });
    expect(ilDayAndMonth(new Date('2026-07-31T21:00:00Z'))).toEqual({ day: 1, ym: monthOf(2026, 8) });
  });

  it('January is one month after December', () => {
    const december = ilDayAndMonth(new Date('2026-12-15T12:00:00Z')).ym;
    const january = ilDayAndMonth(new Date('2027-01-15T12:00:00Z')).ym;
    expect(january - december).toBe(1);
  });
});

describe('the name of a month', () => {
  const MID_DECEMBER = new Date('2026-12-15T12:00:00Z');
  const MID_JANUARY = new Date('2027-01-15T12:00:00Z');

  it.each<[number, string, string]>([
    [0, 'דצמבר 2026', 'December 2026'],
    [-2, 'אוקטובר 2026', 'October 2026'],
    [-24, 'דצמבר 2024', 'December 2024'],
  ])('in December 2026, the month at %i', (monthOffset, he, en) => {
    expect(monthName(monthOffset, MID_DECEMBER, 'he')).toBe(he);
    expect(monthName(monthOffset, MID_DECEMBER, 'en')).toBe(en);
  });

  it('carries the year of the month, not the year of today', () => {
    expect(monthName(-1, MID_JANUARY, 'he')).toBe('דצמבר 2026');
    expect(monthName(-13, MID_JANUARY, 'he')).toBe('דצמבר 2025');
  });

  it('is the new month from midnight in Israel, while UTC is still in the old one', () => {
    expect(monthName(0, FIRST_0005, 'he')).toBe('נובמבר 2026');
    expect(monthName(0, new Date('2026-12-31T22:30:00Z'), 'en')).toBe('January 2027');
  });

  it('is not skipped on the 31st, when the month before is shorter', () => {
    expect(monthName(-1, new Date('2026-12-31T07:30:00Z'), 'en')).toBe('November 2026');
  });
});

describe('the name of an earlier month inside a sentence', () => {
  const JANUARY = new Date('2027-01-01T10:00:00Z');

  it.each([
    [-1, 'דצמבר', 'December'],
    [-3, 'אוקטובר', 'October'],
    [-11, 'פברואר', 'February'],
  ])('stands alone for the eleven months before this one (%i): it can be no other', (monthOffset, inHebrew, inEnglish) => {
    expect([monthInText(monthOffset, JANUARY, 'he'), monthInText(monthOffset, JANUARY, 'en')]).toEqual([inHebrew, inEnglish]);
  });

  it.each([
    [-12, 'ינואר 2026', 'January 2026'],
    [-24, 'ינואר 2025', 'January 2025'],
  ])('has its year from the month that shares its name with this one on (%i)', (monthOffset, inHebrew, inEnglish) => {
    expect([monthInText(monthOffset, JANUARY, 'he'), monthInText(monthOffset, JANUARY, 'en')]).toEqual([inHebrew, inEnglish]);
  });
});
