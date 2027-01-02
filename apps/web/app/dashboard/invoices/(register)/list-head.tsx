'use client';

import Link from 'next/link';
import { Search } from 'lucide-react';
import { LinkButton } from '@/lib/components';
import { cn } from '@/lib/components/cn';
import { DirIcon, Icon } from '@/lib/components/icon';
import { Input } from '@/lib/components/Input';
import { useLocale, useT } from '@/lib/i18n/client';
import { invoices } from '@/lib/i18n/messages/invoices';
import { wholeBases } from './gaps';
import type { HeadlineAction } from './headline';
import { OLDEST_MONTH_OFFSET } from './month';

/** With a modifier key the press is the browser's own: another tab, another window, a download. */
const isPlainClick = (e: React.MouseEvent) => e.button === 0 && !(e.ctrlKey || e.metaKey || e.shiftKey || e.altKey);

const STEPS = {
  prev: { by: -1, name: 'register.prevMonth', testId: 'register-prev-month', fk: 'month-prev' },
  next: { by: 1, name: 'register.nextMonth', testId: 'register-next-month', fk: 'month-next' },
} as const;

/**
 * An arrow of the month control. At the end of the range it stays the same link and leads nowhere:
 * if it went away, the focus of a person who steps with Enter would go with it.
 */
function MonthStep({ kind, monthOffset, hrefOf, onMonth }: { kind: keyof typeof STEPS } & Pick<ListHeadProps, 'monthOffset' | 'hrefOf' | 'onMonth'>) {
  const t = useT(invoices);
  const { by, name, testId, fk } = STEPS[kind];
  const to = monthOffset + by;
  const leads = to <= 0 && to >= OLDEST_MONTH_OFFSET;
  return (
    <Link
      href={hrefOf(leads ? to : monthOffset)}
      scroll={false}
      aria-label={t(name)}
      aria-disabled={leads ? undefined : true}
      data-testid={testId}
      data-fk={fk}
      onClick={(e) => {
        if (leads && !isPlainClick(e)) return;
        e.preventDefault();
        if (leads) onMonth(to);
      }}
      className={cn(
        'inline-flex size-8 shrink-0 items-center justify-center rounded-control transition-colors duration-micro ease-standard print:hidden',
        // A link gets no 44 px floor from the base layer, as a button does.
        'max-lg:min-h-11 max-lg:min-w-11 [@media(pointer:coarse)]:min-h-11 [@media(pointer:coarse)]:min-w-11',
        // Off: lighter than the kit's `text-subtle`, which nobody can tell from a live arrow (as the arrows of `DateField`).
        leads ? 'text-fg-secondary hover:bg-surface-hover hover:text-fg' : 'cursor-default text-line-strong forced-colors:text-[color:GrayText]',
      )}
    >
      <DirIcon kind={kind} />
    </Link>
  );
}

type MonthLinks = Pick<ListHeadProps, 'hrefOf' | 'onMonth'>;

/** A quiet link to another month, in words. */
function MonthLink({
  to,
  hrefOf,
  onMonth,
  testId,
  fk,
  className,
  children,
}: MonthLinks & { to: number; testId: string; fk: string; className?: string; children: React.ReactNode }) {
  return (
    <Link
      href={hrefOf(to)}
      scroll={false}
      data-testid={testId}
      data-fk={fk}
      onClick={(e) => {
        if (!isPlainClick(e)) return;
        e.preventDefault();
        onMonth(to);
      }}
      className={cn(
        'inline-flex min-h-6 items-center text-sub text-primary underline-offset-4 hover:underline max-lg:min-h-11 print:hidden [@media(pointer:coarse)]:min-h-11',
        className,
      )}
    >
      {children}
    </Link>
  );
}

/** Room for the longest name of the year ("ספטמבר", "September"): the arrows stay where they are pressed. */
const NAME_ROOM = 'box-content min-w-24 ltr:min-w-[6.75rem]';
/** On a phone the arrows are targets of their own, and only the name stands on the ground. */
const NAME_ON_PHONE = 'max-lg:rounded-control max-lg:bg-surface-sunken max-lg:px-2.5 max-lg:py-1';

