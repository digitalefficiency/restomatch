import { TRPCError } from '@trpc/server';
import { and, auditLog, desc, eq, goodsReceipts, inArray, invoices, ne, sql, type Database } from '@restomatch/db';
import { recordAudit } from '../audit';
import type { MemberSession } from '../context';
import { appError } from '../errors';
import { addCalendarDaysInTz } from '../lib/time';
import { candidatePeriods, LISTED_NOTE_SLACK_DAYS, NUMBER_MATCH_DAYS, readConsolidatedRaw } from '../match/consolidated';
import { closedReceiptSql, deliveryNoteNumberIn, deliveryNoteNumberSql, normalizeDeliveryNoteNumber } from '../match/receiptTruth';
import { documentIsInvoice } from '../recovery/creditDocument';
import { lockReceipt, readScanGrId } from './matchTriggers';
import { receiptCountsSql } from './walkInRules';

/**
 * The delivery note (תעודת משלוח): the paper that comes with the goods. Its number is what a month
 * invoice lists, so the number on the receipt is what lets that invoice be checked. This file is the
 * only writer of it: typed by a person, or read from the photo taken on the receipt.
 *
 * It is stored at the START of `goods_receipts.notes` as `ת.מ. <number>` (inventory/data.ts reads it
 * there) and in `delivery_note_number`. `updated_at` is the receipt's version, which the counts a phone
 * keeps are stamped with (to the millisecond): a number is not a new version, so it must read the same.
 */

const ACTION = 'receipt.delivery_note_number' as const;
/** The mark on a finished paper, `ocr_payload.raw.deliveryNote` (charts `recordedDeliveryNoteSql`). */
const MARK = 'deliveryNote';
/** As long as a number on a paper gets; longer is a misread. */
const MAX_DIGITS = 20;
const STORED = /^\s*ת\.מ\.\s*[0-9][0-9A-Za-z]*(?:\s+·\s+|\s+|$)/;

/**
 * The same millisecond with its next microsecond. The table's trigger (`set_updated_at`) stamps now() on
 * any update that leaves the value as it was, and that would hold back every count kept on a phone.
 */
const SAME_VERSION = sql`date_trunc('milliseconds', ${goodsReceipts.updatedAt}) + ((extract(microseconds from ${goodsReceipts.updatedAt})::int + 1) % 1000) * interval '1 microsecond'`;

type Json = Record<string, unknown>;
const objectOf = (v: unknown): Json => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Json) : {});
const rowsOf = <T>(r: unknown) => r as T[];

/** The number as it is stored, or null when no reader would find it again (a letter first, a list, a range). */
export function readableNoteNumber(raw: string | null | undefined): string | null {
  const n = normalizeDeliveryNoteNumber(raw);
  return n && n.length <= MAX_DIGITS && deliveryNoteNumberIn(`ת.מ. ${n}`) === n ? n : null;
}

/** The notes of a receipt with this number at the start, and every other word kept after it. */
export function notesWithNumber(notes: string | null, number: string | null): string | null {
  const rest = (notes ?? '').replace(STORED, '').trim();
  return [number ? `ת.מ. ${number}` : '', rest].filter(Boolean).join(' · ') || null;
}

/** The number on a receipt, from its notes or (an older row) its column. */
export const numberOnReceipt = (r: { notes: string | null; deliveryNoteNumber: string | null }): string | null =>
  deliveryNoteNumberIn(r.notes) ?? normalizeDeliveryNoteNumber(r.deliveryNoteNumber);

/** Who gave the number: a person, or the read of one paper. `fromInvoiceId`: typed in front of that month invoice. */
type Source = { source: 'typed'; fromInvoiceId?: string } | { source: 'read'; invoiceId: string };

/** What a screen says of a held delivery note: `number` once it is recorded on its receipt. Null: another kind of paper. */
export function deliveryNoteOf(inv: { status: string; ocrPayload: unknown }): { number: string | null } | null {
  const raw = objectOf(objectOf(inv.ocrPayload).raw);
  if (inv.status !== 'parsed' || raw.kind !== 'delivery_note') return null;
  const number = objectOf(raw[MARK]).number;
  return { number: typeof number === 'string' ? number : null };
}

export interface NoteOfPaper {
  id: string;
  status: 'ocr_pending' | 'read';
  ocrFailed: boolean;
  deliveryNote: { number: string | null } | null;
}

