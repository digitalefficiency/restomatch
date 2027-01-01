import { TRPCError } from '@trpc/server';
import { and, creditNotes, eq, inArray, paymentDeductions, recoveryClaims, recoveryEvents, sql, type Database, type RecoveryStatus } from '@restomatch/db';
import { recordAudit } from '../audit';
import { appError } from '../errors';
import { NEVER_CLAIMABLE_TYPES, vatBasisOf } from '../lib/claims';
import { owedAgorot } from './owed';
import { DISCREPANCY_CLAIMED, statusInSql } from '../lifecycle/predicates';
import { creditVatRateBp, exclVatAgorot, lockRecovery } from './service';

/**
 * What came off a payment, and what is left to come off. `payment_deductions` is the one ledger:
 *
 *   invoice + credit            the credit came off this invoice's payment
 *   invoice + request           an accepted gap came off; its credit document has not arrived
 *   invoice + request + credit  … and this document arrived later: nothing more comes off for it
 *   credit alone                the credit was settled outside the system
 *
 * Left of a credit = its value incl. VAT, less its rows, less what a person already closed as money
 * back before this ledger existed. A credit line inside an invoice (`invoice_line`) is in that
 * invoice's total already, so it is never here.
 *
 * A request closes by itself (`credited → recovered`) only when all of it is credited and every
 * credit behind it was used. Every writer holds the recovery lock. Integer agorot, incl. VAT.
 */

/** Event notes of the ledger's own steps (with no actor): what tells them from a person's. */
export const OFFSET_NOTE = 'קוזז בתשלום';
export const OFFSET_UNDONE_NOTE = 'הקיזוז בתשלום בוטל';
export const DOCUMENT_ARRIVED_NOTE = 'הגיעה חשבונית זיכוי';

const rowsOf = (res: unknown) =>
  (Array.isArray(res) ? res : ((res as { rows?: unknown[] }).rows ?? [])) as Array<Record<string, unknown>>;
const uuids = (ids: readonly string[]) => sql.join(ids.map((id) => sql`${id}::uuid`), sql`, `);

/** Incl. VAT, half-up, from an amount on its own basis ('vat' is a sum of VAT: it stays as it is). */
export function inclVatAgorot(agorot: number, basis: 'incl' | 'excl' | 'vat', rateBp: number): number {
  return basis === 'excl' ? Math.floor((2 * agorot * (10_000 + rateBp) + 10_000) / 20_000) : agorot;
}
/** The way back: exact for every amount `inclVatAgorot` made at the same rate. */
function onBasis(inclAgorot: number, basis: 'incl' | 'excl' | 'vat', rateBp: number): number {
  return basis === 'excl' && inclAgorot > 0 ? exclVatAgorot(inclAgorot, 'incl', rateBp) : inclAgorot;
}

/** The claim (alias c) was closed by this ledger, not by a person. */
const closedByLedger = (restaurantId: string) => sql`COALESCE((
  SELECT e.actor_id IS NULL AND e.note = ${OFFSET_NOTE} FROM recovery_events e
  WHERE e.claim_id = c.id AND e.restaurant_id = ${restaurantId} AND e.to_status = 'recovered' AND e.from_status IS DISTINCT FROM 'recovered'
  ORDER BY e.created_at DESC, e.id DESC LIMIT 1), false)`;

/** The credit (alias cn) paid part of the claim (alias c): its event carries the credit's own instant. */
const fundedBy = (restaurantId: string) => sql`((c.credit_note_id = cn.id OR EXISTS (
  SELECT 1 FROM recovery_events e WHERE e.claim_id = c.id AND e.restaurant_id = ${restaurantId}
    AND e.created_at = cn.created_at AND e.amount_agorot > 0 AND e.from_status IS NOT NULL
    AND e.note IS DISTINCT FROM ${OFFSET_NOTE} AND c.supplier_id = cn.supplier_id))
  -- Not where it only documents a gap that had already come off.
  AND NOT EXISTS (SELECT 1 FROM payment_deductions gap WHERE gap.claim_id = c.id AND gap.credit_note_id = cn.id AND gap.restaurant_id = ${restaurantId}))`;

export interface SupplierCredit {
  creditNoteId: string;
  supplierId: string;
  supplierName: string | null;
  supplierNameEn: string | null;
  number: string | null;
  /** yyyy-MM-dd */
  issuedOn: string;
  /** The document it was recorded from, if any. */
  documentId: string | null;
  /** All of it, incl. VAT. */
  valueAgorot: number;
  /** What can still come off, incl. VAT. */
  leftAgorot: number;
}

