import { TRPCError } from '@trpc/server';
import { z } from 'zod';
import {
  confirmedCopySql,
  AWAITING_QUESTION_SQL,
  isPurchaseSql,
  LEAK_EXCLUDED_TYPES,
  LEAK_FILTER,
  TOLERATED_SQL,
  computeInvoicesLeak,
  computeLeakHero,
  scanAwaitingCountSql,
  type LeakBreakdownInvoice,
} from '@restomatch/charts';
import { invoiceStatus, sql, type Database, type UserRole } from '@restomatch/db';
import { CLAIMABLE_DECIDED_STATUSES, NEVER_CLAIMABLE_TYPES, claimableLines, sumClaims, type VatBasis } from '../lib/claims';
import {
  DISCREPANCY_DECIDABLE,
  DUPLICATE_HOLDING,
  discrepancyDecidableSql,
  duplicateHoldingSql,
  invoiceCheckedSql,
  statusInSql,
} from '../lifecycle/predicates';
import {
  computeDueDate,
  dueBucket,
  jerusalemDayKey,
  parsePaymentTerms,
  dueDateFromTerms,
  daysBetween as daysFrom,
  type DueBucket,
  type DueDateSource,
} from '../lib/dueDate';
import { isFeatureOn } from '../lib/featureGate';
import { canActOn } from '../lib/roles';
import { releaseStandings } from '../match/consolidatedRelease';
import { vatAtRisk } from '../vat/vatAtRisk';

import { financeProcedure, ownerProcedure, router } from '../trpc';
import { openPageQuestionSql, uuidOrNullSql } from '../documents/questions';
import { heldRolesOf, holderOf } from '../invoices/holders';
import { withJitOff } from '../payRun/jit';
import {
  PAST_MAX,
  dismissPast,
  markPaid,
  markPaidEnabled,
  markPast,
  ownerOnlyInvoices,
  pastOfferOf,
  pastPreview,
  undoPast,
  unmarkPaid,
  type PastOffer,
} from '../payRun/markPaid';
import { planBesideFiles } from '../payRun/bank/waiting';
import { acknowledgedFlagsSchema, makePreflightProcedures } from '../payRun/procedures';

/** The charts leak exclusion list (LEAK_EXCLUDED_TYPES) as SQL values. */
const LEAK_EXCLUDED_SQL = sql.join(
  LEAK_EXCLUDED_TYPES.map((t) => sql`${t}`),
  sql`, `,
);

/** Never a credit to ask for: the never-claimable types (owner 31.10) + a duplicate copy (held, not claimed). */
const NOT_A_CREDIT_SQL = sql.join(
  [...NEVER_CLAIMABLE_TYPES, 'DUPLICATE_INVOICE'].map((t) => sql`${t}`),
  sql`, `,
);

/**
 * Pay run (flag `payRun`): the month's checked invoices that are not marked
 * paid, grouped by supplier, each with one calm status for the person who pays:
 *
 *  • 'pay'   — no open / escalated finding that counts as leak;
 *  • 'hold'  — an open or escalated finding waits for a decision (or the invoice
 *              still waits for its PO link);
 *  • 'claim' — only accepted claims remain: ask the supplier for a credit of the
 *              accepted ₪ (the SAME capped per-invoice rule as the credit letters,
 *              lib/claims.ts).
 *
 * "Not paid" is `invoices.status <> 'paid'` — the app has no payment rail; the
 * UI says "not marked as paid". No new leak math: the month bounds and the
 * per-invoice capped leak come from computeLeakHero / computeInvoicesLeak.
 * Finance roles only (owner / manager / bookkeeper), like the leak drill-down.
 */

export type PayRunStatus = 'pay' | 'hold' | 'claim';

export interface PayRunClaim {
  discrepancyId: string;
  type: string;
  resolutionStatus: string;
  amount: number;
  basis: VatBasis;
  productName: string | null;
  productNameEn: string | null;
  lineDescription: string | null;
  lineDescriptionEn: string | null;
}

export interface PayRunInvoice {
  invoiceId: string;
  invoiceNumber: string | null;
  invoiceDate: string;
  status: PayRunStatus;
  /** The invoice still waits for its PO link (a consolidated invoice): held, calmly. */
  pendingLink: boolean;
  /**
   * A receiving scan waiting for its receipt's count (#94): held until the count
   * is in — bound to its order already, so never "waiting to be linked".
   */
  awaitingCount: boolean;
  /** G-08: held for a "זה אותו מוצר?" question (no run yet) — T4, answered in the mapper. */
  awaitingQuestion: boolean;
  /** G-08 (round 3): held by OCR for a person ("לבדיקה", T4) with no question open — open the invoice. */
  awaitingReview: boolean;
  /** A (non-waived) duplicate copy: held — "don't pay this copy", never a credit to ask for. */
  duplicate: boolean;
  /** G-09: a page of this invoice still waits for a person's decision in the inbox — held ("עמוד פתוח"). */
  openPageQuestion: boolean;
  /** G-09 (round 9): checked as ONE invoice with this one, which carries the total — held, calmly (T4: "נכללת בחשבונית …"). */
  paidWith: string | null;
  /** The claimable ₪ of the duplicate finding(s) (= the copy's total incl. VAT); not in pending / credit. */
  duplicateIls: number;
  totalInclVat: number;
  totalExclVat: number;
  /** Open / escalated claimable ₪ (waits for a decision). */
  pendingIls: number;
  /** Accepted claimable ₪ — the credit to ask for. */
  creditIls: number;
  /** Claimable lines (open, escalated, accepted), capped exactly like the letters. */
  claims: PayRunClaim[];
}

export interface PayRunSupplier {
  key: string;
  supplierName: string | null;
  supplierNameEn: string | null;
  invoices: PayRunInvoice[];
  /** Σ invoice totals incl. VAT per status. */
  payIls: number;
  holdIls: number;
  claimIls: number;
  /** Σ accepted credit ₪ (letters' basis per line, see PayRunClaim.basis). */
  creditIls: number;
  /** Σ open/escalated claimable ₪. */
  pendingIls: number;
  /** Σ totals incl. VAT of invoices waiting for their PO link (T4; not in pay / hold). */
  linkIls: number;
}

export interface PayRunResult {
  /** G-08: may this role answer questions in the mapper? (never the bookkeeper) */
  canAnswer: boolean;
  enabled: boolean;
  monthStart: string | null;
  monthEnd: string | null;
  suppliers: PayRunSupplier[];
  totals: {
    invoices: number;
    payIls: number;
    /**
     * What the pay-run page (payRun.list, same month) lets you pay: Σ totals incl. VAT of the
     * invoices with no hold — 'pay' AND 'claim' (a credit still asked for doesn't stop the
     * payment; list keeps those rows selectable). The home row shows THIS, never payIls alone.
     */
    payableIls: number;
    payableCount: number;
    holdIls: number;
    claimIls: number;
    creditIls: number;
    pendingIls: number;
    /** Invoices waiting for their PO link (T4), and their totals incl. VAT. */
    linkIls: number;
    linkCount: number;
  };
}

/** Waits for a decision (G-05 DISCREPANCY_DECIDABLE). */
const OPEN = new Set<string>(DISCREPANCY_DECIDABLE);
/** A duplicate finding that still holds the copy (G-05 DUPLICATE_HOLDING). */
const CLAIMABLE_DUP = new Set<string>(DUPLICATE_HOLDING);