/** What a blind count may know of its photographed paper: whether it was read, and the number when it is a note. */
export async function noteOfPaper(db: Database, restaurantId: string, invoiceId: string): Promise<NoteOfPaper> {
  const [inv] = await db
    .select({ id: invoices.id, status: invoices.status, ocrPayload: invoices.ocrPayload })
    .from(invoices)
    .where(and(eq(invoices.id, invoiceId), eq(invoices.restaurantId, restaurantId)))
    .limit(1);
  if (!inv) throw new TRPCError({ code: 'NOT_FOUND', message: 'Invoice not found' });
  return {
    id: inv.id,
    status: inv.status === 'ocr_pending' ? 'ocr_pending' : 'read',
    ocrFailed: objectOf(objectOf(inv.ocrPayload).raw).ocrFailed === true,
    deliveryNote: deliveryNoteOf(inv),
  };
}

async function lockedReceipt(tx: Database, restaurantId: string, receiptId: string) {
  await lockReceipt(tx, receiptId);
  const [r] = await tx
    .select({ id: goodsReceipts.id, status: goodsReceipts.status, notes: goodsReceipts.notes, deliveryNoteNumber: goodsReceipts.deliveryNoteNumber })
    .from(goodsReceipts)
    .where(and(eq(goodsReceipts.id, receiptId), eq(goodsReceipts.restaurantId, restaurantId)))
    .limit(1)
    .for('no key update');
  return r ? { ...r, number: numberOnReceipt(r) } : null;
}
type LockedReceipt = NonNullable<Awaited<ReturnType<typeof lockedReceipt>>>;

/** THE writer. The caller holds the receipt. The same number again changes nothing. */
async function write(tx: Database, by: { restaurantId: string; userId: string | null }, r: LockedReceipt, number: string | null, source: Source): Promise<boolean> {
  if (r.number === number) return false;
  await tx
    .update(goodsReceipts)
    .set({ notes: notesWithNumber(r.notes, number), deliveryNoteNumber: number, updatedAt: SAME_VERSION })
    .where(and(eq(goodsReceipts.id, r.id), eq(goodsReceipts.restaurantId, by.restaurantId)));
  await recordAudit(tx, {
    restaurantId: by.restaurantId,
    userId: by.userId,
    action: ACTION,
    entityType: 'goods_receipt',
    entityId: r.id,
    before: { number: r.number },
    after: { number, ...source },
  });
  return true;
}

/** Who gave the number that is on the receipt now; null when it came from no write of this file. */
async function givenBy(tx: Database, restaurantId: string, r: LockedReceipt): Promise<Json | null> {
  const [last] = await tx
    .select({ after: auditLog.after })
    .from(auditLog)
    .where(and(eq(auditLog.restaurantId, restaurantId), eq(auditLog.entityId, r.id), eq(auditLog.action, ACTION)))
    .orderBy(desc(auditLog.at), desc(auditLog.id))
    .limit(1);
  const after = objectOf(last?.after);
  return r.number !== null && after.number === r.number ? after : null;
}

/** The delivery notes photographed on this receipt and held. Locked before the receipt is (an invoice row comes first, everywhere). */
const papersOf = (tx: Database, restaurantId: string, receiptId: string) =>
  tx
    .select({ id: invoices.id, invoiceNumber: invoices.invoiceNumber, ocrPayload: invoices.ocrPayload })
    .from(invoices)
    .where(
      and(
        eq(invoices.restaurantId, restaurantId),
        eq(invoices.status, 'parsed'),
        sql`${invoices.ocrPayload} -> 'raw' ->> 'kind' = 'delivery_note' AND ${invoices.ocrPayload} -> 'raw' ->> 'scanGrId' = ${receiptId}`,
      ),
    )
    .orderBy(invoices.id)
    .for('no key update');
type Paper = Awaited<ReturnType<typeof papersOf>>[number];

/** Another supplier's business number is printed on it: that question is a person's, before anything is taken from the paper. */
const isOthers = (raw: Json) => Array.isArray(raw.reviewReasons) && raw.reviewReasons.includes('supplier_id_mismatch');

/**
 * Marks a paper as finished, or takes the mark off. A finished paper gives its printed number back: many
 * suppliers print the same number on the note and on the invoice, and the real invoice must be able to take it.
 */
