/**
 * INV-05 · how the desk's decision sits on the invoice screen. The buttons are the export's, markup untouched, in two
 * of its layouts ('card' and 'dock'); what a card, a phone's dock and a dialog's foot need on top is written here, from
 * the outside, by the export's own test ids. Whole strings: Tailwind reads the source.
 */

/** A card's row: the pair, then at most one more thing (the pass-on, or the owner's note), wrapping. */
export const CARD_ROW = 'flex flex-wrap items-center gap-2.5 max-sm:gap-2';

/**
 * One filled button per viewport: at a desk the claim is filled on the current gap's card only (the card says so with
 * `data-current`), as INV-01's button to the desk was; on a phone the dock's is the filled one.
 */
export const CARD_FILL =
  'lg:group-data-[current=true]/card:[&_[data-testid=decide-approve]]:border-transparent lg:group-data-[current=true]/card:[&_[data-testid=decide-approve]]:bg-primary-bold lg:group-data-[current=true]/card:[&_[data-testid=decide-approve]]:text-on-bold lg:group-data-[current=true]/card:[&_[data-testid=decide-approve]:hover]:bg-primary-bold-hover';

/**
 * The current gap's pair is in the dock on a phone, and what is said beside the claim with it, so its card leaves them
 * out: only while a dock is on the page. When there is none (the reading correction is open, the desk's note of a
 * refusal stands) the card keeps its pair.
 */
export const CARD_LEAVES_PAIR_TO_DOCK =
  '[:root:has([data-testid=gap-dock])_&]:max-lg:group-data-[current=true]/card:[&_:is([data-testid=decide-pair],[data-testid=claim-notes])]:hidden';

/** 44 px targets in every window under 1024 px (a tablet too), where the export's card layout stops at a phone. */
export const CARD_TOUCH = 'max-lg:[&_[data-testid=decide-escalate]]:min-h-11 max-lg:[&_[role=alert]_button]:min-h-11';

/** The dock: the two buttons side by side, so the dock and the message above it leave the page in sight; one under the
 *  other when the amount does not let them, and the label in two lines when large text does not. */
export const DOCK =
  '[&_[data-testid=decide-pair]]:flex-row [&_[data-testid=decide-pair]]:flex-wrap [&_[data-testid=decide-pair]>button]:min-h-12 [&_[data-testid=decide-pair]>button]:w-auto [&_[data-testid=decide-pair]>button]:flex-auto [&_[data-testid=decide-pair]>button]:max-w-full [&_[data-testid=decide-pair]>button]:flex-wrap [&_[data-testid=decide-pair]>button]:px-2';

/** The foot of the whole-screen dialog: a row at its end at a desk, the same two side by side on a phone. */
export const DIALOG =
  'max-sm:w-full max-sm:[&_[data-testid=decide-pair]]:flex-row max-sm:[&_[data-testid=decide-pair]>button]:w-auto max-sm:[&_[data-testid=decide-pair]>button]:flex-auto max-sm:[&_[data-testid=decide-pair]>button]:max-w-full max-sm:[&_[data-testid=decide-pair]>button]:flex-wrap max-sm:[&_[data-testid=decide-pair]>button]:px-2';

/** The message's words are never cut: the amount carries its VAT basis at their end. */
const MESSAGE = '[&_[data-testid=approvals-undo]]:shadow-e2 [&_[data-testid=approvals-undo]_p]:line-clamp-none';

/** The message on the page: above the dock on a phone; at a desk at the foot of the data pane, in sight while the pane
 *  scrolls. */
export const MESSAGE_ON_PAGE = `max-lg:px-4 max-lg:pb-2 lg:sticky lg:bottom-2 lg:z-action-bar lg:max-w-md ${MESSAGE}`;

/** The message in the whole-screen dialog, above its foot and on the foot's own line. */
export const MESSAGE_IN_DIALOG = `shrink-0 px-4 pb-2 lg:px-[max(1rem,calc((100%-920px)/2))] lg:[&_[data-testid=approvals-undo]]:max-w-md ${MESSAGE}`;

/** The pinned amount's button stands inside the band at the top that a focus is scrolled clear of, so the browser would
 *  take it for hidden and move the pane by half its height. Its margins say it stands under the band: nothing moves. */
export const PINNED = '-scroll-mt-14 scroll-mb-14';

/** The button to the next gap: 44 px, and the phone's full-width button. */
export const NEXT_GAP = 'max-sm:min-h-12 max-sm:w-full';

/** Its place while the queue is read. */
export const NEXT_GAP_PLACE = 'h-11 max-sm:h-12';
