import { updateTableUrl } from '@/lib/components/table';

/**
 * INV-02 · on a phone the sheet over the list is a step of its own in the browser's history: Back closes it and stays on
 * the list. However else it is closed, the step is taken back with it, or the next Back would change nothing on screen.
 */

/** In the state of the step itself, beside the router's own: it outlives a reload, and the way to the invoice and back. */
const MARK = 'invoiceSheet';
const isMarked = () => window.history.state?.[MARK] === true;
const mark = () => window.history.replaceState({ ...window.history.state, [MARK]: true }, '');

/**
 * The address on screen when it is a sheet's own step, read the moment Back leads there: after a screen that read the
 * server again the router holds no list, asks for it, and writes the state of the step anew with nothing but its own.
 * (When the tab was loaded anew on the invoice, it does so before this file is there. Such a sheet closes like one whose
 * address was opened, and one Back after it changes nothing.)
 */
let ownStep: string | null = null;
const look = () => {
  ownStep = isMarked() ? window.location.href : null;
};
if (typeof window !== 'undefined') {
  look(); // the tab was loaded anew with the sheet open
  window.addEventListener('popstate', look);
}
const isOwnStep = () => ownStep === window.location.href;

/** Opens the summary of `sel`. `page` is the one in the address: with it, `updateTableUrl` adds a step and does not write over the last one. */
export function openInOwnStep(sel: string, page: number): void {
  const before = window.location.href;
  updateTableUrl({ sel, page });
  if (window.location.href === before) return;
  mark();
  look();
}

/** While the sheet is open: the mark is put back where the router dropped it. */
export function keepOwnStep(): void {
  if (isOwnStep() && !isMarked()) mark();
}

/** A browser answers Back within a few milliseconds. By then it has not: the sheet closes without it. */
const BACK_LIMIT_MS = 500;
/** Back is on its way. Asked for once more (a press on "סגירה" and Escape in one moment), it would leave the list. */
let goingBack = false;

/** Closes the sheet by taking its step back. False when it has none: the address of an open summary was opened. */
export function leaveOwnStep(): boolean {
  if (!isOwnStep()) return false;
  if (goingBack) return true;
  goingBack = true;
  const end = () => {
    goingBack = false;
    window.clearTimeout(timer);
    window.removeEventListener('popstate', end);
  };
  const timer = window.setTimeout(() => {
    end();
    if (isOwnStep()) updateTableUrl({ sel: null });
  }, BACK_LIMIT_MS);
  window.addEventListener('popstate', end);
  window.history.back();
  return true;
}
