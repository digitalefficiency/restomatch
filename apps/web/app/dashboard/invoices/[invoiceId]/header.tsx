'use client';

import { useEffect, useRef } from 'react';
import Link from 'next/link';
import { ArrowLeft, ArrowRight, ChevronDown, ChevronUp, ReceiptText } from 'lucide-react';
import { cn } from '@/lib/components/cn';
import { StatusChip } from '@/lib/components/feedback';
import { Money } from '@/lib/components/money';
import type { Locale } from '@/lib/i18n/config';
import { useT } from '@/lib/i18n/client';
import { invoices } from '@/lib/i18n/messages/invoices';
import { drawnState } from '@/lib/invoices/state';
import type { GapSeverity, InvoiceState } from '@/lib/invoices/types';
import { basisText } from '@/lib/invoices/words';
import type { Dir } from './divider-math';
import { templateParts, type HeaderFacts, type PlacePosition } from './screen-model';

const FOCUS = 'focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-info';
const ICON_BUTTON = cn(
  'inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-control text-muted transition-colors duration-micro ease-standard hover:bg-surface-hover hover:text-ink disabled:cursor-default disabled:opacity-40 disabled:hover:bg-transparent max-lg:h-11 max-lg:w-11',
  FOCUS,
);

// A step to another invoice puts the focus on the new invoice's title (the screen mounts afresh).
let focusTitleOnMount = false;
/** Called by the screen when a key or a button steps to another invoice. */
export function focusTitleAfterStep(): void {
  focusTitleOnMount = true;
}

/**
 * INV-01 · the screen's top row and header (SPEC §4.3): the back link by where the person came from;
 * from the list, "חשבונית N מתוך M שנמצא בהן פער" with the previous and next invoice (the words around
 * the numbers are kept for a screen reader on a phone); the title "<number> · <supplier>" and the state
 * as a pill or a quiet word (INV-00's `stateLook`, the frozen words of `state`); a page included in
 * another invoice links to the one that is paid; three facts, each amount with its VAT basis.
 */
