import {
  and,
  asc,
  eq,
  goodsReceipts,
  grLines,
  inArray,
  invoiceLines,
  invoices,
  isNull,
  or,
  poLines,
  products,
  purchaseOrders,
  restaurants,
  sql,
  suppliers,
  type Database,
} from '@restomatch/db';
import { isLeakType } from '@restomatch/charts';
import {
  resolveTolerances,
  runMatch,
  unitConversionFactor,
  type Discrepancy,
  type GrLineInput,
  type InvoiceLineInput,
  type MatchInput,
  type PoLineInput,
  toAgorot,
} from '@restomatch/matching';
import { claimableLines, sumClaims, vatBasisOf, type VatBasis } from '../lib/claims';
import { addCalendarDaysInTz, startOfDayInTz } from '../lib/time';
import { buildMatchInputForInvoice, firstVatRate, readChargeLineIds } from './buildMatchInput';
import { compareNoteSums, goodsOnly, listedSums, printedNotesOf, withNoteSums, type NoteSum, type PrintedNotes } from './consolidatedNoteSums';
import { noteValueAgorot } from './consolidatedPropose';
import { normalizeLinkName } from '@restomatch/catalog';
import { chargeKeyCovers } from '../catalog/linkQuestions';
import { localDateKey } from '../contracts/core';
import { contractPricesByDelivery } from '../contracts/load';
import {
  closedReceiptSql,
  countedLineSql,
  deliveryNoteNumberIn,
  deliveryNoteNumbersIn,
  deliveryNoteNumberSql,
  normalizeDeliveryNoteNumber,
} from './receiptTruth';

/** The ONE delivery-note helper lives in receiptTruth (G-04); re-exported for existing importers. */
export { deliveryNoteNumberIn };

/**
 * Cross-match (הצלבה) of a consolidated invoice (חשבונית מרכזת / ריכוז) against
 * the month's delivery notes (תעודות משלוח = goods receipts).
 *
 * READ-ONLY: nothing is written. The consolidated invoice stays "waiting for a PO
 * link" (calm, in neither leak nor spend), so the hero / report / letters / chain
 * are unchanged — this is a proposal for a person to look at.
 *
 * How: the candidate delivery notes are the supplier's goods receipts in the
 * invoice's period that no OTHER invoice covers. Their PO + received lines are
 * folded per product into ONE multi-PO MatchInput (a consolidated invoice has one
 * line per product, summed over the deliveries) and the EXISTING engine runs on it
 * in memory — same findings, same tolerances, same ₪ rules as every other match.
 * The per-delivery-note view (which notes the invoice covers) is an allocation of
 * the billed quantity over the notes, oldest first.
 *
 * The loaders read no feature flag: the consolidated router gates them on
 * `consolidatedMatch`, and the supplier ledger calls deliveryNoteCoverage directly
 * under its own flag.
 */

/** Delivery notes from a few days before / after the invoice's month can be on it. */
export const CONSOLIDATED_EDGE_DAYS = 3;
const DEFAULT_TZ = 'Asia/Jerusalem';

export interface DeliveryNoteLineData {
  grLineId: string;
  poLineId: string | null;
  productId: string | null;
  supplierSku: string | null;
  name: string | null;
  nameEn: string | null;
  unit: string;
  qtyOrdered: number;
  qtyReceived: number;
  /** The PO's agreed unit price (before VAT); the contract's where it is lower (contracts/core.ts, rule 3). */
  poPrice: number | null;
  /** The order's own price, when `poPrice` is the contract's. */
  orderPrice?: number | null;
}

export interface DeliveryNoteData {
  grId: string;
  poId: string | null;
  /** The supplier's delivery-note number (`ת.מ. <n>` on the receipt), else null. */
  number: string | null;
  /** What the person knows the order by (supplier ref / customer ref), else null. */
  poRef: string | null;
  receivedAt: Date;
  lines: DeliveryNoteLineData[];
  /** Another invoice already bills this note (lists its number, or its match run used it). */
  alreadyBilledOn?: OtherInvoice | null;
}

export interface OtherInvoice {
  invoiceId: string;
  invoiceNumber: string | null;
}

export type DeliveryNoteStatus = 'covered' | 'partly' | 'not_billed';

export interface ProposalDeliveryNote {
  grId: string;
  poId: string | null;
  number: string | null;
  poRef: string | null;
  receivedAt: string;
  /** Σ received × PO price (before VAT). */
  receivedValueIls: number;
  /** Σ|Δ| of the findings on this note's lines that count as leak (itemized notes only, else 0). */
  deltaIls: number;
  status: DeliveryNoteStatus;
  /** Billed twice: the other invoice that already bills this note. */
  alreadyBilledOn: OtherInvoice | null;
}

export type ProposalProductStatus = 'ok' | 'difference' | 'not_billed' | 'not_received';

export interface ProposalProduct {
  key: string;
  productId: string | null;
  name: string | null;
  nameEn: string | null;
  unit: string;
  qtyReceived: number;
  qtyBilled: number;
  /** Received-qty-weighted PO price; null when no delivery note has the product. */
  poPrice: number | null;
  /** Billed unit price (qty-weighted over the invoice's lines of the product), scale 4. */
  billedPrice: number | null;
  /** Σ|Δ| of this product's findings that count as leak (same rule as the hero). */
  deltaIls: number;
  status: ProposalProductStatus;
}

export interface ProposalFinding {
  type: Discrepancy['type'];
  severity: Discrepancy['severity'];
  productId: string | null;
  /** The delivery note the finding is on, when the invoice itemizes it. */
  deliveryNoteNumber: string | null;
  /** Billed twice: the note is already billed on this other invoice. */
  alreadyBilledOn: OtherInvoice | null;
  /** What the amount is measured on (lib/claims.ts vatBasisOf): before VAT, incl. VAT, or a VAT amount. */
  basis: VatBasis;
  /** What the line is, for the panel / the supplier letter ("חלב 3% · 24 ליטר"). */
  productName: string | null;
  productNameEn: string | null;
  unit: string | null;
  /** The billed qty of the finding's invoice line (null when it has none). */
  qty: number | null;
  expected: number | null;
  actual: number | null;
  deltaAmount: number;
  countsAsLeak: boolean;
  /**
   * Stable identity within the proposal (type × note × product × paired lines), so a
   * finding seen twice is claimed once (claimSplit). Never the array index.
   */
  key?: string;
  /**
   * The line names a delivery note with no closed goods receipt yet: "not received
   * yet" — T4 pending, never a claimable shortfall (countsAsLeak is false).
   */
  notReceivedYet?: boolean;
  /** The line names a note with no receipt in RestoMatch at all (§9 note_not_in_system): reviewed, never claimed. */
  noteNotInSystem?: boolean;
  /** `expected` and `actual` are the whole note: what came on it, and the sum the invoice prints for it. */
  noteSum?: true;
}

/**
 * G-04 §9 (owner decision 1.11): review flags on a consolidated invoice. Review items on
 * the proposal, never a DiscrepancyType; their ₪ is context and never sums into the leak.
 */
export type ConsolidatedFlag = 'note_other_month' | 'note_not_in_system' | 'note_billed_twice';

/** The panel copy for each flag (he); W2-02 renders it. */
export const CONSOLIDATED_FLAG_COPY: Record<ConsolidatedFlag, string> = {
  note_other_month: 'תעודת משלוח מחודש אחר',
  note_not_in_system: 'תעודה שלא נקלטה במערכת',
  note_billed_twice: 'אפשר שחויב פעמיים',
};

export interface ConsolidatedReviewItem {
  flag: ConsolidatedFlag;
  /** T2 act-now (billed twice) · warn · T4 neutral (a one-day gap at the period edge). */
  tier: 'T2' | 'warn' | 'T4';
  /** The delivery note, or null for a month-total line (no note number). */
  noteNumber: string | null;
  /** Context ₪ at line precision (2 dp), never leak: the note's value, the ₪ billed on it, or the overlap. */
  amountIls: number | null;
  /** note_billed_twice: the other invoice that already bills it. */
  otherInvoice: OtherInvoice | null;
  /** note_other_month: the receipt's Israel day (YYYY-MM-DD) and how many days it lies outside the period. */
  receivedOn?: string;
  daysOutside?: number;
  /** The invoice cannot read "תואמת" while this item stands. */
  blocksMatched: boolean;
}

export interface ConsolidatedProposal {
  invoiceId: string;
  supplierId: string | null;
  /** The invoice's own status — a settled (matched / approved / paid) ריכוז is shown for reference only. */
  invoiceStatus: string;
  periodStart: string;
  periodEnd: string;
  deliveryNotes: ProposalDeliveryNote[];
  products: ProposalProduct[];
  findings: ProposalFinding[];
  /** What a letter asks, capped like the claims letters: before VAT ("+ מע״מ") and incl. VAT / VAT. */
  claim: { exclIls: number; inclIls: number };
  totals: {
    deliveryNotesIls: number;
    invoiceSubtotalIls: number;
    /** invoice subtotal − Σ delivery notes (before VAT; + = billed more than delivered at PO prices). */
    differenceIls: number;
    /** Engine leak of the cross-match, capped at the invoice total (the hero's per-invoice rule). */
    leakIls: number;
    invoiceTotalInclVat: number;
  };
  /**
   * Delivery notes the invoice bills by number that have no closed goods receipt yet
   * (not received, or still being counted): pending, never a leak. Σ billed before VAT (null: the
   * invoice prints no sum for it).
   */
  pendingNotes?: Array<{ number: string; billedIls: number | null }>;
  /** Some of the prices compared with are the supplier contract's, not the order's. */
  byContract?: true;
  /** An invoice that lists notes and no products: each note as a whole. Its notes have no product rows. */
  noteSums?: NoteSum[];
  /** With `noteSums`: how far above its goods a sum is no claim (0.03: 3%), the restaurant's own. */
  noteSumPercent?: number;
  /** G-04 §9 review items (other month · not in the system · billed twice). */
  reviewItems?: ConsolidatedReviewItem[];
  /** matched = nothing counts as leak; differences = something does; no_delivery_notes = nothing to cross-match. */
  /**
   * 'pending' (G-04 Q6, owner decision 11.11 (ב)): nothing to claim and nothing
   * blocks, but a listed note is still being counted, so the ריכוז is neutral
   * "ממתינה" until counting ends, never green "תואמת".
   */
  status: 'matched' | 'pending' | 'differences' | 'no_delivery_notes';
}

