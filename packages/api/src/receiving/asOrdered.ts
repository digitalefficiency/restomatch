import { resolveTolerances } from '@restomatch/matching';

/**
 * Did a line come as it was ordered? ONE rule with the matching engine (evaluateQty) and with the dock
 * (qtyEntry.outsideTolerance): a quantity inside the restaurant's tolerance is the quantity. Goods that are
 * weighed never come to the gram, so 9.86 kg of 10 is the order, and not an item that is still missing.
 */
export interface QtyTolerance {
  qtyPercent: number;
  qtyAbsolute: number;
}

/** The restaurant's own tolerance (`restaurants.settings.tolerances`), with the engine's defaults under it. */
export function qtyToleranceOf(settings: unknown): QtyTolerance {
  const own = (settings as { tolerances?: Parameters<typeof resolveTolerances>[0] } | null | undefined)?.tolerances;
  const { qtyPercent, qtyAbsolute } = resolveTolerances(own);
  return { qtyPercent, qtyAbsolute };
}

/** Is part of `ordered` still missing when `arrived` came (or was billed)? */
export function cameShort(ordered: number, arrived: number, tol: QtyTolerance): boolean {
  const missing = ordered - arrived;
  return missing > 0 && !(missing <= Math.max(tol.qtyAbsolute, ordered * tol.qtyPercent) && missing / ordered <= tol.qtyPercent);
}
