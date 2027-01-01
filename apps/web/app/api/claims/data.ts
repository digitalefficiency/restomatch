import 'server-only';
import { claimPortal } from '@restomatch/api';
import { withRestaurant } from '@restomatch/db';
import { authDb } from '@/lib/authDb';
import { db } from '@/lib/db';

/**
 * H-06ʰ data access for the supplier's reply link. The token → link check is
 * pure crypto plus ONE read of the restaurant's flag on the RLS-bypassing auth
 * connection (there is no tenant yet); the letter read and the answer write run
 * as the RLS app role inside the link's tenant transaction.
 */
async function resolve(token: string) {
  const r = await claimPortal.resolveClaimLink(authDb, token);
  if (r.ok) return r;
  // "Expired" is said only for a letter that is out; never sent or taken back is "not found", like a forged link.
  const link = r.link;
  const gone = link ? !(await withRestaurant(db, link.restaurantId, (tx) => claimPortal.letterIsOut(tx, link))) : false;
  return { ok: false, error: gone ? 'NOT_FOUND' : r.error } as const;
}

export async function claimLetterView(token: string) {
  const r = await resolve(token);
  if (!r.ok) return r;
  const view = await withRestaurant(db, r.link.restaurantId, (tx) => claimPortal.loadClaimLetter(tx, r.link));
  return view ? ({ ok: true, view } as const) : ({ ok: false, error: 'NOT_FOUND' } as const);
}

export async function claimLetterSubmit(token: string, input: claimPortal.ClaimAnswerInput) {
  const r = await resolve(token);
  if (!r.ok) return r;
  return withRestaurant(db, r.link.restaurantId, (tx) => claimPortal.submitClaimAnswer(tx, r.link, input));
}
