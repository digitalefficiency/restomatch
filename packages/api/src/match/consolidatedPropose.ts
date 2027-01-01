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
/** Two sets this close fit equally: quantities have three decimals, and adding them as floats leaves less than this. */
export const MISFIT_TIE = 1e-10;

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
  /** Received per billed product, in the invoice's unit for it. On a named note: only what its own lines do not bill. */
  qtyByProduct: Readonly<Record<string, number>>;
  /** It carries goods the invoice does not bill (or bills in a unit that does not convert). */
  otherGoods: boolean;
}

export interface NoteSetInput {
  subtotalAgorot: number;
  /** What is searched: the lines that name no note. A line that names one is compared with that note. */
  billed: ReadonlyArray<{ key: string; unit: string; qty: number }>;
  /** The numbers the invoice lists. When it lists any, the candidates are the listed notes found. */
  listedNumbers: readonly string[];
  /** Numbers the invoice's lines name: these notes are always in the set, whatever else they hold. */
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
  /**
   * exact: one best set, every other tried · ambiguous: two or more fit equally well, or the search
   * was cut · none: no set covers the invoice (`sets` may still hold the notes that were found,
   * when a listed or named number has no note to compare).
   */
  result: NoteSetResult;
  sets: NoteSet[];
  /** Steps the search took (0: nothing was left to choose). */
  searched: number;
  /** The search was cut at a cap: other sets may fit. */
  truncated: boolean;
  /** There are, or may be, fitting sets beyond the ones returned. */
  more: boolean;
  /** Listed and named numbers with no note to compare. */
  absent: number;
}

/** Date order, then id: the one order everything here runs in. */
const byDate = (a: SetCandidate, b: SetCandidate) =>
  a.receivedAt.getTime() - b.receivedAt.getTime() || (a.grId < b.grId ? -1 : a.grId > b.grId ? 1 : 0);

