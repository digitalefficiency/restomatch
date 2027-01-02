import { sql, type Database } from '@restomatch/db';
import { hasTable, rowsOf } from '../../lifecycle/capabilities';
import type { BankChangeSource } from '../preflightData';

/** The active account of a supplier. `enc` is the ciphertext: it never leaves the server. */
export interface SupplierAccount {
  id: string;
  supplierId: string;
  bankCode: string;
  branchCode: string;
  last4: string;
  holderName: string | null;
  enc: string;
  since: Date;
  /** It replaced another account (the first details of a supplier are not a change). */
  isChange: boolean;
  confirmedAt: Date | null;
}

/** A change the owner has not confirmed with the supplier yet: nothing is paid on it. */
export const changeWaits = (a: Pick<SupplierAccount, 'isChange' | 'confirmedAt'>): boolean => a.isChange && a.confirmedAt === null;

export async function accountsOf(db: Database, restaurantId: string, supplierIds: readonly string[], opts: { lock?: boolean } = {}): Promise<Map<string, SupplierAccount>> {
  if (supplierIds.length === 0 || !(await hasTable(db, 'supplier_bank_accounts'))) return new Map();
  const res = await db.execute(sql`
    SELECT a.id, a.supplier_id, a.bank_code, a.branch_code, a.account_last4, a.holder_name, a.account_number_enc,
           a.created_at, a.verified_at,
           EXISTS (
             SELECT 1 FROM supplier_bank_accounts o
             WHERE o.restaurant_id = a.restaurant_id AND o.supplier_id = a.supplier_id AND o.id <> a.id
           ) AS is_change
    FROM supplier_bank_accounts a
    WHERE a.restaurant_id = ${restaurantId}::uuid AND a.active
      AND a.supplier_id IN (${sql.join(supplierIds.map((id) => sql`${id}::uuid`), sql`, `)})
    ${opts.lock ? sql`FOR UPDATE OF a` : sql``}
  `);
  return new Map(
    rowsOf(res).map((r) => [
      String(r.supplier_id),
      {
        id: String(r.id),
        supplierId: String(r.supplier_id),
        bankCode: String(r.bank_code),
        branchCode: String(r.branch_code),
        last4: String(r.account_last4),
        holderName: r.holder_name == null ? null : String(r.holder_name),
        enc: String(r.account_number_enc),
        since: new Date(String(r.created_at)),
        isChange: r.is_change === true,
        confirmedAt: r.verified_at == null ? null : new Date(String(r.verified_at)),
      },
    ]),
  );
}

/**
 * The changes of bank details that the pre-flight reads, for every caller of it (the pay run's own
 * warning and `markPaid`). The id of a change is the account it brought in. `standing`: it stops the
 * payments until the owner confirms it, however long ago it was and whatever was marked since.
 */
export const accountChanges: BankChangeSource = {
  async read(db, restaurantId, supplierIds) {
    const changed = [...(await accountsOf(db, restaurantId, supplierIds)).values()].filter((a) => a.isChange);
    return {
      changes: changed.map((a) => ({ id: a.id, supplierId: a.supplierId, changedAt: a.since.toISOString(), accountLast4: a.last4, standing: true })),
      confirmedChangeIds: new Set(changed.filter((a) => a.confirmedAt).map((a) => a.id)),
    };
  },
};
