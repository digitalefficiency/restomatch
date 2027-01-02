import type { Locale } from '@/lib/i18n/config';
import { invoices } from '@/lib/i18n/messages/invoices';
import { payRun } from '@/lib/i18n/messages/payRun';
import { vat } from '@/lib/i18n/messages/vat';
import { createTranslator, type Translator } from '@/lib/i18n/translate';
import { inView, viewPlaces, walk, type PlaceRowInput, type ViewParam } from '@/lib/invoices/places';
import { ddmmyyyy, ddmmyyyyHHmm } from '@/lib/invoices/state';
import type {
  DecisionRecord,
  DetailFinding,
  DetailLine,
  GapRole,
  HistoryEvent,
  HoldReasonCode,
  InvoiceDetail,
  PayBy,
  PlaceId,
} from '@/lib/invoices/types';
import {
  actorText,
  awaitingLinkText,
  decidedByText,
  decisionLine,
  decisionReasonText,
  waiveReasonText,
  payByRemainderText,
  reasonText,
  roleWord,
} from '@/lib/invoices/words';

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

// ── The gap card's evidence (SPEC §4.5) ─────────────────────────────────────────────────────────

/** How a gap's numbers are drawn: a quantity pair, a price pair, or no pair (the amount only). */
export type GapKind = 'qty' | 'price' | 'other';

export function gapKindOf(type: string): GapKind {
  if (type.startsWith('PRICE_')) return 'price';
  if (type.startsWith('QTY_')) return 'qty';
  return 'other';
}

/**
 * What a quantity gap compares (`packages/matching/src/engine.ts`): rule 5b writes `QTY_OVER` as a block
 * (billed against received); rule 5a writes `QTY_SHORT` or `QTY_OVER` and never blocks (received
 * against ordered). The severity tells the two `QTY_OVER`s apart.
 */
export function qtyCompareOf(f: Pick<DetailFinding, 'type' | 'severity'>): 'billed' | 'received' {
  return f.type === 'QTY_OVER' && f.severity === 'block' ? 'billed' : 'received';
}

export interface QtyEvidence {
  kind: 'qty';
  /**
   * The two quantities the engine compared (`packages/matching/src/engine.ts`): `billed` — what the
   * invoice bills against what was received (its rule 5b, always a block: "חויבו 3 ק״ג יותר");
   * `received` — what was received against what was ordered (rule 5a: a shortfall, or more than the
   * order at a warning or below; it never blocks), priced at the order's price.
   */
  compare: 'billed' | 'received';
  ordered: number | null;
  received: number | null;
  billed: number | null;
  /**
   * The unit of `ordered`, `received` and the compared pair: the order's, in which the engine compares
   * (it converts kg and g, l and ml), from the gap's queue row or its finding. Without it, the invoice
   * line's unit where the engine converted nothing (billed against received), else null: no unit is
   * named rather than a wrong one.
   */
  unit: string | null;
  /** The unit of `billed`: the pair's on billed against received, the invoice line's own otherwise. */
  billedUnit: string | null;
  /**
   * Billed against received: the engine converted the billed quantity into the order's unit (kg and g,
   * l and ml). Always false on received against ordered, which compares no billed quantity.
   */
  converted: boolean;
  /** The compared pair's difference (billed less received, or received less ordered); null when unknown or nobody counted. */
  diff: number | null;
  notCounted: boolean;
}

export interface PriceEvidence {
  kind: 'price';
  /** Unit prices before VAT, in shekels as the server returns them. */
  expected: number | null;
  actual: number | null;
  qty: number | null;
  unit: string | null;
  /** The rise as a share of the expected price ("10.0% יותר"); null when it cannot be told. */
  rise: number | null;
}

export type Evidence = QtyEvidence | PriceEvidence;

/**
 * The numbers that disagree, from the invoice's own line and finding; null for a gap with no pair.
 * `orderedUnit` is the order line's unit (the queue row's, else the finding's); null when unknown.
 */
