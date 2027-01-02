import { TRPCError } from '@trpc/server';
import {
  and,
  creditNotes,
  eq,
  inArray,
  recoveryClaims,
  recoveryEvents,
  sql,
  type Database,
  type RecoveryStatus,
} from '@restomatch/db';
import { creditNoteDocumentSql, creditNoteRecordedSql, TOLERATED_SQL } from '@restomatch/charts';
import { normalizeInvoiceNumber } from '../match/buildMatchInput';
import { claimBasis } from './owed';
import { isCappedAway } from './cappedAway';
import { awaitingDocument, claimVatOf, closableClaims, creditValueAgorot, DOCUMENT_ARRIVED_NOTE, documentArrived, LINE_OFFSET_NOTE, lineClaimsOf, type AwaitingDocument } from './creditUse';
import { assertSupplierOwned } from '../tenant';
import { appError } from '../errors';
import { HELD_FOR_RECEIPTS_KEY } from '@restomatch/charts';
import { CLAIM_ANSWER_DAYS, NEVER_CLAIMABLE_TYPES } from '../lib/claims';
import { CHASE_STATUSES, REMIND_EVERY_CALENDAR_DAYS, awaitingChaseSql, pastAnswerWindowSql } from './overdue';
import {
  AWAITING_SUPPLIER,
  CREDITABLE,
  OPEN_STATUSES,
  ageingBucket,
  allocateCredit,
  canTransition,
  edgeRequiresReason,
  nextEdges,
  type RecoveryEdge,
  stampFor,
  type AgeingBucket,
} from './lifecycle';

/**
 * "₪ back" tracker — the money side of a claim, in INTEGER AGOROT.
 *
 * A claim is materialised from every discrepancy the team accepted to claim
 * back (resolution accepted/resolved) that counts as leak under the hero's
 * rules (warn/block, not a NEVER_CLAIMABLE_TYPES type). Its amount is
 * |delta| parsed from NUMERIC at the boundary (`round(abs(x)*100)::bigint`),
 * capped per invoice at the invoice total like the hero and the claim letter,
 * so "claimed ₪" here never exceeds what the hero calls claimed.
 */

type Row = Record<string, unknown>;
const rowsOf = (res: unknown): Row[] => (Array.isArray(res) ? (res as Row[]) : ((res as { rows?: Row[] }).rows ?? []));
const int = (v: unknown): number => (v == null ? 0 : Number(v));
const isoOrNull = (v: unknown): string | null =>
  v == null ? null : v instanceof Date ? v.toISOString() : new Date(String(v)).toISOString();

const notFound = (what: string) => new TRPCError({ code: 'NOT_FOUND', message: `${what} not found` });

type SQL = ReturnType<typeof sql>;

const NEVER_CLAIMABLE_SQL = sql.join(
  NEVER_CLAIMABLE_TYPES.map((t) => sql`${t}`),
  sql`, `,
);
/**
 * Still an accepted leak line — the "no longer accepted" write-off / re-open rule.
 * Unchanged by the owner's decisions of 31.10 and 02.01.2027, so a never-claimable claim is never
 * swept by it (that one has its own, narrower rule: NEVER_CLAIMABLE_WRITE_OFF).
 */
const ACCEPTED_FILTER = sql`d.severity IN ('warn','block')
  AND d.type NOT IN ('PRICE_LOWER','UNORDERED_ARRIVAL')
  AND d.resolution_status IN ('accepted','resolved')`;
/**
 * A NEW claim is made only for this: accepted AND not a never-claimable type (lib/claims, owner 31.10)
 * AND not a tolerance row the engine auto-approved (charts TOLERATED_SQL: accepted by an engine
 * rule, no person — the system decision `tolerate`, DECISION_RULES → waive; owner M7, 7.11). The same rule as
 * lib/claims' claimableLines, so a letter never asks for more than the stored claim. Existing
 * claims on such rows are left as they are (a data fix needs a report + approval, decision 24).
 */
const CLAIMABLE_FILTER = sql`${ACCEPTED_FILTER} AND d.type NOT IN (${NEVER_CLAIMABLE_SQL})
  AND NOT ${TOLERATED_SQL}`;
/** The discrepancy (alias d) is a type never asked back from a supplier. */
export const NEVER_CLAIMABLE_TYPE_SQL = sql`d.type IN (${NEVER_CLAIMABLE_SQL})`;

/**
 * Overdue, in the restaurant's CALENDAR days (alias c = claim, tz = its time zone):
 * waiting more than OVERDUE_DAYS whole days since the letter (or the claim). The
 * tracker badge, the reminder job and the web countdown (recovery/logic: Israel
 * days) all use this one rule, so they can never be a day apart.
 */
export function overdueSql(now: Date, tz: SQL): SQL {
  // AU-03: the boundary lives in recovery/overdue.ts (TS + SQL twins of one rule).
  return pastAnswerWindowSql(now, tz);
}

/** Event note of the narrow never-claimable write-off (owner 31.10). */
export const NEVER_CLAIMABLE_NOTE = 'auto: type never claimable (owner 31.10)';

/** Event note marking a claim the system wrote off because its discrepancy is no longer accepted. */
export const AUTO_WRITE_OFF_NOTE = 'auto: discrepancy no longer accepted';

/**
 * Serialises claim bookkeeping per restaurant (syncClaims, re-match release):
 * held to the end of the caller's transaction.
 */
export async function lockRecovery(db: Database, restaurantId: string): Promise<void> {
  await db.execute(sql`select pg_advisory_xact_lock(hashtext(${'recovery:' + restaurantId}))`);
}

/**
 * A system write-off: the note AND no actor (a person's transition always
 * carries their id, so typing the note by hand does not make it "system").
 */
const SYSTEM_WRITE_OFF = sql`(e.to_status = 'written_off' AND e.note = ${AUTO_WRITE_OFF_NOTE} AND e.actor_id IS NULL)`;

/**
 * THE rule for "this claim carries no money history" (claim alias `c`): no
 * money, no letter / acknowledgement / credit ever, and no event beyond
 * "claimed" and system write-offs / re-opens — a claim that went letter_sent →
 * written_off → claimed still has history. A re-match may release (delete) such
 * a claim; any other claim locks the invoice's match and its lines. One
 * predicate for releaseClaimsForRematch and the invoice page's line lock
 * (invoiceHasClaimHistory), so the two never disagree.
 */
export function claimReleasableSql(restaurantId: string) {
  return sql`(c.credited_agorot = 0
    AND c.letter_sent_at IS NULL AND c.acknowledged_at IS NULL AND c.credited_at IS NULL
    AND c.status IN ('claimed', 'written_off')
    AND NOT EXISTS (
      SELECT 1 FROM recovery_events e
      WHERE e.claim_id = c.id AND e.restaurant_id = ${restaurantId}
        AND NOT (
          (e.to_status = 'claimed' AND (e.from_status IS NULL OR e.actor_id IS NULL))
          OR ${SYSTEM_WRITE_OFF}
          -- The system's never-claimable write-off (owner 31.10, MISSING_ON_INVOICE…)
          -- is no person's history either (round 9). SYSTEM_WRITE_OFF itself stays
          -- as it is: toReopen re-opens only an AUTO write-off.
          OR (e.to_status = 'written_off' AND e.note = ${NEVER_CLAIMABLE_NOTE} AND e.actor_id IS NULL
              -- defence in depth (round 10): only on a finding of a never-claimable type
              AND EXISTS (SELECT 1 FROM discrepancies dd
                          WHERE dd.id = c.discrepancy_id AND dd.restaurant_id = ${restaurantId}
                            AND dd.type IN (${NEVER_CLAIMABLE_SQL})))
        )
    ))`;
}

/**
 * A finding's run is one its invoice is HELD to replace: the invoice waits for a
 * receipt still being counted that this run is not on (aliases `i` invoices,
 * `mr` match_runs). syncClaims files no claim there (the hold released them; the
 * count's run follows), and the tracker shows such findings as "waiting for the
 * count" (heldForCountTotals) — one predicate for both.
 */
function heldRunSql(restaurantId: string) {
  return sql`EXISTS (
    SELECT 1 FROM goods_receipts hg
    WHERE hg.restaurant_id = ${restaurantId}
      AND hg.status = 'pending'
      AND (i.ocr_payload -> 'raw' -> ${sql.raw(`'${HELD_FOR_RECEIPTS_KEY}'`)}) @> jsonb_build_array(hg.id::text)
      AND mr.gr_id IS DISTINCT FROM hg.id
  )`;
}

/**
 * The claims syncClaims would file — `WITH claimed …, cand …` (claim alias `c`
 * over cand): each claimable, unclaimed finding with its share of the
 * invoice's cap (total incl. VAT minus what is already claimed, in finding
 * order). `held` picks the findings on runs their invoice is held to replace
 * (heldRunSql) instead of the rest — so the tracker's "waiting for the count"
 * figure is exactly what the sync would file once the hold ends (round 10).
 */
