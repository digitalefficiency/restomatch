'use client';

import type { ViewParam } from '@/lib/invoices/places';

/** `?view=lines`: the invoices that wait for a person (`invoices.needsLines`), worded on the server. No ₪. */
export interface LinesView {
  count: number;
  rows: {
    id: string;
    supplier: string;
    /** Date and number. */
    meta: string;
    /** Held for a check: a neutral icon and its reasons as chips; else the read failed or found no lines. */
    held: boolean;
    reason: string | null;
    chips: string[];
    open: string;
  }[];
}

/** How many the two lists hold: the numbers on their buttons. */
export interface MoreLists {
  /** "להשלמת שורות"; null when they could not be read. */
  lines: number | null;
  /** "נכנסות": null with no intake channel on (it is not offered); its count is null when it could not be read. */
  intake: { count: number | null } | null;
}

export interface MoreListsProps {
  more: MoreLists;
  view: ViewParam | null;
  onView: (view: ViewParam | null) => void;
}

/** The buttons of the two lists that are not a place of the month, the same in the bar and above the lists. */
export function MoreListsGroup({ more }: MoreListsProps) {
  return <div role="group">{more.lines}</div>;
}

export interface ExtraViewProps {
  view: 'lines' | 'intake';
  /** Null when they could not be read. */
  lines: LinesView | null;
  more: MoreLists;
  onView: (view: ViewParam | null) => void;
  onRetry: () => void;
}

/** The two lists that are not a place of the month: invoices to complete, and documents that came in. */
export function ExtraView({ view }: ExtraViewProps) {
  return <p>{view}</p>;
}
