'use client';

import { useState } from 'react';
import { flushSync } from 'react-dom';
import { useSearchParams } from 'next/navigation';

/** A phone starts with this many rows: about two screens of cards. */
export const FIRST_ROWS = 10;
/** Up to here a list stays whole: a button for two more rows spares nobody a scroll. */
const SHORT_ENOUGH = 15;
/** "The rest is open", in the address: Back from a row finds the list, and the place in it, as they were left. */
const KEY = 'more';

/** On a phone's screen. Not on paper: a sheet is as narrow as a phone, and it has every row. */
export const NOT_ON_A_PHONE = '[@media_screen]:max-md:hidden';
export const ONLY_ON_A_PHONE = 'md:hidden print:hidden';

/**
 * A long list on a phone: its first rows, and under them "טעינת עוד" (`LoadMore`) for the rest. Never for a list of
 * money, where every row stays in sight.
 *
 * All the rows are in the page, and CSS alone keeps the later ones from a phone's screen. So a desk has the whole list,
 * and nothing jumps once the page wakes up.
 */
export function useFirstRows(count: number) {
  const asked = useSearchParams()?.get(KEY) === '1';
  const [pressed, setPressed] = useState(false);
  const short = count > SHORT_ENOUGH && !asked && !pressed;

  return {
    /** A phone does not show all the rows yet. */
    short,
    /** For the row at `i`. `inUse`: someone is writing in it, so it stays wherever it stands. */
    row: (i: number, inUse = false) => ({
      'data-first-more': i === FIRST_ROWS ? '' : undefined,
      className: short && i >= FIRST_ROWS && !inUse ? NOT_ON_A_PHONE : undefined,
    }),
    showAll: () => {
      flushSync(() => setPressed(true));
      const url = new URL(window.location.href);
      url.searchParams.set(KEY, '1');
      // `null`: Next.js keeps its own entry, and `useSearchParams` follows (as in `updateTableUrl`).
      window.history.replaceState(null, '', url);
      // The button is gone: whoever works with keys goes on from the first row it opened.
      document.querySelector<HTMLElement>('[data-first-more] :is(a, button, input)')?.focus({ preventScroll: true });
    },
  };
}

export type FirstRows = ReturnType<typeof useFirstRows>;
