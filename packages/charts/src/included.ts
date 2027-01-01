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
 * AU-10 (A15c): a person ruled this invoice the same paper as another ("זו אותה חשבונית"). It is
 * finished: it waits for nobody and no sum counts it, its ₪ being the other invoice's. A copy by
 * number that nobody answered yet has no basis and is not this. Alias given.
 */
export function confirmedCopySql(alias: string) {
  return sql`COALESCE(${sql.raw(alias)}.ocr_payload -> 'raw' -> 'duplicateOf' ->> 'basis' = 'cross_channel', false)`;
}
