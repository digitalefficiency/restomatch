import { createHash, randomUUID } from 'node:crypto';
import { TRPCError } from '@trpc/server';
import { AWAITING_QUESTION_SQL, scanAwaitingCountSql } from '@restomatch/charts';
import { and, auditLog, desc, discrepancies, eq, inArray, sql, type Database, type UserRole } from '@restomatch/db';
import { recordAudit } from '../audit';
import { canonicalJson } from '../lifecycle/kernel';
import { discrepancyDecidableSql, INVOICE_PAY_RUN_CANDIDATE, invoiceCheckedSql } from '../lifecycle/predicates';
import type { WAIVE_REASON_CODES } from '../routers/approvals';
import { isVoid } from './consolidated';
import { HELD_AT, lockSupplier, shownComparison } from './consolidatedChoice';

/**
 * Owner decision 01.01.2027 · the release of a consolidated invoice for payment, by the owner or
 * management, any sum. It lifts ONE hold, "waiting for a link", and no other: a duplicate, a count, a
 * question, a page, a missing allocation number hold as before. It closes no claim and moves no leak or
 * spend figure.
 *
 * The record is an audit row (`consolidated.released`) and a compensating one (`consolidated.release_undone`):
 * no table. It holds the token of what the person saw (`seen`); while today's comparison gives the same
 * token the release stands, and when anything in it changed the invoice is held again.
 *
 * `invoices/state.ts` and `routers/payRun.ts` both read it through `releaseStandings`, so every screen
 * built on them agrees.
 */

export const RELEASE_ROLES = ['owner', 'manager'] as const satisfies readonly UserRole[];
type ReasonCode = (typeof WAIVE_REASON_CODES)[number];

/** `live`: lifts the hold · `held`: released once, and something changed since: held again. Absent: never released, or taken back. */
export type ReleaseStanding = 'live' | 'held';

interface ReleaseRow {
  releaseId: string;
  role: UserRole | null;
  seen: string;
  fits: boolean;
  gapAgorot: number | null;
  reasonCode: ReasonCode | null;
  reason: string | null;
  /** The "came without an order" rows this press closed with it: taken back together. */
  arrivalIds: string[];
}

type Row = Record<string, unknown>;
const rowsOf = (res: unknown): Row[] => (Array.isArray(res) ? (res as Row[]) : ((res as { rows?: Row[] }).rows ?? []));
const sha = (v: unknown) => createHash('sha256').update(canonicalJson(v)).digest('hex');
const ACTIONS = ['consolidated.released', 'consolidated.release_undone'] as const;

// ── What the invoice says of itself ──────────────────────────────────────────

interface Facts {
  status: string;
  /** Another hold, or nothing to pay: no release is taken, and none counts. */
  blocked: boolean;
  /** Only this hold: no run yet, or its "came without an order" row is open. */
  waiting: boolean;
  /** The reading asks a person to look (a check that failed, a low confidence): never "everything fits". */
  toReview: boolean;
  arrivals: Array<{ id: string; status: 'open' | 'escalated'; requiresRole: UserRole | null; note: string | null }>;
  /** Supplier, totals and lines, for an invoice that cannot be compared. */
  own: unknown;
}

/** Codes that say what the invoice is, not that something is left to look at. */
const MARKERS = new Set(['consolidated', 'unlinkedPo']);