/** The credits a supplier gave (never a credit line inside an invoice), oldest first. */
export async function creditsOf(db: Database, restaurantId: string, of: { supplierIds: readonly string[] } | { creditNoteIds: readonly string[] } | 'all'): Promise<SupplierCredit[]> {
  let scope = sql`TRUE`;
  if (of !== 'all') {
    const ids = 'supplierIds' in of ? of.supplierIds : of.creditNoteIds;
    if (ids.length === 0) return [];
    scope = 'supplierIds' in of ? sql`cn.supplier_id IN (${uuids(ids)})` : sql`cn.id IN (${uuids(ids)})`;
  }
  const rows = rowsOf(
    await db.execute(sql`
      SELECT cn.id, cn.supplier_id, s.name AS supplier_name, s.name_en AS supplier_name_en, cn.number,
             cn.issued_on::text AS issued_on, doc.id AS document_id, cn.amount_agorot, cn.total_agorot,
             round(abs(doc.total_incl_vat) * 100)::bigint AS document_agorot,
             round(COALESCE(s.vat_rate, rt.vat_rate) * 10000)::int AS rate_bp,
             COALESCE(led.used, 0)::bigint AS used, COALESCE(led.gaps, 0)::int AS gaps,
             COALESCE(closed.agorot, 0)::bigint AS closed
      FROM credit_notes cn
      JOIN suppliers s ON s.id = cn.supplier_id AND s.restaurant_id = cn.restaurant_id
      JOIN restaurants rt ON rt.id = cn.restaurant_id
      LEFT JOIN invoices doc ON doc.id = cn.idempotency_key AND doc.restaurant_id = cn.restaurant_id
      LEFT JOIN LATERAL (
        SELECT SUM(pd.amount_agorot) AS used, COUNT(pd.claim_id) AS gaps FROM payment_deductions pd
        WHERE pd.credit_note_id = cn.id AND pd.restaurant_id = cn.restaurant_id
      ) led ON true
      LEFT JOIN LATERAL (
        -- Closed as money back by a person: that share of the credit is settled.
        SELECT SUM(COALESCE((SELECT SUM(e.amount_agorot) FROM recovery_events e
                             WHERE e.claim_id = c.id AND e.restaurant_id = cn.restaurant_id AND e.created_at = cn.created_at
                               AND e.amount_agorot > 0 AND e.from_status IS NOT NULL AND e.note IS DISTINCT FROM ${OFFSET_NOTE}), c.credited_agorot)) AS agorot
        FROM recovery_claims c
        WHERE c.restaurant_id = cn.restaurant_id AND c.supplier_id = cn.supplier_id AND c.status = 'recovered'
          AND ${fundedBy(restaurantId)} AND NOT ${closedByLedger(restaurantId)}
      ) closed ON true
      WHERE cn.restaurant_id = ${restaurantId}::uuid AND cn.source = 'manual' AND ${scope}
      ORDER BY cn.issued_on, cn.id
    `),
  );
  return rows.map((r) => {
    const amount = Number(r.amount_agorot);
    const document = Number(r.document_agorot ?? 0);
    const value = Number(r.total_agorot ?? 0) || document || inclVatAgorot(amount, 'excl', Number(r.rate_bp));
    const closed = Number(r.closed);
    const settled = closed >= amount ? value : Math.round((closed * value) / amount);
    const left = Math.max(0, value - Number(r.used) - settled);
    return {
      creditNoteId: String(r.id),
      supplierId: String(r.supplier_id),
      supplierName: (r.supplier_name as string | null) ?? null,
      supplierNameEn: (r.supplier_name_en as string | null) ?? null,
      number: (r.number as string | null) || null,
      issuedOn: String(r.issued_on),
      documentId: (r.document_id as string | null) ?? null,
      valueAgorot: value,
      // A document that arrived for a gap already taken off may differ from it by the rounding of VAT.
      leftAgorot: Number(r.gaps) > 0 && left <= 2 * Number(r.gaps) ? 0 : left,
    };
  });
}

