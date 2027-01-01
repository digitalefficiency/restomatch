import { localDay } from '@/lib/components/views/labels';

/**
 * The band's six small columns: the six months that end with the shown period, oldest first. Pure.
 * The figures come from `owner.leakTrend` (each month capped per invoice exactly like the leak itself).
 */
export const STRIP_MONTHS = 6;

export interface StripMonth {
  /** 'YYYY-MM' */
  key: string;
  /** The month's leak in shekels; null when no invoice was checked in it (never a ₪0 that says "clean"). */
  leakIls: number | null;
  /** Inside the period on screen. */
  current: boolean;
}

const shift = (key: string, by: number): string => {
  const [y, m] = key.split('-').map(Number) as [number, number];
  return new Date(Date.UTC(y, m - 1 + by, 1)).toISOString().slice(0, 7);
};

/** The dates to ask for: whole months, never past the present one. `endIso` is exclusive. */
export function stripRange(endIso: string, nowIso: string): { from: string; to: string; last: string } {
  const end = localDay(new Date(endIso).getTime() - 1).slice(0, 7);
  const now = localDay(nowIso).slice(0, 7);
  const last = end < now ? end : now;
  const [y, m] = last.split('-').map(Number) as [number, number];
  const days = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return { from: `${shift(last, 1 - STRIP_MONTHS)}-01`, to: `${last}-${String(days).padStart(2, '0')}`, last };
}

/** The six columns, or none when fewer than two months have something to show. */
export function stripMonths(
  points: ReadonlyArray<{ bucketStart: string; leakIls: number; spendIls: number }>,
  last: string,
  period: { startIso: string; endIso: string },
): StripMonth[] {
  const byMonth = new Map(points.map((p) => [localDay(p.bucketStart).slice(0, 7), p]));
  const first = localDay(period.startIso).slice(0, 7);
  const end = localDay(new Date(period.endIso).getTime() - 1).slice(0, 7);
  const months = Array.from({ length: STRIP_MONTHS }, (_, i) => {
    const key = shift(last, i + 1 - STRIP_MONTHS);
    const p = byMonth.get(key);
    return { key, leakIls: p && (p.spendIls > 0 || p.leakIls > 0) ? p.leakIls : null, current: key >= first && key <= end };
  });
  return months.filter((m) => m.leakIls !== null).length < 2 ? [] : months;
}
