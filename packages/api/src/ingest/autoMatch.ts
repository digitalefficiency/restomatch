import { sql, type Database } from '@restomatch/db';
import { HELD_FOR_RECEIPTS_KEY, receiptsBeingCountedForScan } from '@restomatch/charts';
import { receiptState } from '../receiving/matchTriggers';

/**
 * AU-02 · may a read invoice be matched right away? Moved here from the worker's OCR job
 * (apps/worker/src/jobs/ocrInvoice.ts, which imports it back), so linking a supplier later
 * (ingest/invoiceSupplier.ts) follows the very same rule.
 */

/**
 * May the OCR job chain into the match right away? Not while the scan's goods
 * receipt is still being counted (status 'pending'): its gr_lines are empty, so
 * the engine would read every line as short AND over-billed and the leak hero
 * would jump by the whole invoice. receiving.submitReceipt enqueues the match
 * once the count is in. Scans with no receipt (email / WhatsApp / upload) and
 * receipts already submitted match at once.
 *
 * A receiving photo whose job lost its receipt (`scan` given, no grId — an OCR
 * sweep retry of a lost enqueue) must not match blind either: discovery would
 * take a same-supplier sibling PO whose receipt is already closed, and the
 * submit never repairs a run on another receipt. See receiptLostDecision.
 */
export async function ocrAutoMatchDecision(
  db: Database,
  restaurantId: string,
  grId: string | undefined,
  scan?: { invoiceId: string },
): Promise<{ match: boolean; poId?: string }> {
  const { heldFor: _heldFor, ...decision } = await ocrAutoMatchHold(db, restaurantId, grId, scan);
  return decision;
}

/** ocrAutoMatchDecision plus, when held, the receipts whose count it waits for. */
export interface OcrMatchHold {
  match: boolean;
  poId?: string;
  heldFor?: string[];
}

export async function ocrAutoMatchHold(
  db: Database,
  restaurantId: string,
  grId: string | undefined,
  scan?: { invoiceId: string },
): Promise<OcrMatchHold> {
  if (!grId) return scan ? receiptLostDecision(db, restaurantId, scan.invoiceId) : { match: true };
  try {
    // Takes the receipt lock: a submit in flight is waited for (receiving/matchTriggers).
    const state = await db.transaction((tx) => receiptState(tx as unknown as Database, restaurantId, grId));
    // Matched against the order that was counted, not a discovered sibling.
    return state.open ? { match: false, heldFor: [grId] } : { match: true, ...(state.poId ? { poId: state.poId } : {}) };
  } catch (err) {
    console.warn(`[ocr-invoice] receipt check failed for gr=${grId} — matching now`, err);
    return { match: true };
  }
}

/**
 * Record on the invoice the receipts whose count its match waits for:
 * ocr_payload.raw.heldForReceipts (charts awaiting-count.ts reads it — the hero /
 * pay run show "waiting for the count" while one of them is pending and no run
 * exists). Display only: a failure is logged, never fails the OCR job.
 */
export async function markHeldForCount(
  db: Database,
  restaurantId: string,
  invoiceId: string,
  receiptIds: string[],
): Promise<void> {
  try {
    await db.execute(sql`
      UPDATE invoices
         SET ocr_payload = jsonb_set(ocr_payload, ${`{raw,${HELD_FOR_RECEIPTS_KEY}}`}::text[], ${JSON.stringify(receiptIds)}::jsonb, true)
       WHERE id = ${invoiceId} AND restaurant_id = ${restaurantId}
         AND jsonb_typeof(ocr_payload -> 'raw') = 'object'`);
  } catch (err) {
    console.warn(`[ocr-invoice] could not record the receipt hold on invoice=${invoiceId}`, err);
  }
}

/**
 * The OCR decision for a scan whose job carries no receipt. A photo scan whose
 * supplier has a receipt being counted, opened shortly before the scan
 * (receiptsBeingCountedForScan — the same rule the leak hero shows as "waiting
 * for the count"), is held: that receipt's submit finds it server-side
 * (invoicesWaitingOnReceipt) and matches it against the receipt's own PO.
 * Each such receipt is read under its lock, so a submit in flight is waited for;
 * if the only one closed meanwhile, the match is pinned to its PO (the submit may
 * have looked before this scan finished reading). Email / WhatsApp / manual
 * scans, and photos with no such receipt, match at once. A failing check matches
 * now (logged), like the receipt check above.
 */
async function receiptLostDecision(db: Database, restaurantId: string, invoiceId: string): Promise<OcrMatchHold> {
  try {
    return await db.transaction(async (raw) => {
      const tx = raw as unknown as Database;
      const res = await tx.execute(
        sql`${receiptsBeingCountedForScan(restaurantId, invoiceId)} ORDER BY g.created_at DESC, g.id`,
      );
      const ids = (Array.isArray(res) ? res : ((res as { rows?: unknown[] }).rows ?? [])).map((r) =>
        String((r as { id: unknown }).id),
      );
      if (ids.length === 0) return { match: true };
      const states: Array<{ open: boolean; poId: string | null }> = [];
      for (const id of ids) states.push(await receiptState(tx, restaurantId, id));
      const open = ids.filter((_, i) => states[i]!.open);
      if (open.length) return { match: false, heldFor: open };
      const only = states.length === 1 ? states[0]!.poId : null;
      return only ? { match: true, poId: only } : { match: true };
    });
  } catch (err) {
    console.warn(`[ocr-invoice] receipt lookup failed for invoice=${invoiceId} — matching now`, err);
    return { match: true };
  }
}

/** Whether the OCR job may match right away (see ocrAutoMatchDecision). */
export async function ocrMayAutoMatch(
  db: Database,
  restaurantId: string,
  grId: string | undefined,
): Promise<boolean> {
  return (await ocrAutoMatchDecision(db, restaurantId, grId)).match;
}
