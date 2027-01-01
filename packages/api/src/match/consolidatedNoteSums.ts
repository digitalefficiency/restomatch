import type { InvoiceLineInput } from '@restomatch/matching';
import type { VatBasis } from '../lib/claims';
import type { ConsolidatedProposal, ConsolidatedReviewItem, DeliveryNoteData, OrderFee, OtherInvoice, OutsideNote, ProposalDeliveryNote, ProposalFinding } from './consolidated';
import { noteValueAgorot, type Residual, type ResidualCause, type ResidualLine } from './consolidatedPropose';
import { normalizeDeliveryNoteNumber, onlyNoteNumberIn } from './receiptTruth';

/**
 * AU-09 · a month invoice that lists delivery notes and their sums, and no products. There is no line to
 * hand to the matching engine, so each note is compared as a whole: the sum printed for it against the
 * goods received on it at the order's prices, in agorot. Pure: no database, no clock.
 */

// ── What the paper says of each note ──────────────────────────────────────────

export interface PrintedNote {
  /** Before VAT; null when the paper gives no sum for it (and on invoices read before the sum was kept). */
  agorot: number | null;
  /** The date beside it, YYYY-MM-DD. */
  on: string | null;
}
export interface PrintedNotes {
  /** By note number: the notes compared by their sum. Empty: none is. */
  notes: ReadonlyMap<string, PrintedNote>;
  /** Invoice lines that are such a sum (or repeat it): never goods for the engine. */
  lineIds: ReadonlySet<string>;
}

interface PaperLine {
  id: string;
  /** Its texts, the Hebrew one first. */
  texts: ReadonlyArray<string | null>;
  productId: string | null;
  lineTotal: string;
  /** The note a line of goods names. */
  note: string | null;
}

const ag = (v: number) => Math.round(v * 100);
const sumOf = (rows: readonly number[]) => rows.reduce((a, b) => a + b, 0);

/** The numbers of the list, with the sum and the date printed beside each. */
export function listedSums(payload: unknown): Map<string, PrintedNote> {
  const list = (payload as { raw?: { deliveryNotes?: unknown } | null } | null | undefined)?.raw?.deliveryNotes;
  const out = new Map<string, PrintedNote>();
  for (const entry of Array.isArray(list) ? list : []) {
    const e = (entry ?? {}) as { number?: unknown; date?: unknown; totalExclVat?: unknown };
    const text = String(e.number ?? '').trim();
    const number = normalizeDeliveryNoteNumber(text);
    if (!number || out.has(number)) continue;
    out.set(number, {
      agorot: typeof e.totalExclVat === 'number' && Number.isFinite(e.totalExclVat) ? ag(e.totalExclVat) : null,
      on: typeof e.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(e.date) ? e.date : null,
    });
  }
  return out;
}

/**
 * Which notes this paper bills by a sum. Lines of products that add up to the subtotal are the bill, and
 * the sums beside the notes only repeat it. `lines`: without those marked "not a product".
 */
