'use client';

import { useCallback, useEffect, useSyncExternalStore } from 'react';
import { isNetworkError, isUnauthorized } from '@/lib/net/errorKind';
import { isOnline, reportNetworkFailure, useOnline } from '@/lib/net/online';
import { requestReauth } from '@/lib/net/reauth';
import { trpc } from '@/lib/trpc/client';
import { QUERY_STALE_MS } from '@/lib/trpc/queryClient';
import { readMonth, readOver, type MonthAsked, type MonthRead } from './read-month';

/** A read that has no answer by then has failed, like one that found no way to the server. */
const READ_LIMIT_MS = 20_000;
const inTime = <T>(answer: Promise<T>): Promise<T> =>
  // Not by a signal: tRPC calls a request off only when every read in it is, and others may share it.
  Promise.race([answer, new Promise<never>((_, fail) => window.setTimeout(fail, READ_LIMIT_MS, new Error('network timeout')))]);

/** A month that was on screen, by the server's render of it. */
interface Known {
  /** When it was first on screen, by this browser's clock. */
  since: number;
  /** As the server rendered it, or as this browser has read it since. */
  read: MonthRead;
  /** How many reads were asked for: only the answer to the last one is shown. */
  asked: number;
  /** The last one has no answer yet. */
  reading: boolean;
  /** "נסו שוב" was pressed, and its answer is not here yet. */
  busy: boolean;
  /** How many reads have failed since one that did not. */
  failures: number;
}

const known = new Map<string, Known>();
const listeners = new Set<() => void>();
const subscribe = (tell: () => void) => {
  listeners.add(tell);
  return () => listeners.delete(tell);
};
function change(id: string, was: Known, now: Partial<Known>) {
  known.set(id, { ...was, ...now });
  for (const tell of listeners) tell();
}

/** The server's clock now: its clock at the render, and the time that has passed here since. */
const serverNow = (sent: MonthRead, { since }: Known) => sent.nowMs + Date.now() - since;

export interface MonthOnScreen {
  read: MonthRead;
  /** The month is being read again, also when nobody asked for it. */
  reading: boolean;
  /** "נסו שוב" waits for its answer. */
  busy: boolean;
  /** The last read failed: what is on screen is older (0: it did not). Another failure is another number. */
  failures: number;
  readAgain: () => void;
}

/**
 * INV-02 · the month on screen: as the server rendered it (`sent`), or as the browser has read it since.
 *
 * Back and Forward bring the page from the router's cache, as it was before a gap was decided on the desk. A month that
 * was on screen before is therefore read again; so is every month when the connection returns, and when a person comes
 * back to this tab after half a minute (the gap may have been decided in another one).
 *
 * The browser reads it itself (as the invoice's screen does), and not by `router.refresh()`. That empties the router's
 * cache, and a press that changes the address before the new page is drawn (a row, a card) sends the router to a page
 * that it no longer holds. It asks for it, and once the person has moved on, the answer is dropped and never asked for
 * again: Back then ended on the invoice, under the list's address, until a reload. This read leaves the router alone:
 * no press calls it off, and with no connection what is on screen stays.
 */
export function useMonth(sent: MonthRead, { month, viewer, locale }: Omit<MonthAsked, 'now' | 'fellBack'>): MonthOnScreen {
  const id = `${sent.nowMs} ${month}`;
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
      change(id, before, { asked: mine, reading: true, busy: before.busy || pressed });
      const source = {
        list: (input: { monthOffset: number }) => inTime(client.invoices.list.query(input)),
        needsLines: () => inTime(client.invoices.needsLines.query()),
      };
      const now = new Date(serverNow(sent, before));
      const answer = await readMonth(source, { month, fellBack: before.read.fellBack, viewer, locale, now }, (err) => {
        if (isUnauthorized(err)) requestReauth(() => read(false), 'invoices-list');
        else if (isNetworkError(err)) reportNetworkFailure();
      });
      const last = known.get(id);
      if (last?.asked !== mine) return;
      const over = readOver(last.read, answer);
      if (!over) return window.location.reload();
      change(id, last, { read: over.read, reading: false, busy: false, failures: over.older ? last.failures + 1 : 0 });
    },
    [client, id, sent, month, viewer, locale],
  );

  useEffect(() => {
    const first = known.get(id);
    if (!first) {
      known.set(id, { since: Date.now(), read: sent, asked: 0, reading: false, busy: false, failures: 0 });
      return;
    }
    // Not at once: on the development server React runs the first effects twice. (A clock may have been set back since.)
    if (!online || Math.abs(Date.now() - first.since) < 1_000) return;
    // In a request of its own: the reads of an open summary are quicker, and would wait for this one.
    const timer = window.setTimeout(() => void read(false), 50);
    return () => window.clearTimeout(timer);
  }, [id, sent, online, read]);

  useEffect(() => {
    const onReturn = () => {
      const last = known.get(id);
      if (!last || document.visibilityState !== 'visible' || !isOnline()) return;
      if (Math.abs(serverNow(sent, last) - last.read.nowMs) > QUERY_STALE_MS) void read(false);
    };
    document.addEventListener('visibilitychange', onReturn);
    return () => {
      document.removeEventListener('visibilitychange', onReturn);
      // It is read again on the way back: a failure is said once that read has failed too.
      const last = known.get(id);
      if (last) known.set(id, { ...last, failures: 0 });
    };
  }, [id, sent, read]);

  return {
    read: own?.read ?? sent,
    reading: own?.reading ?? false,
    busy: own?.busy ?? false,
    failures: own?.failures ?? 0,
    readAgain: () => void read(true),
  };
}