export interface OpenGap {
  claimId: string;
  discrepancyId: string;
  invoiceId: string;
  type: string;
  status: RecoveryStatus;
  /** The supplier was already told (a letter or a message went out). */
  told: boolean;
  productName: string | null;
  productNameEn: string | null;
  /** Still owed, on the request's own basis. */
  owedAgorot: number;
  /** The same, incl. VAT: what comes off. */
  leftAgorot: number;
}

/** Statuses of a request that comes off a payment. One the supplier disputes waits for a person. */
const COMES_OFF: readonly RecoveryStatus[] = ['claimed', 'letter_sent', 'acknowledged', 'credited'];

/** The accepted gaps of these invoices with money still owed on them, oldest first. */
export async function openGapsOf(db: Database, restaurantId: string, invoiceIds: readonly string[]): Promise<OpenGap[]> {
  if (invoiceIds.length === 0) return [];
  const rows = rowsOf(
    await db.execute(sql`
      SELECT c.id, c.discrepancy_id, c.invoice_id, c.status, c.letter_sent_at, c.amount_agorot, c.credited_agorot,
             GREATEST(0, c.amount_agorot - c.credited_agorot) AS outstanding, mr.invoice_id AS finding_invoice_id, d.type,
             round(COALESCE(s.vat_rate, rt.vat_rate) * 10000)::int AS rate_bp,
             COALESCE(p.canonical_name, il.raw_description) AS product_name, COALESCE(p.name_en, il.raw_description_en) AS product_name_en
      FROM recovery_claims c
      JOIN restaurants rt ON rt.id = c.restaurant_id
      JOIN discrepancies d ON d.id = c.discrepancy_id AND d.restaurant_id = c.restaurant_id
      JOIN match_runs mr ON mr.id = d.match_run_id AND mr.restaurant_id = c.restaurant_id
      LEFT JOIN suppliers s ON s.id = c.supplier_id AND s.restaurant_id = c.restaurant_id
      LEFT JOIN products p ON p.id = d.product_id AND p.restaurant_id = c.restaurant_id
      LEFT JOIN invoice_lines il ON il.id = d.invoice_line_id
      WHERE c.restaurant_id = ${restaurantId}::uuid AND c.invoice_id IN (${uuids(invoiceIds)})
        AND c.status IN (${sql.join(COMES_OFF.map((s) => sql`${s}`), sql`, `)})
        AND c.amount_agorot > c.credited_agorot
        AND ${statusInSql(sql`d.resolution_status`, DISCREPANCY_CLAIMED)}
        -- A whole invoice billed twice is never paid at all, so nothing comes off it.
        AND d.type NOT IN ('DUPLICATE_INVOICE', ${sql.join(NEVER_CLAIMABLE_TYPES.map((t) => sql`${t}`), sql`, `)})
      ORDER BY c.claimed_at, c.id
    `),
  );
  const owed = await owedAgorot(db, restaurantId, rows as never);
  return rows.flatMap((r, k) =>
    owed[k]! <= 0
      ? []
      : [
          {
            claimId: String(r.id),
            discrepancyId: String(r.discrepancy_id),
            invoiceId: String(r.invoice_id),
            type: String(r.type),
            status: String(r.status) as RecoveryStatus,
            told: r.letter_sent_at != null || r.status !== 'claimed',
            productName: (r.product_name as string | null) ?? null,
            productNameEn: (r.product_name_en as string | null) ?? null,
            owedAgorot: owed[k]!,
            leftAgorot: inclVatAgorot(owed[k]!, vatBasisOf(String(r.type)), Number(r.rate_bp)),
          },
        ],
  );
}

/** One row that comes off one invoice. */
export interface Taken {
  kind: 'credit' | 'gap';
  invoiceId: string;
  creditNoteId: string | null;
  claimId: string | null;
  /** Incl. VAT. */
  amountAgorot: number;
  /** Of a gap: the same, on the request's own basis. */
  claimAgorot: number | null;
  /** Of a gap: nothing is owed on the request after it; and where the request stood, for the undo. */
  closes?: boolean;
  fromStatus?: RecoveryStatus;
}

interface Who {
  db: Database;
  restaurantId: string;
  userId: string;
}

/** The value incl. VAT is fixed at the first use, whatever happens to a VAT rate later. */
async function freezeValue(db: Database, restaurantId: string, credits: readonly SupplierCredit[]): Promise<void> {
  if (credits.length === 0) return;
  await db.execute(sql`
    UPDATE credit_notes cn SET total_agorot = x.total FROM (VALUES ${sql.join(credits.map((c) => sql`(${c.creditNoteId}::uuid, ${c.valueAgorot}::bigint)`), sql`, `)}) AS x(id, total)
    WHERE cn.id = x.id AND cn.restaurant_id = ${restaurantId}::uuid AND cn.total_agorot IS NULL
  `);
}

