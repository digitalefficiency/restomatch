'use client';

import { useEffect, useMemo, type ReactNode } from 'react';
import { HydrationBoundary, type DehydratedState } from '@tanstack/react-query';

/** The answers a page was already opened with in this tab. */
const opened = new WeakSet<DehydratedState>();

/** The same answers, marked as due: they are shown at once, and every part asks again. */
export function asOld(state: DehydratedState): DehydratedState {
  return { ...state, queries: state.queries.map((q) => ({ ...q, state: { ...q.state, isInvalidated: true } })) };
}

/**
 * Gives the client parts of a page the answers that came with it (`createPageSeed`), so they stand in
 * their final size from the first frame.
 *
 * Back and Forward show the page the router kept, with the answers of that time. Those are good
 * enough to hold the room, and too old to be the last word: an answer is fresh once.
 */
export function SeededQueries({ state, children }: { state: DehydratedState; children: ReactNode }) {
  const given = useMemo(() => (opened.has(state) ? asOld(state) : state), [state]);
  useEffect(() => {
    opened.add(state);
  }, [state]);
  return <HydrationBoundary state={given}>{children}</HydrationBoundary>;
}
