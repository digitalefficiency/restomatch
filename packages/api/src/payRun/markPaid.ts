import { TRPCError } from '@trpc/server';
import { and, eq, invoices, recoveryClaims, recoveryEvents, restaurants, sql, type Database, type UserRole } from '@restomatch/db';
import { recordAudit } from '../audit';
import { payApprovalForMany } from '../approvals/payApproval';
import { appError, type AppErrorCode } from '../errors';
import { jerusalemDayKey } from '../lib/dueDate';
import { featureEnabled } from '../lib/features';
import { withIdempotency } from '../lib/idempotency';
import { hasColumn, rowsOf } from '../lifecycle/capabilities';
import { transitionMany, type BatchFailure, type BatchItem } from '../lifecycle/kernel';
import { invoiceMachine, type InvoiceStatus, type PaymentMethod } from '../lifecycle/machines';
import { paymentMarks, type PaymentMark } from '../lifecycle/paymentMarks';
import { putBack, takeOff, type Taken } from '../recovery/creditUse';
import { autoAdvanceOnPaid, lockRecovery } from '../recovery/service';
import { payRunRowsOf, type HoldReason } from '../routers/payRun';
import type { AcknowledgedFlags } from './preflight';
import { runPreflight } from './preflightData';
import { assertPreflightClear } from './procedures';
import { keyOf, planPayments, supplierPayments } from './supplierPayments';
import { lockBankFilesIfOn, planBesideFiles } from './bank/waiting';

/**
 * Marking invoices as paid, and taking it back.
 *
 *  - ONE rule decides what may be marked: what the pay run shows as payable, by its own function
 *    (`payRunRowsOf`: no hold of any kind), read again under the lock.
 *  - All or nothing; one audit row per invoice; the same press sent again is the same answer; two
 *    people at once make one payment (the second reads that the screen changed).
 *  - The undo puts back exactly what was there: the status the mark left (from its audit row), no
 *    payment fact, and the credit requests the payment had closed as offset.
 *  - What came off the payment (`supplierPayments.ts`) is what the person saw, worked out again under
 *    the lock. `paid_amount` is what was really paid. Marking changes no other request and no gap.
 */

export interface PayActor {
  db: Database;
  restaurantId: string;
  userId: string;
  role: UserRole;
}

/**
 * Is "סמנו כשולם" on? `PAY_RUN_MARK_PAID=0` (or false / off) turns it off; otherwise it is on as soon
 * as the database has the payment columns (0072). The restaurant's own `payRun` option is apart.
 */
export function markPaidAllowed(env: Record<string, string | undefined> = process.env): boolean {
  return !['0', 'false', 'off'].includes((env.PAY_RUN_MARK_PAID ?? '').trim().toLowerCase());
}
export async function markPaidEnabled(db: Database, env: Record<string, string | undefined> = process.env): Promise<boolean> {
  return markPaidAllowed(env) && (await hasColumn(db, 'invoices', 'paid_at'));
}

/** How long the message right after a mark may take it back with no typed reason (owner decision I7). */
export const UNDO_WITHOUT_REASON_MS = 2 * 60_000;
/** How long the owner's pay run says that the first-day batch stands, with its one undo. */
export const PAST_STANDING_DAYS = 30;
/** One first-day batch. */
export const PAST_MAX = 1000;

const agorot = (ils: number) => Math.round(ils * 100);
const refuse = (code: TRPCError['code'], appCode: AppErrorCode, params?: Record<string, string | number>) => appError(code, appCode, appCode, params);