const event = (restaurantId: string, e: { claimId: string; from: RecoveryStatus; to: RecoveryStatus; note: string; at: Date; agorot?: number; actorId?: string }) => ({
  restaurantId,
  claimId: e.claimId,
  fromStatus: e.from,
  toStatus: e.to,
  amountAgorot: e.agorot ?? null,
  actorId: e.actorId ?? null,
  note: e.note,
  createdAt: e.at,
});

/**
 * The requests behind these credits follow them: fully credited and every credit used → money is back
 * (`day`); a credit that is free again → back to credited. `claimIds`: requests with nothing owed any more, to look at as well.
 */
async function followCredits(w: Who, of: { creditNoteIds: readonly string[]; claimIds?: readonly string[] }, day: Date, now: Date): Promise<void> {
  const notes = [...new Set(of.creditNoteIds)];
  const extra = [...new Set(of.claimIds ?? [])];
  if (notes.length + extra.length === 0) return;
  const rid = w.restaurantId;
  const rows = rowsOf(
    await w.db.execute(sql`
      SELECT c.id, c.status, c.credited_agorot >= c.amount_agorot AS whole, ${closedByLedger(rid)} AS by_ledger,
             ARRAY(SELECT cn.id::text FROM credit_notes cn WHERE cn.restaurant_id = c.restaurant_id AND cn.supplier_id = c.supplier_id AND cn.source = 'manual' AND ${fundedBy(rid)}) AS credits,
             EXISTS (SELECT 1 FROM credit_notes cn JOIN invoices i ON i.id = cn.invoice_id AND i.restaurant_id = cn.restaurant_id
                     WHERE cn.restaurant_id = c.restaurant_id AND cn.supplier_id = c.supplier_id AND cn.source = 'invoice_line' AND i.status <> 'paid' AND ${fundedBy(rid)}) AS line_waits
      FROM recovery_claims c
      WHERE c.restaurant_id = ${rid}::uuid AND c.status IN ('credited', 'recovered') AND (
        ${extra.length ? sql`c.id IN (${uuids(extra)})` : sql`FALSE`}
        OR ${notes.length ? sql`EXISTS (SELECT 1 FROM credit_notes cn WHERE cn.id IN (${uuids(notes)}) AND cn.restaurant_id = c.restaurant_id AND ${fundedBy(rid)})` : sql`FALSE`})
      ORDER BY c.id FOR UPDATE OF c
    `),
  );
  const left = new Map((await creditsOf(w.db, rid, { creditNoteIds: [...new Set(rows.flatMap((r) => r.credits as string[]))] })).map((c) => [c.creditNoteId, c.leftAgorot]));
  const close: string[] = [];
  const reopen: string[] = [];
  for (const r of rows) {
    const used = r.line_waits !== true && (r.credits as string[]).every((id) => (left.get(id) ?? 0) === 0);
    if (r.status === 'credited' && (r.whole === true || extra.includes(String(r.id))) && used) close.push(String(r.id));
    if (r.status === 'recovered' && r.by_ledger === true && !used) reopen.push(String(r.id));
  }
  const mine = (ids: string[]) => and(eq(recoveryClaims.restaurantId, rid), inArray(recoveryClaims.id, ids));
  if (close.length) {
    await w.db.update(recoveryClaims).set({ status: 'recovered', recoveredAt: day }).where(mine(close));
    await w.db.insert(recoveryEvents).values(close.map((claimId) => event(rid, { claimId, from: 'credited', to: 'recovered', note: OFFSET_NOTE, at: new Date(now.getTime() + 1) })));
  }
  if (reopen.length) {
    await w.db.update(recoveryClaims).set({ status: 'credited', recoveredAt: null }).where(mine(reopen));
    await w.db.insert(recoveryEvents).values(reopen.map((claimId) => event(rid, { claimId, from: 'recovered', to: 'credited', note: OFFSET_UNDONE_NOTE, at: now, actorId: w.userId })));
  }
}

/**
 * Write what came off, and move the requests with it. The caller holds the recovery lock and has
 * just computed `taken` under it.
 */
