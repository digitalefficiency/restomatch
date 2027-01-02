'use client';

import { Fragment } from 'react';
import Link from 'next/link';
import { ClipboardList, FileWarning } from 'lucide-react';
import { Banner, Button, EmptyState, Icon, LinkButton, StatusChip } from '@/lib/components';
import { cn } from '@/lib/components/cn';
import { useLocale, useT } from '@/lib/i18n/client';
import { formatNumber } from '@/lib/i18n/format';
import { invoices } from '@/lib/i18n/messages/invoices';
import { originalProps } from '@/lib/i18n/original';
import type { ViewParam } from '@/lib/invoices/places';
import { INBOX_HREF, unreadHref } from './links';
import { Ltr } from './pieces';

/** `?view=lines`: the invoices that wait for a person (`invoices.needsLines`), in the words of `read-month.ts`. No ₪. */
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

type Offer = Pick<MoreListsProps, 'more' | 'view'>;

/** Gone once nothing waits in it, unless it is the list on the screen. A list that could not be read is still offered. */
const offersLines = ({ more, view }: Offer): boolean => more.lines !== 0 || view === 'lines';

/** Whether `MoreListsGroup` draws anything. */
export const offersMoreLists = (offer: Offer): boolean => offersLines(offer) || offer.more.intake != null;

function ListButton({ list, count, view, onView }: { list: 'lines' | 'intake'; count: number | null } & Omit<MoreListsProps, 'more'>) {
  const t = useT(invoices);
  const locale = useLocale();
  const shown = view === list;
  return (
    <button
      type="button"
      data-fk={`extra-${list}`}
      aria-pressed={shown}
      onClick={() => onView(shown ? null : list)}
      className={cn(
        'inline-flex min-h-8 items-center gap-1.5 rounded-control px-2 text-sub font-medium transition-colors duration-micro hover:bg-surface-sunken max-lg:min-h-11 [@media(pointer:coarse)]:min-h-11',
        shown ? 'bg-surface-sunken text-fg' : 'text-fg-secondary',
      )}
    >
      {`${t(`register.tabs.${list}`)} `}
      {count == null ? null : <Ltr className="font-normal text-fg-tertiary">{formatNumber(count, locale)}</Ltr>}
    </button>
  );
}

/** The buttons of the two lists that are not a place of the month, the same in the bar and above the lists. */
export function MoreListsGroup({ more, view, onView }: MoreListsProps) {
  const t = useT(invoices);
  if (!offersMoreLists({ more, view })) return null;
  return (
    // The buttons' side padding hangs outside the line: their words stand on its edge.
    <div
      role="group"
      aria-label={t('list.more.groupSr')}
      className="-ms-2 flex flex-wrap items-center gap-1 max-lg:order-last max-lg:basis-full print:hidden"
    >
      {offersLines({ more, view }) ? <ListButton list="lines" count={more.lines} view={view} onView={onView} /> : null}
      {more.intake ? <ListButton list="intake" count={more.intake.count} view={view} onView={onView} /> : null}
    </div>
  );
}

/**
 * A read that failed, with its retry: there is nothing to show, or (`older`) what is on screen could not be read
 * again and may be from before a gap was decided.
 */
export function NotRead({ older = false, onRetry, className }: { older?: boolean; onRetry: () => void; className?: string }) {
  const t = useT(invoices);
  return (
    <Banner
      tone={older ? 'neutral' : 'danger'}
      title={t(older ? 'list.older' : 'register.error')}
      className={className}
      action={
        <Button variant="secondary" size="sm" className="max-lg:min-h-11 print:hidden" onClick={onRetry}>
          {t('register.retry')}
        </Button>
      }
    />
  );
}

export interface ExtraViewProps {
  view: 'lines' | 'intake';
  /** Null when they could not be read. */
  lines: LinesView | null;
  /** What is on screen could not be read again. */
  older: boolean;
  more: MoreLists;
  onView: (view: ViewParam | null) => void;
  onRetry: () => void;
}

