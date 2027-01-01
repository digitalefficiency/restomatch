import { sql, type Database, type RecoveryStatus } from '@restomatch/db';
import { creditsOf, openGapsOf, type Taken } from '../recovery/creditUse';

/**
 * What each supplier is paid: the invoices, what comes off and why, and what is left to pay.
 *
 *  - Integer agorot, incl. VAT. For every supplier: totals less deductions = `payAgorot`.
 *  - An unpaid invoice shows what WILL come off; a paid one what DID (its `payment_deductions`).
 *  - Two things come off: an accepted gap of the invoice itself, and a credit the supplier gave
 *    (oldest first, over the supplier's invoices by date; what does not fit waits for the next payment).
 *  - Batched: the number of reads does not grow with the suppliers or the invoices.
 */
export interface SupplierPayment {
  supplierId: string;
  supplierName: string;
  invoices: Array<{ invoiceId: string; number: string | null; totalAgorot: number; deductedAgorot: number; payAgorot: number }>;
  deductions: Array<{ kind: 'credit' | 'gap'; invoiceId: string; creditNoteId: string | null; claimId: string | null; number: string | null; amountAgorot: number }>;
  payAgorot: number;
}

/** One thing that may come off: a press takes it out of this payment, and it waits for the next. */
export interface DeductionOption {
  /** `credit:<credit note>` or `gap:<request>`: what `leaveOut` names. */
  key: string;
  kind: 'credit' | 'gap';
  /** The credit note's number, or the gap's invoice number. */
  number: string | null;
  /** Of a credit: its day (yyyy-MM-dd). */
  issuedOn: string | null;
  /** Of a gap: its type and product, and whether the supplier was told. */
  type: string | null;
  productName: string | null;
  productNameEn: string | null;
  told: boolean;
  /** All that can come off, and what does in this payment (0 = left out, or nothing left to pay). */
  leftAgorot: number;
  takenAgorot: number;
  on: boolean;
}
export type SupplierPaymentPlan = SupplierPayment & { supplierNameEn: string | null; options: DeductionOption[] };

export interface PlanInvoice {
  invoiceId: string;
  totalAgorot: number;
}
export interface PlanGap {
  key: string;
  invoiceId: string;
  claimId: string;
  owedAgorot: number;
  leftAgorot: number;
  status: RecoveryStatus;
}
export interface PlanCredit {
  key: string;
  creditNoteId: string;
  leftAgorot: number;
}

/**
 * One supplier's payment, pure. Gaps first (each only from its own invoice), then the credits in
 * order over the invoices in order, each into the room that is left. No invoice goes below zero.
 */
export function allocateDeductions(invoices: readonly PlanInvoice[], gaps: readonly PlanGap[], credits: readonly PlanCredit[]): Taken[] {
  const room = new Map(invoices.map((i) => [i.invoiceId, Math.max(0, i.totalAgorot)]));
  const taken: Taken[] = [];
  for (const g of gaps) {
    const amountAgorot = Math.min(g.leftAgorot, room.get(g.invoiceId) ?? 0);
    if (amountAgorot <= 0) continue;
    room.set(g.invoiceId, room.get(g.invoiceId)! - amountAgorot);
    const closes = amountAgorot === g.leftAgorot;
    const claimAgorot = closes ? g.owedAgorot : Math.min(g.owedAgorot, Math.round((g.owedAgorot * amountAgorot) / g.leftAgorot));
    taken.push({ kind: 'gap', invoiceId: g.invoiceId, creditNoteId: null, claimId: g.claimId, amountAgorot, claimAgorot, closes, fromStatus: g.status });
  }
  for (const c of credits) {
    let left = c.leftAgorot;
    for (const i of invoices) {
      const amountAgorot = Math.min(left, room.get(i.invoiceId)!);
      if (amountAgorot <= 0) continue;
      room.set(i.invoiceId, room.get(i.invoiceId)! - amountAgorot);
      left -= amountAgorot;
      taken.push({ kind: 'credit', invoiceId: i.invoiceId, creditNoteId: c.creditNoteId, claimId: null, amountAgorot, claimAgorot: null });
    }
  }
  return taken;
}

