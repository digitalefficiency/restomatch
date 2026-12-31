import type { QueueRow } from '@/lib/invoices/types';
import type { GapActionsProps } from '../gap-actions';

/** The switch-off key (`packages/api/src/lib/features.ts`), on by default: without it the screen is INV-01's. */
export const DECIDE_ON_INVOICE = 'decideOnInvoice';

/**
 * The one kind of gap with nothing to decide: an arrival with no order, which the desk links to one. INV-01's button to
 * the desk stays for it. (Pinned to the desk's own kinds by takes.test.ts: this file is in the first load of the screen
 * and of INV-01's unit tests, so it imports nothing of the decision; see ./index.ts.)
 */
const NOTHING_TO_DECIDE: QueueRow['type'] = 'UNORDERED_ARRIVAL';

/**
 * A gap the viewer decides on this screen: the server lets them act on it (`canAct` of the queue row), no page of its
 * invoice waits in the inbox (pull request 190: INV-01's link to the page stays, S7), and its kind has a decision.
 */
export function decidesHere(gap: Pick<QueueRow, 'canAct' | 'pageQuestion' | 'type'>): boolean {
  return gap.canAct === true && gap.pageQuestion !== true && gap.type !== NOTHING_TO_DECIDE;
}

/**
 * Which mounts of `gap-actions.tsx` this package draws (WORKPLAN S7): with the key on, the place of the message, every
 * place of a gap the viewer decides here, and the card of a decided gap (the button to the next one). Everything else
 * stays INV-01's: the sentence of a role that may not decide, the link to an open page, "לפרטי הפער" of a decided gap,
 * and a screen whose queue could not be read (neither a row nor a decision).
 */
export function takesGap({ gap, decided, slot, features }: Pick<GapActionsProps, 'gap' | 'decided' | 'slot' | 'features'>): boolean {
  if (!features.includes(DECIDE_ON_INVOICE)) return false;
  if (slot === 'message') return true;
  if (gap) return decidesHere(gap);
  return slot === 'card' && decided !== null;
}