export async function takeOff(w: Who, taken: readonly Taken[], payDay: Date, now: Date): Promise<void> {
  if (taken.length === 0) return;
  const rid = w.restaurantId;
  const creditNoteIds = taken.flatMap((t) => (t.creditNoteId ? [t.creditNoteId] : []));
  await freezeValue(w.db, rid, await creditsOf(w.db, rid, { creditNoteIds }));
  await w.db.insert(paymentDeductions).values(
    taken.map((t) => ({ restaurantId: rid, invoiceId: t.invoiceId, claimId: t.claimId, creditNoteId: t.creditNoteId, amountAgorot: t.amountAgorot, vatBasis: 'incl_vat' as const, createdBy: w.userId, createdAt: now })),
  );
  const gaps = taken.filter((t) => t.kind === 'gap');
  const closing: string[] = [];
  if (gaps.length) {
    const claims = await w.db
      .select()
      .from(recoveryClaims)
      .where(and(eq(recoveryClaims.restaurantId, rid), inArray(recoveryClaims.id, gaps.map((g) => g.claimId!))))
      .orderBy(recoveryClaims.id)
      .for('update');
    for (const c of claims) {
      const gap = gaps.find((g) => g.claimId === c.id)!;
      const agorot = gap.claimAgorot!;
      // The invoice's cap may leave less than the stored request: what the cap leaves is all of it.
      const whole = gap.closes === true || c.creditedAgorot + agorot >= c.amountAgorot;
      if (whole) closing.push(c.id);
      const to = whole ? ('credited' as const) : c.status;
      await w.db.update(recoveryClaims).set({ status: to, creditedAgorot: c.creditedAgorot + agorot }).where(and(eq(recoveryClaims.id, c.id), eq(recoveryClaims.restaurantId, rid)));
      await w.db.insert(recoveryEvents).values(event(rid, { claimId: c.id, from: c.status, to, note: OFFSET_NOTE, at: now, agorot }));
    }
  }
  await followCredits(w, { creditNoteIds, claimIds: closing }, payDay, now);
}

/** Take back everything that came off these invoices. `taken` is what the mark recorded for them. */
export async function putBack(w: Who, invoiceIds: readonly string[], taken: readonly Taken[], now: Date): Promise<void> {
  if (invoiceIds.length === 0) return;
  const rid = w.restaurantId;
  const gone = await w.db
    .delete(paymentDeductions)
    .where(and(eq(paymentDeductions.restaurantId, rid), inArray(paymentDeductions.invoiceId, [...invoiceIds])))
    .returning({ claimId: paymentDeductions.claimId, creditNoteId: paymentDeductions.creditNoteId, amountAgorot: paymentDeductions.amountAgorot });
  const gaps = taken.flatMap((t) => (t.kind === 'gap' && t.claimId && t.claimAgorot && t.fromStatus ? [{ claimId: t.claimId, claimAgorot: t.claimAgorot, fromStatus: t.fromStatus }] : []));
  for (const g of gaps.sort((a, b) => a.claimId.localeCompare(b.claimId))) {
    const rows = gone.filter((r) => r.claimId === g.claimId);
    if (rows.length === 0) continue;
    const [c] = await w.db.select().from(recoveryClaims).where(and(eq(recoveryClaims.id, g.claimId), eq(recoveryClaims.restaurantId, rid))).for('update');
    if (!c) continue;
    // What a document confirmed since is a credit like any other: it stays credited, and free to come off.
    const noted = rows.some((r) => r.creditNoteId !== null);
    const bare = rows.filter((r) => r.creditNoteId === null).reduce((n, r) => n + r.amountAgorot, 0);
    const back = noted ? Math.min(g.claimAgorot, await basisAgorot(w.db, rid, c, bare)) : g.claimAgorot;
    const to = noted ? ('credited' as const) : g.fromStatus;
    await w.db
      .update(recoveryClaims)
      .set({ status: to, creditedAgorot: Math.max(0, c.creditedAgorot - back), recoveredAt: null })
      .where(and(eq(recoveryClaims.id, c.id), eq(recoveryClaims.restaurantId, rid)));
    await w.db.insert(recoveryEvents).values(event(rid, { claimId: c.id, from: c.status, to, note: OFFSET_UNDONE_NOTE, at: now, actorId: w.userId }));
  }
  await followCredits(w, { creditNoteIds: gone.flatMap((r) => (r.creditNoteId ? [r.creditNoteId] : [])) }, now, now);
}

