import { sql } from '@restomatch/db';
import type { SQL } from 'drizzle-orm';

/**
 * G-09 (rounds 13/14 #3, N4, N5, M3) · ONE rule for "this page still waits for a person",
 * used by the "checked together" answer AND by the carrier's re-match (its persist race
 * guard), so a page is never folded into a carrier's match before that person answered.
 *
 * The OCR's own per-document checks that any single PAGE of a longer document trips — no
 * number / date / total on this page, sums that only close on the last page, "continues
 * on another page" — are exactly the pages settle asks about: they are NOT a person's hold
 * here (round 14 N5). Everything else the OCR parked for review still is.
 */
export const PARTIAL_PAGE_REASONS = [
  'missing_invoice_number',
  'missing_invoice_date',
  'missing_total',
  'missing_subtotal',
  'missing_vat',
  'subtotal_mismatch',
  'vat_mismatch',
  'total_mismatch',
  'continues_on_another_page',
  // AU-02: a continuation page names no supplier of its own (the carrier's is the document's),
  // and a number already on file is judged by its stamp (raw.duplicateOf), below.
  'supplier_unknown',
  'duplicate_number',
] as const;

const PARTIAL = sql.raw(`array[${PARTIAL_PAGE_REASONS.map((r) => `'${r}'`).join(', ')}]`);

/**
 * G-09 (round 16 #2): lines ABOVE a carrier's printed total before VAT by more than the
 * matching engine's own rounding allowance (₪0.10, engine TOTAL_TOLERANCE_ILS) mean the carrier
 * doesn't cover the document (carrier_total_short — acceptable only by saying so).
 */
export const GROUP_TOTAL_TOLERANCE_ILS = 0.1;

/**
 * G-09 (round 17, parity with one page): lines BELOW the printed total before VAT by more than
 * the OCR subtotal check's tolerance (₪1.00, SUBTOTAL_TOLERANCE_AGOROT) are a misread line
 * (group_lines_short); a smaller gap flows into the engine's TOTAL_MISMATCH, as on one page.
 */
export const GROUP_LINES_SHORT_TOLERANCE_ILS = 1;

/**
 * G-09 (round 16 #1 / round 17): vat_mismatch / total_mismatch stay partial on every page here;
 * the payable's OWN totals are checked by the answer, from its header as it is now
 * (documents/resolve.ts own_totals_open). The gap allowed between a payable's printed subtotal + VAT (+ its charges
 * printed after VAT) and its printed total — the OCR total check's own (TOTAL_TOLERANCE_AGOROT, ₪0.05).
 */
export const OWN_TOTAL_TOLERANCE_ILS = 0.05;

/** The OCR's own default review threshold (@restomatch/ocr DEFAULT_REVIEW_THRESHOLD). */
const DEFAULT_REVIEW_THRESHOLD = 0.85;

/**
 * Boolean SQL: invoice `a` (an alias of invoices) is on hold for a person. `group` is a
 * uuid[] SQL expression of the document's invoices (carrier + pages): a duplicate stamp
 * naming one of them is the same document, never a hold.
 *
 *  - held for links, or typed by hand (raw.manualLines / raw.ocrFailed), while a non-charge
 *    line still has no product (round 14 N4: a failed read whose lines a person typed AND
 *    linked is no longer held — the matcher's own rule);
 *  - 'parsed' for a review reason beyond the partial-page ones, for a duplicate stamp
 *    naming an invoice OUTSIDE the document, or for no recorded reason at all (unless its
 *    only stamp names a page of the document).
 *
 * Round 15 N5 — the OCR pipeline's own summary codes on a real page:
 *  - 'checks' (any check failed) is partial only when raw.checks.reasons is a non-empty
 *    list of partial-page codes; an unknown / missing checks list keeps it a hold;
 *  - 'confidence' is partial only when the checks cap alone pulled the score under the
 *    threshold: the recorded pre-cap model confidence (raw.modelConfidence) still meets
 *    the threshold it was judged against (raw.reviewThreshold, else 0.85). A doubtful
 *    read — or a page read before that was recorded — stays a hold;
 *  - 'lowLines', 'unlinked' and every other code stay holds;
 *  - a page still being read (ocr_pending) is a hold: nobody has seen it yet.
 *
 * AU-02 · `carrier` is a uuid SQL expression of the invoice that pays for the document:
 *  - 'supplier_suggested' is no hold when the suggested supplier IS the carrier's: the link
 *    already answered it (the page repeats the carrier's number, so it can't be linked itself);
 *  - a carrier with no supplier waits for its link, 'supplier_unknown' included.
 */
