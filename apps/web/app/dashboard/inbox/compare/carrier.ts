/** One invoice the "checked together" dialog shows (the page, a head it may continue, or the carrier a head is already included in). */
export interface CarrierOption {
  id: string;
  role: 'page' | 'head' | 'carrier';
  supplier: string | null;
  number: string | null;
  total: number | null;
}

/**
 * G-09 · which invoice the dialog offers as the payable carrier, and which it picks.
 * Round 12 (#10): only the invoices OFFERED for this answer — the page, the head the
 * person compares with, and the carrier it is already included in; never another head.
 * Round 11 (M5): the default is the offered invoice with the largest printed ₪ (the one
 * printing the document total); a pick that is no longer offered falls back to it.
 */
export function carrierChoice(
  options: CarrierOption[],
  withHead: string | null,
  picked: string | null,
  /** Round 13 (#10): the server's verdict per head → invoice: does its printed total cover the group's lines? */
  coverage?: Record<string, Record<string, boolean>>,
  /**
   * Round 17: the server's verdict per head → invoice: do the group's lines fall SHORT of its
   * printed total (the answer refuses that payable — group_lines_short)? Never offered.
   */
  linesShort?: Record<string, Record<string, boolean>>,
) {
  const refused = (id: string) => Boolean(withHead && linesShort?.[withHead]?.[id] === true);
  const offered = options.filter((o) => (o.role === 'page' || o.role === 'carrier' || o.id === withHead) && !refused(o.id));
  const totalCarrier = offered.filter((o) => o.total !== null).sort((x, y) => (y.total ?? 0) - (x.total ?? 0))[0] ?? null;
  const payable = picked && offered.some((o) => o.id === picked) ? picked : (totalCarrier?.id ?? null);
  // the SERVER's rule only (carrierCoverage) — unknown is never "short" here; the answer re-checks
  const short = Boolean(withHead && payable && coverage?.[withHead]?.[payable] === false);
  return { offered, totalCarrier, payable, short };
}