async function mark(tx: Database, restaurantId: string, p: Paper, to: { receiptId: string; number: string } | null): Promise<void> {
  const payload = objectOf(p.ocrPayload);
  const { [MARK]: was, ...raw } = objectOf(payload.raw);
  const before = objectOf(was);
  if (!to && was === undefined) return;
  const printed = p.invoiceNumber ?? (typeof before.printed === 'string' ? before.printed : null);
  let number: string | null = null;
  if (!to && printed) {
    const [taken] = await tx
      .select({ id: invoices.id })
      .from(invoices)
      .where(
        and(
          eq(invoices.restaurantId, restaurantId),
          eq(invoices.invoiceNumber, printed),
          ne(invoices.id, p.id),
          sql`${invoices.supplierId} = (SELECT supplier_id FROM invoices WHERE id = ${p.id}::uuid)`,
        ),
      )
      .limit(1);
    // As a read does (worker writeOcrHeader): the number stays with the document that has it, and a person is asked.
    if (taken) raw.duplicateOf = { invoiceId: taken.id, invoiceNumber: printed };
    else number = printed;
  }
  await tx
    .update(invoices)
    .set({
      invoiceNumber: number,
      ocrPayload: { ...payload, raw: to ? { ...raw, [MARK]: { ...to, ...(printed ? { printed } : {}) } } : raw } as never,
      updatedAt: new Date(),
    })
    .where(and(eq(invoices.id, p.id), eq(invoices.restaurantId, restaurantId)));
}

/** A person's number (null takes it off) on a receipt that is already locked with its papers. */
async function writeTyped(tx: Database, session: MemberSession, papers: Paper[], r: LockedReceipt, number: string | null, fromInvoiceId?: string): Promise<boolean> {
  const changed = await write(tx, session, r, number, { source: 'typed', ...(fromInvoiceId ? { fromInvoiceId } : {}) });
  for (const p of papers) {
    const raw = objectOf(objectOf(p.ocrPayload).raw);
    if (number === null) await mark(tx, session.restaurantId, p, null);
    else if (objectOf(raw[MARK]).number !== number && !isOthers(raw)) await mark(tx, session.restaurantId, p, { receiptId: r.id, number });
  }
  return changed;
}

/** Typed on the receipt: receiving staff while it is counted, the owner and management also after the close. */
export function typeDeliveryNote(db: Database, session: MemberSession, input: { receiptId: string; number: string | null }): Promise<{ number: string | null }> {
  const typed = input.number?.trim() || null;
  const number = readableNoteNumber(typed);
  return db.transaction(async (raw) => {
    const tx = raw as unknown as Database;
    const papers = await papersOf(tx, session.restaurantId, input.receiptId);
    const r = await lockedReceipt(tx, session.restaurantId, input.receiptId);
    if (!r) throw new TRPCError({ code: 'NOT_FOUND', message: 'Receipt not found' });
    if (session.role === 'receiver' && r.status !== 'pending') throw appError('FORBIDDEN', 'deliveryNote.receiptClosed', 'הקבלה כבר נסגרה');
    if (typed && !number) throw appError('BAD_REQUEST', 'deliveryNote.unreadable', 'כתבו מספר אחד שמתחיל בספרה');
    await writeTyped(tx, session, papers, r, number);
    return { number };
  });
}

/**
 * After a photo was read. A delivery note photographed on a receipt gives its number to that receipt when
 * it has none, and is then finished. Never over another number: only over the one this same paper gave. A
 * paper read again as something else takes its number back.
 */
export function settleDeliveryNotePaper(
  db: Database,
  restaurantId: string,
  input: { invoiceId: string; printed: string | null },
): Promise<{ receiptId: string; number: string } | null> {
  return db.transaction(async (rawTx) => {
    const tx = rawTx as unknown as Database;
    const [p] = await tx
      .select({ id: invoices.id, status: invoices.status, invoiceNumber: invoices.invoiceNumber, ocrPayload: invoices.ocrPayload })
      .from(invoices)
      .where(and(eq(invoices.id, input.invoiceId), eq(invoices.restaurantId, restaurantId)))
      .limit(1)
      .for('no key update');
    if (!p) return null;
    const raw = objectOf(objectOf(p.ocrPayload).raw);
    const receiptId = readScanGrId(p.ocrPayload);
    const isNote = raw.kind === 'delivery_note' && p.status === 'parsed' && raw.ocrFailed !== true;
    if (!receiptId || (!isNote && raw[MARK] === undefined)) return null;
    const r = await lockedReceipt(tx, restaurantId, receiptId);
    if (!r) return null;
    const by = { restaurantId, userId: null };
    const own = (await givenBy(tx, restaurantId, r))?.invoiceId === p.id;
    const read = isNote && !isOthers(raw) ? readableNoteNumber(input.printed) : null;
    let number = r.number;
    if (own || number === null) {
      number = read ?? (own && isNote && !isOthers(raw) ? number : null);
      await write(tx, by, r, number, { source: 'read', invoiceId: p.id });
    }
    const done = isNote && !isOthers(raw) && number !== null ? { receiptId, number } : null;
    await mark(tx, restaurantId, p, done);
    return done;
  });
}