const ag = (v: number) => Math.round(v * 100);
const ils = (a: number) => a / 100;
/** Count units written many ways (יח׳ / יחידה / pcs …) are one unit. */
const COUNT_UNITS = new Set(['יח', 'יחידה', 'יחידות', 'unit', 'units', 'pc', 'pcs', 'ea', 'each']);
const unitKey = (u: string) => {
  const n = u.trim().toLowerCase().replace(/["'.\s\u05F3\u05F4]/g, '');
  return COUNT_UNITS.has(n) ? 'unit' : n;
};
/** qty_to = qty_from × factor — 1 for the same unit (aliases included), kg↔g / l↔ml, else null. */
export const convFactor = (from: string, to: string) => (unitKey(from) === unitKey(to) ? 1 : unitConversionFactor(from, to));
/** A unit price at scale 4 (NUMERIC(12,4)) → integer price units (1/100 agora). */
export const p4Of = (price: number) => Math.round(price * 10_000);

/**
 * The hero's LEAK_FILTER (packages/charts) for an in-memory finding — narrowed for
 * a ריכוז: a delivered note or line the invoice does not bill (MISSING_ON_INVOICE)
 * is under-billing, not a leak (it may be on next month's invoice), and a finding
 * whose Δ is not positive never counts.
 */
export function countsAsLeak(
  d: Pick<Discrepancy, 'type' | 'severity' | 'deltaAmount'> & { expected?: number | null; actual?: number | null },
): boolean {
  // The header checks carry |Δ|: for a ריכוז only charging MORE counts — a subtotal
  // above its lines (TOTAL_MISMATCH: actual subtotal > expected Σ lines), VAT above
  // what the subtotal implies (VAT_MISMATCH: actual > expected). Under-billing is not.
  const above = d.expected == null || d.actual == null || d.actual > d.expected;
  return (
    (d.severity === 'warn' || d.severity === 'block') &&
    isLeakType(d.type) &&
    ((d.type !== 'TOTAL_MISMATCH' && d.type !== 'VAT_MISMATCH') || above) &&
    d.deltaAmount > 0
  );
}

/**
 * The claimable ₪ of the cross-match, by the supplier credit letters' own rule
 * (lib/claims.ts: claimableLines / sumClaims) — so the panel, the printed letter and
 * a claims letter can never disagree on a shekel. The proposal's findings are
 * presented as one open line each on an invoice already linked (claimableLines
 * claims nothing while an invoice waits for its link, which is exactly what this
 * proposal is about), biggest |Δ| first, capped at the invoice's total like the
 * hero — and the capped amounts are split by VAT basis (vatBasisOf): before VAT
 * (the letter asks "+ מע״מ") vs incl. VAT / a VAT amount (asked as is).
 */
export function claimSplit(
  findings: ReadonlyArray<
    Pick<ProposalFinding, 'type' | 'severity' | 'countsAsLeak' | 'deltaAmount' | 'expected' | 'actual'> &
      Partial<Pick<ProposalFinding, 'productId' | 'key'>>
  >,
  invoiceTotalInclVat: number,
): { totalIls: number; exclIls: number; inclIls: number } {
  // Each finding is claimed ONCE: a finding with a stable key (the proposal's
  // type × note × product × paired lines) seen twice counts once. Without a key it
  // is its own finding (a caller that never repeats one).
  const seen = new Set<string>();
  const unique = findings.filter((f) => {
    if (!f.key) return true;
    if (seen.has(f.key)) return false;
    seen.add(f.key);
    return true;
  });
  // The allocator splits a binding cap in (createdAt, id) order inside a tier. A proposal's
  // findings are all undecided, so a monotonic createdAt keeps the biggest-first order the
  // excl / incl VAT split has always used (a padded id breaks no tie either).
  const lines = [...unique]
    .sort((a, b) => Math.abs(b.deltaAmount) - Math.abs(a.deltaAmount))
    .map((f, i) => ({
      discrepancyId: f.key ?? `proposal-${String(i).padStart(6, '0')}`,
      createdAt: new Date(PROPOSAL_EPOCH + i).toISOString(),
      type: f.type,
      severity: f.severity,
      resolutionStatus: 'open',
      deltaAmount: f.deltaAmount,
      expected: f.expected,
      actual: f.actual,
      countsAsLeak: f.countsAsLeak,
      // A proposal has no persisted PO / invoice line ids; the product is enough for the rule.
      poLineId: null,
      invoiceLineId: null,
      productId: f.productId ?? null,
      productName: null,
      productNameEn: null,
      lineDescription: null,
      lineDescriptionEn: null,
    }));
  const leakAg = lines.filter((l) => l.countsAsLeak).reduce((s, l) => s + ag(Math.abs(l.deltaAmount)), 0);
  const claimed = claimableLines({
    invoiceId: 'proposal',
    invoiceNumber: null,
    invoiceDate: null,
    status: 'parsed',
    supplierName: null,
    supplierNameEn: null,
    totalInclVat: invoiceTotalInclVat,
    leakIls: ils(Math.min(leakAg, Math.max(0, ag(invoiceTotalInclVat)))),
    pendingLink: false,
    lines,
  });
  return {
    totalIls: sumClaims(claimed),
    exclIls: sumClaims(claimed.filter((c) => c.basis === 'excl')),
    inclIls: sumClaims(claimed.filter((c) => c.basis !== 'excl')),
  };
}

/** createdAt of a proposal's first line (any fixed instant: only the order matters). */
const PROPOSAL_EPOCH = Date.UTC(2000, 0, 1);

/** The claimable ₪ of the cross-match (claimSplit's total). */
export function claimableIls(
  findings: Parameters<typeof claimSplit>[0],
  invoiceTotalInclVat: number,
): number {
  return claimSplit(findings, invoiceTotalInclVat).totalIls;
}

export const productKey = (l: { productId: string | null; supplierSku?: string | null; poLineId?: string | null; unit: string }) =>
  l.productId ? `p:${l.productId}` : l.supplierSku ? `s:${l.supplierSku}` : `l:${l.poLineId ?? 'none'}`;

/** The bucket of the notes / invoice lines that don't name a delivery note. */
const POOL = '*';
/** Bucket prefix of invoice lines billing a note that has no closed receipt yet. */
const PENDING = '?';
/** Bucket prefix of invoice lines billing a received note that is not this invoice's: another month's, or billed elsewhere. */
const OUTSIDE = '!';

/**
 * Pure: the proposal for a consolidated invoice, given its base MatchInput (invoice
 * header + lines, VAT, tolerances, baselines — no PO) and the candidate delivery
 * notes. Runs the existing engine once.
 *
 * Pairing: an invoice line that names a delivery note (`invoiceLineNotes`) is
 * matched against THAT note's line of the same product (per note × product), so a
 * price difference lands on the note it is on, to the agora. Notes no line names
 * are folded per product into one pool, billed by the lines that name no note.
 */
export function buildConsolidatedProposal(args: {
  invoiceId: string;
  supplierId: string | null;
  invoiceStatus?: string;
  periodStart: Date;
  periodEnd: Date;
  base: MatchInput;
  notes: DeliveryNoteData[];
  /** Invoice line id → the delivery-note number it bills (lines that name one). */
  invoiceLineNotes?: Map<string, string>;
  /**
   * Note numbers the invoice's lines name that have NO closed goods receipt (not
   * received yet, or still being counted): those lines are pending, never a leak.
   */
  pendingNoteNumbers?: ReadonlySet<string>;
  /** Note numbers the invoice lists or its lines name that have NO receipt in RestoMatch at all (§9). */
  missingNoteNumbers?: ReadonlySet<string>;
  /** §9 note_other_month: listed notes whose closed receipt's Israel day lies outside the stated period. */
  otherMonthNotes?: ReadonlyArray<{ number: string; receivedOn: string; daysOutside: number }>;
  /** §9 note_billed_twice for month-total lines: overlap with an earlier consolidated invoice of the same period. */
  monthTotalOverlaps?: ReadonlyArray<{ otherInvoice: OtherInvoice; amountIls: number }>;
  /**
   * Notes the lines name whose goods were received, in another month or on a note another invoice
   * bills: each is a review item with its sum, never a finding (the goods did arrive).
   */
  outsideNotes?: ReadonlyMap<string, OutsideNote>;
  /** Display names for invoice-only products (not on any delivery note). */
  productNames?: Map<string, { name: string | null; nameEn: string | null }>;
}): ConsolidatedProposal {
  const notes = [...args.notes].sort((a, b) => a.receivedAt.getTime() - b.receivedAt.getTime());
  const noteNumbers = new Set(notes.map((n) => n.number).filter((x): x is string => !!x));
  const lineNotes = args.invoiceLineNotes ?? new Map<string, string>();
  const invKey = (il: InvoiceLineInput) =>
    productKey({ productId: il.productId, supplierSku: il.supplierSku ?? null, poLineId: il.id, unit: il.unit });
  // Itemized per note × PRODUCT: an invoice line names a note, and is paired with
  // that note's line of its product — when the note has one; otherwise (or when it
  // names no candidate note) it bills the pool. A note's line is itemized only when
  // some invoice line names that note for that product, so a ריכוז that itemizes the
  // milk but bills the month's eggs in one line pairs each correctly.
  const noteProducts = new Set(notes.flatMap((n) => (n.number ? n.lines.map((l) => `${n.number}|${productKey(l)}`) : [])));
  const pendingNumbers = args.pendingNoteNumbers ?? new Set<string>();
  /** The note a line names when that note has no closed receipt yet (else null). */
  const missingNumbers = args.missingNoteNumbers ?? new Set<string>();
  const pendingNoteOf = (il: InvoiceLineInput) => {
    const n = lineNotes.get(il.id);
    return n && !noteNumbers.has(n) && (pendingNumbers.has(n) || missingNumbers.has(n)) ? n : null;
  };
  const bucketOfLine = (il: InvoiceLineInput) => {
    const pending = pendingNoteOf(il);
    if (pending) return `${PENDING}${pending}`;
    const n = lineNotes.get(il.id);
    if (n && !noteNumbers.has(n) && args.outsideNotes?.has(n)) return `${OUTSIDE}${n}`;
    return n && noteNumbers.has(n) && noteProducts.has(`${n}|${invKey(il)}`) ? n : POOL;
  };
  const itemizedPairs = new Set(
    args.base.invoiceLines.flatMap((il) => {
      const b = bucketOfLine(il);
      return b === POOL ? [] : [`${b}|${invKey(il)}`];
    }),
  );
  const bucketOfNoteLine = (n: DeliveryNoteData, l: DeliveryNoteLineData) =>
    n.number && itemizedPairs.has(`${n.number}|${productKey(l)}`) ? n.number : POOL;

  // ── Fold the notes' lines per bucket × product into one PO line + one received line. ──
  type Group = {
    key: string;
    bucket: string;
    productId: string | null;
    supplierSku: string | null;
    name: string | null;
    nameEn: string | null;
    unit: string;
    poLineId: string;
    grLineId: string;
    qtyReceived: number;
    pricedQty: number;
    pricedP4: number; // Σ qty × price, in price units (1/100 agora) · qty — no agora rounding of the price
  };
  const groups = new Map<string, Group>();
  /** A note line's group key and its qty / price in the group's unit (kg↔g, l↔ml; else its own group). */
  const placeLine = (bucket: string, l: DeliveryNoteLineData) => {
    const key = productKey(l);
    const base = groups.get(`${bucket}|${key}`);
    const factor = !base ? 1 : convFactor(l.unit, base.unit);
    if (factor == null) {
      const k = `${key}|u:${l.unit}`;
      return { gk: `${bucket}|${k}`, key: k, qty: l.qtyReceived, p4: l.poPrice == null ? null : p4Of(l.poPrice) };
    }
    return {
      gk: `${bucket}|${key}`,
      key,
      qty: l.qtyReceived * factor,
      p4: l.poPrice == null ? null : p4Of(l.poPrice) / factor,
    };
  };
  for (const n of notes) {
    for (const l of n.lines) {
      const { gk, key, qty, p4 } = placeLine(bucketOfNoteLine(n, l), l);
      const g =
        groups.get(gk) ??
        ({
          key,
          bucket: bucketOfNoteLine(n, l),
          productId: l.productId,
          supplierSku: l.supplierSku,
          name: l.name,
          nameEn: l.nameEn,
          unit: l.unit,
          poLineId: l.poLineId ?? l.grLineId,
          grLineId: l.grLineId,
          qtyReceived: 0,
          pricedQty: 0,
          pricedP4: 0,
        } satisfies Group);
      g.qtyReceived += qty;
      if (p4 != null) {
        g.pricedQty += qty;
        g.pricedP4 += p4 * qty;
      }
      groups.set(gk, g);
    }
  }
  /** The received-qty-weighted PO price, at scale 4 (₪ with 4 decimals). */
  const priceOf = (pricedP4: number, pricedQty: number) => (pricedQty > 0 ? Math.round(pricedP4 / pricedQty) / 10_000 : null);

  // ── The invoice side, per bucket × product (normally one line each already). ──
  const lineGroups = new Map<string, InvoiceLineInput>();
  for (const il of args.base.invoiceLines) {
    const gk = `${bucketOfLine(il)}|${invKey(il)}`;
    const prev = lineGroups.get(gk);
    if (!prev) {
      lineGroups.set(gk, il);
      continue;
    }
    const qtyBilled = prev.qtyBilled + il.qtyBilled;
    const lineTotal = ils(ag(prev.lineTotal) + ag(il.lineTotal));
    lineGroups.set(gk, {
      ...prev,
      qtyBilled,
      lineTotal,
      unitPriceBilled: qtyBilled > 0 ? Math.round((lineTotal / qtyBilled) * 10_000) / 10_000 : prev.unitPriceBilled,
    });
  }

  // The engine pairs a PO line with the FIRST unmatched invoice line of its product,
  // so order both sides the same way: the paired bucket×product groups first (in
  // note order), then the PO lines with no billed line in their bucket, then the
  // invoice lines with no delivered line in theirs.
  const groupList = [...groups.entries()];
  const paired = groupList.filter(([gk]) => lineGroups.has(gk));
  const unpaired = groupList.filter(([gk]) => !lineGroups.has(gk));
  const orderedGroups = [...paired, ...unpaired].map(([, g]) => g);
  const pairedKeys = new Set(paired.map(([gk]) => gk));
  const orderedLines = [
    ...paired.map(([gk]) => lineGroups.get(gk)!),
    ...[...lineGroups.entries()].filter(([gk]) => !pairedKeys.has(gk)).map(([, l]) => l),
  ];

  const pairedLineOf = new Map(paired.map(([gk, g]) => [g, lineGroups.get(gk)!]));
  const poLineInputs: PoLineInput[] = orderedGroups.map((g) => ({
    id: g.poLineId,
    productId: g.productId,
    supplierSku: g.supplierSku,
    // The delivery notes are the reference for a ריכוז: what was delivered is what may be billed.
    qtyOrdered: g.qtyReceived,
    // The same unit spelled another way (יח׳ / יחידה) is the invoice line's unit for the engine.
    unit: (() => {
      const il = pairedLineOf.get(g);
      return il && unitKey(il.unit) === unitKey(g.unit) ? il.unit : g.unit;
    })(),
    unitPriceExpected: priceOf(g.pricedP4, g.pricedQty),
  }));
  const grLineInputs: GrLineInput[] = orderedGroups.map((g) => ({
    id: g.grLineId,
    poLineId: g.poLineId,
    productId: g.productId,
    qtyReceived: g.qtyReceived,
  }));

  // A line billing a not-yet-received note never pairs with a delivered PO line
  // (the engine pairs by product / SKU): it is shown as pending, not as "received 0".
  const pendingLineIds = new Set(
    [...lineGroups.entries()].filter(([gk]) => gk.startsWith(PENDING)).map(([, l]) => l.id),
  );
  // Nor does a line of a received note that is not this invoice's: a review item says it, no finding.
  const outsideLineIds = new Set([...lineGroups.entries()].filter(([gk]) => gk.startsWith(OUTSIDE)).map(([, l]) => l.id));
  const input: MatchInput = {
    ...args.base,
    invoiceLines: orderedLines.map((l) => (pendingLineIds.has(l.id) || outsideLineIds.has(l.id) ? { ...l, productId: null, supplierSku: null } : l)),
    poLines: poLineInputs,
    grLines: grLineInputs,
  };
  // One invoice for many deliveries: no single expected delivery date.
  delete (input as { expectedDeliveryDate?: Date }).expectedDeliveryDate;
  const result = runMatch(notes.length > 0 ? input : { ...input, poLines: [], grLines: [] });

  const noteOfPoLine = new Map(orderedGroups.filter((g) => g.bucket !== POOL).map((g) => [g.poLineId, g.bucket]));
  const noteOfInvoiceLine = new Map(
    [...lineGroups.entries()]
      .filter(([gk]) => !gk.startsWith(`${POOL}|`))
      .map(([gk, l]) => {
        const bucket = gk.slice(0, gk.indexOf('|'));
        return [l.id, bucket.startsWith(PENDING) || bucket.startsWith(OUTSIDE) ? bucket.slice(1) : bucket];
      }),
  );
  // A pooled product is billed as one month's total against many notes: compare
  // AMOUNTS (billed Σ line totals vs Σ received × PO price, in agorot) instead of the
  // engine's per-unit price check, whose 2% / ₪5 tolerance on a monthly AVERAGE
  // price would hide (or invent) a difference. Units billed beyond what was
  // received stay the engine's QTY_OVER (at the billed price) — not counted twice.
  // When the month's amounts say the product was NOT billed above what was delivered,
  // that decides: no QTY_OVER / price finding on it (32 @ ₪6.00 = 30 @ ₪6.40 = ₪192).
  // Only products the amount check could compare replace the engine's price finding.
  const pooled = paired.filter(([, g]) => g.bucket === POOL);
  const pooledPoLines = new Set<string>(); // compared: the amount check replaces the engine's PRICE_*
  const notAboveDelivered = new Set<string>(); // billed ≤ delivered: no QTY_OVER / PRICE_* at all
  const pooledFindings: Discrepancy[] = [];
  for (const [gk, g] of pooled) {
    const il = lineGroups.get(gk)!;
    const factor = convFactor(il.unit, g.unit);
    const avgP4 = g.pricedQty > 0 ? g.pricedP4 / g.pricedQty : null;
    if (factor == null || avgP4 == null) continue;
    const billedQty = il.qtyBilled * factor;
    const q = Math.min(billedQty, g.qtyReceived);
    if (q <= 0 || billedQty <= 0) continue;
    pooledPoLines.add(g.poLineId);
    if (g.pricedQty >= g.qtyReceived && ag(il.lineTotal) <= Math.round(g.pricedP4 / 100)) {
      notAboveDelivered.add(g.poLineId);
      continue;
    }
    const billedOnQAg = Math.round((ag(il.lineTotal) * q) / billedQty);
    const expectedAg = Math.round((q * avgP4) / 100);
    const deltaAg = billedOnQAg - expectedAg;
    if (deltaAg === 0) continue;
    pooledFindings.push({
      type: deltaAg > 0 ? 'PRICE_HIGHER' : 'PRICE_LOWER',
      severity: deltaAg > 0 ? 'warn' : 'info',
      productId: g.productId,
      poLineId: g.poLineId,
      grLineId: g.grLineId,
      invoiceLineId: il.id,
      expected: Math.round(avgP4) / 10_000,
      actual: Math.round((billedOnQAg / q) * 100) / 10_000,
      deltaAmount: ils(Math.abs(deltaAg)),
      toleranceUsed: 'pooled ריכוז: billed amount vs Σ received × PO price (agorot)',
    } as Discrepancy);
  }
  // Billed twice: a note this invoice bills that another invoice already bills —
  // the whole amount billed for it here is the difference (before VAT), on that
  // note, naming the other invoice; the note's own line findings are folded into it.
  const twiceNotes = new Map(notes.filter((n) => n.number && n.alreadyBilledOn).map((n) => [n.number!, n]));
  type TwiceFinding = Discrepancy & { alreadyBilledOn: OtherInvoice; noteNumber: string };
  // §9 (owner 1.11): billed twice is a T2 REVIEW item ("אפשר שחויב פעמיים · ₪X"),
  // never a leak finding or a claim — it enters the leak only via a human engine PR.
  const twiceFindings: TwiceFinding[] = [];
  for (const [number, n] of twiceNotes) {
    const itemizedAg = [...lineGroups.entries()]
      .filter(([gk]) => gk.startsWith(`${number}|`))
      .reduce((sum, [, l]) => sum + ag(l.lineTotal), 0);
    // Only a note this invoice's own lines bill is billed twice (never its PO value).
    const billedAg = itemizedAg;
    if (billedAg <= 0) continue;
    twiceFindings.push({
      type: 'QTY_OVER',
      severity: 'block',
      productId: null,
      poLineId: null,
      grLineId: null,
      invoiceLineId: null,
      expected: 0,
      actual: ils(billedAg),
      deltaAmount: ils(billedAg),
      toleranceUsed: 'ריכוז: a delivery note already billed on another invoice',
      alreadyBilledOn: n.alreadyBilledOn!,
      noteNumber: number,
    } as TwiceFinding);
  }
  const noteOf = (d: Discrepancy) =>
    (d.poLineId ? noteOfPoLine.get(d.poLineId) : undefined) ?? (d.invoiceLineId ? noteOfInvoiceLine.get(d.invoiceLineId) : undefined);
  const engineFindings = result.discrepancies.filter(
    (d) =>
      !(d.invoiceLineId && outsideLineIds.has(d.invoiceLineId)) &&
      !((d.type === 'PRICE_HIGHER' || d.type === 'PRICE_LOWER') && d.poLineId && pooledPoLines.has(d.poLineId)) &&
      !(d.type === 'QTY_OVER' && d.poLineId && notAboveDelivered.has(d.poLineId)) &&
      !twiceNotes.has(noteOf(d) ?? ''),
  );
  const lineById = new Map([...lineGroups.values()].map((l) => [l.id, l]));
  const nameOf = (productId: string | null) => {
    if (!productId) return null;
    const g = [...groups.values()].find((x) => x.productId === productId);
    return g ? { name: g.name, nameEn: g.nameEn } : (args.productNames?.get(productId) ?? null);
  };
  // A held duplicate (DUPLICATE_INVOICE) already claims the whole invoice: its notes
  // are not ALSO billed twice, line by line — one problem, one amount.
  const heldDuplicate = engineFindings.some((d) => d.type === 'DUPLICATE_INVOICE' && countsAsLeak(d));
  const isPending = (d: Discrepancy) => !!d.invoiceLineId && pendingLineIds.has(d.invoiceLineId);
  const isMissing = (d: Discrepancy) => !!d.invoiceLineId && missingNumbers.has(noteOfInvoiceLine.get(d.invoiceLineId) ?? '');
  const findings: ProposalFinding[] = [...engineFindings, ...pooledFindings].map((d) => {
    const pending = isPending(d);
    const missing = pending && isMissing(d);
    // The engine saw a pending line without its product (so it could not pair it); restore it.
    const productId = d.productId ?? (pending ? (lineById.get(d.invoiceLineId!)?.productId ?? null) : null);
    const deliveryNoteNumber = (d as Partial<TwiceFinding>).noteNumber ?? noteOf(d) ?? null;
    return {
    // A held duplicate: the DUPLICATE line alone stands — the rest of the invoice is inside it.
    basis: vatBasisOf(d.type),
    productName: nameOf(productId)?.name ?? null,
    productNameEn: nameOf(productId)?.nameEn ?? null,
    unit: (d.invoiceLineId ? lineById.get(d.invoiceLineId)?.unit : undefined) ?? null,
    qty: (d.invoiceLineId ? lineById.get(d.invoiceLineId)?.qtyBilled : undefined) ?? null,
    type: d.type,
    severity: d.severity,
    productId,
    deliveryNoteNumber,
    alreadyBilledOn: (d as Partial<TwiceFinding>).alreadyBilledOn ?? null,
    expected: d.expected,
    actual: d.actual,
    deltaAmount: d.deltaAmount,
    // Not received yet is pending (T4), never a leak or a claim.
    countsAsLeak: !pending && countsAsLeak(d) && (!heldDuplicate || d.type === 'DUPLICATE_INVOICE'),
    key: [d.type, deliveryNoteNumber ?? POOL, productId ?? '', d.poLineId ?? '', d.invoiceLineId ?? ''].join('|'),
    ...(missing ? { noteNotInSystem: true } : pending ? { notReceivedYet: true } : {}),
    };
  });

  // ── Per product (over all buckets): received vs billed, PO vs billed price, Δ₪. ──
  type Agg = { productId: string | null; name: string | null; nameEn: string | null; unit: string; qty: number; pricedQty: number; pricedP4: number };
  const received = new Map<string, Agg>();
  for (const g of groups.values()) {
    const a = received.get(g.key);
    // Buckets of one product share its first unit (kg↔g, l↔ml convert; others are their own key).
    const f = a ? (convFactor(g.unit, a.unit) ?? 1) : 1;
    const agg = a ?? { productId: g.productId, name: g.name, nameEn: g.nameEn, unit: g.unit, qty: 0, pricedQty: 0, pricedP4: 0 };
    agg.qty += g.qtyReceived * f;
    agg.pricedQty += g.pricedQty * f;
    agg.pricedP4 += g.pricedP4;
    received.set(g.key, agg);
  }
  const billed = new Map<string, { qty: number; totalAg: number; productId: string | null; unit: string }>();
  for (const [gk, il] of lineGroups) {
    if (gk.startsWith(OUTSIDE)) continue; // received, on a note that is not compared here
    const key = gk.slice(gk.indexOf('|') + 1);
    const unit = received.get(key)?.unit ?? il.unit;
    const f = convFactor(il.unit, unit) ?? 1;
    const b = billed.get(key) ?? { qty: 0, totalAg: 0, productId: il.productId, unit };
    b.qty += il.qtyBilled * f;
    b.totalAg += ag(il.lineTotal);
    billed.set(key, b);
  }
  const leakByProduct = new Map<string, number>();
  const leakByNote = new Map<string, number>();
  for (const f of findings) {
    if (!f.countsAsLeak) continue;
    const a = ag(Math.abs(f.deltaAmount));
    if (f.productId) leakByProduct.set(f.productId, (leakByProduct.get(f.productId) ?? 0) + a);
    if (f.deliveryNoteNumber) leakByNote.set(f.deliveryNoteNumber, (leakByNote.get(f.deliveryNoteNumber) ?? 0) + a);
  }
  const keys = new Set([...received.keys(), ...billed.keys()]);
  const productRows: ProposalProduct[] = [...keys].map((key) => {
    const g = received.get(key);
    const b = billed.get(key);
    const productId = g?.productId ?? b?.productId ?? null;
    const names = productId ? args.productNames?.get(productId) : undefined;
    const deltaAg = productId ? (leakByProduct.get(productId) ?? 0) : 0;
    const status: ProposalProductStatus = !b
      ? 'not_billed'
      : !g
        ? 'not_received'
        : deltaAg > 0
          ? 'difference'
          : 'ok';
    return {
      key,
      productId,
      name: g?.name ?? names?.name ?? null,
      nameEn: g?.nameEn ?? names?.nameEn ?? null,
      unit: g?.unit ?? b?.unit ?? '',
      qtyReceived: g?.qty ?? 0,
      qtyBilled: b?.qty ?? 0,
      poPrice: g ? priceOf(g.pricedP4, g.pricedQty) : null,
      // Scale 4, like the PO price: ₪238.50 / 100 = ₪2.385 (not ₪2.39).
      billedPrice: b && b.qty > 0 ? Math.round((b.totalAg * 100) / b.qty) / 10_000 : null,
      deltaIls: ils(deltaAg),
      status,
    };
  });
  const order: Record<ProposalProductStatus, number> = { difference: 0, not_received: 1, not_billed: 2, ok: 3 };
  productRows.sort((a, b) => order[a.status] - order[b.status] || b.deltaIls - a.deltaIls || (a.name ?? '').localeCompare(b.name ?? ''));

  // ── Per delivery note: an itemized note is covered by its own lines; the pool's
  //    billed qty is allocated over the pooled notes, oldest first. ──
  // Billed qty left per bucket × product, in the invoice line's own unit.
  const left = new Map([...lineGroups].map(([gk, l]) => [gk, l.qtyBilled]));
  const deliveryNotes: ProposalDeliveryNote[] = notes.map((n) => {
    let need = 0;
    let got = 0;
    let valueAg = 0;
    let itemizedNote = false;
    for (const l of n.lines) {
      const bucket = bucketOfNoteLine(n, l);
      if (bucket !== POOL) itemizedNote = true;
      const gk = `${bucket}|${productKey(l)}`;
      const il = lineGroups.get(gk);
      // Billed units → this note line's unit (kg↔g, l↔ml); unconvertible units never cover it.
      const f = !il ? 0 : (convFactor(il.unit, l.unit) ?? 0);
      const avail = (left.get(gk) ?? 0) * f;
      const take = Math.min(avail, l.qtyReceived);
      if (f > 0) left.set(gk, (left.get(gk) ?? 0) - take / f);
      need += l.qtyReceived;
      got += take;
      if (l.poPrice != null) valueAg += Math.round((p4Of(l.poPrice) * l.qtyReceived) / 100);
    }
    const status: DeliveryNoteStatus = need <= 0 || got >= need - 1e-9 ? 'covered' : got > 0 ? 'partly' : 'not_billed';
    return {
      grId: n.grId,
      poId: n.poId,
      number: n.number,
      poRef: n.poRef,
      receivedAt: n.receivedAt.toISOString(),
      receivedValueIls: ils(valueAg),
      deltaIls: ils((itemizedNote || n.alreadyBilledOn) && n.number ? (leakByNote.get(n.number) ?? 0) : 0),
      status,
      alreadyBilledOn: n.alreadyBilledOn ?? null,
    };
  });

  const deliveryNotesAg = deliveryNotes.reduce((s, n) => s + ag(n.receivedValueIls), 0);
  const subtotalAg = ag(args.base.invoice.totalExclVat);
  const pendingAg = new Map<string, number>();
  for (const [gk, l] of lineGroups) {
    if (!gk.startsWith(PENDING)) continue;
    const n = gk.slice(PENDING.length, gk.indexOf('|'));
    pendingAg.set(n, (pendingAg.get(n) ?? 0) + ag(l.lineTotal));
  }
  const outsideAg = new Map<string, number>();
  for (const [gk, l] of lineGroups) {
    if (!gk.startsWith(OUTSIDE)) continue;
    const n = gk.slice(OUTSIDE.length, gk.indexOf('|'));
    outsideAg.set(n, (outsideAg.get(n) ?? 0) + ag(l.lineTotal));
  }
  const notComparedAg = [...pendingAg.values(), ...outsideAg.values()].reduce((a, b) => a + b, 0);

  // ── §9 review items. ──
  const valueOfNote = new Map(deliveryNotes.filter((n) => n.number).map((n) => [n.number!, n.receivedValueIls]));
  const reviewItems: ConsolidatedReviewItem[] = [
    ...[...missingNumbers].sort().map((number) => ({
      flag: 'note_not_in_system' as const,
      tier: 'warn' as const,
      noteNumber: number,
      amountIls: pendingAg.has(number) ? ils(pendingAg.get(number)!) : null,
      otherInvoice: null,
      blocksMatched: true,
    })),
    // A line of goods on such a note is below, with its sum.
    ...(args.otherMonthNotes ?? []).filter((o) => !outsideAg.has(o.number)).map((o) => ({
      flag: 'note_other_month' as const,
      tier: o.daysOutside <= 1 ? ('T4' as const) : ('warn' as const),
      noteNumber: o.number,
      amountIls: valueOfNote.get(o.number) ?? null,
      otherInvoice: null,
      receivedOn: o.receivedOn,
      daysOutside: o.daysOutside,
      blocksMatched: false,
    })),
    ...(heldDuplicate ? [] : twiceFindings).map((t) => ({
      flag: 'note_billed_twice' as const,
      tier: 'T2' as const,
      noteNumber: t.noteNumber,
      amountIls: t.deltaAmount,
      otherInvoice: t.alreadyBilledOn,
      blocksMatched: true,
    })),
    ...(args.monthTotalOverlaps ?? [])
      .filter((m) => m.amountIls > 0)
      .map((m) => ({
        flag: 'note_billed_twice' as const,
        tier: 'T2' as const,
        noteNumber: null,
        amountIls: m.amountIls,
        otherInvoice: m.otherInvoice,
        blocksMatched: true,
      })),
    ...[...outsideAg].map(([number, a]) => {
      const o = args.outsideNotes!.get(number)!;
      return {
        flag: o.why === 'billedTwice' ? ('note_billed_twice' as const) : ('note_other_month' as const),
        tier: o.why === 'billedTwice' ? ('T2' as const) : ('warn' as const),
        noteNumber: number,
        amountIls: ils(a),
        otherInvoice: o.otherInvoice,
        ...(o.why === 'otherMonth' ? { receivedOn: o.receivedOn } : {}),
        blocksMatched: true,
      };
    }),
  ];
  const blocked = reviewItems.some((r) => r.blocksMatched);
  const pendingNotes = [...pendingAg].filter(([number]) => !missingNumbers.has(number)).map(([number, a]) => ({ number, billedIls: ils(a) }));
  const claim = claimSplit(findings, args.base.invoice.totalInclVat);
  const leakAg = ag(claim.totalIls);

  return {
    invoiceId: args.invoiceId,
    supplierId: args.supplierId,
    invoiceStatus: args.invoiceStatus ?? 'parsed',
    periodStart: args.periodStart.toISOString(),
    periodEnd: args.periodEnd.toISOString(),
    deliveryNotes,
    products: productRows,
    findings,
    claim: { exclIls: claim.exclIls, inclIls: claim.inclIls },
    pendingNotes,
    reviewItems,
    totals: {
      deliveryNotesIls: ils(deliveryNotesAg),
      invoiceSubtotalIls: ils(subtotalAg),
      differenceIls: ils(subtotalAg - deliveryNotesAg),
      leakIls: ils(leakAg),
      invoiceTotalInclVat: args.base.invoice.totalInclVat,
    },
    // Never "matched" while the invoice bills more than the notes are worth at PO prices.
    // What a not-yet-received note bills is pending, not "billed above the notes".
    // A note still being counted keeps it neutral "pending" (Q6), never "matched".
    status:
      notes.length === 0 && pendingNotes.length === 0
        ? 'no_delivery_notes'
        : leakAg > 0 || blocked || subtotalAg - notComparedAg > deliveryNotesAg
          ? 'differences'
          : pendingNotes.length > 0
            ? 'pending'
            : 'matched',
  };
}

/** The local calendar month of `at` in `tz`, widened by CONSOLIDATED_EDGE_DAYS on both sides: [start, end). */
export function consolidatedPeriod(at: Date, tz: string = DEFAULT_TZ): { start: Date; end: Date; monthStart: Date; monthEnd: Date } {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: 'numeric', day: 'numeric' }).formatToParts(at);
  const y = Number(parts.find((p) => p.type === 'year')!.value);
  const m = Number(parts.find((p) => p.type === 'month')!.value);
  const d = Number(parts.find((p) => p.type === 'day')!.value);
  const daysInMonth = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const monthStart = startOfDayInTz(addCalendarDaysInTz(at, -(d - 1), tz), tz);
  const monthEnd = startOfDayInTz(addCalendarDaysInTz(monthStart, daysInMonth, tz), tz);
  return {
    monthStart,
    monthEnd,
    start: startOfDayInTz(addCalendarDaysInTz(monthStart, -CONSOLIDATED_EDGE_DAYS, tz), tz),
    end: startOfDayInTz(addCalendarDaysInTz(monthEnd, CONSOLIDATED_EDGE_DAYS, tz), tz),
  };
}

