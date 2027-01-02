import { sql } from '@restomatch/db';

/**
 * G-09 (round 12 #5): a page a person "checked together" into another invoice of the same
 * document (raw.paidWith → a carrier that still exists). Its lines are matched with the
 * carrier's, so it never gets a run of its own — it is never "waiting to be linked", and
 * its page total is never a pending ₪ (the carrier's printed total holds it). Alias given.
 */
/**
 * G-09 (round 16 #3): a jsonb id as a uuid (an indexed key compare, never a ::text cast of
 * every row) — null for a malformed value, which then matches nothing.
 */
export function uuidOrNull(text: ReturnType<typeof sql>) {
  return sql`(case when ${text} ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then (${text})::uuid end)`;
}

export function includedInLiveCarrierSql(alias: string) {
  const a = sql.raw(alias);
  return sql`(coalesce((${a}.ocr_payload -> 'raw') ? 'paidWith', false) AND EXISTS (
    SELECT 1 FROM invoices c
     WHERE c.restaurant_id = ${a}.restaurant_id
       AND c.id = ${uuidOrNull(sql`${a}.ocr_payload -> 'raw' -> 'paidWith' ->> 'invoiceId'`)}))`;
}

/**
 * The same rule for a row of a `per` CTE (its `id` is the invoice): for the summaries built
 * on the view CTEs. leak-views.ts is immutable: its pending filters take this only through
 * an owner-signed human PR (proposed separately, never in #190).
 */
export const includedPerSql = sql`EXISTS (SELECT 1 FROM invoices x WHERE x.id = per.id AND ${includedInLiveCarrierSql('x')})`;

/**
 * What the read calls a document that is not a purchase: a credit note, a delivery note, a quote,
 * a receipt. A tax invoice-receipt is a purchase, and an unknown kind stays in the sums.
 */
export const NOT_PURCHASE_KINDS = ['credit_note', 'delivery_note', 'quote', 'receipt'] as const;

/**
 * Such a document while it is held for a person ('parsed'): no sum of purchases counts it. A person
 * who says "this is a regular invoice" clears its kind, and then it counts again. One whose credit
 * was recorded never counts as a purchase, whatever happens to its row later. Alias given.
 */
export function heldNonPurchaseSql(alias: string) {
  const a = sql.raw(alias);
  return sql`(COALESCE(${a}.status = 'parsed' AND ${a}.ocr_payload -> 'raw' ->> 'kind' IN (${sql.join(NOT_PURCHASE_KINDS.map((k) => sql`${k}`), sql`, `)}), false)
    OR EXISTS (SELECT 1 FROM credit_notes cn WHERE cn.restaurant_id = ${a}.restaurant_id AND cn.idempotency_key = ${a}.id))`;
}

/** A held credit note only: the one of these a person records on the credits desk. Alias given. */
export function creditNoteDocumentSql(alias: string) {
  const a = sql.raw(alias);
  return sql`COALESCE(${a}.status = 'parsed' AND ${a}.ocr_payload -> 'raw' ->> 'kind' = 'credit_note', false)`;
}

/**
 * Its credit is recorded: a note carries the document's own id as its idempotency key (unique in a
 * restaurant, so one document never becomes two notes). Only that. A note that merely has the same
 * number is for a person to confirm on the desk, or a misread invoice would vanish. Alias given.
 */
export function creditNoteRecordedSql(alias: string) {
  const a = sql.raw(alias);
  return sql`EXISTS (SELECT 1 FROM credit_notes cn WHERE cn.restaurant_id = ${a}.restaurant_id AND cn.idempotency_key = ${a}.id)`;
}

/**
 * AU-10 (A15c): a person ruled this invoice the same paper as another ("זו אותה חשבונית"). It is
 * finished: it waits for nobody and no sum counts it, its ₪ being the other invoice's. A copy by
 * number that nobody answered yet has no basis and is not this. Alias given.
 */
export function confirmedCopySql(alias: string) {
  return sql`COALESCE(${sql.raw(alias)}.ocr_payload -> 'raw' -> 'duplicateOf' ->> 'basis' = 'cross_channel', false)`;
}

/**
 * A delivery note photographed on a receipt, whose number is on that receipt (`raw.deliveryNote`, written
 * by api/receiving/deliveryNote.ts). It is finished: it waits for nobody. Read again as another kind, or
 * ruled a regular invoice, it is not this. No sum counts it in any case (NOT_PURCHASE_KINDS). Alias given.
 */
export function recordedDeliveryNoteSql(alias: string) {
  const a = sql.raw(alias);
  return sql`COALESCE(${a}.status = 'parsed' AND ${a}.ocr_payload -> 'raw' ->> 'kind' = 'delivery_note' AND jsonb_typeof(${a}.ocr_payload -> 'raw' -> 'deliveryNote') = 'object', false)`;
}

/**
 * The same rule as a filter: this invoice is a purchase. Two conditions side by side, so the planner
 * joins the notes once; NOT over the OR above is a subquery per row (the export's JIT guard).
 */
export function isPurchaseSql(alias: string) {
  const a = sql.raw(alias);
  return sql`(NOT COALESCE(${a}.status = 'parsed' AND ${a}.ocr_payload -> 'raw' ->> 'kind' IN (${sql.join(NOT_PURCHASE_KINDS.map((k) => sql`${k}`), sql`, `)}), false)
    AND NOT EXISTS (SELECT 1 FROM credit_notes cn WHERE cn.restaurant_id = ${a}.restaurant_id AND cn.idempotency_key = ${a}.id))`;
}

/** A credit note that waits for a person's press: not recorded, and not ruled a copy. Alias given. */
export function creditNoteWaitingSql(alias: string) {
  return sql`(${creditNoteDocumentSql(alias)} AND NOT ${confirmedCopySql(alias)} AND NOT ${creditNoteRecordedSql(alias)})`;
}
