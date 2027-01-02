import { and, discrepancies, eq, inArray, recoveryClaims, type Database } from '@restomatch/db';
import { oneBasisOf, type OneBasis } from './money';

/** The VAT basis of a set of credit requests, from their gaps' types. */
export async function claimsBasis(db: Database, restaurantId: string, claimIds: readonly string[]): Promise<OneBasis> {
  if (claimIds.length === 0) return 'excl';
  const rows = await db
    .selectDistinct({ type: discrepancies.type })
    .from(recoveryClaims)
    .innerJoin(discrepancies, and(eq(discrepancies.id, recoveryClaims.discrepancyId), eq(discrepancies.restaurantId, restaurantId)))
    .where(and(eq(recoveryClaims.restaurantId, restaurantId), inArray(recoveryClaims.id, [...claimIds])));
  return oneBasisOf(rows.map((r) => r.type));
}
