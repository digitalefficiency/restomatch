'use client';

import { useId, useState } from 'react';
import type { inferRouterOutputs } from '@trpc/server';
import type { AppRouter } from '@restomatch/api';
import { ListFilter, Search, ShoppingCart } from 'lucide-react';
import { trpc } from '@/lib/trpc/client';
import { Button, EmptyState, ErrorNotice, Input, LinkButton, LoadMore, Skeleton, cn } from '@/lib/components';
import { useT } from '@/lib/i18n/client';
import { orders as ordersNs } from '@/lib/i18n/messages/orders';
import { OrdersTable, type OrderStatus } from './orders-table';
import { ToolbarPopover } from '@/lib/components/table/Popover';
import { ViewTabs } from '@/lib/components/table/ViewTabs';

/** Mirrors packages/api/src/orders/views.ts ORDER_VIEWS (the server owns the definitions). */
const ORDER_VIEWS = ['action', 'today', 'late', 'drafts', 'week'] as const;
type OrderView = (typeof ORDER_VIEWS)[number];
import { matchesOrderSearch } from './order-logic';
import { sumVisibleAgorot } from './w2-logic';
import { useLocale } from '@/lib/i18n/client';
import { formatNumber } from '@/lib/i18n/format';
import { formatIls } from '@/lib/money';

type Order = inferRouterOutputs<AppRouter>['orders']['list'][number];
type StatusFilter = 'all' | OrderStatus | 'received';

type AnswerFilter = 'all' | 'confirmed' | 'changes' | 'pending';
const ANSWERS: AnswerFilter[] = ['all', 'confirmed', 'changes', 'pending'];

const PAGE = 50;

// 'draft' is the "טיוטות" queue view now (W2-06 §5.6): one control, not two with the same name.
const FILTERS: StatusFilter[] = ['all', 'sent', 'partial', 'received', 'closed', 'cancelled'];

/**
 * Open orders filter by their goods receipt (orders.list `delivery`): "sent" = not received
 * yet, "partial" / "received" from the latest receipt. The stored PO status never moves on
 * receipt, so a status filter alone would never find a delivered order.
 */
function queryOf(f: StatusFilter): { status?: OrderStatus; delivery?: 'awaiting' | 'partial' | 'received' } {
  if (f === 'all') return {};
  if (f === 'sent') return { delivery: 'awaiting' };
  if (f === 'partial') return { delivery: 'partial' };
  if (f === 'received') return { delivery: 'received' };
  return { status: f };
}