async function factsOf(db: Database, restaurantId: string, invoiceIds: readonly string[]): Promise<Map<string, Facts>> {
  const ids = sql`ARRAY[${sql.join(invoiceIds.map((id) => sql`${id}::uuid`), sql`, `)}]`;
  const rows = rowsOf(
    await db.execute(sql`
      SELECT i.id, i.status::text AS status, i.supplier_id, i.total_excl_vat::text AS excl, i.vat_amount::text AS vat, i.total_incl_vat::text AS incl,
             i.ocr_payload -> 'raw' -> 'duplicateOf' AS "duplicateOf", i.ocr_payload -> 'raw' -> 'supersededBy' AS "supersededBy",
             i.ocr_payload -> 'raw' -> 'credited' AS credited, i.ocr_payload -> 'raw' -> 'paidWith' AS paid_with,
             i.ocr_payload -> 'raw' -> 'reviewReasons' AS reasons,
             ${invoiceCheckedSql(sql`i.id`, restaurantId)} AS checked,
             ${scanAwaitingCountSql(restaurantId, sql`i`)} AS counting,
             ${AWAITING_QUESTION_SQL} AS question,
             (SELECT jsonb_agg(jsonb_build_object('id', d.id, 'status', d.resolution_status, 'requiresRole', d.requires_role, 'note', d.resolution_note) ORDER BY d.id)
                FROM match_runs mr JOIN discrepancies d ON d.match_run_id = mr.id AND d.restaurant_id = ${restaurantId}
               WHERE mr.invoice_id = i.id AND mr.restaurant_id = ${restaurantId}
                 AND d.type = 'UNORDERED_ARRIVAL' AND ${discrepancyDecidableSql(sql`d.resolution_status`)}) AS arrivals,
             (SELECT jsonb_agg(jsonb_build_array(l.raw_description, l.supplier_sku, l.qty_billed::text, l.unit, l.unit_price_billed::text, l.line_total::text) ORDER BY l.id)
                FROM invoice_lines l WHERE l.invoice_id = i.id) AS lines
        FROM invoices i
       WHERE i.restaurant_id = ${restaurantId} AND i.id = ANY(${ids})
         AND i.ocr_payload -> 'raw' ->> 'kind' = 'consolidated'
    `),
  );
  return new Map(
    rows.map((r) => {
      const status = String(r.status);
      const arrivals = (r.arrivals as Facts['arrivals'] | null) ?? [];
      const codes = Array.isArray(r.reasons) ? (r.reasons as unknown[]).map((c) => (typeof c === 'string' ? c : String((c as { code?: unknown } | null)?.code ?? ''))) : [];
      return [
        String(r.id),
        {
          status,
          blocked:
            // Being read or paid: not the pay run's. Disputed: a gap is open on it.
            !(INVOICE_PAY_RUN_CANDIDATE as readonly string[]).includes(status) ||
            status === 'disputed' ||
            isVoid(r) ||
            r.paid_with != null ||
            Number(r.incl ?? 0) < 0 ||
            (r.checked !== true && r.counting === true) ||
            (r.checked !== true && r.question === true),
          waiting: r.checked !== true || arrivals.length > 0,
          toReview: codes.some((c) => c !== '' && !MARKERS.has(c)),
          arrivals,
          own: { supplier: r.supplier_id ?? null, totals: [r.excl ?? null, r.vat ?? null, r.incl ?? null], lines: r.lines ?? [], status },
        },
      ];
    }),
  );
}

interface Seen {
  seen: string;
  fits: boolean;
  /** Null: it could not be compared with any note. */
  gapAgorot: number | null;
}

/** What a person is shown now, as one token. */
async function seenNow(db: Database, restaurantId: string, invoiceId: string, facts: Facts): Promise<Seen> {
  const c = await shownComparison(db, restaurantId, invoiceId);
  if (!c) return { seen: sha(facts.own), fits: false, gapAgorot: null };
  const fits = c.fits && !facts.toReview;
  return { seen: sha({ seen: c.seen, fits }), fits, gapAgorot: c.gapAgorot };
}

// ── The record ───────────────────────────────────────────────────────────────

interface StandingRow {
  was: ReleaseRow;
  at: Date;
}

/** The last release of each invoice that was not taken back. One query, whatever the number of invoices. */
async function standingRows(db: Database, restaurantId: string, invoiceIds: readonly string[]): Promise<Map<string, StandingRow>> {
  if (invoiceIds.length === 0) return new Map();
  const rows = await db
    .selectDistinctOn([auditLog.entityId], { invoiceId: auditLog.entityId, action: auditLog.action, after: auditLog.after, at: auditLog.at })
    .from(auditLog)
    .where(
      and(
        eq(auditLog.restaurantId, restaurantId),
        eq(auditLog.entityType, 'invoice'),
        inArray(auditLog.entityId, [...invoiceIds]),
        inArray(auditLog.action, [...ACTIONS]),
      ),
    )
    .orderBy(auditLog.entityId, desc(auditLog.at), desc(auditLog.id));
  return new Map(rows.filter((r) => r.action === 'consolidated.released').map((r) => [r.invoiceId!, { was: r.after as ReleaseRow, at: r.at }]));
}

/**
 * Which of these unpaid consolidated invoices a release lifts the hold of, now. The comparison is loaded
 * only for an invoice whose release was not taken back.
 */
export async function releaseStandings(db: Database, restaurantId: string, invoiceIds: readonly string[]): Promise<Map<string, ReleaseStanding>> {
  const standing = await standingRows(db, restaurantId, invoiceIds);
  const out = new Map<string, ReleaseStanding>();
  if (standing.size === 0) return out;
  const facts = await factsOf(db, restaurantId, [...standing.keys()]);
  // Side by side: each comparison is a chain of small reads, and the connection sends those of all of them together.
  await Promise.all(
    [...standing].map(async ([id, { was }]) => {
      const f = facts.get(id);
      // No longer a consolidated invoice: what it is now decides.
      if (f) out.set(id, (await isLive(db, restaurantId, id, f, was)) ? 'live' : 'held');
    }),
  );
  return out;
}