/** What a consolidated invoice's parsed payload (`ocr_payload.raw`, kind 'consolidated') says. */
export interface ConsolidatedRaw {
  periodStart: string | null;
  periodEnd: string | null;
  /** The delivery-note numbers the invoice lists. */
  deliveryNoteNumbers: string[];
}

const LOCAL_DATE = /^\d{4}-\d{2}-\d{2}$/;

/** Pure: the consolidated part of an invoice's OCR payload, or null when it isn't one. */
export function readConsolidatedRaw(payload: unknown): ConsolidatedRaw | null {
  const raw = (payload as { raw?: unknown } | null | undefined)?.raw as Record<string, unknown> | undefined;
  if (!raw || typeof raw !== 'object' || raw.kind !== 'consolidated') return null;
  const date = (v: unknown) => (typeof v === 'string' && LOCAL_DATE.test(v) ? v : null);
  const notes = Array.isArray(raw.deliveryNotes) ? raw.deliveryNotes : [];
  return {
    periodStart: date(raw.periodStart),
    periodEnd: date(raw.periodEnd),
    deliveryNoteNumbers: [
      ...new Set(
        notes
          .map((n) => (n as { number?: unknown } | null)?.number)
          .map((v) => (typeof v === 'number' ? String(v) : typeof v === 'string' ? v.trim() : ''))
          .filter((v) => /^\d+$/.test(v))
          // One normalisation with the receipts' numbers (receiptTruth): 007702 = 7702.
          .map((v) => normalizeDeliveryNoteNumber(v))
          .filter((v): v is string => !!v),
      ),
    ],
  };
}

