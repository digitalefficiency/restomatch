import { sql } from '@restomatch/db';
import { PAGE_FLAGS, PAGE_ONE_FLAGS } from './settle';

type SQL = ReturnType<typeof sql>;

/**
 * Round 7: a flagged page row `alias` that still asks something. An unreadable
 * page whose invoice since got lines (typed by hand, or a later read) or a run
 * is answered — never a dead end.
 */
export function openFlagSql(alias: string): SQL {
  const all = sql.join(PAGE_FLAGS.map((f) => sql`${f}`), sql`, `);
  const a = sql.raw(alias);
  return sql`(${a}.status = 'registered' AND ${a}.error IN (${all})
    AND NOT (${a}.error = 'page_unreadable' AND (
      EXISTS (SELECT 1 FROM invoice_lines l WHERE l.invoice_id = ${a}.invoice_id)
      OR EXISTS (SELECT 1 FROM match_runs mr WHERE mr.invoice_id = ${a}.invoice_id AND mr.restaurant_id = ${a}.restaurant_id))))`;
}

/**
 * G-09 · "this invoice has an open page question" as a SQL boolean, for
 * `invoiceId` (an SQL expression of the invoice's id) in restaurant `rid`:
 *  - one of its own page rows still asks something (openFlagSql), or
 *  - it is PAGE 1 of such a page: round 8 — the chain page settle RECORDED on a
 *    page_not_merged / page_merge_blocked / page_too_large page (raw.pageOf),
 *    never a "newest earlier row" guess (wrong for one-message or interleaved pages).
 * Shared by the approvals queue, the pay run and ingest.pageQuestionOf.
 */
function ownQuestionSql(rid: string, invoiceId: SQL): SQL {
  return sql`(
    EXISTS (SELECT 1 FROM ingest_documents q
             WHERE q.restaurant_id = ${rid} AND q.invoice_id = ${invoiceId}
               AND ${openFlagSql('q')})
    -- round 20 (G): false, never NULL, for a NULL id (a run without an invoice)
    OR coalesce((${invoiceId})::text IN (${openPageOneHeadsSql(rid)}), false))`;
}

/**
 * Round 19 (A): every invoice an OPEN page-one question names as its page 1 (raw.pageOf: its
 * head, or among its heads) — UNCORRELATED, so the planner hashes it once per statement and
 * probes it per row. Written per row (a join on the open flags filtered by each invoice's
 * id) it scanned the tenant's document rows once per invoice: O(N²) on a pay-run desk.
 */
function openPageOneHeadsSql(rid: string): SQL {
  const one = sql.join(PAGE_ONE_FLAGS.map((f) => sql`${f}`), sql`, `);
  // Round 20 (F): the page's own invoice by primary key (LATERAL … OFFSET 0 keeps the planner
  // from a Nested Loop over every invoice of the tenant, which it chose on a 1-row estimate).
  return sql`SELECT h.id FROM ingest_documents q
        CROSS JOIN LATERAL (SELECT qi.ocr_payload FROM invoices qi
                             WHERE qi.id = q.invoice_id AND qi.restaurant_id = q.restaurant_id OFFSET 0) qi
        CROSS JOIN LATERAL (
          SELECT qi.ocr_payload -> 'raw' -> 'pageOf' ->> 'invoiceId' AS id
          UNION
          SELECT jsonb_array_elements_text(CASE WHEN jsonb_typeof(qi.ocr_payload -> 'raw' -> 'pageOf' -> 'invoiceIds') = 'array'
                                                THEN qi.ocr_payload -> 'raw' -> 'pageOf' -> 'invoiceIds' ELSE '[]'::jsonb END)) h
       WHERE q.restaurant_id = ${rid} AND q.error IN (${one}) AND ${openFlagSql('q')} AND h.id IS NOT NULL`;
}

/**
 * The open-question rule, plus (round 11 M4) the "checked together" GROUP: an invoice
 * that carries a group, or is included in one, is held while ANY member of that group
 * (its carrier or an invoice included in it) still has a page question open — a carrier
 * is never "pay" while another page of its document is undecided.
 *
 * Round 18 (F5): the group is read BY ID — the carrier is the invoice's own raw.paidWith
 * (else itself), its pages are the carrier's recorded raw.carrierOf (round 13: every answer
 * records it) still pointing back. Every lookup is a primary-key probe: no per-row text
 * compare against every invoice of the tenant (a pay-run desk over a tenant's whole unpaid
 * history ran into the statement timeout).
 */