async function basisAgorot(db: Database, restaurantId: string, claim: { discrepancyId: string; supplierId: string | null }, incl: number): Promise<number> {
  if (incl <= 0) return 0;
  const [d] = rowsOf(await db.execute(sql`SELECT type FROM discrepancies WHERE id = ${claim.discrepancyId}::uuid AND restaurant_id = ${restaurantId}::uuid`));
  const basis = vatBasisOf(String(d?.type));
  return onBasis(incl, basis, basis === 'excl' && claim.supplierId ? await creditVatRateBp(db, restaurantId, claim.supplierId) : 0);
}

// ── a gap that came off, and its document ────────────────────────────────────

export interface AwaitingDocument {
  claimId: string;
  /** The invoice whose payment it came off. */
  invoiceId: string | null;
  /** Came off with no document yet: on the request's own basis, and incl. VAT. */
  claimAgorot: number;
  agorot: number;
}

/** Requests whose money came off a payment while the credit document has not arrived. */
export async function awaitingDocument(db: Database, restaurantId: string, of: { supplierIds?: readonly string[]; claimIds?: readonly string[] } = {}): Promise<Map<string, AwaitingDocument>> {
  if (of.supplierIds?.length === 0 || of.claimIds?.length === 0) return new Map();
  const rows = rowsOf(
    await db.execute(sql`
      SELECT c.id, d.type, c.credited_agorot, round(COALESCE(s.vat_rate, rt.vat_rate) * 10000)::int AS rate_bp,
             min(pd.invoice_id::text) AS invoice_id, SUM(pd.amount_agorot)::bigint AS agorot
      FROM payment_deductions pd
      JOIN recovery_claims c ON c.id = pd.claim_id AND c.restaurant_id = pd.restaurant_id
      JOIN discrepancies d ON d.id = c.discrepancy_id AND d.restaurant_id = c.restaurant_id
      JOIN restaurants rt ON rt.id = c.restaurant_id
      LEFT JOIN suppliers s ON s.id = c.supplier_id AND s.restaurant_id = c.restaurant_id
      WHERE pd.restaurant_id = ${restaurantId}::uuid AND pd.credit_note_id IS NULL
        ${of.supplierIds ? sql`AND c.supplier_id IN (${uuids(of.supplierIds)})` : sql``}
        ${of.claimIds ? sql`AND c.id IN (${uuids(of.claimIds)})` : sql``}
      GROUP BY c.id, d.type, c.credited_agorot, s.vat_rate, rt.vat_rate
    `),
  );
  return new Map(
    rows.map((r) => {
      const agorot = Number(r.agorot);
      const claimAgorot = Math.min(Number(r.credited_agorot), onBasis(agorot, vatBasisOf(String(r.type)), Number(r.rate_bp)));
      return [String(r.id), { claimId: String(r.id), invoiceId: (r.invoice_id as string | null) ?? null, claimAgorot, agorot }];
    }),
  );
}

/**
 * The document of a gap that already came off: its rows now name the credit, so the same money never
 * comes off again. A document for part of the gap splits the row; the rest keeps waiting.
 */
export async function documentArrived(db: Database, restaurantId: string, creditNoteId: string, gap: AwaitingDocument, claimAgorot: number): Promise<void> {
  const waiting = await db
    .select()
    .from(paymentDeductions)
    .where(and(eq(paymentDeductions.restaurantId, restaurantId), eq(paymentDeductions.claimId, gap.claimId), sql`${paymentDeductions.creditNoteId} IS NULL`))
    .orderBy(paymentDeductions.createdAt, paymentDeductions.id)
    .for('update');
  // One agora is the rounding of VAT, not a part that is still missing.
  let left = gap.claimAgorot - claimAgorot <= 1 ? gap.agorot : Math.round((gap.agorot * claimAgorot) / gap.claimAgorot);
  for (const row of waiting) {
    if (left <= 0) break;
    const take = Math.min(left, row.amountAgorot);
    left -= take;
    const mine = and(eq(paymentDeductions.id, row.id), eq(paymentDeductions.restaurantId, restaurantId));
    if (take === row.amountAgorot) await db.update(paymentDeductions).set({ creditNoteId }).where(mine);
    else {
      await db.update(paymentDeductions).set({ amountAgorot: row.amountAgorot - take }).where(mine);
      await db.insert(paymentDeductions).values({ restaurantId, invoiceId: row.invoiceId, claimId: row.claimId, creditNoteId, amountAgorot: take, vatBasis: row.vatBasis, createdBy: row.createdBy, createdAt: row.createdAt });
    }
  }
}

