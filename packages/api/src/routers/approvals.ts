import { z } from 'zod';
import { TRPCError } from '@trpc/server';
import type { SQL } from 'drizzle-orm';
import {
  and,
  activityEvents,
  auditLog,
  desc,
  recoveryClaims,
  discrepancies,
  discrepancyType,
  eq,
  grLines,
  inArray,
  invoiceLines,
  isNull,
  invoices,
  lt,
  matchRuns,
  or,
  poLines,
  products,
  purchaseOrders,
  severity as severityEnum,
  sql,
  suppliers,
  users,
  type UserRole,
} from '@restomatch/db';
import { notZeroShortTwin } from '@restomatch/charts';
import { invoicesLeakOf } from '../lib/invoicesLeak';
import { authedProcedure, financeProcedure, memberProcedure, router } from '../trpc';
import { parseSupplierChecks, supplierChecksSql } from '../recovery/answers';
import { appError } from '../errors';
import { openPageQuestionSql } from '../documents/questions';
import { withJitOff } from '../payRun/jit';
import { canActOn, canDecideGap, expandVisibleRoles } from '../lib/roles';
import { seesNoMoney } from '../lib/staffMoney';
import { claimableLines, isNeverClaimable, type VatBasis } from '../lib/claims';
import { supplierRefSql } from '../orders/supplierRef';
import { formatIlsAgorot } from '../reports/money';
import { DECISION_COPY } from '../notifications/templates';
import { materializeClaims } from '../recovery/service';
import { DISCREPANCY_DECIDABLE } from '../lifecycle/predicates';
import { awaitingDecision, type AwaitingRouting } from '../approvals/awaiting';
import {
  bulkRefusals,
  DECIDE_MANY_MAX_ITEMS,
  quickApproveRefusal,
  type BulkRefusal,
} from '../approvals/bulkPolicy';
import { recipientsForRestaurant } from '../notifications/recipients';
import { enqueueNotification } from '../notifications/outbox';
import { stripTrailingSlashes } from '../lib/urls';
import { heldRolesOf, holderFor, isShared, managerArrivalSql, waitingOnOf } from '../invoices/holders';
import { areaTimeZoneOf, byRoutingOf, gapBasisOf, gapFactsOf, openInvoicesOf, type OpenInvoicesSummary } from '../invoices/holding';
import { DECIDED_PERIODS, loadDecided, type DecidedList } from '../invoices/history';
import type { Database } from '@restomatch/db';

const ResolutionEnum = z.enum(['accepted', 'rejected', 'escalated']);

/**
 * Who may decide a discrepancy at all. The approval engine routes
 * DUPLICATE_INVOICE to the bookkeeper (the person who would pay it twice), but
 * approve/reject/escalate used to be manager-only — so the bookkeeper got the
 * notification and could not act, and a manager could not even see the item
 * (role deadlock, W2). The bookkeeper may now act on bookkeeper-routed items
 * only; `ensureCanAct` still enforces the per-discrepancy `requires_role`.
 */
const DECIDER_ROLES: ReadonlyArray<UserRole> = ['owner', 'manager', 'bookkeeper'];
const deciderProcedure = memberProcedure.use(({ ctx, next }) => {
  if (!DECIDER_ROLES.includes(ctx.session.role)) {
    throw new TRPCError({
      code: 'FORBIDDEN',
      message: `Required role: ${DECIDER_ROLES.join('|')}, got: ${ctx.session.role}`,
    });
  }
  return next();
});

/** Receiver / chef: FORBIDDEN on every approvals read and write. */
function assertDecider(role: UserRole): void {
  if (!DECIDER_ROLES.includes(role)) {
    throw new TRPCError({ code: 'FORBIDDEN', message: `Required role: ${DECIDER_ROLES.join('|')}, got: ${role}` });
  }
}

/** Only these rows are still a decision; every write is conditioned on it (approvals-11). */
const OPEN_STATUSES = DISCREPANCY_DECIDABLE; // open | escalated — the lifecycle predicate (G-05)

/**
 * Undo window for `reopen`. The client shows a 10 s undo toast; the server
 * allows a little more so a tap at second 9.9 on a slow phone still lands.
 */
export const REOPEN_WINDOW_MS = 15_000;

/**
 * One-tap waive reasons (approvals-05). Stored as `reasonCode` in the audit
 * `after` so claims and the H6 learning loop can read them; the human text the
 * chip shows goes in `reason` as before.
 */
export const WAIVE_REASON_CODES = [
  'price_agreed',
  'promo_missing',
  'received_actual',
  'arrives_later',
  'credited_elsewhere',
  'not_duplicate',
  'negligible',
  'rule_wrong',
  // An invoice that came without an order, released as billed (owner decision 01.01.2027).
  'ordered_by_phone',
  'standing_service',
  'reviewed',
  'other',
] as const;

/**
 * The machine-readable CONFLICT a stale card gets: who decided, as what, when.
 * The message is JSON (prefixed) so the client can say "כבר הוחלט ע״י הבעלים ·
 * 14:02" without a new app error code. `name` is null when the decider's user
 * row is not readable on the tenant connection (RLS: users are self-only).
 */
export const DECIDED_CONFLICT_PREFIX = 'approvals.decided:';

/**
 * Is there ₪ to claim on this open row? The charts LEAK_FILTER (warn/block, not
 * PRICE_LOWER / UNORDERED_ARRIVAL) plus a non-zero ₪, minus MISSING_ON_INVOICE:
 * a line that was ordered but never billed has nothing to ask back. A row that
 * fails it is a check ("סמנו כנבדק"), never "דרוש ₪X" — the UI keys its verbs on
 * this, and queueSummary splits "להחלטה (₪)" from "לבדיקה (ללא ₪)".
 */
export function isClaimableRow(r: { type: string; severity: string; deltaAmount: string | null }): boolean {
  return (
    (r.severity === 'warn' || r.severity === 'block') &&
    !isNeverClaimable(r.type) &&
    Math.abs(Number(r.deltaAmount ?? 0)) > 0
  );
}
export interface DecidedConflict {
  status: string;
  role: string | null;
  name: string | null;
  at: string | null;
  self: boolean;
}

const ApprovalQueueItemSchema = z.object({
  id: z.string().uuid(),
  type: z.string(),
  severity: z.string(),
  resolutionStatus: z.string(),
  requiredRole: z.string().nullable(),
  deltaAmount: z.string().nullable(),
  message: z.string().nullable(),
  createdAt: z.date(),
  matchRunId: z.string().uuid(),
  invoiceId: z.string().uuid().nullable(),
});
export type ApprovalQueueItem = z.infer<typeof ApprovalQueueItemSchema>;

/**
 * G-09 (round 7): no decision on a discrepancy whose invoice has an open page
 * question — the page may change the invoice (a named refusal; the UI links to
 * the inbox).
 */
async function refuseWhilePageQuestion(db: Database, rid: string, discrepancyId: string): Promise<void> {
  // round 20 (E): JIT off for this read (a savepoint) — its plan prices past jit_above_cost and
  // decide() runs it per row (decideMany: up to 100), paying seconds of compile each time.
  const rows = (await withJitOff(db, (tx) =>
    tx.execute(sql`
    SELECT 1 FROM discrepancies d
      JOIN match_runs r ON r.id = d.match_run_id AND r.restaurant_id = d.restaurant_id
     WHERE d.id = ${discrepancyId} AND d.restaurant_id = ${rid}
       AND ${openPageQuestionSql(rid, sql`r.invoice_id`, { single: true })}
     LIMIT 1`),
  )) as unknown as unknown[];
  if (rows.length > 0) throw appError('CONFLICT', 'invoice.pageQuestionOpen', 'עמוד של החשבונית מחכה להחלטה בתיבת הקליטה');
}

/**
 * Round 20: the same refusal for a whole batch (decideMany) — ONE statement for every row,
 * instead of one per decision (decide() then skips its own check: `pageChecked`).
 */
async function refuseWhilePageQuestionMany(db: Database, rid: string, discrepancyIds: string[]): Promise<void> {
  if (discrepancyIds.length === 0) return;
  const rows = (await withJitOff(db, (tx) =>
    tx.execute(sql`
    SELECT 1 FROM discrepancies d
      JOIN match_runs r ON r.id = d.match_run_id AND r.restaurant_id = d.restaurant_id
     WHERE d.id IN (${sql.join(discrepancyIds.map((id) => sql`${id}::uuid`), sql`, `)}) AND d.restaurant_id = ${rid}
       AND ${openPageQuestionSql(rid, sql`r.invoice_id`, { single: discrepancyIds.length <= 100 })}
     LIMIT 1`),
  )) as unknown as unknown[];
  if (rows.length > 0) throw appError('CONFLICT', 'invoice.pageQuestionOpen', 'עמוד של החשבונית מחכה להחלטה בתיבת הקליטה');
}