function claimCandidatesSql(restaurantId: string, held: boolean, scope: { inScope: SQL; actorId: string | null } = { inScope: sql`TRUE`, actorId: null }) {
  return sql`
    WITH claimed AS (
      -- Agorot already claimed per invoice: new claims only get what is left of
      -- the cap. A written-off claim that never received money holds none of it.
      SELECT invoice_id, SUM(amount_agorot) AS agorot
      FROM recovery_claims
      WHERE restaurant_id = ${restaurantId} AND invoice_id IS NOT NULL
        AND NOT (status = 'written_off' AND credited_agorot = 0)
      GROUP BY invoice_id
    ),
    cand AS (
      SELECT
        d.id AS discrepancy_id,
        i.id AS invoice_id,
        i.supplier_id,
        COALESCE(d.resolved_at, d.created_at) AS claimed_at,
        -- The decider owns the claim: the explicit actor (materializeClaims),
        -- else whoever decided the discrepancy — never whoever ran the sync.
        COALESCE(${scope.actorId}::uuid, d.resolved_by) AS created_by,
        round(abs(d.delta_amount) * 100)::bigint AS raw_agorot,
        GREATEST(0, round(COALESCE(i.total_incl_vat, 0) * 100)::bigint - COALESCE(cl.agorot, 0)) AS cap_agorot,
        SUM(round(abs(d.delta_amount) * 100)::bigint) OVER (
          PARTITION BY i.id ORDER BY d.created_at, d.id
        ) AS cum_agorot
      FROM discrepancies d
      JOIN match_runs mr ON mr.id = d.match_run_id AND mr.restaurant_id = ${restaurantId}
      JOIN invoices i ON i.id = mr.invoice_id AND i.restaurant_id = ${restaurantId}
      LEFT JOIN claimed cl ON cl.invoice_id = i.id
      WHERE d.restaurant_id = ${restaurantId}
        AND d.delta_amount IS NOT NULL
        AND ${CLAIMABLE_FILTER}
        AND NOT EXISTS (SELECT 1 FROM recovery_claims rc WHERE rc.discrepancy_id = d.id)
        -- #216 round 8: not on a run its invoice is HELD to replace (held for a
        -- receipt still being counted that this run is not on): the hold released
        -- its bare claims, and a claim filed now would block the count's run.
        -- The tracker shows these as "waiting for the count" (heldForCountTotals).
        AND ${held ? sql`` : sql`NOT`} ${heldRunSql(restaurantId)}
        AND ${scope.inScope}
    )`;
}

/** A candidate's claim amount (agorot): its |Δ|, capped by what is left of the invoice's cap. */
const CLAIM_AMOUNT_SQL = sql`LEAST(c.raw_agorot, GREATEST(0, c.cap_agorot - (c.cum_agorot - c.raw_agorot)))`;

/** The claimable ₪ the tracker does not file while its invoice waits for a count (integer agorot). */
export async function heldForCountTotals(db: Database, restaurantId: string): Promise<{ count: number; agorot: number }> {
  const [row] = rowsOf(
    await db.execute(sql`
      ${claimCandidatesSql(restaurantId, true)}
      SELECT count(*)::int AS n, COALESCE(SUM(${CLAIM_AMOUNT_SQL}), 0)::bigint AS agorot
      FROM cand c
      WHERE ${CLAIM_AMOUNT_SQL} > 0`),
  );
  return { count: Number(row?.n ?? 0), agorot: Number(row?.agorot ?? 0) };
}

/** The claims a re-match of this invoice would touch: on its runs' findings, or filed against it. */
function invoiceClaimsSql(restaurantId: string, invoiceId: string) {
  return sql`c.restaurant_id = ${restaurantId} AND (
      c.invoice_id = ${invoiceId}
      OR EXISTS (
        SELECT 1 FROM discrepancies d
        JOIN match_runs mr ON mr.id = d.match_run_id AND mr.restaurant_id = ${restaurantId}
        WHERE d.id = c.discrepancy_id AND d.restaurant_id = ${restaurantId} AND mr.invoice_id = ${invoiceId}
      ))`;
}

/** True when a claim on this invoice carries money history (claimReleasableSql is false). */
export async function invoiceHasClaimHistory(db: Database, restaurantId: string, invoiceId: string): Promise<boolean> {
  const rows = rowsOf(
    await db.execute(sql`
      SELECT 1 FROM recovery_claims c
      WHERE ${invoiceClaimsSql(restaurantId, invoiceId)} AND NOT ${claimReleasableSql(restaurantId)}
      LIMIT 1`),
  );
  return rows.length > 0;
}

/**
 * What a re-opened claim may hold: what is left of its invoice's cap after the
 * other claims that hold a share (a written-off claim with no money holds none).
 * No invoice → no cap (`fallback`).
 */
async function reopenRoom(db: Database, restaurantId: string, claimId: string, invoiceId: unknown, fallback: number): Promise<number> {
  if (invoiceId == null) return fallback;
  const [room] = rowsOf(
    await db.execute(sql`
      SELECT GREATEST(0, round(COALESCE(i.total_incl_vat, 0) * 100)::bigint - COALESCE((
        SELECT SUM(o.amount_agorot) FROM recovery_claims o
        WHERE o.restaurant_id = ${restaurantId} AND o.invoice_id = i.id AND o.id <> ${claimId}::uuid
          AND NOT (o.status = 'written_off' AND o.credited_agorot = 0)
      ), 0)) AS agorot
      FROM invoices i
      WHERE i.restaurant_id = ${restaurantId} AND i.id = ${String(invoiceId)}::uuid
    `),
  );
  return room ? int(room.agorot) : fallback;
}

/**
 * Restaurant-wide catch-up for jobs and scripts (reminders, the monthly
 * report, demo seeds): bring claims in line with the team's current decisions,
 * then create the missing ones (idempotent: one claim per discrepancy).
 * Returns how many were created. NOT for read paths (W2-10a): a GET writes
 * nothing, and a decision calls `materializeClaims` for its own discrepancies.
 * New claims belong to the decider (`d.resolved_by`) unless `actorId` is
 * given, and are dated at the decision (`d.resolved_at`). Runs under a per-restaurant advisory lock (its own transaction, or
 * a savepoint inside the caller's).
 *  1. A discrepancy that is no longer accepted (rejected / re-opened): its
 *     claim, if no money moved yet (claimed / letter_sent), is written off by
 *     the system — it stops counting as owed.
 *  2. Re-accepted again: a claim the SYSTEM wrote off goes back to the status
 *     it had, for what is left of the invoice cap (re-capped — another claim
 *     may have taken the freed share meanwhile; nothing left → stays off).
 *  3. New claims take what is left of the per-invoice cap; written-off claims
 *     that never received money no longer hold any of it.
 */
export async function syncClaims(db: Database, restaurantId: string, actorId?: string | null): Promise<number> {
  return db.transaction(async (rawTx) => {
    const tx = rawTx as unknown as Database;
    await lockRecovery(tx, restaurantId);
    return syncClaimsLocked(tx, restaurantId, { discrepancyIds: null, actorId: actorId ?? null });
  });
}

export interface MaterializeClaimsInput {
  restaurantId: string;
  /** The discrepancies just decided (any decision: accept creates, reject / re-open writes off). */
  discrepancyIds: string[];
  /** The decider: `created_by` of the new claims and the actor of their "claimed" event. */
  actorId: string;
}

/**
 * Claims at DECISION time (W2-10a, deep-fix class 6). Call it inside the
 * decision's transaction, right after the discrepancy row is updated: the new
 * claim carries the decider as `created_by` and the decision time
 * (`resolved_at`) as `claimed_at`. Idempotent per discrepancy (one claim each;
 * a second call creates nothing). Only the named discrepancies are touched:
 * a rejected / re-opened one writes off its untouched claim, a re-accepted
 * one re-opens a system write-off — the same rules as `syncClaims`, scoped.
 * Serialised per restaurant (advisory xact lock, held to the caller's commit).
 * Returns how many claims were created.
 */
export async function materializeClaims(tx: Database, input: MaterializeClaimsInput): Promise<number> {
  const ids = [...new Set(input.discrepancyIds)];
  if (ids.length === 0) return 0;
  await lockRecovery(tx, input.restaurantId);
  return syncClaimsLocked(tx, input.restaurantId, { discrepancyIds: ids, actorId: input.actorId });
}

