import { and, eq, inArray, invoices, isNotNull, isNull, ne, sql, suppliers, type Database } from '@restomatch/db';
import { normalizeBusinessId } from '@restomatch/ocr';

/**
 * AU-02 (A8) · the supplier is recognised from the ח״פ printed on the invoice.
 *
 * A suggestion only: nothing here writes `supplier_id` (ingest/invoiceSupplier.ts does,
 * when a person presses). Exactly ONE active supplier of THIS restaurant with the printed
 * ח״פ is a suggestion; none, or two with the same number, is not. Both sides go through
 * the OCR's own normaliser (@restomatch/ocr): an invalid number is unknown, never compared.
 */
export interface SupplierSuggestion {
  supplierId: string;
  basis: 'business_id';
  /** The printed number, normalised to 9 digits. */
  printed: string;
}

/**
 * Review reasons that ask only "whose invoice is this?", cleared by the link.
 * `supplier_suggested` is the hold of a suggested supplier: without a reason of its own
 * such an invoice could be released to the match by an answered product question.
 */
export const SUPPLIER_HOLD_REASONS = ['supplier_unknown', 'supplier_suggested', 'consolidated_unknown_supplier'] as const;
/** The number is already on file for the supplier someone tried to link. */
export const DUPLICATE_NUMBER_REASON = 'duplicate_number';

interface NamedSupplier {
  id: string;
  name: string;
  nameEn: string | null;
}

/** The restaurant's active suppliers by normalised ח״פ. */
async function suppliersByBusinessId(db: Database, restaurantId: string): Promise<Map<string, NamedSupplier[]>> {
  const rows = await db
    .select({ id: suppliers.id, name: suppliers.name, nameEn: suppliers.nameEn, businessId: suppliers.businessId })
    .from(suppliers)
    .where(and(eq(suppliers.restaurantId, restaurantId), eq(suppliers.active, true), isNotNull(suppliers.businessId)));
  const out = new Map<string, NamedSupplier[]>();
  for (const { businessId, ...s } of rows) {
    const key = normalizeBusinessId(businessId);
    if (key) out.set(key, [...(out.get(key) ?? []), s]);
  }
  return out;
}

/** The one active supplier of this restaurant that has the printed ח״פ, or null. */
export async function suggestSupplier(db: Database, restaurantId: string, printed: unknown): Promise<SupplierSuggestion | null> {
  const id = normalizeBusinessId(printed);
  if (!id) return null;
  const found = (await suppliersByBusinessId(db, restaurantId)).get(id) ?? [];
  return found.length === 1 ? { supplierId: found[0]!.id, basis: 'business_id', printed: id } : null;
}

/** The ח״פ the read found on the document (`raw.reconciled.supplier.businessId`), normalised. */
export function printedBusinessIdOf(ocrPayload: unknown): string | null {
  const raw = (ocrPayload as { raw?: { reconciled?: { supplier?: { businessId?: unknown } } } } | null | undefined)?.raw;
  return normalizeBusinessId(raw?.reconciled?.supplier?.businessId);
}

export interface DuplicateRef {
  invoiceId: string;
  invoiceNumber: string;
}

/** The invoice that already has this number at this supplier (the unique index's own key), or null. */
export async function numberTakenAt(
  db: Database,
  restaurantId: string,
  supplierId: string,
  invoiceNumber: string | null,
  exceptInvoiceId: string,
): Promise<DuplicateRef | null> {
  if (!invoiceNumber) return null;
  const [row] = await db
    .select({ id: invoices.id })
    .from(invoices)
    .where(
      and(
        eq(invoices.restaurantId, restaurantId),
        eq(invoices.supplierId, supplierId),
        eq(invoices.invoiceNumber, invoiceNumber),
        ne(invoices.id, exceptInvoiceId),
      ),
    )
    .limit(1);
  return row ? { invoiceId: row.id, invoiceNumber } : null;
}

/** What the chip shows for one read invoice that has no supplier. */
export interface OpenSupplierQuestion {
  suggestion: (SupplierSuggestion & { name: string; nameEn: string | null; duplicateOf: DuplicateRef | null }) | null;
}

/**
 * The open "whose invoice is this?" question of the given invoices: one entry per invoice of
 * this restaurant that was read, has no supplier and is not a page included in another invoice
 * (raw.paidWith: that invoice's supplier is the document's). Computed now, not taken from what the
 * read stored, so a supplier added (or a ח״פ corrected) since then is found.
 */
export async function openSupplierQuestions(
  db: Database,
  restaurantId: string,
  invoiceIds: readonly string[],
): Promise<Map<string, OpenSupplierQuestion>> {
  const out = new Map<string, OpenSupplierQuestion>();
  if (invoiceIds.length === 0) return out;
  const rows = await db
    .select({ id: invoices.id, invoiceNumber: invoices.invoiceNumber, ocrPayload: invoices.ocrPayload })
    .from(invoices)
    .where(
      and(
        eq(invoices.restaurantId, restaurantId),
        inArray(invoices.id, [...new Set(invoiceIds)]),
        isNull(invoices.supplierId),
        ne(invoices.status, 'ocr_pending'),
        sql`not coalesce((${invoices.ocrPayload} -> 'raw') ? 'paidWith', false)`,
      ),
    );
  if (rows.length === 0) return out;
  const byId = await suppliersByBusinessId(db, restaurantId);
  for (const r of rows) {
    const printed = printedBusinessIdOf(r.ocrPayload);
    const found = printed ? (byId.get(printed) ?? []) : [];
    const s = found.length === 1 ? found[0]! : null;
    out.set(r.id, {
      suggestion:
        s && printed
          ? {
              supplierId: s.id,
              basis: 'business_id',
              printed,
              name: s.name,
              nameEn: s.nameEn,
              duplicateOf: await numberTakenAt(db, restaurantId, s.id, r.invoiceNumber, r.id),
            }
          : null,
    });
  }
  return out;
}