/** Why one invoice cannot be marked now, or null. Pure. */
export function markPaidRefusal(
  item: { expectedStatus: string; expectedTotalAgorot?: number },
  current: { status: string; listed: boolean; holds: readonly HoldReason[]; noAmount: boolean; totalAgorot: number },
): { code: 'CONFLICT'; appCode: 'payment.changed' } | { code: 'PRECONDITION_FAILED'; appCode: 'payment.held' | 'payment.noAmount' } | null {
  if (current.status !== item.expectedStatus || !current.listed) return { code: 'CONFLICT', appCode: 'payment.changed' };
  if (item.expectedTotalAgorot !== undefined && item.expectedTotalAgorot !== current.totalAgorot) return { code: 'CONFLICT', appCode: 'payment.changed' };
  if (current.holds.length > 0) return { code: 'PRECONDITION_FAILED', appCode: 'payment.held' };
  if (current.noAmount) return { code: 'PRECONDITION_FAILED', appCode: 'payment.noAmount' };
  return null;
}

/** A real day that is not in the future (the pay run's own day). */
function assertPayDay(day: string, now: Date): void {
  const d = new Date(`${day}T00:00:00Z`);
  const real = !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === day;
  if (!real || day < '2000-01-01' || day > jerusalemDayKey(now)!) throw refuse('BAD_REQUEST', 'payment.badDate');
}

/**
 * Lock order, everywhere: invoice rows in id order, recovery, supplier, receipt. NO KEY UPDATE lets a
 * claim's foreign-key check through. The statuses are read after both locks: id → status.
 */
async function lockInvoices(a: PayActor, ids: readonly string[]): Promise<Map<string, string>> {
  const mine = sql`i.restaurant_id = ${a.restaurantId}::uuid AND i.id IN (${sql.join(ids.map((id) => sql`${id}::uuid`), sql`, `)})`;
  await a.db.execute(sql`SELECT 1 FROM invoices i WHERE ${mine} ORDER BY i.id FOR NO KEY UPDATE`);
  await lockRecovery(a.db, a.restaurantId);
  const res = await a.db.execute(sql`SELECT i.id, i.status::text AS status FROM invoices i WHERE ${mine}`);
  return new Map(rowsOf(res).map((r) => [String(r.id), String(r.status)]));
}

/** A failed batch wrote nothing; say what the person should do next. */
function failed(failures: readonly BatchFailure[]): TRPCError {
  if (failures.some((f) => f.reason === 'payment_not_recorded' || f.reason === 'not_the_status_before_payment')) return refuse('PRECONDITION_FAILED', 'payment.noRecord');
  return refuse('CONFLICT', 'payment.changed');
}

/** Only the owner marks these: the codes alone, never the amount or the reason, to a role that may not. */
export async function ownerOnlyInvoices(db: Database, restaurantId: string, ids: readonly string[], opts: { lock?: boolean } = {}): Promise<Set<string>> {
  const decisions = await payApprovalForMany(db, restaurantId, ids, opts);
  // An invoice the rule could not read is the owner's (fails closed).
  return new Set(ids.filter((id) => decisions.get(id.toLowerCase())?.requiresOwner !== false));
}

export async function assertOwnerPayApprovals(db: Database, who: { restaurantId: string; role: UserRole }, ids: readonly string[]): Promise<Set<string>> {
  const owners = await ownerOnlyInvoices(db, who.restaurantId, ids);
  if (owners.size > 0 && who.role !== 'owner') throw refuse('FORBIDDEN', 'payment.ownerApprovalRequired');
  return owners;
}

export interface MarkPaidInput {
  /**
   * `expectedPayAgorot`: what the person saw left to pay on this invoice. Another sum now is a CONFLICT
   * that names the invoice, and nothing is marked. A caller that sends none of it (and no `leaveOut` or
   * `seen`) showed full totals, so nothing comes off.
   */
  items: Array<{ invoiceId: string; expectedStatus: InvoiceStatus; expectedTotalAgorot?: number; expectedPayAgorot?: number }>;
  paidOn: string;
  method: PaymentMethod;
  reference?: string;
  acknowledgedFlags: AcknowledgedFlags;
  /** Keys (`supplierPayments`) left out of this payment: they wait. Absent: everything planned comes off. */
  leaveOut?: string[];
  /** Each row the person saw coming off: also an exchange of one credit for another is then a CONFLICT. */
  seen?: Array<{ key: string; invoiceId: string; amountAgorot: number }>;
  clientMutationId: string;
}
export interface MarkPaidResult {
  /** Names this press: the message right after it takes it back with this. */
  markId: string;
  invoiceIds: string[];
  /** The invoices' full totals, and what was really paid: the totals less what came off. */
  totalAgorot: number;
  payAgorot: number;
  paidOn: string;
}

