import { TRPCError } from '@trpc/server';
import { z } from 'zod';
import {
  and,
  asc,
  desc,
  discrepancies,
  eq,
  goodsReceipts,
  grLines,
  poLines,
  ingestDocuments,
  inArray,
  invoiceLines,
  invoices,
  matchRuns,
  products,
  purchaseOrders,
  restaurants,
  sql,
  suppliers,
  type UserRole,
} from '@restomatch/db';
import { can, financeProcedure, invoiceReaderProcedure, router } from '../trpc';
import { confirmedCopySql, creditNoteDocumentSql, creditNoteRecordedSql, recordedDeliveryNoteSql } from '@restomatch/charts';
import { canViewPrices } from '../lib/capabilities';
import { isConfirmedCopy, readDuplicateOf } from '../lib/invoiceDedupe';
import { readConsolidatedRaw } from '../match/consolidated';
import { closedReceiptSql, countedLineSql } from '../match/receiptTruth';
import { releaseStandings } from '../match/consolidatedRelease';
import { localDateKeyInTz } from '../lib/time';
import { allocationThreshold } from '../vat/vatAtRisk';
import {
  INVOICE_STATES,
  invoiceStateOf,
  invoiceStatesForMonth,
  type InvoiceState,
  type CreditNoteFact,
  type InvoiceStateRow,
} from '../invoices/state';
import {
  HOLDING_MAX_IDS,
  PLACE_IDS,
  decisionsOf,
  gapFactsOf,
  holdingsFor,
  isPersonDecision,
  isQueueRow,
  isZeroTwin,
  lastDecisionsFor,
  monthOpenOf,
  pageQuestionInvoices,
  placeOf,
  type DecidedGap,
  type DecisionRecord,
  type GapReason,
  type GapRole,
  type Holding,
  type InvoiceHoldingEntry,
  type PassedOn,
  type PlaceId,
  type PlaceSummary,
  type MonthOpenGaps,
  areaTimeZoneOf,
  gapBasisOf,
} from '../invoices/holding';
import { earlierMonthOf } from '../invoices/earlier';
import { heldRolesOf, holderFor, isShared, type HeldRoles } from '../invoices/holders';
import type { VatBasis } from '../lib/claims';
import { deliveryNoteOf } from '../receiving/deliveryNote';
import { walkInPriceSources } from '../receiving/walkInPrices';
import { jerusalemDayKey } from '../lib/dueDate';
import {
  allocationAtRisk,
  allocationOf,
  loadPaymentFacts,
  paidWithOf,
  payByOf,
  paymentOf,
  type Allocation,
  type IncludedIn,
  type PaymentFacts,
  type PayBy,
  type Payment,
} from '../invoices/payment';
import { paymentRecordOf, type PaymentRecord } from '../payRun/markPaid';
import { loadInvoiceHistory, type InvoiceHistory } from '../invoices/history';

/**
 * Invoice register, cockpit and intake (wave 2, W2-02).
 *
 * The register reads G-05's ONE canonical invoice state (`invoices/state.ts`)
 * and never derives its own: "matched" means a match run exists, never
 * `invoices.status = 'matched'` (OCR writes that before any match).
 *
 * Tabs partition the nine states (every invoice in exactly one tab) and line up
 * with the pay-run buckets and the hero (see invoices-register.test.ts):
 *   review   לבדיקה           flagged_open
 *   awaiting ממתינות לשיוך    awaiting_link | in_ocr          (= hero pendingLinkCount, T4; pay-run "link")
 *   matched  הותאמו           clean | approved | claim_open   (= pay-run "pay" + "claim")
 *   held     בהשהיה           awaiting_count | held_duplicate (+ flagged_open = pay-run "hold")
 *   paid     שולמו            paid
 * plus two cross-cuts: noAllocation (ללא מספר הקצאה) and intake (נכנסות: the
 * intake documents still waiting for a person, from the inbox).
 *
 * `needsLines` (pilot #222) stays: it feeds the home "מחכה לך" row and the
 * cockpit's held-invoice banner.
 */

export const REGISTER_TABS = ['review', 'awaiting', 'matched', 'held', 'paid', 'noAllocation', 'intake'] as const;
export type RegisterTab = (typeof REGISTER_TABS)[number];

/** G-09 (round 13 #5): 'included' is outside the money tabs — its ₪ is its carrier's. */
type StateTab = 'review' | 'awaiting' | 'matched' | 'held' | 'paid' | 'included';

/** The tab of each canonical state — a total map, so a new G-05 state fails typecheck here. */
export const TAB_OF_STATE: Readonly<Record<InvoiceState, StateTab>> = {
  flagged_open: 'review',
  awaiting_link: 'awaiting',
  in_ocr: 'awaiting',
  clean: 'matched',
  approved: 'matched',
  claim_open: 'matched',
  awaiting_count: 'held',
  held_duplicate: 'held',
  paid: 'paid',
  included: 'included',
};

export const TAB_STATES: Readonly<Record<StateTab, ReadonlyArray<InvoiceState>>> = Object.fromEntries(
  (['review', 'awaiting', 'matched', 'held', 'paid'] as const).map((tab) => [
    tab,
    INVOICE_STATES.filter((st) => TAB_OF_STATE[st] === tab),
  ]),
) as unknown as Record<StateTab, ReadonlyArray<InvoiceState>>;

/** The tab an invoice state belongs to (the partition above). */
export function tabOfState(state: InvoiceState): StateTab {
  return TAB_OF_STATE[state];
}

const agorot = (ils: number | string | null | undefined) => Math.round(Number(ils ?? 0) * 100);
const hasAllocation = (n: string | null) => !!n && n.trim().length > 0;

export interface RegisterRow {
  id: string;
  invoiceNumber: string | null;
  invoiceDate: Date | null;
  dueDate: Date | null;
  supplierId: string | null;
  supplierName: string | null;
  totalInclVatAgorot: number;
  /** The hero's per-invoice leak (G-05 `leakIls`), integer agorot. */
  gapAgorot: number;
  state: InvoiceState;
  tab: StateTab;
  hasAllocation: boolean;
  /** The allocation number as stored (shown in the register), or null. */
  allocationNumber: string | null;
  /** The invoice is above the allocation threshold for its date (VAT rule): a missing number is a real gap. */
  allocationRequired: boolean;
  consolidated: boolean;
  /** AU-10: a person ruled it a copy. It is listed, and no total of the month counts it. */
  confirmedCopy: boolean;
  /** No purchase (a held credit note, delivery note, quote or receipt, or a recorded credit): listed, in no total. */
  notPurchase: boolean;
  /** A supplier's credit note: waiting for a person's press, or recorded. Null for every other document. */
  creditNote: CreditNoteFact | null;
  /** A delivery note whose number is on its receipt: finished, and no purchase. */
  deliveryNoteRecorded: boolean;
}