/** View filters shared by myQueue and queueSummary (all optional, all enumerated). */
const QueueFilters = {
  types: z.array(z.enum(discrepancyType.enumValues)).max(12).optional(),
  severities: z.array(z.enum(severityEnum.enumValues)).max(3).optional(),
  supplierIds: z.array(z.string().uuid()).max(50).optional(),
  /** One invoice's rows (the notification landing: `?invoice=<id>`). Foreign ids match nothing. */
  invoiceIds: z.array(z.string().uuid()).max(50).optional(),
};
type QueueFilterInput = {
  types?: (typeof discrepancyType.enumValues)[number][];
  severities?: (typeof severityEnum.enumValues)[number][];
  supplierIds?: string[];
  invoiceIds?: string[];
};

function filterWhere(input: QueueFilterInput | undefined) {
  return [
    input?.types?.length ? inArray(discrepancies.type, input.types) : undefined,
    input?.severities?.length ? inArray(discrepancies.severity, input.severities) : undefined,
    input?.supplierIds?.length ? inArray(invoices.supplierId, input.supplierIds) : undefined,
    input?.invoiceIds?.length ? inArray(matchRuns.invoiceId, input.invoiceIds) : undefined,
  ];
}

/** The rows of a role's own queue: routed to it, and for the manager the arrivals they may release. */
function mineWhere(role: UserRole, roles: UserRole[]) {
  const routed = inArray(discrepancies.requiresRole, roles);
  return role === 'manager' ? or(routed, managerArrivalSql(sql`${discrepancies}`)) : routed;
}

/** block → warn → info, then the invoice that is due first, then the biggest ₪ (approvals-14). */
const SEVERITY_RANK = sql`CASE ${discrepancies.severity} WHEN 'block' THEN 0 WHEN 'warn' THEN 1 ELSE 2 END`;

/**
 * The priority order as one all-ascending key (severity, due date — none last,
 * biggest ₪, newest, id), so "rows after X" is a row-value comparison. The
 * subquery recomputes X's key from the row itself, whatever its status now.
 */
const PRIORITY_KEY = sql`(${SEVERITY_RANK},
  COALESCE(EXTRACT(EPOCH FROM ${invoices.dueDate}), 'Infinity'::numeric),
  -ABS(COALESCE(${discrepancies.deltaAmount}, 0)),
  -EXTRACT(EPOCH FROM ${discrepancies.createdAt}),
  ${discrepancies.id})`;
function afterRow(restaurantId: string, afterId: string) {
  return sql`${PRIORITY_KEY} > (
    SELECT CASE d2.severity WHEN 'block' THEN 0 WHEN 'warn' THEN 1 ELSE 2 END,
      COALESCE(EXTRACT(EPOCH FROM i2.due_date), 'Infinity'::numeric),
      -ABS(COALESCE(d2.delta_amount, 0)),
      -EXTRACT(EPOCH FROM d2.created_at),
      d2.id
    FROM discrepancies d2
    JOIN match_runs m2 ON m2.id = d2.match_run_id AND m2.restaurant_id = ${restaurantId}
    LEFT JOIN invoices i2 ON i2.id = m2.invoice_id AND i2.restaurant_id = ${restaurantId}
    WHERE d2.id = ${afterId}::uuid AND d2.restaurant_id = ${restaurantId}
  )`;
}

/**
 * H-11 strip (slice c): the decision queue carries ₪ (deltaAmount, expected /
 * actual values, the tiles' claimable ₪). The engine never routes a row to the
 * receiver or the chef and no screen of theirs reads the queue, so the queue
 * reads are FORBIDDEN for them (no ₪, not ₪0). Checked before any read.
 */
function assertQueueMoney(role: Parameters<typeof seesNoMoney>[0]): void {
  if (seesNoMoney(role)) {
    throw new TRPCError({ code: 'FORBIDDEN', message: 'No decision queue for this role' });
  }
}

