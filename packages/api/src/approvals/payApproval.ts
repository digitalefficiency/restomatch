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
  inArray,
  invoiceLines,
  invoices,
  matchRuns,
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
 * The supplier's earlier PAID invoices at this restaurant, never a live duplicate copy (a
 * DUPLICATE_INVOICE finding that was not rejected as "not a duplicate"): their number, and which of
 * `invoiceIds` are among them (an invoice never counts for itself).
 */
async function priorPaidInvoices(
  db: Database,
  restaurantId: string,
  supplierIds: readonly string[],
  invoiceIds: readonly string[],
): Promise<Map<string, { n: number; self: ReadonlySet<string> }>> {
  if (supplierIds.length === 0) return new Map();
  const rows = await db
    .select({
      supplierId: invoices.supplierId,
      n: sql<number>`count(*)::int`,
      self: sql<string[] | null>`array_agg(${invoices.id}::text) FILTER (WHERE ${inArray(invoices.id, [...invoiceIds])})`,
    })
    .from(invoices)
    .where(
      and(
        eq(invoices.restaurantId, restaurantId),
        inArray(invoices.supplierId, [...supplierIds]),
        eq(invoices.status, 'paid'),
        sql`NOT EXISTS (
          SELECT 1 FROM discrepancies d
          JOIN match_runs mr ON mr.id = d.match_run_id AND mr.restaurant_id = ${restaurantId}
          WHERE mr.invoice_id = ${invoices.id}
            AND d.restaurant_id = ${restaurantId}
            AND d.type = 'DUPLICATE_INVOICE'
            AND d.resolution_status <> 'rejected'
        )`,
      ),
    )
    .groupBy(invoices.supplierId);
  return new Map(rows.map((r) => [r.supplierId!, { n: r.n, self: new Set(r.self ?? []) }]));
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
  /** `lock: false` only for a read that decides nothing (the pay run's list names the owner's rows). */
  opts: { lock?: boolean } = {},
): Promise<Map<string, PayApprovalAuditFacts>> {
  const out = new Map<string, PayApprovalAuditFacts>();
  const ids = [...new Set(invoiceIds.map((x) => x.toLowerCase()))].filter((x) => UUID_RE.test(x));
  if (!ids.length) return out;
  if (opts.lock !== false)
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
async function linesTotalsInclVat(
  db: Database,
  restaurantId: string,
  invs: ReadonlyArray<{ id: string; supplierId: string | null; ocrPayload: unknown; source: string | null }>,
  restaurantVatRate: string | null,
): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  const sums = await db
    .select({ invoiceId: invoiceLines.invoiceId, excl: sql<string | null>`sum(${invoiceLines.lineTotal})::text` })
    .from(invoiceLines)
    .where(inArray(invoiceLines.invoiceId, invs.map((i) => i.id)))
    .groupBy(invoiceLines.invoiceId);
  const exclOf = new Map(sums.filter((s) => s.excl != null).map((s) => [s.invoiceId, s.excl!]));
  const withLines = invs.filter((i) => exclOf.has(i.id));
  if (withLines.length === 0) return out;
  // The PO the way invoiceOrderRef resolves it: the latest run's, else the scan's receipt's.
  const runs = await db
    .selectDistinctOn([matchRuns.invoiceId], { invoiceId: matchRuns.invoiceId, poId: matchRuns.poId, grId: matchRuns.grId })
    .from(matchRuns)
    .where(and(inArray(matchRuns.invoiceId, withLines.map((i) => i.id)), eq(matchRuns.restaurantId, restaurantId)))
    .orderBy(matchRuns.invoiceId, desc(matchRuns.runAt));
  const runOf = new Map(runs.map((r) => [r.invoiceId, r]));
  const grOf = new Map(withLines.map((i) => [i.id, scanOwnerReceipt(i.ocrPayload, i.source) ?? runOf.get(i.id)?.grId ?? null]));
  const grIds = [...new Set(withLines.filter((i) => !runOf.get(i.id)?.poId).flatMap((i) => grOf.get(i.id) ?? []))];
  const grs = grIds.length
    ? await db
        .select({ id: goodsReceipts.id, poId: goodsReceipts.poId })
        .from(goodsReceipts)
        .where(and(inArray(goodsReceipts.id, grIds), eq(goodsReceipts.restaurantId, restaurantId)))
    : [];
  const poOfGr = new Map(grs.map((g) => [g.id, g.poId]));
  const poOf = new Map(withLines.map((i) => [i.id, runOf.get(i.id)?.poId ?? poOfGr.get(grOf.get(i.id) ?? '') ?? null]));
  const poIds = [...new Set([...poOf.values()].filter((x): x is string => x != null))];
  const pos = poIds.length
    ? await db
        .select({ id: purchaseOrders.id, vatRate: purchaseOrders.vatRate })
        .from(purchaseOrders)
        .where(and(inArray(purchaseOrders.id, poIds), eq(purchaseOrders.restaurantId, restaurantId)))
    : [];
  const poRate = new Map(pos.map((p) => [p.id, p.vatRate]));
  const supIds = [...new Set(withLines.flatMap((i) => i.supplierId ?? []))];
  const sups = supIds.length
    ? await db
        .select({ id: suppliers.id, vatRate: suppliers.vatRate })
        .from(suppliers)
        .where(and(inArray(suppliers.id, supIds), eq(suppliers.restaurantId, restaurantId)))
    : [];
  const supRate = new Map(sups.map((s) => [s.id, s.vatRate]));
  for (const inv of withLines) {
    // ONE invoice rate (the engine's rule): PO → supplier → restaurant → default. Never a line's own.
    // Floored at the OCR's printed VAT ratio, so an untracked rate edit can't lower the raiser — and
    // that floor is capped at the restaurant's rate (18% default), so a misread-high VAT or subtotal
    // left in ocr_payload can't keep the invoice owner-only for good (review 5).
    const ocrRatio = ocrVatRatio(inv.ocrPayload);
    const ocrFloor = ocrRatio == null ? 0 : Math.min(ocrRatio, vatRateOf(restaurantVatRate));
    const rate = Math.max(
      firstVatRate(poRate.get(poOf.get(inv.id) ?? '') ?? null, supRate.get(inv.supplierId ?? '') ?? null, restaurantVatRate),
      ocrFloor,
    );
    const exclAgorot = Math.round(Number(exclOf.get(inv.id)) * 100);
    out.set(inv.id, (exclAgorot + Math.round(exclAgorot * rate)) / 100);
  }
  return out;
}

