'use client';

import type { ViewParam } from '@/lib/invoices/places';
import type { CardId, PlaceCard } from './places-view';

export interface PlaceCardsProps {
  cards: readonly PlaceCard[];
  view: ViewParam | null;
  /** A summary stands beside the list: the cards drop their third line. */
  summaryOpen: boolean;
  onPick: (id: CardId) => void;
}

/** Where the month's money is: one card per place, the whole month last. */
export function PlaceCards({ cards }: PlaceCardsProps) {
  return <div role="group">{cards.map((c) => c.name)}</div>;
}
