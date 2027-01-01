import { unitConversionFactor, type InvoiceLineInput } from '@restomatch/matching';
import {
  convFactor,
  p4Of,
  productKey,
  type ConsolidatedProposal,
  type DeliveryNoteData,
} from './consolidated';

/**
 * AU-09 · a consolidated invoice: which delivery notes it covers (`proposeNoteSets`), and what the
 * gap between them is made of (`explainResidual`). Pure: no database, no clock, no flag. Neither
 * changes a finding, a claim or a leak figure: they only choose notes and word a difference that
 * `buildConsolidatedProposal` already computed.
 */

// ── Which notes: the search ───────────────────────────────────────────────────

/**
 * How far a product's received quantity may be from the billed one in a set that fits: half a
 * percent, and never less than one gram or one millilitre (what a printed weight is rounded to).
 * Pieces have no floor: one piece missing of 24 is a shortfall, not a rounding. It only selects
 * sets; the engine's own tolerances decide findings, as before.
 */
export const SET_QTY_TOLERANCE = { ratio: 0.005, floorGrams: 1, floorMillilitres: 1 } as const;
/** Every subset is considered up to this many notes that are really open to choice. */
export const MAX_EXACT_NOTES = 24;
/** …and never more than this many steps (many equal notes have millions of equal subsets). */
export const MAX_SEARCH_STEPS = 50_000;
/** At most this many sets are returned. */
export const MAX_FITTING_SETS = 3;

const QTY_EPS = 1e-6;

export function setQtyTolerance(qtyBilled: number, unit: string): number {
  const floor =
    SET_QTY_TOLERANCE.floorGrams * (unitConversionFactor('g', unit) ?? 0) +
    SET_QTY_TOLERANCE.floorMillilitres * (unitConversionFactor('ml', unit) ?? 0);
  return Math.max(qtyBilled * SET_QTY_TOLERANCE.ratio, floor);
}

export interface SetCandidate {
  grId: string;
  number: string | null;
  receivedAt: Date;
  /** Σ received × order price, before VAT. Never decides whether a set fits. */
  valueAgorot: number;
  /** Received per billed product, in the invoice's unit for it. */
  qtyByProduct: Readonly<Record<string, number>>;
  /** It carries goods the invoice does not bill (or bills in a unit that does not convert). */
  otherGoods: boolean;
}

export interface NoteSetInput {
  subtotalAgorot: number;
  billed: ReadonlyArray<{ key: string; unit: string; qty: number }>;
  /** The numbers the invoice lists. When it lists any, the candidates are the listed notes found. */
  listedNumbers: readonly string[];
  /** Numbers the invoice's lines name though it has no list: these notes are always in the set. */
  namedNumbers?: readonly string[];
  candidates: readonly SetCandidate[];
}

export interface NoteSet {
  /** In date order. */
  grIds: string[];
  /** Σ over the products of |billed − received| ÷ billed. */
  qtyMisfit: number;
  /** Invoice subtotal − Σ value of the notes (+ = billed more). Orders equal sets; shown, never a criterion. */
  valueGapAgorot: number;
}

export type NoteSetResult = 'exact' | 'ambiguous' | 'none';

export interface NoteSetProposal {
  mode: 'listed' | 'search';
  /** exact: one best set · ambiguous: two or more fit equally well · none: no set covers the invoice. */
  result: NoteSetResult;
  sets: NoteSet[];
  /** Steps the search took (0: nothing was left to choose). */
  searched: number;
  /** The search was cut at a cap: other sets may fit. */
  truncated: boolean;
  /** There are, or may be, fitting sets beyond the ones returned. */
  more: boolean;
}

/** Date order, then id: the one order everything here runs in. */
const byDate = (a: SetCandidate, b: SetCandidate) =>
  a.receivedAt.getTime() - b.receivedAt.getTime() || (a.grId < b.grId ? -1 : a.grId > b.grId ? 1 : 0);