async function syncClaimsLocked(
  db: Database,
  restaurantId: string,
  opts: { discrepancyIds: string[] | null; actorId: string | null },
): Promise<number> {
  const { actorId } = opts;
  const inScope =
    opts.discrepancyIds == null
      ? sql`TRUE`
      : sql`d.id IN (${sql.join(opts.discrepancyIds.map((id) => sql`${id}::uuid`), sql`, `)})`;
  const autoClosed = rowsOf(
    await db.execute(sql`
      WITH gone AS (
        SELECT c.id, c.status AS from_status
        FROM recovery_claims c
        JOIN discrepancies d ON d.id = c.discrepancy_id AND d.restaurant_id = ${restaurantId}
        WHERE c.restaurant_id = ${restaurantId}
          AND c.status IN ('claimed', 'letter_sent')
          AND NOT (${ACCEPTED_FILTER})
          AND ${inScope}
        ORDER BY c.id
        FOR UPDATE OF c
      )
      UPDATE recovery_claims c
      SET status = 'written_off', closed_at = now()
      FROM gone
      WHERE c.id = gone.id AND c.restaurant_id = ${restaurantId}
      RETURNING c.id, c.amount_agorot, gone.from_status
    `),
  );
  // Owner 31.10: a never-claimable type (MISSING_ON_INVOICE, QTY_SHORT…) is closed ONLY while nothing
  // happened to its claim yet — still 'claimed', no letter, no money, and no person ever
  // moved it (a person's re-open included). Any later state is the owner's to decide.
  const neverClaimable = rowsOf(
    await db.execute(sql`
      WITH gone AS (
        SELECT c.id, c.status AS from_status
        FROM recovery_claims c
        JOIN discrepancies d ON d.id = c.discrepancy_id AND d.restaurant_id = ${restaurantId}
        WHERE c.restaurant_id = ${restaurantId}
          AND c.status = 'claimed' AND c.letter_sent_at IS NULL AND c.credited_agorot = 0
          AND ${NEVER_CLAIMABLE_TYPE_SQL}
          AND ${inScope}
          AND NOT EXISTS (
            SELECT 1 FROM recovery_events e
            WHERE e.claim_id = c.id AND e.restaurant_id = ${restaurantId}
              AND e.from_status IS NOT NULL AND e.actor_id IS NOT NULL
          )
        ORDER BY c.id
        FOR UPDATE OF c
      )
      UPDATE recovery_claims c
      SET status = 'written_off', closed_at = now()
      FROM gone
      WHERE c.id = gone.id AND c.restaurant_id = ${restaurantId}
      RETURNING c.id, c.amount_agorot, gone.from_status
    `),
  );
  // System write-offs whose discrepancy is claimable again, with the status
  // they had and the discrepancy's own amount; oldest first for the cap.
  const toReopen = rowsOf(
    await db.execute(sql`
      SELECT c.id, c.invoice_id, last.from_status,
             round(abs(d.delta_amount) * 100)::bigint AS raw_agorot
      FROM recovery_claims c
      JOIN discrepancies d ON d.id = c.discrepancy_id AND d.restaurant_id = ${restaurantId}
      JOIN LATERAL (
        SELECT e.from_status, ${SYSTEM_WRITE_OFF} AS is_system
        FROM recovery_events e
        WHERE e.claim_id = c.id AND e.restaurant_id = ${restaurantId}
        ORDER BY e.created_at DESC, e.id DESC LIMIT 1
      ) last ON last.is_system
      WHERE c.restaurant_id = ${restaurantId}
        AND c.status = 'written_off' AND c.credited_agorot = 0
        AND d.delta_amount IS NOT NULL
        AND ${CLAIMABLE_FILTER}
        AND ${inScope}
      ORDER BY c.claimed_at, c.id
      FOR UPDATE OF c
    `),
  );
  const reopened: Row[] = [];
  for (const r of toReopen) {
    const amount = Math.min(int(r.raw_agorot), await reopenRoom(db, restaurantId, String(r.id), r.invoice_id, int(r.raw_agorot)));
    if (amount <= 0) continue; // the freed share was taken: stays written off
    const back = r.from_status === 'letter_sent' ? 'letter_sent' : 'claimed';
    await db.execute(sql`
      UPDATE recovery_claims SET status = ${back}, closed_at = NULL, amount_agorot = ${amount}
      WHERE id = ${String(r.id)}::uuid AND restaurant_id = ${restaurantId}
    `);
    reopened.push({ id: r.id, amount_agorot: amount, from_status: 'written_off', to_status: back });
  }
  // System events carry no actor (that is what marks them as system).
  const events = [
    ...autoClosed.map((r) => ({ id: r.id, from: r.from_status, to: 'written_off', amount: r.amount_agorot, note: AUTO_WRITE_OFF_NOTE })),
    ...neverClaimable.map((r) => ({ id: r.id, from: r.from_status, to: 'written_off', amount: r.amount_agorot, note: NEVER_CLAIMABLE_NOTE })),
    ...reopened.map((r) => ({ id: r.id, from: 'written_off', to: r.to_status, amount: r.amount_agorot, note: 'auto: discrepancy accepted again' })),
  ];
  if (events.length > 0) {
    await db.execute(sql`
      INSERT INTO recovery_events (restaurant_id, claim_id, from_status, to_status, amount_agorot, actor_id, note)
      SELECT ${restaurantId}, x.id, x.from_status, x.to_status, x.amount, NULL, x.note
      FROM (VALUES ${sql.join(
        events.map(
          (e) =>
            sql`(${String(e.id)}::uuid, ${String(e.from)}::varchar, ${String(e.to)}::varchar, ${Number(e.amount)}::bigint, ${e.note}::text)`,
        ),
        sql`, `,
      )}) AS x(id, from_status, to_status, amount, note)
    `);
  }

  const res = await db.execute(sql`
    ${claimCandidatesSql(restaurantId, false, { inScope, actorId })}
    INSERT INTO recovery_claims (restaurant_id, discrepancy_id, supplier_id, invoice_id, amount_agorot, claimed_at, created_by)
    SELECT ${restaurantId}, c.discrepancy_id, c.supplier_id, c.invoice_id,
           ${CLAIM_AMOUNT_SQL},
           c.claimed_at, c.created_by
    FROM cand c
    WHERE ${CLAIM_AMOUNT_SQL} > 0
    ON CONFLICT (discrepancy_id) DO NOTHING
    RETURNING id
  `);
  const created = rowsOf(res);
  if (created.length > 0) {
    await db.execute(sql`
      INSERT INTO recovery_events (restaurant_id, claim_id, from_status, to_status, amount_agorot, actor_id)
      SELECT restaurant_id, id, NULL, 'claimed', amount_agorot, created_by
      FROM recovery_claims
      WHERE restaurant_id = ${restaurantId}
        AND id IN (${sql.join(created.map((r) => sql`${String(r.id)}::uuid`), sql`, `)})
    `);
  }
  return created.length;
}

export interface RecoveryClaimRow {
  id: string;
  /** The discrepancy this claim is for — the exact key a letter line pairs on. */
  discrepancyId: string;
  status: RecoveryStatus;
  amountAgorot: number;
  creditedAgorot: number;
  outstandingAgorot: number;
  /**
   * What the claim stands for on the one basis (G-14 Q3 R5-3): max(its capped share of the invoice
   * from the leak ledger's allocator, what was already credited) — credit received is never capped
   * away — or the stored amount for a claim outside the ledger.
   * The desk's "claimed", write-offs and recovery rate read it, so its funnel adds up with outstanding.
   * Optional for hand-built rows (absent = amountAgorot); listClaims always sets it.
   */
  cappedAgorot?: number;
  supplierId: string | null;
  supplierName: string | null;
  supplierNameEn: string | null;
  invoiceId: string | null;
  invoiceNumber: string | null;
  discrepancyType: string;
  productName: string | null;
  productNameEn: string | null;
  lineDescription: string | null;
  lineDescriptionEn: string | null;
  claimedAt: string;
  letterSentAt: string | null;
  acknowledgedAt: string | null;
  creditedAt: string | null;
  recoveredAt: string | null;
  closedAt: string | null;
  lastReminderAt: string | null;
  /** The recorded letter this claim went out in, and how; null before it, and for letters older than the record. */
  letterId: string | null;
  letterChannel: 'whatsapp' | 'email' | 'print' | null;
  /** Until when that letter can be taken back (`unsendLetter`); null once the window closed. */
  takeBackUntil: string | null;
  ageDays: number;
  overdue: boolean;
  creditNoteNumber: string | null;
  note: string | null;
}

/** A `listClaims` row: the claim plus the moves it may take next, from the server machine (no client mirror). */
export interface RecoveryClaimListRow extends RecoveryClaimRow {
  next: RecoveryEdge[];
  /** The VAT rate this supplier's paper uses (basis points): supplier rate ?? restaurant rate — for the credit form's preview. */
  vatRateBp: number;
  /**
   * Whole days past the answer deadline (OVERDUE_DAYS after the letter, or
   * the claim when no letter went out); 0 when not overdue or not waiting on
   * the supplier. The desk ranks suppliers by owed ₪ × these days.
   */
  daysOverdue: number;
  /** Came off a payment while its credit document has not arrived (the request's own basis); 0 = nothing awaited. */
  awaitingDocumentAgorot: number;
  /** Closed because it came off a payment, and not by a person's press. */
  cameOff: boolean;
}

/** Waiting on the supplier this many days after the letter (or the claim) ⇒ overdue (owner 31.10: a week). */
export const OVERDUE_DAYS = CLAIM_ANSWER_DAYS;
/** Do not chase the same claim more often than this. */
export const REMIND_EVERY_DAYS = REMIND_EVERY_CALENDAR_DAYS;
/** Upper bound for one page of the claims LIST (totals never truncate — see computeRecoverySummary). */
export const MAX_CLAIMS = 5000;

/** How long a sent letter may be taken back (server-side undo, deep-fix class 6). */
export const UNSEND_WINDOW_MINUTES = 10;

