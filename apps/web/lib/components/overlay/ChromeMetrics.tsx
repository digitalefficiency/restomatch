'use client';

import { useEffect } from 'react';

/**
 * Is this element top chrome? A sticky/fixed bar pinned to the top (`top: 0`)
 * counts even while something in the flow sits above it (the inline consent
 * strip), because it covers focused content as soon as the page scrolls.
 */
export function isTopChrome(style: { position: string; top: string }, rectTop: number): boolean {
  if (style.position !== 'sticky' && style.position !== 'fixed') return false;
  return style.top === '0px' || rectTop <= 1;
}

/**
 * Publishes the sticky chrome's height as CSS variables on <html> so
 * `scroll-padding` keeps a focused control clear of it (WCAG 2.4.11, a11y-03):
 *   --rm-header-h     a sticky/fixed bar at the top    ([data-rm-chrome="header"] or a sticky <header>)
 *   --rm-bottomnav-h  a fixed bar at the bottom        ([data-rm-chrome="bottomnav"] or a fixed bottom <nav>)
 * Hidden chrome (e.g. the bottom nav from lg) counts as 0. The action bars own
 * `--rm-actionbar-h` and the consent banner `--consent-h`. Mounted once, in
 * the root layout; measurement is batched per frame.
 *
 * And whether the page has a scroll bar that takes room (`--rm-gutter`). While a window is open the page has none
 * (globals.css, "Windows"), and its room stays free only where there was one.
 */
export function ChromeMetrics() {
  useEffect(() => {
    const root = document.documentElement;
    const observed = new Set<Element>();
    const resize = new ResizeObserver(() => schedule());

    function visible(el: Element): el is HTMLElement {
      return el instanceof HTMLElement && el.getClientRects().length > 0 && getComputedStyle(el).visibility !== 'hidden';
    }
    function find(kind: 'header' | 'bottomnav'): HTMLElement | null {
      const marked = [...document.querySelectorAll(`[data-rm-chrome="${kind}"]`)].find(visible);
      if (marked) return marked;
      const candidates = document.querySelectorAll(kind === 'header' ? 'body header' : 'body nav');
      for (const el of candidates) {
        if (!visible(el)) continue;
        const style = getComputedStyle(el);
        const pos = style.position;
        const rect = el.getBoundingClientRect();
        if (kind === 'header' && isTopChrome(style, rect.top)) return el;
        if (kind === 'bottomnav' && pos === 'fixed' && rect.top > window.innerHeight / 2)
          return el;
      }
      return null;
    }
    function measure() {
      frame = 0;
      for (const [kind, prop] of [
        ['header', '--rm-header-h'],
        ['bottomnav', '--rm-bottomnav-h'],
      ] as const) {
        const el = find(kind);
        if (el && !observed.has(el)) {
          observed.add(el);
          resize.observe(el);
        }
        root.style.setProperty(prop, `${el ? Math.round(el.getBoundingClientRect().height) : 0}px`);
      }
    }
    let frame = 0;
    function schedule() {
      if (!frame) frame = requestAnimationFrame(measure);
    }

    // A scroll bar that comes or goes makes the page narrower or wider. Under a window there is none, and the page is still
    // that much narrower: `offsetWidth` says so, `clientWidth` does not. More than 1: one pixel may be the rounding of a zoomed browser.
    let gutter = '';
    const bar = new ResizeObserver(() => {
      const now = window.innerWidth - root.offsetWidth > 1 ? 'stable' : 'auto';
      if (now !== gutter) root.style.setProperty('--rm-gutter', (gutter = now));
    });
    bar.observe(root);

    const mutations = new MutationObserver(schedule);
    mutations.observe(document.body, { childList: true, subtree: true });
    window.addEventListener('resize', schedule);
    measure();
    return () => {
      cancelAnimationFrame(frame);
      mutations.disconnect();
      resize.disconnect();
      bar.disconnect();
      window.removeEventListener('resize', schedule);
      root.style.removeProperty('--rm-header-h');
      root.style.removeProperty('--rm-bottomnav-h');
      root.style.removeProperty('--rm-gutter');
    };
  }, []);
  return null;
}
