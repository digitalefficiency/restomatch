import { TRPCError } from '@trpc/server';
import { and, auditLog, discrepancies, eq, ingestDocuments, invoices, matchRuns, ne, sql, type Database } from '@restomatch/db';
import { enqueueMatchInvoice } from '@restomatch/queue';
import { DocumentError, documentNotFound } from './errors';
import { PAGES_RECOMPOSED_ACTION, retireInvoice } from './reocr';
import { PAGE_FLAGS, PAGE_ONE_FLAGS, type PageFlag } from './settle';
import { A_PERSONS_DECISION } from '../lib/decisions';
import { GROUP_LINES_SHORT_TOLERANCE_ILS, GROUP_TOTAL_TOLERANCE_ILS, OWN_TOTAL_TOLERANCE_ILS, pageOnHoldSql } from './holds';
import { isInvoiceRematchLocked } from '../lifecycle/predicates';
import { normalizeInvoiceNumber as canonicalInvoiceNumber } from '../match/buildMatchInput';

/**
 * G-09 · the inbox's recourse for a flagged page (owner/manager).
 *
 *  - `separate` — "זו חשבונית נפרדת": the page is its own invoice. Its flag is
 *    replaced by `page_separate` (a permanent chain break: it never joins a
 *    document again), an audit row keeps the old flag, and its match is enqueued.
 *  - `delete_duplicate` — "מחק כפילות": only for `page_duplicate`. The copy's
 *    invoice is retired behind every refusal guard (claim, decision, approval,
 *    credit note, goods receipt, price history); the scan object is kept.
 */
export type PageFlagAction = 'separate' | 'delete_duplicate' | 'close_unreadable' | 'checked_together' | 'undo_checked_together';

/**
 * Round 8: a person compared the page with its page 1 — they are ONE invoice (answered;
 * nothing merged or split). Round 9 (N4): the person picks which invoice carries the
 * total; the other is marked raw.paidWith and held in the pay run (T4), never paid twice.
 */
export const PAGE_CHECKED_TOGETHER = 'page_checked_together';
export const CHECKED_TOGETHER_ACTION = 'document.page_checked_together';
export const UNDONE_ACTION = 'document.page_checked_together_undone';

/** Round 7: a person closed an unreadable page as not read (answered; the invoice is untouched). */
export const PAGE_UNREADABLE_CLOSED = 'page_unreadable_closed';

/** Set after a person decided a flagged page is its own invoice. Not a question any more. */
export const PAGE_SEPARATE = 'page_separate';
export const PAGE_SEPARATED_ACTION = 'document.page_separated';

/**
 * Round 12 (#9): a group re-match that must happen. Stamped inside the answer's (or the
 * undo's) transaction; the match job clears it once it ran, and the worker's sweep
 * re-enqueues any stamp left behind — the re-match is never lost to a failed enqueue.
 */
export const REMATCH_PENDING_KEY = 'groupRematchPending';

/** Round 13 (#12): on a carrier, the invoices included in it — read by id, never scanned for. */
export const CARRIER_OF_KEY = 'carrierOf';

/** Round 13 (#9): the references a restored run / finding holds — all ON DELETE SET NULL. */
// Round 14 (m-new): never invoice_id — a member that no longer exists refuses the undo
// (member_gone) instead of resurrecting its run as an orphan.
const RUN_REFS: Array<[string, string]> = [['gr_id', 'goods_receipts'], ['po_id', 'purchase_orders']];
const FINDING_REFS: Array<[string, string]> = [
  ['gr_line_id', 'gr_lines'],
  ['invoice_line_id', 'invoice_lines'],
  ['po_line_id', 'po_lines'],
  ['product_id', 'products'],
  // Round 14 (m9): never resolved_by — users_self RLS hides every OTHER user from this
  // check, so a manager's decision would read as "deleted" and be nulled. The FK itself
  // ignores RLS: a genuinely deleted user is handled by the savepoint below.
];
/** The snapshot row with every reference to a row that no longer exists set to null. */
function nullDangling(row: unknown, refs: Array<[string, string]>) {
  const json = JSON.stringify(row);
  const overrides = refs.map(
    ([col, table]) => sql`case when ${json}::jsonb ->> ${col}::text is not null
                               and not exists (select 1 from ${sql.raw(table)} t where t.id = (${json}::jsonb ->> ${col}::text)::uuid)
                          then jsonb_build_object(${col}::text, null) else '{}'::jsonb end`,
  );
  return sql`(${json}::jsonb || ${sql.join(overrides, sql` || `)})`;
}

/**
 * Rounds 10/11 (P4/Q4): ONE group — the seed invoices, any invoice included in one of them,
 * and the one they are included in, transitively (id order).
 */
export async function groupOfInvoices(tx: Database, restaurantId: string, seed: string[]): Promise<string[]> {
  if (seed.length === 0) return [];
  const r = (await tx.execute(sql`
    with recursive grp(id) as (
      select unnest(array[${sql.join(seed.map((id) => sql`${id}::uuid`), sql`, `)}])
      union
      select i.id from ${invoices} i, grp
       where i.restaurant_id = ${restaurantId}
         and (i.id::text = (select g.ocr_payload -> 'raw' -> 'paidWith' ->> 'invoiceId' from ${invoices} g where g.id = grp.id and g.restaurant_id = ${restaurantId})
              or (i.ocr_payload -> 'raw' -> 'paidWith' ->> 'invoiceId') = grp.id::text))
    select id::text as id from grp order by id`)) as unknown as Array<{ id: string }>;
  return r.map((x) => x.id);
}

/**
 * Round 12 (#8) / round 13 (#10) / round 16 (#2): for each invoice of a group, how its printed
 * total (before VAT) compares with every line of the group — ONE rule, used by the answer,
 * the export preview and shown on the compare page (never judged twice):
 *  - `ok`: it covers them (printed + ₪0.10 ≥ lines) — a smaller carrier only by saying so;
 *  - `linesShort`: the lines fall SHORT of it by more than ₪1.00 (the OCR subtotal check's
 *    tolerance) — a line under-read or dropped; a smaller gap is a TOTAL_MISMATCH, as on one page.
 */
export async function carrierCoverage(
  tx: Database,
  restaurantId: string,
  memberIds: string[],
): Promise<Map<string, { ok: boolean; linesShort: boolean; printed: number | null; lines: number }>> {
  if (memberIds.length === 0) return new Map();
  const list = sql.join(memberIds.map((id) => sql`${id}::uuid`), sql`, `);
  const tol = sql.raw(String(GROUP_TOTAL_TOLERANCE_ILS));
  const shortTol = sql.raw(String(GROUP_LINES_SHORT_TOLERANCE_ILS));
  const rows = (await tx.execute(sql`
    with l as (select coalesce(sum(il.line_total), 0) as lines from invoice_lines il join ${invoices} i on i.id = il.invoice_id
                where i.restaurant_id = ${restaurantId} and i.id in (${list}))
    select c.id::text as id, c.total_excl_vat::text as printed, l.lines::text as lines,
           (c.total_excl_vat is not null and c.total_excl_vat + ${tol} >= l.lines) as ok,
           (c.total_excl_vat is not null and l.lines + ${shortTol} < c.total_excl_vat) as lines_short
      from ${invoices} c, l where c.restaurant_id = ${restaurantId} and c.id in (${list})`)) as unknown as Array<{ id: string; printed: string | null; lines: string; ok: boolean; lines_short: boolean }>;
  return new Map(rows.map((r) => [r.id, { ok: r.ok, linesShort: r.lines_short, printed: r.printed === null ? null : Number(r.printed), lines: Number(r.lines) }]));
}