const ag = (v: number) => Math.round(v * 100);
const ils = (a: number) => a / 100;
const EMPTY_TOTALS = { invoices: 0, payIls: 0, payableIls: 0, payableCount: 0, holdIls: 0, claimIls: 0, creditIls: 0, pendingIls: 0, linkIls: 0, linkCount: 0 };

type Row = Record<string, unknown>;
const rowsOf = (res: unknown): Row[] => (Array.isArray(res) ? (res as Row[]) : ((res as { rows?: Row[] }).rows ?? []));
const iso = (v: unknown): string => (v instanceof Date ? v.toISOString() : new Date(String(v)).toISOString());

/** Pure: one invoice's pay-run status from its breakdown entry (null = no finding at all). */
export function payRunStatusOf(b: LeakBreakdownInvoice | null): {
  status: PayRunStatus;
  duplicate: boolean;
  duplicateIls: number;
  claims: PayRunClaim[];
  pendingIls: number;
  creditIls: number;
} {
  if (!b) return { status: 'pay', duplicate: false, duplicateIls: 0, claims: [], pendingIls: 0, creditIls: 0 };
  const lines = claimableLines(b);
  // G-14 Q3: to decide vs credit by the allocator's tier, not by status — a line holding a live
  // claim credits what is still outstanding on it, whatever its resolution status (one "claimed").
  const undecidedIds = new Set(lines.filter((c) => c.undecided).map((c) => c.line.discrepancyId));
  const claims = lines.map(({ line, amount, basis }) => ({
    discrepancyId: line.discrepancyId,
    type: line.type,
    resolutionStatus: line.resolutionStatus,
    amount,
    basis,
    productName: line.productName,
    productNameEn: line.productNameEn,
    lineDescription: line.lineDescription,
    lineDescriptionEn: line.lineDescriptionEn,
  }));
  // An unpaid duplicate copy is not a credit to ask for: the action is "don't pay this copy".
  // Its ₪ (the copy's total incl. VAT) stays out of pending / credit and out of the pay total.
  const isDup = (c: { type: string }) => c.type === 'DUPLICATE_INVOICE';
  const duplicate = b.lines.some((l) => l.countsAsLeak && isDup(l) && CLAIMABLE_DUP.has(l.resolutionStatus));
  const duplicateIls = sumClaims(claims.filter(isDup));
  const rest = claims.filter((c) => !isDup(c));
  const pendingIls = sumClaims(rest.filter((c) => undecidedIds.has(c.discrepancyId)));
  const creditIls = sumClaims(rest.filter((c) => !undecidedIds.has(c.discrepancyId)));
  // An open / escalated leak finding holds the invoice, even one whose ₪ the cap already used up —
  // but, like the claimable rule, only a real one: a ₪0 line (the engine's QTY_SHORT "twin" of a
  // billed QTY_OVER) or a non-leak line never keeps an invoice on hold.
  const waiting =
    duplicate ||
    b.pendingLink ||
    b.lines.some((l) => l.countsAsLeak && OPEN.has(l.resolutionStatus) && Math.abs(l.deltaAmount) > 0);
  const status: PayRunStatus = waiting ? 'hold' : creditIls > 0 ? 'claim' : 'pay';
  return { status, duplicate, duplicateIls, claims, pendingIls, creditIls };
}