export function pageOnHoldSql(alias: string, group: SQL, carrier: SQL): SQL {
  const a = sql.raw(alias);
  const reasons = sql`(coalesce(case when jsonb_typeof(${a}.ocr_payload -> 'raw' -> 'reviewReasons') = 'array' then ${a}.ocr_payload -> 'raw' -> 'reviewReasons' end, '[]'::jsonb)
                      || coalesce(case when jsonb_typeof(${a}.ocr_payload -> 'raw' -> 'checks' -> 'reasons') = 'array' then ${a}.ocr_payload -> 'raw' -> 'checks' -> 'reasons' end, '[]'::jsonb))`;
  const stampOf = sql`(${a}.ocr_payload -> 'raw' -> 'duplicateOf' ->> 'invoiceId')`;
  const stamped = sql`(${a}.ocr_payload -> 'raw' -> 'duplicateOf') is not null`;
  const stampInGroup = sql`(${stampOf} is not null and ${stampOf} ~* '^[0-9a-f-]{36}$' and ${stampOf}::uuid = any(${group}))`;
  const checksList = sql`(case when jsonb_typeof(${a}.ocr_payload -> 'raw' -> 'checks' -> 'reasons') = 'array' then ${a}.ocr_payload -> 'raw' -> 'checks' -> 'reasons' end)`;
  const checksPartial = sql`(coalesce(jsonb_array_length(${checksList}), 0) > 0
    and not exists (select 1 from jsonb_array_elements_text(${checksList}) c(code) where c.code <> all(${PARTIAL})))`;
  const num = (key: string) =>
    sql`(case when jsonb_typeof(${a}.ocr_payload -> 'raw' -> ${sql.raw(`'${key}'`)}) = 'number' then (${a}.ocr_payload -> 'raw' ->> ${sql.raw(`'${key}'`)})::numeric end)`;
  const confidenceOnlyCapped = sql`(${checksPartial} and ${num('modelConfidence')} is not null
    and ${num('modelConfidence')} >= coalesce(${num('reviewThreshold')}, ${sql.raw(String(DEFAULT_REVIEW_THRESHOLD))}))`;
  const suggestsCarriers = sql`exists (select 1 from invoices hc where hc.id = ${carrier} and hc.restaurant_id = ${a}.restaurant_id
    and hc.supplier_id::text = ${a}.ocr_payload -> 'raw' -> 'supplierSuggestion' ->> 'supplierId')`;
  const carrierNoSupplier = sql`(${a}.id = ${carrier} and ${a}.supplier_id is null)`;
  return sql`(
    ((coalesce(${a}.ocr_payload ? 'linkReleasedAt', false)
       or coalesce(${a}.ocr_payload -> 'raw' -> 'reviewReasons', '[]'::jsonb) ?| array['unlinked', 'unlinkedPo']
       or coalesce(${a}.ocr_payload -> 'raw' -> 'manualLines' = 'true'::jsonb, false)
       or coalesce(${a}.ocr_payload -> 'raw' -> 'ocrFailed' = 'true'::jsonb, false))
     and exists (select 1 from invoice_lines hl where hl.invoice_id = ${a}.id and hl.product_id is null
                  and not (coalesce(${a}.ocr_payload -> 'chargeLineIds', '[]'::jsonb) ? hl.id::text)))
    or ${a}.status = 'ocr_pending'
    or (${a}.status = 'parsed' and (
          exists (select 1 from jsonb_array_elements_text(${reasons}) r(code)
                   where (r.code <> all(${PARTIAL}) or (r.code = 'supplier_unknown' and ${carrierNoSupplier}))
                     and not (r.code = 'supplier_suggested' and ${suggestsCarriers})
                     and not (r.code = 'checks' and ${checksPartial})
                     and not (r.code = 'confidence' and ${confidenceOnlyCapped}))
          or (${stamped} and not ${stampInGroup})
          or (jsonb_array_length(${reasons}) = 0 and not (${stamped} and ${stampInGroup}))
        ))
  )`;
}
