/**
 * INV-01 · the divider between the data and the document (SPEC §4.1, §4.4). Pure.
 *
 * The value is the document's share of the frame's width, in percent. It runs from 34 % to 62 % and
 * stops earlier where the data pane would go under 448 px: that stop is exact (the data pane keeps its
 * floor to the pixel), and the default and the reset are 58 %, or that stop when the floor is reached
 * first. Beside the 64 px rail at a 1024 px window the frame is 896 px and the document stops at 428 px
 * (just under 48 %); at 1280 with the 248 px panel the frame is 968 px and it stops at 500 px (just
 * under 52 %); at 1280 with the rail, and at 1440, 58 % is reached. The arrows move it in whole percents.
 * `aria-valuenow` and `aria-valuetext` say the share to a tenth of a percent.
 */
export const DOC_MIN = 34;
export const DOC_MAX = 62;
export const DOC_DEFAULT = 58;
/** The data pane never goes under this width (SPEC §4.1). */
export const DATA_FLOOR_PX = 448;
/** The divider's own column. */
export const GUTTER_PX = 20;
/** ← and → move the divider this much (SPEC §4.4). */
export const ARROW_STEP = 2;

export type Dir = 'rtl' | 'ltr';

/**
 * The widest share the 448 px floor allows on a frame `framePx` wide, between 34 and 62: exact, to a
 * ten-thousandth of a percent rounded down, so the data pane is never a fraction under its floor.
 */
export function docStop(framePx: number): number {
  if (!Number.isFinite(framePx) || framePx <= 0) return DOC_MIN;
  const exact = ((framePx - DATA_FLOOR_PX - GUTTER_PX) / framePx) * 100;
  const byFloor = Math.floor(exact * 10_000) / 10_000;
  return Math.max(DOC_MIN, Math.min(DOC_MAX, byFloor));
}

/** A share kept inside 34 … the stop: a whole percent, or the stop itself. */
export function clampDoc(value: number, stop: number): number {
  const v = Number.isFinite(value) ? Math.round(value) : DOC_DEFAULT;
  return Math.max(DOC_MIN, Math.min(Math.max(DOC_MIN, stop), v));
}

/** Where the divider rests and where Enter and a double press put it back. */
export function defaultDoc(stop: number): number {
  return clampDoc(DOC_DEFAULT, stop);
}

/**
 * The divider's keys (SPEC §4.4). The arrows move it in the arrow's direction: the document sits at
 * the end edge, so in Hebrew (the document on the left) ← narrows the document and → widens it; in a
 * left-to-right language the other way round. Home and End go to the stops, Enter to the default.
 * Returns the new share, or null for a key the divider does not take.
 */
export function dividerKey(value: number, key: string, dir: Dir, stop: number): number | null {
  switch (key) {
    case 'ArrowLeft':
      return clampDoc(value + (dir === 'rtl' ? -ARROW_STEP : ARROW_STEP), stop);
    case 'ArrowRight':
      return clampDoc(value + (dir === 'rtl' ? ARROW_STEP : -ARROW_STEP), stop);
    case 'Home':
      return DOC_MIN;
    case 'End':
      return clampDoc(stop, stop);
    case 'Enter':
      return defaultDoc(stop);
    default:
      return null;
  }
}

/**
 * The share under the pointer while the divider is dragged: the divider's middle follows the
 * pointer. `rect` is the frame's box; the document is at its end edge.
 */
export function docFromPointer(clientX: number, rect: { left: number; right: number; width: number }, dir: Dir): number {
  if (!(rect.width > 0)) return DOC_DEFAULT;
  const docPx = dir === 'rtl' ? clientX - rect.left - GUTTER_PX / 2 : rect.right - clientX - GUTTER_PX / 2;
  return (docPx / rect.width) * 100;
}

/** The share to a tenth of a percent, as `aria-valuenow` reports it (47.767… → 47.8). */
export function docValueNow(value: number): number {
  return Math.round(value * 10) / 10;
}

/** "58%", "47.8%": what a screen reader hears (`aria-valuetext`). */
export function docValueText(value: number): string {
  return `${docValueNow(value)}%`;
}

// ── The place a person chose, for the browser tab only ─────────────────────────────────────
// A module value survives a move with [ and ] (a client navigation keeps the module) and is gone
// on a reload. There is no stored key, so nothing is written to the device (SPEC §4.4, §8 point 15).
let chosen: number | null = null;

/** The share the person last chose in this tab, or null when they never moved the divider. */
export function chosenDoc(): number | null {
  return chosen;
}

export function chooseDoc(value: number | null): void {
  chosen = value == null || !Number.isFinite(value) ? null : Math.round(value);
}

/** The share to draw on a frame with this stop: the person's choice, clamped, else the default. */
export function shownDoc(stop: number): number {
  return chosen == null ? defaultDoc(stop) : clampDoc(chosen, stop);
}
