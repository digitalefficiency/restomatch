import { TRPCError } from '@trpc/server';
import { creditNoteDocumentSql, creditNoteRecordedSql, creditNoteWaitingSql } from '@restomatch/charts';
import { and, creditNotes, eq, invoices, matchRuns, sql, type Database } from '@restomatch/db';
import { recordAudit, type AuditAction } from '../audit';
import { invoiceQuestionCount, pruneAnsweredReasons, releaseQuestionHolds } from '../catalog/linkQuestions';
import { vatBasisOf } from '../lib/claims';
import { readDuplicateOf } from '../lib/invoiceDedupe';
import { removeCredit } from './creditUse';
import { openClaimsFor, type OpenClaimForCredit } from './creditSuggest';
import { creditVatRateBp, exclVatAgorot, lockRecovery, recordCreditNote, sameNumberNote, type CreditVatMode } from './service';
import { suggestAllocation, type SuggestBasis } from './suggest';

/**
 * A supplier's credit note that arrived as a document (scan, mail, WhatsApp). The read holds it
 * (`raw.kind = 'credit_note'`, status 'parsed') and no sum of purchases counts it. Here it becomes
 * a proposal, and one of two presses by a person closes it: recorded as a credit, or "a regular
 * invoice after all". Nothing is recorded without one of them, and nothing is sent.
 *
 * Recorded = a `credit_notes` row whose idempotency key is the document's own id. That key is unique
 * in a restaurant, so the database itself refuses a second credit from the same document.
 */
export interface CreditDocument {
  invoiceId: string;
  number: string | null;
  /** yyyy-MM-dd on the restaurant's calendar: the printed date, else the day it arrived. */
  issuedOn: string;
  dated: boolean;
  /**
   * 'open' waits for a press. 'copy': the number is already on another document, so this one is not
   * recorded again. 'typed': a credit with its number, or from one of its lines, is already on file;
   * a person confirms it is the same one, and nothing is added. 'maybe': a credit for the same sum was
   * typed in, and one of the two has no number; a person says whether it is the same one.
   */
  state: 'open' | 'copy' | 'typed' | 'maybe';
  supplierId: string | null;
  supplierName: string | null;
  supplierNameEn: string | null;
  /** The sum as printed, always positive, and how it is printed. Null: no sum was read. */
  printedAgorot: number | null;
  vat: CreditVatMode | null;
  /** The same sum before VAT: what is recorded, and what the requests are compared with. */
  exclVatAgorot: number | null;
  /** The open requests it fits. Only requests measured before VAT, like the sum itself. */
  proposal: Array<{ claimId: string; agorot: number }>;
  basis: SuggestBasis;
  remainderAgorot: number;
  openClaims: Array<{ claimId: string; outstandingAgorot: number; invoiceNumber: string | null; status: string }>;
}

const rowsOf = (res: unknown) =>
  (Array.isArray(res) ? res : ((res as { rows?: unknown[] }).rows ?? [])) as Array<Record<string, unknown>>;
const objectOf = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {});

const DOCUMENT_ROW = (restaurantId: string) => sql`
  SELECT i.id, i.invoice_number, i.supplier_id, s.name AS supplier_name, s.name_en AS supplier_name_en,
         i.ocr_payload, i.invoice_date IS NOT NULL AS dated,
         to_char(COALESCE(i.invoice_date, i.created_at) AT TIME ZONE
           (SELECT COALESCE(timezone, 'Asia/Jerusalem') FROM restaurants WHERE id = ${restaurantId}), 'YYYY-MM-DD') AS issued_on,
         round(abs(i.total_excl_vat) * 100)::bigint AS excl_agorot,
         round(abs(i.total_incl_vat) * 100)::bigint AS incl_agorot
  FROM invoices i
  LEFT JOIN suppliers s ON s.id = i.supplier_id AND s.restaurant_id = ${restaurantId}`;

/** The printed sum: with VAT when the paper prints one, else before VAT. A minus sign is only how it is printed. */
function printedOf(r: Record<string, unknown>): { printedAgorot: number; vat: CreditVatMode } | null {
  const incl = Number(r.incl_agorot ?? 0);
  const excl = Number(r.excl_agorot ?? 0);
  if (incl > 0) return { printedAgorot: incl, vat: 'incl' };
  return excl > 0 ? { printedAgorot: excl, vat: 'excl' } : null;
}

