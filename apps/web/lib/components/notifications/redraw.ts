'use client';

import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { decisionCounts } from './decision-counts';

/** How many decisions this tab had behind it when each draw of a page was first shown. */
const firstShown = new Map<number, number>();

/**
 * UI-13 · Back and Forward bring a page as the server drew it. When a gap was decided since, or its decision is still on
 * its way, the page counts a gap that is no longer open: once the decision is in, the page is drawn again.
 *
 * `draw` is the server's clock at that render. Gives the draw to start from, as a `key` for what keeps its own state (the
 * approvals desk): it changes only when the new draw is here, and never over a decision made while it was coming.
 */
export function useRedrawAfterDecision(draw: number | null): number | null {
  const router = useRouter();
  const [start, setStart] = useState(draw);
  const asked = useRef<{ draw: number; sent: number } | null>(null);

  useLayoutEffect(() => {
    const from = asked.current;
    if (!from || from.draw === draw) return;
    asked.current = null;
    if (from.sent === decisionCounts.sent()) setStart(draw);
  }, [draw]);

  useEffect(() => {
    if (draw === null) return;
    const shown = firstShown.get(draw) ?? decisionCounts.answered();
    firstShown.set(draw, shown);
    const look = () => {
      if (decisionCounts.pending()) return;
      stop();
      // Without a connection an old page is better than none.
      if (decisionCounts.answered() === shown || !navigator.onLine) return;
      asked.current = { draw, sent: decisionCounts.sent() };
      router.refresh();
    };
    const stop = decisionCounts.subscribe(look);
    look();
    return () => void stop();
  }, [draw, router]);

  return start;
}

/** The same for a page that only shows numbers (the home's "מחכה לך"). */
export function RedrawAfterDecision({ draw }: { draw: number }) {
  useRedrawAfterDecision(draw);
  return null;
}