export function proposeNoteSets(input: NoteSetInput): NoteSetProposal {
  const sorted = [...input.candidates].sort(byDate);
  const billed = input.billed.filter((b) => b.qty > 0);
  const setOf = (notes: readonly SetCandidate[]): NoteSet => ({
    grIds: notes.map((n) => n.grId),
    qtyMisfit: round9(
      billed.reduce((s, b) => s + Math.abs(b.qty - notes.reduce((q, n) => q + (n.qtyByProduct[b.key] ?? 0), 0)) / b.qty, 0),
    ),
    valueGapAgorot: input.subtotalAgorot - notes.reduce((s, n) => s + n.valueAgorot, 0),
  });

  if (input.listedNumbers.length > 0) {
    const found = new Set(sorted.map((n) => n.number));
    const all = input.listedNumbers.every((n) => found.has(n));
    return {
      mode: 'listed',
      result: all ? 'exact' : 'none',
      sets: sorted.length > 0 ? [setOf(sorted)] : [],
      searched: 0,
      truncated: false,
      more: false,
    };
  }

  const nothing: NoteSetProposal = { mode: 'search', result: 'none', sets: [], searched: 0, truncated: false, more: false };
  if (billed.length === 0) return nothing;
  const lo = billed.map((b) => b.qty - setQtyTolerance(b.qty, b.unit) - QTY_EPS);
  const hi = billed.map((b) => b.qty + setQtyTolerance(b.qty, b.unit) + QTY_EPS);

  /** A note as [product index, quantity] pairs: only what it carries. */
  type Node = { note: SetCandidate; parts: Array<[number, number]> };
  const index = new Map(billed.map((b, i) => [b.key, i]));
  const node = (note: SetCandidate): Node => ({
    note,
    parts: Object.entries(note.qtyByProduct).flatMap(([k, q]) => (q > 0 && index.has(k) ? [[index.get(k)!, q] as [number, number]] : [])),
  });
  // A note with other goods cannot be in a set; one with nothing received changes none.
  let open = sorted.filter((n) => !n.otherGoods).map(node).filter((n) => n.parts.length > 0);

  // What is not a choice, decided first and losslessly: a note that overshoots a product beside the
  // notes already in is out; a note the others cannot make up for is in. A monthly invoice that
  // bills every open note is settled here, however many there are.
  const inSet: Node[] = [];
  const have = billed.map(() => 0);
  const fits = (n: Node, sum: readonly number[]) => n.parts.every(([p, q]) => sum[p]! + q <= hi[p]!);
  const take = (n: Node) => {
    inSet.push(n);
    for (const [p, q] of n.parts) have[p]! += q;
  };
  const named = new Set(input.namedNumbers ?? []);
  for (const n of open.filter((x) => x.note.number != null && named.has(x.note.number))) {
    if (!fits(n, have)) return nothing;
    take(n);
  }
  open = open.filter((n) => !inSet.includes(n));
  for (let changed = true; changed; ) {
    changed = false;
    const kept = open.filter((n) => fits(n, have));
    if (kept.length < open.length) changed = true;
    open = kept;
    const reach = [...have];
    for (const n of open) for (const [p, q] of n.parts) reach[p]! += q;
    if (reach.some((r, p) => r < lo[p]!)) return nothing;
    const must = open.find((n) => n.parts.some(([p, q]) => reach[p]! - q < lo[p]!));
    if (must) {
      take(must);
      open = open.filter((n) => n !== must);
      changed = true;
    }
  }

  const best: NoteSet[] = [];
  let found = 0;
  const seen = new Set<string>();
  const keep = (chosen: readonly Node[]) => {
    const set = setOf([...inSet, ...chosen].map((n) => n.note).sort(byDate));
    const id = set.grIds.join();
    if (seen.has(id)) return;
    seen.add(id);
    found += 1;
    best.push(set);
    best.sort(
      (a, b) =>
        a.qtyMisfit - b.qtyMisfit ||
        Math.abs(a.valueGapAgorot) - Math.abs(b.valueGapAgorot) ||
        rankOf(a, rank) - rankOf(b, rank) ||
        (a.grIds.join() < b.grIds.join() ? -1 : 1),
    );
    if (best.length > MAX_FITTING_SETS) seen.delete(best.pop()!.grIds.join());
  };
  const rank = new Map(sorted.map((n, i) => [n.grId, i]));

  let searched = 0;
  let truncated = open.length > MAX_EXACT_NOTES;
  if (!truncated) {
    // Depth first: a branch ends as soon as a product overshoots, or the notes that are left
    // cannot reach it. What is left per product after each depth:
    const left: number[][] = Array.from({ length: open.length + 1 }, () => billed.map(() => 0));
    for (let i = open.length - 1; i >= 0; i--) {
      left[i] = [...left[i + 1]!];
      for (const [p, q] of open[i]!.parts) left[i]![p]! += q;
    }
    const sum = [...have];
    const chosen: Node[] = [];
    const walk = (i: number): void => {
      if (searched >= MAX_SEARCH_STEPS) {
        truncated = true;
        return;
      }
      if (i === open.length) return keep(chosen);
      searched += 1;
      const n = open[i]!;
      if (fits(n, sum)) {
        for (const [p, q] of n.parts) sum[p]! += q;
        chosen.push(n);
        walk(i + 1);
        chosen.pop();
        for (const [p, q] of n.parts) sum[p]! -= q;
      }
      if (n.parts.every(([p]) => sum[p]! + left[i + 1]![p]! >= lo[p]!)) walk(i + 1);
    };
    walk(0);
  }
  if (truncated) {
    // Too many to try them all: fill from the start of the month, and from its end. Two different
    // answers are already a question for a person.
    for (const order of [open, [...open].reverse()]) {
      const sum = [...have];
      const chosen = order.filter((n) => {
        if (!fits(n, sum)) return false;
        for (const [p, q] of n.parts) sum[p]! += q;
        return true;
      });
      if (sum.every((q, p) => q >= lo[p]!)) keep(chosen);
    }
  }

  if (best.length === 0) return { ...nothing, searched, truncated, more: truncated };
  const tied = best.filter((s) => s.qtyMisfit === best[0]!.qtyMisfit).length;
  return {
    mode: 'search',
    result: tied > 1 ? 'ambiguous' : 'exact',
    sets: best,
    searched,
    truncated,
    more: truncated || found > best.length,
  };
}