export function printedNotesOf(args: {
  listed: ReadonlyMap<string, PrintedNote>;
  lines: readonly PaperLine[];
  subtotalAgorot: number;
  /** The invoice's own totals, to tell sums printed with VAT. `oneRate`: its VAT is one rate on all of it. */
  vat?: { exclAgorot: number; inclAgorot: number; oneRate: boolean };
}): PrintedNotes {
  const { listed, lines, subtotalAgorot, vat } = args;
  const noteOf = new Map<string, string>();
  for (const l of lines) {
    const number = l.productId ? null : (onlyNoteNumberIn(l.texts[0]) ?? onlyNoteNumberIn(l.texts[1]));
    if (number) noteOf.set(l.id, number);
  }
  const goods = lines.filter((l) => !noteOf.has(l.id));
  const lineIds = new Set(noteOf.keys());
  const goodsAgorot = sumOf(goods.map((l) => ag(Number(l.lineTotal))));
  const near = (agorot: number, rows: number) => Math.abs(agorot - subtotalAgorot) <= slackOf(rows);
  if (goods.length > 0 && near(goodsAgorot, goods.length)) return { notes: new Map(), lineIds };

  const byLine = new Map<string, number>();
  for (const l of lines) {
    const number = noteOf.get(l.id);
    const agorot = ag(Number(l.lineTotal));
    // "תעודת משלוח 9001" with ₪0 is a heading.
    if (number && agorot !== 0) byLine.set(number, (byLine.get(number) ?? 0) + agorot);
  }
  const all = new Map<string, PrintedNote>([...listed].map(([number, p]) => [number, { ...p, agorot: byLine.get(number) ?? p.agorot }]));
  for (const [number, agorot] of byLine) if (!all.has(number)) all.set(number, { agorot, on: null });
  for (const number of noteOf.values()) if (!all.has(number)) all.set(number, { agorot: null, on: null });

  // Sums that come to the total with VAT, and not to the subtotal, are with VAT: each is compared before
  // it, and when it is not one rate on all of it, nobody can say how much of each is VAT.
  const left = subtotalAgorot - goodsAgorot;
  const printedSums = [...all.values()].flatMap((p) => (p.agorot == null ? [] : [p.agorot]));
  const comesTo = (agorot: number) => Math.abs(sumOf(printedSums) - agorot) <= slackOf(printedSums.length);
  if (vat && vat.exclAgorot > 0 && left > 0 && printedSums.length > 0 && !comesTo(left)) {
    const beforeVat = vat.exclAgorot / vat.inclAgorot;
    if (comesTo(left / beforeVat) || (goods.length === 0 && comesTo(vat.inclAgorot))) {
      const known = vat.oneRate || goods.length > 0;
      for (const [number, p] of all) if (p.agorot != null) all.set(number, { ...p, agorot: known ? Math.round(p.agorot * beforeVat) : null });
    }
  }

  // Beside lines of products: the sums of the list count when the two together are the subtotal.
  const sums = [...all.values()].flatMap((p) => (p.agorot == null ? [] : [p.agorot]));
  const together = goods.length === 0 || (sums.length > 0 && near(goodsAgorot + sumOf(sums), goods.length + sums.length));
  // A note with no sum beside them is billed by those lines.
  const notes = new Map([...all].filter(([number, p]) => byLine.has(number) || (together && (goods.length === 0 || p.agorot != null))));
  // A line of goods on a note that also has a sum is part of what the invoice asks for that note.
  for (const l of goods) {
    const p = l.note ? notes.get(l.note) : undefined;
    if (!p || p.agorot == null) continue;
    notes.set(l.note!, { ...p, agorot: p.agorot + ag(Number(l.lineTotal)) });
    lineIds.add(l.id);
  }
  return { notes, lineIds };
}

/** Rounding: five agorot, or one for each line that was rounded. */
const slackOf = (rows: number) => Math.max(5, rows);

// ── Each note: the sum against the goods ──────────────────────────────────────

/**
 * fits · above / below: billed more / less than what came · within: more, by no more than the
 * restaurant lets a line of goods differ (weighing) · not_in_system: no receipt · being_counted ·
 * other_month · billed_elsewhere · no_price: goods with no order price · no_sum: the paper gives none.
 * Only `above` is ever asked back.
 */
export type NoteSumState = 'fits' | 'within' | 'above' | 'below' | 'not_in_system' | 'being_counted' | 'other_month' | 'billed_elsewhere' | 'no_price' | 'no_sum';

export interface NoteSum {
  number: string;
  /** The day it was received, else the one printed beside it, YYYY-MM-DD. */
  day: string | null;
  billedAgorot: number | null;
  /** The goods at the order's prices, with the order's fees when the sum has them; null when it is not known. */
  receivedAgorot: number | null;
  /** Billed − received, signed; null when either is not known. */
  gapAgorot: number | null;
  state: NoteSumState;
  otherInvoice: OtherInvoice | null;
  /** other_month: how far outside the stated period. */
  daysOutside?: number;
}

