'use client';

import { useLayoutEffect, useRef, useState, useSyncExternalStore, type RefObject } from 'react';
import { flushSync } from 'react-dom';

const PHONE = '(max-width: 767px)';
let printing = false;

/**
 * A table, or cards on a phone. The server does not know the screen's width, so until the page wakes up it is `both`: the
 * first HTML holds the two forms and CSS shows the right one. A phone never sees a cut table that then turns into cards.
 * Paper gets the table from a phone too.
 */
export function useTableForm(): 'both' | 'table' | 'cards' {
  return useSyncExternalStore(
    watchForm,
    () => (!printing && window.matchMedia(PHONE).matches ? 'cards' : 'table'),
    () => 'both',
  );
}

function watchForm(changed: () => void) {
  const phone = window.matchMedia(PHONE);
  // Drawn at once: right after `beforeprint` the browser counts the sheets. Counted for cards, which are higher than
  // rows, the last ones came out empty.
  const print = (e: Event) => {
    printing = e.type === 'beforeprint';
    flushSync(changed);
  };
  phone.addEventListener('change', changed);
  window.addEventListener('beforeprint', print);
  window.addEventListener('afterprint', print);
  return () => {
    phone.removeEventListener('change', changed);
    window.removeEventListener('beforeprint', print);
    window.removeEventListener('afterprint', print);
  };
}

const FOLDS = ['open', 'folded', 'tight'] as const;
/**
 * `open`: every column has its place. `folded`: the columns marked `fold` stand under the row's name. `tight`: and the
 * headers of the numbers may take two lines. `guess`: nothing is measured yet, so CSS answers by the width of the screen.
 */
export type Fold = 'guess' | (typeof FOLDS)[number];

/**
 * Is the table wider than its box? Measured, and not read from the width of the screen, so the answer also holds in
 * English, in every density, for long sums and when columns were switched off. `layout` changes when the columns
 * themselves do: then everything is measured from the start, and again once the page's own font has replaced the one it
 * first stood in. Other rows can only fold the table, never open it again, so it does not change its form back and forth
 * between filters.
 */
export function useFold(box: RefObject<HTMLElement | null>, foldable: boolean, layout: string, rows: unknown): Fold {
  const [fold, setFold] = useState<Fold>(foldable ? 'guess' : 'open');
  /** The width that each form asked for when it did not fit. */
  const need = useRef<Partial<Record<Fold, number>>>({});
  const [fonts, setFonts] = useState(0);

  useLayoutEffect(() => {
    if (!foldable || !document.fonts) return;
    const arrived = () => setFonts((n) => n + 1);
    document.fonts.addEventListener('loadingdone', arrived);
    return () => document.fonts.removeEventListener('loadingdone', arrived);
  }, [foldable]);

  // Both effects run before anything is painted: the first lays every column out, the second looks whether they fit.
  useLayoutEffect(() => {
    need.current = {};
    setFold('open');
  }, [foldable, layout, fonts]);

  useLayoutEffect(() => {
    const el = box.current;
    if (!foldable || fold === 'guess' || !el) return;
    const table = el.querySelector('table');
    const look = () => {
      const now = FOLDS.indexOf(fold);
      const wider = FOLDS.slice(0, now).find((f) => el.clientWidth >= (need.current[f] ?? 0));
      if (wider) return setFold(wider);
      const width = table?.offsetWidth ?? 0;
      const next = FOLDS[now + 1];
      if (width <= el.clientWidth || !next) return;
      need.current[fold] = width;
      setFold(next);
    };
    look();
    const watch = new ResizeObserver(look);
    watch.observe(el);
    if (table) watch.observe(table);
    return () => watch.disconnect();
  }, [box, foldable, fold, layout, fonts, rows]);

  return fold;
}