export function OrdersList({
  initial,
  canEdit,
  showMoney = true,
}: {
  initial: Order[];
  canEdit: boolean;
  /** False for the receiver: no ₪ anywhere on the list (decision 6). */
  showMoney?: boolean;
}) {
  const t = useT(ordersNs);
  const [status, setStatus] = useState<StatusFilter>('all');
  /** W2-06 §5.6: the queue view ('all' = no view); a view and a status filter never stack. */
  const [view, setView] = useState<OrderView | 'all'>('all');
  const [answer, setAnswer] = useState<AnswerFilter>('all');
  const counts = trpc.orders.viewCounts.useQuery(undefined, { retry: false });
  // Pages past the first, fetched by offset (orders.list caps `limit` at 100, so
  // growing one query's limit broke "load more" at the third page).
  const [more, setMore] = useState<Order[]>([]);
  const [lastPage, setLastPage] = useState<number | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const [moreError, setMoreError] = useState(false);
  const [query, setQuery] = useState('');
  const locale = useLocale();
  const utils = trpc.useUtils();

  const q = trpc.orders.list.useQuery(
    { ...queryOf(status), ...(view !== 'all' ? { view } : {}), ...(answer !== 'all' ? { answer } : {}), limit: PAGE },
    {
      initialData: status === 'all' && view === 'all' && answer === 'all' ? initial : undefined,
      placeholderData: (prev) => prev,
    },
  );
  // The tab's own count already says "nothing here": no need to show the previous tab's rows until the list lands.
  const knownEmpty = q.isPlaceholderData && view !== 'all' && counts.data?.[view] === 0;
  const first = knownEmpty ? [] : (q.data ?? []);
  const seen = new Set(first.map((o) => o.id));
  // A cancelled order that never went to the supplier (a replaced wizard draft, an
  // abandoned draft) is not an order: it stays out of "הכול" and shows under "בוטלו".
  const all = [...first, ...more.filter((o) => !seen.has(o.id))].filter(
    (o) => status !== 'all' || view !== 'all' || o.status !== 'cancelled' || o.sentAt != null,
  );
  const orders = query.trim() ? all.filter((o) => matchesOrderSearch(o, query)) : all;
  const hasMore = (lastPage ?? first.length) >= PAGE;

  async function loadMore() {
    setLoadingMore(true);
    setMoreError(false);
    try {
      const page = await utils.orders.list.fetch({
        ...queryOf(status),
        ...(view !== 'all' ? { view } : {}),
        ...(answer !== 'all' ? { answer } : {}),
        limit: PAGE,
        offset: first.length + more.length,
      });
      setMore((m) => [...m, ...page]);
      setLastPage(page.length);
    } catch {
      setMoreError(true);
    } finally {
      setLoadingMore(false);
    }
  }

  function show(next: { status?: StatusFilter; view?: OrderView | 'all'; answer?: AnswerFilter }) {
    if (next.status !== undefined) setStatus(next.status);
    if (next.view !== undefined) setView(next.view);
    if (next.answer !== undefined) setAnswer(next.answer);
    setMore([]);
    setLastPage(null);
    setMoreError(false);
  }
  const filtersOn = (status !== 'all' ? 1 : 0) + (answer !== 'all' ? 1 : 0);

  return (
    <div className="space-y-4">
      {/* One row on a desktop: the views, then search and the filter. On a phone the search sits above them. */}
      <div className="flex flex-col-reverse gap-x-6 gap-y-3 md:flex-col xl:flex-row xl:items-end xl:justify-between xl:border-b xl:border-line-rule">
        <ViewTabs
          className="xl:min-w-0 xl:flex-nowrap xl:border-b-0"
          views={[
            { id: 'all', label: t('w2.views.all') },
            ...ORDER_VIEWS.map((v) => ({ id: v, label: t(`w2.views.${v}`), count: counts.data?.[v] })),
          ]}
          active={view}
          onChange={(id) => show({ view: id as OrderView | 'all', status: 'all' })}
        />
        <div className="flex items-center gap-2 xl:shrink-0 xl:pb-2">
          <div className="relative min-w-0 flex-1 md:max-w-md xl:w-64 xl:flex-none">
            <Search className="pointer-events-none absolute start-3 top-1/2 h-4 w-4 -translate-y-1/2 text-subtle" aria-hidden="true" />
            <Input
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={t('list.searchPlaceholder')}
              aria-label={t('list.searchLabel')}
              aria-describedby="orders-search-scope"
              className="min-h-10 ps-9 text-sm [@media(pointer:coarse)]:min-h-11"
              data-testid="orders-search"
              enterKeyHint="search"
              autoComplete="off"
            />
            <p id="orders-search-scope" className="sr-only">
              {t('list.searchScope')}
            </p>
          </div>
          <div data-testid="orders-filter">
            <ToolbarPopover
              label={filtersOn > 0 ? t('list.filterOn', { count: formatNumber(filtersOn, locale) }) : t('list.filter')}
              icon={<ListFilter className="h-4 w-4" aria-hidden="true" />}
              className="[&>button]:h-10 [&>button]:whitespace-nowrap [&>button]:px-3 [@media(pointer:coarse)]:[&>button]:h-11"
            >
              {() => (
                <div className="w-72 max-w-[calc(100vw-3rem)] space-y-3 p-1">
                  <FilterGroup
                    label={t('columns.status')}
                    options={FILTERS.map((f) => ({ id: f, label: t(`filters.${f}`) }))}
                    active={status}
                    onPick={(f) => show({ status: f, view: 'all' })}
                  />
                  <FilterGroup
                    label={t('w2.answer.column')}
                    options={ANSWERS.map((a) => ({
                      id: a,
                      label: a === 'all' ? t('filters.all') : a === 'changes' ? t('w2.answer.changesShort') : t(`w2.answer.${a}`),
                    }))}
                    active={answer}
                    onPick={(a) => show({ answer: a })}
                  />
                </div>
              )}
            </ToolbarPopover>
          </div>
        </div>
      </div>

      {/* A tab whose rows are still on their way never claims to be empty. */}
      {q.isLoading || (q.isPlaceholderData && !knownEmpty && all.length === 0) ? (
        <div className="space-y-2" aria-busy="true" aria-label={t('list.loading')}>
          {Array.from({ length: 6 }, (_, i) => (
            <Skeleton key={i} className="h-14" />
          ))}
        </div>
      ) : q.isError ? (
        <ErrorNotice message={t('list.error')} />
      ) : orders.length === 0 && all.length > 0 ? (
        <EmptyState
          kind="no-results"
          title={t('list.noSearchResults')}
          action={
            <Button variant="secondary" size="sm" onClick={() => setQuery('')}>
              {t('list.clearFilter')}
            </Button>
          }
        />
      ) : orders.length === 0 ? (
        filtersOn > 0 ? (
          <EmptyState
            kind="no-results"
            title={t('list.emptyFiltered')}
            action={
              <Button variant="secondary" size="sm" onClick={() => show({ status: 'all', answer: 'all' })}>
                {t('list.clearFilter')}
              </Button>
            }
          />
        ) : view !== 'all' ? (
          <EmptyState kind="inbox-zero" title={t(`list.emptyView.${view}`)} />
        ) : (
          <EmptyState
            kind="first-use"
            icon={<ShoppingCart />}
            title={t('list.emptyTitle')}
            description={t('list.emptyBody')}
            action={
              canEdit ? (
                <LinkButton href="/dashboard/orders/new" variant="secondary" size="sm">
                  {t('newOrder')}
                </LinkButton>
              ) : null
            }
          />
        )
      ) : (
        <div className={cn('transition-opacity', q.isFetching && !q.isLoading && 'opacity-70')}>
          <OrdersTable orders={orders} canReorder={canEdit} showMoney={showMoney} />
          {showMoney ? <VisibleSum orders={orders} /> : null}
        </div>
      )}

      {moreError ? <ErrorNotice message={t('list.error')} /> : null}
      <LoadMore onClick={loadMore} loading={loadingMore || q.isFetching} hasMore={hasMore} />
    </div>
  );
}

