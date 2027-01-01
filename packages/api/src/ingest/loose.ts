import { TRPCError } from '@trpc/server';
import { and, desc, eq, inArray, ingestDocuments, ingestMessages, invoiceLines, invoices, isNotNull, restaurants, sql, suppliers, type Database } from '@restomatch/db';
import { recordAudit } from '../audit';
import { createIntakeInvoice, upsertInvoiceScan } from '../documents/intake';
import { scanIdOf, signObjectRef, storedImageValue, tenantPath } from '../documents/objectRef';
import { isPageMime, mimeOfRef, multiPageEnabled, ocrDedupeKey } from './grouping';
import { lockFile, looseInvoiceOf, looseScanId } from './looseRef';
import { refreshMessageStatus, registerIngestedDocument, type OcrJobToEnqueue } from './pipeline';

/**
 * AU-10 (A15d) · an invoice that came without a delivery.
 *
 * The file is already stored (`scans.upload`); this registers it as an invoice waiting to be read.
 * It has no order and no receipt, so once read it waits for a link like any invoice without an
 * order, and a person releases it: nothing here approves or pays. The supplier is what the person
 * chose, or nobody (AU-02 then suggests one from the printed ח״פ), never a guess.
 */
export type LooseResult = {
  invoiceId: string;
  /** 'new' — registered now; 'known' — this very file is already an invoice; 'inbox' — it was waiting in the inbox and is read now. */
  outcome: 'new' | 'known' | 'inbox';
};

export async function registerLooseInvoice(
  db: Database,
  args: { restaurantId: string; userId: string; storagePath: string; sha256: string; supplierId: string | null },
): Promise<LooseResult & { job: OcrJobToEnqueue | null }> {
  const { restaurantId, userId, sha256, supplierId } = args;
  const ref = tenantPath(restaurantId, args.storagePath);
  // Another restaurant's path and a path that is not a scan answer alike.
  if (!ref) throw new TRPCError({ code: 'NOT_FOUND', message: 'document not found' });
  // The object's name is derived from the file's bytes: a path that does not match is another file.
  if (scanIdOf(ref) !== looseScanId(restaurantId, sha256)) throw new TRPCError({ code: 'BAD_REQUEST', message: 'the stored file does not match its sha256' });

  await lockFile(db, restaurantId, sha256);
  const uploaded = await looseInvoiceOf(db, restaurantId, sha256);
  if (uploaded) return { invoiceId: uploaded, outcome: 'known', job: null };

  // The same bytes by WhatsApp or e-mail: an invoice already, or a document still waiting for a person.
  const own = and(eq(ingestDocuments.restaurantId, restaurantId), eq(ingestDocuments.sha256, sha256));
  const [registered] = await db
    .select({ invoiceId: ingestDocuments.invoiceId })
    .from(ingestDocuments)
    .where(and(own, isNotNull(ingestDocuments.invoiceId)))
    .limit(1);
  if (registered?.invoiceId) return { invoiceId: registered.invoiceId, outcome: 'known', job: null };
  const [waiting] = await db
    .select({ id: ingestDocuments.id, storagePath: ingestDocuments.storagePath, messageId: ingestMessages.id, kind: ingestMessages.kind, supplierId: ingestMessages.supplierId })
    .from(ingestDocuments)
    .innerJoin(ingestMessages, and(eq(ingestMessages.id, ingestDocuments.messageId), eq(ingestMessages.restaurantId, restaurantId)))
    .where(and(own, eq(ingestDocuments.status, 'needs_review'), isNotNull(ingestDocuments.storagePath)))
    .orderBy(desc(ingestDocuments.createdAt))
    .limit(1)
    .for('update', { of: ingestDocuments });
  const audit = (invoiceId: string, outcome: LooseResult['outcome']) =>
    recordAudit(db, {
      restaurantId,
      userId,
      action: 'ingest.loose_registered',
      entityType: 'invoice',
      entityId: invoiceId,
      after: { outcome, supplierId, automationId: 'A15' },
    });
  if (waiting?.storagePath) {
    const reg = await registerIngestedDocument(db, {
      restaurantId,
      documentId: waiting.id,
      storagePath: waiting.storagePath,
      kind: waiting.kind,
      supplierId: supplierId ?? waiting.supplierId,
      userId,
    });
    await refreshMessageStatus(db, restaurantId, waiting.messageId);
    await audit(reg.invoiceId, 'inbox');
    return { invoiceId: reg.invoiceId, outcome: 'inbox', job: reg.job };
  }

  const imageUrl = await signObjectRef(restaurantId, ref);
  if (!imageUrl) throw new TRPCError({ code: 'NOT_FOUND', message: 'document not found' });
  const [r] = await db.select({ settings: restaurants.settings }).from(restaurants).where(eq(restaurants.id, restaurantId)).limit(1);
  const multiPage = multiPageEnabled(r?.settings);
  const invoiceId = await createIntakeInvoice(db, {
    restaurantId,
    supplierId,
    rawImageUrl: multiPage ? storedImageValue(restaurantId, ref) : imageUrl,
    source: 'manual',
    createdBy: userId,
  });
  if (multiPage) {
    await upsertInvoiceScan(db, { restaurantId, invoiceId, storagePath: ref, mimeType: mimeOfRef(ref), pageCount: isPageMime(mimeOfRef(ref)) ? 1 : null });
  }
  await audit(invoiceId, 'new');
  return {
    invoiceId,
    outcome: 'new',
    job: { restaurantId, invoiceId, supplierId, imageUrl, ...(multiPage ? { dedupeKey: ocrDedupeKey(invoiceId, ref) } : {}) },
  };
}

/** What the read of an invoice came to (the inbox row, and each uploaded file). */
export interface ReadOutcome {
  state: 'reading' | 'read' | 'failed';
  supplierName: string | null;
  totalInclVatAgorot: number | null;
  lineCount: number;
  failureReason: string | null;
}

export async function readOutcomes(db: Database, restaurantId: string, invoiceIds: readonly string[]): Promise<Map<string, ReadOutcome>> {
  const ids = [...new Set(invoiceIds)];
  if (ids.length === 0) return new Map();
  const rows = await db
    .select({
      id: invoices.id,
      status: invoices.status,
      totalInclVat: invoices.totalInclVat,
      supplierName: suppliers.name,
      failure: sql<string | null>`CASE WHEN (${invoices.ocrPayload} -> 'raw' ->> 'ocrFailed') = 'true'
        THEN COALESCE(${invoices.ocrPayload} -> 'raw' ->> 'reason', 'extraction_failed') END`,
      lineCount: sql<number>`(SELECT count(*)::int FROM ${invoiceLines} il WHERE il.invoice_id = ${invoices.id})`,
    })
    .from(invoices)
    .leftJoin(suppliers, and(eq(suppliers.id, invoices.supplierId), eq(suppliers.restaurantId, restaurantId)))
    .where(and(eq(invoices.restaurantId, restaurantId), inArray(invoices.id, ids)));
  return new Map(
    rows.map((r) => [
      r.id,
      {
        state: r.failure ? ('failed' as const) : r.status === 'ocr_pending' ? ('reading' as const) : ('read' as const),
        supplierName: r.supplierName,
        totalInclVatAgorot: r.totalInclVat != null ? Math.round(Number(r.totalInclVat) * 100) : null,
        lineCount: Number(r.lineCount ?? 0),
        failureReason: r.failure,
      },
    ]),
  );
}
