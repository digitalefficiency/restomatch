import { TRPCError } from '@trpc/server';
import { creditNoteDocumentSql, creditNoteRecordedSql } from '@restomatch/charts';
import { and, eq, invoices, matchRuns, sql, type Database } from '@restomatch/db';
import { recordAudit } from '../audit';
import { invoiceQuestionCount, pruneAnsweredReasons, releaseQuestionHolds } from '../catalog/linkQuestions';
import { vatBasisOf } from '../lib/claims';
import { openClaimsFor, type OpenClaimForCredit } from './creditSuggest';
import { creditVatRateBp, exclVatAgorot, lockRecovery, recordCreditNote, type CreditVatMode } from './service';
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
         i.invoice_date IS NOT NULL AS dated,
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

/** Read only: the credit notes waiting for a press, oldest first. */
export async function creditDocuments(db: Database, restaurantId: string): Promise<CreditDocument[]> {
  const rows = rowsOf(
    await db.execute(sql`${DOCUMENT_ROW(restaurantId)}
      WHERE i.restaurant_id = ${restaurantId} AND ${creditNoteDocumentSql('i')} AND NOT ${creditNoteRecordedSql('i')}
      ORDER BY COALESCE(i.invoice_date, i.created_at), i.id
      LIMIT 50`),
  );
  const claims = await openClaimsFor(db, restaurantId, [...new Set(rows.flatMap((r) => (r.supplier_id ? [String(r.supplier_id)] : [])))]);
  // What an earlier document already takes is not offered to the next one.
  const left = new Map(claims.map((c) => [c.id, Math.max(0, c.amountAgorot - c.creditedAgorot)]));
  const out: CreditDocument[] = [];
  for (const r of rows) {
    const printed = printedOf(r);
    const excl = await exclOf(db, restaurantId, r);
    const open: OpenClaimForCredit[] = claims.filter((c) => c.supplierId === r.supplier_id);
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
      number: (r.invoice_number as string | null) || null,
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
  // The recovery lock first, then the row: the order every other writer of a claim takes them in.
  await lockRecovery(db, restaurantId);
  const own = sql`i.id = ${invoiceId} AND i.restaurant_id = ${restaurantId}`;
  await db.execute(sql`SELECT 1 FROM invoices i WHERE ${own} FOR UPDATE`);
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
  actorId: string;
}

/** Press one: record the document as the supplier's credit, over exactly the requests chosen. */
export async function recordCreditDocument(db: Database, restaurantId: string, input: RecordCreditDocumentInput) {
  const row = await lockDocument(db, restaurantId, input.invoiceId);
  if (!row.supplier_id) throw new TRPCError({ code: 'PRECONDITION_FAILED', message: 'supplier_missing' });
  const amountAgorot = await exclOf(db, restaurantId, row);
  if (!amountAgorot) throw new TRPCError({ code: 'PRECONDITION_FAILED', message: 'amount_missing' });
  if (amountAgorot !== input.expectedExclVatAgorot) throw new TRPCError({ code: 'CONFLICT', message: 'amount_changed' });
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
 * Press two: it is a regular invoice after all. Its kind is cleared, so every sum counts it again,
 * and it goes on by the read's own rule: matched when nothing else holds it, else it keeps waiting.
 */
export async function creditDocumentIsInvoice(
  db: Database,
  restaurantId: string,
  input: { invoiceId: string; actorId: string },
): Promise<{ matching: boolean }> {
  await lockDocument(db, restaurantId, input.invoiceId);
  const own = and(eq(invoices.id, input.invoiceId), eq(invoices.restaurantId, restaurantId));
  const [inv] = await db.select({ supplierId: invoices.supplierId, ocrPayload: invoices.ocrPayload }).from(invoices).where(own).limit(1);
  const payload = objectOf(inv!.ocrPayload);
  const { reviewReasons, ...raw } = objectOf(payload.raw);
  const answered = new Set<unknown>(['doc_kind_credit_note', 'document_kind_not_invoice']);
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
    action: 'recovery.credit_document_is_invoice',
    entityType: 'invoice',
    entityId: input.invoiceId,
    before: { kind: 'credit_note' },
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