const round9 = (v: number) => Math.round(v * 1e9) / 1e9;
/** Equal sets: the one that starts earlier in the month first. */
const rankOf = (s: NoteSet, rank: ReadonlyMap<string, number>) => s.grIds.reduce((a, id) => a + (rank.get(id) ?? 0), 0);

/** The search's input from the invoice's lines and the open notes, in one unit per product. */
export function noteSetInput(args: {
  subtotalAgorot: number;
  lines: readonly InvoiceLineInput[];
  lineTexts: ReadonlyMap<string, string | null>;
  notes: readonly DeliveryNoteData[];
  listedNumbers: readonly string[];
  namedNumbers: readonly string[];
}): NoteSetInput {
  const billed = new Map<string, { key: string; unit: string; qty: number }>();
  for (const l of args.lines) {
    if (isDiscountLine(l, args.lineTexts.get(l.id) ?? null)) continue;
    const key = lineKey(l);
    const b = billed.get(key);
    const factor = b ? convFactor(l.unit, b.unit) : 1;
    // One product billed in two units that do not convert: two products, as on the notes.
    if (b && factor != null) b.qty += l.qtyBilled * factor;
    else billed.set(b ? `${key}|u:${l.unit}` : key, { key: b ? `${key}|u:${l.unit}` : key, unit: l.unit, qty: l.qtyBilled });
  }
  const candidates = args.notes.map((n): SetCandidate => {
    const qtyByProduct: Record<string, number> = {};
    let otherGoods = false;
    for (const l of n.lines) {
      if (l.qtyReceived <= 0) continue;
      const b = billed.get(productKey(l));
      const factor = b && b.qty > 0 ? convFactor(l.unit, b.unit) : null;
      if (!b || factor == null) otherGoods = true;
      else qtyByProduct[b.key] = (qtyByProduct[b.key] ?? 0) + l.qtyReceived * factor;
    }
    return { grId: n.grId, number: n.number, receivedAt: n.receivedAt, valueAgorot: noteValueAgorot(n), qtyByProduct, otherGoods };
  });
  return {
    subtotalAgorot: args.subtotalAgorot,
    billed: [...billed.values()],
    listedNumbers: args.listedNumbers,
    namedNumbers: args.namedNumbers,
    candidates,
  };
}

const lineKey = (l: InvoiceLineInput) =>
  productKey({ productId: l.productId, supplierSku: l.supplierSku ?? null, poLineId: l.id, unit: l.unit });

const lineValueAgorot = (l: { poPrice: number | null; qtyReceived: number }) =>
  l.poPrice == null ? 0 : Math.round((p4Of(l.poPrice) * l.qtyReceived) / 100);
/** Σ received × order price, each line to the agora: the note's value as the proposal prints it. */
export const noteValueAgorot = (n: Pick<DeliveryNoteData, 'lines'>) => n.lines.reduce((s, l) => s + lineValueAgorot(l), 0);

const DISCOUNT_TEXT = /הנחה|הנחת|discount/i;
/**
 * A discount line: a negative amount that is not returned goods, or a line that says so and names no
 * product. A product whose text says "אחרי הנחה" is goods.
 */
export function isDiscountLine(l: InvoiceLineInput, text: string | null): boolean {
  const goods = !!l.productId || !!l.supplierSku;
  if (l.lineTotal < 0) return !(goods && l.qtyBilled < 0);
  return !goods && !!text && DISCOUNT_TEXT.test(text);
}

// ── What the gap is made of ───────────────────────────────────────────────────