export function evidenceOf(
  line: DetailLine | null,
  f: Pick<DetailFinding, 'type' | 'severity' | 'expected' | 'actual'>,
  orderedUnit: string | null = null,
): Evidence | null {
  const kind = gapKindOf(f.type);
  if (kind === 'qty' && line) {
    // The finding carries the engine's own pair (`expected`, `actual`); the line fills a missing one.
    if (qtyCompareOf(f) === 'billed') {
      // expected = received; actual = billed, in the order's unit (the engine converts kg↔g, l↔ml).
      const received = line.notCounted ? null : (f.expected ?? line.qtyReceived ?? null);
      const billed = f.actual ?? line.qtyBilled ?? null;
      const converted = f.actual != null && line.qtyBilled != null && Math.abs(f.actual - line.qtyBilled) > 1e-9;
      const unit = orderedUnit ?? (converted ? null : (line.unit ?? null));
      return {
        kind: 'qty',
        compare: 'billed',
        ordered: line.qtyOrdered ?? null,
        received,
        billed,
        unit,
        billedUnit: unit,
        converted,
        diff: received != null && billed != null ? roundQty(billed - received) : null,
        notCounted: line.notCounted,
      };
    }
    // expected = ordered; actual = received, both in the order's unit; the bill stays in the invoice's.
    const ordered = f.expected ?? line.qtyOrdered ?? null;
    const received = line.notCounted ? null : (f.actual ?? line.qtyReceived ?? null);
    return {
      kind: 'qty',
      compare: 'received',
      ordered,
      received,
      billed: line.qtyBilled ?? null,
      unit: orderedUnit,
      billedUnit: line.unit ?? null,
      converted: false,
      diff: ordered != null && received != null ? roundQty(received - ordered) : null,
      notCounted: line.notCounted,
    };
  }
  if (kind === 'price') {
    const expected = f.expected ?? line?.expectedPrice ?? null;
    const actual = f.actual ?? line?.unitPriceBilled ?? null;
    return {
      kind: 'price',
      expected,
      actual,
      qty: line?.qtyBilled ?? null,
      unit: line?.unit ?? null,
      rise: expected != null && actual != null && expected > 0 ? (priceUnits(actual) - priceUnits(expected)) / priceUnits(expected) : null,
    };
  }
  return null;
}

/** Quantities in thousandths (the reading keeps three decimals), to stay clear of float noise. */
const roundQty = (q: number) => Math.round(q * 1000) / 1000;
/** Unit prices in price units (1/100 agora, the money domain's scale-4), as integers. */
const priceUnits = (p: number) => Math.round(p * 10000);

export interface Arithmetic {
  qty: number;
  unit: string | null;
  /** The unit price the quantity multiplies, in shekels (a price gap: the rise per unit). */
  unitPrice: number;
}

/**
 * The arithmetic beside the amount ("3 ק״ג × ₪12.90"), only when it gives the gap's own amount to the
 * agora (half up, as the money domain rounds a price × quantity): the screen never prints a sum that
 * disagrees with the server's figure. Integer price units and thousandths, never float money.
 */
export function arithmeticOf(ev: Evidence | null, line: DetailLine | null, deltaAgorot: number | null): Arithmetic | null {
  if (!ev || deltaAgorot == null || deltaAgorot === 0) return null;
  let qty: number | null = null;
  let units: number | null = null;
  if (ev.kind === 'qty') {
    // Billed against received: at the billed price (not when the unit was converted: that price is per the
    // invoice's unit); received against ordered: at the order's price, per the order's unit like the pair.
    // The gate below drops a product that does not give the gap's amount.
    const price = ev.compare === 'billed' ? (ev.converted ? null : line?.unitPriceBilled) : line?.expectedPrice;
    if (ev.diff == null || price == null) return null;
    qty = Math.abs(ev.diff);
    units = priceUnits(price);
  } else {
    if (ev.expected == null || ev.actual == null || ev.qty == null) return null;
    qty = ev.qty;
    units = Math.abs(priceUnits(ev.actual) - priceUnits(ev.expected));
  }
  if (!(qty > 0) || !(units > 0)) return null;
  const milli = Math.round(qty * 1000);
  const agorot = Math.round((milli * units) / 100_000);
  if (agorot !== Math.abs(deltaAgorot)) return null;
  return { qty, unit: ev.unit, unitPrice: units / 10000 };
}

// ── The cards: one per open gap of the desk's row set, decided ones after them ─────────────────

export interface CardRef {
  id: string;
  open: boolean;
}

/**
 * The cards and their order (SPEC §4.5, §8 point 11): the open gaps are the queue's own rows, in the
 * shared order the caller gives (`orderGaps`, INV-00), so the ₪0 twin is never a card and the count
 * equals the desk's; a decided gap stays as a calm card after them, newest decision first. `kept` is
 * the order the visit first drew: a card decided in place keeps its slot until the next load, and a
 * gap that is new appears after the cards already drawn.
 */