/** Before VAT: the paper's own line when it prints one, else the printed sum at the supplier's rate. */
async function exclOf(db: Database, restaurantId: string, r: Record<string, unknown>): Promise<number | null> {
  const printed = printedOf(r);
  if (!printed) return null;
  const excl = Number(r.excl_agorot ?? 0);
  if (excl > 0 && excl <= printed.printedAgorot) return excl;
  if (!r.supplier_id) return null;
  return exclVatAgorot(printed.printedAgorot, printed.vat, await creditVatRateBp(db, restaurantId, String(r.supplier_id)));
}

/** What is already on file for this document: another document with its number, or a credit that looks the same. */
async function onFile(
  db: Database,
  restaurantId: string,
  r: Record<string, unknown>,
  excl: number | null,
): Promise<{ state: CreditDocument['state']; noteId: string | null }> {
  if (objectOf(objectOf(r.ocr_payload).raw).duplicateOf !== undefined) return { state: 'copy', noteId: null };
  const number = (r.invoice_number as string | null) || null;
  const supplierId = (r.supplier_id as string | null) ?? null;
  const [same] = rowsOf(
    await db.execute(sql`
      SELECT cn.id FROM credit_notes cn
      WHERE cn.restaurant_id = ${restaurantId}
        AND (cn.invoice_id = ${String(r.id)}::uuid OR (cn.supplier_id = ${supplierId}::uuid AND cn.number = ${number}::text))
      ORDER BY (cn.invoice_id = ${String(r.id)}::uuid) DESC NULLS LAST, cn.id
      LIMIT 1`),
  );
  const noteId = same ? String(same.id) : supplierId && number && excl ? await sameNumberNote(db, restaurantId, { supplierId, number, amountAgorot: excl }) : null;
  if (!noteId) {
    const maybe = excl && supplierId ? await sameSumNote(db, restaurantId, { supplierId, numbered: number !== null, excl, incl: Number(r.incl_agorot ?? 0) }) : null;
    return maybe ? { state: 'maybe', noteId: maybe } : { state: 'open', noteId: null };
  }
  // A note that came from another document: this paper is a second copy of that one.
  const [taken] = rowsOf(
    await db.execute(sql`
      SELECT 1 FROM credit_notes cn JOIN invoices i ON i.id = cn.idempotency_key AND i.restaurant_id = cn.restaurant_id
      WHERE cn.restaurant_id = ${restaurantId} AND cn.id = ${noteId}::uuid`),
  );
  return taken ? { state: 'copy', noteId: null } : { state: 'typed', noteId };
}

/** A credit that was typed in for the same sum (2 agorot of rounding, before or incl. VAT), tied to no document, where a number is missing. */
async function sameSumNote(db: Database, restaurantId: string, of: { supplierId: string; numbered: boolean; excl: number; incl: number }): Promise<string | null> {
  const [note] = rowsOf(
    await db.execute(sql`
      SELECT cn.id FROM credit_notes cn
      WHERE cn.restaurant_id = ${restaurantId}::uuid AND cn.supplier_id = ${of.supplierId}::uuid AND cn.source = 'manual'
        AND (abs(cn.amount_agorot - ${of.excl}::bigint) <= 2 OR (${of.incl}::bigint > 0 AND abs(cn.total_agorot - ${of.incl}::bigint) <= 2))
        ${of.numbered ? sql`AND NULLIF(btrim(cn.number), '') IS NULL` : sql``}
        AND NOT EXISTS (SELECT 1 FROM invoices i WHERE i.id = cn.idempotency_key AND i.restaurant_id = cn.restaurant_id)
      ORDER BY cn.issued_on, cn.id LIMIT 1`),
  );
  return note ? String(note.id) : null;
}

