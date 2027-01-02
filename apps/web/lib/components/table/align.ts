import type { CellState } from './types';

/**
 * What a table drawn on the server needs too (`PlainTable`), so it stands apart from the cells that read the locale.
 *
 * Numbers align **physically right in both locales** (RUBRIC R-1, B4): `text-right` is the physical side in Tailwind 3,
 * so a logical-property sweep must never turn it into `text-end`, which is the left in Hebrew.
 */
export const NUM_ALIGN = 'text-right tabular-nums lining-nums';

/** The header label of a money column: "סכום (₪)". */
export function moneyHeader(header: string): string {
  return header.includes('₪') ? header : `${header} (₪)`;
}

export function isCellState(v: unknown): v is CellState {
  return v === 'na' || v === 'pending' || v === 'unavailable';
}
