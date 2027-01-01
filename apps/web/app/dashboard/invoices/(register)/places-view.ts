import type { Locale } from '@/lib/i18n/config';
import { invoices } from '@/lib/i18n/messages/invoices';
import { createTranslator } from '@/lib/i18n/translate';
import { placeDot, placeName, placesToDraw, viewPlaces, type ViewParam } from '@/lib/invoices/places';
import type { GapRole, PlaceId, PlaceSummary } from '@/lib/invoices/types';
import { countGapsText, gapsOfText, levelText, openAmountText } from '@/lib/invoices/words';
import { hasOpenGapWithoutAmount } from './gaps';
import type { ListData } from './model';

/**
 * INV-02 · the cards "where the month's money is" (SPEC §3.4): one per place that holds an
 * invoice, in the viewer's order, then the whole month. Counts and sums are the server's
 * `places[]`; this module only names them and writes the third line. Pure.
 */

/** A place of the month, or the whole month. */
export type CardId = PlaceId | 'all';

export interface PlaceCard {
  id: CardId;
  name: string;
  /** Red when a gap here blocks payment, amber when it waits for a person. */
  dot: 'block' | 'warn' | null;
  /** The dot in words, for a screen reader. */
  dotText: string | null;
  count: number;
  /** Incl. VAT; null when the card holds invoices and none of their totals is known yet. */
  totalAgorot: number | null;
  /** The quiet third line, or null. */
  note: string | null;
}

/** An invoice whose total was not read adds 0 to the server's sum: a sum of only such invoices is unknown, never "₪0". */
const knownSum = (count: number, agorot: number): number | null => (count > 0 && agorot === 0 ? null : agorot);

/** Two facts of one line: "2 פערים פתוחים · ₪40.00 לפני מע״מ". */
const both = (count: string, amount: string): string => `${count} · ${amount}`;

/** `isPart`: some of the place's open gaps carry no ₪, so their number is said beside it. */
function noteOf(place: PlaceSummary, isPart: boolean, locale: Locale): string | null {
  const t = createTranslator(locale, invoices);
  switch (place.id) {
    case 'r-owner':
    case 'r-manager':
    case 'r-bookkeeper':
    // Paid with a gap still open: the whole month's line counts it, so a card does too.
    case 'paid': {
      if (place.openCount === 0) return null;
      const count = countGapsText(place.openCount, locale);
      const amount = openAmountText(place.openAgorot, locale);
      if (amount == null) return count;
      return isPart ? both(count, amount) : gapsOfText(place.openCount, place.openAgorot, locale);
    }
    case 'wait':
      // The place also holds invoices that wait for an order, a count or a reading.
      return place.consolidatedCount === place.count ? t('list.places.consolidated', { count: place.count }) : null;
    case 'alloc':
      return place.allocationRequestedCount < place.count ? t('list.places.askSupplier') : null;
    case 'ok': {
      const clean = place.byState.clean ?? 0;
      const claims = place.byState.claim_open ?? 0;
      if (clean === place.count) return t('list.places.allClear', { count: place.count });
      if (claims === place.count) return t('list.places.allClaims', { count: place.count });
      return claims > 0 ? t('list.places.someClaims', { count: claims }) : null;
    }
    case 'dup':
      return null;
    default: {
      const unnoted: never = place.id;
      void unnoted;
      return null;
    }
  }
}

/** The cards of the month, "כל החודש" last (always drawn, an empty month too). */
export function placeCards(data: ListData, viewer: GapRole, locale: Locale): PlaceCard[] {
  const t = createTranslator(locale, invoices);
  /** The places that hold an invoice whose open gaps carry no ₪. */
  const partly = new Set(data.rows.flatMap((r) => (r.place != null && hasOpenGapWithoutAmount(r) ? [r.place] : [])));
  const cards = placesToDraw(data.places, viewer).map((place): PlaceCard => {
    const dot = placeDot(place);
    return {
      id: place.id,
      name: placeName(place.id, viewer, locale),
      dot,
      dotText: dot ? levelText(dot, locale) : null,
      count: place.count,
      totalAgorot: knownSum(place.count, place.totalInclVatAgorot),
      note: noteOf(place, partly.has(place.id), locale),
    };
  });
  const { count, openAgorot } = data.open;
  const amount = openAmountText(openAgorot, locale);
  const invoicesOfMonth = data.places.reduce((n, p) => n + p.count, 0);
  const openCount = t('list.places.openCount', { count });
  return [
    ...cards,
    {
      id: 'all',
      name: t('list.places.all'),
      dot: null,
      dotText: null,
      count: invoicesOfMonth,
      totalAgorot: knownSum(invoicesOfMonth, data.totalInclVatAgorot),
      note:
        count === 0
          ? t('list.places.noneOpen')
          : amount == null
            ? openCount
            : partly.size > 0
              ? both(openCount, amount)
              : t('list.places.open', { count, amount }),
    },
  ];
}

/**
 * Is the card pressed? The whole month only when nothing narrows it; an address from before the
 * places (`?view=review`) presses every place its tab covered; a view that is not a place none.
 */
export function cardPressed(id: CardId, view: ViewParam | null): boolean {
  const places = viewPlaces(view);
  return id === 'all' ? places == null : (places?.includes(id) ?? false);
}