/** The end of a letter's take-back window, or null when it is over. */
function takeBackUntilOf(sentAt: string | null, now: Date): string | null {
  if (!sentAt) return null;
  const until = Date.parse(sentAt) + UNSEND_WINDOW_MINUTES * 60_000;
  return until > now.getTime() ? new Date(until).toISOString() : null;
}

export async function listClaims(
  db: Database,
  restaurantId: string,
  /** `limit: null` = every claim (summaries); otherwise one list page, at most MAX_CLAIMS. */
  opts: { status?: RecoveryStatus; supplierId?: string; now?: Date; limit?: number | null } = {},
): Promise<RecoveryClaimListRow[]> {
  const now = opts.now ?? new Date();
  const limit = opts.limit === null ? null : Math.min(Math.max(opts.limit ?? 200, 1), MAX_CLAIMS);
  const res = await db.execute(sql`
    SELECT
      c.id, c.discrepancy_id, c.status, c.amount_agorot, c.credited_agorot, c.supplier_id, c.invoice_id,
      c.claimed_at, c.letter_sent_at, c.acknowledged_at, c.credited_at, c.recovered_at, c.closed_at,
      c.last_reminder_at, c.note, GREATEST(0, c.amount_agorot - c.credited_agorot) AS outstanding,
      -- Closed by the payment itself (the ledger, or a credit line of a paid invoice), not by a person.
      (c.status = 'recovered' AND COALESCE((SELECT e.actor_id IS NULL FROM recovery_events e
        WHERE e.claim_id = c.id AND e.restaurant_id = ${restaurantId} AND e.to_status = 'recovered' AND e.from_status IS DISTINCT FROM 'recovered'
        ORDER BY e.created_at DESC, e.id DESC LIMIT 1), false)) AS came_off,
      c.letter_id, cl.channel AS letter_channel, cl.status AS letter_status, cl.sent_at AS letter_out_at,
      s.name AS supplier_name, s.name_en AS supplier_name_en,
      round(COALESCE(s.vat_rate, tz.vat_rate) * 10000)::int AS vat_rate_bp,
      i.invoice_number,
      d.type AS discrepancy_type,
      p.canonical_name AS product_name, p.name_en AS product_name_en,
      il.raw_description AS line_description, il.raw_description_en AS line_description_en,
      cn.number AS credit_note_number,
      mr.invoice_id AS finding_invoice_id,
      -- Ageing in the restaurant's calendar days (Asia/Jerusalem by default).
      ((${now.toISOString()}::timestamptz AT TIME ZONE tz.tz)::date - (c.claimed_at AT TIME ZONE tz.tz)::date) AS age_days,
      -- Overdue: exactly the reminder job's rule (findOverdue), so the badge and the email agree;
      -- never a type the owner decided is not claimed (it is not "owed").
      (${overdueSql(now, sql`tz.tz`)} AND NOT ${NEVER_CLAIMABLE_TYPE_SQL}) AS waiting_overdue,
      -- Whole restaurant-calendar days past the deadline (the same calendar as overdueSql).
      GREATEST(0, ((${now.toISOString()}::timestamptz AT TIME ZONE tz.tz)::date
        - (COALESCE(c.letter_sent_at, c.claimed_at) AT TIME ZONE tz.tz)::date) - ${OVERDUE_DAYS}) AS days_past
    FROM recovery_claims c
    CROSS JOIN (SELECT COALESCE(timezone, 'Asia/Jerusalem') AS tz, vat_rate FROM restaurants WHERE id = ${restaurantId}) tz
    JOIN discrepancies d ON d.id = c.discrepancy_id AND d.restaurant_id = ${restaurantId}
    LEFT JOIN match_runs mr ON mr.id = d.match_run_id AND mr.restaurant_id = ${restaurantId}
    LEFT JOIN suppliers s ON s.id = c.supplier_id AND s.restaurant_id = ${restaurantId}
    LEFT JOIN invoices i ON i.id = c.invoice_id AND i.restaurant_id = ${restaurantId}
    LEFT JOIN products p ON p.id = d.product_id AND p.restaurant_id = ${restaurantId}
    LEFT JOIN invoice_lines il ON il.id = d.invoice_line_id
    LEFT JOIN credit_notes cn ON cn.id = c.credit_note_id AND cn.restaurant_id = ${restaurantId}
    LEFT JOIN claim_letters cl ON cl.id = c.letter_id AND cl.restaurant_id = ${restaurantId}
    WHERE c.restaurant_id = ${restaurantId}
      -- A decision taken back before anything was sent: the system closed the claim, nobody asked for
      -- the money. It is no closed request (the row and its events stay; approving again re-opens it).
      AND NOT (c.status = 'written_off' AND ${claimReleasableSql(restaurantId)})
      ${opts.status ? sql`AND c.status = ${opts.status}` : sql``}
      ${opts.supplierId ? sql`AND c.supplier_id = ${opts.supplierId}` : sql``}
    ORDER BY
      CASE WHEN c.status IN ('recovered','written_off') THEN 1 ELSE 0 END,
      c.claimed_at ASC, c.id
    ${limit === null ? sql`` : sql`LIMIT ${limit}`}
  `);
  const rows = rowsOf(res);
  // G-14 Q3 R4-2: what is still owed on a claim is its share of the invoice cap from the one
  // allocator (live claims first, at LEAST(claim, |Δ|)), less what was credited — the same ₪ the
  // hero, report, pay run and dock slip use. When an invoice's total drops below its claims, the
  // tracker and the letters ask for the cap, never Σ of the stored claim amounts.
  const basis = await claimBasis(db, restaurantId, rows as never);
  const owedOf = basis.map((b) => b.owedAgorot);
  const awaiting = await awaitingDocument(db, restaurantId, opts.supplierId ? { supplierIds: [opts.supplierId] } : {});
  return rows.map((r, k) => {
    const status = String(r.status) as RecoveryStatus;
    const amount = int(r.amount_agorot);
    const credited = int(r.credited_agorot);
    const open = (OPEN_STATUSES as readonly string[]).includes(status);
    return {
      id: String(r.id),
      discrepancyId: String(r.discrepancy_id),
      status,
      amountAgorot: amount,
      creditedAgorot: credited,
      outstandingAgorot: open ? owedOf[k]! : 0,
      cappedAgorot: basis[k]!.cappedAgorot,
      supplierId: (r.supplier_id as string | null) ?? null,
      supplierName: (r.supplier_name as string | null) ?? null,
      supplierNameEn: (r.supplier_name_en as string | null) ?? null,
      invoiceId: (r.invoice_id as string | null) ?? null,
      invoiceNumber: (r.invoice_number as string | null) ?? null,
      discrepancyType: String(r.discrepancy_type),
      productName: (r.product_name as string | null) ?? null,
      productNameEn: (r.product_name_en as string | null) ?? null,
      lineDescription: (r.line_description as string | null) ?? null,
      lineDescriptionEn: (r.line_description_en as string | null) ?? null,
      claimedAt: isoOrNull(r.claimed_at)!,
      letterSentAt: isoOrNull(r.letter_sent_at),
      acknowledgedAt: isoOrNull(r.acknowledged_at),
      creditedAt: isoOrNull(r.credited_at),
      recoveredAt: isoOrNull(r.recovered_at),
      closedAt: isoOrNull(r.closed_at),
      lastReminderAt: isoOrNull(r.last_reminder_at),
      letterId: (r.letter_id as string | null) ?? null,
      letterChannel: (r.letter_channel as RecoveryClaimRow['letterChannel']) ?? null,
      takeBackUntil: status === 'letter_sent' && r.letter_status === 'sent' ? takeBackUntilOf(isoOrNull(r.letter_out_at), now) : null,
      ageDays: int(r.age_days),
      // A chase figure: only a claim whose letter went out (train-C gate 11.11 — never an unsent request).
      // isAwaitingChase's `outstandingAgorot > 0`, on the capped owed ₪ (G-14 Q3 R5-1).
      overdue: (CHASE_STATUSES as readonly string[]).includes(status) && r.waiting_overdue === true && open && owedOf[k]! > 0,
      creditNoteNumber: (r.credit_note_number as string | null) ?? null,
      note: (r.note as string | null) ?? null,
      next: nextEdges(status, { amountAgorot: amount, creditedAgorot: credited }),
      vatRateBp: int(r.vat_rate_bp),
      daysOverdue:
        (CHASE_STATUSES as readonly string[]).includes(status) && r.waiting_overdue === true && open && owedOf[k]! > 0
          ? int(r.days_past)
          : 0,
      cameOff: r.came_off === true,
      awaitingDocumentAgorot: awaiting.get(String(r.id))?.claimAgorot ?? 0,
    };
  });
}

export interface RecoverySupplierRow {
  supplierId: string | null;
  supplierName: string | null;
  supplierNameEn: string | null;
  claimCount: number;
  claimedAgorot: number;
  creditedAgorot: number;
  recoveredAgorot: number;
  outstandingAgorot: number;
  /** credited ÷ claimed (0..1); null when nothing was claimed. */
  recoveryRate: number | null;
}

