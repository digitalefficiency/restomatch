import 'server-only';
import { auth } from '@/auth';
import { activeMembershipOf } from '@/lib/activeRestaurant';
import type { Locale } from '@/lib/i18n/config';
import type { createServerCaller } from '@/lib/trpc/server';
import { letterView, type LetterView } from './letter-view';
import { canEditLetterhead, canEditSupplier, letterheadBlock } from './letterhead';
import { lettersFromServer, type TrackedClaim } from './letters';

/**
 * The letters still to send, worded and signed, for the credits desk (DS3-09): the same server-built
 * letters, sender block and words as the letters page. Requests with no supplier have no letter here.
 */
export async function loadLetterViews(
  caller: Awaited<ReturnType<typeof createServerCaller>>,
  tracked: TrackedClaim[],
  locale: Locale,
): Promise<{ letters: LetterView[]; restaurant: string; signer: string; promptLetterhead: boolean; canAddPhone: boolean }> {
  const [session, serverLetters, memberships, profile, letterhead] = await Promise.all([
    auth(),
    caller.recovery.letters(),
    caller.onboarding.myMemberships(),
    caller.settings.profile(),
    caller.settings.letterhead(),
  ]);
  const restaurant = activeMembershipOf(memberships, session?.user?.restaurantId)?.restaurantName ?? profile.name ?? '';
  const signer = session?.user?.name?.trim() || '';
  const from = { restaurant, signer, sender: letterheadBlock(letterhead, profile.businessId), nowIso: new Date().toISOString() };
  const role = (session?.user as { role?: string } | undefined)?.role;
  const { letters } = lettersFromServer(serverLetters, tracked);
  return {
    letters: letters.filter((l) => l.supplierId).map((l) => letterView(l, from, locale)),
    restaurant,
    signer,
    promptLetterhead: canEditLetterhead(role),
    canAddPhone: canEditSupplier(role),
  };
}