export const RESIDUAL_CAUSES = ['price', 'quantity', 'discount', 'otherMonth', 'billedTwice', 'unexplained'] as const;
export type ResidualCause = (typeof RESIDUAL_CAUSES)[number];
/** Why a closed note that a line names is not among the notes compared. */
export type OutsideReason = 'otherMonth' | 'billedTwice';

export interface ResidualLine {
  productId: string | null;
  name: string | null;
  nameEn: string | null;
  unit: string | null;
  qtyBilled: number | null;
  qtyReceived: number | null;
  /** ₪ per unit before VAT, scale 4. */
  billedPrice: number | null;
  orderPrice: number | null;
  noteNumber: string | null;
  /** Signed: + = the invoice bills more. */
  agorot: number;
}

export interface Residual {
  /** Invoice subtotal − the notes at order prices, before VAT (+ = billed more): `totals.differenceIls`. */
  gapAgorot: number;
  /** Signed agorot; the six always add up to the gap. */
  parts: Record<ResidualCause, { agorot: number; lines: ResidualLine[] }> & {
    /** `restAgorot`: what no line accounts for (the printed subtotal is not the sum of its lines). */
    unexplained: { agorot: number; lines: ResidualLine[]; restAgorot: number };
  };
  /** Notes the invoice names that have no receipt at all. Their ₪ is unknown and never estimated. */
  notInSystem: number;
}

/**
 * The gap of a proposal by cause. Per product over the whole set: the quantity part is (billed −
 * received) × order price, the price part what is left of the product's own difference. A discount
 * line is its own amount. A line of a note that is not among the notes compared is that note's cause.
 * Whatever has no order price, no note or no common unit to measure by stays "unexplained".
 *
 * A note from another month, or billed twice, that IS among the notes compared makes no gap by
 * itself (its value is on both sides), so it adds nothing here: the proposal's own review items name it.
 */