/** Its ₪ is in no sum of the register: another invoice carries it, or it is no purchase at all. */
const isSummed = (r: Pick<RegisterRow, 'state' | 'confirmedCopy' | 'notPurchase'>) => r.state !== 'included' && !r.confirmedCopy && !r.notPurchase;
/** The cross-cut "ללא מספר הקצאה": only an invoice that was read, and that the month sums. */
const lacksAllocation = (r: RegisterRow) => !r.hasAllocation && r.state !== 'in_ocr' && isSummed(r);

/**
 * INV-00 · an `invoices.list` row: the register row plus the facts every screen of the
 * invoices area reads from one definition (`invoices/holding.ts`, `invoices/payment.ts`).
 */
export interface InvoiceListRow extends RegisterRow {
  /** With whom its open gaps are, since when and why; null when it has no open gap. */
  holding: Holding | null;
  /** The last decision a person took on one of its gaps; null when none (what the system closed is never one). */
  lastDecision: DecisionRecord | null;
  /**
   * Its place in the month, for the caller's role (every invoice that carries money in exactly one
   * place). Null for an `included` invoice (G-09): it carries none of its own and is in no place
   * (see PLACE_IDS). The one retype after the contract's slice 0 (was `PlaceId`).
   */
  place: PlaceId | null;
  /**
   * The pay run holds it for a missing or malformed allocation number (`vatAtRisk()`), the pay
   * run's own rule. Never a paid invoice (the pay run lists none), an `included` invoice, nor one
   * the pay run counts inside its carrier (the lead's decision of 06.12.2026: `vatAtRisk()` still
   * lists such a page and a paid one).
   */
  allocationMissing: boolean;
  /**
   * When its allocation number was last asked of the supplier (`vatAtRisk()`'s request state),
   * so no screen asks again for a number already asked for; null when never, or unless
   * `allocationMissing`.
   */
  allocationRequestedAt: Date | null;
  /** The pay run's date (`computeDueDate`), or null when it is unknown. `dueDate` stays the date a person typed. */
  payBy: PayBy | null;
  /**
   * A page of it (or of its document) waits for a person in the inbox (G-09): the server refuses
   * to approve or waive its gaps until the page is answered, so no screen sends a person to
   * decide them (the list's "להחלטה" skips it). As `invoices.holding` and `invoices.detail` say.
   */
  pageQuestionOpen: boolean;
}

/** Israel calendar day of an invoice date (the VAT threshold is by invoice date). */
const IL_TZ = 'Asia/Jerusalem';
export function allocationRequiredFor(invoiceDate: Date | string | null, totalExclVat: string | number | null): boolean {
  if (!invoiceDate || totalExclVat == null) return false;
  const threshold = allocationThreshold(localDateKeyInTz(new Date(invoiceDate), IL_TZ));
  return threshold != null && Number(totalExclVat) > threshold;
}

async function registerRows(
  db: Parameters<typeof invoiceStatesForMonth>[0],
  restaurantId: string,
  monthOffset: number,
  now?: Date,
): Promise<RegisterRow[]> {
  const states = await invoiceStatesForMonth(db, restaurantId, { monthOffset, now });
  if (states.length === 0) return [];
  const byId = new Map<string, InvoiceStateRow>(states.map((s) => [s.invoiceId, s]));
  const meta = await db
    .select({
      id: invoices.id,
      invoiceNumber: invoices.invoiceNumber,
      invoiceDate: invoices.invoiceDate,
      dueDate: invoices.dueDate,
      supplierId: invoices.supplierId,
      supplierName: suppliers.name,
      allocationNumber: invoices.allocationNumber,
      totalExclVat: invoices.totalExclVat,
      ocrPayload: invoices.ocrPayload,
    })
    .from(invoices)
    .leftJoin(suppliers, and(eq(suppliers.id, invoices.supplierId), eq(suppliers.restaurantId, restaurantId)))
    .where(and(eq(invoices.restaurantId, restaurantId), inArray(invoices.id, [...byId.keys()])))
    .orderBy(desc(invoices.invoiceDate), asc(invoices.id));
  return meta.map((m) => {
    const s = byId.get(m.id)!;
    return {
      id: m.id,
      invoiceNumber: m.invoiceNumber,
      invoiceDate: m.invoiceDate,
      dueDate: m.dueDate,
      supplierId: m.supplierId,
      supplierName: m.supplierName,
      totalInclVatAgorot: agorot(s.totalInclVat),
      gapAgorot: agorot(s.leakIls),
      state: s.state,
      tab: tabOfState(s.state),
      hasAllocation: hasAllocation(m.allocationNumber),
      allocationNumber: hasAllocation(m.allocationNumber) ? m.allocationNumber!.trim() : null,
      allocationRequired: allocationRequiredFor(m.invoiceDate, m.totalExclVat),
      consolidated: readConsolidatedRaw(m.ocrPayload) !== null,
      confirmedCopy: s.confirmedCopy,
      notPurchase: s.notPurchase,
      creditNote: s.creditNote,
      deliveryNoteRecorded: s.deliveryNoteRecorded,
    };
  });
}

async function intakeCount(db: Parameters<typeof invoiceStatesForMonth>[0], restaurantId: string): Promise<number> {
  const [r] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(ingestDocuments)
    .where(and(eq(ingestDocuments.restaurantId, restaurantId), eq(ingestDocuments.status, 'needs_review')));
  return Number(r?.n ?? 0);
}

function countTabs(
  rows: readonly RegisterRow[],
  intake: number,
  allocationMissing: number,
): Record<RegisterTab, number> & { allocationMissing: number } {
  const out = Object.fromEntries(REGISTER_TABS.map((t) => [t, 0])) as Record<RegisterTab, number>;
  for (const r of rows) {
    if (r.tab === 'included') continue; // G-09 (round 13 #5): counted at its carrier; or a recorded credit
    out[r.tab] += 1;
    if (lacksAllocation(r)) out.noAllocation += 1;
  }
  out.intake = intake;
  // INV-00: `noAllocation` keeps its value (every invoice with no number); this one counts the
  // rows the pay run holds for a missing number (`allocationMissing`, decision 5).
  return { ...out, allocationMissing };
}

/**
 * INV-00 · the list rows' new facts, from the area's one definition: `holding`
 * (`holdingsFor`), `lastDecision` (`lastDecisionsFor`), `allocationMissing` and
 * `allocationRequestedAt` (the pay run's `vatAtRisk()` call), `payBy` (`computeDueDate`) and
 * the `place` they put the row in; the places of the month, which partition its invoices that
 * carry money (an `included` page is in none); and the
 * month's open gaps by whose they are (`open`), from the desk's own ₪ read once for the month.
 * Who works in the restaurant (`held`) is read once for the whole answer, so the row, its place,
 * the sentence and the cards all name the same holder.
 */
