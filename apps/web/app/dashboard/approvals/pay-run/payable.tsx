import { Money, cn } from '@/lib/components';
import { NUM_ALIGN } from '@/lib/components/money/format';
import { StatusDot } from '@/lib/components/feedback';
import { allUnknown, type PayableRow } from './model';
import { DueCell, InvoiceNumber, SupplierName } from './rows';
import { RowCheck } from './selection';
import { decidedToday, dueText, markText, noteText, totalText, type Ctx } from './text';

/**
 * INV-03 · "ניתן לשלם": one table in due-date order with a totals row (SPEC §6.4). Today's five due
 * sections go as headings; every row keeps its due date and its notices. The bookkeeper's compact
 * rows at a desk carry ₪ once, in the column head (`symbol="header"`); everyone else gets ₪
 * beside every amount, and a phone always does. A row decided today is tinted grey.
 */
export function PayableTable({
  rows,
  totalAgorot,
  count,
  figuresOnly,
  marking,
  inFile,
  ctx,
  supplierOf,
}: {
  rows: PayableRow[];
  totalAgorot: number;
  /** `payRun.list`'s own payable count. */
  count: number;
  /** The bookkeeper's compact table at a desk: ₪ once in the amount's head, figures alone in the cells. */
  figuresOnly: boolean;
  /** "סימון כשולם" is on: a row this viewer may not mark says so. Every row can be picked, for the export. */
  marking: boolean;
  /** Invoices in a bank file that waits for its mark, and what their row says: nobody pays them another way. */
  inFile?: { ids: ReadonlySet<string>; text: string };
  ctx: Ctx;
  supplierOf: (row: PayableRow) => string;
}) {
  const { t, locale } = ctx;
  const items = rows.map((p) => ({ p, due: dueText(p.row, ctx), note: noteText(p, ctx), mark: marking ? markText(p.row, ctx) : null, today: decidedToday(p.decision, ctx), file: inFile?.ids.has(p.row.invoiceId) ? inFile.text : null }));
  // An unknown total (the server sends 0 for none) is never printed as ₪0.
  const amount = (p: PayableRow, symbol: 'inline' | 'header') =>
    p.agorot === 0 ? <span className="text-fg-tertiary">{t('payable.unknown')}</span> : <Money agorot={p.agorot} context="line" locale={locale} symbol={symbol} />;
  const hasNotes = items.some((i) => i.note || i.mark || i.file);
  // Every row without a total (the server sends 0): the totals read "לא זמין", never ₪0.
  const totalUnknown = allUnknown(rows);
  const total = totalText(count, ctx);
  return (
    <>
      {/* Desk (≥1024 px). */}
      <div className="hidden overflow-hidden rounded-card border border-line-rule bg-surface shadow-e1 lg:block">
        <table className="w-full table-fixed text-cell" aria-labelledby="payrun-payable-title" data-testid="payrun-payable-table">
          <colgroup>
            <col className="w-12" />
            <col className="w-[22%]" />
            <col className="w-[14%]" />
            <col className="w-[22%]" />
            <col />
            <col className="w-[15%]" />
          </colgroup>
          <thead className="border-b border-line text-caption font-medium text-fg-tertiary">
            <tr>
              <th scope="col" className="px-3 py-2">
                <span className="sr-only">{t('payable.select')}</span>
              </th>
              <th scope="col" className="px-3 py-2 text-start font-medium">
                {t('payable.supplier')}
              </th>
              <th scope="col" className="px-3 py-2 text-start font-medium">
                {t('payable.number')}
              </th>
              <th scope="col" className="px-3 py-2 text-start font-medium">
                {t('payable.due')}
              </th>
              <th scope="col" className="px-3 py-2 text-start font-medium">
                {hasNotes ? t('payable.note') : <span className="sr-only">{t('payable.note')}</span>}
              </th>
              <th scope="col" className={cn('px-3 py-2 font-medium', NUM_ALIGN)}>
                {figuresOnly ? t('payable.amountDense') : t('payable.amount')}
              </th>
            </tr>
          </thead>
          <tbody className="divide-y divide-line-rule">
            {items.map(({ p, due, note, mark, today, file }) => (
              <tr
                key={p.row.invoiceId}
                data-row=""
                data-testid="payrun-invoice"
                data-status="pay"
                data-invoice={p.row.invoiceId}
                data-due={p.row.dueDate ?? ''}
                className={cn('align-baseline', today && 'bg-surface-sunken')}
              >
                <td className="px-3 py-2 align-top group-data-[density=compact]/payrun:[@media(pointer:fine)]:py-1 [@media(pointer:coarse)]:h-11">
                  {/* As tall as the first line of text, so the box is centred on it; its target (24 px at a desk, DS3 §5;
                      44 px on a coarse pointer, globals) reaches past the line on both sides. */}
                  <div className="flex h-[1lh] items-center justify-center">
                    <label className="touch-target inline-flex min-h-6 min-w-6 shrink-0 items-center justify-center">
                      <RowCheck id={p.row.invoiceId} label={t('batch.select', { invoice: p.row.invoiceNumber ?? '—' })} />
                    </label>
                  </div>
                </td>
                <td className="px-3 py-2 group-data-[density=compact]/payrun:[@media(pointer:fine)]:py-1 text-fg">
                  <SupplierName name={supplierOf(p)} className="block font-medium" />
                </td>
                <td className="px-3 py-2 group-data-[density=compact]/payrun:[@media(pointer:fine)]:py-1">
                  <InvoiceNumber row={p.row} />
                </td>
                <td className="px-3 py-2 group-data-[density=compact]/payrun:[@media(pointer:fine)]:py-1 text-fg-secondary">
                  <DueCell due={due} row={p.row} unknownLabel={t('due.unknown')} />
                </td>
                <td className="px-3 py-2 group-data-[density=compact]/payrun:[@media(pointer:fine)]:py-1 text-sub text-fg-secondary" data-testid="payrun-status">
                  {note}
                  {file ? <FileNote text={file} /> : null}
                  {mark ? <MarkNote text={mark} own={p.row.canMark} /> : null}
                </td>
                <td className={cn('whitespace-nowrap px-3 py-2 text-fg group-data-[density=compact]/payrun:[@media(pointer:fine)]:py-1', NUM_ALIGN)}>{amount(p, figuresOnly ? 'header' : 'inline')}</td>
              </tr>
            ))}
          </tbody>
          <tfoot>
            <tr className="border-t-4 border-double border-fg font-semibold text-fg" data-testid="payrun-total">
              <td colSpan={5} className="px-3 pb-2 pt-2.5 text-start">
                {total}
              </td>
              <td className={cn('whitespace-nowrap px-3 pb-2 pt-2.5', NUM_ALIGN)}>
                {totalUnknown ? (
                  <span className="font-normal text-fg-tertiary">{t('payable.unknown')}</span>
                ) : (
                  <Money agorot={totalAgorot} context="line" locale={locale} symbol={figuresOnly ? 'header' : 'inline'} />
                )}
              </td>
            </tr>
          </tfoot>
        </table>
      </div>

      {/* Tablet and phone (<1024 px): cards; ₪ and "כולל מע״מ" after every amount; density is fixed. */}
      <div className="rounded-card border border-line-rule bg-surface px-4 shadow-e1 lg:hidden">
        <ul data-record="" className="divide-y divide-line-rule">
          {items.map(({ p, due, note, mark, today, file }) => (
            <li
              key={p.row.invoiceId}
              data-row=""
              data-testid="payrun-invoice"
              data-status="pay"
              data-invoice={p.row.invoiceId}
              data-due={p.row.dueDate ?? ''}
              className={cn('grid gap-x-3 gap-y-0.5 py-2.5 text-row-title', marking ? 'grid-cols-[auto_minmax(0,1fr)_auto]' : 'grid-cols-[minmax(0,1fr)_auto]', today && 'bg-surface-sunken')}
            >
              {marking ? (
                <label className="touch-target row-span-3 inline-flex items-center justify-center self-start">
                  <RowCheck id={p.row.invoiceId} label={t('batch.select', { invoice: p.row.invoiceNumber ?? '—' })} />
                </label>
              ) : null}
              <SupplierName name={supplierOf(p)} className="font-medium text-fg" />
              <span className={cn('whitespace-nowrap text-fg', NUM_ALIGN)}>
                {amount(p, 'inline')}
                {p.agorot === 0 ? null : <span className="ms-1 text-caption text-fg-secondary">{t('basis.incl')}</span>}
              </span>
              <span className="col-span-2 flex flex-wrap gap-x-3 text-row-sub text-fg-secondary">
                {/* A link inside its own line of text, not a flex item (a flex item is a block, and a block link needs 44 px). */}
                <span>
                  <InvoiceNumber row={p.row} />
                </span>
                <DueCell due={due} row={p.row} unknownLabel={t('due.unknown')} />
              </span>
              {note || mark || file ? (
                <span className="col-span-2 text-row-sub text-fg-secondary" data-testid="payrun-status">
                  {note}
                  {file ? <FileNote text={file} /> : null}
                  {mark ? <MarkNote text={mark} own={p.row.canMark} /> : null}
                </span>
              ) : null}
            </li>
          ))}
        </ul>
        <p
          className="flex items-baseline justify-between gap-3 border-t-4 border-double border-fg py-2.5 font-semibold text-fg"
          data-testid="payrun-total-phone"
        >
          <span>{total}</span>
          <span className="whitespace-nowrap">
            {totalUnknown ? (
              <span className="font-normal text-fg-tertiary">{t('payable.unknown')}</span>
            ) : (
              <>
                <Money agorot={totalAgorot} context="line" locale={locale} />
                <span className="ms-1 text-caption font-normal text-fg-secondary">{t('basis.incl')}</span>
              </>
            )}
          </span>
        </p>
      </div>
    </>
  );
}

/** It is already in a file for the bank (AU-19). */
function FileNote({ text }: { text: string }) {
  return (
    <span data-testid="payrun-in-file" className="flex items-center gap-1.5 font-medium text-fg">
      <StatusDot tone="warn" />
      {text}
    </span>
  );
}

/** Who marks this row, or why nobody can: in ink with a dot when it waits for the viewer, quiet otherwise. */
function MarkNote({ text, own }: { text: string; own: boolean }) {
  return (
    <span data-testid="payrun-mark-note" data-own={own ? '' : undefined} className={cn('flex items-center gap-1.5', own ? 'font-medium text-fg' : 'text-fg-secondary')}>
      {own ? <StatusDot tone="warn" /> : null}
      {text}
    </span>
  );
}
