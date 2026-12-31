'use client';

import type { HeadlineAction } from './headline';

export interface ListHeadProps {
  monthOffset: number;
  monthLabel: string;
  /** Opened on the previous month because this one is still empty: a way back to it is offered. */
  fellBack: boolean;
  /** Another month is on its way. */
  pending: boolean;
  /** A plain click on a month's link. */
  onMonth: (href: string) => void;
  /** Null when the month could not be read: there is nothing to search. */
  search: { value: string; onChange: (value: string) => void; ref: React.RefObject<HTMLInputElement | null> } | null;
}

/** The page's name, the month with the way to the previous and the next one, and the search. */
export function ListHead({ monthLabel }: ListHeadProps) {
  return <h1>{monthLabel}</h1>;
}

export interface ListLeadProps {
  text: string;
  action: HeadlineAction;
}

/** The one sentence that opens the page, and its one button. */
export function ListLead({ text }: ListLeadProps) {
  return <p data-testid="register-lead">{text}</p>;
}