export interface NoteSumFacts {
  printed: PrintedNotes['notes'];
  missing: ReadonlySet<string>;
  pending: ReadonlySet<string>;
  /** Listed notes received outside the stated period. */
  otherMonth: ReadonlyArray<{ number: string; receivedOn: string; daysOutside: number }>;
  outside: ReadonlyMap<string, OutsideNote>;
  orderFees: ReadonlyMap<string, readonly OrderFee[]>;
  dayOf: (at: Date) => string;
  /** The share of what came that a sum may be above it and still be no claim (0.03: 3%). */
  within: number;
}

export function compareNoteSums(facts: NoteSumFacts, notes: readonly DeliveryNoteData[]): { rows: NoteSum[]; values: Map<string, number> } {
  /** By receipt: what it counts for in the whole, in agorot. */
  const values = new Map<string, number>();
  const rows = [...facts.printed].map(([number, p]): NoteSum => {
    const its = notes.filter((n) => n.number === number);
    const outside = facts.outside.get(number);
    const month = facts.otherMonth.find((o) => o.number === number);
    const row = { number, day: p.on, billedAgorot: p.agorot, receivedAgorot: null, gapAgorot: null, otherInvoice: null };
    if (its.length === 0) {
      if (facts.missing.has(number)) return { ...row, state: 'not_in_system' };
      if (outside?.why === 'billedTwice') return { ...row, day: outside.receivedOn, state: 'billed_elsewhere', otherInvoice: outside.otherInvoice };
      if (outside || month) return { ...row, day: outside?.receivedOn ?? month!.receivedOn, state: 'other_month', ...(month ? { daysOutside: month.daysOutside } : {}) };
      return { ...row, state: 'being_counted' };
    }
    const fees = [...new Set(its.map((n) => n.poId))].flatMap((id) => (id && facts.orderFees.get(id)) || []).filter((f) => f.charge);
    const feeLines = new Set(fees.map((f) => f.poLineId));
    const goodsLines = its.flatMap((n) => n.lines.filter((l) => !l.poLineId || !feeLines.has(l.poLineId)));
    const goods = noteValueAgorot({ lines: goodsLines });
    const withFees = goods + sumOf(fees.map((f) => f.agorot));
    const fits = (agorot: number) => p.agorot != null && Math.abs(p.agorot - agorot) <= slackOf(goodsLines.length + fees.length);
    const received = fits(goods) ? goods : withFees;
    its.forEach((n, i) => values.set(n.grId, i === 0 ? received - sumOf(its.slice(1).map(noteValueAgorot)) : noteValueAgorot(n)));
    const priced = goodsLines.every((l) => l.poPrice != null || l.qtyReceived === 0);
    const known = { ...row, day: facts.dayOf(its[0]!.receivedAt), receivedAgorot: priced ? received : null, gapAgorot: priced && p.agorot != null ? p.agorot - received : null };
    const by = its.find((n) => n.alreadyBilledOn)?.alreadyBilledOn;
    if (by) return { ...known, state: 'billed_elsewhere', otherInvoice: by };
    // One day at the edge of the period is the same delivery round, as for every other month invoice.
    if (month && month.daysOutside > 1) return { ...known, state: 'other_month', daysOutside: month.daysOutside };
    if (!priced) return { ...known, state: 'no_price' };
    if (p.agorot == null) return { ...known, state: 'no_sum' };
    return { ...known, state: fits(received) ? 'fits' : p.agorot < received ? 'below' : p.agorot - received <= received * facts.within + 1e-6 ? 'within' : 'above' };
  });
  return { rows, values };
}

// ── The proposal, with them ───────────────────────────────────────────────────

const ils = (agorot: number) => agorot / 100;

/**
 * The comparison of the other lines (empty, as a rule) with the notes' rows added. `split` is the claim
 * rule of every proposal (`claimSplit`).
 */