/** The unpaid, read invoices of `rid` (optionally inside an invoice-month window) with every pay-run input. */
function unpaidInvoicesSql(rid: string, window: { start: string; end: string } | null, ids?: readonly string[]) {
  const idsSql = ids ? (ids.length ? sql`AND i.id IN (${sql.join(ids.map((id) => sql`${id}::uuid`), sql`, `)})` : sql`AND false`) : sql``;
  const windowSql = window
    ? sql`AND COALESCE(i.invoice_date, i.created_at) >= ${window.start}::timestamptz
          AND COALESCE(i.invoice_date, i.created_at) < ${window.end}::timestamptz`
    : sql``;
  return sql`
        SELECT i.id, i.invoice_number, i.status AS inv_status, COALESCE(i.invoice_date, i.created_at) AS at,
               -- G-08: OCR held it for a person (review reasons), not a consolidated invoice waiting for its link.
               (jsonb_typeof(i.ocr_payload -> 'raw' -> 'reviewReasons') = 'array'
                 AND jsonb_array_length(i.ocr_payload -> 'raw' -> 'reviewReasons') > 0
                 AND COALESCE(i.ocr_payload -> 'raw' ->> 'kind', '') <> 'consolidated') AS review_held,
               COALESCE(i.total_incl_vat, 0) AS total_incl, COALESCE(i.total_excl_vat, 0) AS total_excl, i.total_incl_vat IS NULL AS no_total,
               COALESCE(i.ocr_payload -> 'raw' ->> 'kind' = 'consolidated', false) AS consolidated,
               i.supplier_id, s.name AS supplier_name, s.name_en AS supplier_name_en,
               -- G-14 Q3: does it have any leak line? Only those need the per-invoice leak batch.
               EXISTS (
                 SELECT 1 FROM match_runs mr1
                 JOIN discrepancies d ON d.match_run_id = mr1.id AND d.restaurant_id = ${rid}
                 WHERE mr1.invoice_id = i.id AND mr1.restaurant_id = ${rid} AND ${LEAK_FILTER}
               ) AS has_leak,
               -- Guard for an id the leak batch does not return (it returns every listed id with a
               -- leak line): any open warn/block finding still holds it (never payable by omission).
               EXISTS (
                 SELECT 1 FROM match_runs mr2
                 JOIN discrepancies d ON d.match_run_id = mr2.id AND d.restaurant_id = ${rid}
                 WHERE mr2.invoice_id = i.id AND mr2.restaurant_id = ${rid}
                   AND d.severity IN ('warn','block') AND ${discrepancyDecidableSql(sql`d.resolution_status`)}
                   AND d.type NOT IN (${LEAK_EXCLUDED_SQL}) AND ABS(d.delta_amount) > 0
               ) AS has_open,
               -- …and accepted real findings (not tolerated) still ask for a credit (Σ |Δ|, capped
               -- at the invoice total), never "can pay" — same guard.
               (
                 SELECT LEAST(COALESCE(SUM(ABS(d.delta_amount)), 0), COALESCE(i.total_incl_vat, 0))
                 FROM match_runs mr3
                 JOIN discrepancies d ON d.match_run_id = mr3.id AND d.restaurant_id = ${rid}
                 WHERE mr3.invoice_id = i.id AND mr3.restaurant_id = ${rid}
                   AND d.severity IN ('warn','block') AND ${statusInSql(sql`d.resolution_status`, CLAIMABLE_DECIDED_STATUSES)}
                   AND d.type NOT IN (${NOT_A_CREDIT_SQL}) AND ABS(d.delta_amount) > 0
                   -- G-14 Q3 / owner M7: a tolerance row the engine auto-approved is waived.
                   AND NOT ${TOLERATED_SQL}
               ) AS accepted_ils,
               -- …a non-waived duplicate copy is held ("don't pay this copy"); its ₪ is the copy's total.
               (
                 SELECT LEAST(COALESCE(SUM(ABS(d.delta_amount)), 0), COALESCE(i.total_incl_vat, 0))
                 FROM match_runs mr4
                 JOIN discrepancies d ON d.match_run_id = mr4.id AND d.restaurant_id = ${rid}
                 WHERE mr4.invoice_id = i.id AND mr4.restaurant_id = ${rid}
                   AND d.type = 'DUPLICATE_INVOICE' AND d.severity IN ('warn','block')
                   AND ${duplicateHoldingSql(sql`d.resolution_status`)}
               ) AS dup_ils,
               EXISTS (
                 SELECT 1 FROM match_runs mr5
                 JOIN discrepancies d ON d.match_run_id = mr5.id AND d.restaurant_id = ${rid}
                 WHERE mr5.invoice_id = i.id AND mr5.restaurant_id = ${rid}
                   AND d.type = 'DUPLICATE_INVOICE' AND d.severity IN ('warn','block')
                   AND ${duplicateHoldingSql(sql`d.resolution_status`)}
               ) AS has_dup,
               -- …and an open unordered arrival means the invoice still waits for its PO link.
               EXISTS (
                 SELECT 1 FROM match_runs mr6
                 JOIN discrepancies d ON d.match_run_id = mr6.id AND d.restaurant_id = ${rid}
                 WHERE mr6.invoice_id = i.id AND mr6.restaurant_id = ${rid}
                   AND d.type = 'UNORDERED_ARRIVAL' AND ${discrepancyDecidableSql(sql`d.resolution_status`)}
               ) AS has_ua,
               ${invoiceCheckedSql(sql`i.id`, rid)} AS matched,
               -- …a receiving scan the OCR held for its receipt's count (#94, same rule as the hero).
               ${scanAwaitingCountSql(rid, sql`i`)} AS counting,
               -- G-08: held for a "זה אותו מוצר?" question (same rule as the hero).
               ${AWAITING_QUESTION_SQL} AS question,
               -- G-09: a page question is open in the inbox (never "pay" while a page is undecided).
               ${openPageQuestionSql(rid, sql`i.id`)} AS open_page,
               -- G-09 (round 9): checked as one invoice with another that carries the total.
               i.ocr_payload -> 'raw' -> 'paidWith' ->> 'invoiceId' AS paid_with,
               -- round 10 (P6): the carrier still exists and is itself payable (not included elsewhere)
               -- round 18 (F5): a primary-key probe (uuid), never a text compare against every invoice
               EXISTS (SELECT 1 FROM invoices c
                        WHERE c.restaurant_id = ${rid}
                          AND c.id = ${uuidOrNullSql(sql`i.ocr_payload -> 'raw' -> 'paidWith' ->> 'invoiceId'`)}
                          AND (c.ocr_payload -> 'raw' -> 'paidWith') IS NULL) AS carrier_ok,
               -- W2-03: due-date inputs (agreed terms, human due date, G-17 printed values).
               s.payment_terms, i.due_date,
               i.ocr_payload -> 'raw' ->> 'printedDueDate' AS printed_due_date,
               i.ocr_payload -> 'raw' ->> 'printedTerms' AS printed_terms,
               -- …and who the oldest open real finding waits for, since when.
               (
                 SELECT d.requires_role::text FROM match_runs mr7
                 JOIN discrepancies d ON d.match_run_id = mr7.id AND d.restaurant_id = ${rid}
                 WHERE mr7.invoice_id = i.id AND mr7.restaurant_id = ${rid}
                   AND d.severity IN ('warn','block') AND ${discrepancyDecidableSql(sql`d.resolution_status`)}
                   AND ABS(COALESCE(d.delta_amount, 0)) > 0
                 ORDER BY d.created_at, d.id LIMIT 1
               ) AS open_role,
               (
                 SELECT MIN(d.created_at) FROM match_runs mr8
                 JOIN discrepancies d ON d.match_run_id = mr8.id AND d.restaurant_id = ${rid}
                 WHERE mr8.invoice_id = i.id AND mr8.restaurant_id = ${rid}
                   AND d.severity IN ('warn','block') AND ${discrepancyDecidableSql(sql`d.resolution_status`)}
                   AND ABS(COALESCE(d.delta_amount, 0)) > 0
               ) AS open_since
        FROM invoices i
        LEFT JOIN suppliers s ON s.id = i.supplier_id AND s.restaurant_id = ${rid}
        WHERE i.restaurant_id = ${rid}
          AND i.status <> 'paid'
          -- A supplier's credit note (or a delivery note, a quote, a receipt) is not waiting to be paid.
          AND ${isPurchaseSql('i')}
          -- AU-10: a paper a person ruled a copy is not waiting to be paid.
          AND NOT ${confirmedCopySql('i')}
          ${windowSql}
          ${idsSql}
          -- Checked invoices, plus the read-but-unmatched ones (consolidated invoices waiting
          -- for their PO link, shown as T4 "waiting to be linked"); not invoices still in OCR.
          AND i.status <> 'ocr_pending'
        ORDER BY at DESC, i.invoice_number
  `;
}

/** Marks on each consolidated row whether a person released it for payment (match/consolidatedRelease.ts). */
async function readReleases(db: Database, rid: string, raw: Row[]): Promise<Row[]> {
  const ids = raw.filter((r) => r.consolidated === true).map((r) => String(r.id));
  const standing = ids.length > 0 ? await releaseStandings(db, rid, ids) : null;
  return standing?.size ? raw.map((r) => ({ ...r, release: standing.get(String(r.id)) })) : raw;
}

/** One SQL row (+ its breakdown entry, if any) → its pay-run invoice. Shared by `month` and `list`. */
function invoiceOfRow(row: Row, b: LeakBreakdownInvoice | null): PayRunInvoice {
  const s = payRunStatusOf(b);
  // Guard: an invoice the leak batch did not return (G-14 Q3: every listed invoice with a leak
  // line is in it, so normally none): an open real finding still holds it; an unmatched one
  // waits for its link.
  if (!b && row.has_open === true) s.status = 'hold';
  if (!b && Number(row.accepted_ils ?? 0) > 0) {
    s.creditIls = Math.round(Number(row.accepted_ils) * 100) / 100;
    if (s.status === 'pay') s.status = 'claim';
  }
  if (!b && row.has_dup === true) {
    s.duplicate = true;
    s.duplicateIls = Math.round(Number(row.dup_ils ?? 0) * 100) / 100;
    s.status = 'hold';
  }
  // Waiting for the count (#94): no run yet, but bound to its order — held, not T4.
  const awaitingCount = row.matched !== true && row.counting === true;
  // G-08: a question to answer, not "waiting to be linked to an order".
  const awaitingQuestion = !awaitingCount && row.matched !== true && row.question === true;
  // …and held for a person with no question open (confidence / lowLines): "לבדיקה".
  const awaitingReview =
    !awaitingCount &&
    !awaitingQuestion &&
    row.matched !== true &&
    row.inv_status === 'parsed' &&
    row.review_held === true &&
    row.has_dup !== true;
  const pendingLink =
    !awaitingCount &&
    !awaitingQuestion &&
    !awaitingReview &&
    // A person released it for payment: nothing to link. Changed since: held again.
    row.release !== 'live' &&
    (row.release === 'held' || (b?.pendingLink ?? false) || row.matched !== true || (!b && row.has_ua === true));
  if (pendingLink || awaitingCount || awaitingQuestion || awaitingReview) s.status = 'hold';
  // G-09: a page question is open in the inbox — never "pay" while a page is undecided.
  const openPageQuestion = row.open_page === true;
  if (openPageQuestion) s.status = 'hold';
  // Round 9 (N4): its ₪ is inside the invoice that carries the document total — never paid on
  // its own. Round 10 (P6): a carrier that is gone or itself "included" is an open question, never T4.
  const brokenCarrier = row.paid_with != null && row.carrier_ok !== true;
  const paidWith = row.paid_with == null || brokenCarrier ? null : String(row.paid_with);
  if (row.paid_with != null) s.status = 'hold';
  return {
    invoiceId: String(row.id),
    invoiceNumber: row.invoice_number == null ? null : String(row.invoice_number),
    invoiceDate: iso(row.at),
    status: s.status,
    pendingLink,
    awaitingCount,
    awaitingQuestion,
    awaitingReview,
    duplicate: s.duplicate,
    openPageQuestion: openPageQuestion || brokenCarrier,
    paidWith,
    duplicateIls: s.duplicateIls,
    totalInclVat: Number(row.total_incl),
    totalExclVat: Number(row.total_excl),
    pendingIls: s.pendingIls,
    creditIls: s.creditIls,
    claims: s.claims,
  };
}

