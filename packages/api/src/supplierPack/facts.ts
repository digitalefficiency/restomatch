import type { SupplierPricePoint } from '@restomatch/charts';
import { detectSustainedIncrease, resolveThreshold, type ThresholdRule } from '../priceAlerts/detect';
import { IMPACT_WINDOW_DAYS, monthlyImpactAgorot } from '../priceAlerts/impact';

/**
 * AU-22 · pure facts for "הכנה לפגישה עם הספק". Unknown is null, never 0. The monthly
 * estimate and the leak are two kinds of money: nothing here (or anywhere) adds them.
 */
export const PACK_MONTHS = [3, 6, 12] as const;
export type PackMonths = (typeof PACK_MONTHS)[number];
export const TOP_ITEMS = 15;
export const SPARK_POINTS = 12;
/** A contract that ends within this many days is named. */
export const ENDS_SOON_DAYS = 60;
/** A median of fewer credits than this says nothing. */
export const MIN_CREDITS_FOR_MEDIAN = 3;

const DAY_MS = 86_400_000;

/** The last `months` whole calendar months before the month of `today` ('YYYY-MM-DD'). */
export function packPeriod(months: PackMonths, today: string): { from: string; to: string } {
  const [y, m] = today.split('-').map(Number) as [number, number];
  const day = (d: Date) => d.toISOString().slice(0, 10);
  return { from: day(new Date(Date.UTC(y, m - 1 - months, 1))), to: day(new Date(Date.UTC(y, m - 1, 0))) };
}

/** 'YYYY-MM' of each month of the period. */
export function monthsOf(from: string, months: number): string[] {
  const [y, m] = from.split('-').map(Number) as [number, number];
  return Array.from({ length: months }, (_, i) => new Date(Date.UTC(y, m - 1 + i, 1)).toISOString().slice(0, 7));
}

export const addDays = (day: string, n: number): string => new Date(Date.parse(`${day}T00:00:00Z`) + n * DAY_MS).toISOString().slice(0, 10);

interface Named {
  productId: string;
  name: string;
  nameEn: string | null;
  unit: string | null;
}
export interface PackPrice extends Named {
  /** Null = one day of purchases only, so there is nothing to compare. */
  first: number | null;
  last: number;
  lastDay: string;
  /** Fraction: 0.11 = +11%. */
  change: number | null;
  spark: number[];
  /** What was bought in the period; null when an invoice line carried no quantity. */
  qty: number | null;
  spendAgorot: number | null;
}
export interface PackRise extends Named {
  from: number;
  to: number;
  change: number;
  /** ≈ ₪ a month, an estimate; null = no quantities in the last 90 days of the period. */
  monthlyAgorot: number | null;
}

const byName = (a: Named, b: Named) => a.name.localeCompare(b.name, 'he') || a.productId.localeCompare(b.productId);
/** Biggest first, unknown last. */
const rank = (a: number | null, b: number | null) => (a === null ? (b === null ? 0 : 1) : b === null ? -1 : b - a);

function byProduct(points: readonly SupplierPricePoint[]): SupplierPricePoint[][] {
  const map = new Map<string, SupplierPricePoint[]>();
  for (const p of points) map.set(p.productId, [...(map.get(p.productId) ?? []), p]);
  return [...map.values()];
}
const named = ({ productId, name, nameEn, unit }: Named): Named => ({ productId, name, nameEn, unit });

/** One price per day: two lines of one invoice are one price (the same rule as the price alerts). */
function daily(points: readonly SupplierPricePoint[]): Array<{ day: string; price: number }> {
  const days = new Map<string, number[]>();
  for (const p of points) days.set(p.day, [...(days.get(p.day) ?? []), Math.round(p.price * 10_000)]);
  return [...days.entries()].sort(([a], [b]) => (a < b ? -1 : 1)).map(([day, u]) => ({ day, price: Math.round(u.reduce((a, b) => a + b, 0) / u.length) / 10_000 }));
}

/** At most `n` points, the first and the last among them. */
export function thin(values: number[], n: number): number[] {
  if (values.length <= n) return values;
  return Array.from({ length: n }, (_, i) => values[Math.round((i * (values.length - 1)) / (n - 1))]!);
}

