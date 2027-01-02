import {
  and,
  auditLog,
  desc,
  discrepancies,
  eq,
  inArray,
  invoices,
  isNotNull,
  matchRuns,
  restaurants,
  sql,
  type Database,
  type UserRole,
} from '@restomatch/db';
import { notZeroShortTwin } from '@restomatch/charts';
import { resolveTolerances } from '@restomatch/matching';
import { awaitingDecisionDetail, type AwaitingRouting } from '../approvals/awaiting';
import { openPageQuestionSql } from '../documents/questions';
import { buildRules, evaluateApproval, resolveApprovalThresholds, type ApprovalThresholds } from '../approvals/engine';
import { vatBasisOf, type VatBasis } from '../lib/claims';
import type { WAIVE_REASON_CODES } from '../routers/approvals';
import { canDecideGap, type GapAuthority } from '../lib/roles';
import { localDateKeyInTz } from '../lib/time';
import { DISCREPANCY_CLAIMED, discrepancyDecidableSql } from '../lifecycle/predicates';
import { heldRolesOf, holderFor, holderOf, isShared, type HeldRoles } from './holders';
import type { InvoiceState } from './state';

/**
 * INV-00 · with whom an invoice's gap is, since when and why (`holding`), and what a person
 * decided last (`lastDecision`): ONE definition that every screen of the invoices area reads,
 * on `invoices.list` rows, `invoices.detail`, `invoices.holding` and the approvals queue row.
 *
 * Import rule: this module sits in the cycle routers/approvals.ts → here → approvals/awaiting.ts
 * → routers/approvals.ts (the last edge is on main). No top-level statement here may use a
 * value imported from approvals/** or routers/**: only functions read them, at call time.
 *
 * Reads only. The row set is the approvals queue's own (open or escalated, without the
 * engine's ₪0 QTY_SHORT twin: `routers/approvals.ts` myQueue), so every screen counts what the
 * desk counts. The open ₪ comes from `approvals/awaiting.ts` (`awaitingDecisionDetail`, the
 * letters' rule with the per-invoice cap), never from a sum of its own. WHOSE a gap is comes from
 * `holders.ts` (`holderOf`: the routed role, or the owner when nobody holds it); who may DECIDE it
 * is `canDecideGap` on the stored role and rule, and the two are never mixed. The server returns
 * structures and never a printed word: `apps/web/lib/invoices/words.ts` words them (the
 * stored `rule_name` holds the retired word "הפרש", so it is never shown).
 */

/**
 * The zone the invoices area counts days in when a restaurant stores none. Every whole day and
 * every "today" of the area is counted on the restaurant's own calendar (`restaurants.timezone`),
 * and each payload that feeds a wait carries that zone (`timeZone`) for the words module.
 */
export const DEFAULT_AREA_TIME_ZONE = 'Asia/Jerusalem';

/** The restaurant's IANA zone (`restaurants.timezone`), else DEFAULT_AREA_TIME_ZONE. */
export async function areaTimeZoneOf(db: Database, restaurantId: string): Promise<string> {
  const [r] = await db
    .select({ timeZone: restaurants.timezone })
    .from(restaurants)
    .where(eq(restaurants.id, restaurantId))
    .limit(1);
  return r?.timeZone?.trim() || DEFAULT_AREA_TIME_ZONE;
}

/** The roles a gap can wait for: the engine routes only to these three. */
export const GAP_ROLES = ['owner', 'manager', 'bookkeeper'] as const satisfies ReadonlyArray<UserRole>;
export type GapRole = (typeof GAP_ROLES)[number];

/** Integer agorot per VAT basis (`lib/claims` VatBasis). Never add the three together. */
export interface AgorotByBasis {
  /** Line ₪ before VAT. */
  excl: number;
  /** A duplicate's ₪, including VAT. */
  incl: number;
  /** A VAT mismatch: the VAT amount itself. */
  vat: number;
}

/**
 * What routed a gap to its role, from the rule stored on it (`discrepancies.rule_id`,
 * `packages/api/src/approvals/engine.ts`) and, for `severity-block`, the gap's own kind:
 *  - `duplicate` · duplicate-invoice (to the bookkeeper)
 *  - `large_without_order` · large-invoice-without-po
 *  - `unordered_item` · unordered-item-significant
 *  - `billed_over_received` · severity-block on a QTY_OVER (billed above what was received)
 *  - `price_rise` · severity-block on a PRICE_HIGHER
 *  - `blocking` · severity-block on any other kind
 *  - `large` · cumulative-large
 *  - `medium` · cumulative-medium
 *  - `fallback` · no rule matched (the engine's fallback, the manager)
 *  - `other` · a rule id this build does not know, an auto rule, or none stored
 */
export const REASON_KINDS = [
  'duplicate',
  'large_without_order',
  'unordered_item',
  'billed_over_received',
  'price_rise',
  'blocking',
  'large',
  'medium',
  'fallback',
  'other',
] as const;
export type ReasonKind = (typeof REASON_KINDS)[number];

/**
 * Why a gap is with its role. A reason carries numbers only when they are provably the ones
 * that routed the gap; otherwise the number is null and no screen prints it.
 */
export interface GapReason {
  /** The routing rule stored on the gap (an engine rule id, or 'fallback'); null when none is stored. */
  ruleId: string | null;
  kind: ReasonKind;
  /**
   * `price_rise` only: the restaurant's own `tolerances.blockPricePercent` today, as the setting
   * stores it (a fraction: 0.1 = 10%), and only when the gap's own rise is at or above it.
   * Otherwise null.
   */
  blockPricePercent: number | null;
  /**
   * `medium` only: the restaurant's ₪ band before VAT today (cumulativeMediumAmountMin,
   * cumulativeLargeAmount), integer agorot, and only when running the rules again on the
   * stored facts with today's thresholds returns `cumulative-medium` by its amount clause, and
   * every gap of the run is priced before VAT (so the words "לפני מע״מ" hold).
   */
  bandAgorot: { min: number; max: number } | null;
}

/**
 * A gap that was passed on to the owner (`approvals.escalate`). Non-null exactly while the gap's
 * `resolution_status` is 'escalated': a pass-on undone by `approvals.reopen` is none, although
 * its append-only audit row stays. An escalated gap whose escalation row cannot be read (a
 * re-match carries one only when it knows who passed it on) still gets a PassedOn, with
 * `byRole`, `at` and `waitedDays` null and `carried` true.
 */
export interface PassedOn {
  /** The role that passed it on; null when the audit row does not record it. */
  byRole: GapRole | null;
  /** When it was passed on; null when the time is not known (carried through a re-match, or no readable row). */
  at: Date | null;
  /** Whole days, in the restaurant's zone, the gap had waited before it was passed on; null when carried. */
  waitedDays: number | null;
  /** Carried through a re-match: no time, no days, and no pass-on phrase is printed. */
  carried: boolean;
}

export type GapSeverity = 'block' | 'warn' | 'info';

/**
 * With whom an invoice's open gaps are. Null when the invoice has no open gap.
 *
 * Whose a gap is: the role it is routed to, or the owner when nobody in the restaurant holds that
 * role (`holderOf`, invoices/holders.ts). The owner of a restaurant with no manager is never told
 * that a gap waits "with the management".
 *
 * The leading gap: when one of the invoice's open gaps is the viewer's it is
 * the viewer's own (blocking first, then the longest wait) and `mine` is true; otherwise it
 * is the invoice's blocking-first, longest-waiting gap. `role`, `since`, `reason` and
 * `passedOn` describe the leading gap.
 *
 * A gap with no routed role (`requires_role` null; the engine leaves none open today) is in
 * nobody's "mine" (the product's one definition, `approvals/awaiting.ts`) and has `routed`
 * false; for a place and a role word it counts as the manager's (the owner's with no manager),
 * because `canActOn` lets exactly the owner and the manager decide it, as a manager's gap, and the
 * engine's fallback routes there.
 */