/**
 * Everything the pay run reads for one restaurant (optionally one invoice month): the unpaid
 * rows, their capped-leak breakdown and the VAT-at-risk map (read ONCE per request). Shared by
 * `list` and `computePayRunPayable`, so the page and the nav badge classify the same rows.
 */
async function loadPayRunInputs(db: Database, rid: string, monthOffset: 0 | -1 | undefined, now: Date, ids?: readonly string[]) {
  let window: { start: string; end: string } | null = null;
  if (monthOffset !== undefined) {
    const hero = await computeLeakHero(db, rid, { monthOffset, now });
    window = { start: hero.monthStart, end: hero.monthEnd };
  }
  const raw = await readReleases(db, rid, rowsOf(await db.execute(unpaidInvoicesSql(rid, window, ids))));
  // Per-invoice capped leak for every listed invoice WITH a leak line (G-14 Q3: the batch
  // computeInvoicesLeak, no 200-row window; an invoice with no leak line has nothing to cap),
  // so each row's claim ₪ comes from the same lines and rules as the letters.
  let byInvoice = new Map<string, LeakBreakdownInvoice>();
  const leaky = raw.filter((r) => r.has_leak === true).map((r) => String(r.id));
  if (leaky.length) byInvoice = await computeInvoicesLeak(db, rid, leaky);
  // "חסר מספר הקצאה" hold — read-only reuse of vatAtRisk(), only when there is a row to hold.
  const vatByInvoice = raw.length
    ? new Map((await vatAtRisk(db, rid, 'all', { now })).rows.map((r) => [r.invoiceId, r.vatAtRisk]))
    : new Map<string, number>();
  return { window, raw, byInvoice, vatByInvoice };
}

/** One unpaid row → its invoice + hold reasons (empty = payable). The ONE payable rule. */
function classifyPayRunRow(
  row: Row,
  byInvoice: Map<string, LeakBreakdownInvoice>,
  vatByInvoice: Map<string, number>,
  viewerRole: UserRole,
  today: string,
): { inv: PayRunInvoice; holds: HoldReason[] } {
  const inv = invoiceOfRow(row, byInvoice.get(String(row.id)) ?? null);
  const openSince = row.open_since == null ? null : jerusalemDayKey(iso(row.open_since));
  const holds = holdReasonsOf({
    status: inv.status,
    pendingLink: inv.pendingLink,
    awaitingCount: inv.awaitingCount,
    awaitingQuestion: inv.awaitingQuestion,
    awaitingReview: inv.awaitingReview,
    duplicate: inv.duplicate,
    duplicateIls: inv.duplicateIls,
    pendingIls: inv.pendingIls,
    totalInclVat: inv.totalInclVat,
    openRole: (row.open_role as UserRole | null) ?? null,
    openDays: openSince ? Math.max(0, daysFrom(openSince, today)) : null,
    viewerRole,
    missingAllocationVatIls: vatByInvoice.get(inv.invoiceId) ?? null,
    // TODO(G-04 addendum): read the consolidated proposal's `note_billed_twice` overlap ₪.
    noteBilledTwiceIls: null,
    // G-09: a page question still open in the inbox, and a page "checked together" into its carrier
    openPageQuestion: inv.openPageQuestion,
    paidWith: inv.paidWith,
  });
  return { inv, holds };
}

/** An invoice whose amount cannot be paid out: its total was not read, or it is a credit note (below ₪0). */
const noAmountOf = (row: Row) => row.no_total === true || Number(row.total_incl) < 0;

/**
 * The unpaid invoices as the pay run reads and classifies them (all, or only these ids), for whoever
 * acts on them (payRun/markPaid.ts): the same rows, the same rule.
 */
export async function payRunRowsOf(db: Database, rid: string, role: UserRole, opts: { invoiceIds?: readonly string[]; now?: Date } = {}) {
  const now = opts.now ?? new Date();
  const { raw, byInvoice, vatByInvoice } = await withJitOff(db, (tx) => loadPayRunInputs(tx, rid, undefined, now, opts.invoiceIds));
  const today = jerusalemDayKey(now)!;
  return raw.map((row) => ({
    ...classifyPayRunRow(row, byInvoice, vatByInvoice, role, today),
    status: String(row.inv_status),
    supplierId: row.supplier_id == null ? null : String(row.supplier_id),
    supplierName: row.supplier_name == null ? null : String(row.supplier_name),
    supplierNameEn: row.supplier_name_en == null ? null : String(row.supplier_name_en),
    noTotal: row.no_total === true,
    noAmount: noAmountOf(row),
  }));
}

export interface PayRunPayable {
  enabled: boolean;
  payableIls: number;
  payableCount: number;
  /** Σ totals incl. VAT of rows with any hold (link / count / question / review included). */
  heldIls: number;
  heldCount: number;
}

/**
 * What the pay-run page lets you pay — `payRun.list(window).totals` without building rows (no
 * due dates, terms checks or sort). The nav badge and the chain strip read THIS, so they show
 * the figure of the page they open. Runs inside the caller's RLS transaction.
 */
export async function computePayRunPayable(
  db: Database,
  rid: string,
  role: UserRole,
  monthOffset?: 0 | -1,
  now: Date = new Date(),
): Promise<PayRunPayable> {
  if (!(await flagOn(db, rid))) return { enabled: false, payableIls: 0, payableCount: 0, heldIls: 0, heldCount: 0 };
  const today = jerusalemDayKey(now)!;
  const { raw, byInvoice, vatByInvoice } = await loadPayRunInputs(db, rid, monthOffset, now);
  const a = { payable: 0, held: 0 };
  let payableCount = 0;
  let heldCount = 0;
  for (const row of raw) {
    const { inv, holds } = classifyPayRunRow(row, byInvoice, vatByInvoice, role, today);
    // G-09 (round 9): included in another invoice — its ₪ counted once, at the carrier (payRun.list's rule)
    if (inv.paidWith) continue;
    if (holds.length === 0) {
      a.payable += ag(inv.totalInclVat);
      payableCount += 1;
    } else {
      a.held += ag(inv.totalInclVat);
      heldCount += 1;
    }
  }
  return { enabled: true, payableIls: ils(a.payable), payableCount, heldIls: ils(a.held), heldCount };
}

/**
 * Payable / held from ONE payRun.month result — for readers that already hold the month (chain
 * strip under a month window, review 4 of #384). The month classifies by the same rule as
 * holdReasonsOf (pay | claim with no link wait and no VAT at risk), so payable = pay + claim and
 * held = hold + link. Pinned against payRun.list(window).totals in payrun-month-vat-hold.test.ts.
 */
