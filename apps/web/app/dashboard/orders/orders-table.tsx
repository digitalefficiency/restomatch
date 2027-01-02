'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { AlertTriangle, Archive, Ban, CheckCheck, ChevronRight, ClipboardCheck, FilePen, PackageCheck, PackageMinus, Repeat, Send } from 'lucide-react';
import { Badge, Card, StatusChip, cn, displayName } from '@/lib/components';
import { CardList, RowCard } from '@/lib/components/table/RowCard';
import { useLocale, useT } from '@/lib/i18n/client';
import { formatDate, formatNumber } from '@/lib/i18n/format';
import { orders as ordersNs } from '@/lib/i18n/messages/orders';
import { formatIls } from '@/lib/money';
import { awaitsAnswer, deliveryStatusOf, ltrIsolate, poRefOf, sendStateOfRow, type DisplayOrderStatus, type ReceiptStatus, type SendState } from './order-logic';
import { RowMenu } from './row-menu';

export type OrderStatus = 'draft' | 'sent' | 'confirmed' | 'partial' | 'closed' | 'cancelled';
export type { DisplayOrderStatus } from './order-logic';

export interface OrderRow {
  id: string;
  supplierName: string;
  supplierNameEn?: string | null;
  status: OrderStatus;
  /** Latest goods receipt of the PO (orders.list); drives "received" / "partially received". */
  receiptStatus?: ReceiptStatus;
  /** When it was placed here; with no `sentChannel` = recorded only (no message to the supplier). */
  sentAt?: Date | string | null;
  sentChannel?: string | null;
  createdAt: Date | string;
  expectedDeliveryAt: Date | string | null;
  lineCount: number;
  /** Absent for roles without price visibility (the receiver's payload carries no ₪). */
  totalEstimated?: string | null;
  /** Sent from the user's own WhatsApp (W2-06 §5.3): nothing was queued by us. */
  sentManually?: boolean;
  /** The draft's author (the manager's "טיוטות" view). */
  createdByName?: string | null;
  /** The supplier's latest answer (W2-06 §5.6). */
  supplierAnswer?: string | null;
  supplierAnswerChanges?: number | null;
  /** The changes were settled with the supplier ("טופל"). */
  supplierChangesHandled?: boolean;
  /** What happened to the order message (orders.list, same rule as the order page). */
  sendState?: SendState | null;
  /** Expected before today and not received (the "late" view's own rule). */
  late?: boolean;
}

/** The states that wait for someone: only these get the amber tag (UNSLOP-05). */
const EXCEPTIONS: ReadonlySet<DisplayOrderStatus> = new Set(['partial', 'unsent']);
/** History, not news (orders-34): the icon and the word in the quiet text colour. */
const HISTORY: ReadonlySet<DisplayOrderStatus> = new Set(['closed', 'cancelled']);

const STATUS_ICON: Record<DisplayOrderStatus, typeof Send> = {
  draft: FilePen,
  sent: Send,
  confirmed: CheckCheck,
  partial: PackageMinus,
  received: PackageCheck,
  closed: Archive,
  cancelled: Ban,
  recorded: ClipboardCheck,
  unsent: AlertTriangle,
};

/** The order's state: an icon and a word; an amber tag only for an exception. */
export function OrderStatusBadge({
  status,
  receiptStatus,
  sentManually = false,
  send,
}: {
  status: OrderStatus;
  receiptStatus?: ReceiptStatus;
  sentManually?: boolean;
  /** orders.sendStatus (detail) or the row's channel (list): never "sent" for a message that didn't go. */
  send?: SendState | null;
}) {
  const shown = deliveryStatusOf(status, receiptStatus, send);
  const t = useT(ordersNs);
  const Icon = STATUS_ICON[shown] ?? FilePen;
  const word = shown === 'sent' && sentManually ? t('w2.manual.sentLabel') : t(`status.${shown}`);
  const icon = <Icon className="h-3.5 w-3.5 shrink-0 rtl:-scale-x-100" aria-hidden="true" />;
  return (
    <span data-testid="order-status" data-status={shown} className="inline-flex text-sm max-md:whitespace-nowrap min-[1400px]:whitespace-nowrap">
      {EXCEPTIONS.has(shown) ? (
        <Badge tone="warning" icon={icon}>
          {word}
        </Badge>
      ) : (
        <span className={cn('inline-flex items-center gap-1.5', HISTORY.has(shown) ? 'text-muted' : 'text-ink')}>
          {icon}
          {word}
        </span>
      )}
    </span>
  );
}