/** The products that cost the most, with the price at the start and at the end of the period. */
export function priceItems(points: readonly SupplierPricePoint[], top = TOP_ITEMS): PackPrice[] {
  return byProduct(points)
    .map((rows): PackPrice => {
      const days = daily(rows);
      const last = days[days.length - 1]!;
      const first = days.length > 1 ? days[0]!.price : null;
      const known = rows.every((r) => r.qty !== null);
      return {
        ...named(rows[0]!),
        first,
        last: last.price,
        lastDay: last.day,
        change: first === null ? null : Math.round((last.price / first - 1) * 10_000) / 10_000,
        spark: first === null ? [] : thin(days.map((d) => d.price), SPARK_POINTS),
        qty: known ? rows.reduce((s, r) => s + Math.round(r.qty! * 1000), 0) / 1000 : null,
        spendAgorot: known ? rows.reduce((s, r) => s + Math.round(r.price * r.qty! * 100), 0) : null,
      };
    })
    .sort((a, b) => rank(a.spendAgorot, b.spendAgorot) || byName(a, b))
    .slice(0, top);
}

/**
 * Prices that rose and stayed up, by the rule of the price alerts (`detectSustainedIncrease`, with
 * the restaurant's own thresholds), each with the alerts' monthly estimate (`monthlyImpactAgorot`,
 * quantities of the last 90 days of the period).
 *
 * The alerts look back from today; the period is longer. So the rule is asked as of every purchase
 * day, and once over the whole period for what is bought rarely. The first rise that no later price
 * took back counts, from its own start to the last price.
 */
export function riseItems(points: readonly SupplierPricePoint[], o: { supplierId: string; rules: ThresholdRule[]; from: string; to: string; tz: string }): PackRise[] {
  const end = Date.parse(`${addDays(o.to, 1)}T00:00:00Z`);
  const windowDays = Math.round((end - Date.parse(`${o.from}T00:00:00Z`)) / DAY_MS) + 1;
  const since = addDays(o.to, 1 - IMPACT_WINDOW_DAYS);
  const out: PackRise[] = [];
  for (const rows of byProduct(points)) {
    const threshold = resolveThreshold(o.rules, o.supplierId, rows[0]!.category);
    if (!threshold.enabled) continue;
    const series = rows.map((r) => ({ observedAt: r.at, unitPrice: r.price }));
    const last = rows[rows.length - 1]!.price;
    const asOf = [...rows.map((r) => ({ at: r.at, windowDays: threshold.windowDays })), { at: new Date(end), windowDays }];
    let from: number | null = null;
    for (const w of asOf) {
      const found = detectSustainedIncrease(series, { ...threshold, windowDays: w.windowDays }, w.at, o.tz);
      if (!found) continue;
      // The rule's own line for "fell back": half the threshold above the start.
      const floor = found.startPrice * (1 + threshold.thresholdPct / 2) - 1e-9;
      if (last < floor || rows.some((r) => r.at > w.at && r.price < floor)) continue;
      from = found.startPrice;
      break;
    }
    if (from === null) continue;
    const recent = rows.filter((r) => r.day >= since && r.qty !== null);
    const qty90 = recent.reduce((s, r) => s + Math.round(r.qty! * 1000), 0) / 1000;
    out.push({ ...named(rows[0]!), from, to: last, change: Math.round((last / from - 1) * 10_000) / 10_000, monthlyAgorot: qty90 > 0 ? monthlyImpactAgorot(from, last, qty90) : null });
  }
  return out.sort((a, b) => rank(a.monthlyAgorot, b.monthlyAgorot) || byName(a, b));
}

/** The sum of what is known; null when nothing is. */
export function knownTotal(values: ReadonlyArray<number | null>): number | null {
  const known = values.filter((v): v is number => v !== null);
  return known.length === 0 ? null : known.reduce((a, b) => a + b, 0);
}

export function median(values: readonly number[], min = MIN_CREDITS_FOR_MEDIAN): number | null {
  if (values.length < min) return null;
  const s = [...values].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m]! : Math.round((s[m - 1]! + s[m]!) / 2);
}