export function payableOfMonth(m: PayRunResult): PayRunPayable {
  const t = m.totals;
  return {
    enabled: m.enabled,
    payableIls: t.payableIls,
    payableCount: t.payableCount,
    heldIls: ils(ag(t.holdIls) + ag(t.linkIls)),
    // G-09 (round 18 F6): a page included in another invoice is counted once, at its carrier —
    // as payRun.list and computePayRunPayable count it — never as a held invoice of its own.
    heldCount: m.suppliers.reduce((n, sp) => n + sp.invoices.filter((i) => !i.paidWith).length, 0) - t.payableCount,
  };
}

async function flagOn(db: Database, rid: string): Promise<boolean> {
  return isFeatureOn(db, rid, 'payRun');
}

// ─────────────────────────────────────────────────────────────────────────────
// W2-03 · the due-date desk: all unpaid checked invoices, bucketed by due date.
// ─────────────────────────────────────────────────────────────────────────────

/**
 * G-17's `termsCheck(agreedTerms, invoiceDate, printedTerms, printedDueDate)` result.
 * INTERIM (TODO(G-17)): a local stub with G-17's signature, on the ONE parser in
 * lib/dueDate. Swap the import for `lib/termsCheck` when G-17 lands; delete this.
 */
export interface TermsCheckResult {
  verdict: 'ok' | 'shorter' | 'unknown';
  /** The due day from the agreed supplier terms. */
  agreedDue: string | null;
  /** The due day the paper states (printed date, else printed terms). */
  printedDue: string | null;
  printedSource: 'date' | 'terms' | null;
}
export function termsCheckStub(
  agreedTerms: string | null | undefined,
  invoiceDate: Date | string | null | undefined,
  printedTerms: string | null | undefined,
  printedDueDate: Date | string | null | undefined,
): TermsCheckResult {
  const invDay = jerusalemDayKey(invoiceDate);
  const agreedDue = invDay ? dueDateFromTerms(invDay, parsePaymentTerms(agreedTerms)) : null;
  // A printed date wins over printed terms when the two disagree (G-17 §5).
  const fromDate = jerusalemDayKey(printedDueDate);
  const fromTerms = invDay ? dueDateFromTerms(invDay, parsePaymentTerms(printedTerms)) : null;
  const printedDue = fromDate ?? fromTerms;
  const printedSource = fromDate ? 'date' : fromTerms ? 'terms' : null;
  if (!agreedDue || !printedDue) return { verdict: 'unknown', agreedDue, printedDue, printedSource };
  return { verdict: printedDue < agreedDue ? 'shorter' : 'ok', agreedDue, printedDue, printedSource };
}

/** Why a row can't be paid now — each one is shown as text, never only as a colour. */
export type HoldReason =
  | {
      kind: 'decision';
      /**
       * Who decides: the oldest open finding's routed role (null = owner / manager). `payRun.list`
       * answers with whose it is: the owner when nobody holds that role (`invoices/holders.ts`).
       */
      waitingFor: UserRole | null;
      /** Whole Israeli days the oldest open finding has waited. */
      days: number;
      /** ₪ in dispute (open / escalated claimable) out of the invoice total. */
      disputeIls: number;
      ofIls: number;
      /** The viewer may decide it ("החליטו"); else "שלחו תזכורת". */
      canAct: boolean;
    }
  | { kind: 'duplicate'; ils: number }
  | { kind: 'pending_link' }
  | { kind: 'awaiting_count' }
  /** G-08: a "זה אותו מוצר?" question to answer first (T4). */
  | { kind: 'awaiting_question' }
  /** G-08: held by OCR for a person, "לבדיקה" (T4). */
  | { kind: 'awaiting_review' }
  | { kind: 'missing_allocation'; vatIls: number }
  /** G-04 consolidated flag: the same delivery note billed twice; ₪ = the overlap. */
  | { kind: 'note_billed_twice'; ils: number }
  /** G-09: a page of this invoice waits for a person in the inbox (T2 — answer it first). */
  | { kind: 'page_question' }
  /** G-09 (round 9): checked as ONE invoice with `invoiceId`, which carries the total (T4 — never summed). */
  | { kind: 'included_in'; invoiceId: string };

export interface HoldInputs {
  status: PayRunStatus;
  pendingLink: boolean;
  awaitingCount: boolean;
  awaitingQuestion?: boolean;
  awaitingReview?: boolean;
  duplicate: boolean;
  duplicateIls: number;
  pendingIls: number;
  totalInclVat: number;
  openRole: UserRole | null;
  openDays: number | null;
  viewerRole: UserRole;
  /** VAT at risk when the allocation number is missing / malformed (vatAtRisk()). */
  missingAllocationVatIls: number | null;
  /** G-04 `note_billed_twice` overlap ₪ (null until G-04's addendum is on the base). */
  noteBilledTwiceIls: number | null;
  /** G-09: an open page question (or a carrier that is gone). */
  openPageQuestion?: boolean;
  /** G-09 (round 9): included in this invoice (its ₪ is counted there). */
  paidWith?: string | null;
}

/** Pure: the hold reasons of one unpaid row (empty = payable). */
export function holdReasonsOf(h: HoldInputs): HoldReason[] {
  const out: HoldReason[] = [];
  // G-09: included in another invoice — the only reason shown (its ₪ is paid there).
  if (h.paidWith) return [{ kind: 'included_in', invoiceId: h.paidWith }];
  if (h.openPageQuestion) out.push({ kind: 'page_question' });
  if (h.duplicate) out.push({ kind: 'duplicate', ils: h.duplicateIls });
  if (h.pendingLink) out.push({ kind: 'pending_link' });
  if (h.awaitingCount) out.push({ kind: 'awaiting_count' });
  if (h.awaitingQuestion) out.push({ kind: 'awaiting_question' });
  if (h.awaitingReview) out.push({ kind: 'awaiting_review' });
  if (h.noteBilledTwiceIls != null && h.noteBilledTwiceIls > 0) {
    out.push({ kind: 'note_billed_twice', ils: h.noteBilledTwiceIls });
  }
  if (h.status === 'hold' && !h.openPageQuestion && !h.duplicate && !h.pendingLink && !h.awaitingCount && !h.awaitingQuestion && !h.awaitingReview) {
    out.push({
      kind: 'decision',
      waitingFor: h.openRole,
      days: Math.max(0, h.openDays ?? 0),
      disputeIls: h.pendingIls,
      ofIls: h.totalInclVat,
      canAct: canActOn(h.viewerRole, h.openRole),
    });
  }
  if (h.missingAllocationVatIls != null && h.missingAllocationVatIls > 0) {
    out.push({ kind: 'missing_allocation', vatIls: h.missingAllocationVatIls });
  }
  return out;
}

export interface PayRunRow extends PayRunInvoice {
  /** The invoice's DB status — the client sends it back as `expectedStatus` (stale ⇒ CONFLICT). */
  invoiceStatus: string;
  supplierKey: string;
  supplierName: string | null;
  supplierNameEn: string | null;
  /** 'YYYY-MM-DD' Israeli day (computeDueDate), or null = "אין תנאי תשלום · הגדירו". */
  dueDate: string | null;
  dueSource: DueDateSource;
  bucket: DueBucket;
  /** Whole days from today to the due day (negative = overdue). */
  daysToDue: number | null;
  /** The supplier's agreed terms exceed the Payment-Delays law ceiling ("מעבר לתקרת החוק"). */
  exceedsLawLimit: boolean;
  /** G-17 "תנאים קצרים מהמוסכם" (warn chip; never ₪). */
  termsCheck: TermsCheckResult;
  holds: HoldReason[];
  /** Can go into a mark-paid batch: no hold of any kind. */
  selectable: boolean;
  /** Payable, and only the owner marks it (owner decision 11.11). Never the threshold or the reason. */
  ownerOnly: boolean;
  /** Payable, but there is no amount to record: the total was not read, or it is a credit note. */
  noAmount: boolean;
  /** This viewer may mark it now. */
  canMark: boolean;
}