/**
 * Round 17 (MINOR): the OPEN sibling pages of a document — pages settle recorded as
 * continuing one of `memberIds` (raw.pageOf names it, as its head or among its heads) whose
 * own "is this the same document?" question is still open in the inbox, same supplier (or
 * none read), included nowhere and on hold for nothing. On a 3+ page document every
 * continuation names page 1, so answering the LAST page (the one printing the total) first
 * sees only [page 1, last page]; its siblings belong to the same document and join it.
 * `carrierId` = the member that pays for the document (the hold rule asks about its supplier).
 */
export async function openSiblingPages(tx: Database, restaurantId: string, memberIds: string[], carrierId: string): Promise<string[]> {
  if (memberIds.length === 0) return [];
  const members = sql`array[${sql.join(memberIds.map((id) => sql`${id}::text`), sql`, `)}]::text[]`;
  const flags = sql`array[${sql.join(PAGE_ONE_FLAGS.map((f) => sql`${f}::text`), sql`, `)}]::text[]`;
  const r = (await tx.execute(sql`
    select distinct i.id::text as id from ${invoices} i
      join ${ingestDocuments} d on d.invoice_id = i.id and d.restaurant_id = i.restaurant_id and d.error = any(${flags})
     where i.restaurant_id = ${restaurantId}
       and not (i.id::text = any(${members}))
       and not coalesce((i.ocr_payload -> 'raw') ? 'paidWith', false)
       and ((i.ocr_payload -> 'raw' -> 'pageOf' ->> 'invoiceId') = any(${members})
            or exists (select 1 from jsonb_array_elements_text(case when jsonb_typeof(i.ocr_payload -> 'raw' -> 'pageOf' -> 'invoiceIds') = 'array'
                                                                    then i.ocr_payload -> 'raw' -> 'pageOf' -> 'invoiceIds' else '[]'::jsonb end) h(id)
                        where h.id = any(${members})))
       and (i.supplier_id is null or i.supplier_id in (select m.supplier_id from ${invoices} m where m.restaurant_id = ${restaurantId} and m.id::text = any(${members}) and m.supplier_id is not null)
            or not exists (select 1 from ${invoices} m where m.restaurant_id = ${restaurantId} and m.id::text = any(${members}) and m.supplier_id is not null))
       and not ${pageOnHoldSql('i', sql`(${members} || array[i.id::text])::uuid[]`, sql`${carrierId}::uuid`)}
     order by 1`)) as unknown as Array<{ id: string }>;
  return r.map((x) => x.id);
}

/**
 * Round 16 (#3): carrierCoverage for many groups at once (the export preview) — the same rule,
 * ONE query: each carrier's printed total before VAT against the lines of its own group.
 */
export async function carrierCoverageMany(
  tx: Database,
  restaurantId: string,
  groups: ReadonlyArray<{ carrier: string; members: readonly string[] }>,
): Promise<Map<string, { ok: boolean; linesShort: boolean }>> {
  if (groups.length === 0) return new Map();
  const pairs = groups.flatMap((g) => [g.carrier, ...g.members].map((m) => sql`(${g.carrier}::uuid, ${m}::uuid)`));
  const tol = sql.raw(String(GROUP_TOTAL_TOLERANCE_ILS));
  const shortTol = sql.raw(String(GROUP_LINES_SHORT_TOLERANCE_ILS));
  const rows = (await tx.execute(sql`
    with g(carrier, member) as (values ${sql.join(pairs, sql`, `)}),
         l as (select g.carrier, coalesce(sum(il.line_total), 0) as lines
                 from g join ${invoices} i on i.id = g.member and i.restaurant_id = ${restaurantId}
                 left join invoice_lines il on il.invoice_id = i.id
                group by g.carrier)
    select c.id::text as id,
           (c.total_excl_vat is not null and c.total_excl_vat + ${tol} >= l.lines) as ok,
           (c.total_excl_vat is not null and l.lines + ${shortTol} < c.total_excl_vat) as lines_short
      from l join ${invoices} c on c.id = l.carrier and c.restaurant_id = ${restaurantId}`)) as unknown as Array<{ id: string; ok: boolean; lines_short: boolean }>;
  return new Map(rows.map((r) => [r.id, { ok: r.ok, linesShort: r.lines_short }]));
}

/**
 * Round 15 (#5): a foreign-key violation (23503), whether the driver error itself or one a
 * wrapper (drizzle's query error) carries as its cause — the codebase's rule (contracts.ts).
 */
export function isForeignKeyViolation(err: unknown): boolean {
  const e = err as { code?: string; cause?: { code?: string } } | null;
  return e?.code === '23503' || e?.cause?.code === '23503';
}

/**
 * Round 12 (#6): answers and undos of one restaurant run one at a time. Round 19 (C): EVERY
 * page-flag action takes it FIRST — before any document row lock — since an answer also locks
 * OTHER pages' document rows (a sibling's question it closes; an undo re-opening them): a
 * document lock taken before this lock made a cycle (40P01). Re-entrant within a transaction.
 */
