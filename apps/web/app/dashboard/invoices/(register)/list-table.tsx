'use client';

import { memo } from 'react';
import { Button, LinkButton } from '@/lib/components/Button';
import { cnMerge as cn } from '@/lib/components/cn';
import { Money } from '@/lib/components/money/Money';
import { deskCopy, type Density } from '@/lib/components/table';
import type { PageWindow } from '@/lib/components/table/paging';
import { useLocale, useT } from '@/lib/i18n/client';
import type { Locale } from '@/lib/i18n/config';
import { components } from '@/lib/i18n/messages/components';
import { invoices } from '@/lib/i18n/messages/invoices';
import { createTranslator } from '@/lib/i18n/translate';
import { ddmmyyyy } from '@/lib/invoices/state';
import { basisText, openAmountText } from '@/lib/invoices/words';
import { columnHeads, type ColumnId } from './columns';
import { dueOf } from './due';
import { gapLines, gapParts, isGapOpen, knownTotal, stillOpenText, wholeBases, type ListTotals } from './gaps';
import { T } from './list-table-classes';
import type { RegisterRow, RowContext } from './model';
import { InvoiceState, Ltr, SupplierName } from './pieces';
import { asSentence, whoWords, type WhoWords } from './row-words';

export interface ListTableProps {
  /** The rows to draw: one page at a desk; on a phone the first eight, or all of them. */
  rows: readonly RegisterRow[];
  /** The index of `rows[0]` among all the rows shown. */
  firstIndex: number;
  /** Of every row shown, on all the pages. */
  totals: ListTotals;
  ctx: RowContext;
  columns: readonly ColumnId[];
  density: Density;
  /** The bookkeeper's dense table: the ₪ stands once, in the heads of the money columns. */
  figuresOnly: boolean;
  /** The row whose summary is open. */
  openId: string | null;
  /** The one row in the tab order. */
  tabStop: string | null;
  /** On a phone: draw the ninth row and on. */
  phoneAll: boolean;
  /** Another month is on its way. */
  busy: boolean;
  /** Why there may be no rows: a filter, a view with none, or (null) a month with none. */
  empty: 'filter' | 'view' | null;
  /** Where an invoice comes in, offered while the present month has none. */
  firstInvoice?: { label: string; href: string };
  onClearFilter: () => void;
  onWholeMonth: () => void;
  onRowClick: (row: RegisterRow, e: React.MouseEvent<HTMLElement>) => void;
  onRowFocus: (id: string) => void;
  onKeyDown: (e: React.KeyboardEvent<HTMLElement>) => void;
}

/** The cells that name their row to a screen reader, after the supplier's button (`-s`) and before the gap (`-g`). */
const NAMES_ROW: Partial<Record<ColumnId, string>> = { number: 'n', status: 't' };

/**
 * The month's invoices: a table at a desk, six-line rows on a phone, from the same cells. The table
 * parts say their role, because on a phone they are no longer drawn as a table.
 */