/** One labelled group of toggle buttons inside the filter. */
function FilterGroup<T extends string>({
  label,
  options,
  active,
  onPick,
}: {
  label: string;
  options: Array<{ id: T; label: string }>;
  active: T;
  onPick: (id: T) => void;
}) {
  const id = useId();
  return (
    <div role="group" aria-labelledby={id}>
      <p id={id} className="mb-1 px-1 text-xs text-subtle">
        {label}
      </p>
      <div className="flex flex-wrap gap-1">
        {options.map((o) => (
          <button
            key={o.id}
            type="button"
            aria-pressed={active === o.id}
            onClick={() => onPick(o.id)}
            className={cn(
              'min-h-9 whitespace-nowrap rounded-lg px-2.5 text-sm transition-colors [@media(pointer:coarse)]:min-h-11',
              'focus:outline-none focus-visible:ring-2 focus-visible:ring-primary',
              active === o.id ? 'bg-primary/12 font-semibold text-primary' : 'text-ink hover:bg-surface-2',
            )}
          >
            {o.label}
          </button>
        ))}
      </div>
    </div>
  );
}

/** Σ of exactly the rows on screen (DoD-4: every visible total equals its visible rows). */
function VisibleSum({ orders }: { orders: Order[] }) {
  const t = useT(ordersNs);
  const locale = useLocale();
  const { agorot, counted } = sumVisibleAgorot(orders);
  if (counted === 0) return null;
  return (
    <p className="mt-2 flex justify-end gap-3 px-1 text-sm font-semibold text-ink" data-testid="orders-sum">
      <span>{counted === 1 ? t('w2.sumOne') : t('w2.sum', { count: formatNumber(counted, locale) })}</span>
      <span className="tabular-nums">{formatIls(agorot / 100, { locale, maximumFractionDigits: 2 })}</span>
    </p>
  );
}