export function cardOrder(
  openIds: readonly string[],
  decided: ReadonlyArray<{ id: string; at: Date | string }>,
  kept: readonly string[] | null,
): CardRef[] {
  const openSet = new Set(openIds);
  const decidedByTime = [...decided].sort((a, b) => +new Date(b.at) - +new Date(a.at)).map((d) => d.id);
  const fresh = [...openIds, ...decidedByTime.filter((id) => !openSet.has(id))];
  if (!kept) return fresh.map((id) => ({ id, open: openSet.has(id) }));
  const present = new Set(fresh);
  const order = [...kept.filter((id) => present.has(id)), ...fresh.filter((id) => !kept.includes(id))];
  return order.map((id) => ({ id, open: openSet.has(id) }));
}

/** Every decided gap of the invoice (a person's decision, as `invoices.detail` returns it). */
export function decidedGaps(d: Pick<InvoiceDetail, 'lines' | 'headerFindings'>): Array<{ id: string; at: Date | string; decision: DecisionRecord }> {
  const all = [...d.lines.flatMap((l) => l.findings), ...d.headerFindings];
  return all.filter((f) => f.decision != null).map((f) => ({ id: f.id, at: f.decision!.at, decision: f.decision! }));
}

// ── The header and the stepping (SPEC §4.3, WORKPLAN S4) ───────────────────────────────────────────

/** The places of invoices with an open gap of a role: walking one of them, the place line says "שנמצא בהן פער". */
const GAP_PLACES: readonly PlaceId[] = ['r-owner', 'r-manager', 'r-bookkeeper'];

export interface PlacePosition {
  /** The invoice's place among the walked invoices, from 1. */
  index: number;
  total: number;
  prevId: string | null;
  nextId: string | null;
  /** The walked invoices are a place of invoices with a gap: the line ends "שנמצא בהן פער". */
  gaps: boolean;
}

/**
 * Where the invoice stands among the invoices `[` and `]` walk: the rows of the view the person came
 * from, in the list's order (INV-00's `walk`), or the whole month when the invoice is not in that view.
 * Null when the invoice is not among the month's rows (no place to say, nothing to step to).
 */
export function placeOf(rows: readonly PlaceRowInput[], viewer: GapRole, view: ViewParam | null, currentId: string): PlacePosition | null {
  const w = walk(rows, viewer, view, currentId);
  if (w.index < 0) return null;
  const row = rows.find((r) => r.id === currentId);
  const places = viewPlaces(row && inView(row, view) ? view : null);
  const gaps = places != null && places.length > 0 && places.every((p) => GAP_PLACES.includes(p));
  return { index: w.index + 1, total: w.total, prevId: w.prevId, nextId: w.nextId, gaps };
}

/**
 * Whether the phone's dock stands (the amount, its caption and the action): on a phone, outside the
 * reading correction, for the screen's current open gap when the viewer may act on it, unless a slot
 * hid it (`screen.hideDock`, for INV-05's sheet).
 */
export function dockShown(s: { wide: boolean; editing: boolean; canAct: boolean; hidden: boolean }): boolean {
  return !s.wide && !s.editing && s.canAct && !s.hidden;
}

export interface StepKey {
  code: string;
  ctrlKey: boolean;
  metaKey: boolean;
  altKey: boolean;
}

/**
 * Which way a key steps (`KeyboardEvent.code`, so a Hebrew layout works): `[` to the previous invoice,
 * `]` to the next. Silent with a modifier, while typing, while the whole-screen dialog is open and when
 * the person switched single keys off.
 */
export function stepAction(e: StepKey, s: { typing: boolean; singleKeys: boolean; dialogOpen: boolean }): 'prev' | 'next' | null {
  if (e.ctrlKey || e.metaKey || e.altKey || s.typing || !s.singleKeys || s.dialogOpen) return null;
  if (e.code === 'BracketLeft') return 'prev';
  if (e.code === 'BracketRight') return 'next';
  return null;
}

/**
 * The invoice a step goes to, for the keys and for the two buttons alike: none at an end, and none while
 * the stepping is held (`screen.holdStep(true)`, S7).
 */
export function stepTarget(dir: 'prev' | 'next' | null, place: Pick<PlacePosition, 'prevId' | 'nextId'> | null, held: boolean): string | null {
  if (!dir || !place || held) return null;
  return dir === 'prev' ? place.prevId : place.nextId;
}