export function ListTable(props: ListTableProps) {
  const { rows, firstIndex, totals, ctx, columns, density, figuresOnly, openId, tabStop, phoneAll, busy } = props;
  const { locale } = ctx;
  const t = createTranslator(locale, invoices);
  if (rows.length === 0) return <Empty {...props} />;

  const open = openId != null;
  const has = (id: ColumnId) => columns.includes(id);
  const heads = columnHeads({ figuresOnly }, locale);
  const cellClass: Record<ColumnId, string> = {
    supplier: T.supplier,
    number: T.number(open),
    date: T.date(open),
    total: cn(T.total, figuresOnly && T.figuresOnly),
    due: T.due(open),
    status: T.status(open),
    who: T.who,
    gap: '',
  };
  return (
    <div className={T.wrap} aria-busy={busy || undefined}>
      <table role="table" data-dense={density === 'compact' ? '' : undefined} className={T.table(open, density === 'compact')}>
        <caption className="sr-only">{t('list.table.captionSr')}</caption>
        <thead role="rowgroup" className={T.thead}>
          <tr role="row">
            {columns.map((id) => (
              <th
                key={id}
                role="columnheader"
                scope="col"
                data-col={id}
                className={cn(columnClass(id, open), T.th, (id === 'total' || id === 'gap') && T.thNum)}
              >
                {id === 'total' || id === 'gap' ? (
                  <MoneyHead text={heads[id]} basis={basisText(id === 'total' ? 'incl' : 'excl', locale)} />
                ) : id === 'who' && open ? (
                  <>
                    <span className={T.headShort}>{t('list.table.whoShort')}</span>
                    <span className={T.headLong}>{heads[id]}</span>
                  </>
                ) : (
                  heads[id]
                )}
              </th>
            ))}
          </tr>
        </thead>
        <tbody role="rowgroup" className={cn(T.tbody, busy && T.busy)} data-focus="inset" onKeyDown={props.onKeyDown}>
          {rows.map((row, i) => (
            <tr
              key={row.id}
              role="row"
              tabIndex={row.id === tabStop ? 0 : -1}
              aria-current={row.id === openId ? 'true' : undefined}
              aria-labelledby={rowNameIds(row, has)}
              data-row=""
              data-row-id={row.id}
              data-index={firstIndex + i}
              className={cn(T.row(row.id === openId), !phoneAll && T.rowCut)}
              onMouseDown={(e) => {
                // The second press of a double click: the first one moved the rows, and this may be another. The focus
                // stays, on the same row too, whose name is a button. Its text can still be selected.
                if (e.detail > 1 && (row.id !== openId || (e.target as Element).closest('button'))) e.preventDefault();
              }}
              onClick={(e) => props.onRowClick(row, e)}
              onFocus={() => props.onRowFocus(row.id)}
            >
              {columns.map((id) => (
                <td
                  key={id}
                  id={NAMES_ROW[id] && `${row.id}-${NAMES_ROW[id]}`}
                  role="cell"
                  data-col={id}
                  className={cn(T.td(density), id === 'gap' && T.gap(!isGapOpen(row)), cellClass[id])}
                >
                  <CellContent id={id} row={row} ctx={ctx} open={open} foldNumber={has('number')} figuresOnly={figuresOnly} />
                </td>
              ))}
            </tr>
          ))}
        </tbody>
        <Foot totals={totals} columns={columns} locale={locale} open={open} dense={density === 'compact'} figuresOnly={figuresOnly} />
      </table>
    </div>
  );
}

/** The row's name: the supplier, the number, the state and the gap, as far as they are drawn. */
function rowNameIds(row: RegisterRow, has: (id: ColumnId) => boolean): string {
  const drawn = [
    's',
    row.invoiceNumber && has('number') && NAMES_ROW.number,
    has('status') && NAMES_ROW.status,
    gapParts(row) && has('gap') && 'g',
  ];
  return drawn.flatMap((part) => (part ? [`${row.id}-${part}`] : [])).join(' ');
}

/** What hides or widens a whole column: its head and its foot take it from the cells. */
function columnClass(id: ColumnId, open: boolean): string | undefined {
  switch (id) {
    case 'number':
      return T.number(open);
    case 'date':
      return T.date(open);
    case 'due':
      return T.due(open);
    case 'who':
      return T.who;
    default:
      return undefined;
  }
}

/** "סכום כולל מע״מ": the VAT basis, the end of the head, stands on its own line where the column is narrow. */
function MoneyHead({ text, basis }: { text: string; basis: string }) {
  const at = text.lastIndexOf(basis);
  if (at <= 0) return <>{text}</>;
  return (
    <>
      {`${text.slice(0, at).trimEnd()} `}
      <span className={T.headBasis}>{basis}</span>
    </>
  );
}

interface CellContentProps {
  id: ColumnId;
  row: RegisterRow;
  ctx: RowContext;
  open: boolean;
  /** The number also stands under the supplier, for a table with no room for its column. */
  foldNumber: boolean;
  figuresOnly: boolean;
}

/** An unknown total is an empty cell, never ₪0; a screen reader is told. */
function UnknownTotal({ locale }: { locale: Locale }) {
  return <span className="sr-only">{createTranslator(locale, components)('ds.money.unavailableShort')}</span>;
}