export const approvalsRouter = router({
  /**
   * Items waiting for my role to decide.
   * - Owner sees all items where requires_role IN (owner, manager, bookkeeper).
   * - Manager sees items where requires_role = manager.
   * - Bookkeeper sees items requiring bookkeeper.
   *
   * Default order is priority (severity → invoice due date → ₪), paged by
   * `offset` (the number of rows the client still holds — decided rows have
   * left the server set too). The legacy `cursor` keeps the createdAt-desc
   * keyset order for older callers (the mobile app).
   */
  myQueue: memberProcedure
    .input(
      z
        .object({
          limit: z.number().int().positive().max(100).default(50),
          // NON-BREAKING: ISO cursor → only rows strictly older than it, newest
          // first. Return shape stays an array.
          cursor: z.string().datetime().optional(),
          offset: z.number().int().min(0).max(10_000).optional(),
          // Keyset paging in the priority order: rows strictly after this row's
          // sort key. Robust to rows decided elsewhere (an offset would skip).
          afterId: z.string().uuid().optional(),
          /**
           * `mine` (default): the rows I decide. `all`: every open row a decider
           * role may read (the bookkeeper reads everything, decides only
           * bookkeeper-routed rows; an escalator keeps seeing what it handed on).
           * Each row says `canAct` and `waitingOn` either way (additive output).
           */
          scope: z.enum(['mine', 'all']).optional(),
          ...QueueFilters,
        })
        .optional(),
    )
    .query(async ({ ctx, input }) => {
      assertQueueMoney(ctx.session.role); // H-11 strip
      const limit = input?.limit ?? 50;
      const cursorDate = input?.cursor ? new Date(input.cursor) : null;
      const scope = input?.scope ?? 'mine';
      // Receiver / chef never read the decision queue (no purchase ₪ for them).
      assertDecider(ctx.session.role);
      const roles = expandVisibleRoles(ctx.session.role);
      const rid = ctx.session.restaurantId;
      const base = ctx.db
        .select({
          id: discrepancies.id,
          type: discrepancies.type,
          severity: discrepancies.severity,
          resolutionStatus: discrepancies.resolutionStatus,
          requiredRole: discrepancies.requiresRole,
          deltaAmount: discrepancies.deltaAmount,
          expectedValue: discrepancies.expectedValue,
          actualValue: discrepancies.actualValue,
          toleranceUsed: discrepancies.toleranceUsed,
          ruleName: discrepancies.ruleName,
          // Stable rule id → the UI translates the routing reason (ruleName is
          // stored in Hebrew with thresholds baked in).
          ruleId: discrepancies.ruleId,
          productName: products.canonicalName,
          productNameEn: products.nameEn,
          supplierName: suppliers.name,
          supplierNameEn: suppliers.nameEn,
          invoiceNumber: invoices.invoiceNumber,
          invoiceDueDate: invoices.dueDate,
          // Decision 19: the effect line names the channel by invoice state
          // (unpaid → offset at payment, paid → credit claim).
          invoiceStatus: invoices.status,
          // DS3-04: the evidence meta ("חשבונית X מיום dd.MM.yyyy").
          invoiceDate: invoices.invoiceDate,
          // The evidence pane shows /scans/<invoiceId>/file when a scan exists.
          hasScan: sql<boolean>`EXISTS (SELECT 1 FROM invoice_scans s WHERE s.invoice_id = ${invoices.id} AND s.restaurant_id = ${rid})`.mapWith(Boolean),
          message: discrepancies.resolutionNote, // reuse field for now
          createdAt: discrepancies.createdAt,
          matchRunId: discrepancies.matchRunId,
          // Invoice behind this discrepancy → deep-link to the OCR correction screen.
          invoiceId: matchRuns.invoiceId,
          // Why-line facts (approvals-06): what was billed, against which order.
          invoiceLineId: discrepancies.invoiceLineId,
          // The line's own text: the card's name when the line has no catalog product.
          lineDescription: invoiceLines.rawDescription,
          lineDescriptionEn: invoiceLines.rawDescriptionEn,
          qtyBilled: invoiceLines.qtyBilled,
          billedUnit: invoiceLines.unit,
          // DS3-04: the three-way table's price row and the calculation line (NUMERIC strings, exact).
          unitPriceBilled: invoiceLines.unitPriceBilled,
          lineTotal: invoiceLines.lineTotal,
          qtyOrdered: poLines.qtyOrdered,
          orderedUnit: poLines.unit,
          unitPriceExpected: poLines.unitPriceExpected, // nulled with the other PO facts below
          qtyReceived: grLines.qtyReceived,
          // Goods that came without an order (owner decision 21): no order's number, date, quantity or price is shown.
          poId: sql<string | null>`CASE WHEN ${purchaseOrders.kind} <> 'walk_in' THEN ${purchaseOrders.id} END`,
          poRef: supplierRefSql(),
          // G-09 (round 7): a page of this invoice (or a page that belongs to it) waits for a decision in the inbox.
          pageQuestion: sql<boolean>`${openPageQuestionSql(rid, sql`${matchRuns.invoiceId}`, { single: true })}`, // one page of rows: a probe each
          poDate: sql<Date | null>`COALESCE(${purchaseOrders.sentAt}, ${purchaseOrders.createdAt})`.mapWith(
            (v: unknown) => (v == null ? null : new Date(String(v))),
          ),
        })
        .from(discrepancies)
        .innerJoin(matchRuns, eq(matchRuns.id, discrepancies.matchRunId))
        .leftJoin(products, and(eq(products.id, discrepancies.productId), eq(products.restaurantId, rid)))
        .leftJoin(invoices, and(eq(invoices.id, matchRuns.invoiceId), eq(invoices.restaurantId, rid)))
        .leftJoin(suppliers, and(eq(suppliers.id, invoices.supplierId), eq(suppliers.restaurantId, rid)))
        // Child tables carry no restaurant_id: scope them through the parent invoice / PO.
        .leftJoin(
          invoiceLines,
          and(eq(invoiceLines.id, discrepancies.invoiceLineId), eq(invoiceLines.invoiceId, invoices.id)),
        )
        .leftJoin(poLines, eq(poLines.id, discrepancies.poLineId))
        .leftJoin(
          purchaseOrders,
          and(eq(purchaseOrders.id, poLines.poId), eq(purchaseOrders.restaurantId, rid)),
        )
        .leftJoin(grLines, eq(grLines.id, discrepancies.grLineId))
        .where(
          and(
            eq(discrepancies.restaurantId, rid),
            inArray(discrepancies.resolutionStatus, [...OPEN_STATUSES]),
            notZeroShortTwin(),
            scope === 'mine' ? mineWhere(ctx.session.role, roles) : undefined,
            cursorDate ? lt(discrepancies.createdAt, cursorDate) : undefined,
            !cursorDate && input?.afterId ? afterRow(rid, input.afterId) : undefined,
            ...filterWhere(input),
          ),
        );
      // round 20 (E): JIT off for the queue read itself (a savepoint in the request's transaction).
      const rows = await withJitOff(ctx.db, async () =>
        cursorDate
          ? base.orderBy(desc(discrepancies.createdAt)).limit(limit)
          : base
              .orderBy(PRIORITY_KEY)
              .limit(limit)
              .offset(input?.afterId ? 0 : (input?.offset ?? 0)),
      );
      // INV-00: each row's reason (a structure, never words) and its pass-on, read by the row ids.
      const gapFacts = await gapFactsOf(ctx.db, rid, rows);
      // Whose each row is (`invoices/holders.ts`): a role nobody holds has no one to wait for.
      const held = await heldRolesOf(ctx.db, rid);
      // A PO line from another tenant can never be joined in (its PO join is
      // tenant-scoped); drop its orphan facts rather than show them.
      // The claimable ₪ per row (lib/claims rule, per-invoice cap): the group
      // header, the BatchBar Σ and `seenClaimAgorot` on approve all read it.
      const claims = await claimsByRow(ctx.db, rid, rows.filter(isClaimableRow));
      // A reopened row that still holds a live claim is already claimed (G-14 Q3 R5-5): not
      // "claimable" here either, exactly as queueSummary's count (awaiting.ts) — one allocation.
      const claimable = (r: (typeof rows)[number]) => isClaimableRow(r) && !claims.claimed.has(r.id);
      const viewer = ctx.session.role;
      const authority = (r: (typeof rows)[number]) => ({ ...r, status: r.resolutionStatus });
      return rows.map((r) => ({
        ...(r.poId
          ? r
          : { ...r, qtyOrdered: null, orderedUnit: null, poRef: null, poDate: null, unitPriceExpected: null }),
        claimable: claimable(r),
        claimAgorot: claimable(r) ? Math.round((claims.amounts.get(r.id)?.amount ?? 0) * 100) : 0,
        /**
         * The row already holds a live claim (reopened): no ₪ to decide, but it keeps its type's
         * real verbs (a duplicate stays "don't pay this copy") — never mapped onto "mark as reviewed",
         * which would waive it (a rejected duplicate leaves the hold and the leak). Round 7, item 4.
         */
        claimed: claims.claimed.has(r.id),
        canAct: canDecideGap(viewer, authority(r)),
        /** Whom it waits for: its routed role, the owner when nobody holds it, or 'unrouted' (owner / manager). */
        waitingOn: (r.requiredRole == null ? 'unrouted' : holderFor(viewer, authority(r), held)) as AwaitingRouting,
        /** INV-00: why it is with its role (`invoices/holding.ts` GapReason), and who passed it on. */
        reason: gapFacts.reasonOf(r),
        passedOn: gapFacts.passedOnOf(r.id),
        /**
         * INV-00: whose it is for the viewer (`holderFor`: as `waitingOn`, but the manager's for no routing, where
         * `waitingOn` keeps 'unrouted') and since when it waits there (its pass-on, else its
         * creation), the same definition as `holding`, and the VAT basis of `claimAgorot`.
         * `requiredRole` stays the stored role: who may decide is `canAct`.
         */
        routing: holderFor(viewer, authority(r), held),
        /** The owner's and the manager's alike (an invoice without an order under the owner's limit). */
        shared: isShared(authority(r), held),
        since: gapFacts.passedOnOf(r.id)?.at ?? r.createdAt,
        claimBasis: gapBasisOf(r.type),
      }));
    }),

  /**
   * Server totals for the queue tiles (approvals-08): independent of paging, so
   * they stay right with > 50 items, after "טען עוד" and after a decision.
   *
   *  • count / blockers / oldest — over the viewer's own queue under the filters;
   *  • claimableIls — the lib/claims rule (the credit letters' per-invoice cap),
   *    restricted to the queue's own claimable lines, 2 dp, ONE basis: before
   *    VAT. A duplicate's ₪ (incl. VAT) is `duplicateIls`; a VAT mismatch (a VAT
   *    amount) is `vatIls` — never added to the before-VAT figure;
   *  • toDecide / toReview — the viewer's rows split by isClaimableRow:
   *    "להחלטה (₪)" carries the claimable ₪, "לבדיקה (ללא ₪)" is a count only
   *    (W1-05 reads toDecide for the manager's ₪ awaiting);
   *  • others — finance roles only: open decisions waiting for OTHER roles
   *    (functional-flows-07), so an empty queue never says "all handled" while
   *    the owner still has items.
   *
   * Known limit until W2-13: these counts read the open discrepancy rows of
   * every match run of an invoice. After a re-match, rows of the superseded run
   * that were never decided still count (here and in the others lane), and the
   * decider named on a CONFLICT is read back from audit_log, which carries no
   * match-run id. W2-13 scopes both to the invoice's latest run.
   */
  queueSummary: memberProcedure
    .input(z.object(QueueFilters).optional())
    .query(({ ctx, input }) => {
      assertQueueMoney(ctx.session.role); // H-11 strip
      return computeQueueSummary(ctx.db, ctx.session.restaurantId, ctx.session.role, input);
    }),

  /**
   * Approve one row: the decision, its audit row, the claim (W2-10a
   * `materializeClaims`, created_by = the decider) and the activity row in ONE
   * transaction. `channel: 'quick'` is the one-tap path (H-05 wires the button):
   * refused for a blocking row or claimable ₪ > ₪500. `seenClaimAgorot` = the ₪
   * the decider saw; if the claimable ₪ moved since, CONFLICT (nothing written).
   */
  approve: deciderProcedure
    .input(
      z.object({
        discrepancyId: z.string().uuid(),
        note: z.string().max(500).optional(),
        channel: z.enum(['desk', 'quick']).optional(),
        expectedStatus: z.enum(OPEN_STATUSES).optional(),
        seenClaimAgorot: z.number().int().min(0).optional(),
      }),
    )
    .mutation(async ({ ctx, input }) =>
      inTx(ctx, async (tx) => {
        const row = await loadDecisionRows(tx, ctx, [input.discrepancyId], 'accepted').then((m) => m.get(input.discrepancyId)!);
        if (input.channel === 'quick') {
          const why = quickApproveRefusal(row);
          if (why) {
            throw new TRPCError({ code: 'FORBIDDEN', message: QUICK_REFUSED_PREFIX + JSON.stringify({ reason: why }) });
          }
        }
        const { updated, committedAgorot } = await decide(tx, ctx, row, {
          decision: 'accepted',
          note: input.note ?? null,
          expectedStatus: input.expectedStatus,
          seenClaimAgorot: input.seenClaimAgorot,
          channel: input.channel ?? 'desk',
        });
        if (input.channel === 'quick') {
          // Fail closed on what was actually claimed (the preview can read 0).
          const why = quickApproveRefusal({ severity: row.severity, claimAgorot: committedAgorot });
          if (why) {
            throw new TRPCError({ code: 'FORBIDDEN', message: QUICK_REFUSED_PREFIX + JSON.stringify({ reason: why }) });
          }
        }
        return updated;
      }),
    ),

  reject: deciderProcedure
    .input(
      z.object({
        discrepancyId: z.string().uuid(),
        reason: z.string().min(1).max(500),
        reasonCode: z.enum(WAIVE_REASON_CODES).optional(),
        expectedStatus: z.enum(OPEN_STATUSES).optional(),
      }),
    )
    .mutation(async ({ ctx, input }) =>
      inTx(ctx, async (tx) => {
        const row = await loadDecisionRows(tx, ctx, [input.discrepancyId], 'rejected').then((m) => m.get(input.discrepancyId)!);
        const { updated } = await decide(tx, ctx, row, {
          decision: 'rejected',
          reason: input.reason,
          reasonCode: input.reasonCode ?? null,
          expectedStatus: input.expectedStatus,
          channel: 'desk',
        });
        return updated;
      }),
    ),

  /**
   * Bulk decide (exec-desktop-08), all-or-nothing in ONE transaction. The
   * SERVER refuses (FORBIDDEN, nothing written) any blocking row and any
   * invoice whose selected claimable ₪ > ₪200 (`BULK_APPROVE_CAP_AGOROT`);
   * a stale `expectedStatus` on any item → CONFLICT with per-item detail and
   * no write. One audit row per item. A replay of the same
   * `clientMutationId` returns the first result and writes nothing.
   */
  decideMany: deciderProcedure
    .input(
      z
        .object({
          items: z
            .array(z.object({ discrepancyId: z.string().uuid(), expectedStatus: z.enum(OPEN_STATUSES) }))
            .min(1)
            .max(DECIDE_MANY_MAX_ITEMS),
          decision: z.enum(['accepted', 'rejected']),
          reasonCode: z.enum(WAIVE_REASON_CODES).optional(),
          reason: z.string().min(1).max(500).optional(),
          clientMutationId: z.string().min(8).max(64),
        })
        .refine((v) => v.decision === 'accepted' || !!v.reason || !!v.reasonCode, {
          message: 'a bulk waive needs a reason',
        }),
    )
    .mutation(async ({ ctx, input }) => {
      const replay = await replayOf(ctx, input.clientMutationId);
      if (replay) return replay;
      return inTx(ctx, async (tx) => {
        const ids = [...new Set(input.items.map((i) => i.discrepancyId))];
        const rows = await loadDecisionRows(tx, ctx, ids, input.decision);
        const refusals = bulkRefusals([...rows.values()].map((r) => ({ ...r, discrepancyId: r.id })));
        if (refusals.size > 0) {
          throw new TRPCError({
            code: 'FORBIDDEN',
            message:
              BULK_REFUSED_PREFIX +
              JSON.stringify([...refusals].map(([discrepancyId, reason]) => ({ discrepancyId, reason }))),
          });
        }
        const stale = input.items.filter((i) => rows.get(i.discrepancyId)!.status !== i.expectedStatus);
        if (stale.length > 0) {
          throw new TRPCError({
            code: 'CONFLICT',
            message:
              BATCH_CONFLICT_PREFIX +
              JSON.stringify(stale.map((i) => ({ discrepancyId: i.discrepancyId, status: rows.get(i.discrepancyId)!.status }))),
          });
        }
        const reason = input.decision === 'rejected' ? (input.reason ?? input.reasonCode ?? null) : null;
        // round 20: the page-question refusal once for the whole batch (fail closed, as per row)
        await refuseWhilePageQuestionMany(tx, ctx.session.restaurantId, ids);
        const decided: Array<{ discrepancyId: string; amountAgorot: number }> = [];
        for (const item of input.items) {
          const row = rows.get(item.discrepancyId)!;
          const { committedAgorot } = await decide(tx, ctx, row, {
            decision: input.decision,
            reason,
            reasonCode: input.reasonCode ?? null,
            expectedStatus: item.expectedStatus,
            channel: 'bulk',
            clientMutationId: input.clientMutationId,
            pageChecked: true,
          });
          decided.push({
            discrepancyId: row.id,
            amountAgorot: input.decision === 'accepted' ? committedAgorot : row.claimAgorot,
          });
        }
        if (input.decision === 'accepted') {
          // The cap again, on the COMMITTED claims (Σ per invoice across the
          // batch): a preview of 0 must never let ₪300 through. Fail closed —
          // the throw rolls back every decision of the batch.
          const late = bulkRefusals(
            decided.map((d) => ({
              discrepancyId: d.discrepancyId,
              invoiceId: rows.get(d.discrepancyId)!.invoiceId,
              severity: rows.get(d.discrepancyId)!.severity,
              type: rows.get(d.discrepancyId)!.type,
              claimAgorot: d.amountAgorot,
            })),
          );
          if (late.size > 0) {
            throw new TRPCError({
              code: 'FORBIDDEN',
              message:
                BULK_REFUSED_PREFIX +
                JSON.stringify([...late].map(([discrepancyId, reason]) => ({ discrepancyId, reason }))),
            });
          }
        }
        return {
          decided,
          totalAgorot: decided.reduce((n, d) => n + d.amountAgorot, 0),
          replayed: false as boolean,
        };
      });
    }),

  /**
   * Hand a row to the owner (functional-flows-03, deep-fix class 14): the
   * routing moves to the owner with its provenance (`fromRole`, `escalatedBy`
   * in the audit), the activity timeline gets a row, and every owner gets a
   * notification with the ₪ and the supplier — queued in the outbox, so the
   * dispatcher's quiet hours apply (never sent in-process). The escalator
   * keeps seeing it via `myQueue({scope:'all'})` (`waitingOn: 'owner'`).
   */
  escalate: deciderProcedure
    .input(
      z.object({
        discrepancyId: z.string().uuid(),
        note: z.string().max(500).optional(),
        expectedStatus: z.enum(OPEN_STATUSES).optional(),
      }),
    )
    .mutation(async ({ ctx, input }) =>
      inTx(ctx, async (tx) => {
        const row = await loadDecisionRows(tx, ctx, [input.discrepancyId], 'escalated').then((m) => m.get(input.discrepancyId)!);
        const { updated, auditId } = await decide(tx, ctx, row, {
          decision: 'escalated',
          note: input.note ?? null,
          expectedStatus: input.expectedStatus,
          channel: 'desk',
        });
        // After the CAS (a stale card still gets its CONFLICT), still inside the
        // transaction. A non-owner's escalation must reach an owner: no owner
        // connection → INTERNAL, and the escalation rolls back. An owner who
        // escalates IS an owner it reached; co-owners are told when the owner
        // connection is there.
        if (ctx.session.role !== 'owner') escalationReader(ctx);
        if (ctx.adminDb) await notifyOwnersOfEscalation(tx, ctx, row, input.note ?? null, auditId);
        return updated;
      }),
    ),

  /**
   * Undo (approvals-04): put a decision back in the queue. Only the person who
   * made it, only inside the undo window, and only while the row still holds
   * exactly that decision (nobody acted since). The prior status, routing and
   * note come from the decision's own audit `before`; a compensating
   * `discrepancy.reopened` audit row records the undo (audit is append-only),
   * the decision's activity row is withdrawn, and the claim the decision
   * created is written off in the same transaction (`materializeClaims`).
   */
  reopen: deciderProcedure
    .input(z.object({ discrepancyId: z.string().uuid() }))
    .mutation(async ({ ctx, input }) => inTx(ctx, (tx) => reopenOne(tx, ctx, input.discrepancyId))),

  /** Undo a bulk decision: every item or none (one foreign / stale id → nothing changes). */
  reopenMany: deciderProcedure
    .input(z.object({ discrepancyIds: z.array(z.string().uuid()).min(1).max(DECIDE_MANY_MAX_ITEMS) }))
    .mutation(async ({ ctx, input }) =>
      inTx(ctx, async (tx) => {
        const out = [];
        for (const id of new Set(input.discrepancyIds)) out.push(await reopenOne(tx, ctx, id));
        return { reopened: out.map((r) => r.id) };
      }),
    ),

  /**
   * A discrepancy's decision trail, newest first (who, role, when, decision,
   * note) — the same roles that can decide (owner/manager/bookkeeper), not
   * receiver/chef. `limit` for the card's "היסטוריה" disclosure (last 3).
   */
  history: financeProcedure
    .input(z.object({ discrepancyId: z.string().uuid(), limit: z.number().int().min(1).max(100).optional() }))
    .query(async ({ ctx, input }) => {
      const q = ctx.db
        .select({
          id: auditLog.id,
          restaurantId: auditLog.restaurantId,
          userId: auditLog.userId,
          action: auditLog.action,
          entityType: auditLog.entityType,
          entityId: auditLog.entityId,
          before: auditLog.before,
          after: auditLog.after,
          at: auditLog.at,
          // null when the tenant connection cannot read that user (RLS: users are self-only).
          actorName: users.name,
        })
        .from(auditLog)
        .leftJoin(users, eq(users.id, auditLog.userId))
        .where(
          and(
            eq(auditLog.restaurantId, ctx.session.restaurantId),
            eq(auditLog.entityType, 'discrepancy'),
            eq(auditLog.entityId, input.discrepancyId),
          ),
        )
        .orderBy(desc(auditLog.at), desc(auditLog.id));
      return input.limit ? q.limit(input.limit) : q;
    }),

  /**
   * INV-00 · a person's decisions of a period ("הוחלט היום"), newest first, by the restaurant's
   * own day: each row carries the facts the desk shows for an open gap plus the decision (the
   * role, in whose place, the reason). An undone decision leaves the list; what the system
   * closed by itself is never in it. Roles only: no user id, name or e-mail.
   */
  decided: financeProcedure
    .input(
      z.object({
        period: z.enum(DECIDED_PERIODS),
        // The desk's own filters (types, severities, suppliers, one invoice: `?invoice=`).
        // Foreign ids match nothing.
        ...QueueFilters,
      }),
    )
    .query(({ ctx, input }): Promise<DecidedList> =>
      loadDecided(ctx.db, ctx.session, {
        period: input.period,
        filters: { types: input.types, severities: input.severities, supplierIds: input.supplierIds, invoiceIds: input.invoiceIds },
      }),
    ),
});

