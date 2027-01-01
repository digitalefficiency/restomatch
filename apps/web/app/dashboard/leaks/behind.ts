import type { Group } from '@/lib/components/views/state';

/**
 * What stands behind one row of the leak table: its invoices, and in each the lines that make the amount. Pure.
 * The lines are the breakdown's own (`owner.leakBreakdown`, the same filter as the rows), so they add up to the row;
 * where they do not (a long period, of which the server reads the 200 largest invoices), `complete` is false and the
 * screen says so instead of giving a count that is not one.
 */
export interface SourceLine {
  discrepancyId: string;
  type: string;
  deltaAmount: number;
  countsAsLeak: boolean;
  productId: string | null;
  invoiceLineId: string | null;
}
export interface SourceInvoice {
  invoiceId: string;
  supplierId?: string | null;
  lines: readonly SourceLine[];
}

export interface BehindInvoice<I, L> {
  invoice: I;
  lines: L[];
  agorot: number;
}
export interface Behind<I, L> {
  invoices: BehindInvoice<I, L>[];
  /** The lines add up to the row's amount, to the agora. */
  complete: boolean;
}

export const lineAgorot = (l: Pick<SourceLine, 'deltaAmount'>) => Math.round(Math.abs(l.deltaAmount) * 100);

/** `category`: the breakdown does not carry a line's category, so the caller passes what it knows. */
export function behindRows<I extends SourceInvoice, L extends SourceLine = I['lines'][number]>(
  rows: ReadonlyArray<{ key: string; leakIls: number }>,
  invoices: readonly I[],
  group: Group,
  category: ReadonlyMap<string, string> = new Map(),
): Map<string, Behind<I, L>> {
  const keyOf = (inv: I, l: L) =>
    group === 'supplier' ? (inv.supplierId ?? '') : group === 'type' ? l.type : group === 'product' ? (l.productId ?? '') : (category.get(l.discrepancyId) ?? '');
  const shown = new Set(rows.map((r) => r.key));
  const found = new Map<string, Map<string, BehindInvoice<I, L>>>();
  for (const inv of invoices) {
    for (const l of inv.lines as readonly unknown[] as readonly L[]) {
      const agorot = lineAgorot(l);
      if (!l.countsAsLeak || agorot === 0) continue;
      const own = keyOf(inv, l);
      const key = shown.has(own) ? own : '__other';
      const byInvoice = found.get(key) ?? found.set(key, new Map()).get(key)!;
      const entry = byInvoice.get(inv.invoiceId) ?? byInvoice.set(inv.invoiceId, { invoice: inv, lines: [], agorot: 0 }).get(inv.invoiceId)!;
      entry.lines.push(l);
      entry.agorot += agorot;
    }
  }
  return new Map(
    rows.map((r) => {
      const list = [...(found.get(r.key)?.values() ?? [])].sort((a, b) => b.agorot - a.agorot);
      return [r.key, { invoices: list, complete: list.reduce((s, i) => s + i.agorot, 0) === Math.round(r.leakIls * 100) }];
    }),
  );
}
