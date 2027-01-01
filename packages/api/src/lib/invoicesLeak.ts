import { computeInvoicesLeak } from '@restomatch/charts';
import type { Database } from '@restomatch/db';
import { unique } from './batch';
import { oncePerTx } from './perTx';

/** `computeInvoicesLeak`, read once per request for the same invoices (`perTx.ts`). Do not change the answer. */
export function invoicesLeakOf(db: Database, restaurantId: string, invoiceIds: readonly string[]): ReturnType<typeof computeInvoicesLeak> {
  const ids = unique(invoiceIds);
  return oncePerTx(db, `invoicesLeak ${restaurantId} ${[...ids].sort().join()}`, () => computeInvoicesLeak(db, restaurantId, ids));
}
