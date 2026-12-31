'use client';

import { cn } from '@/lib/components/cn';
import { StatusDot } from '@/lib/components/feedback';
import { Money } from '@/lib/components/money';
import { useLocale, useT } from '@/lib/i18n/client';
import { formatNumber } from '@/lib/i18n/format';
import { invoices } from '@/lib/i18n/messages/invoices';
import type { ViewParam } from '@/lib/invoices/places';
import { basisText } from '@/lib/invoices/words';
import { wholeBases } from './gaps';
import { cardPressed, type CardId, type PlaceCard } from './places-view';

export interface PlaceCardsProps {
  cards: readonly PlaceCard[];
  view: ViewParam | null;
  /** A summary stands beside the list: where it takes their room, the cards drop their third line. */
  summaryOpen: boolean;
  onPick: (id: CardId) => void;
}

const DOT = { block: 'leak', warn: 'warn' } as const;

const REST = 'border-line-rule bg-surface hover:bg-surface-sunken';
/**
 * The ink line at the foot is the edge and one pixel inside it: no size changes, so no text moves.
 * Forced colours drop the ground and the shadow: an outline then tells the pressed card.
 */
const PRESSED =
  'border-line-strong border-b-fg bg-surface-sunken shadow-[inset_0_-1px_0_rgb(var(--c-ink))] forced-colors:outline forced-colors:outline-2 forced-colors:-outline-offset-2 forced-colors:outline-[color:Highlight]';

/** Beside an open summary the cards stand in threes until all six have room on one line. English names are longer. */
const IN_THREES =
  'lg:max-[1361px]:grid lg:max-[1361px]:grid-cols-3 ltr:lg:max-[1435px]:grid ltr:lg:max-[1435px]:grid-cols-3';
const ONE_OF_THREE = 'lg:max-[1361px]:max-w-none ltr:lg:max-[1435px]:max-w-none';

/** Where the month's money is: one card per place, the whole month last. */
export function PlaceCards({ cards, view, summaryOpen, onPick }: PlaceCardsProps) {
  const t = useT(invoices);
  const locale = useLocale();
  return (
    <div
      role="group"
      aria-label={t('list.places.groupSr')}
      className={cn(
        'mt-3 flex flex-wrap gap-1.5 [container-type:inline-size] max-lg:grid max-lg:grid-cols-2 max-lg:gap-2',
        summaryOpen && IN_THREES,
      )}
    >
      {cards.map((card) => {
        const pressed = cardPressed(card.id, view);
        return (
          <button
            key={card.id}
            type="button"
            aria-pressed={pressed}
            data-record=""
            data-place={card.id}
            data-count={card.count}
            data-total={card.totalAgorot ?? undefined}
            data-dot={card.dot ?? undefined}
            onClick={() => onPick(card.id)}
            className={cn(
              'relative grid min-w-0 max-w-[232px] flex-auto content-start gap-px rounded-card border px-[11px] py-2 text-start transition-colors duration-micro ease-standard max-lg:max-w-none',
              summaryOpen && ONE_OF_THREE,
              pressed ? PRESSED : REST,
            )}
          >
            {/* The parts are one text to a screen reader: a space stands before each one that follows. */}
            <span className={cn('flex items-start gap-1.5 text-sub font-medium', card.dot ? 'text-fg' : 'text-fg-secondary')}>
              {card.dot ? <StatusDot tone={DOT[card.dot]} className="mt-[5px]" /> : null}
              {/* Balanced: a long name on a phone takes two lines, and its count does not stand alone on the second. */}
              <span className="min-w-0 text-balance">
                {/* Each text holds its own space: Chromium drops one that stands alone in the server's HTML, and would say "Paid23". */}
                {card.dotText ? <span className="sr-only">{`${card.dotText} `}</span> : null}
                {`${card.name} `}
                <span className="num ms-0.5 font-normal text-fg-tertiary">{formatNumber(card.count, locale)}</span>
              </span>
            </span>
            {card.totalAgorot == null ? null : (
              <>
                {' '}
                {/* Only as wide as the sum asks: in a narrow card the basis goes under it. */}
                <span className="flex w-min min-w-full flex-wrap items-baseline gap-x-1.5">
                  <span className="text-metric-sm text-fg">
                    <Money agorot={card.totalAgorot} context="line" split />
                  </span>{' '}
                  <span className="whitespace-nowrap text-caption text-fg-tertiary">{basisText('incl', locale)}</span>
                </span>
              </>
            )}
            {card.note ? (
              <>
                {' '}
                <span className={cn('w-0 min-w-full text-caption text-fg-tertiary', summaryOpen && 'lg:hidden lg:[@container(min-width:59.375rem)]:block')}>{wholeBases(card.note, locale)}</span>
              </>
            ) : null}
          </button>
        );
      })}
    </div>
  );
}
