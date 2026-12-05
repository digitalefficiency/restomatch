/**
 * G-15b: the pay-approval gate W2-03's `approve_for_payment` calls.
 *
 * The rule itself is the pure `evaluatePayApproval` (approvals/engine.ts,
 * immutable). This module only gathers its inputs for ONE invoice, scoped to
 * the caller's restaurant:
 *   • the invoice total incl. VAT (owner 11.11, Q2);
 *   • the supplier's PRIOR invoices that were PAID, excluding duplicate copies
 *     (owner 11.11, Q4: "only previously paid invoices, no duplicates");
 *   • the restaurant's thresholds from settings.approvalThresholds (read-only
 *     via resolvePayApprovalThresholds; default ₪5,000 and above / first invoice).
 *
 * `assertCanApproveForPayment` throws FORBIDDEN `payment.ownerApprovalRequired`
 * (params: reasons, amount, threshold) when the rule says owner-only and the
 * caller is not the owner. It never writes.
 */
import {
  and,
  desc,
  eq,
  goodsReceipts,
  invoiceLines,
  invoices,
  matchRuns,
  ne,
  purchaseOrders,
  restaurants,
  sql,
  suppliers,
  type Database,
  type UserRole,
} from '@restomatch/db';
import { TRPCError } from '@trpc/server';
import { appError } from '../errors';
import { firstVatRate } from '../match/buildMatchInput';
import { scanOwnerReceipt } from '../receiving/matchTriggers';
import { evaluatePayApproval, resolvePayApprovalThresholds, type PayApprovalDecision } from './engine';

export interface PayApprovalInputs {
  /**
   * The amount the rule compares (₪ incl. VAT): the HIGHEST known of the header total, the
   * document total the OCR read (`ocr_payload.raw.reconciled.totals.total`, which no header edit
   * rewrites) and Σ lines incl. VAT. A non-owner can't lower it by editing the header alone.
   * 0 when nothing is known; then `amountKnown` is false and the rule fails closed (owner).
   * Also the HIGHEST figure the audit trail shows before any non-owner edit (a non-owner edit
   * never lowers it). Unknown (owner) when there is no OCR document total and a non-owner changed
   * the figures, or when a non-owner did something whose earlier figure can't be rebuilt: a
   * retake, a re-OCR request, a line lowered or removed (reviews 2–3 of #380).
   */
  totalInclVat: number;
  amountKnown: boolean;
  supplierPriorInvoices: number;
  thresholds: ReturnType<typeof resolvePayApprovalThresholds>;
}

/**
 * Count the supplier's earlier PAID invoices at this restaurant, never the
 * invoice itself, and never a live duplicate copy (a DUPLICATE_INVOICE finding
 * that was not rejected as "not a duplicate").
 */
async function priorPaidInvoices(
  db: Database,
  restaurantId: string,
  supplierId: string,
  invoiceId: string,
): Promise<number> {
  const [row] = (await db
    .select({ n: sql<number>`count(*)::int` })
    .from(invoices)
    .where(
      and(
        eq(invoices.restaurantId, restaurantId),
        eq(invoices.supplierId, supplierId),
        eq(invoices.status, 'paid'),
        ne(invoices.id, invoiceId),
        sql`NOT EXISTS (
          SELECT 1 FROM discrepancies d
          JOIN match_runs mr ON mr.id = d.match_run_id AND mr.restaurant_id = ${restaurantId}
          WHERE mr.invoice_id = ${invoices.id}
            AND d.restaurant_id = ${restaurantId}
            AND d.type = 'DUPLICATE_INVOICE'
            AND d.resolution_status <> 'rejected'
        )`,
      ),
    )) as [{ n: number }];
  return row?.n ?? 0;
}

/** The actions that change (or replace) an invoice's figures. */
export const FIGURE_ACTIONS = [
  'receiving.invoice_header_updated',
  'receiving.invoice_retaken',
  'receiving.invoice_line_added',
  'receiving.invoice_line_updated',
  'receiving.invoice_line_deleted',
  'invoice.reocr_requested',
] as const;
/** A non-owner doing one of these leaves no earlier figure to compare against ⇒ owner only. */
const UNREBUILDABLE = new Set<string>(['receiving.invoice_retaken', 'invoice.reocr_requested', 'receiving.invoice_line_deleted']);

export interface PayApprovalAuditFacts {
  /** Anyone but an owner of this restaurant changed the figures (a deleted user counts as non-owner). */
  editedByNonOwner: boolean;
  /** A non-owner retook / re-read the invoice, lowered a line or removed one. */
  untrusted: boolean;
  /** The highest total incl. VAT the trail shows: every value a non-owner edit saw or wrote, and owners' written values. */
  highWater: number | null;
}
const NO_FACTS: PayApprovalAuditFacts = { editedByNonOwner: false, untrusted: false, highWater: null };

const finite = (v: unknown): number | null => {
  const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() !== '' ? Number(v) : NaN;
  return Number.isFinite(n) ? n : null;
};
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' ? (v as Record<string, unknown>) : {});