/** A calendar day 'YYYY-MM-DD' as dd.MM.yyyy (both locales), with no time zone to move it. */
export function calendarDay(date: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  return m ? `${m[3]}.${m[2]}.${m[1]}` : '';
}

export interface HeaderFacts {
  /** "סכום החשבונית", including VAT, integer agorot; null when unknown or not to be shown (never ₪0). */
  totalAgorot: number | null;
  /** "לתשלום עד": the pay run's own date and its quiet remainder; null when there is no date to pay by. */
  payBy: { date: string; remainder: string | null } | null;
}

/**
 * The money facts of the header (SPEC §4.3): the total with "כולל מע״מ", and "לתשלום עד" with "נותרו N
 * ימים" counted by the restaurant's calendar day (`timeZone`), or "באיחור". A paid invoice keeps its date and loses
 * the remainder; a page included in another invoice is not paid on its own, so it has no date to pay by.
 */
export function headerFacts(
  d: Pick<InvoiceDetail, 'totalInclVatAgorot' | 'payBy' | 'state'> & { confirmedCopy?: boolean; notPurchase?: boolean },
  now: Date,
  locale: Locale,
  timeZone: string,
): HeaderFacts {
  const payBy: PayBy | null = d.state === 'included' || d.confirmedCopy || d.notPurchase ? null : d.payBy;
  return {
    totalAgorot: d.totalInclVatAgorot ?? null,
    payBy: payBy
      ? { date: calendarDay(payBy.date), remainder: d.state === 'paid' ? null : payByRemainderText(payBy, now, locale, timeZone) }
      : null,
  };
}

// ── The payment block (SPEC §4.6) ──────────────────────────────────────────────────────────────────

type InvoicesT = Translator<(typeof invoices)['he']>;
type PayRunT = Translator<(typeof payRun)['he']>;
const payRunTranslators = new Map<Locale, PayRunT>();
/** The pay run's own words for a hold it already names (SPEC §4.6: "that reason, in today's words"). */
function payRunTr(locale: Locale): PayRunT {
  let t = payRunTranslators.get(locale);
  if (!t) {
    t = createTranslator(locale, payRun);
    payRunTranslators.set(locale, t);
  }
  return t;
}
const translators = new Map<Locale, InvoicesT>();
function tr(locale: Locale): InvoicesT {
  let t = translators.get(locale);
  if (!t) {
    t = createTranslator(locale, invoices);
    translators.set(locale, t);
  }
  return t;
}

export interface PaymentWords {
  /** "בהשהיה" (a grey pill with a clock), "ניתן לשלם" (a quiet word), paid or being read; null when unknown. */
  status: { key: 'held' | 'payable' | 'paid' | 'reading'; text: string; pill: boolean } | null;
  /** The one sentence under the status, or null. */
  line: string | null;
  /**
   * The check of the lines (no percentage) and the allocation line: `ok` draws a calm tick; a check that
   * failed, or a number that is missing, waits for an action and draws an amber dot (SPEC §2.3).
   */
  checks: Array<{ key: 'lines' | 'allocation'; text: string; ok: boolean }>;
}

/**
 * What a hold reason says in the block's own line. A reason another part of the screen says in full is
 * said there only: the held-reasons note (`awaiting_review`) and the VAT note or the allocation field
 * (`missing_allocation`). The two holds of pull request 190, a page open in the inbox (`page_question`)
 * and an invoice included in another (`included_in`), are said briefly here too (SPEC §4.6: such an
 * invoice is held and never reads "ניתן לשלם"); the note and the header's link say the rest. The
 * decision alone has its own sentence (`onlyOpenGap`).
 */
function holdReasonText(code: HoldReasonCode, consolidated: boolean, locale: Locale, releases: boolean): string | null {
  const t = tr(locale);
  switch (code) {
    case 'decision':
      return t('screen.payment.reason.decision');
    case 'duplicate':
      return t('state.held_duplicate');
    case 'pending_link':
      return awaitingLinkText(consolidated, locale, releases);
    case 'awaiting_count':
      return t('state.awaiting_count');
    case 'awaiting_question':
      return payRunTr(locale)('holdShort.awaitingQuestion');
    case 'note_billed_twice':
      return payRunTr(locale)('holdShort.noteBilledTwice');
    case 'page_question':
      return t('screen.payment.reason.pageQuestion');
    case 'included_in':
      return t('screen.payment.reason.includedIn');
    case 'awaiting_review':
    case 'missing_allocation':
      return null;
    default: {
      // A new hold of the pay run must choose its words here.
      const unworded: never = code;
      void unworded;
      return null;
    }
  }
}

