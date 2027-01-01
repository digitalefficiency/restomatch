import type { Locale } from '@/lib/i18n/config';
import { formatDate } from '@/lib/i18n/format';

/** Day of month and year·month in Israel time (the register's month rule). */
export function ilDayAndMonth(now: Date): { day: number; ym: number } {
  const [y, m, d] = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jerusalem', year: 'numeric', month: '2-digit', day: '2-digit' })
    .format(now)
    .split('-')
    .map(Number);
  return { day: d!, ym: y! * 12 + (m! - 1) };
}

/** Grace window: during the first days of a month an empty current month falls back to the previous one. */
export const PREVIOUS_MONTH_GRACE_DAYS = 5;

/** The register's range (`?month=`): this month (0) back to two years ago. */
export const OLDEST_MONTH_OFFSET = -24;

/**
 * Which register month to open. An explicit `?month=` always wins (`?month=0` is
 * the current month on purpose). Otherwise, during the first
 * PREVIOUS_MONTH_GRACE_DAYS days of a month (Israel time), an empty current month
 * opens the previous one, flagged so the page offers the way to this one.
 */
export function pickRegisterMonth(args: {
  param: string | undefined;
  now: Date;
  currentMonthCount: number;
}): { monthOffset: number; fellBack: boolean } {
  if (args.param != null && args.param !== '') {
    const n = Number.parseInt(args.param, 10);
    return { monthOffset: Number.isFinite(n) ? Math.max(OLDEST_MONTH_OFFSET, Math.min(0, n)) : 0, fellBack: false };
  }
  const { day } = ilDayAndMonth(args.now);
  if (day <= PREVIOUS_MONTH_GRACE_DAYS && args.currentMonthCount === 0) return { monthOffset: -1, fellBack: true };
  return { monthOffset: 0, fellBack: false };
}

/** The middle of a register month, counted from the month of `now` in Israel time. */
function middleOf(monthOffset: number, now: Date): Date {
  const ym = ilDayAndMonth(now).ym + monthOffset;
  // Noon UTC on the 15th is the same month in every zone.
  return new Date(Date.UTC(Math.floor(ym / 12), ((ym % 12) + 12) % 12, 15, 12));
}

/** The name of a register month with its year ("אוקטובר 2026"). */
export function monthName(monthOffset: number, now: Date, locale: Locale): string {
  return formatDate(middleOf(monthOffset, now), locale, { month: 'long', year: 'numeric' });
}

/**
 * An earlier month inside a sentence on the present one: by its name alone ("דצמבר") while it can be no other, and with
 * its year from the month that shares this one's name on.
 */
export function monthInText(monthOffset: number, now: Date, locale: Locale): string {
  return monthOffset > -12 ? formatDate(middleOf(monthOffset, now), locale, { month: 'long' }) : monthName(monthOffset, now, locale);
}
