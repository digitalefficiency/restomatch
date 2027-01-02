/**
 * UI-13 · the way from the top of an approvals screen to the gap's name, on a phone. The decision bar is fixed there and
 * says "בקשת זיכוי · ₪38.70" from the first look, so the name, the item and the quantities must stand above it.
 *
 * In a short window (360 × 640, or a taller phone under its browser's own bars) every space on that way is smaller, so
 * the name and the item stand above the bar there too, also with the pass-on button in it. Nothing is hidden and every
 * target keeps its 44 px.
 */

/** The title and its button on one row (`SectionHeader` stacks them under 640 px); stacked when they do not fit. */
export const TITLE_ROW =
  'max-sm:flex-row max-sm:flex-wrap max-sm:items-center max-sm:justify-between max-sm:[@media(max-height:700px)]:mb-3';
/** The page under the shell's head. */
export const PAGE_TOP = 'max-sm:[@media(max-height:700px)]:-mt-3';
/** The "סינון ותצוגה" chip. */
export const CHIP = 'max-sm:[@media(max-height:700px)]:mb-2 max-sm:[@media(max-height:700px)]:h-11';
/** The head's lines ("2 פערים אצלכם, …"). */
export const HEAD_LINES = 'max-sm:[@media(max-height:700px)]:pb-1';
/** The gap's name under its place and arrows. */
export const NAME = 'max-sm:[@media(max-height:700px)]:mt-1';
/** The bar: the pass-on button and the line of what comes next share a row, and give back what the item's line took. */
export const BAR_FOOT =
  'max-sm:[@media(max-height:700px)]:[&>button]:w-auto max-sm:[@media(max-height:700px)]:[&>button]:flex-auto max-sm:[@media(max-height:700px)]:[&>button~p]:w-auto max-sm:[@media(max-height:700px)]:[&>button~p]:flex-auto';