export interface PayRunListResult {
  enabled: boolean;
  /** Israeli day the buckets were computed for. */
  today: string;
  /** Set when the "לפי חודש חשבונית" filter (`?m=`) is on. */
  monthStart: string | null;
  monthEnd: string | null;
  /** Due date ascending (unknown last). */
  rows: PayRunRow[];
  buckets: Record<DueBucket, { count: number; ils: number }>;
  totals: {
    invoices: number;
    /** Σ totals incl. VAT of selectable rows. */
    payableIls: number;
    payableCount: number;
    heldIls: number;
    heldCount: number;
    /** Σ ₪ in dispute on held rows. */
    disputeIls: number;
    /** Σ accepted credit ₪ (to offset before payment, decision 19). */
    creditIls: number;
  };
  /** The server switch; the screen offers "סימון כשולם" only when it is on. */
  markPaidEnabled: boolean;
  /** The first day's action for old invoices: the owner's alone, null for everyone else. */
  past: PastOffer | null;
  /** G-08: may this role answer questions in the mapper? (never the bookkeeper) */
  canAnswer: boolean;
}

const BUCKETS: DueBucket[] = ['overdue', 'this_week', 'next_week', 'later', 'unknown'];

/** Pure: sort due date ascending, unknown last, then invoice date, then number. */
export function sortByDue(a: PayRunRow, b: PayRunRow): number {
  if (a.dueDate !== b.dueDate) {
    if (a.dueDate == null) return 1;
    if (b.dueDate == null) return -1;
    return a.dueDate < b.dueDate ? -1 : 1;
  }
  return (
    a.invoiceDate.localeCompare(b.invoiceDate) ||
    (a.invoiceNumber ?? '').localeCompare(b.invoiceNumber ?? '')
  );
}

const ITEM = z.object({
  invoiceId: z.string().uuid().toLowerCase(),
  /** The status the client saw; a stale one is a CONFLICT (G-05 `expectedFrom`). */
  expectedStatus: z.enum(invoiceStatus.enumValues),
});
const ITEMS = z
  .array(ITEM)
  .min(1)
  .max(200)
  .refine((l) => new Set(l.map((i) => i.invoiceId)).size === l.length, 'a batch lists each row once');
/**
 * The payment methods mark-paid accepts — exactly H-03's signed 0072 `invoices_payment_method_check`
 * and G-05's `PAYMENT_METHODS` (lifecycle/machines.ts). A parity test pins the two together.
 * 'offset' = a supplier credit used as payment.
 */
export const PAY_RUN_PAYMENT_METHODS = ['bank_transfer', 'check', 'cash', 'card', 'offset', 'other'] as const;
export type PayRunPaymentMethod = (typeof PAY_RUN_PAYMENT_METHODS)[number];
/** Legacy spellings a stale client may still send; normalised before validation. */
const LEGACY_PAYMENT_METHOD: Record<string, PayRunPaymentMethod> = { credit_card: 'card' };
export const paymentMethodInput = z.preprocess(
  (v) => (typeof v === 'string' && v in LEGACY_PAYMENT_METHOD ? LEGACY_PAYMENT_METHOD[v] : v),
  z.enum(PAY_RUN_PAYMENT_METHODS),
);

const DAY = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const DEDUCTION_KEY = z.string().regex(/^(credit|gap):[0-9a-f-]{36}$/);
const LEAVE_OUT = z.array(DEDUCTION_KEY).max(2000);
const MARK_PAID_INPUT = z.object({
  items: z
    .array(ITEM.extend({ /** The total the person saw, integer agorot: another one now is a CONFLICT. */ expectedTotalAgorot: z.number().int().optional(), /** What was left to pay on it, after what comes off (payRun.deductions). */ expectedPayAgorot: z.number().int().nonnegative().optional() }))
    .min(1)
    .max(200)
    .refine((l) => new Set(l.map((i) => i.invoiceId)).size === l.length, 'a batch lists each row once'),
  /** 'YYYY-MM-DD' Israeli day the payment went out. */
  paidOn: DAY,
  method: paymentMethodInput,
  reference: z.string().trim().max(120).optional(),
  /** AU-14: the soft pre-flight flags the person ticked in the confirm dialog, per invoice. */
  acknowledgedFlags: acknowledgedFlagsSchema,
  /** The rows a press left out of this payment, and the rows the dialog showed coming off. */
  leaveOut: LEAVE_OUT.optional(),
  seen: z.array(z.object({ key: DEDUCTION_KEY, invoiceId: z.string().uuid(), amountAgorot: z.number().int().positive() })).max(5000).optional(),
  clientMutationId: z.string().min(8).max(80),
});
const REASON = z.string().trim().min(3).max(300);
const UNMARK_PAID_INPUT = z.object({
  items: ITEMS,
  /** The `markId` of the mark it takes back: the message right after it, with no typed reason. */
  undoOf: z.string().min(8).max(80).optional(),
  /** Owner decision I7 (7.11): any later undo needs a reason; the server refuses one without. */
  reason: REASON.optional(),
  clientMutationId: z.string().min(8).max(80),
});

/**
 * Every item must be one of the caller's invoices. A foreign or unknown id is
 * NOT_FOUND for the whole batch (all-or-nothing) — never a hint that it exists.
 */
async function assertOwnInvoices(
  db: Database,
  rid: string,
  ids: string[],
): Promise<Map<string, string>> {
  const uniq = [...new Set(ids)];
  const res = uniq.length === 0 ? [] : await db.execute(sql`
    SELECT i.id, i.status FROM invoices i
    WHERE i.restaurant_id = ${rid} AND i.id IN (${sql.join(
      uniq.map((id) => sql`${id}::uuid`),
      sql`, `,
    )})
  `);
  const found = new Map(rowsOf(res).map((r) => [String(r.id), String(r.status)]));
  if (found.size !== uniq.length)
    throw new TRPCError({ code: 'NOT_FOUND', message: 'payRun.invoiceNotFound' });
  // Same gate as list / month: the pay run must be on for this restaurant (checked after
  // ownership, so a foreign id never learns anything from the flag).
  if (!(await flagOn(db, rid))) throw new TRPCError({ code: 'PRECONDITION_FAILED', message: 'payRun.disabled' });
  return found;
}

/** Ownership first (a foreign id learns nothing), then the restaurant's option, then the switch. */
async function assertMayMark(ctx: { db: Database; session: { restaurantId: string } }, ids: string[]): Promise<void> {
  await assertOwnInvoices(ctx.db, ctx.session.restaurantId, ids);
  if (!(await markPaidEnabled(ctx.db))) throw new TRPCError({ code: 'NOT_IMPLEMENTED', message: 'payRun.markPaidOff' });
}
const actorOf = (ctx: { db: Database; session: { restaurantId: string; userId: string; role: UserRole } }) => ({ db: ctx.db, ...ctx.session });
const PAST_IDS = z.array(z.string().uuid().toLowerCase()).min(1).max(PAST_MAX);

