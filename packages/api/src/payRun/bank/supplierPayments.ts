/**
 * What is paid to each supplier for a set of payable invoices. STAND-IN: the same types as the package
 * "a credit comes off the payment" (`payRun/supplierPayments.ts`), with full totals and no deductions.
 * Once that file is on the base this one is deleted and its caller reads from there.
 */
export interface SupplierPayment {
  supplierId: string;
  supplierName: string;
  invoices: Array<{ invoiceId: string; number: string | null; totalAgorot: number; deductedAgorot: number; payAgorot: number }>;
  deductions: Array<{ kind: 'credit' | 'gap'; invoiceId: string; creditNoteId: string | null; claimId: string | null; number: string | null; amountAgorot: number }>;
  /** Integer agorot incl. VAT: the totals less the deductions. */
  payAgorot: number;
}

export function supplierPayments(rows: ReadonlyArray<{ supplierId: string; supplierName: string; invoiceId: string; number: string | null; totalAgorot: number }>): SupplierPayment[] {
  const out = new Map<string, SupplierPayment>();
  for (const r of rows) {
    const s = out.get(r.supplierId) ?? { supplierId: r.supplierId, supplierName: r.supplierName, invoices: [], deductions: [], payAgorot: 0 };
    s.invoices.push({ invoiceId: r.invoiceId, number: r.number, totalAgorot: r.totalAgorot, deductedAgorot: 0, payAgorot: r.totalAgorot });
    s.payAgorot += r.totalAgorot;
    out.set(r.supplierId, s);
  }
  return [...out.values()];
}
