import { TRPCError } from '@trpc/server';
import { decideLink, matchProductTopN } from '@restomatch/catalog';
import { and, auditLog, desc, eq, invoiceLines, invoices, isNull, matchRuns, memberships, restaurants, sql, suppliers, type Database } from '@restomatch/db';
import { normalizeBusinessId } from '@restomatch/ocr';
import { enqueue, enqueueMatchInvoice, MATCH_INVOICE_QUEUE } from '@restomatch/queue';
import { recordAudit } from '../audit';
import { applyLearnedCharges, IL_NOT_CHARGE, invoiceQuestionCount, pruneAnsweredReasons, releaseQuestionHolds } from '../catalog/linkQuestions';
import { appError } from '../errors';
import { readScanGrId } from '../receiving/matchTriggers';
import { markHeldForCount, ocrAutoMatchHold } from './autoMatch';
import { multiPageEnabled } from './grouping';
import { DUPLICATE_NUMBER_REASON, numberTakenAt, printedBusinessIdOf, suggestSupplier, SUPPLIER_HOLD_REASONS, type DuplicateRef } from './supplierSuggest';

/**
 * AU-02 (A8) · a person links a read invoice to its supplier. The only writer of
 * `invoices.supplier_id` after the invoice was registered; never called without a press.
 */
export type LinkSupplierResult =
  | {
      linked: true;
      supplierId: string;
      /** The match runs now; false when something else still waits for a person (or it is settled). */
      matching: boolean;
    }
  /** The number is already on file at this supplier: nothing was linked. */
  | { linked: false; duplicateOf: DuplicateRef };

/** invoices_dedupe_idx (supplier_id, invoice_number), wherever it sits in the error's cause chain. */
function isNumberTaken(err: unknown): boolean {
  for (let e = err; typeof e === 'object' && e !== null; e = (e as { cause?: unknown }).cause) {
    const pg = e as { code?: string; constraint_name?: string };
    if (pg.code === '23505') return pg.constraint_name === 'invoices_dedupe_idx';
  }
  return false;
}

const objectOf = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {});

/** "Someone linked it first": the supplier it has now and the ROLE of who did it (never a name). */
async function alreadySet(db: Database, restaurantId: string, invoiceId: string, supplierId: string): Promise<TRPCError> {
  const [s] = await db
    .select({ name: suppliers.name })
    .from(suppliers)
    .where(and(eq(suppliers.id, supplierId), eq(suppliers.restaurantId, restaurantId)))
    .limit(1);
  const [who] = await db
    .select({ role: memberships.role })
    .from(auditLog)
    .innerJoin(memberships, and(eq(memberships.userId, auditLog.userId), eq(memberships.restaurantId, auditLog.restaurantId)))
    .where(and(eq(auditLog.restaurantId, restaurantId), eq(auditLog.action, 'intake.supplier_set'), eq(auditLog.entityId, invoiceId)))
    .orderBy(desc(auditLog.at))
    .limit(1);
  return appError('CONFLICT', 'intake.supplierAlreadySet', 'החשבונית כבר משויכת לספק', {
    supplier: s?.name ?? '',
    ...(who ? { role: who.role } : {}),
  });
}

/**
 * Lines read before the supplier was known had no price list to be named from. Now they do:
 * the ONE link policy (G-08 decideLink) on the supplier's own catalog, automatic only on an
 * exact key. Everything else stays the "same product?" question it was.
 */
async function linkLines(db: Database, restaurantId: string, invoiceId: string, supplierId: string): Promise<void> {
  const lines = (await db.execute(sql`
    select il.id, il.raw_description, il.supplier_sku from invoice_lines il
      join invoices i on i.id = il.invoice_id and i.restaurant_id = ${restaurantId}
     where il.invoice_id = ${invoiceId}::uuid and il.product_id is null and ${IL_NOT_CHARGE}
  `)) as unknown as Array<{ id: string; raw_description: string; supplier_sku: string | null }>;
  for (const l of lines) {
    const candidates = await matchProductTopN(
      db,
      { restaurantId, supplierId, rawDescription: l.raw_description, supplierSku: l.supplier_sku?.trim() || undefined },
      3,
    );
    const d = decideLink(candidates, { unitPack: 'unknown' });
    if (d.decision !== 'auto' || !d.productId) continue;
    await db
      .update(invoiceLines)
      .set({ productId: d.productId })
      .where(and(eq(invoiceLines.id, l.id), eq(invoiceLines.invoiceId, invoiceId), isNull(invoiceLines.productId)));
  }
}

