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
import { vatRateOf } from '../lib/vat';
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

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/**
 * The figure-changing audit facts of a BATCH of invoices: one audit_log read driven by the
 * restaurant (restaurant_at_idx) and one owners read, instead of a scan per invoice (review 3).
 *
 * MUST run in the caller's transaction, before that transaction reads the invoices' figures:
 * it first takes FOR SHARE on the batch's invoice rows (review 4 — TOCTOU). Every figure writer
 * locks the invoice row (header / line add / delete / retake: FOR NO KEY UPDATE; line update:
 * the joined invoice row; re-OCR: the lifecycle kernel's FOR UPDATE), so an edit in flight either
 * commits before this read — its audit row is seen — or waits for the caller's transaction.
 * Ids match case-insensitively (a z.string().uuid() input may be upper case); the map is keyed
 * by the lower-case id.
 */
export async function loadPayApprovalAuditFacts(
  db: Database,
  restaurantId: string,
  invoiceIds: readonly string[],
): Promise<Map<string, PayApprovalAuditFacts>> {
  const out = new Map<string, PayApprovalAuditFacts>();
  const ids = [...new Set(invoiceIds.map((x) => x.toLowerCase()))].filter((x) => UUID_RE.test(x));
  if (!ids.length) return out;
  await db.execute(sql`
    SELECT i.id FROM invoices i
    WHERE i.restaurant_id = ${restaurantId}
      AND i.id IN (${sql.join(ids.map((x) => sql`${x}::uuid`), sql`, `)})
    ORDER BY i.id
    FOR SHARE OF i
  `);
  const key = sql`lower(coalesce(a.before ->> 'invoiceId', a.after ->> 'invoiceId', a.entity_id::text))`;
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

/** The per-restaurant inputs of the rule — read ONCE per batch (review 4), not per invoice. */
export interface PayApprovalShared {
  thresholds: PayApprovalInputs['thresholds'];
  restaurantVatRate: string | null;
}

export async function loadPayApprovalShared(db: Database, restaurantId: string): Promise<PayApprovalShared> {
  const [r] = await db
    .select({ settings: restaurants.settings, vatRate: restaurants.vatRate })
    .from(restaurants)
    .where(eq(restaurants.id, restaurantId))
    .limit(1);
  return {
    thresholds: resolvePayApprovalThresholds((r?.settings?.approvalThresholds ?? null) as Record<string, unknown> | null),
    restaurantVatRate: r?.vatRate ?? null,
  };
}

/** The VAT ratio the OCR read off the document itself (totals.vat / totals.subtotal), if any. */
function ocrVatRatio(ocrPayload: unknown): number | null {
  const t = obj(obj(obj(obj(ocrPayload).raw).reconciled).totals);
  const vat = typeof t.vat === 'number' ? t.vat : null;
  const sub = typeof t.subtotal === 'number' ? t.subtotal : null;
  return vat != null && sub != null && sub > 0 && vat >= 0 ? vat / sub : null;
}

/**
 * Σ lines incl. VAT as our own header would compute it (receiving recomputeInvoiceTotals) — but,
 * when the OCR read the document's VAT and subtotal, never at a rate below that printed ratio
 * (review 4: the supplier / PO rate is editable with no invoice trail), capped at the
 * restaurant's rate (review 5: a misread-high ratio must not pin the invoice to the owner).
 */
async function linesTotalInclVat(
  db: Database,
  restaurantId: string,
  inv: { id: string; supplierId: string | null; ocrPayload: unknown; source: string | null },
  restaurantVatRate: string | null,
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
  // ONE invoice rate (the engine's rule): PO → supplier → restaurant → default. Never a line's own.
  // Floored at the OCR's printed VAT ratio, so an untracked rate edit can't lower the raiser — and
  // that floor is capped at the restaurant's rate (18% default), so a misread-high VAT or subtotal
  // left in ocr_payload can't keep the invoice owner-only for good (review 5).
  const ocrRatio = ocrVatRatio(inv.ocrPayload);
  const ocrFloor = ocrRatio == null ? 0 : Math.min(ocrRatio, vatRateOf(restaurantVatRate));
  const rate = Math.max(firstVatRate(po?.vatRate ?? null, sup?.vatRate ?? null, restaurantVatRate), ocrFloor);
  const exclAgorot = Math.round(Number(l.excl) * 100);
  return (exclAgorot + Math.round(exclAgorot * rate)) / 100;
}

/** Load the rule's inputs for one invoice of the caller's restaurant (null: not found here). */
export async function loadPayApprovalInputs(
  db: Database,
  restaurantId: string,
  invoiceId: string,
  facts?: PayApprovalAuditFacts,
  shared?: PayApprovalShared,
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
  // Keyed by the row's own id (never the caller's spelling of it — review 4).
  const f = facts ?? (await loadPayApprovalAuditFacts(db, restaurantId, [inv.id])).get(inv.id.toLowerCase()) ?? NO_FACTS;
  const { thresholds, restaurantVatRate } = shared ?? (await loadPayApprovalShared(db, restaurantId));
  // An invoice with no supplier yet has no history: it counts as a new supplier.
  const supplierPriorInvoices = inv.supplierId
    ? await priorPaidInvoices(db, restaurantId, inv.supplierId, invoiceId)
    : 0;
  const header = finite(inv.total);
  const ocr = finite(inv.ocrTotal);
  const lines = await linesTotalInclVat(
    db,
    restaurantId,
    { id: inv.id, supplierId: inv.supplierId, ocrPayload: inv.ocrPayload, source: inv.source },
    restaurantVatRate,
  );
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
  shared?: PayApprovalShared,
): Promise<(PayApprovalDecision & { inputs: PayApprovalInputs }) | null> {
  const inputs = await loadPayApprovalInputs(db, restaurantId, invoiceId, facts, shared);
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
  /** …and the per-restaurant inputs (loadPayApprovalShared), read once per batch. */
  shared?: PayApprovalShared,
): Promise<PayApprovalDecision> {
  const decision = await payApprovalFor(db, ctx.restaurantId, invoiceId, facts, shared);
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