export const payRunRouter = router({
  /** AU-14: `payRun.preflight` + `payRun.remittanceText` (payRun/procedures.ts). */
  ...makePreflightProcedures(),

  /** Cheap: is the pay run on for the active restaurant (the approvals page links to it)? */
  enabled: financeProcedure.query(async ({ ctx }) => flagOn(ctx.db, ctx.session.restaurantId)),

  month: financeProcedure
    .input(z.object({ monthOffset: z.union([z.literal(0), z.literal(-1)]).default(0) }).optional())
    .query(({ ctx, input }): Promise<PayRunResult> =>
      // round 19 (B): JIT off for the read itself (a savepoint), as nav.badges and the chain strip
      withJitOff(ctx.db, (tx) => computePayRunMonth(tx, ctx.session.restaurantId, input?.monthOffset ?? 0, ctx.session.role)),
    ),
  /**
   * W2-03 · the due-date desk. ALL unpaid checked invoices (not an invoice-month window),
   * each with its due date (lib/dueDate: human > agreed > printed), its bucket
   * (באיחור / השבוע / שבוע הבא / מאוחר יותר) and every reason it is held, as text.
   * `monthOffset` keeps the old "לפי חודש חשבונית" filter (`?m=`).
   */
  list: financeProcedure
    .input(
      z
        .object({
          monthOffset: z.union([z.literal(0), z.literal(-1)]).optional(),
          now: z.date().optional(),
        })
        .optional(),
    )
    .query(async ({ ctx, input }): Promise<PayRunListResult> => {
      const rid = ctx.session.restaurantId;
      const now = input?.now ?? new Date();
      const today = jerusalemDayKey(now)!;
      const emptyBuckets = () =>
        Object.fromEntries(
          BUCKETS.map((k) => [k, { count: 0, ils: 0 }]),
        ) as PayRunListResult['buckets'];
      const base: PayRunListResult = {
        enabled: false,
        today,
        monthStart: null,
        monthEnd: null,
        rows: [],
        buckets: emptyBuckets(),
        totals: {
          invoices: 0,
          payableIls: 0,
          payableCount: 0,
          heldIls: 0,
          heldCount: 0,
          disputeIls: 0,
          creditIls: 0,
        },
        markPaidEnabled: await markPaidEnabled(ctx.db),
        past: null,
        canAnswer: ctx.session.role !== 'bookkeeper',
      };
      if (!(await flagOn(ctx.db, rid))) return base;

      // round 19 (B): JIT off for the desk read itself (a savepoint), as nav.badges and the chain strip
      const { window, raw, byInvoice, vatByInvoice } = await withJitOff(ctx.db, (tx) => loadPayRunInputs(tx, rid, input?.monthOffset, now));
      // Whose each open gap is, as the invoice's own screen and the desk say it. `canAct` stays what
      // `holdReasonsOf` read from the stored role.
      const held = await heldRolesOf(ctx.db, rid);

      const classified = raw.map((row) => ({ row, ...classifyPayRunRow(row, byInvoice, vatByInvoice, ctx.session.role, today) }));
      // Which payable rows only the owner marks: said before the press, in one batched read.
      const payableIds = classified.filter((c) => c.holds.length === 0).map((c) => c.inv.invoiceId);
      const owners = base.markPaidEnabled ? await ownerOnlyInvoices(ctx.db, rid, payableIds, { lock: false }) : new Set<string>();
      const rows: PayRunRow[] = classified.map(({ row, inv, holds }) => {
        const payable = holds.length === 0;
        const ownerOnly = owners.has(inv.invoiceId);
        const noAmount = payable && noAmountOf(row);
        const due = computeDueDate(
          row.at as Date | string,
          row.payment_terms as string | null,
          row.due_date as Date | null,
          {
            printedDueDate: (row.printed_due_date as string | null) ?? null,
          },
        );
        return {
          ...inv,
          invoiceStatus: String(row.inv_status ?? ''),
          supplierKey: row.supplier_id == null ? '' : String(row.supplier_id),
          supplierName: row.supplier_name == null ? null : String(row.supplier_name),
          supplierNameEn: row.supplier_name_en == null ? null : String(row.supplier_name_en),
          dueDate: due.dueDate,
          dueSource: due.source,
          bucket: dueBucket(due.dueDate, today),
          daysToDue: due.dueDate ? daysFrom(today, due.dueDate) : null,
          exceedsLawLimit: due.exceedsLawLimit,
          termsCheck: termsCheckStub(
            row.payment_terms as string | null,
            row.at as Date | string,
            row.printed_terms as string | null,
            row.printed_due_date as string | null,
          ),
          holds: holds.map((h) => (h.kind === 'decision' && h.waitingFor ? { ...h, waitingFor: holderOf(h.waitingFor, held) } : h)),
          selectable: payable,
          ownerOnly,
          noAmount,
          canMark: base.markPaidEnabled && payable && !noAmount && (ctx.session.role === 'owner' || !ownerOnly),
        };
      });
      rows.sort(sortByDue);

      const buckets = emptyBuckets();
      const a = { payable: 0, held: 0, dispute: 0, credit: 0 };
      let payableCount = 0;
      let heldCount = 0;
      for (const r of rows) {
        buckets[r.bucket].count += 1;
        if (!r.paidWith) buckets[r.bucket].ils += ag(r.totalInclVat); // included ₪ is counted at its carrier
        a.credit += ag(r.creditIls);
        if (r.paidWith) {
          // G-09 (round 9): included in another invoice — listed, its ₪ counted once at the carrier.
        } else if (r.selectable) {
          a.payable += ag(r.totalInclVat);
          payableCount += 1;
        } else {
          a.held += ag(r.totalInclVat);
          a.dispute += ag(r.pendingIls);
          heldCount += 1;
        }
      }
      for (const k of BUCKETS) buckets[k].ils = ils(buckets[k].ils);
      return {
        ...base,
        enabled: true,
        past: base.markPaidEnabled && ctx.session.role === 'owner' ? await pastOfferOf(ctx.db, rid) : null,
        monthStart: window?.start ?? null,
        monthEnd: window?.end ?? null,
        rows,
        buckets,
        totals: {
          invoices: rows.length,
          payableIls: ils(a.payable),
          payableCount,
          heldIls: ils(a.held),
          heldCount,
          disputeIls: ils(a.dispute),
          creditIls: ils(a.credit),
        },
      };
    }),

  /**
   * "סימון כשולם" (payRun/markPaid.ts): the whole invoice, one day, one method. All or nothing; a
   * foreign id is NOT_FOUND. Only what this pay run shows as payable, and by the owner alone where the
   * owner's rule says so.
   */
  markPaid: financeProcedure.input(MARK_PAID_INPUT).mutation(async ({ ctx, input }) => {
    await assertMayMark(ctx, input.items.map((i) => i.invoiceId));
    return markPaid(actorOf(ctx), input);
  }),

  /**
   * What each supplier is paid for these invoices: what comes off and why, and what is left. Of a
   * paid invoice: what did come off. Read only; `leaveOut` is what a press took out of this payment.
   */
  deductions: financeProcedure
    .input(z.object({ invoiceIds: z.array(z.string().uuid()).min(1).max(200), leaveOut: LEAVE_OUT.default([]) }))
    .query(async ({ ctx, input }) => {
      await assertOwnInvoices(ctx.db, ctx.session.restaurantId, input.invoiceIds);
      return (await planBesideFiles(ctx.db, ctx.session.restaurantId, input)).suppliers;
    }),

  /**
   * "שלחו תזכורת" on a held row the viewer cannot decide: ONE in-app reminder to the decider of
   * the oldest open finding, sent only on this click. It goes through G-06 `notify()` once that
   * is on the base — never a `role:` target. Until then: finance tier + ownership check, then
   * NOT_IMPLEMENTED (the UI hides the button).
   */
  remind: financeProcedure.input(z.object({ invoiceId: z.string().uuid() })).mutation(async ({ ctx, input }) => {
    await assertOwnInvoices(ctx.db, ctx.session.restaurantId, [input.invoiceId]);
    // TODO(G-06): notify({ to: <decider user ids>, kind: 'payrun.reminder', invoiceId }) — one per click.
    throw new TRPCError({ code: 'NOT_IMPLEMENTED', message: 'payRun.remindAwaitsG06' });
  }),

  /** Takes a mark back: each invoice is again exactly what it was. */
  unmarkPaid: financeProcedure.input(UNMARK_PAID_INPUT).mutation(async ({ ctx, input }) => {
    await assertMayMark(ctx, input.items.map((i) => i.invoiceId));
    return unmarkPaid(actorOf(ctx), input);
  }),

  /** The first day, the owner's alone: old invoices up to a day, per supplier, and what is held. */
  pastPreview: ownerProcedure.input(z.object({ until: DAY })).query(async ({ ctx, input }) => {
    await assertMayMark(ctx, []);
    return pastPreview(actorOf(ctx), input.until);
  }),
  /** Marks those the owner left ticked as paid on a day that is not known. */
  markPast: ownerProcedure.input(z.object({ until: DAY, invoiceIds: PAST_IDS, clientMutationId: z.string().min(8).max(80) })).mutation(async ({ ctx, input }) => {
    await assertMayMark(ctx, input.invoiceIds);
    return markPast(actorOf(ctx), input);
  }),
  /** One undo for the whole batch. */
  undoPast: ownerProcedure
    .input(z.object({ markId: z.string().min(8).max(80), reason: REASON.optional(), clientMutationId: z.string().min(8).max(80) }))
    .mutation(async ({ ctx, input }) => {
      await assertMayMark(ctx, []);
      return undoPast(actorOf(ctx), input);
    }),
  /** The offer is not shown again. */
  dismissPast: ownerProcedure.mutation(async ({ ctx }) => {
    await assertMayMark(ctx, []);
    return dismissPast(actorOf(ctx));
  }),
});