/**
 * The rule's inputs for many invoices of the caller's restaurant, keyed by the row's own id, in a
 * number of reads that does not grow with them. An id not found here is absent.
 */
async function loadPayApprovalInputsMany(
  db: Database,
  restaurantId: string,
  invoiceIds: readonly string[],
  facts: ReadonlyMap<string, PayApprovalAuditFacts>,
  shared?: PayApprovalShared,
): Promise<Map<string, PayApprovalInputs>> {
  const out = new Map<string, PayApprovalInputs>();
  if (invoiceIds.length === 0) return out;
  const rows = await db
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
    .where(and(inArray(invoices.id, [...invoiceIds]), eq(invoices.restaurantId, restaurantId)));
  if (rows.length === 0) return out;
  const { thresholds, restaurantVatRate } = shared ?? (await loadPayApprovalShared(db, restaurantId));
  const prior = await priorPaidInvoices(db, restaurantId, [...new Set(rows.flatMap((r) => r.supplierId ?? []))], rows.map((r) => r.id));
  const lineTotals = await linesTotalsInclVat(db, restaurantId, rows, restaurantVatRate);
  for (const inv of rows) {
    const f = facts.get(inv.id.toLowerCase()) ?? NO_FACTS;
    // An invoice with no supplier yet has no history: it counts as a new supplier.
    const paid = inv.supplierId ? prior.get(inv.supplierId) : undefined;
    const supplierPriorInvoices = paid ? paid.n - (paid.self.has(inv.id) ? 1 : 0) : 0;
    const header = finite(inv.total);
    const ocr = finite(inv.ocrTotal);
    const lines = lineTotals.get(inv.id) ?? null;
    // Known only from a header or the OCR's document total; Σ lines and the audit high-water mark
    // may RAISE the figure, never be its only basis. Non-owner edits never lower it; with no OCR
    // total they are not trusted at all; a non-owner retake / re-read / lowered or removed line
    // leaves nothing to rebuild ⇒ unknown.
    const amountKnown = (header != null || ocr != null) && !f.untrusted && (ocr != null || !f.editedByNonOwner);
    const known = [header, ocr, lines, f.highWater].filter((n): n is number => n != null);
    out.set(inv.id, { totalInclVat: amountKnown ? Math.max(...known) : 0, amountKnown, supplierPriorInvoices, thresholds });
  }
  return out;
}

/** Load the rule's inputs for one invoice of the caller's restaurant (null: not found here). */
export async function loadPayApprovalInputs(
  db: Database,
  restaurantId: string,
  invoiceId: string,
  facts?: PayApprovalAuditFacts,
  shared?: PayApprovalShared,
): Promise<PayApprovalInputs | null> {
  // Keyed by the row's own id (never the caller's spelling of it — review 4).
  const id = invoiceId.toLowerCase();
  const byId = facts ? new Map([[id, facts]]) : await loadPayApprovalAuditFacts(db, restaurantId, [id]);
  return (await loadPayApprovalInputsMany(db, restaurantId, [id], byId, shared)).get(id) ?? null;
}

const decide = (inputs: PayApprovalInputs): PayApprovalDecision & { inputs: PayApprovalInputs } => ({
  // An unknown amount fails closed: compared as +∞, i.e. "over the amount" → owner only.
  ...evaluatePayApproval(
    {
      totalInclVat: inputs.amountKnown ? inputs.totalInclVat : Number.POSITIVE_INFINITY,
      supplierPriorInvoices: inputs.supplierPriorInvoices,
    },
    inputs.thresholds,
  ),
  inputs,
});

/** The rule's decision for one invoice (null: invoice not found in this restaurant). */
export async function payApprovalFor(
  db: Database,
  restaurantId: string,
  invoiceId: string,
  facts?: PayApprovalAuditFacts,
  shared?: PayApprovalShared,
): Promise<(PayApprovalDecision & { inputs: PayApprovalInputs }) | null> {
  const inputs = await loadPayApprovalInputs(db, restaurantId, invoiceId, facts, shared);
  return inputs ? decide(inputs) : null;
}

/**
 * The rule's decision for many invoices, in a constant number of reads: for the pay run's list (which
 * rows wait for the owner) and for the marking itself. `lock: false` only for the list: a caller that
 * then writes keeps the lock of `loadPayApprovalAuditFacts`. An id not found here is absent.
 */
export async function payApprovalForMany(
  db: Database,
  restaurantId: string,
  invoiceIds: readonly string[],
  opts: { lock?: boolean } = {},
): Promise<Map<string, PayApprovalDecision>> {
  const ids = [...new Set(invoiceIds.map((x) => x.toLowerCase()))];
  if (ids.length === 0) return new Map();
  const facts = await loadPayApprovalAuditFacts(db, restaurantId, ids, opts);
  const inputs = await loadPayApprovalInputsMany(db, restaurantId, ids, facts);
  return new Map([...inputs].map(([id, i]) => [id, decide(i)]));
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