export interface RecoverySummary {
  claimCount: number;
  claimedAgorot: number;
  /** Backed by a credit note (includes what is already recovered). */
  creditedAgorot: number;
  /** Money actually back (claims in `recovered`). */
  recoveredAgorot: number;
  outstandingAgorot: number;
  writtenOffAgorot: number;
  disputedAgorot: number;
  overdueCount: number;
  overdueAgorot: number;
  ageing: Record<AgeingBucket, number>;
  byStatus: Record<RecoveryStatus, { count: number; agorot: number }>;
  bySupplier: RecoverySupplierRow[];
  /** credited ÷ claimed (0..1); null when nothing was claimed. */
  recoveryRate: number | null;
}

const ALL_STATUSES: RecoveryStatus[] = [
  'claimed',
  'letter_sent',
  'acknowledged',
  'credited',
  'recovered',
  'disputed',
  'written_off',
];

export { isCappedAway, CAPPED_AWAY_CASES } from './cappedAway';

/** Totals, ageing and per-supplier recovery rate — all integer agorot, summed from listClaims. */
export function summarize(claims: ReadonlyArray<RecoveryClaimRow>): RecoverySummary {
  const ageing: Record<AgeingBucket, number> = { d0_30: 0, d31_60: 0, d61_90: 0, d90p: 0 };
  const byStatus = Object.fromEntries(ALL_STATUSES.map((s) => [s, { count: 0, agorot: 0 }])) as RecoverySummary['byStatus'];
  const suppliers = new Map<string, RecoverySupplierRow>();
  const sum = {
    claimed: 0,
    credited: 0,
    recovered: 0,
    outstanding: 0,
    writtenOff: 0,
    disputed: 0,
    overdueCount: 0,
    overdue: 0,
  };
  for (const c of claims) {
    // One basis (R5-3): what a claim stands for is its capped share (cappedAgorot), like outstanding.
    const basisAg = c.cappedAgorot ?? c.amountAgorot;
    sum.claimed += basisAg;
    sum.credited += c.creditedAgorot;
    sum.outstanding += c.outstandingAgorot;
    if (c.status === 'recovered') sum.recovered += c.creditedAgorot;
    // Written off: the whole remainder; recovered short of the claim: the shortfall the team let go.
    if (c.status === 'written_off' || c.status === 'recovered') sum.writtenOff += Math.max(0, basisAg - c.creditedAgorot);
    if (c.status === 'disputed') sum.disputed += c.outstandingAgorot;
    if (c.overdue) {
      sum.overdueCount += 1;
      sum.overdue += c.outstandingAgorot;
    }
    if (c.outstandingAgorot > 0) ageing[ageingBucket(c.ageDays)] += c.outstandingAgorot;
    if (!isCappedAway(c)) byStatus[c.status].count += 1;
    byStatus[c.status].agorot += c.status === 'recovered' || c.status === 'credited' ? c.creditedAgorot : c.outstandingAgorot;

    const key = c.supplierId ?? '—';
    const s = suppliers.get(key) ?? {
      supplierId: c.supplierId,
      supplierName: c.supplierName,
      supplierNameEn: c.supplierNameEn,
      claimCount: 0,
      claimedAgorot: 0,
      creditedAgorot: 0,
      recoveredAgorot: 0,
      outstandingAgorot: 0,
      recoveryRate: null,
    };
    s.claimCount += 1;
    s.claimedAgorot += basisAg;
    s.creditedAgorot += c.creditedAgorot;
    if (c.status === 'recovered') s.recoveredAgorot += c.creditedAgorot;
    s.outstandingAgorot += c.outstandingAgorot;
    suppliers.set(key, s);
  }
  const bySupplier = [...suppliers.values()]
    .map((s) => ({ ...s, recoveryRate: s.claimedAgorot > 0 ? s.creditedAgorot / s.claimedAgorot : null }))
    .sort((a, b) => b.outstandingAgorot - a.outstandingAgorot || b.claimedAgorot - a.claimedAgorot);
  return {
    claimCount: claims.length,
    claimedAgorot: sum.claimed,
    creditedAgorot: sum.credited,
    recoveredAgorot: sum.recovered,
    outstandingAgorot: sum.outstanding,
    writtenOffAgorot: sum.writtenOff,
    disputedAgorot: sum.disputed,
    overdueCount: sum.overdueCount,
    overdueAgorot: sum.overdue,
    ageing,
    byStatus,
    bySupplier,
    recoveryRate: sum.claimed > 0 ? sum.credited / sum.claimed : null,
  };
}

export async function computeRecoverySummary(
  db: Database,
  restaurantId: string,
  now: Date = new Date(),
): Promise<RecoverySummary> {
  return summarize(await listClaims(db, restaurantId, { now, limit: null }));
}

/**
 * "₪ actually returned" in a local calendar month: credited agorot of claims
 * that reached `recovered` inside [monthStart, monthEnd) of the restaurant tz.
 */
export async function returnedInMonth(
  db: Database,
  restaurantId: string,
  opts: { monthOffset?: number; now?: Date } = {},
): Promise<{ monthStart: string; monthEnd: string; returnedAgorot: number; claimCount: number }> {
  const now = opts.now ?? new Date();
  const offset = opts.monthOffset ?? 0;
  const res = await db.execute(sql`
    WITH r AS (
      SELECT COALESCE(timezone, 'Asia/Jerusalem') AS tz FROM restaurants WHERE id = ${restaurantId}
    ),
    b AS (
      SELECT
        (date_trunc('month', (${now.toISOString()}::timestamptz AT TIME ZONE r.tz)) + make_interval(months => ${offset}::int)) AT TIME ZONE r.tz AS lo,
        (date_trunc('month', (${now.toISOString()}::timestamptz AT TIME ZONE r.tz)) + make_interval(months => ${offset + 1}::int)) AT TIME ZONE r.tz AS hi
      FROM r
    )
    SELECT b.lo, b.hi,
      COALESCE(SUM(c.credited_agorot), 0) AS returned,
      COUNT(c.id) AS cnt
    FROM b
    LEFT JOIN recovery_claims c
      ON c.restaurant_id = ${restaurantId}
     AND c.status = 'recovered'
     AND c.recovered_at >= b.lo AND c.recovered_at < b.hi
    GROUP BY b.lo, b.hi
  `);
  const r = rowsOf(res)[0] ?? {};
  return {
    monthStart: isoOrNull(r.lo) ?? now.toISOString(),
    monthEnd: isoOrNull(r.hi) ?? now.toISOString(),
    returnedAgorot: int(r.returned),
    claimCount: int(r.cnt),
  };
}

/**
 * Load claims of this restaurant, ROW-LOCKED (FOR UPDATE) when `lock` is set:
 * concurrent credit notes / transitions on the same claim serialise inside the
 * member transaction and the second one sees the first one's result.
 */
async function loadOwnedClaims(db: Database, restaurantId: string, ids: string[], lock = false) {
  if (ids.length === 0) return [];
  const q = db
    .select()
    .from(recoveryClaims)
    .where(and(eq(recoveryClaims.restaurantId, restaurantId), inArray(recoveryClaims.id, ids)))
    .orderBy(recoveryClaims.id);
  // Every claim write takes the per-restaurant lock BEFORE its row locks, as
  // syncClaims / re-match do: one order everywhere → no deadlock (40P01).
  if (lock) await lockRecovery(db, restaurantId);
  const rows = lock ? await q.for('update') : await q;
  if (rows.length !== new Set(ids).size) throw notFound('claim');
  return rows;
}

/**
 * H-06 security review: the instant a transition is recorded at. A caller-supplied
 * `at` is ignored: the transition is stamped now(), but never earlier than the
 * claim's last event, so the event history stays ordered and a back-dated move can't
 * slip under a later one. Ordering wins over the clock on purpose: if an older write
 * left a future-dated event, the next stamp takes that instant rather than land before it.
 */
export async function clampTransitionAt(
  db: Database,
  restaurantId: string,
  claimId: string,
  now: Date = new Date(),
): Promise<Date> {
  const wanted = now;
  const [last] = rowsOf(
    await db.execute(sql`
      SELECT max(created_at) AS at FROM recovery_events
      WHERE claim_id = ${claimId}::uuid AND restaurant_id = ${restaurantId}::uuid
    `),
  );
  const floor = last?.at ? new Date(last.at as string | Date) : null;
  return floor && floor.getTime() > wanted.getTime() ? floor : wanted;
}