export interface Holding {
  /** Whose the leading gap is for the viewer (`holderFor`; the manager's for a gap with no routed role: see `routed`). */
  role: GapRole;
  /** The leading gap is the owner's and the manager's alike (`isShared`): a line that says with whom it is names both. */
  shared: boolean;
  /** The leading gap has a routed role (`requires_role` set). */
  routed: boolean;
  /**
   * The leading gap is the viewer's ("אצלכם"): `role` is the viewer's own, not merely one the viewer
   * may decide for; never for a gap with no routed role.
   */
  mine: boolean;
  /** Exactly `decideGapId !== null`. */
  canAct: boolean;
  /** When the leading gap's wait started: its pass-on, else the creation of the gap row. */
  since: Date;
  /**
   * The leading gap's id (`role`, `since`, `reason` and `passedOn` describe it). Never the
   * target of "להחלטה": that is `decideGapId`.
   */
  leadingGapId: string;
  /**
   * The first gap of the invoice the viewer may decide (the viewer's own first, blocking before
   * warning, the longest wait first), or null. Every "להחלטה" links here, never to `leadingGapId`.
   */
  decideGapId: string | null;
  /** The leading gap's own severity: the orders and the leading gap's level read this. */
  severity: GapSeverity;
  /** The worst severity among the invoice's open gaps: the state pill and the dots read this. */
  worstSeverity: GapSeverity;
  /** The invoice's open gaps: the rows the approvals desk shows for it. */
  openCount: number;
  /** Their claimable ₪ by VAT basis, integer agorot (the letters' rule, capped per invoice). */
  openAgorot: AgorotByBasis;
  reason: GapReason;
  passedOn: PassedOn | null;
}

/**
 * What a person decided on a gap:
 *  - `credit` · accepted: added to the credit request ("נוסף לבקשת הזיכוי")
 *  - `as_billed` · waived: paid as billed ("שולם כפי שחויב")
 *  - `duplicate_held` · an accepted duplicate: the copy is held, not paid
 *  - `not_duplicate` · a waived duplicate: not a copy
 *  - `reviewed` · a gap with no ₪ marked as checked (reason code `reviewed`)
 */
export const DECISION_RESULTS = ['credit', 'as_billed', 'duplicate_held', 'not_duplicate', 'reviewed'] as const;
export type DecisionResult = (typeof DECISION_RESULTS)[number];

/** A waive reason code, as `approvals.reject` / `decideMany` validate and the audit row stores it. */
export type WaiveReasonCode = (typeof WAIVE_REASON_CODES)[number];

/**
 * A person's decision on one gap, still in force (an undone decision is never one), roles only
 * (no user id, no name, no e-mail). A gap the system closed by itself is never one.
 */
export interface DecisionRecord {
  gapId: string;
  result: DecisionResult;
  at: Date;
  /** The role that decided; null when it was not recorded (a decision carried through a re-match). */
  role: GapRole | null;
  /**
   * The role the gap was routed to when it was decided, when another role decided it (the
   * owner on the manager's gap); else null, also for a gap that had no routed role. Null as well
   * when nobody holds that role now: nobody's place was taken. Who held it on the day of the
   * decision is not recorded, so a place taken before the last manager left is not told any more.
   */
  inPlaceOf: GapRole | null;
  /**
   * The ₪ the decision is about, integer agorot, on `basis`: for `credit` and `duplicate_held`
   * the ₪ it put in the credit request, as the audit row records it; for `as_billed` and
   * `not_duplicate` the gap's own |Δ|, the ₪ its card shows (the audit row holds what could have been
   * claimed, which stops at the invoice's total). 0 for a gap with no ₪ (`reviewed`): a screen prints
   * no amount then.
   */
  amountAgorot: number;
  basis: VatBasis;
  /** The waive reason code (`approvals` WAIVE_REASON_CODES, validated when it was written), or null. */
  reasonCode: WaiveReasonCode | null;
  /** The words the person typed for the reason "אחר", or null. Shown as text. */
  reasonText: string | null;
  /** The caller decided it. */
  byYou: boolean;
}

/**
 * Where an invoice of the month is, for the viewer: every invoice that carries money in exactly
 * one place (an `included` page carries none: see below).
 *  - `r-owner`, `r-manager`, `r-bookkeeper` · an open gap of the desk's row set holds it (open
 *    or escalated, not the ₪0 twin), with the role of its `holding`, in any state but paid and
 *    the waiting states (the viewer's own role's place is "אצלכם"; a gap of a role nobody holds is
 *    the owner's; a gap with no routed role counts as the manager's)
 *  - `wait` · being read, waiting for the count, or waiting to be linked (`in_ocr`,
 *    `awaiting_count`, `awaiting_link`), whatever gap it has
 *  - `dup` · a copy held as a duplicate with nothing left to decide
 *  - `alloc` · no open gap of the desk's row set, waiting for nothing else, and missing an
 *    allocation number by the pay run's rule (`allocationMissing`)
 *  - `ok` · no open gap of the desk's row set (clean, approved, or a credit to ask for)
 *  - `paid` · marked paid (`invoices.status = 'paid'`)
 * The order the screens show them in, and the aliases of the old `view` tab ids, are
 * `apps/web/lib/invoices/places.ts`.
 *
 * An `included` invoice (G-09, #190: "checked together" into another invoice of its document,
 * whose ₪ is the carrier's) has no place: its row's `place` is null and it is in no place's
 * count or sum, as main's register draws it in no tab and no total (the lead's decision of
 * 06.12.2026, relayed by the coordinating session; the handoff's CHANGES.md is to record it). It has
 * no match run, so no gap.
 */
export const PLACE_IDS = ['r-owner', 'r-manager', 'r-bookkeeper', 'wait', 'dup', 'alloc', 'ok', 'paid'] as const;
export type PlaceId = (typeof PLACE_IDS)[number];

/**
 * One place of the month, for the viewer. The places partition the month's invoices that carry
 * money: an `included` page is in none (`place` null).
 */
export interface PlaceSummary {
  id: PlaceId;
  /** Invoices in the place. */
  count: number;
  /** The open gaps of its invoices (Σ `holding.openCount`): the rows the desk shows for them. */
  openCount: number;
  /** Σ their totals including VAT, integer agorot. */
  totalInclVatAgorot: number;
  /** Σ their open gaps' claimable ₪ by VAT basis, integer agorot (as in `holding`). */
  openAgorot: AgorotByBasis;
  /** The worst open severity among its invoices, or null when none has an open gap. */
  worstSeverity: GapSeverity | null;
  /** How many of its invoices are consolidated invoices (חשבוניות מרכזות). */
  consolidatedCount: number;
  /** How many of its invoices had their missing allocation number asked of the supplier already. */
  allocationRequestedCount: number;
  /** How many of its invoices are in each canonical state. */
  byState: Record<InvoiceState, number>;
}

const KIND_OF_RULE: Readonly<Record<string, ReasonKind>> = {
  'duplicate-invoice': 'duplicate',
  'large-invoice-without-po': 'large_without_order',
  'unordered-item-significant': 'unordered_item',
  'cumulative-large': 'large',
  'cumulative-medium': 'medium',
  fallback: 'fallback',
};

/** Pure: the reason kind of a stored rule id on a gap of `type` (see REASON_KINDS). */
export function reasonKindOf(ruleId: string | null, type: string): ReasonKind {
  if (ruleId === 'severity-block') {
    if (type === 'QTY_OVER') return 'billed_over_received';
    if (type === 'PRICE_HIGHER') return 'price_rise';
    return 'blocking';
  }
  return (ruleId != null && KIND_OF_RULE[ruleId]) || 'other';
}

/** A reason with no number proven (the stored rule only). */
export function reasonOfRule(ruleId: string | null, type: string): GapReason {
  return { ruleId, kind: reasonKindOf(ruleId, type), blockPricePercent: null, bandAgorot: null };
}

