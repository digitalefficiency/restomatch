import type { UserRole } from '@restomatch/db';

/** The receiving pages' own address: the board, and for a receiver "קבלות". */
export const RECEIVING_PATH = '/dashboard/receiving';

/**
 * Where this role's deliveries wait to be received (UNSLOP-08). A receiver's are on their home,
 * "היום": /dashboard/receiving shows them only what was already received ("קבלות"). Everyone else
 * keeps the one board on /dashboard/receiving. Every link that says "to the deliveries" asks here,
 * so none of them drops a receiver on a list of closed receipts. Edge-safe: pure data.
 */
export function deliveriesHref(role: UserRole | null | undefined): string {
  return role === 'receiver' ? '/dashboard' : RECEIVING_PATH;
}