/**
 * The words of the payment block, from the pay run's own facts (`invoices.detail.payment`, INV-00):
 * - held: "ההחלטה על הפער תשחרר את החשבונית לתשלום." only when the open gap is the only reason
 *   (`onlyOpenGap`); otherwise the reasons not said elsewhere on the screen;
 * - payable with no open gap: "אין פער פתוח, והחשבונית בין אלה שניתן לשלם.";
 * - the check with no percentage (an invoice with no VAT never reads "18%"); none before a match;
 * - the allocation line: "not required", the number or "missing", only where the allocation field is
 *   not mounted (where it is, the field says them, and stays right the moment it saves).
 */
export function paymentWords(
  d: Pick<InvoiceDetail, 'payment' | 'allocation' | 'reconciliation' | 'queueOpenCount' | 'consolidated'>,
  opts: { fieldMounted: boolean; locale: Locale; releases?: boolean },
): PaymentWords {
  const t = tr(opts.locale);
  const p = d.payment;
  const status: PaymentWords['status'] = !p
    ? null
    : p.status === 'held'
      ? { key: 'held', text: t('screen.payment.held'), pill: true }
      : p.status === 'payable'
        ? { key: 'payable', text: t('screen.payment.payable'), pill: false }
        : p.status === 'paid'
          ? { key: 'paid', text: t('state.paid'), pill: false }
          : { key: 'reading', text: t('state.in_ocr'), pill: true };

  let line: string | null = null;
  if (p?.status === 'held') {
    line = p.onlyOpenGap
      ? t('screen.payment.onlyOpenGap')
      : p.reasons.map((r) => holdReasonText(r, d.consolidated, opts.locale, opts.releases ?? false)).filter((x): x is string => !!x).join(' · ') || null;
  } else if (p?.status === 'payable' && (d.queueOpenCount ?? 0) === 0) {
    line = t('screen.payment.nothingHolds');
  }

  const checks: PaymentWords['checks'] = [];
  const r = d.reconciliation;
  if (r) {
    const key = r.linesMatchSubtotal ? (r.vatMatches ? 'ok' : 'vatOff') : r.vatMatches ? 'linesOff' : 'bothOff';
    checks.push({ key: 'lines', text: t(`screen.payment.check.${key}`), ok: key === 'ok' });
  }
  const a = d.allocation;
  if (a) {
    const has = !a.missing && !!a.number;
    const text = opts.fieldMounted
      ? null
      : !a.required
        ? createTranslator(opts.locale, vat)('field.notRequired')
        : has
          ? t('screen.payment.allocation.number', { number: a.number! })
          : t('screen.payment.allocation.missing');
    if (text) checks.push({ key: 'allocation', text, ok: !a.required || has });
  }
  return { status, line, checks };
}

// ── The lines by the three documents (SPEC §4.7) ──────────────────────────────────────────────────

/** How a line with a gap is drawn: tinted by the open gap's level, grey once its gaps are decided. */
export type LineHit = 'block' | 'warn' | 'done';

export interface LineRow {
  line: DetailLine;
  /** The line holds a gap of the screen (an open queue row or a decided gap); null: no gap. */
  hit: LineHit | null;
  /**
   * The cells that disagree, as the engine compared them: received and billed (a bill for more than was
   * received), ordered and received (a delivery short of the order, or over it), the two prices.
   */
  off: { ordered: boolean; received: boolean; billed: boolean; price: boolean };
  /** "פער לפני מע״מ": the line's gaps before VAT, integer agorot; null with none (never ₪0). */
  gapAgorot: number | null;
}

/**
 * The rows of the lines table: every line of the invoice, each with its gap state. A gap is one of the
 * screen's cards — an open row of the desk's queue (`open`, by id, with its level) or a decided gap
 * (`decided`) — so the ₪0 twin and a finding the engine closed by itself never tint a row. An open
 * blocking gap wins over a warning, and either over a decided one.
 */