export async function lockTogether(tx: Database, restaurantId: string): Promise<void> {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${'g09.checked_together:' + restaurantId}, 0))`);
}

/** Round 12 (#6): an answer's order — the stamp taken under the lock (older answers: their audit time). Alias a. */
const ANSWER_STAMP = sql.raw(`coalesce((a.after ->> 'stampedAt')::timestamptz, a.at)`);

/** The prior state an answer records, and its undo restores (round 11 M3, round 12 #2/#3). */
interface TogetherSnapshot {
  flag?: string;
  members?: Array<{ id: string; paidWith: string | null; status?: string; duplicateOf?: unknown; releasedFromReview?: boolean; carrierOf?: string[] | null }>;
  /** Every member's own match_runs row, and its findings, as they were (row_to_json). */
  runs?: unknown[];
  findings?: unknown[];
  /** Round 18 (F3): the open questions of sibling pages this answer joined and closed. */
  siblingFlags?: Array<{ invoiceId: string; flag: string }>;
}

async function markRematchPending(tx: Database, restaurantId: string, ids: string[]): Promise<void> {
  if (ids.length === 0) return;
  await tx.execute(sql`
    update ${invoices}
       set ocr_payload = jsonb_set(ocr_payload, ${`{raw,${REMATCH_PENDING_KEY}}`}::text[], to_jsonb(now()), true), updated_at = now()
     where restaurant_id = ${restaurantId} and id in (${sql.join(ids.map((id) => sql`${id}::uuid`), sql`, `)})
       and jsonb_typeof(ocr_payload -> 'raw') = 'object'`);
}

export interface ResolveDeps {
  enqueueMatch?: (job: { restaurantId: string; invoiceId: string; rematch?: boolean }) => Promise<unknown>;
}

export async function resolvePageFlag(
  db: Database,
  args: {
    restaurantId: string;
    documentId: string;
    action: PageFlagAction;
    userId: string | null;
    /**
     * Round 9 (N4), `checked_together` only: which of the two invoices carries the
     * document's total and is paid — the page's own invoice or the one it belongs to.
     * The other is held in the pay run as "paid with" it (never paid twice).
     */
    payableInvoiceId?: string;
    /** …and the invoice the person compared it with (one of the heads settle recorded; default the likeliest). */
    withInvoiceId?: string;
    /** Round 12 (#8): the person confirmed a carrier whose printed total does not cover the document's lines. */
    acceptShortTotal?: boolean;
  },
  deps: ResolveDeps = {},
): Promise<{ invoiceId: string | null; action: PageFlagAction }> {
  const { restaurantId, documentId, action } = args;
  const out = await db.transaction(async (raw) => {
    const tx = raw as unknown as Database;
    // Round 19 (C): the restaurant's lock first, then this document's row — one lock order.
    await lockTogether(tx, restaurantId);
    const [doc] = await tx
      .select({ id: ingestDocuments.id, error: ingestDocuments.error, invoiceId: ingestDocuments.invoiceId })
      .from(ingestDocuments)
      .where(and(eq(ingestDocuments.id, documentId), eq(ingestDocuments.restaurantId, restaurantId)))
      .limit(1)
      .for('update');
    if (!doc || !doc.invoiceId) throw documentNotFound();
    // Round 13 (#6) / round 19 (C): the restaurant's lock is held (taken above, before the
    // document row) BEFORE any invoice or finding row — one lock order everywhere.
    let flag = doc.error as PageFlag | null;
    // Round 6: "separate" on a possible duplicate is reversible — a page a
    // person separated while it was page_duplicate can still be deleted.
    if (flag === (PAGE_SEPARATE as string) && action === 'delete_duplicate' && doc.invoiceId) {
      const [was] = await tx
        .select({ before: auditLog.before })
        .from(auditLog)
        .where(
          and(
            eq(auditLog.restaurantId, restaurantId),
            eq(auditLog.entityType, 'invoice'),
            eq(auditLog.entityId, doc.invoiceId),
            eq(auditLog.action, PAGE_SEPARATED_ACTION),
          ),
        )
        .orderBy(sql`${auditLog.at} desc`)
        .limit(1);
      if ((was?.before as { flag?: string } | null)?.flag === 'page_duplicate') flag = 'page_duplicate';
    }
    // Round 10 (P6/P7) + rounds 11/12 (M3, #3, #6): "checked together" is undoable —
    // EXACTLY: every member's prior state (the answer's snapshot: its link, its stamp, its
    // own run and findings) comes back in this transaction, the carrier's combined run goes,
    // and the page asks again. Last answer first, ordered by a stamp taken under one
    // per-restaurant lock (never the transaction start time). When the prior state can no
    // longer come back exactly (the carrier was approved or paid, a person decided on its
    // run, a member moved on) the undo is refused — never a half-undo.
    if (action === 'undo_checked_together') {
      if (flag !== (PAGE_CHECKED_TOGETHER as string)) throw new TRPCError({ code: 'CONFLICT', message: 'not_flagged' });
      const [was] = (await tx.execute(sql`
        select a.id::text as id, a.entity_id::text as entity_id, a.before, a.after, ${ANSWER_STAMP} as stamp
          from ${auditLog} a
         where a.restaurant_id = ${restaurantId} and a.entity_type = 'invoice'
           -- round 18 (F3): the answered page, or a sibling page that answer joined and closed
           and (a.entity_id = ${doc.invoiceId} or coalesce(a.after -> 'siblingIds', '[]'::jsonb) ? ${doc.invoiceId}::text)
           and a.action = ${CHECKED_TOGETHER_ACTION}
           and not exists (select 1 from ${auditLog} u
                            where u.restaurant_id = a.restaurant_id and u.action = ${UNDONE_ACTION}
                              and u.after ->> 'answerId' = a.id::text)
         order by ${ANSWER_STAMP} desc limit 1`)) as unknown as Array<{ id: string; entity_id: string; before: unknown; after: unknown; stamp: string }>;
      if (!was) throw new TRPCError({ code: 'CONFLICT', message: 'not_flagged' });
      const before = (was.before as TogetherSnapshot | null) ?? {};
      const after = (was.after as { memberIds?: string[]; paidWithInvoiceIds?: string[]; payableInvoiceId?: string; waivedTotalMismatchIds?: string[] } | null) ?? {};
      const members = after.memberIds ?? [...new Set([...(after.paidWithInvoiceIds ?? []), ...(after.payableInvoiceId ? [after.payableInvoiceId] : [])])];
      // LIFO: a LATER, still-standing answer touching any of these invoices blocks the undo.
      if (members.length > 0) {
        const [later] = (await tx.execute(sql`
          select 1 as hit from ${auditLog} a
           where a.restaurant_id = ${restaurantId} and a.action = ${CHECKED_TOGETHER_ACTION}
             and ${ANSWER_STAMP} > ${was.stamp}::timestamptz and a.id::text <> ${was.id}
             and exists (select 1 from jsonb_array_elements_text(coalesce(a.after -> 'memberIds', a.after -> 'paidWithInvoiceIds', '[]'::jsonb)) m
                          where m in (${sql.join(members.map((m) => sql`${m}`), sql`, `)}))
             and not exists (select 1 from ${auditLog} u
                              where u.restaurant_id = a.restaurant_id and u.action = ${UNDONE_ACTION}
                                and u.after ->> 'answerId' = a.id::text)
           limit 1`)) as unknown as Array<{ hit: number }>;
        if (later) throw new TRPCError({ code: 'CONFLICT', message: 'undo_later_first' });
      }
      const exact = Array.isArray(before.runs);
      const memberList = members.length > 0 ? sql.join(members.map((id) => sql`${id}::uuid`), sql`, `) : null;
      if (memberList) {
        await tx.execute(sql`select id from ${invoices} where restaurant_id = ${restaurantId} and id in (${memberList}) order by id for update`);
      }
      const payable = after.payableInvoiceId ?? null;
      if (exact && memberList) {
        const now = (await tx.execute(sql`
          select i.id::text as id, i.status from ${invoices} i where i.restaurant_id = ${restaurantId} and i.id in (${memberList})`)) as unknown as Array<{ id: string; status: string }>;
        const statusOf = new Map(now.map((r) => [r.id, r.status]));
        // Round 14 (m-new): every member must still exist (a retire / attach since the answer
        // took it): its run can't come back to an invoice that is gone — refused, never orphaned.
        if (members.some((id) => !statusOf.has(id))) throw new TRPCError({ code: 'CONFLICT', message: 'member_gone' });
        // Round 14 (N1): the carrier being read again (attach / split re-opened it: lines, runs
        // and totals gone) can't be put back — its read decides; the undo waits for it.
        if (payable && statusOf.get(payable) === 'ocr_pending') throw new TRPCError({ code: 'CONFLICT', message: 'reocr_pending' });
        if (payable) {
          // Round 13 (#1): the carrier's status is the MATCHER's (its re-match sets matched ↔
          // disputed) — never a reason to refuse. Only a carrier signed off or paid on the
          // combined document is final.
          if (isInvoiceRematchLocked(statusOf.get(payable) ?? '')) throw new TRPCError({ code: 'CONFLICT', message: 'already_paid' });
          // …or a decision a PERSON took after the answer on the carrier's run (a resolve
          // stamped after it, an escalation that is not the re-match's carried copy, any claim
          // — the answer refused a carrier with one). Decisions the re-match only carried
          // forward from before the answer come back with the snapshot.
          const [decidedSince] = (await tx.execute(sql`
            select 1 as hit from ${matchRuns} mr join ${discrepancies} d on d.match_run_id = mr.id and d.restaurant_id = mr.restaurant_id
             where mr.restaurant_id = ${restaurantId} and mr.invoice_id = ${payable}::uuid
               and ((d.resolved_at is not null and d.resolved_at > ${was.stamp}::timestamptz)
                    or exists (select 1 from ${auditLog} e
                                where e.restaurant_id = d.restaurant_id and e.entity_type = 'discrepancy' and e.entity_id = d.id
                                  and e.action = 'discrepancy.escalated' and e.at > ${was.stamp}::timestamptz
                                  and coalesce(e.after ->> 'carried', 'false') <> 'true')
                    or exists (select 1 from recovery_claims c where c.discrepancy_id = d.id and c.restaurant_id = d.restaurant_id))
             limit 1`)) as unknown as Array<{ hit: number }>;
          if (decidedSince) throw new TRPCError({ code: 'CONFLICT', message: 'decided' });
        }
        // an INCLUDED member never runs on its own: one that moved on can't come back exactly
        for (const m of before.members ?? []) {
          if (m.id === payable) continue;
          if (m.status && statusOf.get(m.id) !== m.status) throw new TRPCError({ code: 'CONFLICT', message: 'decided' });
        }
      }
      // restore EXACTLY the snapshot (an earlier answer's links stay as they were)
      for (const m of before.members ?? []) {
        if (m.paidWith) {
          await tx.execute(sql`
            update ${invoices}
               set ocr_payload = jsonb_set(coalesce(ocr_payload, '{}'::jsonb), '{raw,paidWith}', jsonb_build_object('invoiceId', ${m.paidWith}::text), true),
                   updated_at = now()
             where restaurant_id = ${restaurantId} and id = ${m.id}::uuid and jsonb_typeof(ocr_payload -> 'raw') = 'object'`);
        } else {
          await tx.execute(sql`
            update ${invoices}
               set ocr_payload = jsonb_set(ocr_payload, '{raw}', (ocr_payload -> 'raw') - 'paidWith'), updated_at = now()
             where restaurant_id = ${restaurantId} and id = ${m.id}::uuid and (ocr_payload -> 'raw') ? 'paidWith'`);
        }
        // Round 12 (#2): the carrier's own-document stamp the answer cleared comes back.
        if (m.duplicateOf) {
          await tx.execute(sql`
            update ${invoices}
               set ocr_payload = jsonb_set(ocr_payload, '{raw,duplicateOf}', ${JSON.stringify(m.duplicateOf)}::jsonb, true), updated_at = now()
             where restaurant_id = ${restaurantId} and id = ${m.id}::uuid and jsonb_typeof(ocr_payload -> 'raw') = 'object'`);
        }
        // Round 13 (#12): the group each member carried before (raw.carrierOf) comes back.
        if (exact) {
          await tx.execute(sql`
            update ${invoices}
               set ocr_payload = case when ${m.carrierOf ? JSON.stringify(m.carrierOf) : null}::jsonb is null
                                      then jsonb_set(ocr_payload, '{raw}', (ocr_payload -> 'raw') - ${CARRIER_OF_KEY})
                                      else jsonb_set(ocr_payload, ${`{raw,${CARRIER_OF_KEY}}`}::text[], ${m.carrierOf ? JSON.stringify(m.carrierOf) : null}::jsonb, true) end,
                   updated_at = now()
             where restaurant_id = ${restaurantId} and id = ${m.id}::uuid and jsonb_typeof(ocr_payload -> 'raw') = 'object'`);
        }
        // Round 13 (#1): the carrier's status comes back with its run (its re-match moved it).
        // Round 14 (N1): only from the matcher's own statuses — never over a read in progress
        // or any other hold.
        if (exact && m.id === payable && m.status) {
          await tx.execute(sql`
            update ${invoices} set status = ${m.status}, updated_at = now()
             where restaurant_id = ${restaurantId} and id = ${m.id}::uuid and status <> ${m.status}
               and status in ('matched', 'disputed')`);
        }
      }
      if (!before.members) {
        // a round-9/10 answer without a snapshot: release only what it marked
        const marked = after.paidWithInvoiceIds ?? [];
        if (marked.length > 0 && after.payableInvoiceId) {
          await tx.execute(sql`
            update ${invoices}
               set ocr_payload = jsonb_set(ocr_payload, '{raw}', (ocr_payload -> 'raw') - 'paidWith'), updated_at = now()
             where restaurant_id = ${restaurantId} and id in (${sql.join(marked.map((id) => sql`${id}::uuid`), sql`, `)})
               and ocr_payload -> 'raw' -> 'paidWith' ->> 'invoiceId' = ${after.payableInvoiceId}`);
        }
      }
      // Round 11 (L1): the totals an earlier version of the answer set aside are open again.
      const waived = after.waivedTotalMismatchIds ?? [];
      if (waived.length > 0) {
        await tx.execute(sql`
          update ${discrepancies}
             set resolution_status = 'open', resolved_by = null, resolved_at = null, resolution_note = null
           where restaurant_id = ${restaurantId} and id in (${sql.join(waived.map((id) => sql`${id}::uuid`), sql`, `)})
             and resolution_status = 'rejected'`);
      }
      // Round 12 (#3): the runs come back EXACTLY — the combined run goes, each member's
      // own run and findings (statuses, PO, receipt) are re-inserted as they were.
      let rematch: string[] = members;
      if (exact && memberList) {
        await tx.execute(sql`delete from ${matchRuns} where restaurant_id = ${restaurantId} and invoice_id in (${memberList})`);
        // Round 13 (#9): a row a snapshot points at may have gone since the answer (a
        // receipt, a re-read line, a product). Every such reference is ON DELETE SET NULL, so
        // it is nulled exactly as the database itself would have — the restore never fails.
        for (const run of before.runs ?? []) {
          await tx.execute(sql`insert into ${matchRuns} select * from jsonb_populate_record(null::match_runs, ${nullDangling(run, RUN_REFS)})`);
        }
        for (const f of before.findings ?? []) {
          const row = nullDangling(f, FINDING_REFS);
          try {
            // a savepoint: a decider whose user row is really gone (23503) is restored without
            // them, as ON DELETE SET NULL would have; any other error still fails the undo
            await tx.transaction(async (sp) => {
              await (sp as unknown as Database).execute(sql`insert into ${discrepancies} select * from jsonb_populate_record(null::discrepancies, ${row})`);
            });
          } catch (err) {
            if (!isForeignKeyViolation(err)) throw err;
            await tx.execute(sql`insert into ${discrepancies} select * from jsonb_populate_record(null::discrepancies, ${row} || '{"resolved_by": null}'::jsonb)`);
          }
        }
        // only an invoice that had no run of its own goes to the matcher (its own gates decide)
        // — never the page whose question this undo re-opens: before the answer it waited for
        // that question, unmatched, and so it does again (round 13 #7: exact, no stale stamp).
        const hadRun = new Set((before.runs ?? []).map((r) => (r as { invoice_id?: string }).invoice_id));
        // Round 14 (N2): nor a member the snapshot puts back "included" in another carrier — it
        // is never matched on its own (its job would only stamp it forever).
        const includedAgain = new Set((before.members ?? []).filter((m) => m.paidWith).map((m) => m.id));
        // Round 18 (F3): every page whose question this undo re-opens (the answered page and the
        // sibling pages it joined) waits for that question again, unmatched.
        const reopened = new Set([was.entity_id, ...(before.siblingFlags ?? []).map((f) => f.invoiceId)]);
        rematch = members.filter((id) => !hadRun.has(id) && !reopened.has(id) && !includedAgain.has(id));
      }
      const restore = before.flag && (PAGE_ONE_FLAGS as readonly string[]).includes(before.flag) ? before.flag : 'page_not_merged';
      await tx
        .update(ingestDocuments)
        .set({ error: restore, updatedAt: new Date() })
        .where(and(eq(ingestDocuments.restaurantId, restaurantId), eq(ingestDocuments.invoiceId, was.entity_id), eq(ingestDocuments.error, PAGE_CHECKED_TOGETHER)));
      // Round 18 (F3): each joined sibling page asks its own question again.
      for (const sf of before.siblingFlags ?? []) {
        const back = (PAGE_ONE_FLAGS as readonly string[]).includes(sf.flag) ? sf.flag : 'page_not_merged';
        await tx
          .update(ingestDocuments)
          .set({ error: back, updatedAt: new Date() })
          .where(and(eq(ingestDocuments.restaurantId, restaurantId), eq(ingestDocuments.invoiceId, sf.invoiceId), eq(ingestDocuments.error, PAGE_CHECKED_TOGETHER)));
      }
      // Round 13 (#7): an invoice restored exactly needs no re-match — the answer's pending
      // stamp goes (else the sweep would re-match the carrier alone over its restored run).
      const restored = members.filter((id) => !rematch.includes(id));
      if (restored.length > 0) {
        await tx.execute(sql`
          update ${invoices}
             set ocr_payload = jsonb_set(ocr_payload, '{raw}', (ocr_payload -> 'raw') - ${REMATCH_PENDING_KEY}), updated_at = now()
           where restaurant_id = ${restaurantId} and id in (${sql.join(restored.map((id) => sql`${id}::uuid`), sql`, `)})
             and (ocr_payload -> 'raw') ? ${REMATCH_PENDING_KEY}`);
      }
      await markRematchPending(tx, restaurantId, rematch);
      await tx.insert(auditLog).values({
        restaurantId,
        userId: args.userId,
        action: UNDONE_ACTION,
        entityType: 'invoice',
        entityId: doc.invoiceId,
        before: { flag: PAGE_CHECKED_TOGETHER } as never,
        after: { flag: restore, answerId: was.id, restored: before.members ?? null, restoredRuns: (before.runs ?? []).length, reopened: waived } as never,
      });
      return { invoiceId: doc.invoiceId, match: false, released: [] as string[], rematch };
    }
    if (!flag || !(PAGE_FLAGS as readonly string[]).includes(flag)) {
      throw new TRPCError({ code: 'CONFLICT', message: 'not_flagged' });
    }
    const invoiceId = doc.invoiceId;
    // The same locks settle/attach take: no decision, claim or credit note can
    // land on this invoice between the checks below and the retire.
    const [inv] = await tx
      .select({ id: invoices.id, status: invoices.status, invoiceNumber: invoices.invoiceNumber })
      .from(invoices)
      .where(and(eq(invoices.id, invoiceId), eq(invoices.restaurantId, restaurantId)))
      .limit(1)
      .for('update');
    if (!inv) throw documentNotFound();
    await tx.execute(sql`
      select d.id from ${discrepancies} d
      join ${matchRuns} r on r.id = d.match_run_id and r.restaurant_id = d.restaurant_id
      where d.restaurant_id = ${restaurantId} and r.invoice_id = ${invoiceId}
      for update of d`);

    if (action === 'delete_duplicate') {
      if (flag !== 'page_duplicate') throw new TRPCError({ code: 'CONFLICT', message: 'not_a_duplicate' });
      // Only a ONE-page invoice: never delete pages that are not the duplicate.
      const others = await tx
        .select({ id: ingestDocuments.id })
        .from(ingestDocuments)
        .where(
          and(
            eq(ingestDocuments.restaurantId, restaurantId),
            eq(ingestDocuments.invoiceId, invoiceId),
            eq(ingestDocuments.status, 'registered'),
            ne(ingestDocuments.id, doc.id),
          ),
        )
        .limit(1);
      const [recomposed] = await tx
        .select({ id: auditLog.id })
        .from(auditLog)
        .where(
          and(
            eq(auditLog.entityType, 'invoice'),
            eq(auditLog.entityId, invoiceId),
            eq(auditLog.restaurantId, restaurantId),
            eq(auditLog.action, PAGES_RECOMPOSED_ACTION),
          ),
        )
        .limit(1);
      if (others.length > 0 || recomposed) throw new DocumentError('multi_page');
      // Invoices the worker blanked as "a duplicate of THIS copy". Only the
      // in-cluster chain page the copy repeats (recorded by settle) takes the
      // number back and is matched; any other (an unrelated re-send) stays
      // blanked, its marker re-pointed at that keeper (round 5).
      const [self] = (await tx.execute(sql`
        select ocr_payload -> 'raw' -> 'pageRepeats' ->> 'invoiceId' as repeats
        from ${invoices} where id = ${invoiceId} and restaurant_id = ${restaurantId}`)) as unknown as Array<{ repeats: string | null }>;
      const repeats = self?.repeats ?? null;
      const blanked = (await tx.execute(sql`
        select id, ocr_payload from ${invoices}
        where restaurant_id = ${restaurantId} and id <> ${invoiceId}
          and ocr_payload -> 'raw' -> 'duplicateOf' ->> 'invoiceId' = ${invoiceId}
        order by id
        for update`)) as unknown as Array<{ id: string; ocr_payload: { raw?: Record<string, unknown> } | null }>;
      const keepers = blanked.filter((k) => k.id === repeats);
      const bystanders = blanked.filter((k) => k.id !== repeats);
      // Clear the flags on ALL its rows first (ON DELETE SET NULL clears invoice_id after the retire).
      await tx
        .update(ingestDocuments)
        .set({ status: 'duplicate', error: null, updatedAt: new Date() })
        .where(and(eq(ingestDocuments.restaurantId, restaurantId), eq(ingestDocuments.invoiceId, invoiceId)));
      const retired = await retireInvoice(tx, { restaurantId, invoiceId, absorbedInto: null, userId: args.userId });
      if (!retired.ok) throw retired.reason === 'not_found' ? documentNotFound() : new DocumentError(retired.reason);
      const released: string[] = [];
      for (const k of keepers) {
        const raw = { ...(k.ocr_payload?.raw ?? {}) };
        const dup = raw.duplicateOf as { invoiceNumber?: string } | undefined;
        delete raw.duplicateOf;
        await tx
          .update(invoices)
          .set({
            invoiceNumber: dup?.invoiceNumber ?? inv.invoiceNumber ?? null,
            ocrPayload: { ...(k.ocr_payload ?? {}), raw } as never,
            updatedAt: new Date(),
          })
          .where(and(eq(invoices.id, k.id), eq(invoices.restaurantId, restaurantId)));
        await tx.insert(auditLog).values({
          restaurantId,
          userId: args.userId,
          action: 'document.duplicate_marker_moved',
          entityType: 'invoice',
          entityId: k.id,
          before: { duplicateOf: invoiceId } as never,
          after: { invoiceNumber: dup?.invoiceNumber ?? inv.invoiceNumber ?? null } as never,
        });
        released.push(k.id);
      }
      for (const o of bystanders) {
        if (keepers.length === 0) continue; // nothing to point at: left as it is
        const raw = { ...(o.ocr_payload?.raw ?? {}) };
        raw.duplicateOf = { ...(raw.duplicateOf as Record<string, unknown>), invoiceId: keepers[0]!.id };
        await tx
          .update(invoices)
          .set({ ocrPayload: { ...(o.ocr_payload ?? {}), raw } as never, updatedAt: new Date() })
          .where(and(eq(invoices.id, o.id), eq(invoices.restaurantId, restaurantId)));
      }
      return { invoiceId: null, match: false, released };
    }

    if (action === 'checked_together') {
      if (!(PAGE_ONE_FLAGS as readonly string[]).includes(flag)) throw new TRPCError({ code: 'CONFLICT', message: 'not_comparable' });
      // Round 9 (N4): ONE invoice stays payable. Round 10 (P9): the pair is the page's
      // invoice and its LIKELIEST head (raw.pageOf.invoiceId — what every compare shows).
      const [pair] = (await tx.execute(sql`
        select ocr_payload -> 'raw' -> 'pageOf' ->> 'invoiceId' as head,
               coalesce(ocr_payload -> 'raw' -> 'pageOf' -> 'invoiceIds', '[]'::jsonb) as heads
          from ${invoices} where id = ${invoiceId} and restaurant_id = ${restaurantId}`)) as unknown as Array<{ head: string | null; heads: unknown }>;
      const recorded = [pair?.head, ...(Array.isArray(pair?.heads) ? (pair!.heads as unknown[]) : [])].filter((h): h is string => typeof h === 'string');
      if (recorded.length === 0) throw new TRPCError({ code: 'CONFLICT', message: 'not_comparable' });
      // Round 11 (M6): the compare page shows EVERY recorded head; the person answers for
      // the one they compared with (default: the likeliest). Never an unrecorded invoice.
      if (args.withInvoiceId && !recorded.includes(args.withInvoiceId)) throw new TRPCError({ code: 'BAD_REQUEST', message: 'payable_required' });
      const head = args.withInvoiceId ?? recorded[0]!;
      const payable = args.payableInvoiceId;
      if (!payable) throw new TRPCError({ code: 'BAD_REQUEST', message: 'payable_required' });
      // Round 10 (P4/Q4): ONE group. Any invoice already "included in" one of the pair,
      // or that one of the pair is included in, joins it — and every member is
      // re-pointed to the carrier picked now (order-independent: exactly one payable).
      // Round 11 (L3): the members are LOCKED in id order and the group is re-read inside
      // the lock until it is stable — two answers at once never build on a stale group.
      const groupOf = (seed: string[]) => groupOfInvoices(tx, restaurantId, seed);
      const lockAll = async (ids: string[]) => {
        await tx.execute(sql`
          select id from ${invoices}
           where restaurant_id = ${restaurantId} and id in (${sql.join(ids.map((id) => sql`${id}::uuid`), sql`, `)})
           order by id for update`);
      };
      let memberIds = [invoiceId, head].sort();
      await lockAll(memberIds);
      for (let i = 0; i < 6; i++) {
        const next = await groupOf(memberIds);
        if (next.length === memberIds.length && next.every((id, k) => id === memberIds[k])) break;
        memberIds = next;
        await lockAll(memberIds);
      }
      // Round 17 (MINOR): the payable's lines fall short only because a sibling page of the same
      // document is still open (answering the last page first) — that page joins the group.
      // Round 18 (F1): only when the joined group is then covered EXACTLY (printed total covers
      // every line, no line short) — a page of ANOTHER document recorded with the same head
      // never rides in on a short-total acceptance.
      let joined: string[] = [];
      if ((await carrierCoverage(tx, restaurantId, memberIds)).get(payable)?.linesShort) {
        const siblings = await openSiblingPages(tx, restaurantId, memberIds, payable);
        if (siblings.length > 0) {
          const beforeSiblings = memberIds;
          memberIds = [...new Set([...memberIds, ...siblings])].sort();
          await lockAll(memberIds);
          for (let i = 0; i < 6; i++) {
            const next = await groupOf(memberIds);
            if (next.length === memberIds.length && next.every((id, k) => id === memberIds[k])) break;
            memberIds = next;
            await lockAll(memberIds);
          }
          const w = (await carrierCoverage(tx, restaurantId, memberIds)).get(payable);
          if (!w?.ok || w.linesShort) memberIds = beforeSiblings;
          else joined = siblings.filter((id) => memberIds.includes(id));
        }
      }
      const memberList = sql.join(memberIds.map((id) => sql`${id}::uuid`), sql`, `);
      const rows = (await tx.execute(sql`
        select i.id::text as id, i.status, i.supplier_id::text as supplier_id, i.invoice_number,
               -- round 16 (#1) / round 17: its OWN printed subtotal + VAT don't make its printed total —
               -- read from the header AS IT IS NOW (a person's correction counts; the OCR's stale
               -- check codes never decide), and allowing the charges printed after VAT (a deposit
               -- a person marked "not a product", ocr_payload.chargeLineIds) as checks.ts does.
               -- No VAT-ratio test: the rate depends on the date (17% before 2025) and on exempt
               -- lines, and the engine's VAT_MISMATCH reports a VAT that doesn't fit, as for one page.
               (i.total_excl_vat is not null and i.vat_amount is not null and i.total_incl_vat is not null
                and abs(i.total_excl_vat + i.vat_amount - i.total_incl_vat) > ${sql.raw(String(OWN_TOTAL_TOLERANCE_ILS))}
                and not (
                  -- round 18 (F4): charges explain the total only when they sit OUTSIDE the subtotal
                  -- (the document's other lines alone make it, ±₪1 as the OCR subtotal check)
                  abs(i.total_excl_vat + i.vat_amount + ch.charges - i.total_incl_vat) <= ${sql.raw(String(OWN_TOTAL_TOLERANCE_ILS))}
                  and abs(gl.lines - ch.charges - i.total_excl_vat) <= ${sql.raw(String(GROUP_LINES_SHORT_TOLERANCE_ILS))})) as own_totals_open,
               i.ocr_payload -> 'raw' -> 'paidWith' ->> 'invoiceId' as paid_with,
               (i.ocr_payload -> 'raw' -> 'duplicateOf') is not null as dup_stamp,
               i.ocr_payload -> 'raw' -> 'duplicateOf' ->> 'invoiceId' as dup_of,
               i.ocr_payload -> 'raw' -> 'duplicateOf' as dup_json,
               -- round 14 (N4/N5/M3): the one hold rule (documents/holds.ts), shared with the re-match
               ${pageOnHoldSql('i', sql`array[${sql.join(memberIds.map((id) => sql`${id}::uuid`), sql`, `)}]::uuid[]`, sql`${payable}::uuid`)} as on_hold,
               i.ocr_payload -> 'raw' -> ${CARRIER_OF_KEY} as carrier_of,
               exists (select 1 from ${matchRuns} mr join ${discrepancies} d on d.match_run_id = mr.id and d.restaurant_id = mr.restaurant_id
                        where mr.invoice_id = i.id and mr.restaurant_id = i.restaurant_id
                          and d.type = 'DUPLICATE_INVOICE' and d.resolution_status in ('open', 'escalated', 'accepted')) as dup_finding
          from ${invoices} i
          cross join lateral (select coalesce(sum(cl.line_total), 0) as charges from invoice_lines cl
                               where cl.invoice_id = i.id
                                 and coalesce(i.ocr_payload -> 'chargeLineIds', '[]'::jsonb) ? cl.id::text) ch
          cross join (select coalesce(sum(gl.line_total), 0) as lines from invoice_lines gl join ${invoices} gi on gi.id = gl.invoice_id
                       where gi.restaurant_id = ${restaurantId} and gi.id in (${memberList})) gl
         where i.restaurant_id = ${restaurantId} and i.id in (${memberList})
         order by i.id`)) as unknown as Array<{
        id: string;
        status: string;
        supplier_id: string | null;
        invoice_number: string | null;
        own_totals_open: boolean;
        paid_with: string | null;
        dup_stamp: boolean;
        dup_of: string | null;
        dup_json: unknown;
        on_hold: boolean;
        carrier_of: unknown;
        dup_finding: boolean;
      }>;
      const pairRows = rows.filter((r) => r.id === invoiceId || r.id === head);
      if (pairRows.length < 2) throw new TRPCError({ code: 'CONFLICT', message: 'not_comparable' });
      // the payable is one of the pair — or the invoice the head is already included in
      if (!rows.some((r) => r.id === payable)) throw new TRPCError({ code: 'BAD_REQUEST', message: 'payable_required' });
      // Round 10 (P7): never across suppliers.
      const suppliers = new Set(rows.map((r) => r.supplier_id).filter(Boolean));
      if (suppliers.size > 1) throw new TRPCError({ code: 'CONFLICT', message: 'not_comparable' });
      // Round 10 (P6): never while either is being re-read (its invoice may still change).
      if (pairRows.some((r) => r.status === 'ocr_pending')) throw new TRPCError({ code: 'CONFLICT', message: 'reocr_pending' });
      // Round 10 (P5): a known duplicate is never folded into a payable invoice (it would
      // hide as a calm "included" row while its copy is paid again). Round 11 (M2): a
      // stamp pointing at a page of THIS document (a member or a recorded head — a
      // continuation repeating its own page 1's number) is a repeat, not a duplicate.
      const inDocument = new Set([...memberIds, ...recorded]);
      const realDuplicate = (r: (typeof rows)[number]) => r.dup_finding || (r.dup_stamp && !(r.dup_of && inDocument.has(r.dup_of)));
      if (rows.some(realDuplicate)) throw new TRPCError({ code: 'CONFLICT', message: 'duplicate_on_file' });
      // Round 13 (#3): a page still held for a person (its read failed, it waits for review,
      // or for a product link) is never folded into the carrier's match — its lines would be
      // matched before that person answered. Except a stamp naming a page of this group (#2):
      // the one review this answer itself settles.
      if (rows.some((r) => r.on_hold)) throw new TRPCError({ code: 'CONFLICT', message: 'member_on_hold' });
      if (rows.some((r) => r.status === 'paid' && r.id !== payable)) throw new TRPCError({ code: 'CONFLICT', message: 'already_paid' });
      // Round 15 (M5 a): one document prints ONE number. Pages that print two different ones
      // are two documents (or a misread) — never folded together, whose number would the
      // accounting export book? A person fixes the number first.
      // Round 16 (#4): compared as settle compares them (canonicalInvoiceNumber: no spaces or
      // dashes, no case, no leading zeros) — 'B-100' and 'B 100' are one number.
      const numbers = new Set(rows.map((r) => canonicalInvoiceNumber(r.invoice_number)).filter((n): n is string => !!n));
      if (numbers.size > 1) throw new TRPCError({ code: 'CONFLICT', message: 'numbers_differ' });
      const marked = memberIds.filter((id) => id !== payable);
      const markedList = sql.join(marked.map((id) => sql`${id}::uuid`), sql`, `);
      // Round 12 (#3/#9): the carrier is matched again on the whole document and its undo
      // must be exact — so never a carrier already signed off or paid (its re-match would be
      // skipped: the included pages' lines would be matched nowhere), nor one a credit claim
      // hangs on (the re-match keeps that run).
      const carrierRow = rows.find((r) => r.id === payable)!;
      if (isInvoiceRematchLocked(carrierRow.status)) throw new TRPCError({ code: 'CONFLICT', message: 'already_paid' });
      // Round 16 (#1): on a page that is not the payable, totals that don't add up are partial
      // (holds.ts); on the payable they ARE the document's — released and matched, a misread
      // total would be booked (and exported) as printed.
      if (carrierRow.own_totals_open) throw new TRPCError({ code: 'CONFLICT', message: 'carrier_totals_unreconciled' });
      const [claimOnCarrier] = (await tx.execute(sql`
        select 1 as hit from ${matchRuns} mr join ${discrepancies} d on d.match_run_id = mr.id and d.restaurant_id = mr.restaurant_id
         where mr.restaurant_id = ${restaurantId} and mr.invoice_id = ${payable}::uuid
           and exists (select 1 from recovery_claims c where c.discrepancy_id = d.id and c.restaurant_id = d.restaurant_id)
         limit 1`)) as unknown as Array<{ hit: number }>;
      if (claimOnCarrier) throw new TRPCError({ code: 'CONFLICT', message: 'decided' });
      // Round 11 (L1) / round 12 (#4): the included invoices' own runs go (their lines are
      // matched with the carrier's) — never one a PERSON decided on (the codebase's one rule:
      // resolved by a person, escalated, or a claim on it). An engine auto-approval is not
      // a decision and never blocks.
      const [decided] = (await tx.execute(sql`
        select 1 as hit from ${matchRuns} mr join ${discrepancies} d on d.match_run_id = mr.id and d.restaurant_id = mr.restaurant_id
         where mr.restaurant_id = ${restaurantId} and mr.invoice_id in (${markedList}) and ${A_PERSONS_DECISION}
         limit 1`)) as unknown as Array<{ hit: number }>;
      if (decided) throw new TRPCError({ code: 'CONFLICT', message: 'decided' });
      // Round 12 (#8): the carrier is the page that prints the DOCUMENT total — its printed
      // total (before VAT) covers every line of the group (±₪0.10, the engine's rounding
      // allowance). Otherwise its match would read a phantom TOTAL_MISMATCH. The person may
      // still pick a smaller carrier, but only by saying so (acceptShortTotal).
      const covered = (await carrierCoverage(tx, restaurantId, memberIds)).get(payable);
      // Round 16 (#2): the other direction — the document's lines fall short of the total it
      // prints: a line under-read or missed. Never acceptable (its match would book the
      // misread as a TOTAL_MISMATCH leak); a person fixes the lines first.
      if (covered?.linesShort) throw new TRPCError({ code: 'CONFLICT', message: 'group_lines_short' });
      if (!covered?.ok && !args.acceptShortTotal) throw new TRPCError({ code: 'CONFLICT', message: 'carrier_total_short' });
      // Round 11 (M3) + round 12 (#2/#3): the exact prior state of every member — its link,
      // its status, the carrier's own-document stamp, and every member's run and findings
      // as stored. The undo restores THIS, in one transaction.
      const snapRuns = (await tx.execute(sql`
        select to_jsonb(mr) as row from ${matchRuns} mr where mr.restaurant_id = ${restaurantId} and mr.invoice_id in (${memberList})`)) as unknown as Array<{ row: unknown }>;
      const snapFindings = (await tx.execute(sql`
        select to_jsonb(d) as row from ${discrepancies} d join ${matchRuns} mr on mr.id = d.match_run_id and mr.restaurant_id = d.restaurant_id
         where mr.restaurant_id = ${restaurantId} and mr.invoice_id in (${memberList})`)) as unknown as Array<{ row: unknown }>;
      // Round 12 (#2): a carrier stamped as a "duplicate" of one of this document's own pages
      // (a continuation repeating its page 1's number) is the same document: the stamp goes
      // (else its re-match waits for review forever) and comes back on undo.
      // Round 13 (#4): only a stamp naming a page OF THIS GROUP is the same document (the rule
      // buildMatchInput uses). One naming a recorded head outside the group stays — its
      // DUPLICATE_INVOICE against that still-payable invoice must not be lost.
      const ownStamp = Boolean(carrierRow.dup_stamp && carrierRow.dup_of && memberIds.includes(carrierRow.dup_of));
      // The OCR held the carrier ('parsed') for that stamp; when it was the ONLY reason on
      // record (no other review reason, not a failed read), the person's answer settles it:
      // the carrier goes to the matcher like any read invoice. Any other reason keeps it held.
      // Round 14 (N5): likewise a carrier parked 'parsed' only for its page-level checks (or its
      // own-document stamp): not on hold, so the answer releases it to the matcher.
      const releaseFromReview = carrierRow.status === 'parsed' && !carrierRow.on_hold;
      const snapshot = rows.map((r) => ({
        id: r.id,
        paidWith: r.paid_with,
        status: r.status,
        ...(r.id === payable && ownStamp ? { duplicateOf: r.dup_json } : {}),
        ...(r.id === payable && releaseFromReview ? { releasedFromReview: true } : {}),
        carrierOf: Array.isArray(r.carrier_of) ? (r.carrier_of as string[]) : null,
      }));
      await tx.execute(sql`
        update ${invoices}
           set ocr_payload = coalesce(ocr_payload, '{}'::jsonb) || jsonb_build_object('raw',
                 coalesce(ocr_payload -> 'raw', '{}'::jsonb) || jsonb_build_object('paidWith', jsonb_build_object('invoiceId', ${payable}::text))),
               updated_at = now()
         where restaurant_id = ${restaurantId} and id in (${markedList})`);
      // the carrier itself is payable — never "included" in anything. Round 13 (#12): it
      // records the group by id (raw.carrierOf), so the matcher reads members by key, never
      // by scanning every invoice of the restaurant; no included invoice carries a group.
      await tx.execute(sql`
        update ${invoices}
           set ocr_payload = jsonb_set(ocr_payload, '{raw}', (ocr_payload -> 'raw') - ${CARRIER_OF_KEY}), updated_at = now()
         where restaurant_id = ${restaurantId} and id in (${markedList}) and (ocr_payload -> 'raw') ? ${CARRIER_OF_KEY}`);
      await tx.execute(sql`
        update ${invoices}
           set ocr_payload = jsonb_set(ocr_payload, '{raw}',
                 ((ocr_payload -> 'raw') - 'paidWith') || jsonb_build_object(${CARRIER_OF_KEY}::text, ${JSON.stringify(marked)}::jsonb)),
               updated_at = now()
         where restaurant_id = ${restaurantId} and id = ${payable}::uuid and jsonb_typeof(ocr_payload -> 'raw') = 'object'`);
      if (ownStamp || releaseFromReview) {
        await tx.execute(sql`
          update ${invoices}
             set ocr_payload = case when ${ownStamp} then jsonb_set(ocr_payload, '{raw}', (ocr_payload -> 'raw') - 'duplicateOf') else ocr_payload end,
                 status = case when ${releaseFromReview} then 'matched' else status end,
                 updated_at = now()
           where restaurant_id = ${restaurantId} and id = ${payable}::uuid`);
      }
      // Round 11 (L1): one document, one match — the included invoices' runs go; the carrier
      // is re-matched on the document's real lines (buildMatchInputForInvoice), so no
      // page-level TOTAL_MISMATCH ever arises. Round 12 (#9): the re-match is stamped here,
      // in the transaction, and the sweep retries it until it ran.
      await tx.execute(sql`delete from ${matchRuns} where restaurant_id = ${restaurantId} and invoice_id in (${markedList})`);
      await markRematchPending(tx, restaurantId, [payable]);
      await tx
        .update(ingestDocuments)
        .set({ error: PAGE_CHECKED_TOGETHER, updatedAt: new Date() })
        .where(and(eq(ingestDocuments.restaurantId, restaurantId), eq(ingestDocuments.invoiceId, invoiceId), eq(ingestDocuments.error, flag)));
      // Round 18 (F3): a sibling page that joined (openSiblingPages) is answered by THIS answer —
      // its own open question closes with it (else a later "separate" on it would change
      // nothing: its page stays included), and its flag comes back on undo.
      const siblingFlags: Array<{ invoiceId: string; flag: string }> = [];
      if (joined.length > 0) {
        const one = sql`array[${sql.join(PAGE_ONE_FLAGS.map((f) => sql`${f}::text`), sql`, `)}]::text[]`;
        const closed = (await tx.execute(sql`
          with prior as (
            select d.id, d.invoice_id::text as invoice_id, d.error from ${ingestDocuments} d
             where d.restaurant_id = ${restaurantId} and d.invoice_id in (${sql.join(joined.map((id) => sql`${id}::uuid`), sql`, `)})
               and d.error = any(${one})
             for update)
          update ${ingestDocuments} d set error = ${PAGE_CHECKED_TOGETHER}, updated_at = now()
            from prior where d.id = prior.id
          returning prior.invoice_id, prior.error`)) as unknown as Array<{ invoice_id: string; error: string }>;
        for (const c of closed) siblingFlags.push({ invoiceId: c.invoice_id, flag: c.error });
      }
      const [stamp] = (await tx.execute(sql`select clock_timestamp()::text as at`)) as unknown as Array<{ at: string }>;
      await tx.insert(auditLog).values({
        restaurantId,
        userId: args.userId,
        action: CHECKED_TOGETHER_ACTION,
        entityType: 'invoice',
        entityId: invoiceId,
        before: {
          flag,
          members: snapshot,
          runs: snapRuns.map((r) => r.row),
          findings: snapFindings.map((r) => r.row),
          ...(siblingFlags.length > 0 ? { siblingFlags } : {}),
        } satisfies TogetherSnapshot as never,
        after: {
          flag: PAGE_CHECKED_TOGETHER,
          payableInvoiceId: payable,
          withInvoiceId: head,
          memberIds,
          paidWithInvoiceIds: marked,
          stampedAt: stamp!.at,
          ...(covered?.ok ? {} : { acceptedShortTotal: true }),
          ...(siblingFlags.length > 0 ? { siblingIds: siblingFlags.map((f) => f.invoiceId) } : {}),
        } as never,
      });
      return { invoiceId, match: false, released: [] as string[], rematch: [payable] };
    }

    if (action === 'close_unreadable') {
      if (flag !== 'page_unreadable') throw new TRPCError({ code: 'CONFLICT', message: 'not_unreadable' });
      await tx
        .update(ingestDocuments)
        .set({ error: PAGE_UNREADABLE_CLOSED, updatedAt: new Date() })
        .where(and(eq(ingestDocuments.restaurantId, restaurantId), eq(ingestDocuments.invoiceId, invoiceId), eq(ingestDocuments.error, 'page_unreadable')));
      await tx.insert(auditLog).values({
        restaurantId,
        userId: args.userId,
        action: 'document.page_unreadable_closed',
        entityType: 'invoice',
        entityId: invoiceId,
        before: { flag } as never,
        after: { flag: PAGE_UNREADABLE_CLOSED } as never,
      });
      return { invoiceId, match: false, released: [] as string[] };
    }

    // separate: every row of this invoice carries the decision.
    await tx
      .update(ingestDocuments)
      .set({ error: PAGE_SEPARATE, updatedAt: new Date() })
      .where(and(eq(ingestDocuments.restaurantId, restaurantId), eq(ingestDocuments.invoiceId, invoiceId)));
    await tx.insert(auditLog).values({
      restaurantId,
      userId: args.userId,
      action: PAGE_SEPARATED_ACTION,
      entityType: 'invoice',
      entityId: invoiceId,
      before: { flag } as never,
      after: { flag: PAGE_SEPARATE } as never,
    });
    const [run] = await tx
      .select({ id: matchRuns.id })
      .from(matchRuns)
      .where(and(eq(matchRuns.restaurantId, restaurantId), eq(matchRuns.invoiceId, invoiceId)))
      .limit(1);
    return { invoiceId, match: !run && inv.status === 'matched', released: [] as string[] };
  });
  const toMatch = [...(out.match && out.invoiceId ? [out.invoiceId] : []), ...out.released];
  for (const id of toMatch) {
    try {
      await (deps.enqueueMatch ?? enqueueMatchInvoice)({ restaurantId, invoiceId: id });
    } catch (err) {
      console.warn(`[documents] failed to enqueue match for invoice=${id}`, err);
    }
  }
  // Round 11 (L1): a "checked together" group (or its undo) is matched afresh.
  for (const id of (out as { rematch?: string[] }).rematch ?? []) {
    try {
      await (deps.enqueueMatch ?? enqueueMatchInvoice)({ restaurantId, invoiceId: id, rematch: true });
    } catch (err) {
      console.warn(`[documents] failed to enqueue the re-match for invoice=${id}`, err);
    }
  }
  return { invoiceId: out.invoiceId, action };
}