export function explainResidual(
  proposal: Pick<ConsolidatedProposal, 'totals'> & { products?: ConsolidatedProposal['products'] },
  facts: {
    lines: readonly InvoiceLineInput[];
    /** The notes of this proposal. */
    notes: readonly DeliveryNoteData[];
    lineNotes: ReadonlyMap<string, string>;
    lineTexts: ReadonlyMap<string, string | null>;
    outside: ReadonlyMap<string, OutsideReason>;
    /** Numbers with no closed receipt (not in the system, or still being counted). */
    noReceipt: ReadonlySet<string>;
    notInSystem: number;
  },
): Residual {
  const gapAgorot = ag(proposal.totals.differenceIls);
  const lines: Record<ResidualCause, ResidualLine[]> = { price: [], quantity: [], discount: [], otherMonth: [], billedTwice: [], unexplained: [] };
  const push = (cause: ResidualCause, l: ResidualLine) => {
    if (l.agorot !== 0) lines[cause].push(l);
  };
  const names = new Map((proposal.products ?? []).filter((p) => p.productId).map((p) => [p.productId!, p]));
  const inSet = new Set(facts.notes.map((n) => n.number));

  type Received = { productId: string | null; name: string | null; nameEn: string | null; unit: string; qty: number; valueAg: number; pricedQty: number; p4: number; price: number | null };
  const received = new Map<string, Received>();
  for (const n of facts.notes) {
    for (const l of n.lines) {
      const at = received.get(productKey(l));
      const factor = at ? convFactor(l.unit, at.unit) : 1;
      const key = factor == null ? `${productKey(l)}|u:${l.unit}` : productKey(l);
      const r = received.get(key) ?? { productId: l.productId, name: l.name, nameEn: l.nameEn, unit: l.unit, qty: 0, valueAg: 0, pricedQty: 0, p4: 0, price: null };
      const f = factor ?? 1;
      r.qty += l.qtyReceived * f;
      r.valueAg += lineValueAgorot(l);
      if (l.poPrice != null) {
        r.pricedQty += l.qtyReceived * f;
        r.p4 += p4Of(l.poPrice) * l.qtyReceived;
        r.price ??= p4Of(l.poPrice) / f;
      }
      received.set(key, r);
    }
  }

  type Billed = { productId: string | null; unit: string; qty: number; ag: number; text: string | null };
  const billed = new Map<string, Billed>();
  const plain = (l: InvoiceLineInput): ResidualLine => {
    const named = l.productId ? names.get(l.productId) : undefined;
    return {
      productId: l.productId,
      name: named?.name ?? facts.lineTexts.get(l.id) ?? null,
      nameEn: named?.nameEn ?? null,
      unit: l.unit,
      qtyBilled: l.qtyBilled,
      qtyReceived: null,
      billedPrice: l.unitPriceBilled,
      orderPrice: null,
      noteNumber: facts.lineNotes.get(l.id) ?? null,
      agorot: ag(l.lineTotal),
    };
  };
  for (const l of facts.lines) {
    const text = facts.lineTexts.get(l.id) ?? null;
    const number = facts.lineNotes.get(l.id);
    if (isDiscountLine(l, text)) {
      push('discount', plain(l));
      continue;
    }
    if (number && !inSet.has(number)) {
      const why = facts.outside.get(number) ?? (facts.noReceipt.has(number) ? 'unexplained' : null);
      if (why) {
        push(why, plain(l));
        continue;
      }
    }
    // The unit the product was received in, where the two convert; else a product of its own.
    const key = [lineKey(l), `${lineKey(l)}|u:${l.unit}`].find((k) => received.has(k) && convFactor(l.unit, received.get(k)!.unit) != null);
    const r = key ? received.get(key)! : null;
    const own = r ? key! : `${lineKey(l)}|only:${l.unit}`;
    const b = billed.get(own) ?? { productId: l.productId, unit: r?.unit ?? l.unit, qty: 0, ag: 0, text };
    b.qty += l.qtyBilled * (r ? convFactor(l.unit, r.unit)! : 1);
    b.ag += ag(l.lineTotal);
    billed.set(own, b);
  }

  /** Billed with nothing that converts: then the received side of that product is not "not billed" either. */
  const stranded = new Set([...billed].filter(([k, b]) => k.includes('|only:') && b.productId).map(([, b]) => b.productId!));
  for (const key of new Set([...billed.keys(), ...received.keys()])) {
    const b = billed.get(key);
    const r = received.get(key);
    const productId = r?.productId ?? b?.productId ?? null;
    const named = productId ? names.get(productId) : undefined;
    const qtyBilled = clean(b?.qty ?? 0);
    const qtyReceived = clean(r?.qty ?? 0);
    const orderP4 = r ? (r.pricedQty > 0 ? r.p4 / r.pricedQty : r.price) : null;
    const line = (agorot: number): ResidualLine => ({
      productId,
      name: r?.name ?? named?.name ?? b?.text ?? null,
      nameEn: r?.nameEn ?? named?.nameEn ?? null,
      unit: r?.unit ?? b?.unit ?? null,
      qtyBilled,
      qtyReceived: r ? qtyReceived : null,
      billedPrice: b && qtyBilled > 0 ? Math.round((b.ag * 100) / qtyBilled) / 10_000 : null,
      orderPrice: orderP4 == null ? null : Math.round(orderP4) / 10_000,
      noteNumber: null,
      agorot,
    });
    const diff = (b?.ag ?? 0) - (r?.valueAg ?? 0);
    if (orderP4 == null || (!b && productId && stranded.has(productId))) {
      push('unexplained', line(diff));
      continue;
    }
    const quantity = Math.round((orderP4 * clean(qtyBilled - qtyReceived)) / 100);
    // Every received unit has an order price: what quantity does not explain is the price, to the agora.
    const allPriced = Math.abs(r!.pricedQty - r!.qty) < QTY_EPS;
    const price = allPriced ? diff - quantity : Math.round((b?.ag ?? 0) - (orderP4 * qtyBilled) / 100);
    push('quantity', line(quantity));
    push('price', line(price));
    push('unexplained', line(diff - quantity - price));
  }

  const sum = (c: ResidualCause) => lines[c].reduce((s, l) => s + l.agorot, 0);
  for (const c of RESIDUAL_CAUSES) lines[c].sort((a, b) => Math.abs(b.agorot) - Math.abs(a.agorot));
  const part = (c: ResidualCause) => ({ agorot: sum(c), lines: lines[c] });
  const known = RESIDUAL_CAUSES.filter((c) => c !== 'unexplained').reduce((s, c) => s + sum(c), 0);
  const unexplained = gapAgorot - known;
  return {
    gapAgorot,
    parts: {
      price: part('price'),
      quantity: part('quantity'),
      discount: part('discount'),
      otherMonth: part('otherMonth'),
      billedTwice: part('billedTwice'),
      unexplained: { agorot: unexplained, lines: lines.unexplained, restAgorot: unexplained - sum('unexplained') },
    },
    notInSystem: facts.notInSystem,
  };
}

const ag = (v: number) => Math.round(v * 100);
/** Quantities are NUMERIC(…,3): drop what adding floats leaves behind. */
const clean = (q: number) => Math.round(q * 1e6) / 1e6;