/** The two lists that are not a place of the month: invoices to complete, and documents that came in. */
export function ExtraView({ view, lines, older, more, onView, onRetry }: ExtraViewProps) {
  const t = useT(invoices);
  return (
    <>
      {/* As high as the month's own head, so the title stays where it was. */}
      <div className="-mt-1.5 flex min-h-11 flex-wrap items-center gap-x-2 lg:-mt-0.5 lg:min-h-9">
        <h1 tabIndex={-1} className="text-title-lg text-fg focus:outline-none">
          {t('register.title')}
        </h1>
        <Button variant="tertiary" size="sm" data-fk="whole-month" className="max-lg:min-h-11 print:hidden" onClick={() => onView(null)}>
          {t('list.actions.wholeMonth')}
        </Button>
      </div>
      <div className="mt-3">
        <MoreListsGroup more={more} view={view} onView={onView} />
      </div>
      {older ? <NotRead older onRetry={onRetry} className="mt-3" /> : null}
      <div className="mt-3">
        {view === 'intake' ? (
          <>
            <p className="text-body-sm text-fg-secondary">{t('register.intakeHint')}</p>
            <LinkButton variant="secondary" href={INBOX_HREF} className="mt-3 max-lg:min-h-11">
              {t('register.intakeCta')}
            </LinkButton>
          </>
        ) : !lines ? (
          <NotRead onRetry={onRetry} />
        ) : lines.rows.length === 0 ? (
          <div data-testid="register-lines-empty">
            <EmptyState variant="inline" align="start" title={t('needsLines.empty')} description={t('needsLines.emptyBody')} />
          </div>
        ) : (
          <ul aria-label={t('needsLines.caption')} data-testid="register-lines" data-focus="inset" className="border-t border-line-rule">
            {lines.rows.map((row) => (
              <LinesRow key={row.id} row={row} />
            ))}
          </ul>
        )}
      </div>
    </>
  );
}

/** A reason is a whole sentence: it wraps inside its chip rather than push the page sideways. */
const REASON_CHIP = 'py-0.5 text-start [overflow-wrap:anywhere]';

/** On a phone the reasons stand under the name; at a desk in a column of their own, in line from row to row (the last one has a set width). */
const LINES_ROW = cn(
  'grid min-h-11 grid-cols-[auto_minmax(0,1fr)_auto] items-start gap-x-3 py-2.5 transition-colors duration-micro hover:bg-surface-sunken',
  'lg:grid-cols-[auto_minmax(0,2fr)_minmax(0,3fr)_7.5rem] lg:items-center lg:px-2 lg:py-2',
);

/** One invoice to complete: who and which, why it waits, and what a press does. The whole row is the link. */
function LinesRow({ row }: { row: LinesView['rows'][number] }) {
  return (
    <li className="border-b border-line-rule">
      <Link href={unreadHref(row.id)} data-testid="register-lines-row" className={LINES_ROW}>
        <Icon as={row.held ? ClipboardList : FileWarning} className={cn('max-lg:mt-0.5', row.held ? 'text-fg-tertiary' : 'text-warn')} />
        <span className="min-w-0 [overflow-wrap:anywhere]">
          {/* The line is the screen's and only the letters are the name's: a Hebrew name stays at the start in English. */}
          <span className="block text-row-title text-fg">
            <bdi {...originalProps(row.supplier)}>{row.supplier}</bdi>
          </span>
          <span className="num block text-row-sub text-fg-secondary">
            {row.meta.split(' · ').map((part, i) => (
              <Fragment key={i}>
                {i > 0 ? ' · ' : null}
                <Ltr>{part}</Ltr>
              </Fragment>
            ))}
          </span>
        </span>
        <span className="flex min-w-0 flex-wrap gap-1 max-lg:col-span-2 max-lg:col-start-2 max-lg:row-start-2 max-lg:mt-1.5">
          {row.reason ? <StatusChip tone="warn" emphasis="bold" label={row.reason} className={REASON_CHIP} /> : null}
          {row.chips.length > 0 ? (
            <span data-testid="register-lines-reasons" className="flex min-w-0 flex-wrap gap-1">
              {row.chips.map((chip) => (
                <StatusChip key={chip} tone="neutral" emphasis="subtle" shape="control" icon={null} label={chip} className={REASON_CHIP} />
              ))}
            </span>
          ) : null}
        </span>
        <span className="whitespace-nowrap text-end text-sub font-medium text-primary max-lg:col-start-3 max-lg:row-start-1">{row.open}</span>
      </Link>
    </li>
  );
}
