'use client';

import { useCallback } from 'react';
import { useSearchParams } from 'next/navigation';

/** The open row in the address. The period and the filters keep it; another grouping has no such row, so nothing opens. */
export const ROW_PARAM = 'row';
/** In `history.state`: this entry was added by opening the panel, so closing takes it back. */
const MARK = 'leakRow';

let goingBack = false;

function write(key: string | null, how: 'push' | 'replace') {
  const url = new URL(window.location.href);
  if (key === null) url.searchParams.delete(ROW_PARAM);
  else url.searchParams.set(ROW_PARAM, key);
  const own = how === 'push' || (key !== null && window.history.state?.[MARK] === true);
  // The router keeps its own part of the state beside ours, and `useSearchParams` follows the address.
  window.history[how === 'push' ? 'pushState' : 'replaceState'](own ? { [MARK]: true } : null, '', url);
}

/** The panel is a step of the history: Back closes it, and another way of closing takes the step back. */
export function useRowStep(): { open: string | null; show: (key: string) => void; close: () => void } {
  const open = useSearchParams().get(ROW_PARAM);
  const show = useCallback((key: string) => {
    const now = new URL(window.location.href).searchParams.get(ROW_PARAM);
    if (now !== key) write(key, now === null ? 'push' : 'replace');
  }, []);
  const close = useCallback(() => {
    if (window.history.state?.[MARK] !== true) return write(null, 'replace');
    // Two presses in one moment (Esc and "סגירה") are one Back, or the second would leave the screen.
    if (goingBack) return;
    goingBack = true;
    const end = () => {
      goingBack = false;
      window.clearTimeout(timer);
      window.removeEventListener('popstate', end);
    };
    const timer = window.setTimeout(end, 500);
    window.addEventListener('popstate', end);
    window.history.back();
  }, []);
  return { open, show, close };
}