/** Move one claim along the lifecycle (not into `credited` — see recordCreditNote). */
export async function transitionClaim(
  db: Database,
  restaurantId: string,
  input: { claimId: string; to: RecoveryStatus; note?: string | null; actorId?: string | null; at?: Date },
): Promise<{ id: string; status: RecoveryStatus }> {
  const [claim] = await loadOwnedClaims(db, restaurantId, [input.claimId], true);
  if (!claim) throw notFound('claim');
  if (input.to === 'credited') {
    throw new TRPCError({ code: 'BAD_REQUEST', message: 'a claim becomes credited through a credit note' });
  }
  if (!canTransition(claim.status, input.to)) {
    throw new TRPCError({ code: 'CONFLICT', message: `cannot move a claim from ${claim.status} to ${input.to}` });
  }
  // input.at is not trusted: a back-dated (or future) instant is clamped to now().
  const at = await clampTransitionAt(db, restaurantId, claim.id);
  const stamp = stampFor(input.to);
  const patch: Partial<typeof recoveryClaims.$inferInsert> = { status: input.to };
  if (stamp) patch[stamp] = at;
  if (input.to === 'claimed') patch.closedAt = null;
  // A claim belongs to a letter only from that letter's press (sendLetter stamps it after this move).
  if (input.to === 'claimed' || claim.status === 'claimed') patch.letterId = null;
  // H-06 security review: a re-opened request is a new request. Re-stamping
  // letter_sent_at gives H-06's supplier-link verifier the instant to reject links
  // issued before the re-open (that check lands with H-06; nothing enforces it yet),
  // and the 7-day answer clock restarts from the re-open.
  if (claim.status === 'written_off' && input.to === 'claimed') patch.letterSentAt = at;
  if (claim.status === 'written_off' && input.to === 'claimed' && claim.creditedAgorot === 0) {
    // A re-open takes a share of the invoice cap again: re-cap it like the
    // system re-open does (another claim may hold the freed share by now).
    const [d] = rowsOf(
      await db.execute(sql`
        SELECT round(abs(delta_amount) * 100)::bigint AS raw FROM discrepancies
        WHERE id = ${claim.discrepancyId}::uuid AND restaurant_id = ${restaurantId}
      `),
    );
    const raw = d?.raw != null ? int(d.raw) : claim.amountAgorot;
    const amount = Math.min(raw, await reopenRoom(db, restaurantId, claim.id, claim.invoiceId, raw));
    if (amount <= 0) {
      throw new TRPCError({ code: 'CONFLICT', message: 'nothing is left to claim on this invoice — other claims already cover its total' });
    }
    patch.amountAgorot = amount;
  }
  if (input.note != null) patch.note = input.note;
  await db
    .update(recoveryClaims)
    .set(patch)
    .where(and(eq(recoveryClaims.id, claim.id), eq(recoveryClaims.restaurantId, restaurantId)));
  await db.insert(recoveryEvents).values({
    restaurantId,
    claimId: claim.id,
    fromStatus: claim.status,
    toStatus: input.to,
    actorId: input.actorId ?? null,
    note: input.note ?? null,
    createdAt: at,
  });
  return { id: claim.id, status: input.to };
}

export interface TransitionItem {
  claimId: string;
  /** The status the screen showed: a claim that moved meanwhile is a CONFLICT, not a silent move. */
  expectedStatus: RecoveryStatus;
}

/**
 * Move several claims together, ALL OR NOTHING (W2-10, deep-fix class 8):
 * every claim is owned (NOT_FOUND first, so a foreign id never leaks a state),
 * still in its `expectedStatus` (CONFLICT naming the claim) and allowed to
 * take the edge; a terminal edge (or a short `recovered`) needs a reason.
 * Any failure throws before the first write, and the caller's transaction
 * rolls back whatever already ran.
 */
export async function transitionClaims(
  db: Database,
  restaurantId: string,
  input: { items: TransitionItem[]; to: RecoveryStatus; note?: string | null; actorId?: string | null; at?: Date },
): Promise<Array<{ id: string; status: RecoveryStatus }>> {
  const ids = [...new Set(input.items.map((i) => i.claimId))];
  if (ids.length !== input.items.length) {
    throw new TRPCError({ code: 'BAD_REQUEST', message: 'a claim is listed twice' });
  }
  const rows = await loadOwnedClaims(db, restaurantId, ids, true);
  const byId = new Map(rows.map((r) => [r.id, r]));
  const note = input.note?.trim() || null;
  for (const item of input.items) {
    const claim = byId.get(item.claimId)!;
    if (claim.status !== item.expectedStatus) {
      throw new TRPCError({
        code: 'CONFLICT',
        message: `claim ${item.claimId} is ${claim.status}, not ${item.expectedStatus} — refresh and try again`,
      });
    }
    if (input.to !== 'credited' && !canTransition(claim.status, input.to)) {
      throw new TRPCError({ code: 'CONFLICT', message: `claim ${item.claimId}: cannot move from ${claim.status} to ${input.to}` });
    }
    if (!note && edgeRequiresReason(input.to, claim)) {
      throw new TRPCError({ code: 'BAD_REQUEST', message: `moving a claim to ${input.to} needs a reason` });
    }
  }
  const out: Array<{ id: string; status: RecoveryStatus }> = [];
  for (const id of [...ids].sort()) {
    out.push(await transitionClaim(db, restaurantId, { claimId: id, to: input.to, note, actorId: input.actorId, at: input.at }));
  }
  return out;
}

export interface CreditLineSuggestion {
  invoiceLineId: string;
  invoiceId: string;
  invoiceNumber: string | null;
  invoiceDate: string | null;
  supplierId: string;
  supplierName: string | null;
  supplierNameEn: string | null;
  description: string;
  descriptionEn: string | null;
  amountAgorot: number;
}

/**
 * Credit (negative) lines on invoices that arrived after the supplier's oldest
 * open claim and are not yet used by a credit note — candidates to close claims.
 */
export async function creditLineSuggestions(
  db: Database,
  restaurantId: string,
  opts: { supplierId?: string } = {},
): Promise<CreditLineSuggestion[]> {
  const res = await db.execute(sql`
    WITH open_claims AS (
      SELECT supplier_id, MIN(claimed_at) AS since
      FROM recovery_claims
      WHERE restaurant_id = ${restaurantId}
        AND status IN ('claimed','letter_sent','acknowledged','disputed')
        AND supplier_id IS NOT NULL
      GROUP BY supplier_id
    )
    SELECT il.id AS line_id, i.id AS invoice_id, i.invoice_number,
           COALESCE(i.invoice_date, i.created_at) AS invoice_date,
           i.supplier_id, s.name AS supplier_name, s.name_en AS supplier_name_en,
           il.raw_description, il.raw_description_en,
           round(abs(il.line_total) * 100)::bigint AS amount_agorot
    FROM invoice_lines il
    JOIN invoices i ON i.id = il.invoice_id AND i.restaurant_id = ${restaurantId}
    JOIN open_claims oc ON oc.supplier_id = i.supplier_id
    LEFT JOIN suppliers s ON s.id = i.supplier_id AND s.restaurant_id = ${restaurantId}
    WHERE il.line_total < 0
      AND NOT ${creditNoteDocumentSql('i')}
      AND NOT EXISTS (SELECT 1 FROM credit_notes cn WHERE cn.restaurant_id = ${restaurantId} AND cn.idempotency_key = i.id)
      AND COALESCE(i.invoice_date, i.created_at) >= date_trunc('day', oc.since)
      AND NOT EXISTS (SELECT 1 FROM credit_notes cn WHERE cn.invoice_line_id = il.id)
      ${opts.supplierId ? sql`AND i.supplier_id = ${opts.supplierId}` : sql``}
    ORDER BY invoice_date DESC
    LIMIT 50
  `);
  return rowsOf(res).map((r) => ({
    invoiceLineId: String(r.line_id),
    invoiceId: String(r.invoice_id),
    invoiceNumber: (r.invoice_number as string | null) ?? null,
    invoiceDate: isoOrNull(r.invoice_date),
    supplierId: String(r.supplier_id),
    supplierName: (r.supplier_name as string | null) ?? null,
    supplierNameEn: (r.supplier_name_en as string | null) ?? null,
    description: String(r.raw_description ?? ''),
    descriptionEn: (r.raw_description_en as string | null) ?? null,
    amountAgorot: int(r.amount_agorot),
  }));
}

/** How the credit-note amount was typed: as printed incl. VAT, or before VAT. */
export type CreditVatMode = 'incl' | 'excl';

/**
 * Before-VAT agorot of an amount typed as printed (W2-10, chain-09). Pure,
 * integer, half-up: `excl = round(printed / (1 + rate))`, the rate in basis
 * points (NUMERIC(5,4) × 10,000). ₪118.00 incl. at 0.18 → ₪100.00.
 */
export function exclVatAgorot(printedAgorot: number, vat: CreditVatMode, rateBp: number): number {
  if (!Number.isSafeInteger(printedAgorot) || printedAgorot <= 0) throw new Error('amount must be a positive integer of agorot');
  if (vat === 'excl') return printedAgorot;
  if (!Number.isInteger(rateBp) || rateBp < 0 || rateBp > 10_000) throw new Error('VAT rate out of range');
  const den = 10_000 + rateBp;
  return Math.floor((2 * printedAgorot * 10_000 + den) / (2 * den));
}

/**
 * The VAT rate a supplier's paper uses, in basis points: the supplier's own
 * rate, else the restaurant's (default 0.18). Never the engine's 0.17 — that
 * is a matching constant, not a conversion rate. NOT_FOUND for a foreign supplier.
 */
export async function creditVatRateBp(db: Database, restaurantId: string, supplierId: string): Promise<number> {
  const [r] = rowsOf(
    await db.execute(sql`
      SELECT round(COALESCE(s.vat_rate, rt.vat_rate) * 10000)::int AS bp
      FROM suppliers s
      JOIN restaurants rt ON rt.id = s.restaurant_id
      WHERE s.id = ${supplierId}::uuid AND s.restaurant_id = ${restaurantId}
    `),
  );
  if (!r) throw notFound('supplier');
  return int(r.bp);
}