const rowsOf = (res: unknown) =>
  (Array.isArray(res) ? res : ((res as { rows?: unknown[] }).rows ?? [])) as Array<Record<string, unknown>>;

export const creditKey = (creditNoteId: string) => `credit:${creditNoteId}`;
export const gapKey = (claimId: string) => `gap:${claimId}`;
export const keyOf = (t: Pick<Taken, 'creditNoteId' | 'claimId'>) => (t.claimId ? gapKey(t.claimId) : creditKey(t.creditNoteId!));

/** What is planned for these invoices, with what `markPaid` writes. An id of another restaurant is not in it. */
export async function planPayments(
  db: Database,
  restaurantId: string,
  input: { invoiceIds: readonly string[]; leaveOut?: readonly string[] },
): Promise<{ suppliers: SupplierPaymentPlan[]; taken: Taken[] }> {
  const ids = [...new Set(input.invoiceIds)];
  if (ids.length === 0) return { suppliers: [], taken: [] };
  const invoices = rowsOf(
    await db.execute(sql`
      SELECT i.id, i.invoice_number, i.supplier_id, s.name AS supplier_name, s.name_en AS supplier_name_en, i.status = 'paid' AS paid,
             round(COALESCE(i.total_incl_vat, 0) * 100)::bigint AS agorot
      FROM invoices i
      LEFT JOIN suppliers s ON s.id = i.supplier_id AND s.restaurant_id = i.restaurant_id
      WHERE i.restaurant_id = ${restaurantId}::uuid AND i.id IN (${sql.join(ids.map((id) => sql`${id}::uuid`), sql`, `)})
      ORDER BY COALESCE(i.invoice_date, i.created_at), i.id
    `),
  ).map((r) => ({
    invoiceId: String(r.id),
    number: (r.invoice_number as string | null) || null,
    supplierId: r.supplier_id == null ? '' : String(r.supplier_id),
    supplierName: (r.supplier_name as string | null) ?? '',
    supplierNameEn: (r.supplier_name_en as string | null) ?? null,
    paid: r.paid === true,
    totalAgorot: Number(r.agorot),
  }));
  const open = invoices.filter((i) => !i.paid);
  const paid = invoices.filter((i) => i.paid).map((i) => i.invoiceId);
  const gaps = await openGapsOf(db, restaurantId, open.map((i) => i.invoiceId));
  const credits = await creditsOf(db, restaurantId, { supplierIds: [...new Set(open.flatMap((i) => (i.supplierId ? [i.supplierId] : [])))] });
  const recorded = paid.length ? await recordedOf(db, restaurantId, paid) : [];
  const out = new Set(input.leaveOut ?? []);

  const suppliers: SupplierPaymentPlan[] = [];
  const planned: Taken[] = [];
  const groups = new Map<string, typeof invoices>();
  for (const i of invoices) groups.set(i.supplierId, [...(groups.get(i.supplierId) ?? []), i]);
  for (const [supplierId, mine] of groups) {
    const unpaid = mine.filter((i) => !i.paid);
    const numberOf = new Map(mine.map((i) => [i.invoiceId, i.number]));
    const myGaps = gaps.filter((g) => numberOf.has(g.invoiceId));
    const myCredits = supplierId && unpaid.length ? credits.filter((c) => c.supplierId === supplierId && c.leftAgorot > 0) : [];
    const taken = allocateDeductions(
      unpaid,
      myGaps.filter((g) => !out.has(gapKey(g.claimId))).map((g) => ({ ...g, key: gapKey(g.claimId) })),
      myCredits.filter((c) => !out.has(creditKey(c.creditNoteId))).map((c) => ({ ...c, key: creditKey(c.creditNoteId) })),
    );
    planned.push(...taken);
    const creditNumber = new Map(myCredits.map((c) => [c.creditNoteId, c.number]));
    const deductions = [
      ...recorded.filter((r) => numberOf.has(r.invoiceId)),
      ...taken.map(({ kind, invoiceId, creditNoteId, claimId, amountAgorot }) => ({
        kind,
        invoiceId,
        creditNoteId,
        claimId,
        number: creditNoteId ? (creditNumber.get(creditNoteId) ?? null) : (numberOf.get(invoiceId) ?? null),
        amountAgorot,
      })),
    ];
    const takenOf = (key: string) => taken.filter((t) => keyOf(t) === key).reduce((n, t) => n + t.amountAgorot, 0);
    const rows = mine.map(({ invoiceId, number, totalAgorot }) => {
      const deductedAgorot = deductions.filter((d) => d.invoiceId === invoiceId).reduce((n, d) => n + d.amountAgorot, 0);
      return { invoiceId, number, totalAgorot, deductedAgorot, payAgorot: totalAgorot - deductedAgorot };
    });
    suppliers.push({
      supplierId,
      supplierName: mine[0]!.supplierName,
      supplierNameEn: mine[0]!.supplierNameEn,
      invoices: rows,
      deductions,
      payAgorot: rows.reduce((n, r) => n + r.payAgorot, 0),
      options: [
        ...myGaps.map((g): DeductionOption => {
          const key = gapKey(g.claimId);
          return { key, kind: 'gap', number: numberOf.get(g.invoiceId) ?? null, issuedOn: null, type: g.type, productName: g.productName, productNameEn: g.productNameEn, told: g.told, leftAgorot: g.leftAgorot, takenAgorot: takenOf(key), on: !out.has(key) };
        }),
        ...myCredits.map((c): DeductionOption => {
          const key = creditKey(c.creditNoteId);
          return { key, kind: 'credit', number: c.number, issuedOn: c.issuedOn, type: null, productName: null, productNameEn: null, told: true, leftAgorot: c.leftAgorot, takenAgorot: takenOf(key), on: !out.has(key) };
        }),
      ],
    });
  }
  return { suppliers, taken: planned };
}

