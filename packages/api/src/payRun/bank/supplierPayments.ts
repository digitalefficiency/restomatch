import { sql, type Database } from '@restomatch/db';
import { rowsOf } from '../../lifecycle/capabilities';

/**
 * A stand-in with full sums: nothing comes off a payment here. Credits and accepted gaps come from
 * `payRun/supplierPayments.ts` (another package), which has this same signature; once it is here, this
 * file goes and the import in `./transfers.ts` changes.
 *
 * Integer agorot, incl. VAT; `payAgorot` = totals less deductions.
 */
export interface SupplierPayment {
  supplierId: string;
  supplierName: string;
  invoices: Array<{ invoiceId: string; number: string | null; totalAgorot: number; deductedAgorot: number; payAgorot: number }>;
  deductions: Array<{ kind: 'credit' | 'gap'; invoiceId: string; creditNoteId: string | null; claimId: string | null; number: string | null; amountAgorot: number }>;
  payAgorot: number;
}

/** The payment of each supplier among these invoices, by the invoices' dates. Read only. */
export async function supplierPayments(db: Database, restaurantId: string, input: { invoiceIds: readonly string[] }): Promise<SupplierPayment[]> {
  const ids = [...new Set(input.invoiceIds)];
  if (ids.length === 0) return [];
  const res = await db.execute(sql`
    SELECT i.id, i.invoice_number, i.supplier_id, s.name, round(COALESCE(i.total_incl_vat, 0) * 100)::bigint AS agorot
    FROM invoices i JOIN suppliers s ON s.id = i.supplier_id AND s.restaurant_id = i.restaurant_id
    WHERE i.restaurant_id = ${restaurantId}::uuid AND i.id IN (${sql.join(ids.map((id) => sql`${id}::uuid`), sql`, `)})
    ORDER BY COALESCE(i.invoice_date, i.created_at), i.id
  `);
  const out = new Map<string, SupplierPayment>();
  for (const r of rowsOf(res)) {
    const supplierId = String(r.supplier_id);
    const totalAgorot = Number(r.agorot);
    const p = out.get(supplierId) ?? { supplierId, supplierName: String(r.name), invoices: [], deductions: [], payAgorot: 0 };
    p.invoices.push({ invoiceId: String(r.id), number: (r.invoice_number as string | null) || null, totalAgorot, deductedAgorot: 0, payAgorot: totalAgorot });
    p.payAgorot += totalAgorot;
    out.set(supplierId, p);
  }
  return [...out.values()];
}
