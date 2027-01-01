import { sql, type Database } from '@restomatch/db';

/**
 * How long a credit takes, from the gap to the credit, in median days, and where the days go:
 * until the decision, until the letter, until the answer, until the credit. Read only, no amounts.
 * Counted over closed requests (the whole request was credited). A step is measured on the requests
 * that went through it; fewer than `MIN_CLOSED` of them is "not measured yet" (null), never a guess.
 * Each median stands alone, so the steps need not add up to the total.
 */
export const MIN_CLOSED = 5;
export const TIMING_STEPS = ['decision', 'letter', 'answer', 'credit'] as const;
export type TimingStep = (typeof TIMING_STEPS)[number];

export interface Timing {
  closed: number;
  /** Median days from the gap to the credit; null = not measured yet. */
  totalDays: number | null;
  steps: Record<TimingStep, number | null>;
}
export interface RecoveryTimings {
  all: Timing;
  bySupplier: Array<Timing & { supplierId: string | null }>;
}

/** One closed request's moments, in ms. A request credited with no letter or no answer has none. */
export interface ClosedMoments {
  supplierId: string | null;
  found: number;
  decided: number;
  letter: number | null;
  answer: number | null;
  credited: number;
}

const DAY = 24 * 3600 * 1000;

function medianDays(ms: number[]): number | null {
  if (ms.length < MIN_CLOSED) return null;
  const s = [...ms].sort((a, b) => a - b);
  const mid = s.length >> 1;
  return Math.round((s.length % 2 ? s[mid]! : (s[mid - 1]! + s[mid]!) / 2) / DAY);
}

/** Pure. */
export function timingOf(rows: readonly ClosedMoments[]): Timing {
  const leg = (from: (r: ClosedMoments) => number | null, to: (r: ClosedMoments) => number | null) =>
    medianDays(
      rows.flatMap((r) => {
        const [a, b] = [from(r), to(r)];
        return a === null || b === null ? [] : [Math.max(0, b - a)];
      }),
    );
  return {
    closed: rows.length,
    totalDays: leg((r) => r.found, (r) => r.credited),
    steps: {
      decision: leg((r) => r.found, (r) => r.decided),
      letter: leg((r) => r.decided, (r) => r.letter),
      answer: leg((r) => r.letter, (r) => r.answer),
      credit: leg((r) => r.answer, (r) => r.credited),
    },
  };
}

const rowsOf = (res: unknown) =>
  (Array.isArray(res) ? res : ((res as { rows?: unknown[] }).rows ?? [])) as Array<Record<string, unknown>>;

export async function recoveryTimings(db: Database, restaurantId: string): Promise<RecoveryTimings> {
  const ms = (v: unknown) => (v == null ? null : new Date(v as string | Date).getTime());
  const rows = rowsOf(
    await db.execute(sql`
      SELECT c.supplier_id, d.created_at AS found, c.claimed_at, c.letter_sent_at, c.acknowledged_at, c.credited_at
      FROM recovery_claims c
      JOIN discrepancies d ON d.id = c.discrepancy_id AND d.restaurant_id = ${restaurantId}
      WHERE c.restaurant_id = ${restaurantId}
        AND c.status IN ('credited', 'recovered')
        AND c.credited_at IS NOT NULL
        AND c.credited_agorot >= c.amount_agorot`),
  ).map(
    (r): ClosedMoments => ({
      supplierId: (r.supplier_id as string | null) ?? null,
      found: ms(r.found)!,
      decided: ms(r.claimed_at)!,
      letter: ms(r.letter_sent_at),
      answer: ms(r.acknowledged_at),
      credited: ms(r.credited_at)!,
    }),
  );
  const groups = new Map<string | null, ClosedMoments[]>();
  for (const r of rows) groups.set(r.supplierId, [...(groups.get(r.supplierId) ?? []), r]);
  return { all: timingOf(rows), bySupplier: [...groups].map(([supplierId, list]) => ({ supplierId, ...timingOf(list) })) };
}
