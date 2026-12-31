'use client';

import { Fragment, useEffect, useRef } from 'react';
import Link from 'next/link';
import { X } from 'lucide-react';
import { Button, DirIcon, Icon, IconButton, LinkButton, Money, Sheet, Skeleton } from '@/lib/components';
import { cn } from '@/lib/components/cn';
import { splitMoney } from '@/lib/components/money/format';
import { MONEY_QUIET } from '@/lib/components/tone';
import type { Locale } from '@/lib/i18n/config';
import { useT } from '@/lib/i18n/client';
import { invoices } from '@/lib/i18n/messages/invoices';
import { originalProps } from '@/lib/i18n/original';
import { ddmmyyyy } from '@/lib/invoices/state';
import { basisText } from '@/lib/invoices/words';
import { trpc } from '@/lib/trpc/client';
import { dueOf } from './due';
import { knownTotal } from './gaps';
import type { RegisterRow, RowContext } from './model';
import { NotRead } from './other-views';
import { InvoiceState, Ltr, SupplierName } from './pieces';
import { storyOf, type NoteLine, type Read, type StoryAction } from './summary-view';

/**
 * INV-02 · the summary of one invoice (SPEC §3.7), read-only: beside the table at a desk, in a sheet
 * on a phone. What it says is `summary-view.ts`; here it is drawn, once for both forms.
 */

export interface SummaryProps {
  row: RegisterRow;
  ctx: RowContext;
  /** The invoice's page, with the way back to this list. */
  invoiceHref: string;
  /** The row has stood open for a moment: its details may be read (a held arrow only passes it). */
  read: boolean;
  /** The list is being read again: the row may change in a moment. */
  reading: boolean;
  /** The pane's title: where Enter puts the focus. The sheet focuses its own. */
  headingRef: React.RefObject<HTMLHeadingElement | null>;
  /** Reads the list again: the row itself is out of date. */
  onRefresh: () => void;
  onClose: () => void;
}

/** "SH-24121 · ירקות השרון" */
function InvoiceName({ row, ctx }: Pick<SummaryProps, 'row' | 'ctx'>) {
  const t = useT(invoices);
  return (
    <>
      {row.invoiceNumber ? <Ltr>{row.invoiceNumber}</Ltr> : t('needsLines.noNumber')}
      {' · '}
      <SupplierName name={row.supplierName} locale={ctx.locale} />
    </>
  );
}

function Fact({ name, children }: { name: string; children: React.ReactNode }) {
  return (
    <div className="flex items-baseline justify-between gap-3">
      <dt className="text-sub text-fg-secondary">{name}</dt>
      <dd className="text-body-sm font-medium text-fg">{children}</dd>
    </div>
  );
}

/** The small ₪ of `<Money split>`. */
const GLYPH = 'text-[length:max(0.74em,var(--fs-caption))] font-normal';

/** One line of the gap's calculation. The result of "3 ק״ג × ₪12.90 = ₪38.70 לפני מע״מ" stands out, drawn as `<Money split>` draws. */
function Figure({ text, locale }: { text: string; locale: Locale }) {
  const basis = basisText('excl', locale);
  const equals = text.lastIndexOf('=') + 1;
  const amount = equals > 0 && text.endsWith(basis) ? text.slice(equals, -basis.length).trim() : null;
  return (
    <p className="num text-sub text-fg-secondary">
      {amount ? (
        <>
          {`${text.slice(0, equals)} `}
          <bdi className="whitespace-nowrap text-metric-sm leading-none text-fg">
            {splitMoney(amount, 2).map((part, i) =>
              part.kind === 'text' ? (
                part.text
              ) : (
                <span key={i} data-money={part.kind === 'glyph' ? 'cur' : 'dec'} className={cn(MONEY_QUIET, part.kind === 'glyph' && GLYPH)}>
                  {part.text}
                </span>
              ),
            )}
          </bdi>{' '}
          <span className="text-caption">{basis}</span>
        </>
      ) : (
        text
      )}
    </p>
  );
}

/** What was decided or what the invoice waits for. A decision is two lines, its result and then when and by whom. */
function Notes({ notes }: { notes: readonly NoteLine[] }) {
  return notes.map(({ parts, result }, i) => (
    <p key={i} className={cn('num text-sub text-fg-secondary', !notes[i - 1]?.result && 'mt-2 first:mt-0')}>
      {parts.map((part, j) => (
        <Fragment key={j}>
          {j > 0 ? ' · ' : null}
          <bdi className={result && j === 0 ? 'font-medium text-fg' : undefined} {...originalProps(part)}>
            {part}
          </bdi>
        </Fragment>
      ))}
    </p>
  ));
}