// ── settled outside the system ───────────────────────────────────────────────

/** All that is left of a credit was settled outside the system. Once: a second press is refused. */
export async function settleCredit(w: Who, creditNoteId: string, now = new Date()): Promise<{ settlementId: string; amountAgorot: number }> {
  const rid = w.restaurantId;
  await lockRecovery(w.db, rid);
  const [credit] = await creditsOf(w.db, rid, { creditNoteIds: [creditNoteId] });
  if (!credit) throw new TRPCError({ code: 'NOT_FOUND', message: 'credit not found' });
  if (credit.leftAgorot === 0) throw appError('CONFLICT', 'credit.alreadyUsed', 'credit.alreadyUsed');
  await freezeValue(w.db, rid, [credit]);
  const [row] = await w.db
    .insert(paymentDeductions)
    .values({ restaurantId: rid, invoiceId: null, creditNoteId, amountAgorot: credit.leftAgorot, createdBy: w.userId, createdAt: now })
    .returning({ id: paymentDeductions.id });
  await followCredits(w, { creditNoteIds: [creditNoteId] }, now, now);
  await recordAudit(w.db, { restaurantId: rid, userId: w.userId, action: 'recovery.credit_settled', entityType: 'credit_note', entityId: creditNoteId, after: { settlementId: row!.id, amountAgorot: credit.leftAgorot } });
  return { settlementId: row!.id, amountAgorot: credit.leftAgorot };
}

/** Take that back: the credit comes off the next payment again. */
export async function unsettleCredit(w: Who, settlementId: string, now = new Date()): Promise<{ creditNoteId: string }> {
  const rid = w.restaurantId;
  await lockRecovery(w.db, rid);
  const [row] = await w.db
    .delete(paymentDeductions)
    .where(and(eq(paymentDeductions.id, settlementId), eq(paymentDeductions.restaurantId, rid), sql`${paymentDeductions.invoiceId} IS NULL`))
    .returning({ creditNoteId: paymentDeductions.creditNoteId, amountAgorot: paymentDeductions.amountAgorot });
  if (!row?.creditNoteId) throw new TRPCError({ code: 'NOT_FOUND', message: 'settlement not found' });
  await followCredits(w, { creditNoteIds: [row.creditNoteId] }, now, now);
  await recordAudit(w.db, { restaurantId: rid, userId: w.userId, action: 'recovery.credit_settle_undone', entityType: 'credit_note', entityId: row.creditNoteId, before: { settlementId, amountAgorot: row.amountAgorot } });
  return { creditNoteId: row.creditNoteId };
}

// ── taking a recorded credit back ────────────────────────────────────────────