/** Read only: the credit notes waiting for a press, oldest first. */
export async function creditDocuments(db: Database, restaurantId: string): Promise<CreditDocument[]> {
  const rows = rowsOf(
    await db.execute(sql`${DOCUMENT_ROW(restaurantId)}
      WHERE i.restaurant_id = ${restaurantId} AND ${creditNoteWaitingSql('i')}
      ORDER BY COALESCE(i.invoice_date, i.created_at), i.id
      LIMIT 50`),
  );
  const claims = await openClaimsFor(db, restaurantId, [...new Set(rows.flatMap((r) => (r.supplier_id ? [String(r.supplier_id)] : [])))], { documents: true });
  // What an earlier document already takes is not offered to the next one.
  const left = new Map(claims.map((c) => [c.id, Math.max(0, c.amountAgorot - c.creditedAgorot)]));
  const out: CreditDocument[] = [];
  for (const r of rows) {
    const printed = printedOf(r);
    const excl = await exclOf(db, restaurantId, r);
    const { state } = await onFile(db, restaurantId, r, excl);
    // Only a document that can still be recorded takes requests from the next one.
    const open: OpenClaimForCredit[] = state === 'open' || state === 'maybe' ? claims.filter((c) => c.supplierId === r.supplier_id) : [];
    const fit = excl
      ? suggestAllocation(
          excl,
          open.flatMap((c) => {
            const amountAgorot = left.get(c.id) ?? 0;
            return amountAgorot > 0 ? [{ id: c.id, invoiceId: c.invoiceId, amountAgorot, creditedAgorot: 0, claimedAt: c.claimedAt }] : [];
          }),
        )
      : null;
    for (const a of fit?.allocations ?? []) left.set(a.id, (left.get(a.id) ?? 0) - a.agorot);
    out.push({
      invoiceId: String(r.id),
      number: (r.invoice_number as string | null) || readDuplicateOf(r.ocr_payload)?.invoiceNumber || null,
      state,
      issuedOn: String(r.issued_on),
      dated: r.dated === true,
      supplierId: (r.supplier_id as string | null) ?? null,
      supplierName: (r.supplier_name as string | null) ?? null,
      supplierNameEn: (r.supplier_name_en as string | null) ?? null,
      printedAgorot: printed?.printedAgorot ?? null,
      vat: printed?.vat ?? null,
      exclVatAgorot: excl,
      proposal: (fit?.allocations ?? []).map((a) => ({ claimId: a.id, agorot: a.agorot })),
      basis: fit?.basis ?? 'none',
      remainderAgorot: fit?.remainderAgorot ?? 0,
      openClaims: open.map((c) => ({
        claimId: c.id,
        outstandingAgorot: Math.max(0, c.amountAgorot - c.creditedAgorot),
        invoiceNumber: c.invoiceNumber,
        status: c.status,
      })),
    });
  }
  return out;
}

/** The document, locked. Another restaurant's id, or any other invoice, is simply not found. */
async function lockDocument(db: Database, restaurantId: string, invoiceId: string): Promise<Record<string, unknown>> {
  // Lock order, everywhere (routers/match.ts): the invoice row, then recovery. NO KEY UPDATE lets a
  // claim's foreign-key check through. What was read before the locks is read again after them.
  const own = sql`i.id = ${invoiceId} AND i.restaurant_id = ${restaurantId}`;
  await db.execute(sql`SELECT 1 FROM invoices i WHERE ${own} FOR NO KEY UPDATE`);
  await lockRecovery(db, restaurantId);
  const [row] = rowsOf(
    await db.execute(sql`
      SELECT d.*, ${creditNoteDocumentSql('i')} AS waiting, ${creditNoteRecordedSql('i')} AS recorded
      FROM (${DOCUMENT_ROW(restaurantId)} WHERE ${own}) d JOIN invoices i ON i.id = d.id`),
  );
  if (!row) throw new TRPCError({ code: 'NOT_FOUND', message: 'invoice not found' });
  if (row.recorded === true) throw new TRPCError({ code: 'CONFLICT', message: 'already_recorded' });
  if (row.waiting !== true) throw new TRPCError({ code: 'CONFLICT', message: 'not_a_waiting_credit_note' });
  return row;
}

export interface RecordCreditDocumentInput {
  invoiceId: string;
  /** The requests the PERSON left ticked; none = a credit that no open request explains. */
  claimIds: string[];
  /** The sum before VAT the button showed: another sum by now is refused, never recorded quietly. */
  expectedExclVatAgorot: number;
  /** The person said it is not the credit that was typed in for the same sum. */
  another?: boolean;
  actorId: string;
}