export function withNoteSums(
  base: ConsolidatedProposal,
  args: {
    compared: ReturnType<typeof compareNoteSums>;
    notes: readonly DeliveryNoteData[];
    otherMonth: NoteSumFacts['otherMonth'];
    subtotalAgorot: number;
    /** What the lines of goods beside the sums come to. */
    goodsAgorot: number;
    within: number;
    /** False for a held duplicate, a superseded or a credited invoice: nothing is asked back. */
    asks: boolean;
    split: (findings: ProposalFinding[], totalInclVat: number) => { totalIls: number; exclIls: number; inclIls: number };
  },
): ConsolidatedProposal {
  const { rows, values } = args.compared;
  const sums = rows.flatMap((r) => (r.billedAgorot == null ? [] : [r.billedAgorot]));
  // Sums that come to more than the subtotal (a discount at the foot) are not what is paid.
  const asks = args.asks && sumOf(sums) + args.goodsAgorot <= args.subtotalAgorot + slackOf(sums.length) && !base.findings.some((f) => f.type === 'DUPLICATE_INVOICE');
  const findings: ProposalFinding[] = [
    ...base.findings,
    ...rows
      .filter((r) => asks && r.state === 'above')
      .map((r): ProposalFinding => ({
        type: 'TOTAL_MISMATCH',
        severity: 'block',
        productId: null,
        deliveryNoteNumber: r.number,
        alreadyBilledOn: null,
        basis: 'excl' satisfies VatBasis,
        productName: null,
        productNameEn: null,
        unit: null,
        qty: null,
        expected: ils(r.receivedAgorot!),
        actual: ils(r.billedAgorot!),
        deltaAmount: ils(r.gapAgorot!),
        countsAsLeak: true,
        key: `NOTE_SUM|${r.number}`,
        noteSum: true,
      })),
  ];
  const ofNumber = new Map(rows.map((r) => [r.number, r]));
  const deliveryNotes: ProposalDeliveryNote[] = [
    ...base.deliveryNotes,
    ...args.notes
      .filter((n) => n.number && ofNumber.has(n.number))
      .map((n, i, its) => {
        const r = ofNumber.get(n.number!)!;
        const first = its.findIndex((x) => x.number === n.number) === i;
        return {
          grId: n.grId,
          poId: n.poId,
          number: n.number,
          poRef: n.poRef,
          receivedAt: n.receivedAt.toISOString(),
          receivedValueIls: ils(values.get(n.grId)!),
          deltaIls: first && (r.state === 'within' || (asks && r.state === 'above')) ? ils(r.gapAgorot!) : 0,
          status: 'covered' as const,
          alreadyBilledOn: r.otherInvoice,
        };
      }),
  ].sort((a, b) => a.receivedAt.localeCompare(b.receivedAt));

  const item = (r: NoteSum, flag: ConsolidatedReviewItem['flag'], more: Partial<ConsolidatedReviewItem> = {}): ConsolidatedReviewItem => ({
    flag, tier: 'warn', noteNumber: r.number, amountIls: r.billedAgorot == null ? null : ils(r.billedAgorot), otherInvoice: null, blocksMatched: true, ...more,
  });
  const reviewItems = [
    ...(base.reviewItems ?? []),
    ...rows.flatMap((r) => {
      if (r.state === 'not_in_system') return [item(r, 'note_not_in_system')];
      if (r.state === 'billed_elsewhere') return [item(r, 'note_billed_twice', { tier: 'T2', otherInvoice: r.otherInvoice })];
      if (r.state === 'other_month') return [item(r, 'note_other_month', { ...(r.day ? { receivedOn: r.day } : {}), ...(r.daysOutside ? { daysOutside: r.daysOutside } : {}) })];
      const edge = args.otherMonth.find((o) => o.number === r.number);
      return edge ? [item(r, 'note_other_month', { tier: 'T4', receivedOn: edge.receivedOn, daysOutside: edge.daysOutside, blocksMatched: false })] : [];
    }),
  ];
  const pendingNotes = [
    ...(base.pendingNotes ?? []),
    ...rows.filter((r) => r.state === 'being_counted').map((r) => ({ number: r.number, billedIls: r.billedAgorot == null ? null : ils(r.billedAgorot) })),
  ];
  const notesAgorot = sumOf(deliveryNotes.map((n) => ag(n.receivedValueIls)));
  const claim = args.split(findings, base.totals.invoiceTotalInclVat);
  const asked = rows.some((r) => r.state === 'above' || r.state === 'within' || r.state === 'below' || r.state === 'no_price') || reviewItems.some((r) => r.blocksMatched);
  // What is billed for notes that are not among those compared says nothing about those that are.
  const apart = rows.filter((r) => !deliveryNotes.some((n) => n.number === r.number));
  const above = apart.every((r) => r.billedAgorot != null) && args.subtotalAgorot - sumOf(apart.map((r) => r.billedAgorot!)) > notesAgorot + slackOf(rows.length);
  return {
    ...base,
    deliveryNotes,
    findings,
    reviewItems,
    pendingNotes,
    noteSums: rows,
    noteSumPercent: args.within,
    claim: { exclIls: claim.exclIls, inclIls: claim.inclIls },
    totals: {
      ...base.totals,
      deliveryNotesIls: ils(notesAgorot),
      invoiceSubtotalIls: ils(args.subtotalAgorot),
      differenceIls: ils(args.subtotalAgorot - notesAgorot),
      leakIls: claim.totalIls,
    },
    status:
      deliveryNotes.length === 0 && pendingNotes.length === 0
        ? 'no_delivery_notes'
        : claim.totalIls > 0 || asked || above || base.status === 'differences'
          ? 'differences'
          : pendingNotes.length > 0
            ? 'pending'
            : 'matched',
  };
}