/** Remove a credit by which no money came off: its requests go back to what they were before it. */
export async function removeCredit(db: Database, restaurantId: string, note: { id: string; createdAt: Date }, actorId: string, now = new Date()): Promise<void> {
  const own = and(eq(paymentDeductions.restaurantId, restaurantId), eq(paymentDeductions.creditNoteId, note.id));
  const rows = await db.select({ claimId: paymentDeductions.claimId }).from(paymentDeductions).where(own).for('update');
  const inUse = () => appError('CONFLICT', 'credit.inUse', 'credit.inUse');
  // A row with a request only says that this paper documents it; any other row is money.
  if (rows.some((r) => r.claimId === null)) throw inUse();
  const claims = rowsOf(
    await db.execute(sql`
      SELECT c.id, c.status, c.credited_agorot, e.from_status, e.to_status, e.amount_agorot,
             EXISTS (SELECT 1 FROM recovery_events l WHERE l.claim_id = c.id AND l.restaurant_id = c.restaurant_id AND l.created_at > e.created_at) AS moved,
             (SELECT cn.id FROM credit_notes cn JOIN recovery_events p ON p.claim_id = c.id AND p.restaurant_id = c.restaurant_id AND p.created_at = cn.created_at AND p.amount_agorot > 0 AND p.from_status IS NOT NULL
              WHERE cn.restaurant_id = c.restaurant_id AND cn.supplier_id = c.supplier_id AND cn.id <> ${note.id}::uuid ORDER BY cn.created_at DESC LIMIT 1) AS earlier_id,
             (SELECT max(p.created_at) FROM recovery_events p WHERE p.claim_id = c.id AND p.restaurant_id = c.restaurant_id AND p.created_at < e.created_at
                AND p.amount_agorot > 0 AND p.from_status IS NOT NULL AND p.note IS DISTINCT FROM ${OFFSET_NOTE}) AS earlier_at
      FROM recovery_claims c
      JOIN recovery_events e ON e.claim_id = c.id AND e.restaurant_id = c.restaurant_id AND e.amount_agorot > 0 AND e.from_status IS NOT NULL
      JOIN credit_notes n ON n.id = ${note.id}::uuid AND n.restaurant_id = c.restaurant_id AND n.created_at = e.created_at AND n.supplier_id = c.supplier_id
      WHERE c.restaurant_id = ${restaurantId}::uuid AND e.note IS DISTINCT FROM ${OFFSET_NOTE}
      ORDER BY c.id FOR UPDATE OF c
    `),
  );
  // A request that moved on since (a person's answer, a payment) is no longer this press's to undo.
  if (claims.some((c) => c.moved === true || (c.from_status !== 'recovered' && rows.some((r) => r.claimId === c.id)))) throw inUse();
  await db.update(paymentDeductions).set({ creditNoteId: null }).where(own);
  for (const c of claims) {
    const fresh = c.to_status === 'credited' && c.from_status !== 'recovered';
    await db
      .update(recoveryClaims)
      .set({
        ...(fresh ? { status: String(c.from_status) as RecoveryStatus, creditedAgorot: Math.max(0, Number(c.credited_agorot) - Number(c.amount_agorot)) } : {}),
        creditNoteId: (c.earlier_id as string | null) ?? null,
        creditedAt: c.earlier_at ? new Date(c.earlier_at as string | Date) : null,
      })
      .where(and(eq(recoveryClaims.id, String(c.id)), eq(recoveryClaims.restaurantId, restaurantId)));
    await db.insert(recoveryEvents).values(
      event(restaurantId, { claimId: String(c.id), from: String(c.status) as RecoveryStatus, to: String(c.from_status) as RecoveryStatus, note: 'רישום הזיכוי בוטל', at: now, actorId }),
    );
  }
  await db.delete(creditNotes).where(and(eq(creditNotes.id, note.id), eq(creditNotes.restaurantId, restaurantId)));
}

// ── the credits desk ─────────────────────────────────────────────────────────

/** How long a credit that came off stays listed as such. */
export const USED_SHOWN_DAYS = 60;
export interface CreditsDesk {
  /** Comes off the next payment. */
  waiting: SupplierCredit[];
  /** Nothing is left of it: when the last of it came off, and how. `settlementId` only where it was settled outside. */
  used: Array<SupplierCredit & { on: string; how: 'payment' | 'outside'; settlementId: string | null }>;
}
export async function creditsDesk(db: Database, restaurantId: string, now = new Date()): Promise<CreditsDesk> {
  const all = await creditsOf(db, restaurantId, 'all');
  const last = new Map(
    rowsOf(
      await db.execute(sql`
        SELECT DISTINCT ON (pd.credit_note_id) pd.credit_note_id, pd.id, pd.invoice_id, to_char(COALESCE(i.paid_at, pd.created_at) AT TIME ZONE rt.timezone, 'YYYY-MM-DD') AS day
        FROM payment_deductions pd
        JOIN restaurants rt ON rt.id = pd.restaurant_id
        LEFT JOIN invoices i ON i.id = pd.invoice_id AND i.restaurant_id = pd.restaurant_id
        WHERE pd.restaurant_id = ${restaurantId}::uuid AND pd.credit_note_id IS NOT NULL AND pd.created_at >= ${new Date(now.getTime() - USED_SHOWN_DAYS * 86_400_000).toISOString()}::timestamptz
        ORDER BY pd.credit_note_id, pd.created_at DESC, pd.id`),
    ).map((r) => [String(r.credit_note_id), r]),
  );
  return {
    waiting: all.filter((c) => c.leftAgorot > 0),
    used: all.flatMap((c) => {
      const r = last.get(c.creditNoteId);
      if (!r || c.leftAgorot > 0) return [];
      const outside = r.invoice_id == null;
      return [{ ...c, on: String(r.day), how: outside ? ('outside' as const) : ('payment' as const), settlementId: outside ? String(r.id) : null }];
    }).sort((a, b) => b.on.localeCompare(a.on)),
  };
}
