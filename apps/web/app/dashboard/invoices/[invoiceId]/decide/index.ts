import dynamic from 'next/dynamic';

/**
 * INV-05 · deciding a gap on the invoice screen: what `gap-actions.tsx` (INV-01, WORKPLAN S7) mounts, with the desk's
 * own decision (INV-04, S9) inside. The seam is one import and one branch:
 * `if (takesGap({ gap, decided, slot, features })) return <DecideGap … />` with the five props unchanged.
 *
 * `takesGap` says which mounts are this package's; it reads the switch-off key, so with the key off nothing below it
 * runs and the screen is INV-01's. `DecideGap` is a chunk of its own: the decision brings the desk's views and the tRPC
 * client, which neither a screen with the key off nor INV-01's own unit tests load. It has no `loading` on purpose: with
 * the key on the place of the message is in the screen's first render, so the chunk comes with the page, behind the
 * page's own `loading.tsx`, and no part of a drawn screen ever waits for it.
 */
export { takesGap } from './takes';

export const DecideGap = dynamic(() => import('./decide-gap').then((m) => m.DecideGap));