/** 44 px on a phone. In a low window the focused control scrolls clear of the link that stands at the pane's foot. */
const CONTROL = 'scroll-mb-20 max-lg:min-h-11';

const ACTION_WORD = { decide: 'list.actions.decide', desk: 'list.actions.toDesk', page: 'pageQuestion.cta' } as const;

function Action({ action }: { action: StoryAction }) {
  const t = useT(invoices);
  if (action.kind === 'theirs') {
    return <p className="mt-3 rounded-control bg-surface-sunken px-2.5 py-2 text-sub text-fg-secondary">{action.text}</p>;
  }
  return (
    <div className="mt-3 flex">
      <LinkButton href={action.href} variant="secondary" size="sm" className={CONTROL}>
        {t(ACTION_WORD[action.kind])}
      </LinkButton>
    </div>
  );
}

/** How many lines are still to come, as far as the row tells. */
function linesToCome({ holding, lastDecision, consolidated, state }: RegisterRow, line: string | null): number {
  if (holding) return 3 + (line ? 0 : 2) + (holding.openCount > 1 ? 1 : 0) + (lastDecision ? 2 : 0);
  if (consolidated) return 3;
  return state === 'clean' && !lastDecision ? 1 : 2;
}

/** A bar in the place of every line that is still read, so that nothing moves when they come. */
function StillRead({ row, line }: { row: RegisterRow; line: string | null }) {
  return (
    <div aria-busy="true" className={cn('grid', row.holding || row.lastDecision ? 'gap-1' : 'gap-3')}>
      {Array.from({ length: linesToCome(row, line) }, (_, i) => (
        <div key={i} className="flex h-[1.125rem] items-center">
          <Skeleton variant="text" delayed className="motion-essential h-3 motion-reduce:duration-0" />
        </div>
      ))}
    </div>
  );
}

type Query<T> = { data: T | undefined; isError: boolean; fetchStatus: 'fetching' | 'paused' | 'idle' };
/** It failed, or it waits for a network: neither is "still reading". */
const isStuck = ({ isError, fetchStatus }: Query<unknown>) => isError || fetchStatus === 'paused';
const readOf = <T,>(query: Query<T>): Read<T> => query.data ?? (isStuck(query) ? 'failed' : 'loading');

type BodyProps = Pick<SummaryProps, 'row' | 'ctx' | 'read' | 'reading' | 'onRefresh'> & { focusTitle: () => void; saysOlder?: boolean };

/** Everything under the title but the link to the invoice. `focusTitle`: "נסו שוב" goes away once pressed, and the focus not with it. */
function SummaryBody({ row, ctx, read, reading, onRefresh, focusTitle, saysOlder = false }: BodyProps) {
  const t = useT(invoices);
  const { locale, timeZone } = ctx;
  const detail = trpc.invoices.detail.useQuery({ invoiceId: row.id }, { enabled: read });
  const queue = trpc.approvals.myQueue.useQuery({ scope: 'all', invoiceIds: [row.id] }, { enabled: read && row.holding != null });
  const story = storyOf({ row, ctx, queue: readOf(queue), detail: readOf(detail), reading });
  const total = knownTotal(row);
  const due = dueOf(row, ctx);
  const retry = () => {
    focusTitle();
    if (isStuck(detail)) void detail.refetch();
    // All of it was read, and the row's gap was not in the queue: the row is old (it was decided a moment ago), or the queue is.
    const both = !isStuck(detail) && !isStuck(queue);
    if (both) onRefresh();
    if (both || isStuck(queue)) void queue.refetch();
  };
  return (
    <>
      {/* Its own live region: under an open sheet the shell's are inert. */}
      <p role="status" className="sr-only">
        {[saysOlder && t('list.older'), story.missing === 'failed' && t('cockpit.loadError')].filter(Boolean).join(' ')}
      </p>
      {/* As high with a quiet word as with a pill: from one invoice to the next only the words change. */}
      <div className="mt-2.5 flex min-h-[1.375rem] flex-wrap items-center gap-x-2.5 gap-y-1">
        <InvoiceState row={row} locale={locale} />
        {row.invoiceDate ? <Ltr className="text-sub text-fg-secondary">{ddmmyyyy(row.invoiceDate, locale, timeZone)}</Ltr> : null}
      </div>
      {total != null || due ? (
        <dl className="mt-3 grid gap-1.5 border-y border-line-rule py-2.5">
          {total != null ? (
            <Fact name={t('list.summary.total')}>
              <Money agorot={total} context="line" split />
            </Fact>
          ) : null}
          {due ? (
            <Fact name={t('register.col.due')}>
              <Ltr>{due.date}</Ltr>
              {due.left ? <span className="text-caption font-normal text-fg-secondary"> · {due.left}</span> : null}
            </Fact>
          ) : null}
        </dl>
      ) : null}
      <div className="mt-3 grid grid-cols-1 gap-1 empty:hidden">
        {story.line ? <p className="text-body-sm font-medium text-fg">{story.line}</p> : null}
        {story.about ? (
          <p className="text-sub text-fg-secondary">
            <span className="font-medium text-fg">{story.about.kind}</span>
            {story.about.item ? (
              <>
                {' · '}
                <bdi {...originalProps(story.about.item)}>{story.about.item}</bdi>
              </>
            ) : null}
          </p>
        ) : null}
        {story.figures.map((text) => (
          <Figure key={text} text={text} locale={locale} />
        ))}
        {/* What is still read stands before the notes that are known. */}
        {story.missing === 'loading' ? <StillRead row={row} line={story.line} /> : null}
        <Notes notes={story.notes} />
        {story.missing === 'failed' ? (
          <div className="flex flex-wrap items-center">
            <p className="text-sub text-fg-secondary">{t('cockpit.loadError')}</p>
            <Button variant="tertiary" size="sm" className={CONTROL} onClick={retry}>
              {t('register.retry')}
            </Button>
          </div>
        ) : null}
      </div>
      {story.action ? <Action action={story.action} /> : null}
    </>
  );
}