/**
 * Link the invoice, inside the caller's tenant transaction. The caller has checked that the
 * supplier is this restaurant's; the invoice is read (and locked) by the restaurant here.
 * After the commit, when `matching`, run `matchLinkedInvoice`.
 */
export async function linkInvoiceSupplier(
  db: Database,
  args: { restaurantId: string; userId: string; invoiceId: string; supplierId: string },
): Promise<LinkSupplierResult> {
  const { restaurantId, invoiceId, supplierId } = args;
  const own = and(eq(invoices.id, invoiceId), eq(invoices.restaurantId, restaurantId));
  const [inv] = await db
    .select({ status: invoices.status, supplierId: invoices.supplierId, invoiceNumber: invoices.invoiceNumber, ocrPayload: invoices.ocrPayload })
    .from(invoices)
    .where(own)
    .limit(1)
    .for('update');
  if (!inv) throw new TRPCError({ code: 'NOT_FOUND', message: 'invoice not found' });
  if (inv.supplierId) throw await alreadySet(db, restaurantId, invoiceId, inv.supplierId);
  // The read decides its holds from the supplier it started with: wait for it.
  if (inv.status === 'ocr_pending') {
    throw appError('PRECONDITION_FAILED', 'invoice.beingRead', 'החשבונית עדיין נקראת, נסו שוב בעוד דקה');
  }

  const payload = objectOf(inv.ocrPayload);
  const raw = objectOf(payload.raw);
  const reasons = Array.isArray(raw.reviewReasons) ? raw.reviewReasons : [];
  // "Checked together" into another invoice: that invoice carries the document and its supplier.
  if (raw.paidWith !== undefined) throw new TRPCError({ code: 'CONFLICT', message: 'included_in_another_invoice' });
  const settled = inv.status === 'approved' || inv.status === 'paid';
  const [run] = await db
    .select({ id: matchRuns.id })
    .from(matchRuns)
    .where(and(eq(matchRuns.invoiceId, invoiceId), eq(matchRuns.restaurantId, restaurantId)))
    .limit(1);

  const refuse = async (duplicateOf: DuplicateRef): Promise<LinkSupplierResult> => {
    await db
      .update(invoices)
      .set({
        ocrPayload: { ...payload, raw: { ...raw, duplicateOf, reviewReasons: [...new Set([...reasons, DUPLICATE_NUMBER_REASON])] } } as never,
        // A read that was never matched now waits for a person, like any duplicate the read itself finds.
        ...(inv.status === 'matched' && !run ? { status: 'parsed' as const } : {}),
        updatedAt: new Date(),
      })
      .where(own);
    return { linked: false, duplicateOf };
  };
  const taken = await numberTakenAt(db, restaurantId, supplierId, inv.invoiceNumber, invoiceId);
  if (taken) return refuse(taken);

  const [supplier] = await db
    .select({ businessId: suppliers.businessId })
    .from(suppliers)
    .where(and(eq(suppliers.id, supplierId), eq(suppliers.restaurantId, restaurantId)))
    .limit(1);
  if (!supplier) throw new TRPCError({ code: 'NOT_FOUND', message: 'supplier not found' });
  const printed = printedBusinessIdOf(inv.ocrPayload);
  const onFile = normalizeBusinessId(supplier.businessId);
  const suggestion = await suggestSupplier(db, restaurantId, printed);

  // The supplier question is answered, and so is a duplicate that this link no longer is.
  const answered = new Set<unknown>([...SUPPLIER_HOLD_REASONS, DUPLICATE_NUMBER_REASON]);
  const wasDuplicate = reasons.includes(DUPLICATE_NUMBER_REASON);
  const wasHeld = reasons.some((r) => answered.has(r));
  const left = reasons.filter((r) => !answered.has(r));
  // The read's own rule for a known supplier: a different printed ח״פ is a person's to check.
  if (printed && onFile && printed !== onFile && !left.includes('supplier_id_mismatch')) left.push('supplier_id_mismatch');
  const { duplicateOf, reviewReasons: _reasons, ...rest } = raw;
  const nextRaw = {
    ...rest,
    ...(duplicateOf !== undefined && !wasDuplicate ? { duplicateOf } : {}),
    ...(left.length > 0 ? { reviewReasons: left } : {}),
  };
  const hold = left.includes('supplier_id_mismatch') && inv.status === 'matched' && !run;
  try {
    // A savepoint: a unique violation (another link won the number meanwhile) must not abort the transaction.
    await db.transaction((sp) =>
      (sp as unknown as Database)
        .update(invoices)
        .set({
          supplierId,
          ...(inv.ocrPayload ? { ocrPayload: { ...payload, raw: nextRaw } as never } : {}),
          ...(hold ? { status: 'parsed' as const } : {}),
          updatedAt: new Date(),
        })
        .where(and(own, isNull(invoices.supplierId))),
    );
  } catch (err) {
    if (!inv.invoiceNumber || !isNumberTaken(err)) throw err;
    const winner = await numberTakenAt(db, restaurantId, supplierId, inv.invoiceNumber, invoiceId);
    if (!winner) throw err;
    return refuse(winner);
  }
  await recordAudit(db, {
    restaurantId,
    userId: args.userId,
    action: 'intake.supplier_set',
    entityType: 'invoice',
    entityId: invoiceId,
    before: { supplierId: null },
    after: { supplierId, basis: suggestion?.supplierId === supplierId ? 'suggestion' : 'manual', automationId: 'A8' },
  });
  if (settled) return { linked: true, supplierId, matching: false };

  await linkLines(db, restaurantId, invoiceId, supplierId);
  await applyLearnedCharges(db, restaurantId, invoiceId);
  // Held only for product questions that are now answered → released by their own rule.
  await releaseQuestionHolds(db, restaurantId, [invoiceId]);
  await pruneAnsweredReasons(db, restaurantId, [invoiceId]);
  // Held only for its supplier (nothing else is left): what the read itself would have written.
  if (
    wasHeld &&
    left.length === 0 &&
    nextRaw.duplicateOf === undefined &&
    raw.ocrFailed !== true &&
    raw.manualLines !== true &&
    (await invoiceQuestionCount(db, restaurantId, invoiceId)) === 0
  ) {
    await db.update(invoices).set({ status: 'matched' }).where(and(own, eq(invoices.status, 'parsed')));
  }
  const [now] = await db.select({ status: invoices.status }).from(invoices).where(own).limit(1);
  // Matched before it had a supplier: that run could find no order and left the invoice 'disputed'.
  const again =
    now?.status === 'disputed' && !!run && left.length === 0 && (await invoiceQuestionCount(db, restaurantId, invoiceId)) === 0;
  return { linked: true, supplierId, matching: (now?.status === 'matched' || again) && nextRaw.duplicateOf === undefined };
}