export interface ListHeadProps {
  /** The month the arrows count from: the one shown, or the one on its way. */
  monthOffset: number;
  monthLabel: string;
  /** Opened on the previous month because this one is still empty: a way back to it is offered. */
  fellBack: boolean;
  /** Another month is on its way. */
  pending: boolean;
  /** The address of a month, for another tab too. */
  hrefOf: (monthOffset: number) => string;
  /** A plain click on a month's link, with the month's offset. */
  onMonth: (monthOffset: number) => void;
  /** Null when the month could not be read: there is nothing to search. */
  search: { value: string; onChange: (value: string) => void; ref: React.RefObject<HTMLInputElement | null> } | null;
}

/** The page's name, the month with the way to the previous and the next one, and the search. */
export function ListHead({ monthOffset, monthLabel, fellBack, pending, hrefOf, onMonth, search }: ListHeadProps) {
  const t = useT(invoices);
  return (
    // The arrows beside the name are taller than it: the row starts above, and the name stands where every page's does.
    <div className="-mt-1.5 flex flex-wrap items-center gap-x-3.5 gap-y-2 lg:-mt-0.5">
      <h1 tabIndex={-1} className="text-title-lg text-fg focus:outline-none">
        {t('register.title')}
      </h1>
      <div
        aria-busy={pending || undefined}
        className="inline-flex items-center gap-0.5 lg:gap-0 lg:rounded-control lg:bg-surface-sunken"
      >
        <MonthStep kind="prev" monthOffset={monthOffset} hrefOf={hrefOf} onMonth={onMonth} />
        <span data-testid="register-month" className={cn('whitespace-nowrap px-0.5 text-center text-body-sm text-fg-secondary', NAME_ROOM, NAME_ON_PHONE)}>
          {monthLabel}
        </span>
        <MonthStep kind="next" monthOffset={monthOffset} hrefOf={hrefOf} onMonth={onMonth} />
      </div>
      {fellBack ? (
        <MonthLink to={0} hrefOf={hrefOf} onMonth={onMonth} testId="register-prev-month-shown" fk="month-now" className="max-lg:basis-full">
          {t('register.currentMonth')}
        </MonthLink>
      ) : null}
      {search ? (
        // On paper only what was searched for: it says which rows these are.
        <div className={cn('relative ms-auto max-w-64 grow basis-40 max-lg:max-w-none max-lg:basis-full', search.value.trim() === '' && 'print:hidden')}>
          <Icon as={Search} className="pointer-events-none absolute start-3 top-1/2 -translate-y-1/2 text-fg-tertiary" />
          <Input
            ref={search.ref}
            type="search"
            value={search.value}
            onChange={(e) => search.onChange(e.target.value)}
            onKeyDown={(e) => {
              // The first Escape empties the field and stays in it.
              if (e.key !== 'Escape' || search.value === '') return;
              e.preventDefault();
              search.onChange('');
            }}
            placeholder={t('list.search.placeholder')}
            aria-label={t('list.search.labelAria')}
            enterKeyHint="search"
            autoComplete="off"
            data-testid="register-search"
            className="h-9 py-0 ps-9 text-body-sm max-lg:h-11 max-lg:text-body"
          />
        </div>
      ) : null}
    </div>
  );
}

export interface ListLeadProps extends MonthLinks {
  text: string;
  action: HeadlineAction;
  /** An earlier month still holds gaps that wait for the viewer. */
  earlier: { text: string; monthOffset: number } | null;
}

/** The one sentence that opens the page, its one button, and on the present month the way to an earlier one that still waits. */
export function ListLead({ text, action, earlier, hrefOf, onMonth }: ListLeadProps) {
  const t = useT(invoices);
  const locale = useLocale();
  return (
    <div
      data-testid="register-lead"
      className="mt-2.5 flex items-center gap-4 max-lg:flex-col max-lg:items-stretch max-lg:gap-3 lg:min-h-9"
    >
      <div className="min-w-0 flex-1">
        <p className="num text-title-md text-fg">{wholeBases(text, locale)}</p>
        {earlier ? (
          <MonthLink to={earlier.monthOffset} hrefOf={hrefOf} onMonth={onMonth} testId="register-earlier-month" fk="month-earlier">
            {earlier.text}
          </MonthLink>
        ) : null}
      </div>
      {action ? (
        <LinkButton
          href={action.href}
          variant={action.kind === 'decide' ? 'primary' : 'secondary'}
          className="shrink-0 whitespace-nowrap max-lg:min-h-11 print:hidden"
        >
          {t(action.kind === 'decide' ? 'list.actions.decide' : 'list.actions.toDesk')}
        </LinkButton>
      ) : null}
    </div>
  );
}
