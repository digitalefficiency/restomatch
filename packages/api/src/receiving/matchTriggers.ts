import {
  and,
  eq,
  goodsReceipts,
  gte,
  inArray,
  lte,
  invoices,
  matchRuns,
  purchaseOrders,
  sql,
  type Database,
} from '@restomatch/db';
import { confirmedCopySql, HELD_FOR_RECEIPTS_KEY } from '@restomatch/charts';
import { INVOICE_REREADABLE, statusInSql } from '../lifecycle/predicates';
import { buildMatchInputForInvoice, PO_MATCH_WINDOW_DAYS } from '../match/buildMatchInput';

/**
 * Which invoices to (re-)match when a goods receipt closes, and when the OCR job
 * may match on its own.
 *
 * The receiving wizard registers the invoice photo BEFORE counting. Matching
 * against a receipt with nothing counted reads "received 0" on every line (a
 * false leak of the whole invoice), so the OCR job holds while the scan's
 * receipt is still `pending`, and submitReceipt matches once the count is in.
 *
 * Race: submitReceipt runs in a transaction while an OCR job can finish at any
 * moment. Both take lockReceipt(grId) first, so the OCR check either waits for
 * the submit to commit (and sees the receipt closed → matches itself), or ran
 * first — with the invoice already committed as `matched` — and the submit,
 * holding the lock next, finds it via invoicesWaitingOnReceipt().
 */