export function lineRows(
  d: Pick<InvoiceDetail, 'lines'>,
  open: ReadonlyMap<string, 'block' | 'warn' | 'info'>,
  decided: ReadonlySet<string>,
): LineRow[] {
  return d.lines.map((line) => {
    const gaps = line.findings.filter((f) => open.has(f.id) || decided.has(f.id));
    const levels = gaps.map((f) => open.get(f.id)).filter((x): x is 'block' | 'warn' | 'info' => x != null);
    const hit: LineHit | null = levels.includes('block') ? 'block' : levels.length > 0 ? 'warn' : gaps.length > 0 ? 'done' : null;
    const qtyGaps = gaps.filter((f) => gapKindOf(f.type) === 'qty');
    const billedVsReceived = qtyGaps.some((f) => qtyCompareOf(f) === 'billed');
    const receivedVsOrdered = qtyGaps.some((f) => qtyCompareOf(f) === 'received');
    const sum = gaps.reduce((n, f) => n + (f.basis === 'excl' && f.deltaAgorot ? Math.abs(f.deltaAgorot) : 0), 0);
    return {
      line,
      hit,
      off: {
        ordered: receivedVsOrdered,
        received: qtyGaps.length > 0,
        billed: billedVsReceived,
        price: gaps.some((f) => gapKindOf(f.type) === 'price'),
      },
      gapAgorot: sum > 0 ? sum : null,
    };
  });
}

/**
 * Which rows the table shows: the lines with a gap by default (SPEC §4.7), and every line once the
 * person asks for it, or by default for the bookkeeper at a desk. With no gap line, or nothing but gap
 * lines, there is nothing to choose: every line, and no switch.
 */
export function visibleLines(rows: readonly LineRow[], all: boolean): { shown: LineRow[]; hidden: number; switchable: boolean } {
  const gapRows = rows.filter((r) => r.hit != null);
  const switchable = gapRows.length > 0 && gapRows.length < rows.length;
  const shown = !switchable || all ? [...rows] : gapRows;
  return { shown, hidden: rows.length - shown.length, switchable };
}

/**
 * The line a link names (`#line-<id>`, from the desk and the leak proof), or null. A broken link (a
 * stray "%") names no line: it must never throw, since the screen would give way to the error page.
 */
export function lineIdOfHash(hash: string): string | null {
  const m = /^#line-(.+)$/.exec(hash);
  if (!m) return null;
  try {
    return decodeURIComponent(m[1]!);
  } catch {
    return null;
  }
}

// ── What happened ("מה קרה עם החשבונית", SPEC §4.8) ───────────────────────────────────────────────

export interface HistoryItem {
  key: string;
  /** dd.MM.yyyy · HH:mm on the restaurant's clock; '' when the product does not know when. */
  at: string;
  text: string;
  /** The role beside the act ("בעלים", "המערכת"), never a name; null when nobody is recorded. */
  by: string | null;
  /** The person reading did it ("אתם"): a flag, never a name. */
  byYou: boolean;
  /** The line under it: the rule's sentence, or the reason the person gave. */
  why: string | null;
}

/** An event's identity across two reads of the history (what is new since the screen first drew it). */
export function historyKey(e: Pick<HistoryEvent, 'kind' | 'at' | 'gapId'>): string {
  return `${e.kind}|${e.gapId ?? ''}|${e.at ? new Date(e.at).toISOString() : ''}`;
}

/**
 * Each event of `invoices.history` (newest first, as INV-00 returns it) in words, with a role beside
 * every act and never a name: INV-00's role words, its decision line ("נוסף לבקשת הזיכוי, ₪38.70 לפני
 * מע״מ") and "בעלים, במקום הניהול" when the owner decided another role's gap, the rule's sentence under
 * a routing, the person's reason under a decision.
 */