/** What comes off now, under the lock: exactly what the screen showed, or nothing is marked. */
async function deductionsOf(a: PayActor, input: MarkPaidInput, ofBankFile: boolean): Promise<Taken[]> {
  if (!input.leaveOut && !input.seen && input.items.every((i) => i.expectedPayAgorot === undefined)) return [];
  // Of a bank file: its own plan. Else without what a waiting file took, as the screen read it.
  const { suppliers, taken } = await (ofBankFile ? planPayments : planBesideFiles)(a.db, a.restaurantId, { invoiceIds: input.items.map((i) => i.invoiceId), leaveOut: input.leaveOut });
  const planned = new Map(suppliers.flatMap((s) => s.invoices).map((i) => [i.invoiceId, i]));
  const rowsOfInvoice = (rows: ReadonlyArray<{ key: string; invoiceId: string; amountAgorot: number }>, id: string) =>
    rows.filter((r) => r.invoiceId === id).map((r) => `${r.key}|${r.amountAgorot}`).sort().join();
  const now = taken.map((t) => ({ key: keyOf(t), invoiceId: t.invoiceId, amountAgorot: t.amountAgorot }));
  for (const item of input.items) {
    const p = planned.get(item.invoiceId)!;
    const same = p.payAgorot === (item.expectedPayAgorot ?? p.totalAgorot) && (!input.seen || rowsOfInvoice(now, item.invoiceId) === rowsOfInvoice(input.seen, item.invoiceId));
    if (!same) throw refuse('CONFLICT', 'payment.changed', { invoiceId: item.invoiceId, ...(p.number ? { invoiceNumber: p.number } : {}) });
  }
  return taken;
}

/** The credit requests that the payment of each invoice closes as offset, with the note they had. */
async function offsetClaimsOf(a: PayActor, ids: readonly string[]): Promise<Map<string, Array<{ id: string; note: string | null }>>> {
  const res = await a.db.execute(sql`
    SELECT cn.invoice_id, c.id, c.note FROM recovery_claims c
    JOIN credit_notes cn ON cn.id = c.credit_note_id AND cn.restaurant_id = ${a.restaurantId}::uuid
    WHERE c.restaurant_id = ${a.restaurantId}::uuid AND c.status = 'credited' AND c.credited_agorot >= c.amount_agorot
      AND cn.invoice_id IN (${sql.join(ids.map((id) => sql`${id}::uuid`), sql`, `)})
    ORDER BY c.id
  `);
  const out = new Map<string, Array<{ id: string; note: string | null }>>();
  for (const r of rowsOf(res)) {
    const k = String(r.invoice_id);
    out.set(k, [...(out.get(k) ?? []), { id: String(r.id), note: r.note == null ? null : String(r.note) }]);
  }
  return out;
}