async function listRowsOf(
  db: Parameters<typeof invoiceStatesForMonth>[0],
  session: { restaurantId: string; role: UserRole; userId: string },
  rows: readonly RegisterRow[],
  held: HeldRoles,
): Promise<{ rows: InvoiceListRow[]; places: PlaceSummary[]; allocationMissing: number; open: MonthOpenGaps }> {
  const ids = rows.map((r) => r.id);
  const month = ids.length ? await monthOpenOf(db, session, ids, { held }) : null;
  const holdings = ids.length ? await holdingsFor(db, session, ids, { agorot: month!.agorot, held }) : new Map<string, Holding>();
  const decisions = ids.length ? await lastDecisionsFor(db, session, ids, { held }) : new Map<string, DecisionRecord>();
  const atRisk = ids.length ? await allocationAtRisk(db, session.restaurantId) : new Map<string, { vatAgorot: number; requestedAt: Date | null }>();
  const facts = ids.length ? await loadPaymentFacts(db, session.restaurantId, ids) : new Map<string, PaymentFacts>();
  const paged = ids.length ? await pageQuestionInvoices(db, session.restaurantId, ids) : new Set<string>();
  const today = jerusalemDayKey(new Date())!;
  const out: InvoiceListRow[] = rows.map((r) => {
    const holding = holdings.get(r.id) ?? null;
    const f = facts.get(r.id);
    // The pay run holds it for its number (WORKPLAN: "exactly where the pay run holds it"): never a
    // paid invoice (the pay run lists none), an included page, or one counted inside its carrier.
    const risk = r.state === 'paid' || r.state === 'included' || (f && paidWithOf(f) !== null) ? undefined : atRisk.get(r.id);
    return {
      ...r,
      holding,
      lastDecision: decisions.get(r.id) ?? null,
      place: placeOf(r.state, holding?.role ?? null, risk !== undefined),
      allocationMissing: risk !== undefined,
      allocationRequestedAt: risk?.requestedAt ?? null,
      payBy: f && !r.notPurchase ? payByOf(f, today) : null,
      pageQuestionOpen: paged.has(r.id),
    };
  });
  return {
    rows: out,
    places: placesOf(out),
    // The row flag's count (never an `included` page: its flag is false).
    allocationMissing: out.filter((r) => r.allocationMissing).length,
    open: month?.open ?? { count: 0, openAgorot: { excl: 0, incl: 0, vat: 0 }, byRouting: [] },
  };
}

/** Pure: every place of the month with its sums (zeros included), in the order of PLACE_IDS. */
export function placesOf(rows: readonly InvoiceListRow[]): PlaceSummary[] {
  const sev = { block: 0, warn: 1, info: 2 } as const;
  return PLACE_IDS.map((id) => {
    const inPlace = rows.filter((r) => r.place === id);
    const byState = Object.fromEntries(INVOICE_STATES.map((st) => [st, 0])) as Record<InvoiceState, number>;
    const openAgorot = { excl: 0, incl: 0, vat: 0 };
    let openCount = 0;
    let worst: PlaceSummary['worstSeverity'] = null;
    for (const r of inPlace) {
      byState[r.state] += 1;
      if (r.holding) {
        openCount += r.holding.openCount;
        openAgorot.excl += r.holding.openAgorot.excl;
        openAgorot.incl += r.holding.openAgorot.incl;
        openAgorot.vat += r.holding.openAgorot.vat;
        if (worst == null || sev[r.holding.worstSeverity] < sev[worst]) worst = r.holding.worstSeverity;
      }
    }
    return {
      id,
      count: inPlace.length,
      openCount,
      totalInclVatAgorot: inPlace.reduce((n, r) => n + (isSummed(r) ? r.totalInclVatAgorot : 0), 0),
      openAgorot,
      worstSeverity: worst,
      consolidatedCount: inPlace.filter((r) => r.consolidated).length,
      allocationRequestedCount: inPlace.filter((r) => r.allocationRequestedAt != null).length,
      byState,
    };
  });
}

/**
 * The badge's count of `allocationMissing` (the pay run's rule), without the rows' other reads:
 * the same rule as `listRowsOf`, an `included` page aside (counted at its carrier).
 */
async function allocationMissingCount(
  db: Parameters<typeof invoiceStatesForMonth>[0],
  restaurantId: string,
  rows: readonly RegisterRow[],
): Promise<number> {
  if (rows.length === 0) return 0;
  const atRisk = await allocationAtRisk(db, restaurantId);
  const candidates = rows.filter((r) => r.state !== 'included' && r.state !== 'paid' && atRisk.has(r.id));
  if (candidates.length === 0) return 0;
  const facts = await loadPaymentFacts(db, restaurantId, candidates.map((r) => r.id));
  return candidates.filter((r) => {
    const f = facts.get(r.id);
    return !(f && paidWithOf(f) !== null);
  }).length;
}

const MonthInput = z.object({ monthOffset: z.number().int().min(-24).max(0).default(0) }).default({});

/** The restaurant's IANA zone, as the invoices area counts days (`invoices/holding.ts`). */
const areaTimeZone = areaTimeZoneOf;


export type NeedsLinesReason = 'ocr_failed' | 'no_lines' | 'held';

/**
 * Codes that never make an invoice "waiting for you" on their own:
 * - link codes belong to G-08's "ממתינות לשיוך" question flow (#200);
 * - 'consolidated' is S13's MARKER on every חשבונית מרכזת, not an action — a
 *   consolidated invoice is listed only with an actionable code next to it.
 * Dropped from a mixed hold's reasons too. Mirrored in SQL by `actionableHold`.
 */
export const NON_ACTION_HOLD_CODES: readonly string[] = ['unlinked', 'unlinkedPo', 'consolidated'];
const NON_ACTION = new Set(NON_ACTION_HOLD_CODES);

/**
 * The non-link review reasons S13's pipeline wrote on a held invoice
 * (`ocr_payload.raw.reviewReasons`). Read loosely: strings, or objects with a
 * `code`; anything else is ignored. Deduplicated, order kept.
 */
export function holdReasonsOf(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const out: string[] = [];
  for (const r of raw) {
    const code = typeof r === 'string' ? r : r && typeof r === 'object' && typeof (r as { code?: unknown }).code === 'string' ? (r as { code: string }).code : null;
    if (code && !NON_ACTION.has(code) && !out.includes(code)) out.push(code);
  }
  return out;
}

export interface NeedsLinesRow {
  id: string;
  supplierName: string | null;
  supplierNameEn: string | null;
  invoiceDate: Date | null;
  invoiceNumber: string | null;
  /** For the "supplier details" link on supplier_id_mismatch (an id, never ₪). */
  supplierId: string | null;
  reason: NeedsLinesReason;
  /** The actionable review reason codes (S13 #224), e.g. supplier_id_mismatch, doc_kind_receipt — on any row (extra chips). */
  reviewReasons: string[];
}