export function historyItems(events: readonly HistoryEvent[], locale: Locale, timeZone: string): HistoryItem[] {
  const t = tr(locale);
  return events.map((e) => {
    const base = {
      key: historyKey(e),
      at: e.at ? ddmmyyyyHHmm(e.at, locale, timeZone) : '',
      by: actorText(e.by, locale),
      byYou: e.byYou,
      why: null as string | null,
    };
    switch (e.kind) {
      case 'order_sent':
        return { ...base, text: t('screen.history.orderSent') };
      case 'goods_received':
        return { ...base, text: t(e.counted ? 'screen.history.receivedCounted' : 'screen.history.received') };
      case 'invoice_read':
        return { ...base, text: t(`screen.history.read.${e.source}`) };
      case 'checked':
        return {
          ...base,
          text: e.noOrder
            ? e.gapsFound > 0
              ? t('screen.history.checkedCount', { count: e.gapsFound })
              : t('screen.history.checkedCountNone')
            : e.gapsFound > 0
              ? t('screen.history.checked', { count: e.gapsFound })
              : t(e.cameShort ? 'screen.history.checkedShort' : 'screen.history.checkedNone'),
        };
      case 'routed':
        return {
          ...base,
          text: t('screen.history.routed', { role: roleWord(e.role, 'to', locale) }),
          why: reasonText({ reason: e.reason, passedOn: null }, locale),
        };
      case 'passed_on':
        return { ...base, text: t('screen.history.passedOn', { role: roleWord('owner', 'to', locale) }) };
      case 'decided':
        return {
          ...base,
          text: decisionLine(e.decision, locale) ?? t('screen.history.decided'),
          by: decidedByText(e.decision, locale) ?? base.by,
          why: decisionReasonText(e.decision, locale),
        };
      case 'undone':
        return { ...base, text: t(e.undid === 'decision' ? 'screen.history.undoneDecision' : 'screen.history.undonePassOn') };
      case 'set_checked':
        return { ...base, text: t('screen.history.setChecked') };
      case 'set_undone':
        return { ...base, text: t('screen.history.setUndone') };
      case 'released':
        return { ...base, text: t('screen.history.released'), why: waiveReasonText(e, locale) };
      case 'release_undone':
        return { ...base, text: t('screen.history.releaseUndone') };
      case 'marked_paid':
        return {
          ...base,
          text: e.past
            ? t('screen.history.markedPaidPast')
            : e.paidOn
              ? t('screen.history.markedPaidOn', { date: ddmmyyyy(`${e.paidOn}T12:00:00Z`, locale, timeZone) })
              : t('screen.history.markedPaid'),
        };
      case 'unmarked_paid':
        return { ...base, text: t('screen.history.unmarkedPaid'), why: e.reasonText };
      default: {
        const unworded: never = e;
        void unworded;
        return { ...base, text: '' };
      }
    }
  });
}

export interface ChainNode {
  key: 'po' | 'gr' | 'invoice' | 'claim';
  /** The document's own detail under its name: a reference or a day; for the credit request, opened or none. */
  sub: string | null;
  href: string | null;
  here: boolean;
  off: boolean;
}

/**
 * The phone's chain "המסמכים שנבדקו" (SPEC §4.8): the order (its reference), the receipt (its day), this
 * invoice (its day) and the credit request — opened (today, or on its day) when a decision put a gap in
 * it, else none.
 */
export function chainOf(
  d: Pick<InvoiceDetail, 'match' | 'orderSentAt' | 'invoiceDate' | 'supplierId' | 'lines' | 'headerFindings'>,
  now: Date,
  locale: Locale,
  timeZone: string,
): ChainNode[] {
  const t = tr(locale);
  const m = d.match;
  const credit = decidedGaps(d)
    .filter((g) => g.decision.result === 'credit')
    .sort((a, b) => +new Date(b.at) - +new Date(a.at))[0];
  const claimSub = credit
    ? ddmmyyyy(credit.at, locale, timeZone) === ddmmyyyy(now, locale, timeZone)
      ? t('screen.chain.claimToday')
      : t('screen.chain.claimOn', { date: ddmmyyyy(credit.at, locale, timeZone) })
    : t('cockpit.flow.missing');
  return [
    {
      key: 'po',
      sub: m?.poRef ?? (d.orderSentAt ? ddmmyyyy(d.orderSentAt, locale, timeZone) : null),
      href: m?.poId && !m.walkIn ? `/dashboard/orders/${m.poId}` : null,
      here: false,
      off: !m?.poId || m.walkIn === true,
    },
    {
      key: 'gr',
      sub: m?.grReceivedAt ? ddmmyyyy(m.grReceivedAt, locale, timeZone) : null,
      href: m?.grId && m.poId ? `/dashboard/receiving/${m.poId}` : null,
      here: false,
      off: !m?.grId,
    },
    { key: 'invoice', sub: d.invoiceDate ? ddmmyyyy(d.invoiceDate, locale, timeZone) : null, href: null, here: true, off: false },
    {
      key: 'claim',
      sub: claimSub,
      href: credit && d.supplierId ? `/dashboard/leaks/claims?sup=${d.supplierId}` : null,
      here: false,
      off: !credit,
    },
  ];
}