/** Every note number a payload lists, one that is not digits only ("A-77") too: a check says it, a comparison skips it. */
export function listedNumbersIn(payload: unknown): string[] {
  const notes = (payload as { raw?: { deliveryNotes?: unknown } | null } | null | undefined)?.raw?.deliveryNotes;
  const texts = (Array.isArray(notes) ? notes : []).map((n) => String((n as { number?: unknown } | null)?.number ?? '').trim());
  return [...new Set(texts.filter(Boolean).map((v) => normalizeDeliveryNoteNumber(v) ?? v))];
}

/** A local calendar date 'YYYY-MM-DD' → the start of that day in `tz`. */
const localDayStart = (d: string, tz: string) => startOfDayInTz(new Date(`${d}T12:00:00Z`), tz);

/**
 * The period a consolidated invoice bills: the payload's own [periodStart,
 * periodEnd] (local days, end inclusive) when it states one, else the invoice
 * date's local month ± CONSOLIDATED_EDGE_DAYS. Returned as [start, end).
 */
export function periodOfInvoice(at: Date, raw: ConsolidatedRaw | null, tz: string = DEFAULT_TZ): { start: Date; end: Date } {
  if (raw?.periodStart && raw.periodEnd && raw.periodStart <= raw.periodEnd) {
    return {
      start: localDayStart(raw.periodStart, tz),
      end: startOfDayInTz(addCalendarDaysInTz(localDayStart(raw.periodEnd, tz), 1, tz), tz),
    };
  }
  const p = consolidatedPeriod(at, tz);
  return { start: p.start, end: p.end };
}

/** An invoice dated in its month's first days may bill the month before. */
export const EARLY_MONTH_DAYS = 5;
/** Slack around a stated period when looking a listed note number up. */
export const LISTED_NOTE_SLACK_DAYS = 7;

/**
 * Pure: the periods a consolidated invoice may bill. Its stated period when it has
 * one; else its month ± CONSOLIDATED_EDGE_DAYS — and, when it is dated in the
 * month's first EARLY_MONTH_DAYS days (the 1st-of-the-month ריכוז for last month),
 * the previous month too. The caller keeps the better fit.
 */
export function candidatePeriods(at: Date, raw: ConsolidatedRaw | null, tz: string = DEFAULT_TZ): Array<{ start: Date; end: Date }> {
  const own = periodOfInvoice(at, raw, tz);
  if (raw?.periodStart && raw.periodEnd) return [own];
  const day = Number(new Intl.DateTimeFormat('en-CA', { timeZone: tz, day: 'numeric' }).format(at));
  if (day > EARLY_MONTH_DAYS) return [own];
  const prev = consolidatedPeriod(addCalendarDaysInTz(at, -day, tz), tz);
  return [own, { start: prev.start, end: prev.end }];
}

/** An invoice with no stated period, dated on one of its month's first days, bills the month before. */
export const BILLS_LAST_MONTH_DAYS = 10;
/**
 * The one month an invoice bills, for the question "is there another month invoice of this time?": its
 * stated period; else the month before when it is dated on days 1–10; else its own month.
 */
export function monthOfInvoice(at: Date, raw: ConsolidatedRaw | null, tz: string = DEFAULT_TZ): { start: Date; end: Date } {
  if (statesPeriod(raw)) return periodOfInvoice(at, raw, tz);
  const own = consolidatedPeriod(at, tz);
  const day = Number(localDateKey(at, tz).slice(8));
  const m = day > BILLS_LAST_MONTH_DAYS ? own : consolidatedPeriod(addCalendarDaysInTz(own.monthStart, -1, tz), tz);
  return { start: m.monthStart, end: m.monthEnd };
}
const statesPeriod = (raw: ConsolidatedRaw | null): raw is ConsolidatedRaw & { periodStart: string; periodEnd: string } =>
  !!raw?.periodStart && !!raw.periodEnd && raw.periodStart <= raw.periodEnd;