/** The summary's only link to an invoice, and with that the first of the page that leads back to this list. */
function OpenInvoice({ href, read }: { href: string; read: boolean }) {
  const t = useT(invoices);
  return (
    <Link
      href={href}
      // A row that a held arrow only passes asks the server for nothing, its page neither.
      prefetch={read ? undefined : false}
      className="inline-flex min-h-6 items-center gap-1 text-body-sm font-medium text-primary underline-offset-4 hover:underline max-lg:min-h-11 [@media(pointer:coarse)]:min-h-11"
    >
      {t('register.open')}
      <DirIcon kind="next" size="caption" />
    </Link>
  );
}

/** The second press of a double click on a row comes down on the summary that the first one opened: it presses nothing there. */
function notTwice(e: React.MouseEvent) {
  if (e.detail < 2) return;
  e.preventDefault();
  e.stopPropagation();
}

/** At a desk: the summary beside the table, from the shell's header to the foot of the window. */
export function SummaryPane({ row, ctx, invoiceHref, read, reading, headingRef, onRefresh, onClose }: SummaryProps) {
  const t = useT(invoices);
  const pressed = useRef(false);
  return (
    <section
      aria-label={t('list.summary.aria.title')}
      tabIndex={-1}
      onClickCapture={notTwice}
      onMouseDownCapture={(e) => {
        // Nor does that press take the focus from the row. A double click that began here selects a word.
        if (e.detail < 2) pressed.current = true;
        else if (!pressed.current) e.preventDefault();
      }}
      // It ends at the window's edge, over the padding of the page's column. Where the window is wider than the column (1,600 px
      // beside the side menu, 248 px of it or a rail of 64) it ends with the column, as the approvals desk does.
      // Not on paper: a wide sheet of paper is a desk too, and there the list needs the room.
      className="-me-8 ms-4 w-80 shrink-0 border-s border-line-rule bg-surface focus:outline-none max-lg:hidden lg:mb-[calc(-2rem-2rem/var(--text-zoom,1))] min-[1849px]:me-0 min-[1849px]:border-e [[data-rail=on]_&]:min-[1665px]:me-0 [[data-rail=on]_&]:min-[1665px]:border-e print:hidden"
    >
      <div
        data-testid="invoice-summary"
        className="sticky top-[calc(var(--rm-header-h)/var(--text-zoom,1))] flex h-[calc((100dvh-var(--rm-header-h)-var(--consent-h,0px))/var(--text-zoom,1))] flex-col"
      >
        <div className="min-h-0 flex-1 overflow-y-auto break-words px-5 pt-4">
          <div className="flex items-start gap-2">
            <h2 ref={headingRef} tabIndex={-1} className="min-w-0 flex-1 pt-1.5 text-title-sm text-fg">
              <InvoiceName row={row} ctx={ctx} />
            </h2>
            <IconButton label={t('list.summary.aria.close')} icon={<Icon as={X} size="bar" />} className="-me-2" onClick={onClose} />
          </div>
          <SummaryBody
            row={row}
            ctx={ctx}
            read={read}
            reading={reading}
            onRefresh={onRefresh}
            focusTitle={() => headingRef.current?.focus()}
          />
        </div>
        {/* Under a banner of the shell the box starts lower and its foot is below the window's: the link stays in sight. */}
        <p className="sticky bottom-[calc(var(--consent-h,0px)/var(--text-zoom,1))] bg-surface px-5 pb-5 pt-5">
          <OpenInvoice href={invoiceHref} read={read} />
        </p>
      </div>
    </section>
  );
}

