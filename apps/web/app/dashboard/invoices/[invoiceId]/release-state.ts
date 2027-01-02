import type { ConsolidatedReleaseView } from '@restomatch/api';
import type { WaiveReason } from '../../approvals/vocab';

/**
 * What the release block of a consolidated invoice shows, from the server's view alone:
 * - `released`: a release stands;
 * - `press`: the viewer releases it in one press, everything fits;
 * - `ask`: the viewer pays it as billed, with a reason;
 * - `others`: it waits, and the viewer reads who releases it;
 * - null: nothing to release (paid, or something else must be answered first).
 */
export type ReleaseState = 'released' | 'press' | 'ask' | 'others';

export function releaseState(view: ConsolidatedReleaseView): ReleaseState | null {
  if (view.release?.upToDate) return 'released';
  if (!view.waiting) return null;
  if (!view.canRelease) return 'others';
  return view.fits ? 'press' : 'ask';
}

/** Why a month is paid with a gap or a missing note: the desk's own reasons that can be about a whole invoice. */
export const RELEASE_REASONS = ['price_agreed', 'received_actual', 'credited_elsewhere', 'negligible', 'other'] as const satisfies readonly WaiveReason[];