/** Press one: record the document as the supplier's credit, over exactly the requests chosen. */
export async function recordCreditDocument(db: Database, restaurantId: string, input: RecordCreditDocumentInput) {
  const row = await lockDocument(db, restaurantId, input.invoiceId);
  if (!row.supplier_id) throw new TRPCError({ code: 'PRECONDITION_FAILED', message: 'supplier_missing' });
  const amountAgorot = await exclOf(db, restaurantId, row);
  if (!amountAgorot) throw new TRPCError({ code: 'PRECONDITION_FAILED', message: 'amount_missing' });
  if (amountAgorot !== input.expectedExclVatAgorot) throw new TRPCError({ code: 'CONFLICT', message: 'amount_changed' });
  const { state } = await onFile(db, restaurantId, row, amountAgorot);
  if (state === 'maybe' && !input.another) throw new TRPCError({ code: 'CONFLICT', message: 'maybe_recorded' });
  if (state !== 'open' && state !== 'maybe') throw new TRPCError({ code: 'CONFLICT', message: state === 'copy' ? 'duplicate_document' : 'already_recorded' });
  const supplierId = String(row.supplier_id);
  const claimIds = [...new Set(input.claimIds)];
  if (claimIds.length > 0) {
    const owned = rowsOf(
      await db.execute(sql`
        SELECT c.supplier_id, d.type
        FROM recovery_claims c
        JOIN discrepancies d ON d.id = c.discrepancy_id AND d.restaurant_id = ${restaurantId}
        WHERE c.restaurant_id = ${restaurantId} AND c.id IN (${sql.join(claimIds.map((id) => sql`${id}`), sql`, `)})`),
    );
    if (owned.length !== claimIds.length) throw new TRPCError({ code: 'NOT_FOUND', message: 'claim not found' });
    if (owned.some((c) => c.supplier_id !== supplierId)) throw new TRPCError({ code: 'BAD_REQUEST', message: 'supplier_mismatch' });
    // A sum before VAT never closes a request measured with VAT, or in VAT.
    if (owned.some((c) => vatBasisOf(String(c.type)) !== 'excl')) throw new TRPCError({ code: 'BAD_REQUEST', message: 'basis_mismatch' });
  }
  const out = await recordCreditNote(db, restaurantId, {
    claimIds,
    supplierId,
    number: (row.invoice_number as string | null) || null,
    amountAgorot,
    ...(Number(row.incl_agorot ?? 0) > 0 ? { totalAgorot: Number(row.incl_agorot) } : {}),
    issuedOn: String(row.issued_on),
    documentId: input.invoiceId,
    actorId: input.actorId,
  });
  await recordAudit(db, {
    restaurantId,
    userId: input.actorId,
    action: 'recovery.credit_document_recorded',
    entityType: 'invoice',
    entityId: input.invoiceId,
    after: { creditNoteId: out.creditNoteId, amountAgorot, claimIds: out.creditedClaimIds },
  });
  return out;
}

/**
 * The same press when its credit is already on file, typed by hand or from one of its lines: a person
 * confirms it is the same credit. The note is tied to the document; no amount and no request changes.
 */
export async function confirmCreditDocumentRecorded(
  db: Database,
  restaurantId: string,
  input: { invoiceId: string; actorId: string },
): Promise<{ creditNoteId: string }> {
  const row = await lockDocument(db, restaurantId, input.invoiceId);
  const { state, noteId } = await onFile(db, restaurantId, row, await exclOf(db, restaurantId, row));
  if ((state !== 'typed' && state !== 'maybe') || !noteId) throw new TRPCError({ code: 'CONFLICT', message: 'no_matching_credit' });
  await db
    .update(creditNotes)
    .set({
      idempotencyKey: input.invoiceId,
      // The paper's own total is the value, as long as nothing came off by the typed one.
      ...(Number(row.incl_agorot ?? 0) > 0
        ? { totalAgorot: sql`CASE WHEN EXISTS (SELECT 1 FROM payment_deductions pd WHERE pd.credit_note_id = ${noteId}::uuid AND pd.restaurant_id = ${restaurantId}::uuid) THEN total_agorot ELSE ${Number(row.incl_agorot)}::bigint END` as never }
        : {}),
    })
    .where(and(eq(creditNotes.id, noteId), eq(creditNotes.restaurantId, restaurantId)));
  await recordAudit(db, {
    restaurantId,
    userId: input.actorId,
    action: 'recovery.credit_document_recorded',
    entityType: 'invoice',
    entityId: input.invoiceId,
    after: { creditNoteId: noteId, alreadyOnFile: true },
  });
  return { creditNoteId: noteId };
}

/**
 * Takes press one back, as long as no money came off by this credit: its requests are again what they
 * were, and the document waits for a press. A credit that was only tied to the document is untied.
 */