const DECIDED_BY_ACTION: Record<string, string> = {
  'discrepancy.approved': 'accepted',
  'discrepancy.rejected': 'rejected',
  'discrepancy.escalated': 'escalated',
};

/** CONFLICT: the claimable ₪ moved since the decider looked (`{seenAgorot, nowAgorot}`). */
export const AMOUNT_CHANGED_PREFIX = 'approvals.amountChanged:';
/** FORBIDDEN from `decideMany`: `[{discrepancyId, reason: 'block'|'over_cap'}]`. */
export const BULK_REFUSED_PREFIX = 'approvals.bulkRefused:';
/** CONFLICT from `decideMany`: the stale items, `[{discrepancyId, status}]`. */
export const BATCH_CONFLICT_PREFIX = 'approvals.batchConflict:';
/** FORBIDDEN from `approve({channel:'quick'})`: `{reason: 'block'|'over_cap'}`. */
export const QUICK_REFUSED_PREFIX = 'approvals.quickRefused:';
export type { BulkRefusal };

type Decision = 'accepted' | 'rejected' | 'escalated';

/** A row as a decision sees it: state, routing, money and the facts a notification names. */
interface DecisionRow {
  id: string;
  type: string;
  severity: string;
  status: string;
  requiresRole: UserRole | null;
  ruleId: string | null;
  note: string | null;
  deltaAmount: string | null;
  invoiceId: string | null;
  invoiceNumber: string | null;
  supplierName: string | null;
  /** The row's claimable ₪ now (lib/claims rule, per-invoice cap), integer agorot; 0 = nothing to claim. */
  claimAgorot: number;
}