export function markPaid(a: PayActor, input: MarkPaidInput, now = new Date(), { ofBankFile = false } = {}): Promise<MarkPaidResult> {
  const { clientMutationId: markId, ...request } = input;
  return withIdempotency({ db: a.db, session: a }, { key: markId, procedure: 'payRun.markPaid', input: request }, async () => {
    assertPayDay(input.paidOn, now);
    const ids = input.items.map((i) => i.invoiceId);
    if (!ofBankFile) await lockBankFilesIfOn(a.db, a.restaurantId);
    const statuses = await lockInvoices(a, ids);
    const rows = new Map((await payRunRowsOf(a.db, a.restaurantId, a.role, { invoiceIds: ids, now })).map((r) => [r.inv.invoiceId, r]));
    for (const item of input.items) {
      const r = rows.get(item.invoiceId);
      const no = markPaidRefusal(item, {
        status: statuses.get(item.invoiceId) ?? '',
        listed: r !== undefined,
        holds: r?.holds ?? [],
        noAmount: r?.noAmount ?? true,
        totalAgorot: agorot(r?.inv.totalInclVat ?? 0),
      });
      if (no) throw refuse(no.code, no.appCode);
    }
    // AU-14, before the owner's rule (orchestrator decision 28.11): a hold of its own always refuses,
    // a warning must have been ticked for its invoice.
    const acknowledged = await assertPreflightClear(a.db, a.restaurantId, ids, input.acknowledgedFlags, { now });
    const owners = await assertOwnerPayApprovals(a.db, a, ids);
    const taken = await deductionsOf(a, input, ofBankFile);
    const cameOff = (id: string) => taken.filter((t) => t.invoiceId === id);
    const payOf = (id: string) => agorot(rows.get(id)!.inv.totalInclVat) - cameOff(id).reduce((n, t) => n + t.amountAgorot, 0);
    const offset = await offsetClaimsOf(a, ids);
    const items: BatchItem<InvoiceStatus>[] = input.items.map((i) => ({
      id: i.invoiceId,
      expectedStatus: i.expectedStatus,
      payload: {
        markId,
        role: a.role,
        paidOn: input.paidOn,
        paymentMethod: input.method,
        ...(input.reference ? { paymentRef: input.reference } : {}),
        ...(owners.has(i.invoiceId) ? { ownerRule: true } : {}),
        ...(acknowledged.has(i.invoiceId) ? { automationId: 'A19', acknowledged: acknowledged.get(i.invoiceId) } : {}),
        ...(offset.has(i.invoiceId) ? { offsetClaims: offset.get(i.invoiceId) } : {}),
        ...(cameOff(i.invoiceId).length > 0
          ? {
              paidAmount: (payOf(i.invoiceId) / 100).toFixed(2),
              // Nothing is left to transfer: the payment IS the offset.
              ...(payOf(i.invoiceId) === 0 ? { paymentMethod: 'offset' } : {}),
              cameOff: cameOff(i.invoiceId),
            }
          : {}),
      },
    }));
    const done = await transitionMany(a.db, invoiceMachine, { restaurantId: a.restaurantId, event: 'mark_paid', actorId: a.userId, items, at: now });
    if (!done.ok) throw failed(done.failures);
    const payDay = new Date(`${input.paidOn}T12:00:00Z`);
    for (const id of offset.keys()) await autoAdvanceOnPaid(a.db, a.restaurantId, id, payDay, now);
    await takeOff(a, taken, payDay, now);
    return {
      markId,
      invoiceIds: ids,
      totalAgorot: ids.reduce((s, id) => s + agorot(rows.get(id)!.inv.totalInclVat), 0),
      payAgorot: ids.reduce((s, id) => s + payOf(id), 0),
      paidOn: input.paidOn,
    };
  });
}

export interface UnmarkPaidInput {
  items: Array<{ invoiceId: string; expectedStatus: InvoiceStatus }>;
  /** The mark this undoes, from the message right after it. */
  undoOf?: string;
  reason?: string;
  clientMutationId: string;
}

const isOwners = (m: PaymentMark) => m.payload.ownerRule === true || m.payload.past === true;
/** May this role take the mark back? What only the owner marked, only the owner takes back. */
export const mayUnmark = (m: PaymentMark, role: UserRole) => role === 'owner' || !isOwners(m);

/** The message right after the mark: the same person, the same press, still inside the window. */
function rightAfter(a: PayActor, marks: readonly PaymentMark[], undoOf: string | undefined, now: Date): boolean {
  return undoOf !== undefined && marks.every((m) => m.payload.markId === undoOf && m.userId === a.userId && now.getTime() - m.at.getTime() <= UNDO_WITHOUT_REASON_MS);
}

