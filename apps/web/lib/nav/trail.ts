'use client';

import { useLayoutEffect, useSyncExternalStore } from 'react';
import { routeByKey } from './registry';
import type { NavViewer } from './types';
import { crumbsFor, type Crumb } from './visibility';

/**
 * The trail of a page: where it stands, from its area down to the page. There is one, and every place that shows it
 * (the top bar at a desk, the link back on a phone) reads it here. The registry knows the steps; the page adds what
 * only it knows, by drawing `Breadcrumbs`.
 */

/** What only the page knows about its place. */
export interface TrailWords {
  /** The name of the one supplier, product or dish it is about; the registry says which step that is (`named`). */
  name?: string;
  /** The parent's address when it keeps the person's place there, such as the month. */
  up?: string;
  /** The title of a view inside the page (`?view=…`): one more step, and the page itself is the way up. */
  view?: string;
}

/** A step is called `links.<key>` unless it has a name. */
export interface TrailStep extends Crumb {
  name?: string;
  /** The page has not said its name yet: the general word ("ספק") waits a moment for it. */
  late?: boolean;
}

export function trailFor(pathname: string, viewer: Pick<NavViewer, 'role' | 'features'>, words: TrailWords = {}): TrailStep[] {
  const steps: TrailStep[] = crumbsFor(pathname, viewer);
  const here = steps.at(-1);
  if (!here) return steps;
  // The nearest: a page under a supplier's page (the meeting) still says whose it is.
  const one = [...steps].reverse().find((s) => routeByKey(s.key)?.named);
  if (one && words.name) one.name = words.name;
  else if (one) one.late = true;
  if (words.view) {
    here.href = pathname;
    steps.push({ key: `${here.key}.view`, name: words.view });
  }
  const up = steps.at(-2);
  // Another address of the same page, never a way around the gate: a parent the viewer may not open stays text.
  if (up?.href && words.up) up.href = words.up;
  return steps;
}

/* ───────────── from the page to the top bar, which the shell drew before it ───────────── */

const NOTHING: TrailWords = {};
let said = NOTHING;
const readers = new Set<() => void>();

function say(words: TrailWords): void {
  said = words;
  for (const read of readers) read();
}
function subscribe(read: () => void): () => void {
  readers.add(read);
  return () => readers.delete(read);
}

/** For a page (or its layout): the words stand for as long as it is on the screen. */
export function useTellTrail({ name, up, view }: TrailWords): void {
  useLayoutEffect(() => {
    const words = { name, up, view };
    say(words);
    return () => {
      if (said === words) say(NOTHING);
    };
  }, [name, up, view]);
}

/** For the top bar: what the page on the screen said. The server knows nothing yet. */
export function useTrailWords(): TrailWords {
  return useSyncExternalStore(
    subscribe,
    () => said,
    () => NOTHING,
  );
}