/**
 * The figure-changing audit facts of a BATCH of invoices: one audit_log read driven by the
 * restaurant (restaurant_at_idx) and one owners read, instead of a scan per invoice (review 3).
 */
export async function loadPayApprovalAuditFacts(
  db: Database,
  restaurantId: string,
  invoiceIds: readonly string[],
): Promise<Map<string, PayApprovalAuditFacts>> {
  const out = new Map<string, PayApprovalAuditFacts>();
  const ids = [...new Set(invoiceIds)];
  if (!ids.length) return out;
  const key = sql`coalesce(a.before ->> 'invoiceId', a.after ->> 'invoiceId', a.entity_id::text)`;
  const res = await db.execute(sql`
    SELECT ${key} AS invoice_id, a.action, a.user_id, a.before, a.after
    FROM audit_log a
    WHERE a.restaurant_id = ${restaurantId}
      AND a.action IN (${sql.join(FIGURE_ACTIONS.map((x) => sql`${x}`), sql`, `)})
      AND ${key} IN (${sql.join(ids.map((x) => sql`${x}`), sql`, `)})
  `);
  const owners = await db.execute(
    sql`SELECT user_id FROM memberships WHERE restaurant_id = ${restaurantId} AND role = 'owner'`,
  );
  const rows = (r: unknown) => (Array.isArray(r) ? r : ((r as { rows?: unknown[] }).rows ?? [])) as Array<Record<string, unknown>>;
  const ownerIds = new Set(rows(owners).map((r) => String(r.user_id)));
  for (const r of rows(res)) {
    const id = String(r.invoice_id);
    const f = out.get(id) ?? { ...NO_FACTS };
    const action = String(r.action);
    const before = obj(r.before);
    const after = obj(r.after);
    const nonOwner = r.user_id == null || !ownerIds.has(String(r.user_id));
    // The totals each kind records: the header's own field, or the line edit's `totals`.
    const tb = finite(before.totalInclVat) ?? finite(obj(before.totals).totalInclVat);
    const ta = finite(after.totalInclVat) ?? finite(obj(after.totals).totalInclVat);
    const seen = nonOwner ? [tb, ta] : [ta];
    for (const v of seen) if (v != null) f.highWater = f.highWater == null ? v : Math.max(f.highWater, v);
    if (nonOwner) {
      f.editedByNonOwner = true;
      if (UNREBUILDABLE.has(action)) f.untrusted = true;
      if (action === 'receiving.invoice_line_updated') {
        for (const k of ['lineTotal', 'qtyBilled', 'unitPriceBilled']) {
          const b = finite(before[k]);
          const a = finite(after[k]);
          if (b != null && a != null && a < b) f.untrusted = true;
        }
      }
    }
    out.set(id, f);
  }
  return out;
}

/** Σ lines incl. VAT exactly as our own header would compute it (receiving recomputeInvoiceTotals). */
async function linesTotalInclVat(
  db: Database,
  restaurantId: string,
  inv: { id: string; supplierId: string | null; ocrPayload: unknown; source: string | null },
): Promise<number | null> {
  const [l] = (await db
    .select({ excl: sql<string | null>`sum(${invoiceLines.lineTotal})::text`, n: sql<number>`count(*)::int` })
    .from(invoiceLines)
    .where(eq(invoiceLines.invoiceId, inv.id))) as [{ excl: string | null; n: number }];
  if (!l || l.n === 0 || l.excl == null) return null;
  // The PO the way invoiceOrderRef resolves it: the latest run's, else the scan's receipt's.
  const [run] = await db
    .select({ poId: matchRuns.poId, grId: matchRuns.grId })
    .from(matchRuns)
    .where(and(eq(matchRuns.invoiceId, inv.id), eq(matchRuns.restaurantId, restaurantId)))
    .orderBy(desc(matchRuns.runAt))
    .limit(1);
  let poId = run?.poId ?? null;
  const grId = scanOwnerReceipt(inv.ocrPayload, inv.source) ?? run?.grId ?? null;
  if (!poId && grId) {
    const [gr] = await db
      .select({ poId: goodsReceipts.poId })
      .from(goodsReceipts)
      .where(and(eq(goodsReceipts.id, grId), eq(goodsReceipts.restaurantId, restaurantId)))
      .limit(1);
    poId = gr?.poId ?? null;
  }
  const [po] = poId
    ? await db
        .select({ vatRate: purchaseOrders.vatRate })
        .from(purchaseOrders)
        .where(and(eq(purchaseOrders.id, poId), eq(purchaseOrders.restaurantId, restaurantId)))
        .limit(1)
    : [];
  const [sup] = inv.supplierId
    ? await db
        .select({ vatRate: suppliers.vatRate })
        .from(suppliers)
        .where(and(eq(suppliers.id, inv.supplierId), eq(suppliers.restaurantId, restaurantId)))
        .limit(1)
    : [];
  const [rest] = await db.select({ vatRate: restaurants.vatRate }).from(restaurants).where(eq(restaurants.id, restaurantId)).limit(1);
  // ONE invoice rate (the engine's rule): PO → supplier → restaurant → default. Never a line's own.
  const rate = firstVatRate(po?.vatRate ?? null, sup?.vatRate ?? null, rest?.vatRate ?? null);
  const exclAgorot = Math.round(Number(l.excl) * 100);
  return (exclAgorot + Math.round(exclAgorot * rate)) / 100;
}