/** Every write of a decision runs in ONE transaction (a savepoint when the caller already holds one). */
function inTx<T>(ctx: Ctx, fn: (tx: Database) => Promise<T>): Promise<T> {
  return ctx.db.transaction(async (raw) => {
    const tx = raw as unknown as Database;
    // The recovery lock FIRST, before any row is updated: materializeClaims
    // takes the same (re-entrant) key, so every decision path locks in ONE
    // order and two batches can never deadlock (row CAS ↔ advisory lock).
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${'recovery:' + ctx.session.restaurantId}))`);
    return fn(tx);
  });
}

/** The agorot of the claim this decision actually holds now (0 = none). */
async function committedClaimAgorot(tx: Database, restaurantId: string, discrepancyId: string): Promise<number> {
  const [c] = await tx
    .select({ amount: recoveryClaims.amountAgorot })
    .from(recoveryClaims)
    .where(
      and(
        eq(recoveryClaims.restaurantId, restaurantId),
        eq(recoveryClaims.discrepancyId, discrepancyId),
        eq(recoveryClaims.status, 'claimed'),
      ),
    )
    .limit(1);
  return c ? Number(c.amount) : 0;
}

/** A side effect that must never roll the decision back (G-05: effects run in savepoints). */
async function inSavepoint(tx: Database, what: string, fn: (sp: Database) => Promise<void>): Promise<void> {
  try {
    await tx.transaction(async (raw) => fn(raw as unknown as Database));
  } catch (err) {
    console.error(`[approvals] ${what} failed (decision kept)`, err);
  }
}

/**
 * Load the rows to decide, in this tenant, and check the caller may act on
 * each (`ensureCanAct` rules). Any id that is not this tenant's → NOT_FOUND
 * (a batch with one foreign id changes nothing).
 */
async function loadDecisionRows(tx: Database, ctx: Ctx, ids: readonly string[], decision: Decision): Promise<Map<string, DecisionRow>> {
  const rid = ctx.session.restaurantId;
  const found = await tx
    .select({
      id: discrepancies.id,
      type: discrepancies.type,
      severity: discrepancies.severity,
      status: discrepancies.resolutionStatus,
      requiresRole: discrepancies.requiresRole,
      ruleId: discrepancies.ruleId,
      note: discrepancies.resolutionNote,
      deltaAmount: discrepancies.deltaAmount,
      invoiceId: matchRuns.invoiceId,
      invoiceNumber: invoices.invoiceNumber,
      supplierName: suppliers.name,
    })
    .from(discrepancies)
    .innerJoin(matchRuns, and(eq(matchRuns.id, discrepancies.matchRunId), eq(matchRuns.restaurantId, rid)))
    .leftJoin(invoices, and(eq(invoices.id, matchRuns.invoiceId), eq(invoices.restaurantId, rid)))
    .leftJoin(suppliers, and(eq(suppliers.id, invoices.supplierId), eq(suppliers.restaurantId, rid)))
    .where(and(eq(discrepancies.restaurantId, rid), inArray(discrepancies.id, [...ids])));
  if (found.length !== new Set(ids).size) throw new TRPCError({ code: 'NOT_FOUND', message: 'discrepancy not found' });
  // In the order the ids came in: the database gives them in any order, and a refusal names its rows in this one.
  const byId = new Map(found.map((r) => [r.id, r]));
  const rows = [...new Set(ids)].map((id) => byId.get(id)!);
  const tctx = { ...ctx, db: tx };
  for (const r of rows) await assertCanAct(tctx, r, decision);
  const { amounts } = await claimsByRow(tx, rid, rows);
  return new Map(
    rows.map((r) => {
      const a = amounts.get(r.id);
      return [r.id, { ...r, claimAgorot: a && isClaimableRow(r) ? Math.round(a.amount * 100) : 0 }];
    }),
  );
}

const AUDIT_ACTION: Record<Decision, string> = {
  accepted: 'discrepancy.approved',
  rejected: 'discrepancy.rejected',
  escalated: 'discrepancy.escalated',
};

/**
 * THE decision (deep-fix classes 6 + 7). One call site to swap for G-05's
 * `transition(tx, discrepancyMachine, …)` (from open|escalated, expectedStatus):
 *  1. stale `expectedStatus` or a moved claimable ₪ → CONFLICT, nothing written;
 *  2. the wave-1 CAS update (`checkedRow`) — a concurrent decision → CONFLICT;
 *  3. the audit row records the decision and the ₪ the decider saw
 *     (`after.decision`, `after.amountAgorot` — G-03's column takes it later);
 *  4. the claim, in this transaction, under the decider's name (W2-10a). An
 *     accepted DUPLICATE_INVOICE is held from payment AND claimed (incl. VAT);
 *  5. the activity row (metadata v2, no baked ₪ string), in a savepoint.
 * TODO(G-05): emit('discrepancy.<decision>') once the events kernel is on this base.
 */
async function decide(
  tx: Database,
  ctx: Ctx,
  row: DecisionRow,
  opts: {
    decision: Decision;
    note?: string | null;
    reason?: string | null;
    reasonCode?: string | null;
    expectedStatus?: string;
    seenClaimAgorot?: number;
    channel: 'desk' | 'quick' | 'bulk';
    clientMutationId?: string;
    /** Round 20: the caller already refused page questions for this row (a batch's one check). */
    pageChecked?: boolean;
  },
): Promise<{ updated: typeof discrepancies.$inferSelect; auditId: string; committedAgorot: number }> {
  const rid = ctx.session.restaurantId;
  const tctx = { ...ctx, db: tx };
  if (opts.expectedStatus && row.status !== opts.expectedStatus) throw await decidedConflict(tctx, row.id);
  // G-09: never decide (approve / reject — desk, quick or bulk) a finding on an invoice
  // whose page still waits for a person in the inbox; escalating it is fine.
  if (opts.decision !== 'escalated' && !opts.pageChecked) await refuseWhilePageQuestion(tx, rid, row.id);
  // G-09 (round 14 nit): the DB clock — the same clock that stamps a "checked together"
  // answer (clock_timestamp), so "decided after the answer" never depends on two clocks.
  const now = sql`clock_timestamp()`;
  const set =
    opts.decision === 'escalated'
      ? { resolutionStatus: 'escalated' as const, requiresRole: 'owner' as const, resolutionNote: opts.note ?? null }
      : {
          resolutionStatus: opts.decision,
          resolvedBy: ctx.session.userId,
          resolvedAt: now,
          resolutionNote: opts.decision === 'accepted' ? (opts.note ?? null) : (opts.reason ?? null),
        };
  const [updated] = await tx
    .update(discrepancies)
    .set(set)
    .where(checkedRow(rid, row.id, { status: row.status, requiresRole: row.requiresRole }))
    .returning();
  if (!updated) throw await decidedConflict(tctx, row.id);

  // The claim first (W2-10a), then read back what it COMMITTED: the gates, the
  // audit, the activity and the response all use this one figure, never the
  // queue's preview (which can differ on a paid / pending-link invoice or when
  // the invoice cap binds in decision order). A throw rolls everything back.
  // An accepted duplicate is BOTH held from payment (pay run, "duplicateHeld"
  // wording) AND claimed (incl. VAT) — the letters and syncClaims count it too.
  const heldDuplicate = opts.decision === 'accepted' && row.type === 'DUPLICATE_INVOICE';
  if (opts.decision !== 'escalated') {
    await materializeClaims(tx, { restaurantId: rid, discrepancyIds: [row.id], actorId: ctx.session.userId });
  }
  const committedAgorot = opts.decision === 'accepted' ? await committedClaimAgorot(tx, rid, row.id) : 0;
  if (opts.decision === 'accepted' && opts.seenClaimAgorot !== undefined && opts.seenClaimAgorot !== committedAgorot) {
    throw new TRPCError({
      code: 'CONFLICT',
      message: AMOUNT_CHANGED_PREFIX + JSON.stringify({ seenAgorot: opts.seenClaimAgorot, nowAgorot: committedAgorot }),
    });
  }
  // Approve: the ₪ now claimed. Waive / escalate: the ₪ the decider saw on the row.
  const amountAgorot = opts.decision === 'accepted' ? committedAgorot : row.claimAgorot;

  const before = { status: row.status, requiresRole: row.requiresRole, note: row.note };
  const common = {
    decision: opts.decision,
    amountAgorot,
    channel: opts.channel,
    ...(opts.clientMutationId ? { clientMutationId: opts.clientMutationId } : {}),
  };
  const after =
    opts.decision === 'accepted'
      ? { status: 'accepted', note: opts.note ?? null, role: ctx.session.role, ...common }
      : opts.decision === 'rejected'
        ? { status: 'rejected', reason: opts.reason ?? null, reasonCode: opts.reasonCode ?? null, role: ctx.session.role, ...common }
        : { status: 'escalated', note: opts.note ?? null, fromRole: ctx.session.role, escalatedBy: ctx.session.userId, ...common };
  const [audit] = await tx
    .insert(auditLog)
    .values({
      restaurantId: rid,
      userId: ctx.session.userId,
      action: AUDIT_ACTION[opts.decision],
      entityType: 'discrepancy',
      entityId: row.id,
      before,
      after,
    })
    .returning({ id: auditLog.id });

  const metadata = {
    v: 2,
    decision: opts.decision,
    amountAgorot,
    supplierName: row.supplierName,
    /** |Δ| of the gap itself (may exceed the claimable ₪ after the invoice cap). */
    deltaAgorot: Math.abs(Math.round(Number(row.deltaAmount ?? 0) * 100)),
    invoiceId: row.invoiceId,
    discrepancyType: row.type,
    role: ctx.session.role,
    channel: opts.channel,
    ...(opts.decision === 'rejected' ? { reason: opts.reason ?? null, reasonCode: opts.reasonCode ?? null } : {}),
  };
  if (opts.decision === 'escalated') {
    await logEscalationActivity(tx, ctx, row, metadata);
  } else {
    await inSavepoint(tx, 'activity', async (sp) => {
      await sp.insert(activityEvents).values({
        restaurantId: rid,
        eventType: opts.decision === 'accepted' ? 'discrepancy_approved' : 'discrepancy_rejected',
        title:
          opts.decision === 'accepted'
            ? heldDuplicate
              ? DECISION_COPY.he.duplicateHeld
              : DECISION_COPY.he.approved
            : opts.reasonCode === 'reviewed'
              ? DECISION_COPY.he.reviewed
              : DECISION_COPY.he.rejected,
        // ₪ lives in metadata (amountAgorot); W2-13's feed formats it. The
        // waive reason is the only free text here.
        detail: opts.decision === 'rejected' ? (opts.reason ?? null) : null,
        entityType: 'discrepancy',
        entityId: row.id,
        actorId: ctx.session.userId,
        metadata,
      });
    });
  }
  return { updated, auditId: audit!.id, committedAgorot };
}

/**
 * INTERIM(G-05): = `logDomainEvent(tx, {kind: 'discrepancy.escalated', …})`.
 * The `'event'` activity kind ships with G-03; until it is deployed no row is
 * written (the audit row is the trail). Never rolls the decision back.
 */
async function logEscalationActivity(
  tx: Database,
  ctx: Ctx,
  row: DecisionRow,
  metadata: Record<string, unknown>,
): Promise<void> {
  const res = await tx.execute(sql`
    SELECT 1 AS ok FROM pg_enum e JOIN pg_type t ON t.oid = e.enumtypid
    WHERE t.typname = 'activity_event_type' AND e.enumlabel = 'event'`);
  const list = Array.isArray(res) ? res : ((res as { rows?: unknown[] }).rows ?? []);
  if (list.length === 0) return;
  await inSavepoint(tx, 'escalation activity', async (sp) => {
    await sp.insert(activityEvents).values({
      restaurantId: ctx.session.restaurantId,
      eventType: 'event' as never,
      title: DECISION_COPY.he.escalated,
      detail: null,
      entityType: 'discrepancy',
      entityId: row.id,
      actorId: ctx.session.userId,
      metadata: { ...metadata, kind: 'discrepancy.escalated' },
    });
  });
}

/** Public app base URL for deep links (no trailing slash). */
function appBaseUrl(): string {
  return stripTrailingSlashes(process.env.APP_BASE_URL ?? process.env.APP_URL ?? process.env.AUTH_URL ?? 'https://app.restomatch.co.il');
}

/** The branch-aware deep link every approvals notification carries (ia-nav-09). */
export function approvalsGoLink(restaurantId: string, invoiceId: string | null, base = appBaseUrl()): string {
  const to = invoiceId ? `/dashboard/approvals?invoice=${invoiceId}` : '/dashboard/approvals';
  return `${base}/dashboard/go?r=${encodeURIComponent(restaurantId)}&to=${encodeURIComponent(to)}`;
}

/** Thrown (INTERNAL) when the owner connection is missing: an escalation must never reach nobody. */
export const ESCALATION_NO_READER = 'approvals.escalationNoReader';

/**
 * The connection that may read the owners' addresses. Never the tenant
 * connection: there `users` is self-only, so it would find only the decider
 * (who is skipped) and the escalation would silently reach nobody.
 */
function escalationReader(ctx: Ctx): Database {
  if (!ctx.adminDb) throw new TRPCError({ code: 'INTERNAL_SERVER_ERROR', message: ESCALATION_NO_READER });
  return ctx.adminDb;
}

/**
 * One outbox row per owner, to a concrete address (never a `role:` target),
 * with the ₪ and the supplier. The dispatcher applies the quiet hours; nothing
 * is sent in-process. INTERIM(G-06): swap the loop for
 * `notify(tx, { audience: { roles: ['owner'] }, event: 'discrepancy.escalated', … })`.
 * TODO(W2-13): the copy moves to an `escalatedToOwnerEmail` template.
 */
async function notifyOwnersOfEscalation(
  tx: Database,
  ctx: Ctx,
  row: DecisionRow,
  note: string | null,
  auditId: string,
): Promise<void> {
  const adminDb = escalationReader(ctx);
  await inSavepoint(tx, 'escalation notification', async (sp) => {
    // The owners' addresses live in `users`, which the tenant (RLS) connection
    // reads self-only — a manager would find no owner at all. Read them on the
    // owner connection (as dsr.ts does), filtered to THIS session's restaurant
    // only; the outbox insert itself stays on the tenant transaction.
    // INTERIM(G-06): notify() resolves the audience.
    const owners = await recipientsForRestaurant(adminDb, ctx.session.restaurantId, ['owner']);
    const link = approvalsGoLink(ctx.session.restaurantId, row.invoiceId);
    const supplier = row.supplierName ?? 'ספק';
    const amount = row.claimAgorot > 0 ? formatIlsAgorot(row.claimAgorot, { maximumFractionDigits: 2 }) : null;
    const subject = `${DECISION_COPY.he.escalated}: פער ${supplier}${amount ? ` · ${amount}` : ''}`;
    const body = [
      `${DECISION_COPY.he.escalated} — ${supplier}${row.invoiceNumber ? ` · ${row.invoiceNumber}` : ''}`,
      amount ? `סכום לבקשת זיכוי: ${amount}` : 'פער לבדיקה (ללא ₪)',
      note ? `הערה: ${note}` : null,
      `לפתיחת הפער: ${link}`,
    ]
      .filter(Boolean)
      .join('\n');
    for (const o of owners) {
      if (o.userId === ctx.session.userId) continue;
      await enqueueNotification(sp, {
        restaurantId: ctx.session.restaurantId,
        channel: 'email',
        target: o.email,
        subject,
        body,
        payload: { kind: 'discrepancy.escalated', discrepancyId: row.id, invoiceId: row.invoiceId, amountAgorot: row.claimAgorot, supplierName: row.supplierName, link },
        relatedEntityType: 'discrepancy',
        relatedEntityId: row.id,
        dedupeKey: `approvals.escalated:${auditId}:${o.userId}`,
      });
    }
  });
}

/**
 * INTERIM(G-05): = the idempotency-keys replay. A `decideMany` already applied
 * under this `clientMutationId` (by this user) returns its result again.
 */
async function replayOf(ctx: Ctx, clientMutationId: string) {
  const rows = await ctx.db
    .select({ entityId: auditLog.entityId, after: auditLog.after })
    .from(auditLog)
    .where(
      and(
        eq(auditLog.restaurantId, ctx.session.restaurantId),
        eq(auditLog.userId, ctx.session.userId),
        eq(auditLog.entityType, 'discrepancy'),
        inArray(auditLog.action, ['discrepancy.approved', 'discrepancy.rejected']),
        sql`${auditLog.after}->>'clientMutationId' = ${clientMutationId}`,
      ),
    );
  if (rows.length === 0) return null;
  const decided = rows.map((r) => ({
    discrepancyId: String(r.entityId),
    amountAgorot: Number((r.after as { amountAgorot?: number } | null)?.amountAgorot ?? 0),
  }));
  return { decided, totalAgorot: decided.reduce((n, d) => n + d.amountAgorot, 0), replayed: true as boolean };
}

/** Undo one decision (see `reopen`); runs inside the caller's transaction. */
async function reopenOne(tx: Database, ctx: Ctx, discrepancyId: string) {
  const rid = ctx.session.restaurantId;
  const [row] = await tx
    .select({
      id: discrepancies.id,
      type: discrepancies.type,
      ruleId: discrepancies.ruleId,
      requiresRole: discrepancies.requiresRole,
      resolutionStatus: discrepancies.resolutionStatus,
    })
    .from(discrepancies)
    .where(and(eq(discrepancies.id, discrepancyId), eq(discrepancies.restaurantId, rid)))
    .limit(1);
  if (!row) throw new TRPCError({ code: 'NOT_FOUND', message: 'discrepancy not found' });

  const since = new Date(Date.now() - REOPEN_WINDOW_MS);
  const [last] = await tx
    .select({ id: auditLog.id, action: auditLog.action, userId: auditLog.userId, before: auditLog.before, at: auditLog.at })
    .from(auditLog)
    .where(and(eq(auditLog.restaurantId, rid), eq(auditLog.entityType, 'discrepancy'), eq(auditLog.entityId, discrepancyId)))
    .orderBy(desc(auditLog.at), desc(auditLog.id))
    .limit(1);
  const decided = last ? DECIDED_BY_ACTION[last.action] : undefined;
  if (!last || !decided || decided !== row.resolutionStatus) {
    throw new TRPCError({ code: 'CONFLICT', message: 'nothing to undo' });
  }
  if (last.userId !== ctx.session.userId) {
    throw new TRPCError({ code: 'FORBIDDEN', message: 'only the person who decided can undo it' });
  }
  if (last.at < since) {
    throw new TRPCError({ code: 'PRECONDITION_FAILED', message: 'the undo window has passed' });
  }
  const prior = (last.before ?? {}) as { status?: string; requiresRole?: UserRole | null; note?: string | null };
  const priorStatus = prior.status === 'escalated' ? 'escalated' : 'open';
  // Who takes a decision back could still give it now: the role may have changed since.
  const priorRole = prior.requiresRole !== undefined ? prior.requiresRole : row.requiresRole;
  if (!canDecideGap(ctx.session.role, { type: row.type, ruleId: row.ruleId, requiredRole: priorRole, status: priorStatus })) {
    throw new TRPCError({ code: 'FORBIDDEN', message: `role ${ctx.session.role} cannot act on this discrepancy` });
  }
  const [updated] = await tx
    .update(discrepancies)
    .set({
      resolutionStatus: priorStatus,
      // Escalation re-routed the row to the owner; undo restores the routing.
      ...(prior.requiresRole !== undefined ? { requiresRole: prior.requiresRole } : {}),
      resolvedBy: null,
      resolvedAt: null,
      resolutionNote: prior.note ?? null,
    })
    .where(
      and(
        eq(discrepancies.id, discrepancyId),
        eq(discrepancies.restaurantId, rid),
        eq(discrepancies.resolutionStatus, decided as (typeof OPEN_STATUSES)[number] | 'accepted' | 'rejected'),
      ),
    )
    .returning();
  if (!updated) throw new TRPCError({ code: 'CONFLICT', message: 'nothing to undo' });

  await tx.insert(auditLog).values({
    restaurantId: rid,
    userId: ctx.session.userId,
    action: 'discrepancy.reopened',
    entityType: 'discrepancy',
    entityId: discrepancyId,
    before: { status: decided, undoes: last.id },
    after: { status: priorStatus, requiresRole: updated.requiresRole, role: ctx.session.role },
  });
  // The decision's claim goes with it: materializeClaims writes the untouched
  // claim off in this step (W2-10's one-claim-per-finding model); a re-accept
  // brings the same claim back, never a duplicate.
  await materializeClaims(tx, { restaurantId: rid, discrepancyIds: [discrepancyId], actorId: ctx.session.userId });
  if (decided === 'escalated') {
    // The owners were told about a hand-off that no longer exists: cancel the
    // still-queued e-mails of THAT escalation (outbox.ts untouched).
    await tx.execute(sql`
      UPDATE notifications_outbox SET status = 'cancelled'
      WHERE restaurant_id = ${rid} AND status = 'queued'
        AND dedupe_key LIKE ${`approvals.escalated:${last.id}:%`}
    `);
  }
  // Withdraw the decision's own feed row (written moments ago by this user).
  await tx.execute(sql`
    DELETE FROM activity_events
    WHERE restaurant_id = ${rid}
      AND entity_type = 'discrepancy' AND entity_id = ${discrepancyId}
      AND actor_id = ${ctx.session.userId}
      AND event_type IN ('discrepancy_approved', 'discrepancy_rejected')
      AND created_at >= ${since.toISOString()}::timestamptz
  `);
  return updated;
}

/**
 * The row, in this tenant, still waiting for a decision AND still in exactly
 * the state the role check saw: same status, same routing. A concurrent
 * escalation (or any decision) between the check and the write makes the
 * UPDATE match nothing, so the caller gets CONFLICT instead of overriding it.
 */
function checkedRow(
  restaurantId: string,
  discrepancyId: string,
  before: { status: string; requiresRole: UserRole | null },
) {
  return and(
    eq(discrepancies.id, discrepancyId),
    eq(discrepancies.restaurantId, restaurantId),
    inArray(discrepancies.resolutionStatus, [...OPEN_STATUSES]),
    eq(discrepancies.resolutionStatus, before.status as (typeof OPEN_STATUSES)[number]),
    before.requiresRole === null
      ? isNull(discrepancies.requiresRole)
      : eq(discrepancies.requiresRole, before.requiresRole),
  );
}

type Ctx = { db: Database; adminDb?: Database; session: { restaurantId: string; userId: string; role: UserRole } };

/**
 * The CONFLICT for a decision that lost the race (or came from a stale card):
 * the row exists but is no longer open. Names the decider from the latest
 * audit row; the user's name only when the tenant connection can read it.
 */
async function decidedConflict(ctx: Ctx, discrepancyId: string): Promise<TRPCError> {
  const [d] = await ctx.db
    .select({ status: discrepancies.resolutionStatus, resolvedAt: discrepancies.resolvedAt })
    .from(discrepancies)
    .where(and(eq(discrepancies.id, discrepancyId), eq(discrepancies.restaurantId, ctx.session.restaurantId)))
    .limit(1);
  if (!d) return new TRPCError({ code: 'NOT_FOUND', message: 'discrepancy not found' });
  const [a] = await ctx.db
    .select({ userId: auditLog.userId, after: auditLog.after, at: auditLog.at, name: users.name })
    .from(auditLog)
    .leftJoin(users, eq(users.id, auditLog.userId))
    .where(
      and(
        eq(auditLog.restaurantId, ctx.session.restaurantId),
        eq(auditLog.entityType, 'discrepancy'),
        eq(auditLog.entityId, discrepancyId),
      ),
    )
    .orderBy(desc(auditLog.at), desc(auditLog.id))
    .limit(1);
  const after = (a?.after ?? {}) as { role?: string; fromRole?: string };
  const payload: DecidedConflict = {
    status: d.status,
    role: after.role ?? after.fromRole ?? null,
    name: a?.name ?? null,
    at: (a?.at ?? d.resolvedAt)?.toISOString() ?? null,
    self: a?.userId === ctx.session.userId,
  };
  return new TRPCError({ code: 'CONFLICT', message: DECIDED_CONFLICT_PREFIX + JSON.stringify(payload) });
}

/**
 * The claimable ₪ of each given queue row, by the lib/claims rule (the same
 * per-invoice cap as the credit letters and the pay run), over the invoices'
 * leaks from charts computeInvoicesLeak. Rows without an invoice have nothing
 * to claim yet.
 */
async function claimsByRow(
  db: import('@restomatch/db').Database,
  restaurantId: string,
  rows: ReadonlyArray<{ id: string; invoiceId: string | null }>,
): Promise<{ amounts: Map<string, { amount: number; basis: VatBasis }>; claimed: Set<string> }> {
  const out = new Map<string, { amount: number; basis: VatBasis }>();
  const claimed = new Set<string>();
  const invoiceIds = [...new Set(rows.map((r) => r.invoiceId).filter((v): v is string => !!v))];
  if (invoiceIds.length === 0) return { amounts: out, claimed };
  // G-14 Q3: the invoices' leaks from the charts batch (the same lines, cap, pending-link
  // rule and `tolerated` flag as the tile, the letters and the pay run) — so a tolerance row
  // the engine auto-approved (owner M7: waived) never takes cap from the open rows.
  const byInvoice = await invoicesLeakOf(db, restaurantId, invoiceIds);
  const wanted = new Set(rows.map((r) => r.id));
  for (const inv of byInvoice.values()) {
    for (const l of inv.lines) if (l.ledger?.liveClaim && wanted.has(l.discrepancyId)) claimed.add(l.discrepancyId);
    for (const c of claimableLines(inv)) {
      // "To decide" is the undecided ₪ only — a row holding a live claim is already claimed (G-14 Q3).
      if (c.undecided && wanted.has(c.line.discrepancyId)) out.set(c.line.discrepancyId, { amount: c.amount, basis: c.basis });
    }
  }
  return { amounts: out, claimed };
}

/**
 * Role check for a decision. No required role → owner/manager (not a
 * bookkeeper, whose authority is limited to bookkeeper-routed items). A row a
 * colleague escalated away from my role is "already decided" (CONFLICT).
 */
async function assertCanAct(
  ctx: Ctx,
  row: { id: string; type: string; status: string; requiresRole: UserRole | null; ruleId: string | null },
  decision: Decision,
): Promise<void> {
  // A release always says why, so the manager's exception covers a waive (or passing it on), never a bare approval.
  if (decision !== 'accepted' && canDecideGap(ctx.session.role, { ...row, requiredRole: row.requiresRole })) return;
  if (!row.requiresRole) {
    if (canActOn(ctx.session.role, null)) return;
    throw new TRPCError({
      code: 'FORBIDDEN',
      message: `role ${ctx.session.role} cannot act on an unrouted discrepancy`,
    });
  }
  if (!canActOn(ctx.session.role, row.requiresRole)) {
    if (row.status === 'escalated') throw await decidedConflict(ctx, row.id);
    throw new TRPCError({
      code: 'FORBIDDEN',
      message: `role ${ctx.session.role} cannot act on discrepancy requiring ${row.requiresRole}`,
    });
  }
}

// keep import stable
void authedProcedure;

/**
 * The body of `approvals.queueSummary`, exported so the chain matrix (W3-01)
 * reads each branch's "₪ awaiting" from the very same rows and the same claims
 * rule as the approvals tile. MUST run inside that restaurant's own RLS
 * transaction (`memberProcedure` / chain `inBranch`); `role` is the caller's
 * role in THAT restaurant.
 */
export async function computeQueueSummary(
  db: import('@restomatch/db').Database,
  rid: string,
  role: UserRole,
  input?: QueueFilterInput,
) {
  // ONE definition (G-12a, W2-04): the same rows and ₪ as home, the nav badge, the
  // digest e-mail and the chain matrix. This only maps `awaitingDecision` to its shape.
  const session = { restaurantId: rid, role };
  const filters = {
    types: input?.types,
    severities: input?.severities,
    supplierIds: input?.supplierIds,
    invoiceIds: input?.invoiceIds,
  };
  const showOthers = DECIDER_ROLES.includes(role);
  const [mine, all] = await Promise.all([
    awaitingDecision(db, { session }, { scope: 'mine', filters }),
    showOthers ? awaitingDecision(db, { session }, { scope: 'all', filters }) : null,
  ]);
  const claimableIls = mine.ils?.excl ?? 0;
  // G-09 (round 7): the viewer's open rows held by an open page question (decide in the inbox first).
  const visible = expandVisibleRoles(role);
  // round 20 (E): JIT off for this count (a savepoint), as the pay-run reads.
  // The same one-row read carries the lines a supplier asked to check together (claimPortal): no extra trip.
  const [held] = (await withJitOff(db, (tx) => tx.execute(sql`
    select count(*)::int as n, (${supplierChecksSql(rid)}) as supplier_checks
      from ${discrepancies} d
      join ${matchRuns} mr on mr.id = d.match_run_id and mr.restaurant_id = d.restaurant_id
     where d.restaurant_id = ${rid}
       and d.resolution_status in (${sql.join(OPEN_STATUSES.map((st) => sql`${st}`), sql`, `)})
       and (d.requires_role in (${sql.join(visible.map((r) => sql`${r}`), sql`, `)})${role === 'manager' ? sql` or ${managerArrivalSql(sql`d`)}` : sql``})
       and ${openPageQuestionSql(rid, sql`mr.invoice_id`)}`))) as unknown as Array<{ n: number; supplier_checks: unknown }>;
  // Others lane: the routings I do not decide (incl. unrouted), before-VAT ₪
  // like the tile. What I decide goes by the stored routing, so mine ∪ others = all; a lane is
  // named by whose it is (`invoices/holders.ts`), so two routings of one holder are one lane.
  const holders = await heldRolesOf(db, rid);
  const laneOf = new Map<AwaitingRouting, { count: number; agorot: number }>();
  for (const l of all?.byRole ?? []) {
    // What the viewer decides is theirs, also an arrival under the limit that the engine gave the owner (it asks no ₪ back).
    const count = l.role === 'unrouted' ? l.count : l.count - l.actCount;
    if (count === 0) continue;
    const name = waitingOnOf(l.role, holders);
    const e = laneOf.get(name) ?? { count: 0, agorot: 0 };
    laneOf.set(name, { count: e.count + count, agorot: e.agorot + Math.round((l.ils?.excl ?? 0) * 100) });
  }
  const lanes = [...laneOf].map(([name, l]) => ({ role: name, ...l }));
  return {
    count: mine.count,
    blockers: mine.blockers,
    oldestAt: mine.oldestAt,
    claimableIls,
    duplicateIls: mine.ils?.incl ?? 0,
    vatIls: mine.ils?.vat ?? 0,
    toDecide: { count: mine.toDecide.count, amountIls: claimableIls },
    toReview: { count: mine.reviewOnly.count },
    pageHeld: { count: Number(held?.n ?? 0) },
    /** Lines a supplier answered "נבדוק יחד" on and nobody here has moved since, with the latest words. */
    supplierChecks: parseSupplierChecks(held?.supplier_checks),
    others: {
      count: lanes.reduce((n, l) => n + l.count, 0),
      amountIls: lanes.reduce((n, l) => n + l.agorot, 0) / 100,
      byRole: lanes.map((l) => ({ role: l.role as string, count: l.count, amountIls: l.agorot / 100 })),
    },
    /** INV-00: every open row by whose it is, ₪ in integer agorot by VAT basis. */
    byRouting: byRoutingOf(all?.byRole ?? [], role, holders),
    /** INV-00: the invoices with an open gap under these filters, and Σ their totals incl. VAT. */
    invoices: (showOthers ? await openInvoicesOf(db, rid, filters) : { count: 0, totalInclVatAgorot: 0 }) as OpenInvoicesSummary,
    /** INV-00: the restaurant's IANA zone: the calendar the desk's waits and "today" are counted on. */
    timeZone: await areaTimeZoneOf(db, rid),
  };
}