export function InvoiceHeader({
  back,
  stepping,
  place,
  held,
  onStep,
  number,
  supplier,
  fallbackTitle,
  state,
  worstSeverity,
  confirmedCopy = false,
  creditNote = null,
  deliveryNoteRecorded = false,
  includedHref,
  facts,
  invoiceDate,
  showMoney,
  locale,
  dir,
  prevLabel,
  nextLabel,
}: {
  /** `label`: the link's words by origin; `name`: the row's name for assistive technology ("חזרה"). */
  back: { href: string; label: string; name: string };
  /** The person came from the list (`from=register`): the place line and the two buttons exist. */
  stepping: boolean;
  /** Where the invoice stands among the walked invoices; null until the list answers, or when it holds none. */
  place: PlacePosition | null;
  /** `screen.holdStep(true)` is on: the buttons do nothing. */
  held: boolean;
  onStep: (dir: 'prev' | 'next') => void;
  number: string | null;
  supplier: string;
  fallbackTitle: string;
  state: InvoiceState | null;
  worstSeverity: GapSeverity | null;
  /** A person ruled it a copy of another invoice (AU-10): said quietly. */
  confirmedCopy?: boolean;
  /** A supplier's credit note: waiting for its recording, or recorded (a quiet word). */
  creditNote?: 'waiting' | 'recorded' | null;
  deliveryNoteRecorded?: boolean;
  /** A page included in another invoice: the address of the invoice that is paid. */
  includedHref: string | null;
  facts: HeaderFacts;
  /** dd.MM.yyyy on the restaurant's calendar, or ''. */
  invoiceDate: string;
  showMoney: boolean;
  locale: Locale;
  dir: Dir;
  prevLabel: string;
  nextLabel: string;
}) {
  const t = useT(invoices);
  const title = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    if (!focusTitleOnMount) return;
    focusTitleOnMount = false;
    title.current?.focus({ preventScroll: true });
  }, []);
  const BackIcon = dir === 'rtl' ? ArrowRight : ArrowLeft;
  const step = (to: 'prev' | 'next') => onStep(to);

  const drawn = state ? drawnState(state, worstSeverity, confirmedCopy, creditNote, deliveryNoteRecorded) : null;
  const look = drawn?.look ?? null;
  const word = drawn ? t(drawn.key) : null;
  const ofParts = templateParts(t('screen.header.place.of', { i: '{i}', n: '{n}' }));

  return (
    <div className="mb-4 space-y-2">
      <nav aria-label={back.name} className="flex min-h-9 flex-wrap items-center gap-x-2 gap-y-1">
        <Link
          href={back.href}
          className={cn('inline-flex min-h-6 items-center gap-1 whitespace-nowrap text-sub font-medium text-primary max-lg:min-h-11', FOCUS)}
          data-testid="cockpit-back"
        >
          <BackIcon className="h-3.5 w-3.5" aria-hidden="true" />
          {back.label}
        </Link>
        <span className="flex-1" />
        {stepping && place ? (
          <>
            <p data-testid="invoice-place" className="whitespace-nowrap text-sub text-muted">
              <span className="max-lg:sr-only">{t('screen.header.place.word')} </span>
              {ofParts.map((p, i) =>
                'text' in p ? (
                  <span key={i}>{p.text}</span>
                ) : p.slot === 'i' ? (
                  <b key={i} className="num font-medium text-ink">
                    {place.index}
                  </b>
                ) : (
                  <span key={i} className="num">
                    {place.total}
                  </span>
                ),
              )}
              {place.gaps ? <span className="max-lg:sr-only"> {t('screen.header.place.gaps')}</span> : null}
            </p>
            <button
              type="button"
              aria-label={prevLabel}
              title={prevLabel}
              aria-keyshortcuts="["
              aria-disabled={held || undefined}
              disabled={!place.prevId}
              onClick={() => step('prev')}
              data-testid="invoice-prev"
              className={ICON_BUTTON}
            >
              <ChevronUp className="h-[1.125rem] w-[1.125rem]" aria-hidden="true" />
            </button>
            <button
              type="button"
              aria-label={nextLabel}
              title={nextLabel}
              aria-keyshortcuts="]"
              aria-disabled={held || undefined}
              disabled={!place.nextId}
              onClick={() => step('next')}
              data-testid="invoice-next"
              className={ICON_BUTTON}
            >
              <ChevronDown className="h-[1.125rem] w-[1.125rem]" aria-hidden="true" />
            </button>
          </>
        ) : null}
      </nav>

      <div className="flex flex-wrap items-end gap-x-7 gap-y-2.5">
        <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 me-auto">
          <h1 ref={title} tabIndex={-1} className="min-w-0 text-title-lg text-ink focus:outline-none focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-info" data-testid="cockpit-title">
            {number ? (
              <>
                <bdi dir="ltr" className="num">
                  {number}
                </bdi>
                {supplier ? ` · ${supplier}` : null}
              </>
            ) : (
              fallbackTitle
            )}
          </h1>
          {look && word ? (
            look.pill ? (
              <span data-testid="invoice-state" data-tone={look.tone} className="inline-flex">
                <StatusChip
                  tone={look.tone === 'block' ? 'danger' : look.tone === 'warn' ? 'warn' : 'neutral'}
                  emphasis="subtle"
                  // Waiting: the neutral pill's own clock. A credit request: its icon, never green.
                  icon={look.icon === 'credit' ? <ReceiptText className="h-3.5 w-3.5" aria-hidden="true" /> : undefined}
                  label={word}
                />
              </span>
            ) : (
              <span data-testid="invoice-state" data-tone={look.tone} className="text-body-sm text-muted">
                {word}
              </span>
            )
          ) : null}
          {includedHref ? (
            <Link
              href={includedHref}
              data-testid="invoice-included-link"
              className={cn('inline-flex min-h-6 items-center text-sub font-medium text-primary underline-offset-4 hover:underline max-lg:min-h-11', FOCUS)}
            >
              {t('screen.header.includedLink')}
            </Link>
          ) : null}
        </div>

        <dl
          data-testid="invoice-facts"
          className="flex flex-wrap max-lg:grid max-lg:w-full max-lg:grid-cols-2 max-lg:gap-y-2.5 lg:[&>div+div]:border-s lg:[&>div+div]:border-line-rule lg:[&>div+div]:ps-[1.125rem] lg:[&>div:not(:last-child)]:pe-[1.125rem]"
        >
          {showMoney && facts.totalAgorot != null ? (
            <div data-testid="invoice-fact-total" className="grid">
              <dt className="whitespace-nowrap text-caption text-muted">{t('screen.header.facts.total')}</dt>
              <dd className="flex flex-wrap items-baseline gap-x-1.5 text-title-md text-ink">
                <Money agorot={facts.totalAgorot} context="line" />
                <small className="text-caption font-normal text-muted">{basisText('incl', locale)}</small>
              </dd>
            </div>
          ) : null}
          {invoiceDate ? (
            <div data-testid="invoice-fact-date" className="grid">
              <dt className="whitespace-nowrap text-caption text-muted">{t('screen.header.facts.date')}</dt>
              <dd className="text-body font-medium text-ink lg:leading-7">
                <bdi dir="ltr" className="num">
                  {invoiceDate}
                </bdi>
              </dd>
            </div>
          ) : null}
          {facts.payBy ? (
            <div data-testid="invoice-fact-pay-by" className="grid">
              <dt className="whitespace-nowrap text-caption text-muted">{t('screen.header.facts.payBy')}</dt>
              <dd className="flex flex-wrap items-baseline gap-x-1.5 text-body font-medium text-ink lg:leading-7">
                <bdi dir="ltr" className="num">
                  {facts.payBy.date}
                </bdi>
                {facts.payBy.remainder ? <small className="text-caption font-normal text-muted">{facts.payBy.remainder}</small> : null}
              </dd>
            </div>
          ) : null}
        </dl>
      </div>
    </div>
  );
}
