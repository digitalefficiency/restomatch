import { createElement } from 'react';
import type { GapActionsProps } from '../gap-actions';

/**
 * INV-05 · deciding a gap on the invoice screen: what `gap-actions.tsx` (INV-01, WORKPLAN S7) mounts, with the desk's
 * own decision (INV-04, S9) inside. The seam is one import and one branch:
 * `if (takesGap({ gap, decided, slot, features })) return <DecideGap … />` with the five props unchanged.
 *
 * `takesGap` says which mounts are this package's; it reads the switch-off key, so with the key off nothing below it
 * runs and the screen is INV-01's.
 */
export { takesGap } from './takes';

/**
 * The decision is part of the page's own script and first runs when one of its mounts is drawn; a plain import would
 * run the desk's views and the tRPC client in INV-01's unit tests too. Never `next/dynamic` or `React.lazy`: a lazy
 * component waits at its first draw even when its file is here, so on a full load React threw away the invoice the
 * server had drawn, with its scroll and its focus, showed the skeleton and drew it again. A file of its own could also
 * fail to come, and would take the whole invoice with it.
 */
export function DecideGap(mount: GapActionsProps) {
  // eslint-disable-next-line @typescript-eslint/no-require-imports -- here now, without a wait (above)
  const decision = require('./decide-gap') as typeof import('./decide-gap');
  return createElement(decision.DecideGap, mount);
}