/**
 * A person says the paper is a regular invoice after all. Every sum counts it again and it is matched by
 * the read's own rule; a number that came only from this paper comes off the receipt.
 */
export async function deliveryNoteIsInvoice(db: Database, restaurantId: string, input: { invoiceId: string; actorId: string }): Promise<{ matching: boolean }> {
  const [p] = await db
    .select({ id: invoices.id, status: invoices.status, invoiceNumber: invoices.invoiceNumber, ocrPayload: invoices.ocrPayload })
    .from(invoices)
    .where(and(eq(invoices.id, input.invoiceId), eq(invoices.restaurantId, restaurantId)))
    .limit(1)
    .for('no key update');
  if (!p) throw new TRPCError({ code: 'NOT_FOUND', message: 'invoice not found' });
  if (p.status !== 'parsed' || objectOf(objectOf(p.ocrPayload).raw).kind !== 'delivery_note') {
    throw appError('CONFLICT', 'deliveryNote.stale', 'המסמך השתנה בינתיים, בדקו שוב');
  }
  const receiptId = readScanGrId(p.ocrPayload);
  const r = receiptId ? await lockedReceipt(db, restaurantId, receiptId) : null;
  if (r && (await givenBy(db, restaurantId, r))?.invoiceId === p.id) {
    await write(db, { restaurantId, userId: input.actorId }, r, null, { source: 'read', invoiceId: p.id });
  }
  await mark(db, restaurantId, p, null);
  return documentIsInvoice(db, restaurantId, { ...input, kind: 'delivery_note', action: 'receipt.delivery_note_is_invoice' });
}

/* ── From the month invoice ─────────────────────────────────────────────── */

export interface MissingNotes {
  timeZone: string;
  /** The notes the invoice lists that no receipt of the supplier carries. `offer`: the one receipt of the printed day. */
  notes: Array<{ number: string; /** YYYY-MM-DD, as printed. */ date: string | null; offer: string | null }>;
  /** The supplier's closed receipts of the period with no number, by day. No ₪. */
  receipts: Array<{ receiptId: string; /** YYYY-MM-DD on the restaurant's calendar. */ day: string; orderRef: string | null; walkIn: boolean; items: number }>;
}