/** `periodOfInvoice` and `monthOfInvoice` for many invoices: the time-zone work is done once per month they come to. */
export function billingCalendar(tz: string) {
  const days = new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' });
  const once = (work: typeof periodOfInvoice) => {
    const known = new Map<string, { start: Date; end: Date }>();
    return (at: Date, raw: ConsolidatedRaw | null) => {
      const day = days.format(at);
      const key = statesPeriod(raw) ? `${raw.periodStart}|${raw.periodEnd}` : `${day.slice(0, 7)}|${Number(day.slice(8)) > BILLS_LAST_MONTH_DAYS}`;
      const period = known.get(key) ?? work(at, raw, tz);
      known.set(key, period);
      return period;
    };
  };
  return { periodOf: once(periodOfInvoice), monthOf: once(monthOfInvoice) };
}

/**
 * Pure: the proposal that fits its invoice better — the window that leaves no
 * delivered note unbilled, then the one covering the most notes; a tie keeps the
 * first (its own month). (Not the smallest |invoice − notes|: a weekly ריכוז dated
 * the 5th would pick last month's notes for the closer total.)
 */
export function betterFit(a: ConsolidatedProposal, b: ConsolidatedProposal): ConsolidatedProposal {
  // A window the invoice bills MORE than it delivered (units billed but not received
  // there) is never the better fit; then no unbilled note; then the most covered.
  const over = (p: ConsolidatedProposal) =>
    p.findings.some((f) => (f.type === 'QTY_OVER' || f.type === 'UNORDERED_ITEM') && f.deltaAmount > 0);
  const score = (p: ConsolidatedProposal) => {
    const covered = p.deliveryNotes.filter((n) => n.status === 'covered').length;
    const leftovers = p.deliveryNotes.length - covered;
    return [p.deliveryNotes.length > 0 && !over(p) ? 1 : 0, p.deliveryNotes.length > 0 && leftovers === 0 ? 1 : 0, covered] as const;
  };
  const sa = score(a);
  const sb = score(b);
  for (let i = 0; i < sa.length; i++) if (sb[i] !== sa[i]) return sb[i]! > sa[i]! ? b : a;
  return a;
}

/** The delivery-note number on a goods receipt (`ת.מ. <n>` in its notes), normalised (receiptTruth). */
const noteNumberSql = sql<string | null>`${deliveryNoteNumberSql(goodsReceipts.notes)}`;

// The correlated subqueries below spell their outer columns out ("goods_receipts"."id",
// "invoices"."id"): a bare `${table.col}` in a one-table SELECT field renders
// unqualified, and inside a subquery it would bind to the inner table.

/**
 * "Covered by another invoice": a match run of a different invoice used THIS receipt
 * (gr_id) — unless both name their products and none overlaps (an unrelated
 * invoice paired to the PO by discovery does not bill this note). Unmapped lines
 * can't tell, so they still count.
 */
const coveredByOther = (restaurantId: string, invoiceId: string | null) => sql`EXISTS (
  SELECT 1 FROM match_runs mr
  WHERE mr.restaurant_id = ${restaurantId}
    ${invoiceId ? sql`AND mr.invoice_id <> ${invoiceId}` : sql``}
    AND mr.gr_id = "goods_receipts"."id"
    -- …unless both sides name their products and none overlaps: an unrelated
    -- invoice paired to the note's PO by discovery bills something else.
    AND NOT (
      EXISTS (SELECT 1 FROM invoice_lines il WHERE il.invoice_id = mr.invoice_id AND il.product_id IS NOT NULL)
      AND EXISTS (
        SELECT 1 FROM gr_lines gl LEFT JOIN po_lines pl ON pl.id = gl.po_line_id
        WHERE gl.gr_id = "goods_receipts"."id" AND COALESCE(gl.product_id, pl.product_id) IS NOT NULL
      )
      AND NOT EXISTS (
        SELECT 1 FROM invoice_lines il
        JOIN gr_lines gl ON gl.gr_id = "goods_receipts"."id"
        LEFT JOIN po_lines pl ON pl.id = gl.po_line_id
        WHERE il.invoice_id = mr.invoice_id AND il.product_id = COALESCE(gl.product_id, pl.product_id)
      )
    )
)`;

type LoadedNote = DeliveryNoteData & { coveredByInvoiceId: string | null };

/**
 * Load a supplier's delivery notes with their lines (PO price, names) received in
 * [from, to) — with `numbers`, only those carrying one of these delivery-note
 * numbers, or with one of these ids (a supplier's numbering wraps over years: the window keeps it local).
 */
export async function loadDeliveryNotes(
  db: Database,
  restaurantId: string,
  supplierId: string,
  scope: { from: Date; to: Date; numbers?: string[]; grIds?: string[] },
  opts: { excludeCoveredExcept?: string | null; onlyUncovered?: boolean } = {},
): Promise<LoadedNote[]> {
  if (scope.numbers && scope.numbers.length + (scope.grIds?.length ?? 0) === 0) return [];
  const grs = await db
    .select({
      id: goodsReceipts.id,
      poId: goodsReceipts.poId,
      number: noteNumberSql,
      receivedAt: goodsReceipts.receivedAt,
      sourceRef: purchaseOrders.sourceRef,
      customerRef: purchaseOrders.customerRef,
      coveredBy: sql<string | null>`(
        SELECT mr.invoice_id FROM match_runs mr
        WHERE mr.restaurant_id = ${restaurantId}
          ${opts.excludeCoveredExcept ? sql`AND mr.invoice_id <> ${opts.excludeCoveredExcept}` : sql``}
          AND mr.gr_id = "goods_receipts"."id"
          AND NOT (
            EXISTS (SELECT 1 FROM invoice_lines il WHERE il.invoice_id = mr.invoice_id AND il.product_id IS NOT NULL)
            AND EXISTS (
              SELECT 1 FROM gr_lines gl LEFT JOIN po_lines pl ON pl.id = gl.po_line_id
              WHERE gl.gr_id = "goods_receipts"."id" AND COALESCE(gl.product_id, pl.product_id) IS NOT NULL
            )
            AND NOT EXISTS (
              SELECT 1 FROM invoice_lines il
              JOIN gr_lines gl ON gl.gr_id = "goods_receipts"."id"
              LEFT JOIN po_lines pl ON pl.id = gl.po_line_id
              WHERE il.invoice_id = mr.invoice_id AND il.product_id = COALESCE(gl.product_id, pl.product_id)
            )
          )
        ORDER BY mr.run_at DESC LIMIT 1
      )`,
    })
    .from(goodsReceipts)
    .innerJoin(
      purchaseOrders,
      and(eq(purchaseOrders.id, goodsReceipts.poId), eq(purchaseOrders.restaurantId, restaurantId)),
    )
    .where(
      and(
        eq(goodsReceipts.restaurantId, restaurantId),
        eq(purchaseOrders.supplierId, supplierId),
        ...(scope.numbers ? [or(inArray(noteNumberSql, scope.numbers), ...(scope.grIds?.length ? [inArray(goodsReceipts.id, scope.grIds)] : []))] : []),
        sql`${goodsReceipts.receivedAt} >= ${scope.from.toISOString()}::timestamptz`,
        sql`${goodsReceipts.receivedAt} < ${scope.to.toISOString()}::timestamptz`,
        // Receipt truth: only CLOSED receipts are delivery notes (a pending one is a
        // receiver still counting — its note is "not received yet", never "received 0").
        closedReceiptSql(),
        ...(opts.onlyUncovered ? [sql`NOT ${coveredByOther(restaurantId, opts.excludeCoveredExcept ?? null)}`] : []),
      ),
    )
    .orderBy(asc(goodsReceipts.receivedAt));
  if (grs.length === 0) return [];

  const lines = await db
    .select({
      grId: grLines.grId,
      grLineId: grLines.id,
      poLineId: grLines.poLineId,
      productId: sql<string | null>`COALESCE(${grLines.productId}, ${poLines.productId})`,
      supplierSku: poLines.supplierSku,
      unit: poLines.unit,
      qtyOrdered: poLines.qtyOrdered,
      qtyReceived: grLines.qtyReceived,
      poPrice: poLines.unitPriceExpected,
      name: products.canonicalName,
      nameEn: products.nameEn,
      rawDescription: poLines.rawDescription,
      rawDescriptionEn: poLines.rawDescriptionEn,
    })
    .from(grLines)
    .leftJoin(poLines, eq(poLines.id, grLines.poLineId))
    .leftJoin(
      products,
      and(
        eq(products.id, sql`COALESCE(${grLines.productId}, ${poLines.productId})`),
        eq(products.restaurantId, restaurantId),
      ),
    )
    .where(
      and(
        inArray(
          grLines.grId,
          grs.map((g) => g.id),
        ),
        // …and only their COUNTED lines: an untouched 0/0 line is unknown, not 0.
        countedLineSql(),
      ),
    );
  const cameAt = new Map(grs.map((g) => [g.id, g.receivedAt]));
  const prices = await contractPricesByDelivery(
    db,
    restaurantId,
    supplierId,
    lines.map((l) => ({ productId: l.productId, unit: l.unit ?? '', price: l.poPrice == null ? null : Number(l.poPrice), receivedAt: cameAt.get(l.grId)! })),
  );
  const byGr = new Map<string, DeliveryNoteLineData[]>();
  for (const [i, l] of lines.entries()) {
    const list = byGr.get(l.grId) ?? [];
    const own = l.poPrice == null ? null : Number(l.poPrice);
    list.push({
      grLineId: l.grLineId,
      poLineId: l.poLineId,
      productId: l.productId,
      supplierSku: l.supplierSku ?? null,
      name: l.name ?? l.rawDescription ?? null,
      nameEn: l.nameEn ?? l.rawDescriptionEn ?? null,
      unit: l.unit ?? '',
      qtyOrdered: l.qtyOrdered == null ? 0 : Number(l.qtyOrdered),
      qtyReceived: Number(l.qtyReceived),
      poPrice: prices[i]!,
      ...(prices[i] !== own ? { orderPrice: own } : {}),
    });
    byGr.set(l.grId, list);
  }
  return grs.map((g) => ({
    grId: g.id,
    poId: g.poId,
    number: g.number ?? null,
    poRef: g.sourceRef ?? g.customerRef ?? null,
    receivedAt: g.receivedAt,
    lines: byGr.get(g.id) ?? [],
    coveredByInvoiceId: g.coveredBy ?? null,
  }));
}

/**
 * Every goods receipt of the supplier in [from, to) that carries one of these
 * delivery-note numbers, with its status and date — the facts §9 and the pending
 * rule read: no receipt at all (note_not_in_system), only open ones (not received
 * yet), or a closed one (cross-matched; note_other_month when outside the period).
 */
async function noteReceipts(
  db: Database,
  restaurantId: string,
  supplierId: string,
  numbers: string[],
  scope: { from: Date; to: Date },
): Promise<Array<{ number: string; closed: boolean; status: string; receivedAt: Date }>> {
  if (numbers.length === 0) return [];
  const rows = await db
    .select({ number: noteNumberSql, closed: closedReceiptSql(), status: goodsReceipts.status, receivedAt: goodsReceipts.receivedAt })
    .from(goodsReceipts)
    .innerJoin(
      purchaseOrders,
      and(eq(purchaseOrders.id, goodsReceipts.poId), eq(purchaseOrders.restaurantId, restaurantId)),
    )
    .where(
      and(
        eq(goodsReceipts.restaurantId, restaurantId),
        eq(purchaseOrders.supplierId, supplierId),
        inArray(noteNumberSql, numbers),
        sql`${goodsReceipts.receivedAt} >= ${scope.from.toISOString()}::timestamptz`,
        sql`${goodsReceipts.receivedAt} < ${scope.to.toISOString()}::timestamptz`,
      ),
    );
  return rows
    .filter((r): r is typeof r & { number: string } => !!r.number)
    .map((r) => ({ number: r.number, closed: !!r.closed, status: r.status, receivedAt: r.receivedAt }));
}

/** Whole days between two local dates 'YYYY-MM-DD' (b − a). */
const dayDiff = (a: string, b: string) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000);

/** A held duplicate, superseded or credited invoice asks for no money. */
export const isVoid = (raw: { duplicateOf?: unknown; supersededBy?: unknown; credited?: unknown }) => !!raw.duplicateOf || !!raw.supersededBy || !!raw.credited;

/** What of a payload is read of the supplier's other invoices, without the whole text of the scan. */
export const INVOICE_PAYLOAD = sql<{ raw: Record<string, unknown>; chargeLineIds?: unknown } | null>`jsonb_build_object(
  'chargeLineIds', ${invoices.ocrPayload} -> 'chargeLineIds',
  'raw', (SELECT jsonb_object_agg(k, p.raw -> k)
            FROM (SELECT ${invoices.ocrPayload} -> 'raw' AS raw OFFSET 0) p, unnest(ARRAY['kind','periodStart','periodEnd','deliveryNotes','duplicateOf','supersededBy','credited','paidWith','scanGrId','heldForReceipts']) k))`;
