/**
 * The purchases chart starts at the first month that has purchases (UNSLOP-06, item 14). A quiet
 * month after that one stays, as 0 ₪. No purchases in the whole period → an empty list. Pure; unit-tested.
 */
export function fromFirstPurchase<M extends { agorot: number }>(months: readonly M[]): M[] {
  const first = months.findIndex((m) => m.agorot !== 0);
  return first === -1 ? [] : months.slice(first);
}