export function openPageQuestionSql(rid: string, invoiceId: SQL, opts: { single?: boolean } = {}): SQL {
  // Round 20: `single` — the caller asks about ONE invoice (a decision's guard): OFFSET 0 keeps
  // the group EXISTS a per-row probe (an invoice outside any group stops at its own primary
  // key) instead of the hashed scan of every group of the tenant the planner prefers for many
  // rows (a desk, a queue count), where one hashed scan IS the cheaper plan.
  // Round 19 (A): the group's ids come from a LATERAL list (the carrier, then its recorded
  // pages), each joined by primary key — an OR inside the join condition kept the planner from
  // probing, and it evaluated the question for every invoice of the tenant.
  return sql`(
    ${ownQuestionSql(rid, invoiceId)}
    OR EXISTS (
      SELECT 1 FROM invoices me
        -- round 21 (I): the leaky expressions (regex, casts, jsonb text) sit behind OFFSET 0
        -- laterals, so under RLS (restomatch_app) every join is a leakproof Var = Var primary-key
        -- probe — a non-leakproof expression in a join condition can't become an index condition
        -- below the RLS barrier, and the planner scanned the tenant's invoices per grouped row
        CROSS JOIN LATERAL (SELECT coalesce(${uuidOrNullSql(sql`me.ocr_payload -> 'raw' -> 'paidWith' ->> 'invoiceId'`)}, me.id) AS cid OFFSET 0) k
        JOIN invoices c ON c.restaurant_id = me.restaurant_id AND c.id = k.cid
        CROSS JOIN LATERAL (SELECT c.id AS id UNION SELECT unnest(${uuidArraySql(sql`c.ocr_payload -> 'raw' -> 'carrierOf'`)})) g
        CROSS JOIN LATERAL (SELECT gm.id FROM invoices gm
                             WHERE gm.restaurant_id = c.restaurant_id AND gm.id = g.id
                               AND (gm.id = c.id OR gm.ocr_payload -> 'raw' -> 'paidWith' ->> 'invoiceId' = c.id::text)
                             OFFSET 0) gm
       WHERE me.restaurant_id = ${rid} AND me.id = ${invoiceId}
         AND (me.ocr_payload -> 'raw' ? 'paidWith' OR jsonb_typeof(me.ocr_payload -> 'raw' -> 'carrierOf') = 'array')
         AND gm.id <> me.id
         AND ${ownQuestionSql(rid, sql`gm.id`)}
       ${opts.single ? sql`OFFSET 0` : sql``}))`;
}

const UUID_RE = '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$';

/** A jsonb text id as a uuid (an index probe) — null when absent or malformed. */
export function uuidOrNullSql(text: SQL): SQL {
  return sql`(case when ${text} ~* ${sql.raw(`'${UUID_RE}'`)} then (${text})::uuid end)`;
}

/** A jsonb array of ids as uuid[] — malformed entries dropped, a non-array is empty. */
export function uuidArraySql(json: SQL): SQL {
  return sql`array(select x::uuid from jsonb_array_elements_text(case when jsonb_typeof(${json}) = 'array' then ${json} else '[]'::jsonb end) x
                    where x ~* ${sql.raw(`'${UUID_RE}'`)})`;
}

/**
 * Round 9 (N1/N3): invoice `alias`'s page names `invoiceId` among the invoices it
 * may continue (raw.pageOf.invoiceIds — every plausible head; round-8 rows carry
 * only raw.pageOf.invoiceId).
 */
export function pageOfIncludesSql(alias: string, invoiceId: SQL): SQL {
  const a = sql.raw(alias);
  return sql`(coalesce(${a}.ocr_payload -> 'raw' -> 'pageOf' -> 'invoiceIds', '[]'::jsonb) ? ((${invoiceId})::text)
    OR ${a}.ocr_payload -> 'raw' -> 'pageOf' ->> 'invoiceId' = (${invoiceId})::text)`;
}