/** Invoices dated (or, with no date, read in) further than this from what an invoice bills say nothing about it. */
const OTHER_INVOICE_DAYS = 100;
export function datedAround(periods: ReadonlyArray<{ start: Date; end: Date }>) {
  const day = 86_400_000;
  const from = new Date(Math.min(...periods.map((p) => p.start.getTime())) - OTHER_INVOICE_DAYS * day).toISOString();
  const to = new Date(Math.max(...periods.map((p) => p.end.getTime())) + OTHER_INVOICE_DAYS * day).toISOString();
  return sql`COALESCE(${invoices.invoiceDate}, ${invoices.createdAt}) BETWEEN ${from}::timestamptz AND ${to}::timestamptz`;
}

/** The consolidated invoices of a supplier (payload kind 'consolidated'), with what they list. `near`: this invoice, and those dated around these periods. */
async function consolidatedInvoicesOf(
  db: Database,
  restaurantId: string,
  supplierId: string,
  tz: string,
  near?: { invoiceId: string; periods: ReadonlyArray<{ start: Date; end: Date }> },
) {
  const rows = await db
    .select({
      id: invoices.id,
      number: invoices.invoiceNumber,
      status: invoices.status,
      invoiceDate: invoices.invoiceDate,
      createdAt: invoices.createdAt,
      payload: INVOICE_PAYLOAD,
    })
    .from(invoices)
    .where(
      and(
        eq(invoices.restaurantId, restaurantId),
        eq(invoices.supplierId, supplierId),
        sql`${invoices.ocrPayload} -> 'raw' ->> 'kind' = 'consolidated'`,
        ...(near ? [or(eq(invoices.id, near.invoiceId), datedAround(near.periods))] : []),
      ),
    )
    .orderBy(asc(invoices.createdAt));
  const { periodOf } = billingCalendar(tz);
  return rows.map((r) => {
    const raw = readConsolidatedRaw(r.payload)!;
    const flags = (r.payload?.raw ?? {}) as { duplicateOf?: unknown; supersededBy?: unknown; credited?: unknown };
    return {
      id: r.id,
      number: r.number,
      status: r.status,
      createdAt: r.createdAt,
      raw,
      period: periodOf(r.invoiceDate ?? r.createdAt, raw),
      // A disputed, held-duplicate, superseded or credited ריכוז bills nothing: it
      // never makes another invoice's note "billed twice" nor hides a note.
      active: r.status !== 'disputed' && !isVoid(flags),
      void: isVoid(flags),
    };
  });
}

/** A delivery-note number matches another invoice's only within this many days (numbering wraps). */
export const NUMBER_MATCH_DAYS = 30;
/** Pure: do two periods lie within NUMBER_MATCH_DAYS of each other? */
export function periodsNear(a: { start: Date; end: Date }, b: { start: Date; end: Date }, days = NUMBER_MATCH_DAYS): boolean {
  const slack = days * 86_400_000;
  return a.start.getTime() - slack < b.end.getTime() && b.start.getTime() - slack < a.end.getTime();
}

async function invoiceNumbersOf(db: Database, restaurantId: string, ids: ReadonlyArray<string | null | undefined>) {
  const wanted = [...new Set(ids.filter((x): x is string => !!x))];
  if (wanted.length === 0) return new Map<string, string | null>();
  const rows = await db
    .select({ id: invoices.id, number: invoices.invoiceNumber })
    .from(invoices)
    .where(and(eq(invoices.restaurantId, restaurantId), inArray(invoices.id, wanted)));
  return new Map(rows.map((r) => [r.id, r.number]));
}

/** The rate this supplier bills at, else the restaurant's, else the default; and the restaurant's tolerances. */
async function billingRulesOf(db: Database, restaurantId: string, supplierId: string): Promise<Pick<MatchInput, 'vatRate' | 'tolerances'>> {
  const [r] = await db
    .select({ own: restaurants.vatRate, supplier: suppliers.vatRate, settings: restaurants.settings })
    .from(restaurants)
    .leftJoin(suppliers, and(eq(suppliers.restaurantId, restaurants.id), eq(suppliers.id, supplierId)))
    .where(eq(restaurants.id, restaurantId))
    .limit(1);
  return { vatRate: firstVatRate(null, r?.supplier ?? null, r?.own ?? null), tolerances: resolveTolerances(r?.settings?.tolerances) };
}

async function timezoneOf(db: Database, restaurantId: string) {
  const [restaurant] = await db
    .select({ timezone: restaurants.timezone })
    .from(restaurants)
    .where(eq(restaurants.id, restaurantId))
    .limit(1);
  return restaurant?.timezone ?? DEFAULT_TZ;
}

/**
 * The cross-match proposal for a consolidated invoice. Null when the invoice
 * doesn't exist (in this restaurant), has no supplier or no lines, or is not a
 * consolidated invoice (payload kind 'consolidated'). An ordinary invoice waiting
 * for its PO link gets none: against a whole month's notes it would only invent
 * findings.
 *
 * The delivery notes: the ones the invoice lists by number, when it lists them;
 * else the supplier's notes in its period that no other invoice covers (by a match
 * run, or by listing them on another consolidated invoice).
 */
export async function consolidatedProposal(
  db: Database,
  restaurantId: string,
  invoiceId: string,
  /** AU-09: compare with exactly these notes (null when they are not all open to this invoice). Absent: as always. */
  opts: { grIds?: readonly string[] } = {},
): Promise<ConsolidatedProposal | null> {
  const ctx = await loadConsolidatedContext(db, restaurantId, invoiceId);
  return ctx && proposalOf(ctx, opts.grIds);
}

/**
 * AU-09: what one read of a consolidated invoice yields, before notes are chosen. `windows` are the
 * periods it may bill with the notes each has; `build` is the proposal for notes of a window.
 */
export interface ConsolidatedContext {
  invoiceId: string;
  supplierId: string;
  timeZone: string;
  /** Its own list of notes (empty: it lists none). */
  listedNumbers: string[];
  /**
   * Every other number it names, read as widely as can be (`deliveryNoteNumbersIn`, and what the list
   * holds that is not digits only). For the check: `build` compares by `lineNotes`, as always.
   */
  namedNumbers: string[];
  subtotalIls: number;
  lines: InvoiceLineInput[];
  lineNotes: ReadonlyMap<string, string>;
  lineTexts: ReadonlyMap<string, string | null>;
  /** No receipt at all · only receipts still being counted. */
  missingNoteNumbers: ReadonlySet<string>;
  pendingNoteNumbers: ReadonlySet<string>;
  windows: Array<{ start: Date; end: Date; notes: DeliveryNoteData[] }>;
  /** `elsewhere`: notes compared by their sum that another invoice bills, as the check knows it. */
  build: (period: { start: Date; end: Date }, notes: DeliveryNoteData[], elsewhere?: ReadonlyMap<string, OutsideNote>) => ConsolidatedProposal;
  /** The notes compared by the sum printed for each (`consolidatedNoteSums`); empty: by lines, as always. */
  printed: PrintedNotes['notes'];
  /** The value of a note of a window, as the comparison counts it. */
  valueOf: (n: DeliveryNoteData) => number;
  /** No line was compared, and the printed VAT is not the rate's. */
  vatOff: boolean;
  /** Closed notes its lines name that are in no window: another month's, or billed on another invoice. */
  outsideNotes: ReadonlyMap<string, OutsideNote>;
  /** Disputed, a held duplicate, superseded or credited: false. It bills nothing. */
  active: boolean;
  status: string;
  /** All that decides what is paid, as stored: the header's totals and every line, charge lines too. */
  paid: { totals: Array<string | null>; lines: unknown[][] };
  /** The lines marked "not a product" that are not ₪0, signed agorot before VAT. */
  fees: Fee[];
  /** By order: its lines that are no product (a delivery fee, a deposit), at the order's own sum. Read only when asked about. */
  orderFees: ReadonlyMap<string, OrderFee[]>;
  /** The supplier's other consolidated invoices that ask for money. A disputed one still does, though today's reads skip it. */
  otherInvoices: Array<OtherInvoice & { disputed: boolean }>;
}
export interface Fee {
  /** `normalizeLinkName` of its text. */
  name: string;
  sku: string | null;
  agorot: number;
}
/** `charge`: its words, or what a person taught the system, say that it is a fee and not goods. */
export type OrderFee = Fee & { poLineId: string; charge: boolean };
export interface OutsideNote {
  why: 'otherMonth' | 'billedTwice';
  /** billedTwice: the invoice that bills it. */
  otherInvoice: OtherInvoice | null;
  /** Israel day, YYYY-MM-DD. */
  receivedOn: string;
}

/**
 * What of the invoice's "not a product" lines nobody compared with these notes; null when there is none.
 * The orders of the notes that carry the same fee, for the same sum, answer it.
 */
export function notGoodsOf(ctx: Pick<ConsolidatedContext, 'fees' | 'orderFees'>, notes: ReadonlyArray<Pick<DeliveryNoteData, 'poId'>>): { plusAgorot: number; minusAgorot: number } | null {
  const ordered = [...new Set(notes.map((n) => n.poId))].flatMap((id) => (id && ctx.orderFees.get(id)) || []);
  const sum = (rows: ReadonlyArray<{ agorot: number }>) => rows.reduce((a, r) => a + r.agorot, 0);
  const open = [...new Set(ctx.fees.map((f) => f.name))].flatMap((name) => {
    const billed = ctx.fees.filter((f) => f.name === name);
    const skus = new Set(billed.map((f) => f.sku).filter(Boolean));
    const same = ordered.filter((o) => o.name === name || (o.sku != null && skus.has(o.sku)));
    return same.length > 0 && Math.abs(sum(billed) - sum(same)) <= ROUNDING_AGOROT ? [] : billed;
  });
  return open.length > 0 ? { plusAgorot: sum(open.filter((f) => f.agorot > 0)), minusAgorot: sum(open.filter((f) => f.agorot < 0)) } : null;
}
/** Agorot that only rounding makes: what a product or a whole invoice may be off by and still fit. */
export const ROUNDING_AGOROT = 5;

/** The words of a fee on an order: a delivery, a deposit. */
const FEE_TEXT = /משלוח|הובלה|פי?קדון|(?<![א-ת])דמי(?![א-ת])|\b(?:delivery|shipping|freight|deposit)\b/i;
async function orderFeesOf(db: Database, restaurantId: string, supplierId: string, poIds: string[]): Promise<Map<string, OrderFee[]>> {
  const of = new Map<string, OrderFee[]>();
  if (poIds.length === 0) return of;
  const rows = await db
    .select({
      id: poLines.id,
      poId: poLines.poId,
      text: poLines.rawDescription,
      sku: poLines.supplierSku,
      qty: poLines.qtyOrdered,
      price: poLines.unitPriceExpected,
      learned: sql<boolean>`${chargeKeyCovers(restaurantId, sql`${supplierId}::uuid`, sql.raw('"po_lines"."supplier_sku"'), sql.raw('"po_lines"."raw_description"'))}`,
    })
    .from(poLines)
    .innerJoin(purchaseOrders, and(eq(purchaseOrders.id, poLines.poId), eq(purchaseOrders.restaurantId, restaurantId)))
    .where(and(inArray(poLines.poId, poIds), isNull(poLines.productId)));
  for (const r of rows) {
    if (r.price == null || !r.text?.trim()) continue;
    const fee = { poLineId: r.id, name: normalizeLinkName(r.text), sku: r.sku, agorot: Math.round((p4Of(Number(r.price)) * Number(r.qty)) / 100), charge: r.learned || FEE_TEXT.test(r.text) };
    of.set(r.poId, [...(of.get(r.poId) ?? []), fee]);
  }
  return of;
}

/** The proposal of the window that fits better; with `grIds`, of the first window that has them all. */
export function proposalOf(ctx: ConsolidatedContext, grIds?: readonly string[]): ConsolidatedProposal | null {
  if (grIds) {
    const notes = notesOf(ctx, grIds);
    return notes && ctx.build(notes.window, notes.notes);
  }
  return ctx.windows.map((w) => ctx.build(w, w.notes)).reduce<ConsolidatedProposal | null>((a, b) => (a ? betterFit(a, b) : b), null);
}

/** The notes with these ids in the first window that has them all; null when none does. */
export function notesOf(ctx: ConsolidatedContext, grIds: readonly string[]) {
  const ids = new Set(grIds);
  for (const window of ctx.windows) {
    const notes = window.notes.filter((n) => ids.has(n.grId));
    if (notes.length === ids.size) return { window, notes };
  }
  return null;
}