/** What came off invoices that are already paid, from the ledger. */
async function recordedOf(db: Database, restaurantId: string, invoiceIds: readonly string[]): Promise<SupplierPayment['deductions']> {
  return rowsOf(
    await db.execute(sql`
      SELECT pd.invoice_id, pd.claim_id, pd.credit_note_id, pd.amount_agorot, COALESCE(cn.number, CASE WHEN pd.claim_id IS NOT NULL THEN i.invoice_number END) AS number
      FROM payment_deductions pd
      JOIN invoices i ON i.id = pd.invoice_id AND i.restaurant_id = pd.restaurant_id
      LEFT JOIN credit_notes cn ON cn.id = pd.credit_note_id AND cn.restaurant_id = pd.restaurant_id
      WHERE pd.restaurant_id = ${restaurantId}::uuid AND pd.invoice_id IN (${sql.join(invoiceIds.map((id) => sql`${id}::uuid`), sql`, `)})
      ORDER BY pd.created_at, pd.claim_id IS NULL, pd.id
    `),
  ).map((r) => ({
    // A gap stays a gap after its document arrived.
    kind: r.claim_id == null ? 'credit' : 'gap',
    invoiceId: String(r.invoice_id),
    creditNoteId: (r.credit_note_id as string | null) ?? null,
    claimId: (r.claim_id as string | null) ?? null,
    number: (r.number as string | null) || null,
    amountAgorot: Number(r.amount_agorot),
  }));
}

/** The payment of each supplier among these invoices. Read only. */
export async function supplierPayments(db: Database, restaurantId: string, input: { invoiceIds: readonly string[]; leaveOut?: readonly string[] }): Promise<SupplierPaymentPlan[]> {
  return (await planPayments(db, restaurantId, input)).suppliers;
}
