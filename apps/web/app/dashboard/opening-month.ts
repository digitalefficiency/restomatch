import { israelDay } from './exports/range';

/**
 * On days 1 to 5 of a month (in Israel), while the month has no checked invoice, the export and the monthly
 * report open on the month that has just ended: the new one has nothing to show yet. A count that did not
 * load (null) changes nothing. Only the opening changes; every range and month can still be chosen.
 */
export function opensOnLastMonth(checkedThisMonth: number | null, now: Date = new Date()): boolean {
  return checkedThisMonth === 0 && israelDay(now) <= 5;
}