/** Kept while its invoice is the same: under a held arrow the look of two rows changes, not the words and ₪ of fifty. */
const CellContent = memo(function CellContent({ id, row, ctx, open, foldNumber, figuresOnly }: CellContentProps) {
  const { locale, timeZone } = ctx;
  const t = createTranslator(locale, invoices);
  switch (id) {
    case 'supplier':
      return (
        <>
          {/* A screen reader's way into the row; the row itself is the tab stop and hears the press. */}
          <button id={`${row.id}-s`} type="button" tabIndex={-1} className={cn(T.supplierName, T.supplierWeight(!row.holding))}>
            <SupplierName name={row.supplierName} locale={locale} />
          </button>
          {row.invoiceNumber && foldNumber ? (
            <span className={T.numberFold(open)}>
              <Ltr>{row.invoiceNumber}</Ltr>
            </span>
          ) : null}
        </>
      );
    case 'number':
      // No number: an empty cell at a desk, a word on a phone.
      return row.invoiceNumber ? <Ltr>{row.invoiceNumber}</Ltr> : <span className="lg:hidden">{t('needsLines.noNumber')}</span>;
    case 'date':
      return row.invoiceDate ? <Ltr>{ddmmyyyy(row.invoiceDate, locale, timeZone)}</Ltr> : null;
    case 'total': {
      const total = knownTotal(row);
      if (total == null) return <UnknownTotal locale={locale} />;
      return (
        <>
          <Money agorot={total} context="line" split />
          <span className={T.phoneLabel}>{` ${basisText('incl', locale)}`}</span>
        </>
      );
    }
    case 'due': {
      const due = dueOf(row, ctx);
      if (!due) return null;
      return (
        <>
          <span className="lg:hidden">{`${t('register.col.due')} `}</span>
          <Ltr>{due.date}</Ltr>
          {due.left ? <span className={T.dueLeft}>{` ${due.left}`}</span> : null}
        </>
      );
    }
    case 'status':
      return <InvoiceState row={row} locale={locale} />;
    case 'who':
      return <Who words={whoWords(row, ctx)} open={open} locale={locale} />;
    case 'gap': {
      const gap = gapParts(row);
      if (!gap) return null;
      const calm = !isGapOpen(row) && T.gapCalm;
      return (
        <>
          {gapLines(gap, locale).map((line) => (
            <span key={line.basis} className="block">
              <span className={cn(T.phoneLabel, calm)}>{`${line.label} `}</span>
              <span className={figuresOnly && !line.beside ? T.figuresOnly : undefined}>
                <Money agorot={line.agorot} context="line" split />
              </span>
              {line.beside ? <span className={cn(T.gapBasis, calm)}>{line.beside}</span> : null}
            </span>
          ))}
          {/* For the row's name: at a desk only the head says "לפני מע״מ", and it is not read with the row. */}
          <span id={`${row.id}-g`} hidden>
            {openAmountText(gap, locale)}
          </span>
        </>
      );
    }
  }
});

/** "אצל מי ולמה": with whom and how long, the reason, and what the invoice waits for; a quiet line for the rest. */
function Who({ words, open, locale }: { words: WhoWords | null; open: boolean; locale: Locale }) {
  switch (words?.kind) {
    case 'open':
      return (
        <>
          <span className={T.whoLine(words.mine)}>
            <b className={T.whoName(words.mine)}>{words.who}</b> <span className={T.whoWait}>· {words.wait}</span>
          </span>
          {words.reason ? <span className={T.whoReason(open)}>{wholeBases(asSentence(words.reason), locale)}</span> : null}
          {words.waiting ? <span className={T.whoReason(open)}>{words.waiting}</span> : null}
        </>
      );
    case 'decided':
      return (
        <>
          <span className={T.whoCalm}>{wholeBases(words.result, locale)}</span>
          <span className={T.whoReason(open)}>{[words.when, words.by].filter(Boolean).join(' · ')}</span>
        </>
      );
    case 'waiting':
      return <span className={T.whoCalm}>{words.text}</span>;
    default:
      return null;
  }
}

interface FootProps {
  totals: ListTotals;
  columns: readonly ColumnId[];
  locale: Locale;
  open: boolean;
  dense: boolean;
  figuresOnly: boolean;
}

