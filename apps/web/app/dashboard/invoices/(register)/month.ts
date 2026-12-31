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
 * opens the previous one, flagged so the page shows the "previous month" chip.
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

/** The name of a register month with its year ("אוקטובר 2026"), counted from the month of `now` in Israel time. */
export function monthName(monthOffset: number, now: Date, locale: Locale): string {
  const ym = ilDayAndMonth(now).ym + monthOffset;
  // Noon UTC on the 15th is the same month in every zone.
  const middle = new Date(Date.UTC(Math.floor(ym / 12), ((ym % 12) + 12) % 12, 15, 12));
  return formatDate(middle, locale, { month: 'long', year: 'numeric' });
}