const isLive = async (db: Database, restaurantId: string, invoiceId: string, f: Facts, was: ReleaseRow) =>
  !f.blocked && f.arrivals.length === 0 && (await seenNow(db, restaurantId, invoiceId, f)).seen === was.seen;

// ── What the screen gets ─────────────────────────────────────────────────────

export interface ConsolidatedReleaseView {
  /** The invoice waits for a release now, and for nothing that must be answered first. */
  waiting: boolean;
  /** The viewer may release it (`waiting`, and the owner or management). */
  canRelease: boolean;
  /** Nothing is left to ask: one press. Otherwise the server wants a reason. */
  fits: boolean;
  /** Sent back with the press. */
  seen: string;
  /** The release that was not taken back: a role and a date, never a name. */
  release: { releaseId: string; role: UserRole | null; at: string; reasonCode: string | null; reason: string | null; upToDate: boolean } | null;
  /** The viewer may take it back: until it is paid. */
  canUndo: boolean;
}

const mayRelease = (role: UserRole) => (RELEASE_ROLES as readonly UserRole[]).includes(role);

/** Null when it is not a consolidated invoice. */
export async function consolidatedReleaseView(db: Database, restaurantId: string, invoiceId: string, role: UserRole): Promise<ConsolidatedReleaseView | null> {
  const facts = (await factsOf(db, restaurantId, [invoiceId])).get(invoiceId);
  if (!facts) return null;
  const standing = (await standingRows(db, restaurantId, [invoiceId])).get(invoiceId);
  const now = await seenNow(db, restaurantId, invoiceId, facts);
  const upToDate = !!standing && !facts.blocked && facts.arrivals.length === 0 && standing.was.seen === now.seen;
  const waiting = !facts.blocked && !upToDate && (facts.waiting || !!standing);
  return {
    waiting,
    canRelease: waiting && mayRelease(role),
    fits: now.fits,
    seen: now.seen,
    release: standing
      ? { releaseId: standing.was.releaseId, role: standing.was.role, at: standing.at.toISOString(), reasonCode: standing.was.reasonCode, reason: standing.was.reason, upToDate }
      : null,
    canUndo: upToDate && mayRelease(role),
  };
}

// ── The two presses ──────────────────────────────────────────────────────────

interface Actor {
  restaurantId: string;
  userId: string;
  role: UserRole;
}

/** The locks of both presses, in the order every decision takes them (approvals `inTx`): recovery, then the supplier. */
async function lock(db: Database, restaurantId: string, invoiceId: string) {
  await db.execute(sql`select pg_advisory_xact_lock(hashtext(${'recovery:' + restaurantId}))`);
  await lockSupplier(db, restaurantId, invoiceId);
  await db.execute(sql`SELECT 1 FROM invoices WHERE id = ${invoiceId} AND restaurant_id = ${restaurantId} FOR NO KEY UPDATE`);
}

/**
 * Releases the invoice for payment. Refused (CONFLICT) when it, its notes or its sums are not as the
 * person saw them, and when it does not wait for a release; BAD_REQUEST without a reason when not
 * everything fits. The same release again answers with the one that stands (`recorded: false`).
 */
export async function releaseConsolidated(
  db: Database,
  actor: Actor,
  input: { invoiceId: string; seen: string; reasonCode?: ReasonCode; reason?: string },
): Promise<{ releaseId: string; recorded: boolean }> {
  const { restaurantId } = actor;
  const { invoiceId } = input;
  if (!mayRelease(actor.role)) throw new TRPCError({ code: 'FORBIDDEN', message: `role ${actor.role} cannot release an invoice` });
  await lock(db, restaurantId, invoiceId);
  const facts = (await factsOf(db, restaurantId, [invoiceId])).get(invoiceId);
  if (!facts) throw new TRPCError({ code: 'BAD_REQUEST', message: 'not a consolidated invoice' });
  const standing = (await standingRows(db, restaurantId, [invoiceId])).get(invoiceId);
  const now = facts.blocked ? null : await seenNow(db, restaurantId, invoiceId, facts);
  if (!now || now.seen !== input.seen) throw new TRPCError({ code: 'CONFLICT', message: 'the invoice or its delivery notes changed' });
  if (standing && facts.arrivals.length === 0 && standing.was.seen === now.seen) return { releaseId: standing.was.releaseId, recorded: false };
  if (!facts.waiting && !standing) throw new TRPCError({ code: 'CONFLICT', message: 'the invoice does not wait for a release' });
  const reason = input.reason?.trim() || null;
  if (!now.fits && (!input.reasonCode || !reason)) throw new TRPCError({ code: 'BAD_REQUEST', message: 'a release with a gap needs a reason' });

  const releaseId = randomUUID();
  const reasonCode = now.fits ? null : input.reasonCode!;
  for (const a of facts.arrivals) {
    await db
      .update(discrepancies)
      .set({ resolutionStatus: 'rejected', resolvedBy: actor.userId, resolvedAt: HELD_AT, resolutionNote: now.fits ? null : reason })
      .where(and(eq(discrepancies.id, a.id), eq(discrepancies.restaurantId, restaurantId)));
    await recordAudit(db, {
      restaurantId,
      userId: actor.userId,
      action: 'discrepancy.rejected',
      entityType: 'discrepancy',
      entityId: a.id,
      before: { status: a.status, requiresRole: a.requiresRole, note: a.note },
      after: { status: 'rejected', decision: 'rejected', reason: now.fits ? null : reason, reasonCode: reasonCode ?? 'reviewed', role: actor.role, channel: 'consolidated', releaseId, amountAgorot: 0 },
      at: HELD_AT,
    });
  }
  const after: ReleaseRow = {
    releaseId,
    role: actor.role,
    seen: now.seen,
    fits: now.fits,
    gapAgorot: now.gapAgorot,
    reasonCode,
    reason: now.fits ? null : reason,
    arrivalIds: facts.arrivals.map((a) => a.id),
  };
  await recordAudit(db, { restaurantId, userId: actor.userId, action: 'consolidated.released', entityType: 'invoice', entityId: invoiceId, after, at: HELD_AT });
  return { releaseId, recorded: true };
}