/** What the invoice lists and was not recorded, and the receipts it may be. Null: not a consolidated invoice of a known supplier. */
export async function missingNotesOf(db: Database, restaurantId: string, invoiceId: string): Promise<MissingNotes | null> {
  const [inv] = rowsOf<{ supplier_id: string | null; at: string; payload: unknown; tz: string; texts: string[] | null }>(
    await db.execute(sql`
      SELECT i.supplier_id, COALESCE(i.invoice_date, i.created_at)::text AS at, i.ocr_payload AS payload, COALESCE(r.timezone, 'Asia/Jerusalem') AS tz,
             (SELECT jsonb_agg(il.raw_description) FROM invoice_lines il WHERE il.invoice_id = i.id) AS texts
        FROM invoices i JOIN restaurants r ON r.id = i.restaurant_id
       WHERE i.id = ${invoiceId}::uuid AND i.restaurant_id = ${restaurantId}::uuid`),
  );
  const raw = readConsolidatedRaw(inv?.payload);
  if (!inv?.supplier_id || !raw) return null;
  const tz = inv.tz;
  const named = (inv.texts ?? []).flatMap((t) => deliveryNoteNumberIn(t) ?? []);
  const listed = [...new Set([...raw.deliveryNoteNumbers, ...named])];
  const periods = candidatePeriods(new Date(inv.at), raw, tz);
  const start = new Date(Math.min(...periods.map((p) => p.start.getTime())));
  const end = new Date(Math.max(...periods.map((p) => p.end.getTime())));
  const span = (days: number) => sql`gr.received_at >= ${addCalendarDaysInTz(start, -days, tz).toISOString()}::timestamptz AND gr.received_at < ${addCalendarDaysInTz(end, days, tz).toISOString()}::timestamptz`;
  const ofSupplier = sql`goods_receipts gr JOIN purchase_orders po ON po.id = gr.po_id AND po.restaurant_id = gr.restaurant_id
    WHERE gr.restaurant_id = ${restaurantId}::uuid AND po.supplier_id = ${inv.supplier_id}::uuid`;
  const number = deliveryNoteNumberSql(sql`gr.notes`);
  const carried = new Set(
    listed.length === 0
      ? []
      : rowsOf<{ n: string }>(await db.execute(sql`SELECT DISTINCT ${number} AS n FROM ${ofSupplier} AND ${span(NUMBER_MATCH_DAYS)} AND ${inArray(number, listed)}`)).map((r) => r.n),
  );
  const missing = listed.filter((n) => !carried.has(n));
  if (missing.length === 0) return { timeZone: tz, notes: [], receipts: [] };
  const receipts = rowsOf<{ id: string; day: string; ref: string | null; walk_in: boolean; items: number }>(
    await db.execute(sql`
      SELECT gr.id, to_char(gr.received_at AT TIME ZONE ${tz}, 'YYYY-MM-DD') AS day, po.kind = 'walk_in' AS walk_in,
             COALESCE(CASE WHEN po.source_platform IS NOT NULL THEN po.source_ref END, po.customer_ref) AS ref,
             (SELECT count(*)::int FROM gr_lines gl WHERE gl.gr_id = gr.id AND gl.qty_received > 0) AS items
        FROM ${ofSupplier} AND ${span(LISTED_NOTE_SLACK_DAYS)} AND ${closedReceiptSql('gr')} AND ${receiptCountsSql('po')} AND ${number} IS NULL
       ORDER BY gr.received_at, gr.id`),
  );
  const printed = objectOf(objectOf(inv.payload).raw).deliveryNotes;
  const dates = new Map(
    (Array.isArray(printed) ? printed : []).map((n) => [normalizeDeliveryNoteNumber(String(objectOf(n).number ?? '')), objectOf(n).date] as const),
  );
  return {
    timeZone: tz,
    notes: missing.map((n) => {
      const d = dates.get(n);
      const date = typeof d === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(d) ? d : null;
      const same = date ? receipts.filter((r) => r.day === date) : [];
      return { number: n, date, offer: same.length === 1 ? same[0]!.id : null };
    }),
    receipts: receipts.map((r) => ({ receiptId: r.id, day: r.day, orderRef: r.ref, walkIn: r.walk_in === true, items: Number(r.items) })),
  };
}

const moved = () => appError('CONFLICT', 'deliveryNote.stale', 'הקבלה או החשבונית השתנו בינתיים, בדקו שוב');
type NoteLink = { invoiceId: string; receiptId: string; number: string };

/** One press in front of the month invoice: a note it lists is this receipt. Only what the screen could have offered. */
export async function linkMissingNote(db: Database, session: MemberSession, input: NoteLink): Promise<{ number: string }> {
  const papers = await papersOf(db, session.restaurantId, input.receiptId);
  const r = await lockedReceipt(db, session.restaurantId, input.receiptId);
  const view = await missingNotesOf(db, session.restaurantId, input.invoiceId);
  if (!r || !view?.notes.some((n) => n.number === input.number) || !view.receipts.some((x) => x.receiptId === r.id)) throw moved();
  await writeTyped(db, session, papers, r, input.number, input.invoiceId);
  return { number: input.number };
}

/** Takes that press back: only the number it wrote, while it is still the one on the receipt. */
export async function unlinkMissingNote(db: Database, session: MemberSession, input: NoteLink): Promise<{ undone: true }> {
  const papers = await papersOf(db, session.restaurantId, input.receiptId);
  const r = await lockedReceipt(db, session.restaurantId, input.receiptId);
  if (!r || r.number !== input.number || (await givenBy(db, session.restaurantId, r))?.fromInvoiceId !== input.invoiceId) throw moved();
  await writeTyped(db, session, papers, r, null, input.invoiceId);
  return { undone: true };
}