export interface SummarySheetProps {
  /** Null keeps the sheet closed. */
  summary: SummaryProps | null;
  /** The list could not be read again. Its own line says so above the rows, behind the sheet, and the shell's live region is still. */
  older: boolean;
  /** "נסו שוב" waits for its answer. */
  busy: boolean;
  onClose: () => void;
}

/** On a phone: the same summary in a sheet. */
export function SummarySheet({ summary, older, busy, onClose }: SummarySheetProps) {
  const t = useT(invoices);
  const title = useRef<HTMLSpanElement>(null);
  const id = summary?.row.id ?? null;
  const focusTitle = () => title.current?.closest('h2')?.focus();
  // The sheet has opened by now (a child's effect runs first), with the focus on its handle: a screen reader hears the invoice instead.
  useEffect(() => {
    const heading = title.current?.closest('h2');
    if (!id || !heading) return;
    heading.tabIndex = -1;
    heading.focus({ preventScroll: true });
    // This sheet keeps its height: the handle, the button before the title, is there for a pull down, and is no button for the
    // keyboard or a screen reader.
    const handle = heading.closest('dialog')?.querySelector('button');
    if (!handle || !(handle.compareDocumentPosition(heading) & Node.DOCUMENT_POSITION_FOLLOWING)) return;
    handle.setAttribute('tabindex', '-1');
    handle.setAttribute('aria-hidden', 'true');
  }, [id]);
  // A finger on the sheet would scroll the list behind it, and the tapped row out of sight.
  const isOpen = id != null;
  useEffect(() => {
    if (!isOpen) return;
    const page = document.documentElement.style;
    page.overflow = 'hidden';
    page.scrollbarGutter = 'stable'; // a narrow window at a desk keeps its width without its scroll bar
    return () => {
      page.overflow = '';
      page.scrollbarGutter = '';
    };
  }, [isOpen]);
  const downAt = useRef(0);
  return (
    // Around the sheet and not in it: the second tap mostly comes down on the dimmed ground, which closes the sheet.
    <div
      onClickCapture={notTwice}
      onPointerDownCapture={(e) => {
        downAt.current = e.clientY;
      }}
      // To the sheet a tap on the handle, or a pull up, means "taller", and the next pull down only "smaller" again.
      onPointerUpCapture={(e) => {
        if (e.clientY - downAt.current <= 80) e.stopPropagation();
      }}
      className="contents"
    >
      <Sheet
        open={summary != null}
        onClose={onClose}
        detent="auto"
        // The tapped row stays in sight above it, unless the window is so low (a phone on its side, a page zoomed in) that nothing
        // could be read then. (Large text enlarges what it measures too.) And it keeps the height of its text when the handle is
        // tapped: if it grew, the same tap would press what comes to stand under the finger.
        className="!h-auto !max-h-[max(min(calc(72dvh/var(--text-zoom,1)),calc(100dvh/var(--text-zoom,1)-233px)),min(20rem,calc(100dvh/var(--text-zoom,1)-0.75rem)))] forced-colors:border"
        title={
          summary ? (
            <span ref={title} className="break-words">
              <span className="sr-only">{t('list.summary.aria.title')}: </span>
              <InvoiceName row={summary.row} ctx={summary.ctx} />
            </span>
          ) : null
        }
      >
        {summary ? (
          <div
            key={id}
            data-testid="invoice-summary"
            className={cn('break-words pb-[env(safe-area-inset-bottom)]', busy && 'opacity-60')}
          >
            {older ? (
              <NotRead
                older
                className="mt-2.5"
                onRetry={() => {
                  focusTitle();
                  summary.onRefresh();
                }}
              />
            ) : null}
            {/* Not while it is read again: said once more if that fails too. */}
            <SummaryBody {...summary} focusTitle={focusTitle} saysOlder={older && !busy} />
            <p className="pt-5">
              <OpenInvoice href={summary.invoiceHref} read={summary.read} />
            </p>
          </div>
        ) : null}
      </Sheet>
    </div>
  );
}
