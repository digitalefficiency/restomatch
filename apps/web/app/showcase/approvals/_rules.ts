import { DEFAULT_APPROVAL_THRESHOLDS } from '@restomatch/api';
import type { WhoDecidesData } from '../../dashboard/approvals/who-decides';
import { whoDecidesData } from '../../dashboard/approvals/who-decides-data';

/**
 * The matching engine's default for a price rise that blocks payment (`DEFAULT_TOLERANCES.blockPricePercent`,
 * packages/matching, which this app does not import). `__tests__/approvals.test.ts` fails when the two part.
 */
export const DEFAULT_BLOCK_PRICE_PERCENT = 0.1;

/**
 * "מי מחליט על מה" of a restaurant that changed nothing: the product's own card data, asked of the approval engine
 * with its default thresholds. No rule, role or amount is written in the demo. Server only, like `who-decides-data.ts`
 * (it reads the engine): the page hands the browser finished words.
 */
export function demoWhoDecides(): WhoDecidesData {
  const knob = <K extends string>(o: Record<K, number>) =>
    Object.fromEntries(Object.entries(o).map(([k, value]) => [k, { value, isDefault: true }])) as Record<
      K,
      { value: number; isDefault: boolean }
    >;
  // whoDecidesData reads only these two groups of `settings.effective`.
  const effective = {
    approvalThresholds: knob(DEFAULT_APPROVAL_THRESHOLDS),
    tolerances: knob({ blockPricePercent: DEFAULT_BLOCK_PRICE_PERCENT }),
  } as unknown as Parameters<typeof whoDecidesData>[0];
  return whoDecidesData(effective, true);
}