export interface RecordCreditNoteInput {
  claimIds: string[];
  /** Manual entry … */
  supplierId?: string;
  number?: string | null;
  amountAgorot?: number;
  issuedOn?: string;
  /** … or matched to a later invoice's credit line (amount/number/date derived from it). */
  invoiceLineId?: string;
  note?: string | null;
  /** Client-generated per form submission: a double submit records the note once. */
  idempotencyKey?: string;
  /** The same credit incl. VAT, when the paper prints it; else the supplier's rate gives it. Frozen on the note. */
  totalAgorot?: number;
  /** The credit-note document this was recorded from (recovery/creditDocument.ts only): it becomes the note's key. */
  documentId?: string;
  actorId?: string | null;
  at?: Date;
}

/** A note of this supplier for the same sum whose number differs only in how it is typed ("CN 1", "CN-01"). */
export async function sameNumberNote(
  db: Database,
  restaurantId: string,
  of: { supplierId: string; number: string; amountAgorot: number },
): Promise<string | null> {
  const wanted = normalizeInvoiceNumber(of.number);
  if (!wanted) return null;
  const rows = await db
    .select({ id: creditNotes.id, number: creditNotes.number })
    .from(creditNotes)
    .where(
      and(eq(creditNotes.restaurantId, restaurantId), eq(creditNotes.supplierId, of.supplierId), eq(creditNotes.amountAgorot, of.amountAgorot)),
    );
  return rows.find((r) => normalizeInvoiceNumber(r.number) === wanted)?.id ?? null;
}

/**
 * Record a supplier credit note and apply it to the claims the user SELECTED
 * (oldest first, never to any other claim). Amounts are on the hero's basis:
 * before VAT. A credit-note number is recorded once per supplier (CONFLICT on a
 * repeat); a repeated idempotency key returns the first result (`duplicate`). Every
 * claim must belong to this restaurant and to the note's supplier and still be
 * creditable. Claims that receive credit move to `credited`. Any unallocated
 * remainder stays on the note (visible as `unallocatedAgorot`).
 */
export async function recordCreditNote(
  db: Database,
  restaurantId: string,
  input: RecordCreditNoteInput,
): Promise<{
  creditNoteId: string;
  allocatedAgorot: number;
  unallocatedAgorot: number;
  creditedClaimIds: string[];
  duplicate?: boolean;
}> {
  if (input.idempotencyKey) {
    // A note keyed by an invoice's id means "recorded from that document": only that press writes it.
    const taken = rowsOf(
      await db.execute(sql`SELECT 1 FROM invoices WHERE id = ${input.idempotencyKey} AND restaurant_id = ${restaurantId}`),
    );
    if (taken.length > 0) throw new TRPCError({ code: 'BAD_REQUEST', message: 'bad idempotency key' });
    const [seen] = await db
      .select({
        id: creditNotes.id,
        supplierId: creditNotes.supplierId,
        amountAgorot: creditNotes.amountAgorot,
        number: creditNotes.number,
        issuedOn: creditNotes.issuedOn,
        invoiceLineId: creditNotes.invoiceLineId,
      })
      .from(creditNotes)
      .where(and(eq(creditNotes.restaurantId, restaurantId), eq(creditNotes.idempotencyKey, input.idempotencyKey)))
      .limit(1);
    if (seen) {
      // A replay must be the same request; a reused key with another payload is
      // a client bug, not a duplicate to swallow silently.
      const same = input.invoiceLineId
        ? seen.invoiceLineId === input.invoiceLineId
        : seen.invoiceLineId == null &&
          seen.supplierId === input.supplierId &&
          seen.amountAgorot === input.amountAgorot &&
          seen.issuedOn === input.issuedOn &&
          seen.number === (input.number ?? null);
      if (!same) throw new TRPCError({ code: 'CONFLICT', message: 'this idempotency key was used for a different credit note' });
      return { creditNoteId: seen.id, allocatedAgorot: 0, unallocatedAgorot: 0, creditedClaimIds: [], duplicate: true };
    }
  }
  let supplierId = input.supplierId;
  let amountAgorot = input.amountAgorot;
  let number = input.number ?? null;
  let issuedOn = input.issuedOn;
  let invoiceId: string | null = null;

  if (input.invoiceLineId) {
    // Under the lock: a press on the whole document at this moment is seen, not raced.
    await lockRecovery(db, restaurantId);
    const res = await db.execute(sql`
      SELECT i.id AS invoice_id, i.supplier_id, i.invoice_number,
             -- The restaurant's calendar day, never the session's (UTC on Supabase): an undated
             -- invoice created 00:00–02:00 IL must not get yesterday's (or last month's) issued_on.
             -- invoice_date is stored at 00:00Z, so it keeps its date in Israel.
             to_char(COALESCE(i.invoice_date, i.created_at) AT TIME ZONE
               (SELECT COALESCE(timezone, 'Asia/Jerusalem') FROM restaurants WHERE id = ${restaurantId}),
               'YYYY-MM-DD') AS issued_on,
             il.line_total, round(abs(il.line_total) * 100)::bigint AS amount_agorot,
             (${creditNoteDocumentSql('i')} OR ${creditNoteRecordedSql('i')}) AS credit_document
      FROM invoice_lines il
      JOIN invoices i ON i.id = il.invoice_id AND i.restaurant_id = ${restaurantId}
      WHERE il.id = ${input.invoiceLineId}
    `);
    const line = rowsOf(res)[0];
    if (!line) throw notFound('invoice line');
    if (Number(line.line_total) >= 0) {
      throw new TRPCError({ code: 'BAD_REQUEST', message: 'not a credit line' });
    }
    if (supplierId && supplierId !== line.supplier_id) throw notFound('invoice line');
    // A whole credit note is recorded once, as the document, never line by line.
    if (line.credit_document === true) throw new TRPCError({ code: 'CONFLICT', message: 'credit_document' });
    supplierId = String(line.supplier_id);
    amountAgorot = int(line.amount_agorot);
    number = number ?? ((line.invoice_number as string | null) ?? null);
    issuedOn = issuedOn ?? String(line.issued_on);
    invoiceId = String(line.invoice_id);
  }

  if (!supplierId) throw new TRPCError({ code: 'BAD_REQUEST', message: 'supplier is required' });
  await assertSupplierOwned(db, supplierId, restaurantId);
  if (!amountAgorot || !Number.isSafeInteger(amountAgorot) || amountAgorot <= 0) {
    throw new TRPCError({ code: 'BAD_REQUEST', message: 'amount must be a positive number of agorot' });
  }
  if (!issuedOn) throw new TRPCError({ code: 'BAD_REQUEST', message: 'issue date is required' });

  if (input.invoiceLineId) {
    const [used] = await db
      .select({ id: creditNotes.id })
      .from(creditNotes)
      .where(and(eq(creditNotes.invoiceLineId, input.invoiceLineId), eq(creditNotes.restaurantId, restaurantId)))
      .limit(1);
    if (used) throw new TRPCError({ code: 'CONFLICT', message: 'this credit line is already recorded' });
  }

  const claims = (await loadOwnedClaims(db, restaurantId, [...new Set(input.claimIds)], true)).sort(
    (a, b) => a.claimedAt.getTime() - b.claimedAt.getTime() || a.id.localeCompare(b.id),
  );
  // A gap that already came off a payment only waits for this document: the credit closes it and
  // never comes off again. A credit LINE cannot: its invoice's total is lower by it already.
  const awaiting = input.invoiceLineId ? new Map<string, AwaitingDocument>() : await awaitingDocument(db, restaurantId, { claimIds: claims.map((c) => c.id) });
  for (const c of claims) {
    if (c.supplierId !== supplierId) throw notFound('claim');
    if (awaiting.has(c.id)) continue;
    if (!(CREDITABLE as readonly string[]).includes(c.status) || c.creditedAgorot >= c.amountAgorot) {
      throw new TRPCError({ code: 'CONFLICT', message: `claim is ${c.status}` });
    }
  }

  if (number) {
    const [dup] = await db
      .select({ id: creditNotes.id })
      .from(creditNotes)
      .where(
        and(eq(creditNotes.restaurantId, restaurantId), eq(creditNotes.supplierId, supplierId), eq(creditNotes.number, number)),
      )
      .limit(1);
    if (dup || (await sameNumberNote(db, restaurantId, { supplierId, number, amountAgorot })))
      throw new TRPCError({ code: 'CONFLICT', message: `credit note ${number} is already recorded for this supplier` });
  }

  const { allocations, remainder } = allocateCredit(
    amountAgorot,
    claims.map((c) => {
      const waits = awaiting.get(c.id)?.claimAgorot ?? 0;
      return c.status === 'recovered' ? { id: c.id, amountAgorot: waits, creditedAgorot: 0 } : { id: c.id, amountAgorot: c.amountAgorot + waits, creditedAgorot: c.creditedAgorot };
    }),
  );
  let totalAgorot: number | null = input.invoiceLineId ? null : (input.totalAgorot ?? null);
  if (!input.invoiceLineId && totalAgorot === null) {
    const vat = await claimVatOf(db, restaurantId, allocations.map((a) => a.id));
    totalAgorot = creditValueAgorot(amountAgorot, allocations.map((a) => ({ ...vat.get(a.id)!, agorot: a.agorot })), await creditVatRateBp(db, restaurantId, supplierId));
  }

  const at = input.at ?? new Date();
  let note: { id: string } | undefined;
  try {
    [note] = await db
      .insert(creditNotes)
      .values({
        restaurantId,
        supplierId,
        number,
        amountAgorot,
        totalAgorot,
        issuedOn,
        source: input.invoiceLineId ? 'invoice_line' : 'manual',
        invoiceLineId: input.invoiceLineId ?? null,
        invoiceId,
        note: input.note ?? null,
        idempotencyKey: input.documentId ?? input.idempotencyKey ?? null,
        createdBy: input.actorId ?? null,
        createdAt: at,
      })
      .returning({ id: creditNotes.id });
  } catch (err) {
    // A concurrent duplicate (same number / line / idempotency key) lost the race.
    if ((err as { code?: string }).code === '23505') {
      throw new TRPCError({ code: 'CONFLICT', message: 'this credit note is already recorded' });
    }
    throw err;
  }
  if (!note) throw new Error('credit note insert failed');

  const byId = new Map(claims.map((c) => [c.id, c]));
  for (const a of allocations) {
    const c = byId.get(a.id)!;
    const gap = awaiting.get(a.id);
    const documented = gap ? Math.min(a.agorot, gap.claimAgorot) : 0;
    const fresh = a.agorot - documented;
    if (gap && documented > 0) await documentArrived(db, restaurantId, note.id, gap, documented);
    await db
      .update(recoveryClaims)
      .set({
        ...(fresh > 0 ? { status: 'credited' as const, creditedAgorot: c.creditedAgorot + fresh } : {}),
        creditNoteId: note.id,
        creditedAt: at,
      })
      .where(and(eq(recoveryClaims.id, c.id), eq(recoveryClaims.restaurantId, restaurantId)));
    await db.insert(recoveryEvents).values({
      restaurantId,
      claimId: c.id,
      fromStatus: c.status,
      toStatus: fresh > 0 ? 'credited' : c.status,
      amountAgorot: a.agorot,
      actorId: input.actorId ?? null,
      note: fresh === 0 ? DOCUMENT_ARRIVED_NOTE : number ? `credit note ${number}` : null,
      createdAt: at,
    });
  }
  return {
    creditNoteId: note.id,
    allocatedAgorot: amountAgorot - remainder,
    unallocatedAgorot: remainder,
    creditedClaimIds: allocations.map((a) => a.id),
  };
}