/**
 * After the commit: the match, by the OCR job's own rules. Held while the scan's receipt is
 * still being counted (its submit matches it); through the page check where multi-page is on;
 * a re-match when the invoice was matched before it had a supplier.
 */
export async function matchLinkedInvoice(db: Database, restaurantId: string, invoiceId: string): Promise<void> {
  const [inv] = await db
    .select({ status: invoices.status, ocrPayload: invoices.ocrPayload, settings: restaurants.settings })
    .from(invoices)
    .innerJoin(restaurants, eq(restaurants.id, invoices.restaurantId))
    .where(and(eq(invoices.id, invoiceId), eq(invoices.restaurantId, restaurantId)))
    .limit(1);
  if (!inv || (inv.status !== 'matched' && inv.status !== 'disputed')) return;
  const decision = await ocrAutoMatchHold(db, restaurantId, readScanGrId(inv.ocrPayload) ?? undefined, { invoiceId });
  if (decision.heldFor?.length) await markHeldForCount(db, restaurantId, invoiceId, decision.heldFor);
  if (!decision.match) return;
  const [run] = await db
    .select({ id: matchRuns.id })
    .from(matchRuns)
    .where(and(eq(matchRuns.invoiceId, invoiceId), eq(matchRuns.restaurantId, restaurantId)))
    .limit(1);
  const job: Parameters<typeof enqueueMatchInvoice>[0] = {
    restaurantId,
    invoiceId,
    ...(decision.poId ? { poId: decision.poId } : {}),
    ...(run ? { rematch: true } : {}),
  };
  if (!run && multiPageEnabled(inv.settings)) {
    await enqueue(MATCH_INVOICE_QUEUE, { ...job, g09Window: true, g09Attempt: 1 }, { dedupeKey: `au02-link-${invoiceId}`, maxAttempts: 3 });
    return;
  }
  await enqueueMatchInvoice(job);
}