/** The sums of every row shown, on all the pages: the total, the gaps by VAT basis and what is still open of them. */
function Foot({ totals, columns, locale, open, dense, figuresOnly }: FootProps) {
  const t = createTranslator(locale, invoices);
  const has = (id: ColumnId) => columns.includes(id);
  const base = T.footCell(dense);
  // "פתוח ₪296.00" fits under the sum; a sentence that names a VAT basis needs the empty cell beside it.
  const beside = totals.open.incl !== 0 || totals.open.vat !== 0;
  const stillOpen = wholeBases(stillOpenText(totals, locale, true) ?? '', locale);
  const stillOpenOnPhone = wholeBases(stillOpenText(totals, locale, false) ?? '', locale);

  const cell = (id: ColumnId) => {
    switch (id) {
      case 'supplier':
        return (
          <td key={id} role="cell" className={cn(base, T.footFirst)}>
            <span className={T.footLabel(open, { number: has('number'), date: has('date') })}>{t('list.foot.total', { count: totals.count })}</span>
          </td>
        );
      case 'total':
        return (
          <td key={id} role="cell" data-totals-cell={id} className={cn(base, T.footNum, figuresOnly && T.figuresOnly)}>
            {totals.totalAgorot == null ? (
              <UnknownTotal locale={locale} />
            ) : (
              <>
                <Money agorot={totals.totalAgorot} context="line" split />
                <span className={T.phoneLabel}>{` ${basisText('incl', locale)}`}</span>
              </>
            )}
          </td>
        );
      case 'gap':
        return (
          <td key={id} role="cell" data-totals-cell={id} className={cn(base, T.footNum, T.footGap)}>
            {gapLines(totals.gap, locale).map((line) => (
              <span key={line.basis} className={line.beside ? T.footSmall : 'block'}>
                <span className={T.phoneLabel}>{`${line.label} `}</span>
                <span className={figuresOnly && !line.beside ? T.figuresOnly : undefined}>
                  <Money agorot={line.agorot} context="line" split />
                </span>
                {/* In a narrow column it goes under its amount as one: no line holds "מע״מ" alone. */}
                {line.beside ? <span className="max-lg:hidden">{` ${line.beside.replaceAll(' ', '\u00a0')}`}</span> : null}
              </span>
            ))}
            {stillOpen && !beside ? <span className={cn(T.footOpen, 'max-lg:hidden')}>{stillOpen}</span> : null}
            {stillOpenOnPhone ? <span className={cn(T.footOpen, 'lg:hidden')}>{stillOpenOnPhone}</span> : null}
          </td>
        );
      case 'who':
        return (
          <td key={id} role="cell" className={cn(base, T.who, T.footWho(dense), 'max-lg:hidden')}>
            {beside && has('gap') ? stillOpen : null}
          </td>
        );
      default:
        // An empty cell keeps the double line whole; on a phone it is not drawn.
        return <td key={id} role="cell" className={cn(base, columnClass(id, open), 'max-lg:hidden')} />;
    }
  };

  return (
    <tfoot role="rowgroup" className={T.tfoot}>
      <tr role="row" className={T.footRow} data-totals="">
        {columns.map(cell)}
      </tr>
    </tfoot>
  );
}

/** No rows: why, and the way back. */
function Empty({ empty, firstInvoice, ctx, onClearFilter, onWholeMonth }: Pick<ListTableProps, 'empty' | 'firstInvoice' | 'ctx' | 'onClearFilter' | 'onWholeMonth'>) {
  const t = createTranslator(ctx.locale, invoices);
  return (
    <div className="mt-3 flex flex-col items-start gap-3 border-t border-line-rule py-6">
      <p className="text-body-sm text-fg-secondary">{t(empty === 'filter' ? 'list.empty.noMatch' : 'list.empty.nothing')}</p>
      {empty === 'filter' ? (
        <Button variant="secondary" size="sm" className="max-lg:min-h-11" onClick={onClearFilter}>
          {t('list.actions.clearFilter')}
        </Button>
      ) : empty === 'view' ? (
        <Button variant="secondary" size="sm" className="max-lg:min-h-11" data-fk="whole-month" onClick={onWholeMonth}>
          {t('list.actions.wholeMonth')}
        </Button>
      ) : firstInvoice ? (
        <LinkButton variant="secondary" size="sm" className="max-lg:min-h-11" href={firstInvoice.href}>
          {firstInvoice.label}
        </LinkButton>
      ) : null}
    </div>
  );
}

export interface ShowAllProps {
  buttonRef: React.RefObject<HTMLButtonElement | null>;
  total: number;
  open: boolean;
  onToggle: () => void;
}

/** Phone only: "הציגו את כל N" and "הציגו פחות". */
export function ShowAll({ buttonRef, total, open, onToggle }: ShowAllProps) {
  const t = useT(invoices);
  return (
    // The shared button hands its `ref` on (React 19), but its type does not name it: a spread needs no cast.
    <Button {...{ ref: buttonRef }} variant="secondary" className={T.showAll} data-testid="register-show-all" onClick={onToggle}>
      {open ? t('list.actions.showLess') : t('list.actions.showAll', { total })}
    </Button>
  );
}

export interface PagerProps {
  page: PageWindow;
  total: number;
  onPage: (page: number) => void;
}

/** Desk only: the pages of a month with more than fifty rows. A step that leads nowhere stays in place, so the focus does too. */
export function Pager({ page, total, onPage }: PagerProps) {
  const copy = deskCopy(useLocale());
  const step = (to: number, word: string) => {
    const off = to < 1 || to > page.pages;
    return (
      <Button
        variant="secondary"
        size="sm"
        aria-disabled={off || undefined}
        className={off ? T.pagerOff : undefined}
        onClick={off ? undefined : () => onPage(to)}
      >
        {word}
      </Button>
    );
  };
  return (
    <div className={T.pager}>
      <p data-table-showing="" className="num">
        {copy.showing(page.from, page.to, total)}
      </p>
      <nav aria-label={copy.pager} className="flex items-center gap-1">
        {step(page.page - 1, copy.prev)}
        <span className="num px-2">
          {page.page}/{page.pages}
        </span>
        {step(page.page + 1, copy.next)}
      </nav>
    </div>
  );
}