async function unmark(a: PayActor, ids: readonly string[], opts: { undoOf?: string; reason?: string }, now: Date): Promise<void> {
  const statuses = await lockInvoices(a, ids);
  if (ids.some((id) => statuses.get(id) !== 'paid')) throw refuse('CONFLICT', 'payment.changed');
  const marks = await paymentMarks(a.db, a.restaurantId, ids);
  if (ids.some((id) => !marks.has(id))) throw refuse('PRECONDITION_FAILED', 'payment.noRecord');
  const all = [...marks.values()];
  if (all.some((m) => !mayUnmark(m, a.role))) throw refuse('FORBIDDEN', 'payment.ownerUndo');
  if (!opts.reason && !rightAfter(a, all, opts.undoOf, now)) throw refuse('BAD_REQUEST', 'payment.reasonRequired');
  const done = await transitionMany(a.db, invoiceMachine, {
    restaurantId: a.restaurantId,
    event: 'unmark',
    actorId: a.userId,
    at: now,
    items: ids.map((id) => {
      const m = marks.get(id)!;
      return { id, expectedStatus: 'paid', to: m.from as InvoiceStatus, payload: { ...(opts.reason ? { reason: opts.reason } : {}), role: a.role, markId: m.payload.markId ?? null } };
    }),
  });
  if (!done.ok) throw failed(done.failures);
  await putBack(a, ids, all.flatMap((m) => (Array.isArray(m.payload.cameOff) ? (m.payload.cameOff as Taken[]) : [])), now);
  for (const m of all) await reopenOffsetClaims(a, m, now);
}

/** The credit requests this payment closed as offset are open again, as they were. */
async function reopenOffsetClaims(a: PayActor, mark: PaymentMark, now: Date): Promise<void> {
  const claims = Array.isArray(mark.payload.offsetClaims) ? (mark.payload.offsetClaims as Array<{ id: string; note: string | null }>) : [];
  for (const c of claims) {
    const [back] = await a.db
      .update(recoveryClaims)
      .set({ status: 'credited', recoveredAt: null, note: c.note })
      .where(and(eq(recoveryClaims.id, c.id), eq(recoveryClaims.restaurantId, a.restaurantId), eq(recoveryClaims.status, 'recovered')))
      .returning({ id: recoveryClaims.id });
    if (!back) continue;
    await a.db.insert(recoveryEvents).values({
      restaurantId: a.restaurantId,
      claimId: back.id,
      fromStatus: 'recovered',
      toStatus: 'credited',
      actorId: a.userId,
      note: 'סימון התשלום של החשבונית בוטל',
      createdAt: now,
    });
  }
}

export function unmarkPaid(a: PayActor, input: UnmarkPaidInput, now = new Date()): Promise<{ invoiceIds: string[] }> {
  const { clientMutationId, ...request } = input;
  return withIdempotency({ db: a.db, session: a }, { key: clientMutationId, procedure: 'payRun.unmarkPaid', input: request }, async () => {
    const ids = input.items.map((i) => i.invoiceId);
    if (new Set(ids).size !== ids.length) throw new TRPCError({ code: 'BAD_REQUEST', message: 'a batch lists each row once' });
    if (input.items.some((i) => i.expectedStatus !== 'paid')) throw refuse('CONFLICT', 'payment.changed');
    await unmark(a, ids, input, now);
    return { invoiceIds: ids };
  });
}

// ─────────────────────────────────────────────────────────────────────────────
// One invoice's screen
// ─────────────────────────────────────────────────────────────────────────────

/** One thing that came off a payment. `waitsForDocument`: a gap whose credit note has not arrived. */
export interface PaymentCameOff {
  kind: 'credit' | 'gap';
  number: string | null;
  agorot: number;
  waitsForDocument: boolean;
}
/** What the invoice screen says and offers about the payment itself. */
export interface PaymentRecord {
  /** Of a paid invoice: the day (null = not known), how, and the reference; `canUndo` for this viewer. */
  paid: { on: string | null; method: PaymentMethod | null; reference: string | null; canUndo: boolean; agorot: number | null; cameOff: PaymentCameOff[] } | null;
  /** Of a payable one, while marking is on: null when it is off. */
  mark: { ownerOnly: boolean; noAmount: boolean; canMark: boolean; creditOpen: boolean; expectedStatus: InvoiceStatus } | null;
}