/**
 * Lock every claim a bulk call touches up front, in id order, so two bulk
 * calls naming the same claims in a different order cannot deadlock (40P01).
 * Returns the sorted, de-duplicated ids.
 */
export async function lockClaims(db: Database, restaurantId: string, claimIds: string[]): Promise<string[]> {
  const ids = [...new Set(claimIds)].sort();
  await loadOwnedClaims(db, restaurantId, ids, true);
  return ids;
}

/**
 * Before a re-match deletes an invoice's match runs (and so its discrepancies):
 * claims on them that are still bare `claimed` (or system-written-off) carry no
 * money history — remove them; the re-accepted discrepancies of the new run
 * are claimed again by syncClaims. Any claim further along (letter sent, credit,
 * money back, dispute, a manual write-off) is money history: refuse the
 * re-match (CONFLICT) instead of losing it. The DB backs this up — the claim →
 * discrepancy FK is ON DELETE NO ACTION.
 */
export async function releaseClaimsForRematch(db: Database, restaurantId: string, invoiceId: string): Promise<number> {
  await lockRecovery(db, restaurantId);
  // Releasable: claimReleasableSql — the one rule (the line lock uses it too).
  const claims = rowsOf(
    await db.execute(sql`
      SELECT c.id, ${claimReleasableSql(restaurantId)} AS releasable
      FROM recovery_claims c
      JOIN discrepancies d ON d.id = c.discrepancy_id AND d.restaurant_id = ${restaurantId}
      JOIN match_runs mr ON mr.id = d.match_run_id AND mr.restaurant_id = ${restaurantId}
      WHERE c.restaurant_id = ${restaurantId} AND mr.invoice_id = ${invoiceId}
      ORDER BY c.id
      FOR UPDATE OF c
    `),
  );
  const blocked = claims.filter((r) => r.releasable !== true);
  if (blocked.length > 0) {
    throw appError(
      'CONFLICT',
      'invoice.claimInProgress',
      `this invoice has ${blocked.length} credit claim(s) with history (₪-back tracker) — its match is locked; the claims stay in the tracker`,
      { count: blocked.length },
    );
  }
  if (claims.length === 0) return 0;
  await db
    .delete(recoveryClaims)
    .where(and(eq(recoveryClaims.restaurantId, restaurantId), inArray(recoveryClaims.id, claims.map((r) => String(r.id)))));
  return claims.length;
}

/**
 * Lifecycle history of one claim (oldest first), with WHO did each step
 * (chain-05): the actor's display name and their role in THIS restaurant.
 * A system step (no actor) has both null.
 */
export async function claimHistory(db: Database, restaurantId: string, claimId: string) {
  await loadOwnedClaims(db, restaurantId, [claimId]);
  const res = await db.execute(sql`
    SELECT e.id, e.from_status, e.to_status, e.amount_agorot, e.note, e.created_at, e.actor_id,
           u.name AS actor_name, m.role AS actor_role
    FROM recovery_events e
    LEFT JOIN users u ON u.id = e.actor_id
    LEFT JOIN memberships m ON m.user_id = e.actor_id AND m.restaurant_id = ${restaurantId}
    WHERE e.claim_id = ${claimId}::uuid AND e.restaurant_id = ${restaurantId}
    ORDER BY e.created_at, e.id
  `);
  return rowsOf(res).map((r) => ({
    id: String(r.id),
    fromStatus: (r.from_status as RecoveryStatus | null) ?? null,
    toStatus: String(r.to_status) as RecoveryStatus,
    amountAgorot: r.amount_agorot == null ? null : int(r.amount_agorot),
    note: (r.note as string | null) ?? null,
    createdAt: new Date(String(r.created_at instanceof Date ? r.created_at.toISOString() : r.created_at)),
    actorId: (r.actor_id as string | null) ?? null,
    actorName: (r.actor_name as string | null) ?? null,
    actorRole: (r.actor_role as string | null) ?? null,
  }));
}

/**
 * Auto-advance (W2-10, chain-10): a fully credited claim whose credit line
 * sits on an invoice that is now PAID was offset in that payment — it moves
 * `credited → recovered` by itself, with the note "קוזז בחשבונית X ששולמה
 * dd.MM" (the paid event's time, Israel date) and no actor (a system step). With another credit behind it
 * as well, it waits until that one was used too (recovery/creditUse.ts). A partly credited claim stays: the
 * shortfall is a person's call (a reason). Idempotent.
 * Driven by `payRun.markPaid` (payRun/markPaid.ts), whose undo takes it back. `at` is the
 * payment's day; `recordedAt`, when it was recorded, keeps the claim's history in order.
 */
export async function autoAdvanceOnPaid(db: Database, restaurantId: string, invoiceId: string, at: Date = new Date(), recordedAt: Date = at): Promise<string[]> {
  await lockRecovery(db, restaurantId);
  const behind = (await lineClaimsOf(db, restaurantId, [invoiceId])).get(invoiceId) ?? [];
  const ready = await closableClaims(db, restaurantId, behind);
  if (ready.length === 0) return [];
  const rows = rowsOf(
    await db.execute(sql`
      SELECT c.id, i.invoice_number,
             to_char((${at.toISOString()}::timestamptz AT TIME ZONE rt.timezone), 'DD.MM') AS paid_on
      FROM recovery_claims c
      JOIN invoices i ON i.id = ${invoiceId}::uuid AND i.restaurant_id = ${restaurantId}
      JOIN restaurants rt ON rt.id = ${restaurantId}
      WHERE c.restaurant_id = ${restaurantId} AND c.id IN (${sql.join(ready.map((id) => sql`${id}::uuid`), sql`, `)})
      ORDER BY c.id
    `),
  );
  for (const r of rows) {
    const note = `${LINE_OFFSET_NOTE}${String(r.invoice_number ?? '—')} ששולמה ${String(r.paid_on)}`;
    await db
      .update(recoveryClaims)
      .set({ status: 'recovered', recoveredAt: at, note })
      .where(and(eq(recoveryClaims.id, String(r.id)), eq(recoveryClaims.restaurantId, restaurantId)));
    await db.insert(recoveryEvents).values({
      restaurantId,
      claimId: String(r.id),
      fromStatus: 'credited',
      toStatus: 'recovered',
      actorId: null,
      note,
      createdAt: recordedAt,
    });
  }
  return rows.map((r) => String(r.id));
}
