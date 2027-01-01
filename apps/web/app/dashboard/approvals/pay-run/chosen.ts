/** How many of the chosen rows a marking leaves as they are, by what keeps them. */
export interface LeftOut {
  owner: number;
  noAmount: number;
}

/**
 * Every payable row may be chosen (the export takes them all); "סמנו כשולמו…" takes those this viewer
 * may mark. The rest stays: for the owner, or because there is no amount to record.
 */
export function splitChosen<T extends { canMark: boolean; noAmount: boolean }>(chosen: readonly T[]): { items: T[]; left: LeftOut } {
  const noAmount = chosen.filter((r) => r.noAmount).length;
  const items = chosen.filter((r) => r.canMark && !r.noAmount);
  return { items, left: { owner: chosen.length - items.length - noAmount, noAmount } };
}