export async function paymentRecordOf(a: Pick<PayActor, 'db' | 'restaurantId' | 'role'>, invoiceId: string, status: 'held' | 'payable' | 'paid' | 'reading'): Promise<PaymentRecord> {
  const none: PaymentRecord = { paid: null, mark: null };
  if (status !== 'paid' && status !== 'payable') return none;
  const on = (await markPaidEnabled(a.db)) && (await payRunOptionOn(a.db, a.restaurantId));
  if (status === 'paid') {
    const mark = (await paymentMarks(a.db, a.restaurantId, [invoiceId])).get(invoiceId);
    const canUndo = on && mark !== undefined && mayUnmark(mark, a.role);
    if (!(await hasColumn(a.db, 'invoices', 'paid_at'))) return { paid: { on: null, method: null, reference: null, canUndo: false, agorot: null, cameOff: [] }, mark: null };
    const [r] = await a.db
      .select({ at: invoices.paidAt, method: invoices.paymentMethod, reference: invoices.paymentRef, paid: invoices.paidAmount })
      .from(invoices)
      .where(and(eq(invoices.id, invoiceId), eq(invoices.restaurantId, a.restaurantId)));
    const [plan] = await supplierPayments(a.db, a.restaurantId, { invoiceIds: [invoiceId] });
    const cameOff = (plan?.deductions ?? []).map((d) => ({ kind: d.kind, number: d.number, agorot: d.amountAgorot, waitsForDocument: d.kind === 'gap' && d.creditNoteId === null }));
    return { paid: { on: r?.at ? jerusalemDayKey(r.at) : null, method: (r?.method as PaymentMethod | null) ?? null, reference: r?.reference ?? null, canUndo, agorot: r?.paid == null ? null : Math.round(Number(r.paid) * 100), cameOff }, mark: null };
  }
  if (!on) return none;
  const [row] = await payRunRowsOf(a.db, a.restaurantId, a.role, { invoiceIds: [invoiceId] });
  if (!row || row.holds.length > 0) return none;
  const ownerOnly = (await ownerOnlyInvoices(a.db, a.restaurantId, [invoiceId], { lock: false })).has(invoiceId);
  return {
    paid: null,
    mark: {
      ownerOnly,
      noAmount: row.noAmount,
      canMark: !row.noAmount && (a.role === 'owner' || !ownerOnly),
      creditOpen: row.inv.creditIls > 0,
      expectedStatus: row.status as InvoiceStatus,
    },
  };
}

export async function payRunOptionOn(db: Database, restaurantId: string): Promise<boolean> {
  const [r] = await db.select({ settings: restaurants.settings }).from(restaurants).where(eq(restaurants.id, restaurantId)).limit(1);
  return featureEnabled(r?.settings ?? {}, 'payRun');
}

// ─────────────────────────────────────────────────────────────────────────────
// The first day: invoices that were paid long before anything here recorded it
// ─────────────────────────────────────────────────────────────────────────────

export interface PastInvoice {
  invoiceId: string;
  number: string | null;
  date: string;
  /** Incl. VAT; null when the total was not read. */
  agorot: number | null;
}
export interface PastPreview {
  until: string;
  suppliers: Array<{ key: string; name: string | null; nameEn: string | null; agorot: number; invoices: PastInvoice[] }>;
  count: number;
  agorot: number;
  /** Not marked: something holds them (an open gap, a missing number, a copy, …). */
  held: Array<PastInvoice & { supplierName: string | null; supplierNameEn: string | null; reason: HoldReason['kind'] }>;
  /** More than one batch may hold: an earlier day is needed. */
  tooMany: boolean;
}