export const ZERO_AGOROT: Readonly<AgorotByBasis> = Object.freeze({ excl: 0, incl: 0, vat: 0 });

/** The VAT basis a gap's ₪ is on (`lib/claims` vatBasisOf): before VAT, incl. VAT (a duplicate), or VAT. */
export function gapBasisOf(type: string): VatBasis {
  return vatBasisOf(type);
}

// ───────────────────────────────────────────────────────────────────────────────
// The open gaps of a set of invoices: the approvals queue's row set.
// ───────────────────────────────────────────────────────────────────────────────

/** The stored facts a gap's reason is proven on (see `provenReason`). */
export interface ReasonFacts {
  ruleId: string | null;
  type: string;
  severity: string;
  deltaAmount: string | null;
  expectedValue: string | null;
  actualValue: string | null;
  toleranceUsed: string | null;
  /** `match_runs.total_discrepancy_amount` of the gap's run (the engine's cumulative ₪). */
  runTotal: string | null;
  /** `invoices.total_incl_vat`. */
  invoiceTotal: string | null;
  /** The run has an order. */
  runHasPo: boolean;
  /**
   * Every gap of the run is priced before VAT (no duplicate, unordered arrival or VAT
   * mismatch, whose ₪ are incl. VAT or VAT): only then is the run's cumulative ₪ "לפני מע״מ"
   * as the medium band's approved words say.
   */
  runAllExcl: boolean;
}

/**
 * The runs among `runIds` whose every gap row (also the ₪0 twin and what the engine closed:
 * `total_discrepancy_amount` sums them all) is priced before VAT (`gapBasisOf`).
 */
export async function runsAllBeforeVat(db: Database, restaurantId: string, runIds: readonly string[]): Promise<Set<string>> {
  const ids = [...new Set(runIds)];
  const mixed = new Set<string>();
  for (let at = 0; at < ids.length; at += 500) {
    const rows = await db
      .selectDistinct({ runId: discrepancies.matchRunId, type: discrepancies.type })
      .from(discrepancies)
      .where(and(eq(discrepancies.restaurantId, restaurantId), inArray(discrepancies.matchRunId, ids.slice(at, at + 500))));
    for (const r of rows) if (gapBasisOf(String(r.type)) !== 'excl') mixed.add(r.runId);
  }
  return new Set(ids.filter((id) => !mixed.has(id)));
}

/** One open gap as the readers of this module see it. */
export interface OpenGap extends ReasonFacts {
  id: string;
  invoiceId: string;
  matchRunId: string;
  status: string;
  /** `requires_role` as stored (null = unrouted). */
  routing: UserRole | null;
  createdAt: Date;
}

const SEVERITY_RANK: Readonly<Record<string, number>> = { block: 0, warn: 1, info: 2 };
const sevRank = (s: string) => SEVERITY_RANK[s] ?? 3;

/**
 * The invoices' open gaps, exactly the approvals queue's row set for them: this tenant's
 * discrepancies that are open or escalated, without the ₪0 QTY_SHORT twin, on any match run
 * of the invoice (`routers/approvals.ts` myQueue, scope 'all'). Foreign ids match nothing.
 */
export async function loadOpenGaps(
  db: Database,
  restaurantId: string,
  invoiceIds: readonly string[],
): Promise<OpenGap[]> {
  const ids = [...new Set(invoiceIds)];
  if (ids.length === 0) return [];
  const out: OpenGap[] = [];
  for (let at = 0; at < ids.length; at += 500) {
    const chunk = ids.slice(at, at + 500);
    const rows = await db
      .select({
        id: discrepancies.id,
        invoiceId: matchRuns.invoiceId,
        matchRunId: discrepancies.matchRunId,
        type: discrepancies.type,
        severity: discrepancies.severity,
        status: discrepancies.resolutionStatus,
        routing: discrepancies.requiresRole,
        ruleId: discrepancies.ruleId,
        createdAt: discrepancies.createdAt,
        deltaAmount: discrepancies.deltaAmount,
        expectedValue: discrepancies.expectedValue,
        actualValue: discrepancies.actualValue,
        toleranceUsed: discrepancies.toleranceUsed,
        runTotal: matchRuns.totalDiscrepancyAmount,
        runPoId: matchRuns.poId,
        invoiceTotal: invoices.totalInclVat,
      })
      .from(discrepancies)
      .innerJoin(matchRuns, and(eq(matchRuns.id, discrepancies.matchRunId), eq(matchRuns.restaurantId, restaurantId)))
      .leftJoin(invoices, and(eq(invoices.id, matchRuns.invoiceId), eq(invoices.restaurantId, restaurantId)))
      .where(
        and(
          eq(discrepancies.restaurantId, restaurantId),
          discrepancyDecidableSql(discrepancies.resolutionStatus),
          notZeroShortTwin(),
          inArray(matchRuns.invoiceId, chunk),
        ),
      );
    for (const { runPoId, ...r } of rows) {
      if (!r.invoiceId) continue;
      out.push({
        ...r,
        invoiceId: r.invoiceId,
        status: String(r.status),
        type: String(r.type),
        severity: String(r.severity),
        runHasPo: runPoId != null,
        runAllExcl: true, // set below for the gaps whose band it can prove
      });
    }
  }
  const medium = out.filter((g) => g.ruleId === 'cumulative-medium');
  if (medium.length) {
    const allExcl = await runsAllBeforeVat(db, restaurantId, medium.map((g) => g.matchRunId));
    for (const g of medium) g.runAllExcl = allExcl.has(g.matchRunId);
  }
  return out;
}

