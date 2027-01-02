'use client';

import { useCallback, useEffect, useLayoutEffect, useRef, type RefObject } from 'react';

/** How a row marks its current item: a link, a tab over a panel, a view over a table. */
const CURRENT = '[aria-current="page"],[aria-selected="true"],[aria-pressed="true"]';

/** Room beside the current tab, in px: the gap and the first letters of the next one, so the row is seen to go on. */
const PEEK = 44;

/** The part of `root` around the tab that scrolls sideways, when something in it is out of sight. */
function scrollerOf(tab: HTMLElement, root: HTMLElement): HTMLElement | null {
  for (let el = tab.parentElement; el; el = el.parentElement) {
    if (el.scrollWidth > el.clientWidth + 1 && /auto|scroll/.test(getComputedStyle(el).overflowX)) return el;
    if (el === root) break;
  }
  return null;
}

/** Moves the row, no further than it has to, until the whole tab is seen with room beside it. */
function show(tab: HTMLElement, row: HTMLElement): void {
  const t = tab.getBoundingClientRect();
  const r = row.getBoundingClientRect();
  const peek = Math.max(0, Math.min(PEEK, (r.width - t.width) / 2));
  const to = row.scrollLeft + (Math.min(0, t.left - r.left - peek) || Math.max(0, t.right - r.right + peek));
  // Chromium would take a Hebrew row of an uneven width 1 px past its start.
  row.scrollLeft = getComputedStyle(row).direction === 'rtl' ? Math.min(0, to) : to;
}

function isCut(tab: HTMLElement, row: HTMLElement): boolean {
  const t = tab.getBoundingClientRect();
  const r = row.getBoundingClientRect();
  return t.left < r.left - 1 || t.right > r.right + 1;
}

/**
 * A row of tabs opens with its current tab seen whole, however narrow the screen. Only the row moves, never the page
 * (as `scrollIntoView` would), no further than it has to, and at once: there is no motion to reduce. Distances on the
 * screen are added to `scrollLeft`, which is right in both directions (in Hebrew a row scrolls below zero).
 *
 * After that the row belongs to the person. Once it stands anywhere but where this code left it, somebody moved it,
 * and it moves again only for another current tab, a tab reached with the keyboard, or another width of the row (a
 * phone that was turned).
 *
 * `root` is the row or a wrapper of it; `current` names the current tab; `count` is how many tabs there are.
 */
export function useCurrentInSight(root: RefObject<HTMLElement | null>, current: string | undefined, count: number): void {
  const left = useRef(0);
  const opened = useRef(false);

  const settle = useCallback(
    (always: boolean) => {
      const tab = root.current?.querySelector<HTMLElement>(CURRENT);
      const row = tab && root.current ? scrollerOf(tab, root.current) : null;
      if (!tab || !row) {
        left.current = 0;
        return;
      }
      // Written also when nothing moves: from here on the browser no longer places the row by itself (`OPENS_HERE` in Tabs).
      if (always || Math.abs(row.scrollLeft - left.current) <= 1) show(tab, row);
      else if (isCut(tab, row)) return;
      left.current = row.scrollLeft;
    },
    [root],
  );

  // In the paint that shows the row, or the new current tab.
  useLayoutEffect(() => {
    settle(opened.current);
    opened.current = true;
  }, [settle, current]);

  // A browser moves the row only for a tab it does not show at all, and leaves one that is cut. Never while a finger or
  // a mouse is down on it (`:active`): the tab would slip away from the click.
  useEffect(() => {
    const el = root.current;
    if (!el) return;
    const reached = (e: FocusEvent) => {
      const tab = e.target as HTMLElement;
      const row = tab.matches(':focus-visible:not(:active)') ? scrollerOf(tab, el) : null;
      if (row) show(tab, row);
    };
    el.addEventListener('focusin', reached);
    return () => el.removeEventListener('focusin', reached);
  }, [root]);

  // The words got their font, a count arrived, the phone was turned.
  useEffect(() => {
    const el = root.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    let width = el.clientWidth;
    const observer = new ResizeObserver(() => {
      settle(el.clientWidth !== width);
      width = el.clientWidth;
    });
    observer.observe(el);
    for (const tab of el.querySelectorAll('a,button')) observer.observe(tab);
    return () => observer.disconnect();
  }, [root, settle, count]);
}