/**
 * The body of `payRun.month`, exported so the chain's per-branch view (W3-01b)
 * reads each branch's pay run from the very same rows and rules. MUST run
 * inside that restaurant's own RLS transaction (financeProcedure / chain
 * `inBranch`); `role` is the caller's role in THAT restaurant.
 */
export async function computePayRunMonth(
  db: Database,
  rid: string,
  monthOffset: 0 | -1 = 0,
  role: UserRole = 'owner',
): Promise<PayRunResult> {
  if (!(await flagOn(db, rid))) {
    return {
      enabled: false,
      monthStart: null,
      monthEnd: null,
      suppliers: [],
      totals: EMPTY_TOTALS,
      canAnswer: false,
    };
  }
  const hero = await computeLeakHero(db, rid, { monthOffset });
  // The month's invoices not marked paid (matched, or read but waiting for a PO link) — same
  // date rule as the hero.
  const raw = await readReleases(db, rid, rowsOf(await db.execute(unpaidInvoicesSql(rid, { start: hero.monthStart, end: hero.monthEnd }))));
  // G-14 Q3: every listed invoice's leak from the batch (no 200-row window).
  const byInvoice = await computeInvoicesLeak(
    db,
    rid,
    raw.filter((r) => r.has_leak === true).map((r) => String(r.id)),
  );

  // "חסר מספר הקצאה": the same vatAtRisk() hold payRun.list applies (holdReasonsOf
  // `missing_allocation`), so the home row / chain strip never count as payable what the
  // pay-run page refuses to pay (MF-24950, train-C #321 gap).
  const vat = await vatAtRisk(db, rid, 'all');
  const vatByInvoice = new Map(vat.rows.map((r) => [r.invoiceId, r.vatAtRisk]));

  const groups = new Map<string, PayRunSupplier & { a: Record<string, number> }>();
  for (const row of raw) {
    const id = String(row.id);
    let inv = invoiceOfRow(row, byInvoice.get(id) ?? null);
    if (
      !inv.pendingLink &&
      !inv.duplicate &&
      (inv.status === 'pay' || inv.status === 'claim') &&
      (vatByInvoice.get(id) ?? 0) > 0
    ) {
      inv = { ...inv, status: 'hold' };
    }
    const key = row.supplier_id == null ? '' : String(row.supplier_id);
    let g = groups.get(key);
    if (!g) {
      g = {
        key,
        supplierName: row.supplier_name == null ? null : String(row.supplier_name),
        supplierNameEn: row.supplier_name_en == null ? null : String(row.supplier_name_en),
        invoices: [],
        payIls: 0,
        holdIls: 0,
        claimIls: 0,
        creditIls: 0,
        pendingIls: 0,
        linkIls: 0,
        a: { pay: 0, hold: 0, claim: 0, credit: 0, pending: 0, link: 0 },
      };
      groups.set(key, g);
    }
    g.invoices.push(inv);
    // Waiting for a PO link is T4: its total is reported on its own, never as pay or hold ₪.
    // Round 9 (N4): "included in" another invoice — its ₪ is inside that invoice's total, counted once there.
    if (inv.paidWith) {
      /* T4: listed, never summed */
    } else if (inv.pendingLink && !inv.duplicate) g.a.link! += ag(inv.totalInclVat);
    else g.a[inv.status]! += ag(inv.totalInclVat);
    g.a.credit! += ag(inv.creditIls);
    g.a.pending! += ag(inv.pendingIls);
  }

  const t = { pay: 0, hold: 0, claim: 0, credit: 0, pending: 0, link: 0, invoices: 0, linkCount: 0 };
  const suppliers: PayRunSupplier[] = [...groups.values()].map(({ a, ...g }) => {
    for (const k of ['pay', 'hold', 'claim', 'credit', 'pending', 'link'] as const) t[k] += a[k]!;
    t.invoices += g.invoices.length;
    // Round 10 (Q3): an invoice included in another is not "waiting for a link" (its ₪ is not summed).
    t.linkCount += g.invoices.filter((i) => i.pendingLink && !i.duplicate && !i.paidWith).length;
    return {
      ...g,
      payIls: ils(a.pay!),
      holdIls: ils(a.hold!),
      claimIls: ils(a.claim!),
      creditIls: ils(a.credit!),
      pendingIls: ils(a.pending!),
      linkIls: ils(a.link!),
    };
  });
  // Suppliers needing action first (held ₪, then credits), then the payable ones.
  suppliers.sort(
    (x, y) =>
      y.holdIls - x.holdIls ||
      y.creditIls - x.creditIls ||
      y.payIls - x.payIls ||
      (x.supplierName ?? '').localeCompare(y.supplierName ?? '', 'he'),
  );
  return {
    enabled: true,
    // G-08: may this role answer questions in the mapper? (never the bookkeeper)
    canAnswer: role !== 'bookkeeper',
    monthStart: hero.monthStart,
    monthEnd: hero.monthEnd,
    suppliers,
    totals: {
      invoices: t.invoices,
      payIls: ils(t.pay),
      payableIls: ils(t.pay + t.claim),
      payableCount: suppliers.reduce(
        (n, sp) => n + sp.invoices.filter((i) => !(i.pendingLink && !i.duplicate) && (i.status === 'pay' || i.status === 'claim')).length,
        0,
      ),
      holdIls: ils(t.hold),
      claimIls: ils(t.claim),
      creditIls: ils(t.credit),
      pendingIls: ils(t.pending),
      linkIls: ils(t.link),
      linkCount: t.linkCount,
    },
  };
}
