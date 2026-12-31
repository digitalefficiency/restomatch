import type { AgorotByBasis } from '@/lib/invoices/types';
import type { RegisterRow } from './model';

/**
 * INV-02 · the gap a row prints, and the totals under the rows. Pure, integer agorot.
 *
 * `invoices.list` returns a row's gap as one number, `gapAgorot`, that adds gaps on different VAT
 * bases, and says the basis only of what is still open (`holding.openAgorot`) and of the last
 * decision (`lastDecision`). The column's head says "לפני מע״מ", so a part on another basis is
 * taken out of it here and printed with its own basis. A field with the whole split is asked for
 * from INV-00 (pull request, "Requests to other packages").
 */

const NONE: Readonly<AgorotByBasis> = Object.freeze({ excl: 0, incl: 0, vat: 0 });

type GapFields = Pick<RegisterRow, 'place' | 'state' | 'gapAgorot' | 'holding' | 'lastDecision'>;

/**
 * The gap of a row by VAT basis, or null when the row prints none: an invoice still waiting to be
 * read, counted or linked has no known gap (never "₪0"), and neither has a row without one.
 */
export function gapParts(row: GapFields): AgorotByBasis | null {
  if (row.place == null || row.place === 'wait' || !(row.gapAgorot > 0)) return null;
  // A held copy: its gap is the invoice's own total.
  if (row.state === 'held_duplicate') return { ...NONE, incl: row.gapAgorot };
  const split = { ...(row.holding?.openAgorot ?? NONE) };
  let rest = row.gapAgorot - (split.excl + split.incl + split.vat);
  const decided = row.lastDecision;
  if (rest > 0 && decided && decided.basis !== 'excl') {
    const part = Math.min(rest, Math.max(0, decided.amountAgorot));
    split[decided.basis] += part;
    rest -= part;
  }
  split.excl += rest;
  return split;
}

/** An invoice whose total was not read yet arrives as 0: unknown, never printed as "₪0". */
export function knownTotal(row: Pick<RegisterRow, 'totalInclVatAgorot'>): number | null {
  return row.totalInclVatAgorot === 0 ? null : row.totalInclVatAgorot;
}

export interface ListTotals {
  count: number;
  /** Incl. VAT, over the totals that are known; null when none of the rows has one. */
  totalAgorot: number | null;
  /** The sum of the gaps the rows print, by VAT basis. */
  gap: AgorotByBasis;
  /** The part of the gap before VAT that is still open. */
  openAgorot: number;
}

/** The totals of the given rows: each is the sum of what those rows print. */
export function listTotals(rows: readonly RegisterRow[]): ListTotals {
  const totals: ListTotals = { count: rows.length, totalAgorot: null, gap: { ...NONE }, openAgorot: 0 };
  for (const row of rows) {
    const known = knownTotal(row);
    if (known != null) totals.totalAgorot = (totals.totalAgorot ?? 0) + known;
    const gap = gapParts(row);
    if (!gap) continue;
    totals.gap.excl += gap.excl;
    totals.gap.incl += gap.incl;
    totals.gap.vat += gap.vat;
    totals.openAgorot += row.holding?.openAgorot.excl ?? 0;
  }
  return totals;
}