export async function loadConsolidatedContext(
  db: Database,
  restaurantId: string,
  invoiceId: string,
): Promise<ConsolidatedContext | null> {
  const [inv] = await db
    .select({
      supplierId: invoices.supplierId,
      status: invoices.status,
      invoiceDate: invoices.invoiceDate,
      createdAt: invoices.createdAt,
      ocrPayload: invoices.ocrPayload,
      totalExclVat: invoices.totalExclVat,
      vatAmount: invoices.vatAmount,
      totalInclVat: invoices.totalInclVat,
    })
    .from(invoices)
    .where(and(eq(invoices.id, invoiceId), eq(invoices.restaurantId, restaurantId)))
    .limit(1);
  if (!inv?.supplierId) return null;
  const raw = readConsolidatedRaw(inv.ocrPayload);
  if (!raw) return null;
  // Null for an invoice with no lines: one that lists its notes is compared by them all the same.
  const built = await buildMatchInputForInvoice(db, restaurantId, invoiceId, { skipPoDiscovery: true });
  if (!built && (listedSums(inv.ocrPayload).size === 0 || (inv.ocrPayload?.raw as { paidWith?: unknown } | null | undefined)?.paidWith)) return null;

  const tz = await timezoneOf(db, restaurantId);
  const at = inv.invoiceDate ?? inv.createdAt;
  const periods = candidatePeriods(at, raw, tz);
  const ofSupplier = await consolidatedInvoicesOf(db, restaurantId, inv.supplierId, tz, { invoiceId, periods });
  const others = ofSupplier.filter((c) => c.id !== invoiceId);

  // Which delivery note each invoice line bills (`ת.מ. <n>` / `DN <n>` in its description).
  const lineRows = await db
    .select({
      id: invoiceLines.id,
      d: invoiceLines.rawDescription,
      dEn: invoiceLines.rawDescriptionEn,
      productId: invoiceLines.productId,
      supplierSku: invoiceLines.supplierSku,
      qtyBilled: invoiceLines.qtyBilled,
      unit: invoiceLines.unit,
      unitPriceBilled: invoiceLines.unitPriceBilled,
      lineTotal: invoiceLines.lineTotal,
    })
    .from(invoiceLines)
    .where(eq(invoiceLines.invoiceId, invoiceId));
  const invoiceLineNotes = new Map<string, string>();
  for (const l of lineRows) {
    const n = deliveryNoteNumberIn(l.d) ?? deliveryNoteNumberIn(l.dEn);
    if (n) invoiceLineNotes.set(l.id, n);
  }
  const marked = readChargeLineIds(inv.ocrPayload);
  const agOf = (v: string | null) => (v == null ? null : toAgorot(Number(v)));
  const sumOf = (rows: number[]) => rows.reduce((a, b) => a + b, 0);
  const [exclAg, vatAg, inclAg] = [inv.totalExclVat, inv.vatAmount, inv.totalInclVat].map(agOf) as [number | null, number | null, number | null];
  const listedNotes = listedSums(inv.ocrPayload);
  const headerAg = exclAg ?? (inclAg != null && vatAg != null ? inclAg - vatAg : sumOf([...listedNotes.values()].map((p) => p.agorot ?? 0)));
  const subtotalAg = headerAg - sumOf(lineRows.filter((l) => marked.has(l.id)).map((l) => agOf(l.lineTotal)!));
  const rules = built?.input ?? (await billingRulesOf(db, restaurantId, inv.supplierId));
  const headerInclAg = inclAg ?? headerAg + (vatAg ?? 0);
  const oneRate = Math.abs(headerInclAg - headerAg - Math.round(headerAg * rules.vatRate)) <= 2 * ROUNDING_AGOROT;
  const printed = printedNotesOf({
    listed: listedNotes,
    lines: lineRows.filter((l) => !marked.has(l.id)).map((l) => ({ id: l.id, texts: [l.d, l.dEn], productId: l.productId, lineTotal: l.lineTotal, note: invoiceLineNotes.get(l.id) ?? null })),
    subtotalAgorot: subtotalAg,
    vat: { exclAgorot: headerAg, inclAgorot: headerInclAg, oneRate },
  });
  if (!built && (lineRows.length > 0 || printed.notes.size === 0)) return null;
  const bySum = printed.notes.size > 0;
  const engineInput: MatchInput = built?.input ?? {
    invoice: { invoiceNumber: '', invoiceDate: at, supplierId: inv.supplierId, totalExclVat: ils(subtotalAg), vatAmount: ils(vatAg ?? 0), totalInclVat: ils(inclAg ?? 0) },
    poLines: [],
    grLines: [],
    invoiceLines: [],
    vatRate: rules.vatRate,
    tolerances: rules.tolerances,
  };
  // The engine gets lines of goods, and the part of the totals that is theirs.
  const goods = goodsOnly(engineInput.invoiceLines, printed).filter((l) => !bySum || !marked.has(l.id));
  const { pricePercent, qtyPercent } = resolveTolerances(rules.tolerances);
  const within = Math.max(pricePercent, qtyPercent);
  const sumsAg = sumOf([...printed.notes.values()].map((p) => p.agorot ?? 0));
  const base: MatchInput = {
    ...engineInput,
    invoiceLines: goods,
    ...(bySum
      ? { invoice: { ...engineInput.invoice, totalExclVat: ils(subtotalAg - sumsAg), vatAmount: ils(toAgorot(engineInput.invoice.vatAmount) - Math.round(sumsAg * engineInput.vatRate)) } }
      : {}),
  };
  const vatOff =
    bySum && goods.length === 0 && Math.abs(toAgorot(engineInput.invoice.vatAmount) - Math.round(toAgorot(engineInput.invoice.totalExclVat) * engineInput.vatRate)) > 2 * ROUNDING_AGOROT;
  // §9 + the pending rule, from ONE lookup of the receipts carrying any note the
  // invoice lists or its lines name (numbering wraps: ±NUMBER_MATCH_DAYS around its periods):
  // - no receipt at all → note_not_in_system (warn, blocks "תואמת"; its lines are never claimed);
  // - only open receipts → not received yet (T4 pending; never claimed);
  // - a closed one → cross-matched; note_other_month when its Israel day is outside the stated period.
  const named = [...new Set(invoiceLineNotes.values())];
  const listed = [...new Set([...raw.deliveryNoteNumbers, ...named, ...printed.notes.keys()])];
  // What only the check reads (the sets below, and so today's comparison, know nothing of them).
  const alsoNamed = [
    ...new Set([...listedNumbersIn(inv.ocrPayload), ...lineRows.flatMap((l) => [l.d, l.dEn].flatMap((t) => deliveryNoteNumbersIn(t).numbers))]),
  ].filter((n) => !listed.includes(n));
  const receipts = await noteReceipts(db, restaurantId, inv.supplierId, [...listed, ...alsoNamed], {
    from: addCalendarDaysInTz(new Date(Math.min(...periods.map((p) => p.start.getTime()))), -NUMBER_MATCH_DAYS, tz),
    to: addCalendarDaysInTz(new Date(Math.max(...periods.map((p) => p.end.getTime()))), NUMBER_MATCH_DAYS, tz),
  });
  const missingNoteNumbers = new Set<string>();
  const pendingNoteNumbers = new Set<string>();
  const otherMonthNotes: Array<{ number: string; receivedOn: string; daysOutside: number }> = [];
  for (const n of listed) {
    const mine = receipts.filter((r) => r.number === n);
    if (mine.length === 0) {
      missingNoteNumbers.add(n);
      continue;
    }
    const closed = mine.filter((r) => r.closed);
    if (closed.length === 0) {
      if (mine.some((r) => r.status === 'pending')) pendingNoteNumbers.add(n);
      continue;
    }
    if (raw.periodStart && raw.periodEnd) {
      // The closed receipt nearest the stated period decides (Israel days).
      const outside = closed
        .map((r) => {
          const day = localDateKey(r.receivedAt, tz);
          const d = day < raw.periodStart! ? dayDiff(day, raw.periodStart!) : day > raw.periodEnd! ? dayDiff(raw.periodEnd!, day) : 0;
          return { day, d };
        })
        .sort((x, y) => x.d - y.d)[0]!;
      if (outside.d > 0) otherMonthNotes.push({ number: n, receivedOn: outside.day, daysOutside: outside.d });
    }
  }

  const alsoReceipts = (n: string) => receipts.filter((r) => r.number === n);
  const alsoMissing = alsoNamed.filter((n) => alsoReceipts(n).length === 0);
  const alsoPending = alsoNamed.filter((n) => !alsoReceipts(n).some((r) => r.closed) && alsoReceipts(n).some((r) => r.status === 'pending'));

  // §9 note_billed_twice for MONTH-TOTAL lines (no note number): an earlier active
  // consolidated invoice of this supplier for the same period billing the same line
  // (same product — or the same text when unmapped — and the same total, to the agora).
  const lineKey = (l: { productId: string | null; d: string | null }) =>
    l.productId ? `p:${l.productId}` : `t:${(l.d ?? '').trim().replace(/\s+/g, ' ')}`;
  const myPeriod = periodOfInvoice(at, raw, tz);
  const myMonthLines = lineRows.filter((l) => !invoiceLineNotes.has(l.id));
  const samePeriodEarlier = others.filter(
    (o) =>
      o.active &&
      +o.period.start === +myPeriod.start &&
      +o.period.end === +myPeriod.end &&
      (o.createdAt < inv.createdAt || (+o.createdAt === +inv.createdAt && o.id < invoiceId)),
  );
  const monthTotalOverlaps: Array<{ otherInvoice: OtherInvoice; amountIls: number }> = [];
  if (myMonthLines.length > 0 && samePeriodEarlier.length > 0) {
    const otherLines = await db
      .select({ invoiceId: invoiceLines.invoiceId, d: invoiceLines.rawDescription, dEn: invoiceLines.rawDescriptionEn, productId: invoiceLines.productId, lineTotal: invoiceLines.lineTotal })
      .from(invoiceLines)
      .where(inArray(invoiceLines.invoiceId, samePeriodEarlier.map((o) => o.id)));
    for (const o of samePeriodEarlier) {
      const pool = otherLines
        .filter((l) => l.invoiceId === o.id && !deliveryNoteNumberIn(l.d) && !deliveryNoteNumberIn(l.dEn))
        .map((l) => ({ key: lineKey(l), ag: toAgorot(Number(l.lineTotal)) }));
      let overlapAg = 0;
      for (const l of myMonthLines) {
        const ag = toAgorot(Number(l.lineTotal));
        const i = pool.findIndex((x) => x.key === lineKey(l) && x.ag === ag);
        if (i >= 0) {
          overlapAg += ag;
          pool.splice(i, 1);
        }
      }
      if (overlapAg > 0) monthTotalOverlaps.push({ otherInvoice: { invoiceId: o.id, invoiceNumber: o.number }, amountIls: overlapAg / 100 });
    }
  }

  // Names for products billed but on no delivery note.
  const invoiceProductIds = [
    ...new Set(goods.map((l) => l.productId).filter((p): p is string => !!p)),
  ];
  const productNames = new Map<string, { name: string | null; nameEn: string | null }>();
  if (invoiceProductIds.length > 0) {
    const rows = await db
      .select({ id: products.id, name: products.canonicalName, nameEn: products.nameEn })
      .from(products)
      .where(and(eq(products.restaurantId, restaurantId), inArray(products.id, invoiceProductIds)));
    for (const r of rows) productNames.set(r.id, { name: r.name, nameEn: r.nameEn ?? null });
  }
  const outsideNotes = new Map<string, OutsideNote>();
  let orderFees: ReadonlyMap<string, OrderFee[]> = new Map();
  const withoutPrinted = (numbers: Iterable<string>) => new Set([...numbers].filter((n) => !printed.notes.has(n)));
  const isPrinted = (n: DeliveryNoteData) => n.number != null && printed.notes.has(n.number);
  const sumsOf = (notes: DeliveryNoteData[], elsewhere?: ReadonlyMap<string, OutsideNote>) =>
    compareNoteSums(
      {
        printed: printed.notes,
        missing: missingNoteNumbers,
        pending: pendingNoteNumbers,
        otherMonth: otherMonthNotes,
        outside: elsewhere ? new Map([...outsideNotes, ...elsewhere]) : outsideNotes,
        orderFees,
        dayOf: (d) => localDateKey(d, tz),
        within,
      },
      notes.filter(isPrinted),
    );
  const build: ConsolidatedContext['build'] = (period, notes, elsewhere) => {
    const mark = notes.some((n) => n.lines.some((l) => l.orderPrice !== undefined)) ? { byContract: true as const } : {};
    const byLines = buildConsolidatedProposal({
      invoiceId,
      supplierId: inv.supplierId,
      invoiceStatus: inv.status,
      periodStart: period.start,
      periodEnd: period.end,
      base,
      notes: bySum ? notes.filter((n) => !isPrinted(n)) : notes,
      invoiceLineNotes,
      pendingNoteNumbers: withoutPrinted(pendingNoteNumbers),
      missingNoteNumbers: withoutPrinted(missingNoteNumbers),
      otherMonthNotes: otherMonthNotes.filter((o) => !printed.notes.has(o.number)),
      monthTotalOverlaps,
      outsideNotes,
      productNames,
    });
    if (!bySum) return { ...byLines, ...mark };
    const bySums = withNoteSums(byLines, {
      compared: sumsOf(notes, elsewhere),
      notes: notes.filter(isPrinted),
      otherMonth: otherMonthNotes,
      subtotalAgorot: subtotalAg,
      goodsAgorot: sumOf(goods.map((l) => toAgorot(l.lineTotal))),
      within,
      asks: !isVoid((inv.ocrPayload?.raw ?? {}) as Parameters<typeof isVoid>[0]),
      split: claimSplit,
    });
    return { ...bySums, ...mark };
  };

  const supplierId = inv.supplierId;
  const fees: Fee[] = lineRows
    .filter((l) => marked.has(l.id) && Number(l.lineTotal) !== 0)
    .map((l) => ({ name: normalizeLinkName(l.d ?? l.dEn ?? ''), sku: l.supplierSku, agorot: toAgorot(Number(l.lineTotal)) }));
  const goodsLines = new Set(engineInput.invoiceLines.map((l) => l.id));
  const findOutside = async (windows: ConsolidatedContext['windows']) => {
    const compared = new Set(windows.flatMap((w) => w.notes.map((n) => n.number)));
    const closed = new Set(receipts.filter((r) => r.closed).map((r) => r.number));
    const numbers = [...new Set([...named, ...alsoNamed, ...printed.notes.keys()])].filter((n) => closed.has(n) && !compared.has(n));
    if (numbers.length === 0) return;
    const from = Math.min(...periods.map((p) => p.start.getTime()));
    const to = Math.max(...periods.map((p) => p.end.getTime()));
    const found = await loadDeliveryNotes(
      db,
      restaurantId,
      supplierId,
      { numbers, from: addCalendarDaysInTz(new Date(from), -NUMBER_MATCH_DAYS, tz), to: addCalendarDaysInTz(new Date(to), NUMBER_MATCH_DAYS, tz) },
      { excludeCoveredExcept: invoiceId },
    );
    const numberOf = await invoiceNumbersOf(db, restaurantId, found.map((n) => n.coveredByInvoiceId));
    for (const n of found) {
      const lister = others.find((o) => o.active && o.raw.deliveryNoteNumbers.includes(n.number!) && periodsNear(o.period, { start: n.receivedAt, end: n.receivedAt }));
      const otherInvoice = n.coveredByInvoiceId
        ? { invoiceId: n.coveredByInvoiceId, invoiceNumber: numberOf.get(n.coveredByInvoiceId) ?? null }
        : lister
          ? { invoiceId: lister.id, invoiceNumber: lister.number }
          : null;
      const inPeriod = periods.some((p) => n.receivedAt >= p.start && n.receivedAt < p.end);
      const receivedOn = localDateKey(n.receivedAt, tz);
      if (otherInvoice) outsideNotes.set(n.number!, { why: 'billedTwice', otherInvoice, receivedOn });
      else if (!inPeriod) outsideNotes.set(n.number!, { why: 'otherMonth', otherInvoice: null, receivedOn });
    }
  };
  // Its own list; on a paper of notes alone, the notes its lines name are the list.
  const listedNumbers = raw.deliveryNoteNumbers.length > 0 || (bySum && goods.length === 0) ? [...new Set([...raw.deliveryNoteNumbers, ...printed.notes.keys()])] : [];
  const contextOf = async (windows: ConsolidatedContext['windows']): Promise<ConsolidatedContext> => {
    await findOutside(windows);
    const poIds = [...new Set(windows.flatMap((w) => w.notes.flatMap((n) => n.poId ?? [])))];
    if (fees.length > 0 || bySum) orderFees = await orderFeesOf(db, restaurantId, supplierId, poIds);
    const values = new Map(windows.flatMap((w) => [...sumsOf(w.notes).values]));
    return {
      invoiceId,
      supplierId,
      listedNumbers,
      timeZone: tz,
      namedNumbers: [...named, ...alsoNamed],
      subtotalIls: bySum ? ils(subtotalAg) : base.invoice.totalExclVat,
      lines: goods,
      lineNotes: invoiceLineNotes,
      lineTexts: new Map(lineRows.map((l) => [l.id, l.d ?? l.dEn ?? null])),
      missingNoteNumbers: new Set([...missingNoteNumbers, ...alsoMissing]),
      pendingNoteNumbers: new Set([...pendingNoteNumbers, ...alsoPending]),
      windows,
      build,
      active: ofSupplier.some((c) => c.id === invoiceId && c.active),
      status: inv.status,
      paid: {
        totals: [inv.totalExclVat, inv.vatAmount, inv.totalInclVat],
        lines: lineRows.map((l) => [l.productId, l.supplierSku, l.d ?? l.dEn, l.qtyBilled, l.unit, l.unitPriceBilled, l.lineTotal, goodsLines.has(l.id)]),
      },
      fees,
      orderFees,
      printed: printed.notes,
      valueOf: (n) => values.get(n.grId) ?? noteValueAgorot(n),
      vatOff,
      otherInvoices: others.filter((o) => !o.void).map((o) => ({ invoiceId: o.id, invoiceNumber: o.number, disputed: !o.active })),
      outsideNotes,
    };
  };

  if (listedNumbers.length > 0) {
    // The notes it lists, looked up around its period — for an early-month invoice
    // without a stated period, its own month and the one before, keeping the window
    // that finds the most listed notes (ties: its own month) — and flagged when
    // another active, EARLIER invoice already lists them near that period, or another
    // invoice's match run used the very receipt.
    let period = periodOfInvoice(at, raw, tz);
    let loaded: LoadedNote[] = [];
    for (const p of periods) {
      const found = await loadDeliveryNotes(
        db,
        restaurantId,
        inv.supplierId,
        {
          numbers: listedNumbers,
          from: addCalendarDaysInTz(p.start, -LISTED_NOTE_SLACK_DAYS, tz),
          to: addCalendarDaysInTz(p.end, LISTED_NOTE_SLACK_DAYS, tz),
        },
        { excludeCoveredExcept: invoiceId },
      );
      if (found.length > loaded.length) {
        period = p;
        loaded = found;
      }
    }
    const listedBy = new Map<string, OtherInvoice>();
    const earlier = others.filter(
      (o) => o.active && periodsNear(o.period, period) && (o.createdAt < inv.createdAt || (+o.createdAt === +inv.createdAt && o.id < invoiceId)),
    );
    for (const c of earlier) {
      for (const n of c.raw.deliveryNoteNumbers) if (!listedBy.has(n)) listedBy.set(n, { invoiceId: c.id, invoiceNumber: c.number });
    }
    const numberOf = await invoiceNumbersOf(db, restaurantId, loaded.map((n) => n.coveredByInvoiceId));
    const notes = loaded.map((n) => ({
      ...n,
      alreadyBilledOn:
        (n.number ? listedBy.get(n.number) : undefined) ??
        (n.coveredByInvoiceId ? { invoiceId: n.coveredByInvoiceId, invoiceNumber: numberOf.get(n.coveredByInvoiceId) ?? null } : null),
    }));
    return contextOf([{ ...period, notes }]);
  }

  // No list: the supplier's notes in its period that no other invoice covers (by a
  // match run, or by listing them) — for an early-month invoice without a stated
  // period, its own month and the one before, whichever fits better.
  const windows: ConsolidatedContext['windows'] = [];
  for (const period of periods) {
    // Notes another active ריכוז near this period lists are its, not this one's.
    const listedElsewhere = new Set(
      others.filter((c) => c.active && periodsNear(c.period, period)).flatMap((c) => c.raw.deliveryNoteNumbers),
    );
    const notes = (
      await loadDeliveryNotes(db, restaurantId, inv.supplierId, { from: period.start, to: period.end }, {
        excludeCoveredExcept: invoiceId,
        onlyUncovered: true,
      })
    ).filter((n) => !n.number || !listedElsewhere.has(n.number));
    windows.push({ ...period, notes });
  }
  return contextOf(windows);
}