/** Serialise "is this receipt closed?" against closing it (held to the end of the tx). */
export async function lockReceipt(tx: Database, grId: string): Promise<void> {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`gr-close:${grId}`}))`);
}

/**
 * The receipt's state under its lock — call inside a transaction: whether it is
 * still being counted, and its PO (the order the receiver is counting). A
 * receipt of another restaurant reads as closed, with no PO.
 */
export async function receiptState(
  tx: Database,
  restaurantId: string,
  grId: string,
): Promise<{ open: boolean; poId: string | null }> {
  await lockReceipt(tx, grId);
  const [gr] = await tx
    .select({ status: goodsReceipts.status, poId: goodsReceipts.poId })
    .from(goodsReceipts)
    .where(and(eq(goodsReceipts.id, grId), eq(goodsReceipts.restaurantId, restaurantId)))
    .limit(1);
  return { open: gr?.status === 'pending', poId: gr?.poId ?? null };
}

/**
 * HOLD an invoice for a receipt still being counted (round 6): matching now
 * would read every line "received 0". Marks it raw.heldForReceipts = [grId] —
 * the receipt's submit claims it (invoicesWaitingOnReceipt) and its job matches
 * it (rematchHoldReason lets a never-matched invoice held for THAT receipt
 * through). The status is left as it is (round 7): a 'parsed' invoice with no
 * run is not "checked" — it stays out of the accounting export, in the pending
 * list, and its lines stay editable until the run lands. A possible duplicate
 * copy (raw.duplicateOf) waits for its review ('awaiting_review': the job skips
 * it). Works on an invoice with no ocr_payload / raw yet (an emailed copy).
 * Call under the invoice row lock.
 */
export async function holdForReceipt(
  tx: Database,
  restaurantId: string,
  invoiceId: string,
  grId: string,
): Promise<'receipt_open' | 'awaiting_review'> {
  const rows = (await tx.execute(sql`
    UPDATE invoices
       SET ocr_payload = coalesce(ocr_payload, '{}'::jsonb) || jsonb_build_object(
             'raw',
             (CASE WHEN jsonb_typeof(ocr_payload -> 'raw') = 'object' THEN ocr_payload -> 'raw' ELSE '{}'::jsonb END)
               || jsonb_build_object(${HELD_FOR_RECEIPTS_KEY}::text, jsonb_build_array(${grId}::text))),
           updated_at = now()
     WHERE id = ${invoiceId} AND restaurant_id = ${restaurantId}
     RETURNING coalesce(ocr_payload -> 'raw' ? 'duplicateOf', false) AS duplicate`)) as unknown as Array<{ duplicate: boolean }>;
  return rows[0]?.duplicate ? 'awaiting_review' : 'receipt_open';
}

/** True while the receipt is still being counted (see receiptState). */
export async function receiptStillOpen(tx: Database, restaurantId: string, grId: string): Promise<boolean> {
  return (await receiptState(tx, restaurantId, grId)).open;
}

/**
 * The receipt a scan was taken on, as the OCR job stamped it into
 * `ocr_payload.raw.scanGrId` (from the job's grId, tenant-checked). Null for an
 * unstamped scan: email / upload, or a row from before the stamp.
 */
export function readScanGrId(ocrPayload: unknown): string | null {
  const raw = (ocrPayload as { raw?: unknown } | null | undefined)?.raw;
  if (typeof raw !== 'object' || raw === null) return null;
  const id = (raw as { scanGrId?: unknown }).scanGrId;
  return typeof id === 'string' && id.length > 0 ? id : null;
}

/**
 * The receipt a scan belongs to — ONE answer for every reader:
 *  1. raw.scanGrId, the OCR job's own grId (tenant- and supplier-checked).
 *     Authoritative; the OCR sweep's retry carries the original job's grId, so
 *     a retried scan is stamped too.
 *  2. Otherwise, for a wizard photo, a hold the OCR job recorded on exactly ONE
 *     receipt (raw.heldForReceipts, written by the job that lost its receipt:
 *     the only same-supplier receipt being counted when the scan was read).
 *     The sweep held the match for that receipt's count, so that receipt's
 *     submit — and no other — claims it.
 *  A hold on several receipts is a guess between them: no owner, and the
 *  pairing rule below decides (ambiguous → left for a manager).
 */
export function scanOwnerReceipt(ocrPayload: unknown, source: string | null | undefined): string | null {
  const stamped = readScanGrId(ocrPayload);
  if (stamped !== null) return stamped;
  if (source !== 'photo') return null;
  const raw = (ocrPayload as { raw?: unknown } | null | undefined)?.raw;
  const held = typeof raw === 'object' && raw !== null ? (raw as Record<string, unknown>)[HELD_FOR_RECEIPTS_KEY] : undefined;
  return Array.isArray(held) && held.length === 1 && typeof held[0] === 'string' && held[0].length > 0 ? held[0] : null;
}

/** The OCR result with the scan's receipt stamped in (unchanged without one). */
export function withScanGrId<T extends object>(raw: T, scanGrId: string | undefined): T | (T & { scanGrId: string }) {
  return scanGrId ? { ...raw, scanGrId } : raw;
}

/**
 * The grId to stamp on a scan: the job's grId only when that receipt is this
 * restaurant's AND its order is from the invoice's supplier. A forged / foreign
 * id, or a receipt of another supplier, stamps nothing (a stamp pointing at the
 * wrong supplier's receipt would orphan the scan: no receipt would ever claim
 * it), and the scan falls back to the pairing rule below.
 */
export async function scanReceiptToStamp(
  db: Database,
  restaurantId: string,
  grId: string | undefined,
  supplierId: string | null,
): Promise<string | undefined> {
  if (!grId || !supplierId) return undefined;
  const [gr] = await db
    .select({ id: goodsReceipts.id })
    .from(goodsReceipts)
    .innerJoin(purchaseOrders, eq(purchaseOrders.id, goodsReceipts.poId))
    .where(
      and(
        eq(goodsReceipts.id, grId),
        eq(goodsReceipts.restaurantId, restaurantId),
        eq(purchaseOrders.supplierId, supplierId),
      ),
    )
    .limit(1);
  return gr?.id;
}

/** Two POs that can both pair with one invoice fall within twice the matcher's ± window. */
const SIBLING_WINDOW_MS = 2 * PO_MATCH_WINDOW_DAYS * 24 * 60 * 60 * 1000;

/**
 * Does this invoice belong to THIS receipt? The matcher must pair it with the
 * receipt when the receipt's own PO is pinned (pinning matters: discovery alone
 * prefers a same-supplier sibling PO that already has a receipt), and then:
 *  - a scan with an owner (scanOwnerReceipt: its stamp, or the OCR's single
 *    recorded hold) belongs to exactly that receipt — no guess;
 *  - one without must NOT also pair with another receipt of the same
 *    supplier. Two orders of one supplier on the same day both win the
 *    same-day tie when pinned, so the scan would otherwise be claimed by
 *    whichever receipt is submitted first and matched against the wrong count.
 *    An ambiguous scan is left for a manager's match.runForInvoice, never
 *    guessed. Which siblings count depends on the source:
 *      · a wizard photo ('photo') is stamped by the OCR job, so one without an
 *        owner was OCR'd by a worker from before the stamp (deploy skew), or
 *        lost its receipt with several being counted: ANY
 *        sibling receipt in the window, open OR closed, makes it ambiguous —
 *        once the other receipt is closed it would otherwise be claimed by the
 *        later one;
 *      · email / platform / manual invoices are unstamped by design, and a
 *        supplier delivering 2–3×/week always has a recent closed receipt:
 *        only a still-OPEN sibling makes them ambiguous, or they would never
 *        be auto-claimed (a silently missing ₪).
 */
async function pairsWithReceipt(
  tx: Database,
  restaurantId: string,
  invoiceId: string,
  receipt: { id: string; poId: string | null },
): Promise<boolean> {
  const [inv] = await tx
    .select({ supplierId: invoices.supplierId, source: invoices.source, ocrPayload: invoices.ocrPayload })
    .from(invoices)
    .where(and(eq(invoices.id, invoiceId), eq(invoices.restaurantId, restaurantId)))
    .limit(1);
  if (!inv) return false;
  const stamped = scanOwnerReceipt(inv.ocrPayload, inv.source);
  if (stamped !== null && stamped !== receipt.id) return false; // another receipt's scan

  const built = await buildMatchInputForInvoice(tx, restaurantId, invoiceId, { pinnedPoId: receipt.poId });
  if (built?.grId !== receipt.id) return false;
  if (stamped !== null || !inv.supplierId) return true;

  const [own] = receipt.poId
    ? await tx
        .select({ at: purchaseOrders.expectedDeliveryAt })
        .from(purchaseOrders)
        .where(eq(purchaseOrders.id, receipt.poId))
        .limit(1)
    : [];
  const near = own?.at
    ? and(
        gte(purchaseOrders.expectedDeliveryAt, new Date(own.at.getTime() - SIBLING_WINDOW_MS)),
        lte(purchaseOrders.expectedDeliveryAt, new Date(own.at.getTime() + SIBLING_WINDOW_MS)),
      )
    : undefined;
  const siblings = await tx
    .select({ id: goodsReceipts.id, poId: goodsReceipts.poId })
    .from(goodsReceipts)
    .innerJoin(purchaseOrders, eq(purchaseOrders.id, goodsReceipts.poId))
    .where(
      and(
        eq(goodsReceipts.restaurantId, restaurantId),
        eq(purchaseOrders.supplierId, inv.supplierId),
        sql`${goodsReceipts.id} <> ${receipt.id}`,
        inv.source === 'photo' ? undefined : eq(goodsReceipts.status, 'pending'),
        near,
      ),
    );
  for (const sibling of siblings) {
    const other = await buildMatchInputForInvoice(tx, restaurantId, invoiceId, { pinnedPoId: sibling.poId });
    if (other?.grId === sibling.id) return false; // ambiguous: it would also be that receipt's scan
  }
  return true;
}

/** How far back submitReceipt looks for invoices of the receipt's supplier. */
export const WAITING_INVOICE_LOOKBACK_DAYS = 14;

/**
 * Invoices that were waiting for this receipt — derived server-side, so a
 * wizard that lost its in-memory invoice id (reload, phone lock, retake) still
 * gets its scan matched: same supplier as the receipt's PO, confidently read by
 * OCR (status `matched`, the set the OCR job auto-matches; held duplicates
 * excluded the same way), no run yet, and paired with THIS receipt by the
 * matcher. Invoices still in OCR are not listed: their OCR job matches them once
 * it sees the receipt closed.
 */
export async function invoicesWaitingOnReceipt(
  tx: Database,
  restaurantId: string,
  grId: string,
): Promise<string[]> {
  const [gr] = await tx
    .select({ supplierId: purchaseOrders.supplierId, poId: goodsReceipts.poId })
    .from(goodsReceipts)
    .innerJoin(purchaseOrders, eq(purchaseOrders.id, goodsReceipts.poId))
    .where(and(eq(goodsReceipts.id, grId), eq(goodsReceipts.restaurantId, restaurantId)))
    .limit(1);
  if (!gr?.supplierId) return [];

  const since = new Date(Date.now() - WAITING_INVOICE_LOOKBACK_DAYS * 24 * 60 * 60 * 1000);
  const candidates = await tx
    .select({ id: invoices.id, ocrPayload: invoices.ocrPayload })
    .from(invoices)
    .where(
      and(
        eq(invoices.restaurantId, restaurantId),
        eq(invoices.supplierId, gr.supplierId),
        eq(invoices.status, 'matched'),
        gte(invoices.createdAt, since),
        sql`not exists (select 1 from ${matchRuns} where ${matchRuns.invoiceId} = ${invoices.id} and ${matchRuns.restaurantId} = ${restaurantId})`,
      ),
    );

  const out: string[] = [];
  for (const c of candidates) {
    const raw = c.ocrPayload?.raw as { duplicateOf?: unknown } | null | undefined;
    if (raw?.duplicateOf !== undefined) continue; // OCR never auto-matches a held duplicate
    if (await pairsWithReceipt(tx, restaurantId, c.id, { id: grId, poId: gr.poId })) out.push(c.id);
  }
  // Round 6: an invoice HELD for this receipt (holdForReceipt — a Re-run or a
  // hand edit that landed on it while it was counting) is this receipt's to
  // match, whatever its earlier run (none, or one with no receipt). Never a
  // signed-off one, nor one still in OCR.
  const held = await tx
    .select({ id: invoices.id })
    .from(invoices)
    .where(
      and(
        eq(invoices.restaurantId, restaurantId),
        sql`${invoices.ocrPayload} -> 'raw' -> ${sql.raw(`'${HELD_FOR_RECEIPTS_KEY}'`)} = jsonb_build_array(${grId}::text)`,
        sql`${invoices.status} not in ('approved', 'paid', 'ocr_pending')
          and not coalesce((${invoices.ocrPayload} -> 'raw') ?| array['duplicateOf', 'possibleDuplicateOf'], false)`,
      ),
    );
  for (const h of held) if (!out.includes(h.id)) out.push(h.id);
  for (const id of await originalsOfScansOn(tx, restaurantId, grId)) if (!out.includes(id)) out.push(id);
  return out;
}

/**
 * AU-10: the invoices whose COPY is a scan of this receipt. The photo taken at the dock says which
 * delivery the paper belongs to; once a person ruled the photo a copy, the invoice that is paid (the
 * e-mailed one, often matched before the goods came, with no receipt) is the one to compare with the
 * count. Never a signed-off one, nor one already matched with a receipt.
 */
export async function originalsOfScansOn(tx: Database, restaurantId: string, grId: string): Promise<string[]> {
  const rows = (await tx.execute(sql`
    SELECT DISTINCT o.id FROM invoices c
      JOIN invoices o ON o.restaurant_id = c.restaurant_id AND o.supplier_id = c.supplier_id
       AND o.id::text = c.ocr_payload -> 'raw' -> 'duplicateOf' ->> 'invoiceId'
     WHERE c.restaurant_id = ${restaurantId} AND ${confirmedCopySql('c')}
       AND (c.ocr_payload -> 'raw' ->> 'scanGrId' = ${grId}
         OR c.ocr_payload -> 'raw' -> ${sql.raw(`'${HELD_FOR_RECEIPTS_KEY}'`)} = jsonb_build_array(${grId}::text))
       AND ${statusInSql(sql`o.status`, INVOICE_REREADABLE)}
       AND NOT EXISTS (SELECT 1 FROM match_runs mr WHERE mr.invoice_id = o.id AND mr.restaurant_id = o.restaurant_id AND mr.gr_id IS NOT NULL)`)) as unknown as Array<{ id: string }>;
  return rows.map((r) => r.id);
}

/** Statuses a receipt submit must never re-open: a person already signed the invoice off. */
const SETTLED_STATUSES = ['approved', 'paid'] as const;

/**
 * The client's "scanned on this receipt" ids, narrowed to what a receipt submit
 * may legitimately re-match: this restaurant's invoices, never approved/paid,
 * that either were already matched against THIS receipt or have no run yet AND
 * pair with this receipt (its PO pinned). Anything else would let a receiver
 * (who can't call match.runForInvoice) match an unrelated invoice — e.g. a scan
 * still held on another, open receipt, which would then be matched against an
 * empty count.
 */
export async function scannedInvoicesForReceipt(
  tx: Database,
  restaurantId: string,
  receipt: { id: string; poId: string | null },
  ids: string[],
): Promise<string[]> {
  if (ids.length === 0) return [];
  const rows = await tx
    .select({
      id: invoices.id,
      runHere: sql<boolean>`exists (select 1 from ${matchRuns} where ${matchRuns.invoiceId} = ${invoices.id} and ${matchRuns.restaurantId} = ${restaurantId} and ${matchRuns.grId} = ${receipt.id})`,
    })
    .from(invoices)
    .where(
      and(
        eq(invoices.restaurantId, restaurantId),
        inArray(invoices.id, ids),
        sql`${invoices.status} not in (${sql.join(
          SETTLED_STATUSES.map((s) => sql`${s}`),
          sql`, `,
        )})`,
        sql`not exists (select 1 from ${matchRuns} where ${matchRuns.invoiceId} = ${invoices.id} and ${matchRuns.restaurantId} = ${restaurantId} and ${matchRuns.grId} is distinct from ${receipt.id})`,
      ),
    );
  const out: string[] = [];
  for (const r of rows) {
    if (r.runHere || (await pairsWithReceipt(tx, restaurantId, r.id, receipt))) out.push(r.id);
  }
  return out;
}

/**
 * Why a receipt's re-match (submitReceipt → worker `rematch`) will NOT produce a
 * run for this invoice, or null when it will. One rule for the worker (which
 * skips) and the dock slip (which says so at once instead of waiting):
 *  • 'settled' — a person already approved/paid it on an earlier run; a submit
 *    never rewrites that match (only match.runForInvoice may);
 *  • 'awaiting_review' — never matched, and the OCR held it for a human (low
 *    confidence → 'parsed', or a possible duplicate copy). Not when a person or
 *    a manager's Re-run held it for THIS receipt's count (holdForReceipt:
 *    raw.heldForReceipts ∋ grId — the OCR job records a hold only on a
 *    confident read, already 'matched'); a duplicate copy always waits.
 */
export function rematchHoldReason(
  inv: { status: string; ocrPayload: unknown },
  hasPriorRun: boolean,
  /** The receipt this re-match runs against (the job's / the slip's), when known. */
  grId?: string | null,
): 'settled' | 'awaiting_review' | null {
  if (hasPriorRun) return inv.status === 'approved' || inv.status === 'paid' ? 'settled' : null;
  const raw = (inv.ocrPayload as { raw?: { duplicateOf?: unknown; possibleDuplicateOf?: unknown } } | null | undefined)?.raw;
  // A copy, or a paper that may be one (AU-10): a person answers first.
  if (raw?.duplicateOf !== undefined || raw?.possibleDuplicateOf !== undefined) return 'awaiting_review';
  if (inv.status === 'matched') return null;
  return grId && heldForReceipts(inv.ocrPayload).includes(grId) ? null : 'awaiting_review';
}

/** The receipts an invoice is held for (raw.heldForReceipts), [] when none. */
export function heldForReceipts(ocrPayload: unknown): string[] {
  const raw = (ocrPayload as { raw?: Record<string, unknown> } | null | undefined)?.raw;
  const held = raw && typeof raw === 'object' ? raw[HELD_FOR_RECEIPTS_KEY] : undefined;
  return Array.isArray(held) ? held.filter((x): x is string => typeof x === 'string') : [];
}