/**
 * Takes the release back: the invoice is held as before, and so is what the press closed with it. By the
 * owner or management, until the invoice is paid. Asked twice, it answers the same.
 */
export async function undoConsolidatedRelease(db: Database, actor: Actor, input: { invoiceId: string; releaseId: string }): Promise<{ undone: true }> {
  const { restaurantId } = actor;
  const { invoiceId, releaseId } = input;
  if (!mayRelease(actor.role)) throw new TRPCError({ code: 'FORBIDDEN', message: `role ${actor.role} cannot take a release back` });
  await lock(db, restaurantId, invoiceId);
  const standing = (await standingRows(db, restaurantId, [invoiceId])).get(invoiceId);
  if (standing?.was.releaseId !== releaseId) {
    const [done] = await db
      .select({ id: auditLog.id })
      .from(auditLog)
      .where(
        and(
          eq(auditLog.restaurantId, restaurantId),
          eq(auditLog.entityType, 'invoice'),
          eq(auditLog.entityId, invoiceId),
          eq(auditLog.action, 'consolidated.release_undone'),
          sql`${auditLog.before} ->> 'releaseId' = ${releaseId}`,
        ),
      )
      .limit(1);
    if (done && !standing) return { undone: true };
    throw new TRPCError({ code: 'CONFLICT', message: 'nothing to undo' });
  }
  const [inv] = rowsOf(await db.execute(sql`SELECT status::text AS status FROM invoices WHERE id = ${invoiceId} AND restaurant_id = ${restaurantId}`));
  if (!inv || inv.status === 'paid') throw new TRPCError({ code: 'CONFLICT', message: 'the invoice is already paid' });

  for (const id of standing.was.arrivalIds) {
    // Only what this press closed, and only while nobody decided it since.
    const [last] = await db
      .select({ id: auditLog.id, before: auditLog.before, after: auditLog.after })
      .from(auditLog)
      .where(and(eq(auditLog.restaurantId, restaurantId), eq(auditLog.entityType, 'discrepancy'), eq(auditLog.entityId, id)))
      .orderBy(desc(auditLog.at), desc(auditLog.id))
      .limit(1);
    if ((last?.after as { releaseId?: string } | null)?.releaseId !== releaseId) continue;
    const before = last!.before as Facts['arrivals'][number];
    const [row] = await db
      .update(discrepancies)
      .set({ resolutionStatus: before.status, resolvedBy: null, resolvedAt: null, resolutionNote: before.note })
      .where(and(eq(discrepancies.id, id), eq(discrepancies.restaurantId, restaurantId), eq(discrepancies.resolutionStatus, 'rejected')))
      .returning({ id: discrepancies.id });
    if (!row) continue;
    await recordAudit(db, {
      restaurantId,
      userId: actor.userId,
      action: 'discrepancy.reopened',
      entityType: 'discrepancy',
      entityId: id,
      before: { status: 'rejected', undoes: last!.id },
      after: { status: before.status, requiresRole: before.requiresRole, role: actor.role },
      at: HELD_AT,
    });
  }
  await recordAudit(db, {
    restaurantId,
    userId: actor.userId,
    action: 'consolidated.release_undone',
    entityType: 'invoice',
    entityId: invoiceId,
    before: { releaseId },
    after: { role: actor.role },
    at: HELD_AT,
  });
  return { undone: true };
}