/** Load the rule's inputs for one invoice of the caller's restaurant (null: not found here). */
export async function loadPayApprovalInputs(
  db: Database,
  restaurantId: string,
  invoiceId: string,
  facts?: PayApprovalAuditFacts,
): Promise<PayApprovalInputs | null> {
  const [inv] = await db
    .select({
      id: invoices.id,
      total: invoices.totalInclVat,
      supplierId: invoices.supplierId,
      source: invoices.source,
      ocrPayload: invoices.ocrPayload,
      // The OCR's own read of the document total (numbers only; anything else is unknown).
      ocrTotal: sql<string | null>`CASE WHEN jsonb_typeof(${invoices.ocrPayload}->'raw'->'reconciled'->'totals'->'total') = 'number'
        THEN (${invoices.ocrPayload}->'raw'->'reconciled'->'totals'->>'total') END`,
    })
    .from(invoices)
    .where(and(eq(invoices.id, invoiceId), eq(invoices.restaurantId, restaurantId)))
    .limit(1);
  if (!inv) return null;
  const f = facts ?? (await loadPayApprovalAuditFacts(db, restaurantId, [invoiceId])).get(invoiceId) ?? NO_FACTS;
  const [r] = await db
    .select({ settings: restaurants.settings })
    .from(restaurants)
    .where(eq(restaurants.id, restaurantId))
    .limit(1);
  const thresholds = resolvePayApprovalThresholds(
    (r?.settings?.approvalThresholds ?? null) as Record<string, unknown> | null,
  );
  // An invoice with no supplier yet has no history: it counts as a new supplier.
  const supplierPriorInvoices = inv.supplierId
    ? await priorPaidInvoices(db, restaurantId, inv.supplierId, invoiceId)
    : 0;
  const header = finite(inv.total);
  const ocr = finite(inv.ocrTotal);
  const lines = await linesTotalInclVat(db, restaurantId, { id: inv.id, supplierId: inv.supplierId, ocrPayload: inv.ocrPayload, source: inv.source });
  // Known only from a header or the OCR's document total; Σ lines and the audit high-water mark
  // may RAISE the figure, never be its only basis. Non-owner edits never lower it; with no OCR
  // total they are not trusted at all; a non-owner retake / re-read / lowered or removed line
  // leaves nothing to rebuild ⇒ unknown.
  const amountKnown = (header != null || ocr != null) && !f.untrusted && (ocr != null || !f.editedByNonOwner);
  const known = [header, ocr, lines, f.highWater].filter((n): n is number => n != null);
  return { totalInclVat: amountKnown ? Math.max(...known) : 0, amountKnown, supplierPriorInvoices, thresholds };
}

/** The rule's decision for one invoice (null: invoice not found in this restaurant). */
export async function payApprovalFor(
  db: Database,
  restaurantId: string,
  invoiceId: string,
  facts?: PayApprovalAuditFacts,
): Promise<(PayApprovalDecision & { inputs: PayApprovalInputs }) | null> {
  const inputs = await loadPayApprovalInputs(db, restaurantId, invoiceId, facts);
  if (!inputs) return null;
  return {
    // An unknown amount fails closed: compared as +∞, i.e. "over the amount" → owner only.
    ...evaluatePayApproval(
      {
        totalInclVat: inputs.amountKnown ? inputs.totalInclVat : Number.POSITIVE_INFINITY,
        supplierPriorInvoices: inputs.supplierPriorInvoices,
      },
      inputs.thresholds,
    ),
    inputs,
  };
}

/**
 * Throws unless `role` may approve this invoice for payment. Owner-only when the
 * rule says so. Otherwise the caller's normal role gate (W2-03) applies.
 */
export async function assertCanApproveForPayment(
  db: Database,
  ctx: { restaurantId: string; role: UserRole },
  invoiceId: string,
  /** A batch caller passes the prefetched audit facts (loadPayApprovalAuditFacts) for this invoice. */
  facts?: PayApprovalAuditFacts,
): Promise<PayApprovalDecision> {
  const decision = await payApprovalFor(db, ctx.restaurantId, invoiceId, facts);
  if (!decision) throw new TRPCError({ code: 'NOT_FOUND', message: 'invoice not found' });
  if (decision.requiresOwner && ctx.role !== 'owner') {
    throw appError(
      'FORBIDDEN',
      'payment.ownerApprovalRequired',
      'אישור לתשלום של חשבונית זו שמור לבעלים',
      {
        reasons: decision.reasons.join(','),
        amount: decision.inputs.totalInclVat,
        threshold: decision.inputs.thresholds.payApprovalOverAmount,
      },
    );
  }
  return decision;
}
