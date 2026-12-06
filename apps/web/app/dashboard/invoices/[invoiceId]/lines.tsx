'use client';

import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { cn } from '@/lib/components/cn';
import { Money } from '@/lib/components/money';
import type { Locale } from '@/lib/i18n/config';
import { formatNumber } from '@/lib/i18n/format';
import { useT } from '@/lib/i18n/client';
import { invoices } from '@/lib/i18n/messages/invoices';
import { ddmmyyyy } from '@/lib/invoices/state';
import type { DetailLine, InvoiceDetail } from '@/lib/invoices/types';
import { visibleLines, type LineHit, type LineRow } from './screen-model';

/** Below this OCR line confidence a value carries "לבדיקה" (approvals-46). */
export const OCR_REVIEW_BELOW = 0.8;

const FOCUS = 'focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-info';
/** A line's tint by its gap (SPEC §2.3): red or amber while open (kept by the owner, 28.11), grey once decided. */
const TINT: Record<LineHit, string> = { block: 'bg-danger-subtle', warn: 'bg-warn-subtle', done: 'bg-surface-2' };

/**
 * INV-01 · "שורות החשבונית" (SPEC §4.7): the columns in the order of the three documents under a
 * group head each (the order with its reference and the day it was sent, the receipt with its day, the
 * invoice with its day), then the expected price and the gap before VAT. The lines with a gap alone by
 * default, with "ועוד N שורות בלי פער." under them; every line by default for the bookkeeper at a desk.
 * A gap's row is tinted by its level and grey once decided; the cells that disagree are in weight. Dense
 * rows when the person's density is compact at a desk, with ₪ once in the column heads for the
 * bookkeeper. On a phone the same rows with labels. "לבדיקה" and "לא נספר" are kept.
 */