type PastRow = { supplierKey: string; supplierName: string | null; supplierNameEn: string | null; status: string; invoice: PastInvoice; reason: HoldReason['kind'] | null };

/** The unpaid invoices dated up to a day, each payable or with what holds it: the pay run's own rule. */
async function pastRows(a: Pick<PayActor, 'db' | 'restaurantId' | 'role'>, until: string, now: Date): Promise<PastRow[]> {
  const rows = (await payRunRowsOf(a.db, a.restaurantId, a.role, { now })).filter((r) => jerusalemDayKey(r.inv.invoiceDate)! <= until && !r.inv.paidWith);
  if (rows.length === 0) return [];
  // A confirmed copy is never paid, on the first day either (AU-14).
  const { flags } = await runPreflight(a.db, a.restaurantId, { invoiceIds: rows.map((r) => r.inv.invoiceId), now });
  return rows.map((r) => ({
    supplierKey: r.supplierId ?? '',
    supplierName: r.supplierName,
    supplierNameEn: r.supplierNameEn,
    status: r.status,
    invoice: { invoiceId: r.inv.invoiceId, number: r.inv.invoiceNumber, date: jerusalemDayKey(r.inv.invoiceDate)!, agorot: r.noTotal ? null : agorot(r.inv.totalInclVat) },
    reason: r.holds[0]?.kind ?? (flags.get(r.inv.invoiceId)?.some((f) => f.kind === 'confirmed_copy') ? 'duplicate' : null),
  }));
}

export async function pastPreview(a: Pick<PayActor, 'db' | 'restaurantId' | 'role'>, until: string, now = new Date()): Promise<PastPreview> {
  assertPayDay(until, now);
  const rows = await pastRows(a, until, now);
  const suppliers = new Map<string, PastPreview['suppliers'][number]>();
  const held: PastPreview['held'] = [];
  for (const r of rows) {
    if (r.reason) {
      held.push({ ...r.invoice, supplierName: r.supplierName, supplierNameEn: r.supplierNameEn, reason: r.reason });
      continue;
    }
    const s = suppliers.get(r.supplierKey) ?? { key: r.supplierKey, name: r.supplierName, nameEn: r.supplierNameEn, agorot: 0, invoices: [] };
    s.invoices.push(r.invoice);
    s.agorot += r.invoice.agorot ?? 0;
    suppliers.set(r.supplierKey, s);
  }
  const list = [...suppliers.values()].sort((x, y) => y.agorot - x.agorot || (x.name ?? '').localeCompare(y.name ?? '', 'he'));
  const count = list.reduce((n, s) => n + s.invoices.length, 0);
  return { until, suppliers: list, count, agorot: list.reduce((n, s) => n + s.agorot, 0), held, tooMany: count > PAST_MAX };
}

/**
 * Mark them paid on a day nobody knows: no payment fact is written, and no credit request is closed
 * as offset (that note names a day). `invoiceIds` is what the owner saw and left ticked.
 */
export function markPast(a: PayActor, input: { until: string; invoiceIds: string[]; clientMutationId: string }, now = new Date()): Promise<{ markId: string; count: number }> {
  const { clientMutationId: markId, ...request } = input;
  return withIdempotency({ db: a.db, session: a }, { key: markId, procedure: 'payRun.markPast', input: request }, async () => {
    assertPayDay(input.until, now);
    const ids = [...new Set(input.invoiceIds)];
    await lockInvoices(a, ids);
    const may = new Map((await pastRows(a, input.until, now)).filter((r) => !r.reason).map((r) => [r.invoice.invoiceId, r.status]));
    if (ids.some((id) => !may.has(id))) throw refuse('CONFLICT', 'payment.changed');
    const done = await transitionMany(a.db, invoiceMachine, {
      restaurantId: a.restaurantId,
      event: 'mark_paid',
      actorId: a.userId,
      at: now,
      items: ids.map((id) => ({ id, expectedStatus: may.get(id) as InvoiceStatus, payload: { markId, role: a.role, paidOn: null, past: true } })),
    });
    if (!done.ok) throw failed(done.failures);
    await recordPast(a, 'pay_run.past_marked', { markId, until: input.until, count: ids.length, invoiceIds: ids });
    return { markId, count: ids.length };
  });
}

