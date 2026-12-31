'use client';

import { useCallback, useEffect, useSyncExternalStore } from 'react';
import { isNetworkError, isUnauthorized } from '@/lib/net/errorKind';
import { reportNetworkFailure, useOnline } from '@/lib/net/online';
import { requestReauth } from '@/lib/net/reauth';
import { trpc } from '@/lib/trpc/client';
import { readMonth, type MonthAsked, type MonthRead } from './read-month';

/** What this browser knows of a month as the server rendered it, by the clock of that render. */
interface Known {
  /** When it was first on screen, by this browser's clock. */
  since: number;
  /** The month as this browser has read it since. */
  read: MonthRead | null;
  /** How many reads were asked for: only the answer to the last one is shown. */
  asked: number;
  /** "נסו שוב" was pressed, and its answer is not here yet. */
  busy: boolean;
  /** How many reads have failed since one that did not. */
  failures: number;
}

const known = new Map<number, Known>();
const listeners = new Set<() => void>();
const subscribe = (tell: () => void) => {
  listeners.add(tell);
  return () => listeners.delete(tell);
};
function change(id: number, was: Known, now: Partial<Known>) {
  known.set(id, { ...was, ...now });
  for (const tell of listeners) tell();
}

export interface MonthOnScreen {
  read: MonthRead;
  /** "נסו שוב" waits for its answer. */
  busy: boolean;
  /** The last read failed: what is on screen is older (0: it did not). Another failure is another number. */
  failures: number;
  readAgain: () => void;
}

/**
 * INV-02 · the month on screen: as the server rendered it, or as the browser has read it since.
 *
 * Back and Forward bring the page from the router's cache, as it was before a gap was decided on the desk. A month that
 * was on screen before is therefore read again, and so is every month when the connection returns.
 *
 * The browser reads it itself (as the invoice's screen does), and not by `router.refresh()`. That empties the router's
 * cache, and a press that changes the address before the new page is drawn (a row, a card) sends the router to a page
 * that it no longer holds. It asks for it, and once the person has moved on, the answer is dropped and never asked for
 * again: Back then ended on the invoice, under the list's address, until a reload. This read leaves the router alone:
 * no press calls it off, and with no connection what is on screen stays.
 */
export function useMonth(sent: MonthRead, { month, viewer, locale }: Omit<MonthAsked, 'now' | 'fellBack'>): MonthOnScreen {
  const id = sent.nowMs;
  const { client } = trpc.useUtils();
  const online = useOnline();
  const own = useSyncExternalStore(
    subscribe,
    () => known.get(id),
    () => undefined,
  );

  const read = useCallback(
    async (pressed: boolean) => {
      const before = known.get(id);
      if (!before) return;
      const mine = before.asked + 1;
      change(id, before, pressed ? { asked: mine, busy: true } : { asked: mine });
      const source = {
        list: (input: { monthOffset: number }) => client.invoices.list.query(input),
        needsLines: () => client.invoices.needsLines.query(),
      };
      // The server's clock now: its clock at the render, and the time that has passed here since.
      const now = new Date(id + Date.now() - before.since);
      const fellBack = before.read?.fellBack ?? sent.fellBack;
      const answer = await readMonth(source, { month, fellBack, viewer, locale, now }, (err) => {
        if (isUnauthorized(err)) requestReauth(() => read(false), 'invoices-list');
        else if (isNetworkError(err)) reportNetworkFailure();
      });
      const last = known.get(id);
      if (last?.asked !== mine) return;
      // What is on screen stays when it could not be read again.
      change(id, last, answer.list ? { read: answer, busy: false, failures: 0 } : { busy: false, failures: last.failures + 1 });
    },
    [client, id, month, sent.fellBack, viewer, locale],
  );

  useEffect(() => {
    const first = known.get(id);
    if (!first) {
      known.set(id, { since: Date.now(), read: null, asked: 0, busy: false, failures: 0 });
      return;
    }
    // Not at once: on the development server React runs the first effects twice.
    if (!online || Date.now() - first.since < 1_000) return;
    // In a request of its own: the reads of an open summary are quicker, and would wait for this one.
    const timer = window.setTimeout(() => void read(false), 50);
    return () => window.clearTimeout(timer);
  }, [id, online, read]);

  return { read: own?.read ?? sent, busy: own?.busy ?? false, failures: own?.failures ?? 0, readAgain: () => void read(true) };
}