export function LinesSection({
  rows,
  detail: d,
  showMoney,
  wide,
  framed,
  dense,
  symbolInHeads,
  allByDefault,
  locale,
  timeZone,
}: {
  rows: LineRow[];
  detail: Pick<InvoiceDetail, 'match' | 'orderSentAt' | 'invoiceDate'>;
  showMoney: boolean;
  wide: boolean;
  /** The data pane scrolls on its own (a desk with a document): the head's last row stays in sight. */
  framed: boolean;
  dense: boolean;
  /** ₪ once in the column heads, never beside each amount (the bookkeeper's dense rows). */
  symbolInHeads: boolean;
  allByDefault: boolean;
  locale: Locale;
  timeZone: string;
}) {
  const t = useT(invoices);
  const [all, setAll] = useState(allByDefault);
  const touched = useRef(false);
  // The bookkeeper's default arrives with the desk's width (the first paint is the phone's).
  useEffect(() => {
    if (!touched.current) setAll(allByDefault);
  }, [allByDefault]);
  const choose = (next: boolean) => {
    touched.current = true;
    setAll(next);
  };

  // A link to one line (`#line-<id>`, from the desk and the leak proof): every line is shown, and the
  // line is brought into sight inside the data pane (the browser looked for it before it was drawn).
  const sought = useRef(false);
  useEffect(() => {
    if (sought.current || typeof window === 'undefined') return;
    const m = /^#line-(.+)$/.exec(window.location.hash);
    if (!m) return;
    const id = decodeURIComponent(m[1]!);
    if (!rows.some((r) => r.line.id === id)) return;
    sought.current = true;
    if (!rows.find((r) => r.line.id === id)?.hit) {
      touched.current = true;
      setAll(true);
    }
    requestAnimationFrame(() => document.getElementById(`line-${id}`)?.scrollIntoView({ block: 'center' }));
  }, [rows]);

  const { shown, hidden, switchable } = visibleLines(rows, all);
  const qty = (v: number | null) => (v == null ? null : formatNumber(v, locale, { maximumFractionDigits: 3 }));
  const date = (v: Date | string | null | undefined) => ddmmyyyy(v, locale, timeZone);
  const symbol = symbolInHeads ? 'header' : 'inline';

  const reviewMark = (l: DetailLine) =>
    l.ocrConfidenceLine != null && l.ocrConfidenceLine < OCR_REVIEW_BELOW ? (
      <span className="ms-1.5 inline-flex rounded-pill border border-warn-subtle px-1.5 text-caption font-medium text-ink" title={t('cockpit.lowConfidence')}>
        {t('cockpit.review')}
        <span className="sr-only"> · {t('cockpit.lowConfidence')}</span>
      </span>
    ) : null;
  // G-04 Q3: a closed receipt's line nobody counted has no quantity check — said in words (neutral,
  // no ₪), never a "received 0" that reads like a shortage.
  const received = (l: DetailLine) =>
    l.notCounted ? (
      <span className="rounded-control bg-surface-2 px-1.5 py-0.5 text-caption font-medium text-muted" data-testid="line-not-counted">
        {t('cockpit.notCounted')}
      </span>
    ) : (
      <bdi>{qty(l.qtyReceived)}</bdi>
    );
  const expectedTitle = (l: DetailLine) =>
    [l.expectedPriceSource ? t(`cockpit.expectedSource.${l.expectedPriceSource}`) : null, l.expectedPriceAt ? date(l.expectedPriceAt) : null]
      .filter(Boolean)
      .join(' · ') || undefined;

  const m = d.match;
  const groupHead = (label: string, href: string | null, small: React.ReactNode, colSpan?: number) => (
    <th scope="colgroup" colSpan={colSpan} className="border-s border-line-rule px-1.5 pb-1 pt-0 text-start align-bottom font-normal">
      {href ? (
        <Link href={href} className={cn('text-sub font-medium text-ink underline-offset-4 hover:underline', FOCUS)}>
          {label}
        </Link>
      ) : (
        <span className="text-sub font-medium text-ink">{label}</span>
      )}
      {small ? <small className="block whitespace-nowrap text-caption text-muted">{small}</small> : null}
    </th>
  );
  const head = (label: string, end: boolean, groupStart = false) => (
    <th
      scope="col"
      className={cn(
        'border-b border-line px-1.5 pb-2 align-bottom text-caption font-medium text-muted',
        end ? 'text-right' : 'text-start',
        groupStart && 'border-s border-line-rule',
        framed && all && 'sticky z-[1] bg-surface',
      )}
      style={framed && all ? { top: 'var(--inv-pin-h, 0px)' } : undefined}
    >
      {label}
    </th>
  );
  const cell = cn('px-1.5 align-top', dense ? 'py-1' : 'py-2');
  const off = 'font-semibold text-ink';

  const table = (
    // Columns sized by their content (no fixed shares): at the narrowest data pane (448 px) the dates of
    // the group heads and the amounts keep their width and the item's name wraps.
    <table data-testid="cockpit-lines" className={cn('w-full border-collapse', dense ? 'text-caption' : 'text-[0.8125rem] leading-5')}>
      <caption className="sr-only">{t('screen.lines.title')}</caption>
      <thead>
        <tr>
          <td />
          {groupHead(t('cockpit.flow.po'), m?.poId ? `/dashboard/orders/${m.poId}` : null, m?.poRef || d.orderSentAt ? (
            <>
              {m?.poRef ? <bdi dir="ltr">{m.poRef}</bdi> : null}
              {m?.poRef && d.orderSentAt ? ' · ' : null}
              {d.orderSentAt ? <bdi dir="ltr" className="num">{date(d.orderSentAt)}</bdi> : null}
            </>
          ) : null)}
          {groupHead(
            t('cockpit.flow.gr'),
            m?.grId && m.poId ? `/dashboard/receiving/${m.poId}` : null,
            m?.grReceivedAt ? <bdi dir="ltr" className="num">{date(m.grReceivedAt)}</bdi> : null,
          )}
          {groupHead(t('cockpit.flow.invoice'), null, d.invoiceDate ? <bdi dir="ltr" className="num">{date(d.invoiceDate)}</bdi> : null, showMoney ? 2 : 1)}
          {showMoney ? <td colSpan={2} className="border-s border-line-rule" /> : null}
        </tr>
        <tr>
          {head(t('cockpit.item'), false)}
          {head(t('cockpit.ordered'), true, true)}
          {head(t('cockpit.received'), true, true)}
          {head(t('cockpit.billed'), true, true)}
          {showMoney ? (
            <>
              {head(symbolInHeads ? t('screen.lines.col.priceDense') : t('screen.lines.col.price'), true)}
              {head(symbolInHeads ? t('screen.lines.col.expectedDense') : t('cockpit.expected'), true, true)}
              {head(symbolInHeads ? t('screen.lines.col.gapDense') : t('screen.lines.col.gap'), true)}
            </>
          ) : null}
        </tr>
      </thead>
      <tbody>
        {shown.map((r) => {
          const l = r.line;
          return (
            <tr
              key={l.id}
              id={`line-${l.id}`}
              data-line={l.id}
              data-hit={r.hit ?? undefined}
              className={cn('scroll-mt-28 border-b border-line-rule target:outline target:outline-2 target:-outline-offset-2 target:outline-info', r.hit && TINT[r.hit])}
            >
              <td className={cn(cell, 'min-w-[4.5rem] break-words text-ink', r.hit && 'font-medium')}>
                {l.name}
                {reviewMark(l)}
              </td>
              <td className={cn(cell, 'num text-right', r.off.ordered ? off : 'text-muted')}>
                <bdi>{qty(l.qtyOrdered)}</bdi>
              </td>
              <td className={cn(cell, 'num text-right', r.off.received ? off : 'text-muted')}>{received(l)}</td>
              <td className={cn(cell, 'num text-right', r.off.billed ? off : 'text-ink')}>
                <bdi>{qty(l.qtyBilled)}</bdi>
              </td>
              {showMoney ? (
                <>
                  <td className={cn(cell, 'whitespace-nowrap text-right', r.off.price ? off : 'text-ink')}>
                    {l.unitPriceBilled != null ? <Money value={l.unitPriceBilled} context="unit" symbol={symbol} /> : null}
                  </td>
                  <td className={cn(cell, 'whitespace-nowrap text-right', r.off.price ? off : 'text-muted')} title={expectedTitle(l)}>
                    {l.expectedPrice != null ? <Money value={l.expectedPrice} context="unit" symbol={symbol} /> : null}
                  </td>
                  <td className={cn(cell, 'whitespace-nowrap text-right font-semibold text-ink')}>
                    {r.gapAgorot != null ? <Money agorot={r.gapAgorot} context="line" symbol={symbol} /> : null}
                  </td>
                </>
              ) : null}
            </tr>
          );
        })}
      </tbody>
    </table>
  );

  const label = 'text-caption text-muted';
  const list = (
    <ul data-testid="cockpit-line-cards" className="overflow-hidden rounded-card border border-line-rule bg-surface">
      {shown.map((r) => {
        const l = r.line;
        return (
          <li
            key={l.id}
            id={`line-${l.id}`}
            data-line={l.id}
            data-hit={r.hit ?? undefined}
            className={cn('scroll-mt-28 space-y-1.5 border-b border-line-rule px-3 py-2.5 last:border-b-0', r.hit && TINT[r.hit])}
          >
            <p className="break-words text-body-sm font-medium text-ink">
              {l.name}
              {reviewMark(l)}
            </p>
            <dl className="grid grid-cols-3 gap-x-3">
              <div>
                <dt className={label}>{t('cockpit.ordered')}</dt>
                <dd className={cn('num text-body-sm', r.off.ordered ? off : 'text-muted')}>
                  <bdi>{qty(l.qtyOrdered)}</bdi>
                </dd>
              </div>
              <div>
                <dt className={label}>{t('cockpit.received')}</dt>
                <dd className={cn('num text-body-sm', r.off.received ? off : 'text-muted')}>{received(l)}</dd>
              </div>
              <div>
                <dt className={label}>{t('cockpit.billed')}</dt>
                <dd className={cn('num text-body-sm', r.off.billed ? off : 'text-ink')}>
                  <bdi>{qty(l.qtyBilled)}</bdi>
                </dd>
              </div>
            </dl>
            {showMoney ? (
              <dl className="grid grid-cols-2 gap-x-3">
                <div>
                  <dt className={label}>{t('cockpit.invoicePrice')}</dt>
                  <dd className={cn('text-body-sm', r.off.price ? off : 'text-ink')}>
                    {l.unitPriceBilled != null ? <Money value={l.unitPriceBilled} context="unit" /> : null}
                  </dd>
                </div>
                <div>
                  <dt className={label}>{t('cockpit.expected')}</dt>
                  <dd className={cn('text-body-sm', r.off.price ? off : 'text-muted')}>
                    {l.expectedPrice != null ? <Money value={l.expectedPrice} context="unit" /> : null}
                  </dd>
                </div>
              </dl>
            ) : null}
            {showMoney && r.gapAgorot != null ? (
              <p className="flex flex-wrap items-baseline gap-x-1.5 border-t border-line-rule pt-1.5">
                <span className={label}>{t('screen.lines.col.gap')}</span>
                <Money agorot={r.gapAgorot} context="line" className="text-body-sm font-semibold text-ink" />
              </p>
            ) : null}
          </li>
        );
      })}
    </ul>
  );

  return (
    <section aria-labelledby="invoice-lines-title" data-testid="invoice-lines" className="space-y-2">
      <div className="flex flex-wrap items-center gap-x-2.5 gap-y-2">
        <h2 id="invoice-lines-title" className="text-title-sm text-ink">
          {t('screen.lines.title')}
        </h2>
        {showMoney ? <span className="text-sub text-muted">{t('screen.lines.basis')}</span> : null}
        <span className="flex-1" />
        {switchable ? (
          <div role="group" aria-label={t('screen.lines.switch.aria.label')} className="inline-flex rounded-control bg-surface-2 p-0.5" data-testid="invoice-lines-switch">
            {[false, true].map((value) => (
              <button
                key={String(value)}
                type="button"
                aria-pressed={all === value}
                onClick={() => choose(value)}
                className={cn(
                  'inline-flex h-7 items-center rounded-[0.375rem] px-2.5 text-sub font-medium text-muted transition-colors duration-micro ease-standard max-lg:h-11 max-lg:px-4',
                  all === value && 'bg-surface text-ink shadow-e1 ring-[1.5px] ring-inset ring-fg',
                  FOCUS,
                )}
              >
                {value ? t('screen.lines.switch.allButton', { count: rows.length }) : t('screen.lines.switch.gapsButton')}
              </button>
            ))}
          </div>
        ) : null}
      </div>
      {wide ? table : list}
      {hidden > 0 ? (
        <p data-testid="invoice-lines-more" className="text-sub text-muted">
          {t('screen.lines.more', { count: hidden })}
        </p>
      ) : null}
    </section>
  );
}