export const invoicesRouter = router({
  /**
   * The register: every invoice of the month with its canonical state. Purchase
   * ₪ → `money.view` (owner, manager, bookkeeper); never the receiver or chef.
   */
  list: can('money.view')
    .input(
      z
        .object({
          monthOffset: z.number().int().min(-24).max(0).default(0),
          tab: z.enum(REGISTER_TABS).optional(),
        })
        .default({}),
    )
    .query(async ({ ctx, input }) => {
      const now = new Date();
      const month = await registerRows(ctx.db, ctx.session.restaurantId, input.monthOffset, now);
      const held = await heldRolesOf(ctx.db, ctx.session.restaurantId);
      const area = await listRowsOf(ctx.db, ctx.session, month, held);
      const timeZone = await areaTimeZone(ctx.db, ctx.session.restaurantId);
      const rows = area.rows;
      const visible = !input.tab
        ? rows
        : input.tab === 'noAllocation'
          ? rows.filter(lacksAllocation)
          : input.tab === 'intake'
            ? []
            : rows.filter((r) => r.tab === input.tab);
      return {
        rows: visible,
        counts: countTabs(rows, await intakeCount(ctx.db, ctx.session.restaurantId), area.allocationMissing),
        /** Σ visible rows, integer agorot (the TotalsRow). */
        // G-09 (round 13 #5): an "included" page is shown, never summed — its ₪ is the carrier's.
        totals: {
          totalInclVatAgorot: visible.reduce((s, r) => s + (isSummed(r) ? r.totalInclVatAgorot : 0), 0),
          gapAgorot: visible.reduce((s, r) => s + (isSummed(r) ? r.gapAgorot : 0), 0),
        },
        /**
         * INV-00 · the places of the month for the caller's role, every place with its count (zeros
         * included), in the order of PLACE_IDS; the screens order them (`apps/web/lib/invoices/places.ts`).
         * They partition the month's rows that carry money (all rows, whatever `tab` filtered): an
         * `included` page (`place` null) is in no place's count or sum.
         */
        places: area.places,
        /**
         * INV-00 · the month's open gaps (the desk's row set of this month's invoices), their ₪
         * and their routings (`approvals.queueSummary.byRouting`'s shape), for the list's opening
         * sentence and the "כל החודש" card: an invoice with gaps at two roles counts in both.
         */
        open: area.open,
        /**
         * INV-02 · on the present month alone: the newest earlier month that holds a gap of the
         * caller's own, and how many wait there (that month's own `open`, counted the same way).
         */
        earlier: input.monthOffset === 0 ? await earlierMonthOf(ctx.db, ctx.session, { held, now, timeZone }) : null,
        /** INV-00 · the restaurant's IANA zone: the calendar every wait and "today" here is counted on. */
        timeZone,
      };
    }),

  /** Tab counts only (nav badge / ViewTabs). Same partition as `list`. */
  counts: can('money.view')
    .input(MonthInput)
    .query(async ({ ctx, input }) => {
      const rows = await registerRows(ctx.db, ctx.session.restaurantId, input.monthOffset);
      return countTabs(
        rows,
        await intakeCount(ctx.db, ctx.session.restaurantId),
        await allocationMissingCount(ctx.db, ctx.session.restaurantId, rows),
      );
    }),

  /**
   * The cockpit: header, canonical state, PO / receipt refs, and every invoice
   * line joined to its findings (expected + source, actual, Δ₪, tolerance as
   * persisted). Receiver: no ₪ / price fields (G-07 price.view). Chef: FORBIDDEN.
   */
  detail: invoiceReaderProcedure.input(z.object({ invoiceId: z.string().uuid() })).query(async ({ ctx, input }) => {
    const rid = ctx.session.restaurantId;
    const [inv] = await ctx.db
      .select({
        id: invoices.id,
        status: invoices.status,
        invoiceNumber: invoices.invoiceNumber,
        invoiceDate: invoices.invoiceDate,
        dueDate: invoices.dueDate,
        supplierId: invoices.supplierId,
        supplierName: suppliers.name,
        supplierNameEn: suppliers.nameEn,
        totalExclVat: invoices.totalExclVat,
        vatAmount: invoices.vatAmount,
        totalInclVat: invoices.totalInclVat,
        allocationNumber: invoices.allocationNumber,
        ocrConfidence: invoices.ocrConfidence,
        ocrPayload: invoices.ocrPayload,
        hasImage: sql<boolean>`${invoices.rawImageUrl} IS NOT NULL OR ${invoices.rawPdfUrl} IS NOT NULL`,
        restaurantVat: restaurants.vatRate,
      })
      .from(invoices)
      .innerJoin(restaurants, eq(restaurants.id, invoices.restaurantId))
      .leftJoin(suppliers, and(eq(suppliers.id, invoices.supplierId), eq(suppliers.restaurantId, rid)))
      .where(and(eq(invoices.id, input.invoiceId), eq(invoices.restaurantId, rid)))
      .limit(1);
    if (!inv) throw new TRPCError({ code: 'NOT_FOUND', message: 'Invoice not found' });

    const state = await invoiceStateOf(ctx.db, rid, inv.id);
    const [run] = await ctx.db
      .select({
        id: matchRuns.id,
        runAt: matchRuns.runAt,
        overallStatus: matchRuns.overallStatus,
        poId: matchRuns.poId,
        grId: matchRuns.grId,
        poCustomerRef: purchaseOrders.customerRef,
        poKind: purchaseOrders.kind,
        poVat: purchaseOrders.vatRate,
        poDate: sql<Date | null>`COALESCE(${purchaseOrders.expectedDeliveryAt}, ${purchaseOrders.createdAt})`,
        poOrderDate: sql<Date | null>`COALESCE(${purchaseOrders.sentAt}, ${purchaseOrders.createdAt})`.mapWith(
          (v: unknown) => (v == null ? null : new Date(String(v))),
        ),
        grReceivedAt: goodsReceipts.receivedAt,
      })
      .from(matchRuns)
      .leftJoin(purchaseOrders, and(eq(purchaseOrders.id, matchRuns.poId), eq(purchaseOrders.restaurantId, rid)))
      .leftJoin(goodsReceipts, and(eq(goodsReceipts.id, matchRuns.grId), eq(goodsReceipts.restaurantId, rid)))
      .where(and(eq(matchRuns.invoiceId, inv.id), eq(matchRuns.restaurantId, rid)))
      .orderBy(desc(matchRuns.runAt))
      .limit(1);

    const lines = await ctx.db
      .select({
        id: invoiceLines.id,
        productId: invoiceLines.productId,
        productName: products.canonicalName,
        rawDescription: invoiceLines.rawDescription,
        qtyBilled: invoiceLines.qtyBilled,
        unit: invoiceLines.unit,
        unitPriceBilled: invoiceLines.unitPriceBilled,
        lineTotal: invoiceLines.lineTotal,
        ocrConfidenceLine: invoiceLines.ocrConfidenceLine,
      })
      .from(invoiceLines)
      .leftJoin(products, and(eq(products.id, invoiceLines.productId), eq(products.restaurantId, rid)))
      .where(eq(invoiceLines.invoiceId, inv.id))
      .orderBy(asc(invoiceLines.id));

    const findings = run
      ? await ctx.db
          .select({
            id: discrepancies.id,
            type: discrepancies.type,
            severity: discrepancies.severity,
            invoiceLineId: discrepancies.invoiceLineId,
            productId: discrepancies.productId,
            expectedValue: discrepancies.expectedValue,
            actualValue: discrepancies.actualValue,
            deltaAmount: discrepancies.deltaAmount,
            toleranceUsed: discrepancies.toleranceUsed,
            resolutionStatus: discrepancies.resolutionStatus,
            // INV-00: the routing and decision facts of each finding. `resolvedBy` is compared
            // with the caller server-side (`byYou`) and never returned.
            requiresRole: discrepancies.requiresRole,
            ruleId: discrepancies.ruleId,
            createdAt: discrepancies.createdAt,
            resolvedAt: discrepancies.resolvedAt,
            resolvedBy: discrepancies.resolvedBy,
            // The item's name and the order's unit, as the desk's row carries them while the gap is
            // open (`approvals.myQueue`): a decided gap, with no invoice line of its own, keeps them.
            productName: products.canonicalName,
            orderedUnit: poLines.unit,
            orderId: purchaseOrders.id,
          })
          .from(discrepancies)
          .leftJoin(products, and(eq(products.id, discrepancies.productId), eq(products.restaurantId, rid)))
          .leftJoin(poLines, eq(poLines.id, discrepancies.poLineId))
          // A PO line has no restaurant of its own: it counts through its order only.
          .leftJoin(purchaseOrders, and(eq(purchaseOrders.id, poLines.poId), eq(purchaseOrders.restaurantId, rid)))
          .where(and(eq(discrepancies.matchRunId, run.id), eq(discrepancies.restaurantId, rid)))
          .orderBy(asc(discrepancies.createdAt))
      : [];

    // The three-way columns: ordered (PO line) and received (receipt line) per product.
    const ordered = run?.poId
      ? await ctx.db
          .select({ id: poLines.id, productId: poLines.productId, qty: poLines.qtyOrdered, price: poLines.unitPriceExpected })
          .from(poLines)
          .innerJoin(purchaseOrders, and(eq(purchaseOrders.id, poLines.poId), eq(purchaseOrders.restaurantId, rid)))
          .where(eq(poLines.poId, run.poId))
      : [];
    // Goods that came without an order (owner decision 21): nothing was recorded as ordered, so no ordered
    // quantity and no order date; the expected price names its own source.
    const walkIn = run?.poKind === 'walk_in';
    const sources = walkIn && canViewPrices(ctx.session.role) ? await walkInPriceSources(ctx.db, rid, ordered.map((r) => r.id)) : null;
    const received = run?.grId
      ? await ctx.db
          .select({
            productId: sql<string | null>`COALESCE(${grLines.productId}, ${poLines.productId})`,
            qty: grLines.qtyReceived,
            rejected: grLines.qtyRejected,
            // G-04 Q3: the same "closed receipt" / "counted line" truth the engine reads.
            closed: sql<boolean>`${closedReceiptSql()}`,
            counted: sql<boolean>`${countedLineSql()}`,
          })
          .from(grLines)
          .innerJoin(goodsReceipts, and(eq(goodsReceipts.id, grLines.grId), eq(goodsReceipts.restaurantId, rid)))
          .leftJoin(poLines, eq(poLines.id, grLines.poLineId))
          .where(eq(grLines.grId, run.grId))
      : [];
    const sumBy = <T extends { productId: string | null }>(rows: T[], f: (r: T) => number, pid: string | null) =>
      pid == null || !rows.some((r) => r.productId === pid)
        ? null
        : rows.filter((r) => r.productId === pid).reduce((a, r) => a + f(r), 0);

    const money = canViewPrices(ctx.session.role);
    const num = (v: string | null) => (v == null ? null : Number(v));
    const priceOrNull = (v: string | null) => (money ? num(v) : null);
    // The source of an "expected" figure: the PO price (a run with a PO) or the receipt count.
    const expectedSource = (type: string) =>
      /PRICE|CONTRACT/.test(type) ? (walkIn ? 'expected' : 'po_price') : /QTY|SHORT|OVER|MISSING|UNORDERED|RECEIV/.test(type) ? 'receipt' : 'invoice';
    const priceSourceOf = (productId: string | null): 'po_price' | 'contract' | 'last_po' | 'list' | null => {
      const line = productId == null ? undefined : ordered.find((r) => r.productId === productId);
      return !line ? null : walkIn ? (sources?.get(line.id) ?? null) : 'po_price';
    };
    // INV-00 · one definition with the list and the desk: the proven reason and the pass-on of
    // each undecided gap (`gapFactsOf`, as `approvals.myQueue`), the decision of each decided one
    // (`decisionsOf`), and the payment block (`invoices/payment.ts`). Nothing is read without
    // money.view: the receiver reads this procedure.
    /** Whose each gap is, and in whose place it was decided (`invoices/holders.ts`): one read for the answer. */
    const held = money ? await heldRolesOf(ctx.db, rid) : undefined;
    const queueRows = money && run ? findings.filter(isQueueRow) : [];
    const gapFacts =
      queueRows.length > 0
        ? await gapFactsOf(
            ctx.db,
            rid,
            queueRows.map((f) => ({ ...f, type: String(f.type), severity: String(f.severity), resolutionStatus: String(f.resolutionStatus), matchRunId: run!.id })),
          )
        : null;
    // The ₪0 twin is never a gap: a decision on it (only a direct call can make one) is left out
    // here as it is from `lastDecision`, `invoices.history` and `approvals.decided`.
    const decidedRows: DecidedGap[] = money
      ? findings
          .filter(
            (f) =>
              isPersonDecision({ status: String(f.resolutionStatus), resolvedAt: f.resolvedAt }) &&
              !isZeroTwin(String(f.type), f.deltaAmount),
          )
          .map((f) => ({
            id: f.id,
            invoiceId: inv.id,
            type: String(f.type),
            status: String(f.resolutionStatus),
            resolvedAt: f.resolvedAt!,
            resolvedBy: f.resolvedBy,
            deltaAmount: f.deltaAmount,
          }))
      : [];
    const decisions = decidedRows.length > 0 ? await decisionsOf(ctx.db, ctx.session, decidedRows, { held }) : new Map<string, DecisionRecord>();
    const authority = (f: (typeof findings)[number]) => ({ type: f.type, status: f.resolutionStatus, requiredRole: f.requiresRole, ruleId: f.ruleId });
    const findingOut = (f: (typeof findings)[number]) => {
      const priceLike = /PRICE|TOTAL|VAT|CONTRACT/.test(f.type);
      return {
        id: f.id,
        type: f.type,
        severity: f.severity,
        resolutionStatus: f.resolutionStatus,
        /** The catalog name of the gap's item: the only name of one that has no line on the invoice. */
        productName: f.productName,
        /** The order line's unit, the one the engine compares quantities in; null without an order. */
        orderedUnit: f.orderId ? f.orderedUnit : null,
        expected: priceLike ? priceOrNull(f.expectedValue) : num(f.expectedValue),
        actual: priceLike ? priceOrNull(f.actualValue) : num(f.actualValue),
        expectedSource: expectedSource(f.type),
        expectedAt: run?.runAt ?? null,
        deltaAgorot: money && f.deltaAmount != null ? agorot(f.deltaAmount) : null,
        /** INV-00: the VAT basis of `deltaAgorot` (a duplicate is incl. VAT, a VAT mismatch the VAT); null without money.view. */
        basis: (money ? gapBasisOf(f.type) : null) as VatBasis | null,
        toleranceUsed: f.toleranceUsed,
        // INV-00 · an undecided gap (one of the approvals queue's rows: open or escalated, not
        // the ₪0 twin): whose it is (`holderFor`), its rule and since when. A decided one: the
        // decision. All null without money.view (the receiver reads this procedure).
        routing: (gapFacts && held && isQueueRow(f) ? holderFor(ctx.session.role, authority(f), held) : null) as GapRole | null,
        /** An undecided gap that is the owner's and the manager's alike (`isShared`). */
        shared: !!gapFacts && !!held && isQueueRow(f) && isShared(authority(f), held),
        /** The gap has a routed role (`requires_role` set); false for one that `routing` reads as the manager's. */
        routed: (gapFacts && isQueueRow(f) ? f.requiresRole != null : null) as boolean | null,
        reason: (gapFacts && isQueueRow(f) ? gapFacts.reasonOf(f) : null) as GapReason | null,
        since: (gapFacts && isQueueRow(f) ? (gapFacts.passedOnOf(f.id)?.at ?? f.createdAt) : null) as Date | null,
        passedOn: (gapFacts && isQueueRow(f) ? gapFacts.passedOnOf(f.id) : null) as PassedOn | null,
        decision: (decisions.get(f.id) ?? null) as DecisionRecord | null,
      };
    };

    // A finding sits on its invoice line; older runs carry only the product — then
    // the (single) invoice line of that product.
    const lineOf = (f: (typeof findings)[number]): string | null => {
      if (f.invoiceLineId && lines.some((l) => l.id === f.invoiceLineId)) return f.invoiceLineId;
      if (!f.productId) return null;
      const same = lines.filter((l) => l.productId === f.productId);
      return same.length === 1 ? same[0]!.id : null;
    };
    const dup = readDuplicateOf(inv.ocrPayload);
    const vatRate = num(run?.poVat ?? null) ?? num(inv.restaurantVat);
    const holding = money ? ((await holdingsFor(ctx.db, ctx.session, [inv.id], { held })).get(inv.id) ?? null) : null;
    const facts = money ? (await loadPaymentFacts(ctx.db, rid, [inv.id], { pageQuestion: true })).get(inv.id) : undefined;
    // The pay run's own call (`vatAtRisk()` over the restaurant, as `payRun.list` reads it), so
    // the list, this screen and the pay run agree on the same invoice.
    // The pay run's own `vatAtRisk()` entry: the payment block's input, as `payRun.list` passes it
    // (a page counted inside a live carrier is held for that alone by `holdReasonsOf`).
    const payRunRisk = facts ? (await allocationAtRisk(ctx.db, rid)).get(inv.id) : undefined;
    // The allocation block: never missing a number for a paid invoice (the pay run lists none), an
    // included page, nor one the pay run counts inside its carrier (the lead's decision of
    // 06.12.2026), though the pay run may still hold a broken chain for it.
    const risk = state?.state === 'paid' || state?.state === 'included' || (facts && paidWithOf(facts) !== null) ? undefined : payRunRisk;
    const missingVatAgorot = risk?.vatAgorot ?? null;
    const types = new Set(findings.map((f) => f.type));
    const payment: Payment | null =
      state && !state.notPurchase && facts && facts.openPage != null
        ? paymentOf(state, { ...facts, openPage: facts.openPage }, ctx.session.role, payRunRisk ? payRunRisk.vatAgorot / 100 : null)
        : null;
    const paymentStatus = payment?.status;
    return {
      id: inv.id,
      invoiceNumber: inv.invoiceNumber,
      invoiceDate: inv.invoiceDate,
      dueDate: inv.dueDate,
      supplierId: inv.supplierId,
      supplierName: inv.supplierName,
      supplierNameEn: inv.supplierNameEn,
      state: state?.state ?? null,
      consolidated: readConsolidatedRaw(inv.ocrPayload) !== null,
      duplicateOf: dup ? { invoiceNumber: dup.invoiceNumber } : null,
      /** AU-10: a person ruled it a copy: the screen says so and offers only the undo. */
      confirmedCopy: isConfirmedCopy(inv.ocrPayload),
      /** No purchase, and which credit note it is (as on the list row): nothing here is paid. */
      notPurchase: state?.notPurchase ?? false,
      creditNote: state?.creditNote ?? null,
      /** A delivery note; `number` once it is recorded on its receipt. */
      deliveryNote: deliveryNoteOf(inv),
      hasAllocation: hasAllocation(inv.allocationNumber),
      hasImage: inv.hasImage === true,
      ocrConfidence: num(inv.ocrConfidence),
      totalExclVatAgorot: money && inv.totalExclVat != null ? agorot(inv.totalExclVat) : null,
      vatAgorot: money && inv.vatAmount != null ? agorot(inv.vatAmount) : null,
      totalInclVatAgorot: money && inv.totalInclVat != null ? agorot(inv.totalInclVat) : null,
      gapAgorot: money ? agorot(state?.leakIls ?? 0) : null,
      /** The VAT rate the engine used (the PO's, else the restaurant's) — never a UI constant. */
      vatRate,
      /** From the persisted run: lines = before VAT, and VAT, both ✓ unless the engine flagged them. */
      reconciliation: run
        ? { linesMatchSubtotal: !types.has('TOTAL_MISMATCH'), vatMatches: !types.has('VAT_MISMATCH') }
        : null,
      match: run
        ? {
            runAt: run.runAt,
            overallStatus: run.overallStatus,
            poId: run.poId,
            poRef: run.poCustomerRef,
            /** The goods came without an order: no link and no words of one. */
            ...(walkIn ? { walkIn: true } : {}),
            grId: run.grId,
            grReceivedAt: run.grReceivedAt,
          }
        : null,
      lines: lines.map((l) => ({
        id: l.id,
        productId: l.productId,
        name: l.productName ?? l.rawDescription,
        rawDescription: l.rawDescription,
        qtyBilled: Number(l.qtyBilled),
        unit: l.unit,
        unitPriceBilled: priceOrNull(l.unitPriceBilled),
        lineTotalAgorot: money ? agorot(l.lineTotal) : null,
        ocrConfidenceLine: num(l.ocrConfidenceLine),
        qtyOrdered: walkIn ? null : sumBy(ordered, (r) => Number(r.qty), l.productId),
        qtyReceived: sumBy(received, (r) => Number(r.qty) - Number(r.rejected ?? 0), l.productId),
        /**
         * G-04 Q3 (owner 11.11): the receipt is closed but nobody counted this product's
         * line(s), so there is no quantity check on it (§5.2). Read-only, neutral, no ₪.
         */
        notCounted:
          l.productId != null &&
          received.some((r) => r.productId === l.productId) &&
          received.filter((r) => r.productId === l.productId).every((r) => r.closed === true && r.counted !== true),
        expectedPrice: money ? num(ordered.find((r) => r.productId === l.productId && l.productId != null)?.price ?? null) : null,
        expectedPriceSource: priceSourceOf(l.productId),
        expectedPriceAt: walkIn ? null : (run?.poDate ?? null),
        findings: findings.filter((f) => lineOf(f) === l.id).map(findingOut),
      })),
      /** Findings that sit on no invoice line (missing on invoice, totals, duplicate). */
      headerFindings: findings.filter((f) => lineOf(f) === null).map(findingOut),
      openCount: findings.filter((f) => f.resolutionStatus === 'open' || f.resolutionStatus === 'escalated').length,
      openGapAgorot: money
        ? findings
            .filter((f) => f.resolutionStatus === 'open' || f.resolutionStatus === 'escalated')
            .reduce((s, f) => s + Math.abs(agorot(f.deltaAmount)), 0)
        : null,
      // ── INV-00 · every new field is null without money.view (the receiver reads this). ──
      /** With whom its open gaps are, since when and why (as on the list row); null when none is open. */
      holding: holding as Holding | null,
      /** The last decision a person took on one of its gaps (as on the list row); null when none. */
      lastDecision: (money ? ((await lastDecisionsFor(ctx.db, ctx.session, [inv.id], { held })).get(inv.id) ?? null) : null) as DecisionRecord | null,
      /** The rows the approvals desk shows for this invoice (`openCount` also counts the ₪0 twin and keeps its value). */
      // The same definition as `holding.openCount` (the desk's rows on every run of the invoice).
      queueOpenCount: (money ? (holding?.openCount ?? 0) : null) as number | null,
      /** Held, payable, paid or being read, in the pay run's terms, with the reasons. Null for what is no purchase. */
      payment,
      /** The payment itself: when, how and the reference of a paid one; what this viewer may mark on a payable one. */
      paymentRecord: (paymentStatus
        ? await paymentRecordOf({ db: ctx.db, restaurantId: rid, role: ctx.session.role }, inv.id, paymentStatus)
        : null) as PaymentRecord | null,
      /** The allocation number: required, the number, valid, missing (the pay run's rule), the VAT at risk. */
      allocation: (facts
        ? allocationOf(facts, allocationRequiredFor(inv.invoiceDate, inv.totalExclVat), missingVatAgorot, risk?.requestedAt ?? null)
        : null) as Allocation | null,
      /** The pay run's date (`computeDueDate`) and whether it has passed, or null when unknown. */
      payBy: (facts && !state?.notPurchase ? payByOf(facts, jerusalemDayKey(new Date())!) : null) as PayBy | null,
      /**
       * The order's date as the approvals desk shows it (`COALESCE(purchase_orders.sent_at,
       * created_at)`, the queue row's `poDate`), so both screens print the same date.
       */
      orderSentAt: (money && !walkIn ? (run?.poOrderDate ?? null) : null) as Date | null,
      /**
       * The restaurant's IANA zone (`restaurants.timezone`): the calendar every wait and "today"
       * of this screen is counted on. Null without money.view, like every INV-00 field.
       */
      timeZone: (money ? await areaTimeZone(ctx.db, rid) : null) as string | null,
      /**
       * The invoice this page was "checked together" into (G-09), whose total pays it: the stored
       * reading's `paidWith`, an invoice of this restaurant, with its number; null when none.
       * INV-01 links to it. Null without money.view.
       */
      includedIn: (money ? (facts?.carrier ?? null) : null) as IncludedIn | null,
      /**
       * A page of it (or of its document) waits for a person in the inbox (G-09): the server
       * refuses to approve or waive its gaps until the page is answered, so no screen sends a
       * person to decide them. Null without money.view.
       */
      pageQuestionOpen: (money ? (facts?.openPage ?? false) : null) as boolean | null,
    };
  }),
  /**
   * This restaurant's invoices that need lines from a person: the read failed
   * (`ocr_payload.raw.ocrFailed`), or a scanned invoice (photo / e-mail /
   * WhatsApp — the ones OCR reads) came out with 0 lines. A typed or
   * platform-imported invoice was never "read", so 0 lines there is not this list. Not
   * while OCR is still reading, not paid, never a חשבונית מרכזת (cross-matched
   * against its delivery notes, not itemised). Owner, manager, bookkeeper only.
   *
   * Also every HELD invoice (status `parsed` with ≥1 actionable `reviewReasons`
   * code — S13 #224), so no invoice sits held without the owner knowing why.
   * A failed read is listed only while it still has no lines (a person may have
   * typed them, #216). Precedence: ocr_failed > no_lines > held; the actionable
   * reasons ride along on every row as extra chips. The whole filter runs in SQL
   * (before LIMIT), so link-only / marker-only holds never crowd the page. No ₪.
   */
  needsLines: financeProcedure.query(async ({ ctx }): Promise<{ count: number; rows: NeedsLinesRow[] }> => {
    const rid = ctx.session.restaurantId;
    const failed = sql<boolean>`COALESCE((${invoices.ocrPayload} -> 'raw' ->> 'ocrFailed') = 'true', false)`;
    const noLines = sql<boolean>`NOT EXISTS (SELECT 1 FROM invoice_lines il WHERE il.invoice_id = ${invoices.id})`;
    const consolidated = sql<boolean>`COALESCE((${invoices.ocrPayload} -> 'raw' ->> 'kind') = 'consolidated', false)`;
    const scannedNoLines = sql<boolean>`(NOT ${consolidated} AND ${invoices.status} <> 'ocr_pending' AND (${invoices.source} IN ('photo', 'email', 'whatsapp') OR (${invoices.source} = 'manual' AND ${invoices.rawImageUrl} IS NOT NULL)) AND ${noLines})`;
    // ≥1 actionable review code (strings or {code: string}, non-empty — as holdReasonsOf); link codes and the 'consolidated' marker don't count.
    const reasonsJson = sql`${invoices.ocrPayload} -> 'raw' -> 'reviewReasons'`;
    const actionableHold = sql<boolean>`(CASE WHEN jsonb_typeof(${reasonsJson}) = 'array' THEN EXISTS (
      SELECT 1 FROM jsonb_array_elements(${reasonsJson}) e
      WHERE (CASE
          WHEN jsonb_typeof(e) = 'string' THEN e #>> '{}'
          WHEN jsonb_typeof(e) = 'object' AND jsonb_typeof(e -> 'code') = 'string' THEN e ->> 'code'
        END) NOT IN (${sql.join(NON_ACTION_HOLD_CODES.map((c) => sql`${c}`), sql`, `)})
    ) ELSE false END)`;
    const rows = await ctx.db
      .select({
        id: invoices.id,
        supplierName: suppliers.name,
        supplierNameEn: suppliers.nameEn,
        invoiceDate: invoices.invoiceDate,
        invoiceNumber: invoices.invoiceNumber,
        supplierId: invoices.supplierId,
        failed,
        lineless: sql<boolean>`(${noLines})`,
        reviewReasons: sql<unknown>`${invoices.ocrPayload} -> 'raw' -> 'reviewReasons'`,
        unreadLines: sql<boolean>`(${scannedNoLines})`,
        parsed: sql<boolean>`(${invoices.status} = 'parsed')`,
        consolidated,
      })
      .from(invoices)
      .leftJoin(suppliers, and(eq(suppliers.id, invoices.supplierId), eq(suppliers.restaurantId, rid)))
      .where(
        and(
          eq(invoices.restaurantId, rid),
          // AU-10: a confirmed copy waits for nobody.
          sql`${invoices.status} <> 'paid' AND NOT ${confirmedCopySql('invoices')}`,
          // A credit note whose credit is recorded waits for nobody.
          sql`NOT (${creditNoteDocumentSql('invoices')} AND ${creditNoteRecordedSql('invoices')})`,
          // Nor a delivery note whose number is on its receipt.
          sql`NOT ${recordedDeliveryNoteSql('invoices')}`,
          sql`(
            (${failed} AND ${noLines})
            OR ${scannedNoLines}
            OR (${invoices.status} = 'parsed' AND ${actionableHold})
          )`,
        ),
      )
      .orderBy(desc(invoices.createdAt))
      .limit(200);
    // A consolidated invoice a person released for payment waits for nobody.
    const asked = rows.filter((r) => r.consolidated).map((r) => r.id);
    const released = asked.length > 0 ? await releaseStandings(ctx.db, rid, asked) : null;
    const out: NeedsLinesRow[] = [];
    for (const { failed: f, lineless, reviewReasons: rr, unreadLines, parsed, consolidated: _kind, ...r } of rows) {
      if (released?.get(r.id) === 'live') continue;
      const reasons = parsed ? holdReasonsOf(rr) : [];
      if (f && lineless) out.push({ ...r, reason: 'ocr_failed', reviewReasons: reasons });
      else if (unreadLines) out.push({ ...r, reason: 'no_lines', reviewReasons: reasons });
      else if (reasons.length > 0) out.push({ ...r, reason: 'held', reviewReasons: reasons });
    }
    return { count: out.length, rows: out };
  }),

  /**
   * INV-00 · `holding` and `lastDecision` for the given invoices, in one read (the pay run asks
   * for every row it lists, in chunks of HOLDING_MAX_IDS). One entry per id that is the caller's;
   * a foreign or unknown id is simply absent. Purchase ₪ → `money.view`.
   */
  holding: can('money.view')
    .input(z.object({ invoiceIds: z.array(z.string().uuid()).max(HOLDING_MAX_IDS) }))
    .query(async ({ ctx, input }): Promise<InvoiceHoldingEntry[]> => {
      const asked = [...new Set(input.invoiceIds)];
      if (asked.length === 0) return [];
      const own = await ctx.db
        .select({ id: invoices.id, ocrPayload: invoices.ocrPayload })
        .from(invoices)
        .where(and(eq(invoices.restaurantId, ctx.session.restaurantId), inArray(invoices.id, asked)));
      if (own.length === 0) return [];
      const ids = own.map((r) => r.id);
      const held = await heldRolesOf(ctx.db, ctx.session.restaurantId);
      const holdings = await holdingsFor(ctx.db, ctx.session, ids, { held });
      const decisions = await lastDecisionsFor(ctx.db, ctx.session, ids, { held });
      const timeZone = await areaTimeZone(ctx.db, ctx.session.restaurantId);
      const paged = await pageQuestionInvoices(ctx.db, ctx.session.restaurantId, ids);
      const byId = new Map(own.map((r) => [r.id, r]));
      return asked
        .filter((id) => byId.has(id))
        .map((id) => ({
          invoiceId: id,
          holding: holdings.get(id) ?? null,
          lastDecision: decisions.get(id) ?? null,
          consolidated: readConsolidatedRaw(byId.get(id)!.ocrPayload) !== null,
          timeZone,
          pageQuestionOpen: paged.has(id),
        }));
    }),

  /**
   * INV-00 · an invoice's story, newest first: the order, the receipt, the reading, each check,
   * the routing with its rule, each pass-on, decision and undo. Roles only: no user id, name or
   * e-mail; "it was you" is a flag. A foreign or unknown id → NOT_FOUND.
   */
  history: can('money.view')
    .input(z.object({ invoiceId: z.string().uuid() }))
    .query(async ({ ctx, input }): Promise<InvoiceHistory> => {
      const [own] = await ctx.db
        .select({ id: invoices.id })
        .from(invoices)
        .where(and(eq(invoices.id, input.invoiceId), eq(invoices.restaurantId, ctx.session.restaurantId)))
        .limit(1);
      if (!own) throw new TRPCError({ code: 'NOT_FOUND', message: 'Invoice not found' });
      const story = await loadInvoiceHistory(ctx.db, ctx.session, own.id);
      if (!story) throw new TRPCError({ code: 'NOT_FOUND', message: 'Invoice not found' });
      return story;
    }),
});

export { INVOICE_STATES };