const SHORT_DATE: Intl.DateTimeFormatOptions = { day: '2-digit', month: '2-digit', year: 'numeric' };

/**
 * Purchase-order table shared by /dashboard/orders and the supplier "orders"
 * tab. Desktop: one stretched link per row (one Tab stop, named supplier · #ref ·
 * date · ₪) plus a ⋯ menu; numbers physically right-aligned in both locales (owner
 * decision) and tabular. Phones: cards with the
 * same stretched link and "הזמינו שוב" as a link in the last line. `canReorder` shows it.
 */
export function OrdersTable({
  orders,
  hideSupplier = false,
  canReorder = false,
  showMoney = true,
}: {
  orders: OrderRow[];
  hideSupplier?: boolean;
  canReorder?: boolean;
  /** False for the receiver (decision 6): no ₪ column, no ₪ in row labels. */
  showMoney?: boolean;
}) {
  const t = useT(ordersNs);
  const locale = useLocale();
  const router = useRouter();
  const date = (d: Date | string | null) => (d ? formatDate(d, locale, SHORT_DATE) : '—');
  const total = (v: string | null | undefined) => (v != null ? formatIls(Number(v), { locale, maximumFractionDigits: 2 }) : '—');
  /** Changes are an exception (amber) while the order is open and nobody handled them. */
  const answer = (o: OrderRow): React.ReactNode => {
    if (o.status !== 'sent' && o.status !== 'confirmed') return null;
    if (o.supplierAnswer === 'confirmed') return t('w2.answer.confirmed');
    if (o.supplierAnswer !== 'changes') return awaitsAnswer(o) ? t('w2.answer.pending') : null;
    const open = o.receiptStatus !== 'completed' && o.receiptStatus !== 'partial';
    if (open && o.supplierChangesHandled) return t('w2.answer.handled');
    const n = o.supplierAnswerChanges ?? 0;
    const text =
      n === 0
        ? t('w2.answer.changesShort')
        : n === 1
          ? t('w2.answer.changesOne')
          : t('w2.answer.changes', { count: formatNumber(n, locale) });
    return open ? <StatusChip tone="warn" label={text} /> : text;
  };
  /** On a card: words join the small line under the name, a tag (something changed) stands beside the sum. */
  const answerOn = (line: 'small' | 'sum', o: OrderRow) => {
    const said = answer(o);
    return said && (typeof said === 'string') === (line === 'small') ? <span data-testid="order-answer">{said}</span> : null;
  };
  const late = (o: OrderRow) =>
    o.late ? (
      <span data-testid="order-late">
        <StatusChip tone="warn" label={t('w2.views.late')} />
      </span>
    ) : null;
  const author = (o: OrderRow) => (o.status === 'draft' && o.createdByName ? t('w2.by', { name: o.createdByName }) : null);
  const supplier = (o: OrderRow) => displayName(o.supplierName, o.supplierNameEn, locale).primary;
  const orderNo = (o: OrderRow) => (
    <bdi dir="ltr" className="font-mono text-xs" data-testid="order-ref">
      #{poRefOf(o.id)}
    </bdi>
  );
  const rowLabel = (o: OrderRow) =>
    t('list.rowLabel', {
      supplier: supplier(o),
      ref: ltrIsolate(`#${poRefOf(o.id)}`),
      date: date(o.createdAt),
      total: showMoney ? total(o.totalEstimated) : '',
    }).replace(/ · $/, '');
  const reorderable = (o: OrderRow) => canReorder && o.status !== 'draft' && o.lineCount > 0;
  const reorderHref = (o: OrderRow) => `/dashboard/orders/new?from=${o.id}`;

  return (
    <>
      <Card elevated padding="none" className="hidden overflow-x-auto md:block">
        {/* On a tablet the cells stand closer: nine columns in 718 px. */}
        <table className="w-full text-start text-sm [--cell-px:12px] max-lg:[--cell-px:6px]">
          <thead>
            <tr className="border-b border-line text-xs text-subtle ltr:uppercase ltr:tracking-wide">
              {/* Wide enough for a two-word name on one line. */}
              {!hideSupplier && <th scope="col" className="w-1/5 px-[var(--cell-px)] py-3 first:ps-4 text-start font-medium">{t('columns.supplier')}</th>}
              <th scope="col" className="px-[var(--cell-px)] py-3 first:ps-4 text-start font-medium">{t('columns.ref')}</th>
              <th scope="col" className="px-[var(--cell-px)] py-3 first:ps-4 text-start font-medium">{t('columns.created')}</th>
              <th scope="col" className="px-[var(--cell-px)] py-3 first:ps-4 text-start font-medium">{t('columns.status')}</th>
              <th scope="col" className="px-[var(--cell-px)] py-3 first:ps-4 text-start font-medium">{t('w2.answer.column')}</th>
              <th scope="col" className="px-[var(--cell-px)] py-3 first:ps-4 text-start font-medium">{t('columns.expectedDelivery')}</th>
              <th scope="col" className="px-[var(--cell-px)] py-3 first:ps-4 text-right font-medium">{t('columns.lines')}</th>
              {showMoney ? <th scope="col" className="px-[var(--cell-px)] py-3 first:ps-4 text-right font-medium">{t('columns.total')}</th> : null}
              {canReorder ? (
                <th scope="col" className="w-14 px-2 py-3 max-lg:w-12 max-lg:px-0.5">
                  <span className="sr-only">{t('columns.actions')}</span>
                </th>
              ) : null}
            </tr>
          </thead>
          <tbody>
            {orders.map((o) => (
              <tr
                key={o.id}
                className="relative border-b border-line/60 last:border-0 focus-within:bg-surface-2/60 hover:bg-surface-2/60"
                data-testid="order-row"
                data-row-id={o.id}
              >
                {!hideSupplier && (
                  <td className="min-w-28 px-[var(--cell-px)] py-3 first:ps-4 font-medium text-ink [overflow-wrap:anywhere]">
                    {/* The row's one link, stretched over the whole row. */}
                    <Link
                      href={`/dashboard/orders/${o.id}`}
                      aria-label={rowLabel(o)}
                      className="after:absolute after:inset-0 after:content-[''] hover:text-primary focus:outline-none focus-visible:after:rounded-lg focus-visible:after:ring-2 focus-visible:after:ring-inset focus-visible:after:ring-primary"
                    >
                      {supplier(o)}
                    </Link>
                  </td>
                )}
                <td className="px-[var(--cell-px)] py-3 first:ps-4 text-muted">{orderNo(o)}</td>
                <td className="px-[var(--cell-px)] py-3 first:ps-4 tabular-nums text-muted">
                  {hideSupplier ? (
                    <Link
                      href={`/dashboard/orders/${o.id}`}
                      aria-label={rowLabel(o)}
                      className="after:absolute after:inset-0 after:content-[''] hover:text-primary focus:outline-none focus-visible:after:rounded-lg focus-visible:after:ring-2 focus-visible:after:ring-inset focus-visible:after:ring-primary"
                    >
                      {date(o.createdAt)}
                    </Link>
                  ) : (
                    date(o.createdAt)
                  )}
                </td>
                <td className="px-[var(--cell-px)] py-3 first:ps-4">
                  <OrderStatusBadge status={o.status} receiptStatus={o.receiptStatus} sentManually={o.sentManually} send={sendStateOfRow(o)} />
                  {author(o) ? <span className="ms-2 text-xs text-muted">{author(o)}</span> : null}
                </td>
                <td className="px-[var(--cell-px)] py-3 first:ps-4 text-muted min-[1400px]:whitespace-nowrap" data-testid="order-answer">{answer(o) ?? '—'}</td>
                <td className="px-[var(--cell-px)] py-3 first:ps-4 tabular-nums text-muted">
                  <span className="inline-flex flex-wrap items-center gap-x-2 gap-y-1">
                    {date(o.expectedDeliveryAt)}
                    {late(o)}
                  </span>
                </td>
                <td className="px-[var(--cell-px)] py-3 first:ps-4 text-right tabular-nums text-muted">{formatNumber(o.lineCount, locale)}</td>
                {showMoney ? <td className="px-[var(--cell-px)] py-3 first:ps-4 text-right tabular-nums text-ink">{total(o.totalEstimated)}</td> : null}
                {canReorder ? (
                  <td className="px-2 py-0 text-end max-lg:px-0.5">
                    {reorderable(o) ? (
                      <RowMenu
                        label={t('list.more', { supplier: supplier(o), ref: ltrIsolate(`#${poRefOf(o.id)}`) })}
                        items={[
                          {
                            key: 'reorder',
                            label: t('list.reorder'),
                            icon: <Repeat className="h-4 w-4" aria-hidden="true" />,
                            onSelect: () => router.push(reorderHref(o)),
                          },
                        ]}
                      />
                    ) : null}
                  </td>
                ) : null}
              </tr>
            ))}
          </tbody>
        </table>
      </Card>

      <CardList>
        {orders.map((o) => (
          <RowCard
            key={o.id}
            data-testid="order-card"
            data-row-id={o.id}
            title={hideSupplier ? date(o.createdAt) : supplier(o)}
            href={`/dashboard/orders/${o.id}`}
            openLabel={rowLabel(o)}
            end={<OrderStatusBadge status={o.status} receiptStatus={o.receiptStatus} sentManually={o.sentManually} send={sendStateOfRow(o)} />}
            // Which order this is, on one small line. What it costs and when it comes stand beside what can be done with it:
            // the action is always on the line of the sum, also when a tag goes to the next one.
            note={
              <span className="flex min-w-0 flex-wrap gap-x-3 gap-y-1 tabular-nums">
                {orderNo(o)}
                {/* On the supplier's own list the day it was made is the name of the card. */}
                {hideSupplier ? null : (
                  <span>
                    {t('columns.created')} {date(o.createdAt)}
                  </span>
                )}
                {author(o) ? <span>{author(o)}</span> : null}
                <span>{o.lineCount === 1 ? t('list.linesOne') : t('list.linesCount', { count: formatNumber(o.lineCount, locale) })}</span>
                {answerOn('small', o)}
              </span>
            }
          >
            <div className="mt-1 flex items-start justify-between gap-3 text-muted">
              <span className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 tabular-nums">
                {showMoney ? <span className="font-medium text-ink">{total(o.totalEstimated)}</span> : null}
                <span>{t('list.delivery', { date: date(o.expectedDeliveryAt) })}</span>
                {late(o)}
                {answerOn('sum', o)}
              </span>
              {reorderable(o) ? (
                // 44 px to touch, one text line in the layout: the negative margin gives the rest back.
                <Link
                  href={reorderHref(o)}
                  data-testid="card-reorder"
                  aria-label={t('list.reorderAria', { supplier: supplier(o) })}
                  className="-my-3 inline-flex min-h-11 shrink-0 items-center gap-1.5 rounded-lg font-semibold text-primary underline-offset-4 hover:underline focus:outline-none focus-visible:ring-2 focus-visible:ring-primary"
                >
                  <Repeat className="h-4 w-4" aria-hidden="true" /> {t('list.reorder')}
                </Link>
              ) : (
                <ChevronRight className="h-4 w-4 shrink-0 text-subtle rtl:-scale-x-100" aria-hidden="true" />
              )}
            </div>
          </RowCard>
        ))}
      </CardList>
    </>
  );
}