export async function undoCreditDocument(db: Database, restaurantId: string, input: { invoiceId: string; actorId: string }): Promise<{ invoiceId: string }> {
  await db.execute(sql`SELECT 1 FROM invoices i WHERE i.id = ${input.invoiceId} AND i.restaurant_id = ${restaurantId} FOR NO KEY UPDATE`);
  await lockRecovery(db, restaurantId);
  const [note] = await db.select().from(creditNotes).where(and(eq(creditNotes.restaurantId, restaurantId), eq(creditNotes.idempotencyKey, input.invoiceId))).for('update');
  if (!note) throw new TRPCError({ code: 'NOT_FOUND', message: 'credit not found' });
  const [press] = rowsOf(
    await db.execute(sql`
      SELECT a.after ->> 'alreadyOnFile' AS tied FROM audit_log a
      WHERE a.restaurant_id = ${restaurantId}::uuid AND a.entity_type = 'invoice' AND a.entity_id = ${input.invoiceId}::uuid AND a.action = 'recovery.credit_document_recorded'
      ORDER BY a.at DESC, a.id DESC LIMIT 1`),
  );
  if (!press) throw new TRPCError({ code: 'NOT_FOUND', message: 'credit not found' });
  const tied = press.tied === 'true';
  if (tied) await db.update(creditNotes).set({ idempotencyKey: null }).where(and(eq(creditNotes.id, note.id), eq(creditNotes.restaurantId, restaurantId)));
  else await removeCredit(db, restaurantId, note, input.actorId);
  await recordAudit(db, {
    restaurantId,
    userId: input.actorId,
    action: 'recovery.credit_document_undone',
    entityType: 'invoice',
    entityId: input.invoiceId,
    before: { creditNoteId: note.id, amountAgorot: note.amountAgorot, ...(tied ? { alreadyOnFile: true } : {}) },
  });
  return { invoiceId: input.invoiceId };
}

/**
 * Press two: it is a regular invoice after all. Its kind is cleared, so every sum counts it again,
 * and it goes on by the read's own rule: matched when nothing else holds it, else it keeps waiting.
 */
export async function creditDocumentIsInvoice(
  db: Database,
  restaurantId: string,
  input: { invoiceId: string; actorId: string },
): Promise<{ matching: boolean }> {
  await lockDocument(db, restaurantId, input.invoiceId);
  return documentIsInvoice(db, restaurantId, { ...input, kind: 'credit_note', action: 'recovery.credit_document_is_invoice' });
}

/** What that press does to the document, for each kind a person may rule out. The caller holds the invoice row. */
export async function documentIsInvoice(
  db: Database,
  restaurantId: string,
  input: { invoiceId: string; actorId: string; kind: 'credit_note' | 'delivery_note'; action: AuditAction },
): Promise<{ matching: boolean }> {
  const own = and(eq(invoices.id, input.invoiceId), eq(invoices.restaurantId, restaurantId));
  const [inv] = await db.select({ supplierId: invoices.supplierId, ocrPayload: invoices.ocrPayload }).from(invoices).where(own).limit(1);
  const payload = objectOf(inv!.ocrPayload);
  const { reviewReasons, ...raw } = objectOf(payload.raw);
  const answered = new Set<unknown>([`doc_kind_${input.kind}`, 'document_kind_not_invoice']);
  const left = (Array.isArray(reviewReasons) ? reviewReasons : []).filter((r) => !answered.has(r) && !answered.has(objectOf(r).code));
  await db
    .update(invoices)
    .set({
      ocrPayload: { ...payload, raw: { ...raw, kind: 'tax_invoice', ...(left.length > 0 ? { reviewReasons: left } : {}) } } as never,
      updatedAt: new Date(),
    })
    .where(own);
  await recordAudit(db, {
    restaurantId,
    userId: input.actorId,
    action: input.action,
    entityType: 'invoice',
    entityId: input.invoiceId,
    before: { kind: input.kind },
    after: { kind: 'tax_invoice' },
  });
  await releaseQuestionHolds(db, restaurantId, [input.invoiceId]);
  await pruneAnsweredReasons(db, restaurantId, [input.invoiceId]);
  const [run] = await db
    .select({ id: matchRuns.id })
    .from(matchRuns)
    .where(and(eq(matchRuns.invoiceId, input.invoiceId), eq(matchRuns.restaurantId, restaurantId)))
    .limit(1);
  const free =
    left.length === 0 &&
    !run &&
    inv!.supplierId !== null &&
    raw.duplicateOf === undefined &&
    raw.paidWith === undefined &&
    raw.ocrFailed !== true &&
    raw.manualLines !== true &&
    (await invoiceQuestionCount(db, restaurantId, input.invoiceId)) === 0;
  if (free) await db.update(invoices).set({ status: 'matched' }).where(and(own, eq(invoices.status, 'parsed')));
  const [now] = await db.select({ status: invoices.status }).from(invoices).where(own).limit(1);
  return { matching: now?.status === 'matched' };
}