type PastAction = 'pay_run.past_marked' | 'pay_run.past_undone' | 'pay_run.past_dismissed';
/** One row for the batch itself, beside the row of each invoice: what the offer and the one undo read. */
const recordPast = (a: PayActor, action: PastAction, after: Record<string, unknown>) =>
  recordAudit(a.db, { restaurantId: a.restaurantId, userId: a.userId, action, entityType: 'pay_run', entityId: a.restaurantId, after });

async function lastPast(db: Database, restaurantId: string): Promise<{ action: PastAction; at: Date; after: Record<string, unknown> } | null> {
  const [r] = rowsOf(
    await db.execute(sql`
      SELECT a.action, a.at, a.after FROM audit_log a
      WHERE a.entity_type = 'pay_run' AND a.entity_id = ${restaurantId}::uuid AND a.restaurant_id = ${restaurantId}::uuid
        AND a.action IN ('pay_run.past_marked', 'pay_run.past_undone', 'pay_run.past_dismissed')
      ORDER BY a.at DESC, a.id DESC LIMIT 1
    `),
  );
  return r ? { action: r.action as PastAction, at: r.at instanceof Date ? r.at : new Date(String(r.at)), after: (r.after ?? {}) as Record<string, unknown> } : null;
}

export interface PastOffer {
  /** Offer it: never used and not dismissed (or undone since). */
  offer: boolean;
  /** The batch that stands, which one press takes back; said for PAST_STANDING_DAYS. */
  standing: { markId: string; count: number; at: Date } | null;
}
export async function pastOfferOf(db: Database, restaurantId: string, now = new Date()): Promise<PastOffer> {
  const last = await lastPast(db, restaurantId);
  if (last?.action !== 'pay_run.past_marked') return { offer: last?.action !== 'pay_run.past_dismissed', standing: null };
  const count = Number(last.after.count ?? 0);
  // A full batch means older invoices are left: the offer stays.
  const said = now.getTime() - last.at.getTime() <= PAST_STANDING_DAYS * 86_400_000;
  return { offer: count >= PAST_MAX, standing: !said ? null : { markId: String(last.after.markId), count, at: last.at } };
}

export async function dismissPast(a: PayActor): Promise<{ dismissed: true }> {
  const last = await lastPast(a.db, a.restaurantId);
  if (last?.action !== 'pay_run.past_marked' && last?.action !== 'pay_run.past_dismissed') await recordPast(a, 'pay_run.past_dismissed', {});
  return { dismissed: true };
}

/** One undo for the whole batch: every invoice of it that is still paid by it. */
export function undoPast(a: PayActor, input: { markId: string; reason?: string; clientMutationId: string }, now = new Date()): Promise<{ count: number }> {
  const { clientMutationId, ...request } = input;
  return withIdempotency({ db: a.db, session: a }, { key: clientMutationId, procedure: 'payRun.undoPast', input: request }, async () => {
    const last = await lastPast(a.db, a.restaurantId);
    if (last?.action !== 'pay_run.past_marked' || last.after.markId !== input.markId) throw refuse('CONFLICT', 'payment.changed');
    const all = (last.after.invoiceIds as string[]) ?? [];
    await lockInvoices(a, all);
    const marks = await paymentMarks(a.db, a.restaurantId, all);
    // One taken back alone since, or paid again on a known day, is no longer this batch's.
    const ids = all.filter((id) => marks.get(id)?.payload.markId === input.markId);
    if (ids.length > 0) await unmark(a, ids, { undoOf: input.markId, reason: input.reason }, now);
    await recordPast(a, 'pay_run.past_undone', { markId: input.markId, count: ids.length, ...(input.reason ? { reason: input.reason } : {}) });
    return { count: ids.length };
  });
}
