import type { DecisionRecord, DetailFinding, DetailLine, InvoiceDetail } from '@/lib/invoices/types';

/**
 * INV-01 · the invoice screen's pure model: which gap the single places of the screen speak for, the
 * line a gap sits on, what "חפשו במסמך" names, and when the stepping between invoices exists. No
 * word and no rule of its own: the words are `apps/web/lib/invoices/words.ts`, the facts the server's.
 */

/** Where the person came from (the back link's five origins, `page.tsx`). */
export type CockpitFrom = 'approvals' | 'payRun' | 'inbox' | 'register' | 'leaks';

/**
 * The screen's current gap (WORKPLAN S7, SPEC §8 point 11): the invoice's `holding.decideGapId` when it
 * is not null (the first open gap the viewer may decide), else its leading gap, else, when no gap is
 * open, its last decided gap. The line "חפשו במסמך", the phone's dock, the foot of the whole-screen
 * dialog and the pinned bar speak for this gap.
 */
export function currentGapId(d: Pick<InvoiceDetail, 'holding' | 'lastDecision'>): string | null {
  return d.holding?.decideGapId ?? d.holding?.leadingGapId ?? d.lastDecision?.gapId ?? null;
}

/** The invoice line a gap sits on; null for a gap on no line (a total, a duplicate, an item missing). */
export function lineOfGap(d: Pick<InvoiceDetail, 'lines'>, gapId: string | null): DetailLine | null {
  if (!gapId) return null;
  return d.lines.find((l) => l.findings.some((f) => f.id === gapId)) ?? null;
}

/** A gap's finding on the invoice, wherever it sits (a line or the invoice's head). */
export function findingOf(d: Pick<InvoiceDetail, 'lines' | 'headerFindings'>, gapId: string | null): DetailFinding | null {
  if (!gapId) return null;
  for (const l of d.lines) {
    const f = l.findings.find((x) => x.id === gapId);
    if (f) return f;
  }
  return d.headerFindings.find((x) => x.id === gapId) ?? null;
}

/** The decision recorded on a gap of the invoice (`invoices.detail`), or null while it is open. */
export function decisionOf(d: Pick<InvoiceDetail, 'lines' | 'headerFindings'>, gapId: string | null): DecisionRecord | null {
  return findingOf(d, gapId)?.decision ?? null;
}

export interface LookFor {
  item: string;
  /** The supplier's SKU as the reading stored it (`receiving.getInvoice` lines), or null: the item alone. */
  sku: string | null;
}

/**
 * What to look for on the document (decision 7, step one): the current gap's item and its SKU. Null for
 * a gap on no line, or a line with no name. Nothing here speaks of a place on the document.
 */
export function lookForOf(
  d: Pick<InvoiceDetail, 'lines'>,
  skuByLine: ReadonlyMap<string, string | null | undefined>,
  gapId: string | null,
): LookFor | null {
  const line = lineOfGap(d, gapId);
  const item = line?.name?.trim();
  if (!line || !item) return null;
  const sku = skuByLine.get(line.id)?.trim();
  return { item, sku: sku ? sku : null };
}

/**
 * The place line, the previous and next buttons and `[` / `]` exist only when the person came from
 * the list (SPEC §4.3, WORKPLAN acceptance 12): `from=register` in the address. From the desk, the pay
 * run, the inbox, the leaks or a bare address there is no list to walk.
 */
export function steppingOn(fromParam: string | null | undefined, showMoney: boolean): boolean {
  return fromParam === 'register' && showMoney;
}

/** Split a template on its `{name}` placeholders, for strings whose parts are drawn (a bold item). */
export function templateParts(tpl: string): Array<{ text: string } | { slot: string }> {
  const out: Array<{ text: string } | { slot: string }> = [];
  const re = /\{(\w+)\}/g;
  let last = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(tpl))) {
    if (m.index > last) out.push({ text: tpl.slice(last, m.index) });
    out.push({ slot: m[1]! });
    last = m.index + m[0].length;
  }
  if (last < tpl.length) out.push({ text: tpl.slice(last) });
  return out;
}