export type DeliveryNoteCoverageState = 'covered' | 'in_consolidated' | 'not_invoiced';

export interface DeliveryNoteCoverage {
  grId: string;
  poId: string | null;
  /** The supplier's delivery-note number (`ת.מ. <n>`), else null. */
  number: string | null;
  poRef: string | null;
  receivedAt: string;
  /** Σ received × PO price (before VAT). */
  receivedValueIls: number;
  state: DeliveryNoteCoverageState;
  /** covered → the invoice that covers it; in_consolidated → the consolidated invoice proposing it. */
  invoiceId: string | null;
  invoiceNumber: string | null;
  /** The covering / proposing invoice is a consolidated one (חשבונית ריכוז). */
  consolidated: boolean;
}

/** A consolidated invoice past review covers its notes; a parsed / pending one only proposes them. */
const SETTLED_STATUSES = new Set(['matched', 'approved', 'paid']);

/**
 * Each delivery note (goods receipt) of a supplier received in [from, to) and
 * what covers it, for the supplier ledger (כרטסת). Read-only. In order:
 *   1. a consolidated invoice of the supplier that LISTS the note's number —
 *      covered once it is matched / approved / paid, else in_consolidated;
 *   2. an invoice whose match run used the receipt or its PO → covered;
 *   3. a consolidated invoice that lists no notes whose period contains it —
 *      covered / in_consolidated by the same status rule (an ordinary invoice
 *      waiting for its PO link has no period and covers nothing);
 *   4. else not_invoiced.
 */
export async function deliveryNoteCoverage(
  db: Database,
  restaurantId: string,
  supplierId: string,
  from: Date,
  to: Date,
): Promise<DeliveryNoteCoverage[]> {
  const notes = await loadDeliveryNotes(db, restaurantId, supplierId, { from, to });
  if (notes.length === 0) return [];

  const tz = await timezoneOf(db, restaurantId);
  const consolidated = await consolidatedInvoicesOf(db, restaurantId, supplierId, tz);
  const consolidatedIds = new Set(consolidated.map((c) => c.id));
  // A ריכוז lists a note by number — but numbering wraps, so only one whose period
  // lies within NUMBER_MATCH_DAYS of the note's date lists THIS note.
  const listers = new Map<string, Array<(typeof consolidated)[number]>>();
  for (const c of consolidated) {
    for (const n of c.raw.deliveryNoteNumbers) listers.set(n, [...(listers.get(n) ?? []), c]);
  }
  const listerOf = (number: string, at: Date) =>
    (listers.get(number) ?? []).find((c) => c.active && periodsNear(c.period, { start: at, end: at }));

  // Period candidates: consolidated invoices that don't list their notes (their
  // stated period — one that lists them covers exactly those). An ordinary invoice
  // waiting for its PO link has no billing period and covers nothing: counting it
  // would hide a note nobody has billed.
  const byPeriod = consolidated
    .filter((c) => c.raw.deliveryNoteNumbers.length === 0)
    .map((c) => ({ id: c.id, number: c.number, settled: SETTLED_STATUSES.has(c.status), consolidated: true, period: c.period }));

  const numberOf = await invoiceNumbersOf(db, restaurantId, notes.map((n) => n.coveredByInvoiceId));

  return notes.map((n) => {
    const valueAg = n.lines.reduce((s, l) => s + (l.poPrice == null ? 0 : Math.round((p4Of(l.poPrice) * l.qtyReceived) / 100)), 0);
    const base = {
      grId: n.grId,
      poId: n.poId,
      number: n.number,
      poRef: n.poRef,
      receivedAt: n.receivedAt.toISOString(),
      receivedValueIls: ils(valueAg),
    };
    const lister = n.number ? listerOf(n.number, n.receivedAt) : undefined;
    if (lister) {
      return {
        ...base,
        state: SETTLED_STATUSES.has(lister.status) ? ('covered' as const) : ('in_consolidated' as const),
        invoiceId: lister.id,
        invoiceNumber: lister.number,
        consolidated: true,
      };
    }
    if (n.coveredByInvoiceId) {
      return {
        ...base,
        state: 'covered' as const,
        invoiceId: n.coveredByInvoiceId,
        invoiceNumber: numberOf.get(n.coveredByInvoiceId) ?? null,
        consolidated: consolidatedIds.has(n.coveredByInvoiceId),
      };
    }
    const inPeriod = byPeriod.find((p) => n.receivedAt >= p.period.start && n.receivedAt < p.period.end);
    if (inPeriod) {
      return {
        ...base,
        state: inPeriod.settled ? ('covered' as const) : ('in_consolidated' as const),
        invoiceId: inPeriod.id,
        invoiceNumber: inPeriod.number,
        consolidated: inPeriod.consolidated,
      };
    }
    return { ...base, state: 'not_invoiced' as const, invoiceId: null, invoiceNumber: null, consolidated: false };
  });
}