/** The gap of the whole, with a line for each note whose sum is not its goods. */
export function residualWithNoteSums(residual: Residual, proposal: Pick<ConsolidatedProposal, 'noteSums' | 'deliveryNotes'>): Residual {
  const rows = proposal.noteSums ?? [];
  if (rows.length === 0) return residual;
  const added: Record<'otherMonth' | 'billedTwice' | 'unexplained', ResidualLine[]> = { otherMonth: [], billedTwice: [], unexplained: [] };
  for (const r of rows) {
    if (r.billedAgorot == null || r.state === 'fits') continue;
    const its = proposal.deliveryNotes.filter((n) => n.number === r.number);
    const agorot = r.billedAgorot - sumOf(its.map((n) => ag(n.receivedValueIls)));
    if (agorot === 0) continue;
    const cause = r.state === 'other_month' ? 'otherMonth' : r.state === 'billed_elsewhere' ? 'billedTwice' : 'unexplained';
    added[cause].push({ productId: null, name: null, nameEn: null, unit: null, qtyBilled: null, qtyReceived: null, billedPrice: null, orderPrice: null, noteNumber: r.number, agorot });
  }
  const part = (c: 'otherMonth' | 'billedTwice') => {
    const lines = [...residual.parts[c].lines, ...added[c]];
    return { agorot: sumOf(lines.map((l) => l.agorot)), lines };
  };
  const parts = { ...residual.parts, otherMonth: part('otherMonth'), billedTwice: part('billedTwice') };
  const known = (['price', 'quantity', 'discount', 'otherMonth', 'billedTwice'] satisfies ResidualCause[]).reduce((t, c) => t + parts[c].agorot, 0);
  const unexplained = residual.gapAgorot - known;
  const lines = [...residual.parts.unexplained.lines, ...added.unexplained];
  return { ...residual, parts: { ...parts, unexplained: { agorot: unexplained, lines, restAgorot: unexplained - sumOf(lines.map((l) => l.agorot)) } } };
}

/** The engine's lines: those of goods. */
export const goodsOnly = (lines: readonly InvoiceLineInput[], printed: PrintedNotes) => lines.filter((l) => !printed.lineIds.has(l.id));