/** Pure: blocking first, then the longest wait (earliest start), then the oldest row, then the id. */
export function byUrgency<G extends Pick<OpenGap, 'id' | 'severity' | 'createdAt'>>(since: (g: G) => Date) {
  return (a: G, b: G) =>
    sevRank(a.severity) - sevRank(b.severity) ||
    since(a).getTime() - since(b).getTime() ||
    a.createdAt.getTime() - b.createdAt.getTime() ||
    (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
}

const authorityOf = (g: OpenGap): GapAuthority => ({ type: g.type, status: g.status, requiredRole: g.routing, ruleId: g.ruleId });

/** Pure: the gap is `viewer`'s own, with the staff `held` (a gap with no routed role is nobody's own). */
const isOwn = (g: OpenGap, viewer: UserRole, held: HeldRoles): boolean =>
  g.routing != null && holderFor(viewer, authorityOf(g), held) === viewer;

/**
 * Pure: the leading gap of one invoice's open gaps for `viewer` (see `Holding`), or null when
 * there is none. `since` gives each gap's wait start (its pass-on, else its creation).
 */
export function leadingGap(
  gaps: readonly OpenGap[],
  viewer: UserRole,
  held: HeldRoles,
  since: (g: OpenGap) => Date = (g) => g.createdAt,
): OpenGap | null {
  if (gaps.length === 0) return null;
  const order = byUrgency(since);
  const own = gaps.filter((g) => isOwn(g, viewer, held));
  return [...(own.length > 0 ? own : gaps)].sort(order)[0] ?? null;
}

/**
 * Pure: the first gap `viewer` may decide (the viewer's own first, blocking before warning, the
 * longest wait first), or null. Who may decide what is `canDecideGap`, as the desk's `canAct`.
 */
export function decideGap(
  gaps: readonly OpenGap[],
  viewer: UserRole,
  held: HeldRoles,
  since: (g: OpenGap) => Date = (g) => g.createdAt,
): OpenGap | null {
  const order = byUrgency(since);
  const own = (g: OpenGap) => Number(isOwn(g, viewer, held));
  const mineFirst = (a: OpenGap, b: OpenGap) => own(b) - own(a) || order(a, b);
  return [...gaps].filter((g) => canDecideGap(viewer, authorityOf(g))).sort(mineFirst)[0] ?? null;
}

/** Pure: the worst severity of a set of open gaps. */
export function worstSeverityOf(gaps: readonly OpenGap[]): GapSeverity | null {
  if (gaps.length === 0) return null;
  const worst = [...gaps].sort((a, b) => sevRank(a.severity) - sevRank(b.severity))[0]!.severity;
  return worst === 'block' || worst === 'warn' ? worst : 'info';
}

/**
 * Pure: the place of one invoice of the month for the viewer (see PLACE_IDS). `holdingRole`
 * is the role of the invoice's holding for this viewer (null when it has no open gap). Null for
 * an `included` invoice, which carries no money of its own (see PLACE_IDS).
 */
export function placeOf(state: InvoiceState, holdingRole: GapRole | null, allocationMissing: boolean): PlaceId | null {
  switch (state) {
    case 'included':
      // G-09: no place; its ₪ is counted at its carrier (the lead's decision, 06.12.2026).
      return null;
    case 'paid':
      return 'paid';
    case 'in_ocr':
    case 'awaiting_count':
    case 'awaiting_link':
      return 'wait';
    case 'held_duplicate':
      // A held copy with nothing left to decide is `dup`.
      return holdingRole ? `r-${holdingRole}` : 'dup';
    case 'flagged_open':
    case 'clean':
    case 'claim_open':
    case 'approved':
      // `flagged_open` always has an open gap of the desk's row set (its finding is open,
      // warn/block and non-zero). The other states can still carry one the canonical state does
      // not count as a leak (a MISSING_ON_INVOICE, a ₪0 UNIT_MISMATCH): it stays with its role,
      // never in `ok`, whose words say there is no open gap.
      if (holdingRole) return `r-${holdingRole}`;
      return allocationMissing ? 'alloc' : 'ok';
    default: {
      // A new canonical state must choose its place here.
      const unplaced: never = state;
      throw new Error(`placeOf: no place for state ${String(unplaced)}`);
    }
  }
}

/** Group a list by invoice id. */
export function byInvoice<T extends { invoiceId: string }>(rows: readonly T[]): Map<string, T[]> {
  const out = new Map<string, T[]>();
  for (const r of rows) {
    const list = out.get(r.invoiceId);
    if (list) list.push(r);
    else out.set(r.invoiceId, [r]);
  }
  return out;
}

/** ₪0 QTY_SHORT twin: the engine's second row for a bill above the receipt (never a gap, never counted). */
export function isZeroTwin(type: string, deltaAmount: string | number | null | undefined): boolean {
  // Mirrors charts `notZeroShortTwin()` (SQL `NOT (type = 'QTY_SHORT' AND delta_amount = 0)`,
  // which also drops a QTY_SHORT whose Δ is NULL).
  return type === 'QTY_SHORT' && (deltaAmount == null || Number(deltaAmount) === 0);
}

/** One of the approvals queue's rows: open or escalated, and not the ₪0 twin. */
export function isQueueRow(f: { resolutionStatus: string; type: string; deltaAmount: string | number | null }): boolean {
  return (f.resolutionStatus === 'open' || f.resolutionStatus === 'escalated') && !isZeroTwin(f.type, f.deltaAmount);
}

/**
 * The role of each invoice's leading open gap for `viewer` (see `Holding`): the role place
 * of an invoice held by an open gap. Invoices with no open gap are absent.
 */
export async function leadingRolesFor(
  db: Database,
  restaurantId: string,
  viewer: UserRole,
  invoiceIds: readonly string[],
): Promise<Map<string, GapRole>> {
  const out = new Map<string, GapRole>();
  const held = await heldRolesOf(db, restaurantId);
  for (const [invoiceId, gaps] of byInvoice(await loadOpenGaps(db, restaurantId, invoiceIds))) {
    const lead = leadingGap(gaps, viewer, held);
    if (lead) out.set(invoiceId, holderFor(viewer, authorityOf(lead), held));
  }
  return out;
}

/** `invoices.holding`: one entry per id that is the caller's; a foreign or unknown id is absent. */
export interface InvoiceHoldingEntry {
  invoiceId: string;
  holding: Holding | null;
  lastDecision: DecisionRecord | null;
  /** A consolidated invoice (חשבונית מרכזת): it waits for its delivery notes, not an order. */
  consolidated: boolean;
  /**
   * The restaurant's IANA zone (`restaurants.timezone`): the calendar every wait and every
   * "today" of this entry is counted on. Pass it to the words module.
   */
  timeZone: string;
  /**
   * A page of the invoice (or of its document) waits for a person in the inbox (G-09): the server
   * refuses to approve or waive its gaps until the page is answered, so no screen sends a person
   * to decide them (`pageQuestionInvoices`, the queue row's `pageQuestion`).
   */
  pageQuestionOpen: boolean;
}

/** At most this many ids per `invoices.holding` call (the pay run asks in chunks). */
export const HOLDING_MAX_IDS = 200;

/**
 * The open gaps of one holder (`approvals.queueSummary.byRouting`, `invoices.list.byRouting`): a
 * role nobody holds has no group of its own, its gaps are in the owner's (`holderOf`).
 * Rows with no routed role are counted in the manager's group (see `Holding`) and also
 * apart, in `unroutedCount`, so a screen can keep the desk's own "unrouted" lane.
 */
export interface RoutingSummary {
  role: GapRole;
  /** The open rows that are this role's (the desk's row set, under the read's filters). */
  count: number;
  /** Of `count`, the rows with no routed role (in the manager's group, or the owner's with no manager). */
  unroutedCount: number;
  /** Their claimable ₪ by VAT basis, integer agorot (approvals/awaiting's rule). */
  openAgorot: AgorotByBasis;
  /** The viewer's own role ("אצלכם"); rows with no routed role are nobody's. */
  mine: boolean;
  /** The viewer may decide every one of them (`canDecideGap`). */
  canAct: boolean;
  /** Of `count`, the rows the viewer may decide: under the limit, an invoice with no order is the manager's too. */
  actCount: number;
}

const toAgorot = (ils: number | null | undefined) => Math.round((ils ?? 0) * 100);

/**
 * Pure: `approvals.queueSummary.byRouting` from `awaitingDecision({ scope: 'all' }).byRole`, in
 * the order owner, manager, bookkeeper, non-empty groups only, with the staff `held`
 * (`holderOf`). A row with no routing is counted with the manager's (see `Holding`). For the manager, what
 * they may decide of the owner's routing (`actCount`: the arrivals of `isSharedArrival`, which ask no ₪
 * back) is counted with their own, as `holderFor` says of each row.
 */
export function byRoutingOf(
  byRole: ReadonlyArray<{ role: AwaitingRouting; count: number; actCount: number; ils: { excl: number; incl: number; vat: number } | null }>,
  viewer: UserRole,
  held: HeldRoles,
): RoutingSummary[] {
  const acc = new Map<GapRole, { count: number; unroutedCount: number; openAgorot: AgorotByBasis; actCount: number }>();
  const lanes = byRole.flatMap((l) => {
    if (viewer !== 'manager' || l.role !== 'owner' || l.actCount === 0 || !held.has('manager')) return [{ ...l, holder: holderOf(l.role, held) }];
    const own = { ...l, holder: 'manager' as const, count: l.actCount, ils: null };
    const rest = { ...l, holder: holderOf(l.role, held), count: l.count - l.actCount, actCount: 0 };
    return rest.count > 0 ? [own, rest] : [own];
  });
  for (const l of lanes) {
    const role = l.holder;
    const e = acc.get(role) ?? { count: 0, unroutedCount: 0, openAgorot: { excl: 0, incl: 0, vat: 0 }, actCount: 0 };
    e.count += l.count;
    if (l.role === 'unrouted') e.unroutedCount += l.count;
    e.actCount += l.actCount;
    e.openAgorot.excl += toAgorot(l.ils?.excl);
    e.openAgorot.incl += toAgorot(l.ils?.incl);
    e.openAgorot.vat += toAgorot(l.ils?.vat);
    acc.set(role, e);
  }
  return GAP_ROLES.filter((r) => acc.has(r)).map((role) => ({
    role,
    ...acc.get(role)!,
    canAct: acc.get(role)!.actCount === acc.get(role)!.count,
    mine: role === viewer,
  }));
}

/** `approvals.queueSummary.invoices`: the invoices with an open gap, and Σ their totals incl. VAT. */
export interface OpenInvoicesSummary {
  count: number;
  totalInclVatAgorot: number;
}

/**
 * `invoices.list.open`: the month's open gaps (the desk's row set of the month's invoices), for
 * the list's opening sentence and the "כל החודש" card. An invoice with gaps at two roles counts
 * in both routings. Read these totals, never a sum of rows' `holding`.
 */
export interface MonthOpenGaps {
  /** Open gaps of the month. */
  count: number;
  /** Their claimable ₪ by VAT basis, integer agorot. */
  openAgorot: AgorotByBasis;
  /** The same gaps by whose they are (as `approvals.queueSummary.byRouting`). */
  byRouting: RoutingSummary[];
}

/** Each queue row's reason and pass-on (`approvals.myQueue` rows), read once by the row ids. */
export interface GapFacts {
  reasonOf(row: { id: string; ruleId: string | null; type: string }): GapReason;
  passedOnOf(id: string): PassedOn | null;
}

// ───────────────────────────────────────────────────────────────────────────────
// Slice 1 · who, since when, why.
// ───────────────────────────────────────────────────────────────────────────────

/** The restaurant's routing settings in force today and its zone (the resolvers settings.effective reads). */
export interface AreaSettings {
  thresholds: Required<ApprovalThresholds>;
  /** `tolerances.blockPricePercent`, a fraction (0.1 = 10%). */
  blockPricePercent: number;
  /** The restaurant's IANA zone: whole days and "today" are counted on its calendar. */
  timeZone: string;
}

/** The settings of `restaurantId` in force today (the same resolvers as `settings.effective`). */
export async function loadAreaSettings(db: Database, restaurantId: string): Promise<AreaSettings> {
  const [r] = await db
    .select({ settings: restaurants.settings, timeZone: restaurants.timezone })
    .from(restaurants)
    .where(eq(restaurants.id, restaurantId))
    .limit(1);
  const settings = (r?.settings ?? {}) as {
    tolerances?: Parameters<typeof resolveTolerances>[0];
    approvalThresholds?: Parameters<typeof resolveApprovalThresholds>[0];
  };
  return {
    thresholds: resolveApprovalThresholds(settings.approvalThresholds),
    blockPricePercent: resolveTolerances(settings.tolerances).blockPricePercent,
    timeZone: r?.timeZone?.trim() || DEFAULT_AREA_TIME_ZONE,
  };
}

const agorotOf = (v: string | number | null | undefined) => Math.round(Number(v ?? 0) * 100);

/**
 * A price gap raised by the supplier's 90th percentile (packages/matching `evaluateBaseline`):
 * its stored `expected` is the p90, not the reference price its severity was decided on, so
 * its stored percent proves nothing.
 */
function isBaselineGap(toleranceUsed: string | null): boolean {
  return (toleranceUsed ?? '').startsWith('actual exceeds historical p90');
}

/**
 * Pure: a gap's reason, with the numbers it may carry. A number is carried only when it is
 * provably the one that routed the gap, with today's settings:
 *  - `price_rise` (severity-block on a PRICE_HIGHER): today's `blockPricePercent`, when the
 *    gap's own rise (stored actual over expected unit price, exact at the stored 4 decimals)
 *    is at or above it. The tolerance is the matching engine's, not an approval threshold, so
 *    running the approval rules again cannot prove it.
 *  - `medium` (cumulative-medium): today's ₪ band, when running the engine's pure rules with
 *    today's thresholds on the stored facts (the run's cumulative ₪, the invoice total) returns
 *    `cumulative-medium` again AND the cumulative ₪ is inside the band (its amount clause)
 *    AND every gap of the run is priced before VAT: a gap the percentage band routed, or a
 *    run whose total mixes in a duplicate's, an arrival's or a VAT mismatch's ₪, prints no ₪.
 * Every other kind carries no number.
 */
export function provenReason(f: ReasonFacts, settings: AreaSettings): GapReason {
  const base = reasonOfRule(f.ruleId, f.type);
  if (base.kind === 'price_rise') {
    if (f.severity !== 'block' || isBaselineGap(f.toleranceUsed)) return base;
    if (f.expectedValue == null || f.actualValue == null) return base;
    const expected = Math.round(Number(f.expectedValue) * 10_000);
    const actual = Math.round(Number(f.actualValue) * 10_000);
    if (!Number.isFinite(expected) || !Number.isFinite(actual) || expected <= 0) return base;
    const p = Math.round(settings.blockPricePercent * 1_000_000);
    return (actual - expected) * 1_000_000 >= p * expected ? { ...base, blockPricePercent: settings.blockPricePercent } : base;
  }
  if (base.kind === 'medium') {
    if (f.runTotal == null || f.invoiceTotal == null) return base;
    const total = Number(f.runTotal);
    const invoiceTotal = Number(f.invoiceTotal);
    if (!Number.isFinite(total) || !Number.isFinite(invoiceTotal)) return base;
    const again = evaluateApproval(
      {
        discrepancy: {
          type: f.type as Parameters<typeof evaluateApproval>[0]['discrepancy']['type'],
          severity: f.severity as Parameters<typeof evaluateApproval>[0]['discrepancy']['severity'],
          deltaAmount: Number(f.deltaAmount ?? 0),
        },
        matchRun: { totalDiscrepancyAmount: total, totalInvoiceAmount: invoiceTotal, poExists: f.runHasPo },
      },
      buildRules(settings.thresholds),
    );
    if (again.ruleId !== 'cumulative-medium') return base;
    if (!f.runAllExcl) return base;
    const cumulative = agorotOf(total);
    const min = agorotOf(settings.thresholds.cumulativeMediumAmountMin);
    const max = agorotOf(settings.thresholds.cumulativeLargeAmount);
    return cumulative > min && cumulative <= max ? { ...base, bandAgorot: { min, max } } : base;
  }
  return base;
}

/** Whole calendar days from `from` to `to` in `timeZone` (0 on the same day). */
export function daysBetweenIn(from: Date, to: Date, timeZone: string): number {
  const day = (d: Date) => {
    const [y, m, dd] = localDateKeyInTz(d, timeZone).split('-').map(Number) as [number, number, number];
    return Date.UTC(y, m - 1, dd);
  };
  return Math.round((day(to) - day(from)) / 86_400_000);
}

/** A pass-on with who did it (kept on the server: `byYou` in the history, never in a payload). */
export interface PassOnFact extends PassedOn {
  /** `audit_log.user_id` of the pass-on (the original escalator, also on a carried row). */
  byUserId: string | null;
}

/**
 * The pass-on of each escalated gap, from its `discrepancy.escalated` audit rows: the ONE
 * source of a pass-on (pull request 237 adds a column that would replace it; only this
 * function changes then). A pass-on is live only while the gap is `escalated`. The latest row
 * that a non-owner wrote is the pass-on (an owner's own re-escalation passes nothing on); a
 * row written at a re-match (`after.carried`) has no time and no days; an escalated gap with
 * no row at all is treated the same way, with no role.
 */
export async function loadPassOns(
  db: Database,
  restaurantId: string,
  gaps: ReadonlyArray<{ id: string; status: string; createdAt: Date }>,
  timeZone: string,
): Promise<Map<string, PassOnFact>> {
  const escalated = gaps.filter((g) => g.status === 'escalated');
  const out = new Map<string, PassOnFact>();
  if (escalated.length === 0) return out;
  const trail: Array<{ id: string; action: string; entityId: string | null; at: Date; before: unknown; after: unknown; userId: string | null }> = [];
  for (let at = 0; at < escalated.length; at += 500) {
    const chunk = escalated.slice(at, at + 500).map((g) => g.id);
    trail.push(
      ...(await db
        .select({
          id: auditLog.id,
          action: auditLog.action,
          entityId: auditLog.entityId,
          at: auditLog.at,
          before: auditLog.before,
          after: auditLog.after,
          userId: auditLog.userId,
        })
        .from(auditLog)
        .where(
          and(
            eq(auditLog.restaurantId, restaurantId),
            eq(auditLog.entityType, 'discrepancy'),
            inArray(auditLog.action, ['discrepancy.escalated', 'discrepancy.reopened']),
            inArray(auditLog.entityId, chunk),
          ),
        )
        .orderBy(desc(auditLog.at), desc(auditLog.id))),
    );
  }
  // A pass-on taken back (`approvals.reopen` writes `before.undoes` = the escalation's audit id)
  // is none: its append-only row stays, so it is skipped here.
  const undone = new Set(
    trail
      .filter((r) => r.action === 'discrepancy.reopened')
      .map((r) => (r.before as { undoes?: unknown } | null)?.undoes)
      .filter((v): v is string => typeof v === 'string'),
  );
  const rows = trail.filter((r) => r.action === 'discrepancy.escalated' && !undone.has(r.id));
  const byGap = new Map<string, typeof rows>();
  for (const r of rows) {
    if (!r.entityId) continue;
    const list = byGap.get(r.entityId);
    if (list) list.push(r);
    else byGap.set(r.entityId, [r]);
  }
  for (const g of escalated) {
    const list = byGap.get(g.id) ?? [];
    const fromOf = (r: (typeof rows)[number]) => (r.after as { fromRole?: unknown } | null)?.fromRole;
    // Newest first: the latest pass-on a non-owner wrote, else the latest row.
    const row = list.find((r) => fromOf(r) !== 'owner') ?? list[0];
    if (!row) {
      out.set(g.id, { byRole: null, at: null, waitedDays: null, carried: true, byUserId: null });
      continue;
    }
    const after = (row.after ?? {}) as { fromRole?: unknown; carried?: unknown };
    const carried = after.carried === true;
    const from = typeof after.fromRole === 'string' ? after.fromRole : null;
    out.set(g.id, {
      byRole: from && (GAP_ROLES as readonly string[]).includes(from) ? (from as GapRole) : null,
      at: carried ? null : row.at,
      waitedDays: carried ? null : Math.max(0, daysBetweenIn(g.createdAt, row.at, timeZone)),
      carried,
      byUserId: row.userId,
    });
  }
  return out;
}

const publicPassOn = (p: PassOnFact | undefined): PassedOn | null =>
  p ? { byRole: p.byRole, at: p.at, waitedDays: p.waitedDays, carried: p.carried } : null;

/**
 * `invoices.list.open` and each invoice's open ₪ for one month's invoices, from ONE read of the
 * desk's own computation (`awaitingDecisionDetail`, scope 'all', filtered to the month's
 * invoices): its count and ₪, its routings (`byRoutingOf`, as `approvals.queueSummary`), and
 * the claimable ₪ of each invoice by VAT basis (the `agorot` `holdingsFor` takes).
 */
export async function monthOpenOf(
  db: Database,
  session: { restaurantId: string; role: UserRole },
  invoiceIds: readonly string[],
  opts: { held?: HeldRoles } = {},
): Promise<{ open: MonthOpenGaps; agorot: Map<string, AgorotByBasis> }> {
  const ids = [...new Set(invoiceIds)];
  const agorot = new Map<string, AgorotByBasis>();
  if (ids.length === 0) return { open: { count: 0, openAgorot: { ...ZERO_AGOROT }, byRouting: [] }, agorot };
  const { summary, claims } = await awaitingDecisionDetail(
    db,
    { session: { restaurantId: session.restaurantId, role: session.role } },
    { scope: 'all', filters: { invoiceIds: ids } },
  );
  for (const c of claims) {
    const e = agorot.get(c.invoice.invoiceId) ?? { excl: 0, incl: 0, vat: 0 };
    e[c.basis] += Math.round(c.amountIls * 100);
    agorot.set(c.invoice.invoiceId, e);
  }
  return {
    open: {
      count: summary.count,
      openAgorot: {
        excl: Math.round((summary.ils?.excl ?? 0) * 100),
        incl: Math.round((summary.ils?.incl ?? 0) * 100),
        vat: Math.round((summary.ils?.vat ?? 0) * 100),
      },
      byRouting: byRoutingOf(summary.byRole, session.role, opts.held ?? (await heldRolesOf(db, session.restaurantId))),
    },
    agorot,
  };
}

/**
 * The claimable ₪ of each invoice's open gaps by VAT basis, integer agorot: exactly what the
 * approvals desk counts (`awaitingDecisionDetail`, scope 'all': the letters' rule, the
 * per-invoice cap, the pending-link and paid rules), never a sum of its own.
 */
export async function openAgorotByInvoice(
  db: Database,
  session: { restaurantId: string; role: UserRole },
  invoiceIds: readonly string[],
): Promise<Map<string, AgorotByBasis>> {
  const out = new Map<string, AgorotByBasis>();
  const ids = [...new Set(invoiceIds)];
  for (let at = 0; at < ids.length; at += 200) {
    const { claims } = await awaitingDecisionDetail(
      db,
      { session: { restaurantId: session.restaurantId, role: session.role } },
      { scope: 'all', filters: { invoiceIds: ids.slice(at, at + 200) } },
    );
    for (const c of claims) {
      const e = out.get(c.invoice.invoiceId) ?? { excl: 0, incl: 0, vat: 0 };
      e[c.basis] += Math.round(c.amountIls * 100);
      out.set(c.invoice.invoiceId, e);
    }
  }
  return out;
}

/**
 * `holding` of each given invoice for the viewer (see `Holding`); invoices with no open gap are
 * absent. Reads only, under the caller's tenant: the open gaps (the queue's row set), the
 * restaurant's settings, the pass-ons, the desk's own ₪ and who works there. A caller that read the
 * ₪ or the staff already hands them in (`opts`), so that one answer reads each of them once.
 */
export async function holdingsFor(
  db: Database,
  session: { restaurantId: string; role: UserRole },
  invoiceIds: readonly string[],
  opts: { agorot?: ReadonlyMap<string, AgorotByBasis>; held?: HeldRoles } = {},
): Promise<Map<string, Holding>> {
  const out = new Map<string, Holding>();
  const gaps = await loadOpenGaps(db, session.restaurantId, invoiceIds);
  if (gaps.length === 0) return out;
  const held = opts.held ?? (await heldRolesOf(db, session.restaurantId));
  const settings = await loadAreaSettings(db, session.restaurantId);
  const passOns = await loadPassOns(db, session.restaurantId, gaps, settings.timeZone);
  const since = (g: OpenGap) => passOns.get(g.id)?.at ?? g.createdAt;
  const grouped = byInvoice(gaps);
  const agorot = opts.agorot ?? (await openAgorotByInvoice(db, session, [...grouped.keys()]));
  for (const [invoiceId, list] of grouped) {
    const lead = leadingGap(list, session.role, held, since)!;
    const decide = decideGap(list, session.role, held, since);
    const sev = lead.severity === 'block' || lead.severity === 'warn' ? lead.severity : 'info';
    out.set(invoiceId, {
      role: holderFor(session.role, authorityOf(lead), held),
      shared: isShared(authorityOf(lead), held),
      routed: lead.routing != null,
      mine: isOwn(lead, session.role, held),
      canAct: decide !== null,
      since: since(lead),
      leadingGapId: lead.id,
      decideGapId: decide?.id ?? null,
      severity: sev,
      worstSeverity: worstSeverityOf(list)!,
      openCount: list.length,
      openAgorot: agorot.get(invoiceId) ?? { ...ZERO_AGOROT },
      reason: provenReason(lead, settings),
      passedOn: publicPassOn(passOns.get(lead.id)),
    });
  }
  return out;
}

/**
 * The invoices among `invoiceIds` (this restaurant's) with a page waiting for a person in the
 * inbox (G-09): `openPageQuestionSql`, the rule the queue row's `pageQuestion`, the decision
 * guard and the pay run's page hold read. While it holds, the server refuses to approve or
 * waive the invoice's gaps (passing one on stays possible): the reads' `pageQuestionOpen`.
 */
export async function pageQuestionInvoices(db: Database, restaurantId: string, invoiceIds: readonly string[]): Promise<Set<string>> {
  const out = new Set<string>();
  const ids = [...new Set(invoiceIds)];
  for (let at = 0; at < ids.length; at += 500) {
    const chunk = ids.slice(at, at + 500);
    const res = await db.execute(sql`
      SELECT i.id FROM invoices i
       WHERE i.restaurant_id = ${restaurantId}
         AND i.id IN (${sql.join(chunk.map((id) => sql`${id}::uuid`), sql`, `)})
         AND ${openPageQuestionSql(restaurantId, sql`i.id`)}`);
    const rows: Array<Record<string, unknown>> = Array.isArray(res)
      ? (res as unknown as Array<Record<string, unknown>>)
      : ((res as unknown as { rows?: Array<Record<string, unknown>> }).rows ?? []);
    for (const r of rows) out.add(String(r.id));
  }
  return out;
}

/**
 * The reason and the pass-on of each given queue row (`approvals.myQueue`), the same
 * definition as `holding`: one read of the rows' runs and invoices for the proofs, one of the
 * escalated rows' audit trail.
 */
export async function gapFactsOf(
  db: Database,
  restaurantId: string,
  rows: ReadonlyArray<
    {
      id: string;
      ruleId: string | null;
      type: string;
      severity: string;
      resolutionStatus: string;
      deltaAmount: string | null;
      expectedValue: string | null;
      actualValue: string | null;
      toleranceUsed: string | null;
      matchRunId: string;
      createdAt: Date;
    }
  >,
): Promise<GapFacts> {
  if (rows.length === 0) return { reasonOf: (r) => reasonOfRule(r.ruleId, r.type), passedOnOf: () => null };
  const settings = await loadAreaSettings(db, restaurantId);
  const runIds = [...new Set(rows.filter((r) => r.ruleId === 'cumulative-medium').map((r) => r.matchRunId))];
  const runs = new Map<string, { runTotal: string | null; invoiceTotal: string | null; runHasPo: boolean }>();
  for (let at = 0; at < runIds.length; at += 500) {
    const found = await db
      .select({ id: matchRuns.id, runTotal: matchRuns.totalDiscrepancyAmount, poId: matchRuns.poId, invoiceTotal: invoices.totalInclVat })
      .from(matchRuns)
      .leftJoin(invoices, and(eq(invoices.id, matchRuns.invoiceId), eq(invoices.restaurantId, restaurantId)))
      .where(and(eq(matchRuns.restaurantId, restaurantId), inArray(matchRuns.id, runIds.slice(at, at + 500))));
    for (const r of found) runs.set(r.id, { runTotal: r.runTotal, invoiceTotal: r.invoiceTotal, runHasPo: r.poId != null });
  }
  const allExcl = await runsAllBeforeVat(db, restaurantId, runIds);
  const passOns = await loadPassOns(
    db,
    restaurantId,
    rows.map((r) => ({ id: r.id, status: r.resolutionStatus, createdAt: r.createdAt })),
    settings.timeZone,
  );
  const byId = new Map(rows.map((r) => [r.id, r]));
  return {
    reasonOf: (r) => {
      const row = byId.get(r.id);
      if (!row) return reasonOfRule(r.ruleId, r.type);
      const run = runs.get(row.matchRunId);
      return provenReason(
        {
          ...row,
          runTotal: run?.runTotal ?? null,
          invoiceTotal: run?.invoiceTotal ?? null,
          runHasPo: run?.runHasPo ?? false,
          runAllExcl: allExcl.has(row.matchRunId),
        },
        settings,
      );
    },
    passedOnOf: (id) => publicPassOn(passOns.get(id)),
  };
}

// ───────────────────────────────────────────────────────────────────────────────
// A person's decisions: `lastDecision`, a finding's `decision`, `approvals.decided`, history.
// ───────────────────────────────────────────────────────────────────────────────

/**
 * The statuses a decided gap can carry: the lifecycle's decided-as-claim set (`accepted`, and
 * `resolved`, which only seeded data holds) and the waive (`rejected`).
 */
export const DECIDED_STATUSES = [...DISCREPANCY_CLAIMED, 'rejected'] as const;

/**
 * Pure: a person decided this gap. `approvals.decide()` stamps `resolved_at` (and an undo clears
 * it); the engine's own closes (`non-leak-acknowledge`, `minor-info`: accepted at insertion)
 * never carry it, so a gap the system closed is never a decision.
 */
export function isPersonDecision(row: { status: string; resolvedAt: Date | null }): boolean {
  return (DECIDED_STATUSES as readonly string[]).includes(row.status) && row.resolvedAt != null;
}

/** One gap a person decided (see `isPersonDecision`). */
export interface DecidedGap {
  id: string;
  invoiceId: string;
  type: string;
  status: string;
  resolvedAt: Date;
  /** Compared with the caller server-side only (`byYou`); never returned. */
  resolvedBy: string | null;
  deltaAmount: string | null;
}

/**
 * The invoices' gaps a person decided (any run of the invoice, without the ₪0 QTY_SHORT twin,
 * which the desk never shows). Foreign ids match nothing.
 */
export async function loadDecidedGaps(
  db: Database,
  restaurantId: string,
  invoiceIds: readonly string[],
): Promise<DecidedGap[]> {
  const ids = [...new Set(invoiceIds)];
  const out: DecidedGap[] = [];
  for (let at = 0; at < ids.length; at += 500) {
    const rows = await db
      .select({
        id: discrepancies.id,
        invoiceId: matchRuns.invoiceId,
        type: discrepancies.type,
        status: discrepancies.resolutionStatus,
        resolvedAt: discrepancies.resolvedAt,
        resolvedBy: discrepancies.resolvedBy,
        deltaAmount: discrepancies.deltaAmount,
      })
      .from(discrepancies)
      .innerJoin(matchRuns, and(eq(matchRuns.id, discrepancies.matchRunId), eq(matchRuns.restaurantId, restaurantId)))
      .where(
        and(
          eq(discrepancies.restaurantId, restaurantId),
          inArray(discrepancies.resolutionStatus, [...DECIDED_STATUSES]),
          isNotNull(discrepancies.resolvedAt),
          notZeroShortTwin(),
          inArray(matchRuns.invoiceId, ids.slice(at, at + 500)),
        ),
      );
    for (const r of rows) {
      if (!r.invoiceId || !r.resolvedAt) continue;
      out.push({ ...r, invoiceId: r.invoiceId, type: String(r.type), status: String(r.status), resolvedAt: r.resolvedAt });
    }
  }
  return out;
}

/** The latest decision audit row of one gap (`discrepancy.approved` / `discrepancy.rejected`). */
export interface DecisionAudit {
  at: Date;
  /** Compared with the caller server-side only (`byYou`); never returned. */
  userId: string | null;
  action: string;
  before: Record<string, unknown>;
  after: Record<string, unknown>;
}

/** The latest decision audit row of each given gap, under the caller's tenant. */
export async function loadDecisionAudits(
  db: Database,
  restaurantId: string,
  gapIds: readonly string[],
): Promise<Map<string, DecisionAudit>> {
  const out = new Map<string, DecisionAudit>();
  const ids = [...new Set(gapIds)];
  for (let at = 0; at < ids.length; at += 500) {
    const rows = await db
      .select({
        entityId: auditLog.entityId,
        at: auditLog.at,
        userId: auditLog.userId,
        action: auditLog.action,
        before: auditLog.before,
        after: auditLog.after,
      })
      .from(auditLog)
      .where(
        and(
          eq(auditLog.restaurantId, restaurantId),
          eq(auditLog.entityType, 'discrepancy'),
          inArray(auditLog.action, ['discrepancy.approved', 'discrepancy.rejected']),
          inArray(auditLog.entityId, ids.slice(at, at + 500)),
        ),
      )
      .orderBy(desc(auditLog.at), desc(auditLog.id));
    for (const r of rows) {
      if (!r.entityId || out.has(r.entityId)) continue;
      out.set(r.entityId, {
        at: r.at,
        userId: r.userId,
        action: r.action,
        before: (r.before ?? {}) as Record<string, unknown>,
        after: (r.after ?? {}) as Record<string, unknown>,
      });
    }
  }
  return out;
}

const asGapRole = (v: unknown): GapRole | null =>
  typeof v === 'string' && (GAP_ROLES as readonly string[]).includes(v) ? (v as GapRole) : null;

/**
 * Pure: the record of one person's decision. The audit row speaks for it only when it records
 * the same decision (approved for an accepted gap, rejected for a rejected one); a decision
 * carried through a re-match has no audit row of its own, so its role and reason are unknown.
 * `inPlaceOf` compares the decider's role with the role the gap was routed to when it was
 * decided, and names it only while somebody holds it (`held`): an owner alone decides in nobody's
 * place.
 */
export function decisionRecordOf(
  gap: DecidedGap,
  audit: DecisionAudit | undefined,
  viewerUserId: string,
  held: HeldRoles,
): DecisionRecord {
  const accepted = gap.status !== 'rejected';
  const duplicate = gap.type === 'DUPLICATE_INVOICE';
  const a = audit && (audit.action === 'discrepancy.approved') === accepted ? audit : undefined;
  // Written through z.enum(WAIVE_REASON_CODES) (approvals.reject / decideMany).
  const reasonCode = !accepted && a && typeof a.after.reasonCode === 'string' ? (a.after.reasonCode as WaiveReasonCode) : null;
  const role = a ? asGapRole(a.after.role) : null;
  // The routing when it was decided; a gap with no routed role took nobody's place.
  const routed = a ? asGapRole(a.before.requiresRole) : null;
  const result: DecisionResult = accepted
    ? duplicate
      ? 'duplicate_held'
      : 'credit'
    : duplicate
      ? 'not_duplicate'
      : reasonCode === 'reviewed'
        ? 'reviewed'
        : 'as_billed';
  const said = !accepted && a && typeof a.after.reason === 'string' && (reasonCode === 'other' || reasonCode == null) ? a.after.reason.trim() : '';
  // approvals.decideMany stores the code itself as `reason` when nothing was typed
  // (routers/approvals.ts: `input.reason ?? input.reasonCode`): that is not a person's words.
  const typed = said !== '' && said !== reasonCode ? said : '';
  const recorded = a && typeof a.after.amountAgorot === 'number' && Number.isFinite(a.after.amountAgorot) ? Math.round(a.after.amountAgorot) : null;
  const own = Math.round(Number(gap.deltaAmount ?? 0) * 100);
  const closed = result === 'as_billed' || result === 'not_duplicate';
  return {
    gapId: gap.id,
    result,
    at: gap.resolvedAt,
    role,
    // Management on an owner's gap is an arrival under the owner's limit: theirs as much as the owner's (`canDecideGap`).
    inPlaceOf: role && routed && routed !== role && held.has(routed) && !(role === 'manager' && routed === 'owner') ? routed : null,
    amountAgorot: Math.abs(closed ? own : (recorded ?? own)),
    basis: vatBasisOf(gap.type),
    reasonCode,
    reasonText: typed ? typed : null,
    byYou: (a ? a.userId : gap.resolvedBy) === viewerUserId,
  };
}

/** Each given decided gap's record for the caller (one read of the audit trail). */
export async function decisionsOf(
  db: Database,
  session: { restaurantId: string; userId: string },
  gaps: readonly DecidedGap[],
  opts: { held?: HeldRoles } = {},
): Promise<Map<string, DecisionRecord>> {
  const audits = await loadDecisionAudits(db, session.restaurantId, gaps.map((g) => g.id));
  const held = opts.held ?? (await heldRolesOf(db, session.restaurantId));
  return new Map(gaps.map((g) => [g.id, decisionRecordOf(g, audits.get(g.id), session.userId, held)]));
}

/** Pure: the most recent of the decisions (the latest time, then the id), or null. */
export function latestDecision(records: Iterable<DecisionRecord>): DecisionRecord | null {
  let best: DecisionRecord | null = null;
  for (const r of records) {
    if (!best || r.at.getTime() > best.at.getTime() || (r.at.getTime() === best.at.getTime() && r.gapId > best.gapId)) best = r;
  }
  return best;
}

/** `lastDecision` of each given invoice for the caller: invoices with no person decision are absent. */
export async function lastDecisionsFor(
  db: Database,
  session: { restaurantId: string; userId: string },
  invoiceIds: readonly string[],
  opts: { held?: HeldRoles } = {},
): Promise<Map<string, DecisionRecord>> {
  const gaps = await loadDecidedGaps(db, session.restaurantId, invoiceIds);
  if (gaps.length === 0) return new Map();
  const records = await decisionsOf(db, session, gaps, opts);
  const byInv = new Map<string, DecisionRecord[]>();
  for (const g of gaps) {
    const list = byInv.get(g.invoiceId) ?? [];
    list.push(records.get(g.id)!);
    byInv.set(g.invoiceId, list);
  }
  const out = new Map<string, DecisionRecord>();
  for (const [id, list] of byInv) {
    const last = latestDecision(list);
    if (last) out.set(id, last);
  }
  return out;
}

/**
 * `approvals.queueSummary.invoices`: the invoices that have an open gap of the desk's row set
 * (open or escalated, not the ₪0 twin) under the summary's filters, and Σ their totals incl.
 * VAT in integer agorot. The same where-clause as `approvals/awaiting.ts`, scope 'all'.
 */
export async function openInvoicesOf(
  db: Database,
  restaurantId: string,
  filters: {
    types?: ReadonlyArray<string>;
    severities?: ReadonlyArray<string>;
    supplierIds?: ReadonlyArray<string>;
    invoiceIds?: ReadonlyArray<string>;
  } = {},
): Promise<OpenInvoicesSummary> {
  const rows = await db
    .selectDistinct({ invoiceId: matchRuns.invoiceId, total: invoices.totalInclVat })
    .from(discrepancies)
    .innerJoin(matchRuns, and(eq(matchRuns.id, discrepancies.matchRunId), eq(matchRuns.restaurantId, restaurantId)))
    .leftJoin(invoices, and(eq(invoices.id, matchRuns.invoiceId), eq(invoices.restaurantId, restaurantId)))
    .where(
      and(
        eq(discrepancies.restaurantId, restaurantId),
        discrepancyDecidableSql(discrepancies.resolutionStatus),
        notZeroShortTwin(),
        filters.types?.length ? inArray(discrepancies.type, [...filters.types] as Array<(typeof discrepancies.$inferSelect)['type']>) : undefined,
        filters.severities?.length
          ? inArray(discrepancies.severity, [...filters.severities] as Array<(typeof discrepancies.$inferSelect)['severity']>)
          : undefined,
        filters.supplierIds?.length ? inArray(invoices.supplierId, [...filters.supplierIds]) : undefined,
        filters.invoiceIds?.length ? inArray(matchRuns.invoiceId, [...filters.invoiceIds]) : undefined,
      ),
    );
  const seen = new Map<string, number>();
  for (const r of rows) {
    if (r.invoiceId && !seen.has(r.invoiceId)) seen.set(r.invoiceId, Math.round(Number(r.total ?? 0) * 100));
  }
  return { count: seen.size, totalInclVatAgorot: [...seen.values()].reduce((n, a) => n + a, 0) };
}