export function proposeNoteSets(input: NoteSetInput): NoteSetProposal {
  const sorted = [...input.candidates].sort(byDate);
  const billed = input.billed.filter((b) => b.qty > 0);
  const numbers = new Set(sorted.map((n) => n.number));
  const namedNumbers = new Set(input.namedNumbers ?? []);
  const absent = [...new Set([...input.listedNumbers, ...namedNumbers])].filter((n) => !numbers.has(n)).length;
  const isNamed = (n: SetCandidate) => n.number != null && namedNumbers.has(n.number);
  // What the named notes bring beside their own lines counts where it fits; else it is their gap.
  const extra = billed.map((b) => {
    const q = sorted.filter(isNamed).reduce((t, n) => t + (n.qtyByProduct[b.key] ?? 0), 0);
    return q <= b.qty + setQtyTolerance(b.qty, b.unit) + QTY_EPS ? q : 0;
  });
  const setOf = (notes: readonly SetCandidate[]): NoteSet => ({
    grIds: notes.map((n) => n.grId),
    qtyMisfit: round12(
      billed.reduce((s, b, i) => s + Math.abs(b.qty - notes.reduce((q, n) => q + (isNamed(n) ? 0 : (n.qtyByProduct[b.key] ?? 0)), extra[i]!)) / b.qty, 0),
    ),
    valueGapAgorot: input.subtotalAgorot - notes.reduce((s, n) => s + n.valueAgorot, 0),
  });

  if (input.listedNumbers.length > 0) {
    return {
      mode: 'listed',
      result: absent === 0 && sorted.length > 0 ? 'exact' : 'none',
      sets: sorted.length > 0 ? [setOf(sorted)] : [],
      searched: 0,
      truncated: false,
      more: false,
      absent,
    };
  }

  const nothing: NoteSetProposal = { mode: 'search', result: 'none', sets: [], searched: 0, truncated: false, more: false, absent };
  const lo = billed.map((b) => b.qty - setQtyTolerance(b.qty, b.unit) - QTY_EPS);
  const hi = billed.map((b) => b.qty + setQtyTolerance(b.qty, b.unit) + QTY_EPS);

  /** A note as [product index, quantity] pairs: only what it carries. */
  type Node = { note: SetCandidate; parts: Array<[number, number]> };
  const index = new Map(billed.map((b, i) => [b.key, i]));
  const node = (note: SetCandidate): Node => ({
    note,
    parts: Object.entries(note.qtyByProduct).flatMap(([k, q]) => (q > 0 && index.has(k) ? [[index.get(k)!, q] as [number, number]] : [])),
  });
  // A named note is in. Any other with other goods cannot be in a set; one with nothing received changes none.
  const inSet: Node[] = sorted.filter(isNamed).map((note) => ({ note, parts: [] }));
  let open = sorted.filter((n) => !isNamed(n) && !n.otherGoods).map(node).filter((n) => n.parts.length > 0);

  // What is not a choice, decided first and losslessly: a note that overshoots a product beside the
  // notes already in is out; a note the others cannot make up for is in. A monthly invoice that
  // bills every open note is settled here, however many there are.
  const have = [...extra];
  const fits = (n: Node, sum: readonly number[]) => n.parts.every(([p, q]) => sum[p]! + q <= hi[p]!);
  const take = (n: Node) => {
    inSet.push(n);
    for (const [p, q] of n.parts) have[p]! += q;
  };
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
    if (set.grIds.length === 0) return; // no note covers nothing
    const id = set.grIds.join();
    if (seen.has(id)) return;
    seen.add(id);
    found += 1;
    best.push(set);
    best.sort(
      (a, b) =>
        byMisfit(a, b) ||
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
  return {
    mode: 'search',
    result: resultOf(best, truncated, absent),
    sets: best,
    searched,
    truncated,
    more: truncated || found > best.length,
    absent,
  };
}

const round12 = (v: number) => Math.round(v * 1e12) / 1e12;
/** The closer set first; 0 when the two are equally close. */
export const byMisfit = (a: NoteSet, b: NoteSet) => (Math.abs(a.qtyMisfit - b.qtyMisfit) <= MISFIT_TIE ? 0 : a.qtyMisfit - b.qtyMisfit);
/** Of sets found by searching, the best first. A cut search never knows that its best is the only one. */
export function resultOf(sets: readonly NoteSet[], truncated: boolean, absent: number): NoteSetResult {
  if (sets.length === 0) return 'none';
  if (truncated || (sets.length > 1 && byMisfit(sets[0]!, sets[1]!) === 0)) return 'ambiguous';
  return absent > 0 ? 'none' : 'exact';
}
/** Equal sets: the one that starts earlier in the month first. */
const rankOf = (s: NoteSet, rank: ReadonlyMap<string, number>) => s.grIds.reduce((a, id) => a + (rank.get(id) ?? 0), 0);

/** The search's input from the invoice's lines and the open notes, in one unit per product. */
export function noteSetInput(args: {
  subtotalAgorot: number;
  lines: readonly InvoiceLineInput[];
  lineTexts: ReadonlyMap<string, string | null>;
  /** The note each line names, if it names one. */
  lineNotes: ReadonlyMap<string, string>;
  notes: readonly DeliveryNoteData[];
  listedNumbers: readonly string[];
  namedNumbers: readonly string[];
}): NoteSetInput {
  const own = ownLines(args.lines, args.lineNotes, args.lineTexts);
  const billed = new Map<string, { key: string; unit: string; qty: number }>();
  for (const l of args.lines) {
    if (args.lineNotes.has(l.id) || isDiscountLine(l, args.lineTexts.get(l.id) ?? null)) continue;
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
      if (l.qtyReceived <= 0 || (n.number && own.has(ownKey(n.number, productKey(l))))) continue;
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

const ownKey = (number: string, key: string) => `#${number}|${key}`;
/** The products that lines naming a note bill on it: compared there, and nowhere else. */
function ownLines(lines: readonly InvoiceLineInput[], lineNotes: ReadonlyMap<string, string>, lineTexts: ReadonlyMap<string, string | null>) {
  return new Set(
    lines.flatMap((l) => {
      const number = lineNotes.get(l.id);
      return number && !isDiscountLine(l, lineTexts.get(l.id) ?? null) ? [ownKey(number, lineKey(l))] : [];
    }),
  );
}

const lineValueAgorot = (l: { poPrice: number | null; qtyReceived: number }) =>
  l.poPrice == null ? 0 : Math.round((p4Of(l.poPrice) * l.qtyReceived) / 100);
/** Σ received × order price, each line to the agora: the note's value as the proposal prints it. */
export const noteValueAgorot = (n: Pick<DeliveryNoteData, 'lines'>) => n.lines.reduce((s, l) => s + lineValueAgorot(l), 0);

const DISCOUNT_TEXT = /^\s*(?:הנחה|הנחת|discount)/i;
/**
 * A discount line takes money off: a negative amount that is not returned goods (a negative quantity,
 * unless the line names no product and its text opens with "הנחה"). A positive amount never is one.
 */
export function isDiscountLine(l: InvoiceLineInput, text: string | null): boolean {
  const says = !l.productId && !l.supplierSku && !!text && DISCOUNT_TEXT.test(text);
  return says ? l.lineTotal <= 0 : l.lineTotal < 0 && l.qtyBilled >= 0;
}

// ── What the gap is made of ───────────────────────────────────────────────────

export const RESIDUAL_CAUSES = ['price', 'quantity', 'discount', 'otherMonth', 'billedTwice', 'unexplained'] as const;
export type ResidualCause = (typeof RESIDUAL_CAUSES)[number];
/** Why a note that the invoice names is not among the notes compared. */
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
 * line is its own amount. A line that names its note is compared with that note and no other; when that
 * note is not among the notes compared, the whole line is that note's cause. Whatever has no order price, no note or no common unit to measure by stays "unexplained".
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
    /** Why a named note is not among them. One with no reason (no closed receipt) stays "unexplained". */
    outside: ReadonlyMap<string, OutsideReason>;
    /** Notes the invoice lists, and no line names, that another invoice bills: their value is billed twice. */
    twice?: readonly DeliveryNoteData[];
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
  const own = ownLines(facts.lines, facts.lineNotes, facts.lineTexts);
  const twice = facts.twice ?? [];
  // Their goods answer the lines, as the other listed notes' do; what they come to is the cause.
  for (const n of [...facts.notes, ...twice]) {
    for (const l of n.lines) {
      const mine = n.number ? ownKey(n.number, productKey(l)) : '';
      const base = own.has(mine) ? mine : productKey(l);
      const at = received.get(base);
      const factor = at ? convFactor(l.unit, at.unit) : 1;
      const key = factor == null ? `${base}|u:${l.unit}` : base;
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

  for (const n of twice) {
    push('billedTwice', { productId: null, name: null, nameEn: null, unit: null, qtyBilled: null, qtyReceived: null, billedPrice: null, orderPrice: null, noteNumber: n.number, agorot: noteValueAgorot(n) });
  }

  type Billed = { base: string; number: string | null; productId: string | null; unit: string; qty: number; ag: number; text: string | null };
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
      push(facts.outside.get(number) ?? 'unexplained', plain(l));
      continue;
    }
    const base = number ? ownKey(number, lineKey(l)) : lineKey(l);
    // The unit the product was received in, where the two convert; else a product of its own.
    const key = [base, `${base}|u:${l.unit}`].find((k) => received.has(k) && convFactor(l.unit, received.get(k)!.unit) != null);
    const r = key ? received.get(key)! : null;
    const bucket = r ? key! : `${base}|only:${l.unit}`;
    const b = billed.get(bucket) ?? { base, number: number ?? null, productId: l.productId, unit: r?.unit ?? l.unit, qty: 0, ag: 0, text };
    b.qty += l.qtyBilled * (r ? convFactor(l.unit, r.unit)! : 1);
    b.ag += ag(l.lineTotal);
    billed.set(bucket, b);
  }

  // A product billed in a unit that does not convert to the one it was received in: how much of it is
  // quantity and how much price is not known, so its whole difference is one line, not explained.
  for (const base of new Set([...billed].filter(([k]) => k.includes('|only:')).map(([, b]) => b.base))) {
    const ofBase = (k: string) => k === base || k.startsWith(`${base}|u:`) || k.startsWith(`${base}|only:`);
    const bs = [...billed].filter(([k]) => ofBase(k));
    const rs = [...received].filter(([k]) => ofBase(k));
    if (rs.length === 0) continue;
    const r = rs[0]![1];
    push('unexplained', {
      productId: r.productId,
      name: r.name,
      nameEn: r.nameEn,
      unit: null,
      qtyBilled: null,
      qtyReceived: null,
      billedPrice: null,
      orderPrice: null,
      noteNumber: bs[0]![1].number,
      agorot: bs.reduce((t, [, b]) => t + b.ag, 0) - rs.reduce((t, [, x]) => t + x.valueAg, 0),
    });
    for (const [k] of bs) billed.delete(k);
    for (const [k] of rs) received.delete(k);
  }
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
      noteNumber: b?.number ?? null,
      agorot,
    });
    const diff = (b?.ag ?? 0) - (r?.valueAg ?? 0);
    if (orderP4 == null) {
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
