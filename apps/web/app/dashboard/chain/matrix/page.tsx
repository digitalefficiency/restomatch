import Link from 'next/link';
import { TRPCError } from '@trpc/server';
import { Network, X } from 'lucide-react';
import { createServerCaller } from '@/lib/trpc/server';
import { formatIls } from '@/lib/money';
import { formatDate, formatNumber, formatPercent } from '@/lib/i18n/format';
import { getLocale, getT } from '@/lib/i18n/server';
import { originalProps } from '@/lib/i18n/original';
import type { Locale } from '@/lib/i18n/config';
import { chain } from '@/lib/i18n/messages/chain';
import { Badge, EmptyState, EntitlementUpsell, SectionHeader, cn, entitlementCauseOf, type BadgeTone } from '@/lib/components';
import { ViewToolbar, parseView, rangeLabel } from '@/lib/components/views';
import { PlainTable, type PlainColumn } from '@/lib/components/table/PlainTable';
import { SwitchBranchButton } from '../switch-button';
import { wholeShekelRows } from '../display';
import { DrillLink } from '@/lib/components/drill';

/**
 * W3-01 · "כל הסניפים": the roll-up matrix. One row per branch in the URL
 * scope `b=all|<id>|g:<group>`, a pinned total row (= the chain KPIs), every
 * cell opening the 520 px branch peek (`peek=<id>`) by soft navigation — no
 * reload. Numbers come from `chain.matrix` / `chain.branchPeek` (each branch
 * under its own RLS); this page only formats.
 */

type Caller = Awaited<ReturnType<typeof createServerCaller>>;
type Matrix = Awaited<ReturnType<Caller['chain']['matrix']>>;
type Peek = Awaited<ReturnType<Caller['chain']['branchPeek']>>;
type Branch = Matrix['branches'][number];
type LoadedBranch = Extract<Branch, { status: 'ok' }>;
type SP = Record<string, string | string[] | undefined>;

const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

/** The current URL with `changes` applied (null drops a key). */
function hrefWith(sp: SP, changes: Record<string, string | null>): string {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(sp)) {
    const s = one(v);
    if (s !== undefined && !(k in changes)) q.set(k, s);
  }
  for (const [k, v] of Object.entries(changes)) if (v !== null) q.set(k, v);
  const qs = q.toString();
  return `/dashboard/chain/matrix${qs ? `?${qs}` : ''}`;
}

function monthLabel(month: string, locale: Locale): string {
  const [y, m] = month.split('-').map(Number) as [number, number];
  return formatDate(new Date(Date.UTC(y, m - 1, 15, 12)), locale, { month: 'short', year: '2-digit' });
}

/** Leak share of spend → a calm-to-warm tint (text ≥4.5:1 on every tint; same bands as the chain heatmap). */
function heatClass(pct: number | null, leak: number): string {
  if (pct === null) return leak > 0 ? 'bg-warn/30 text-ink' : 'bg-surface-2 text-subtle';
  if (pct <= 0) return 'bg-primary/10 text-primary';
  if (pct < 0.015) return 'bg-gold/20 text-gold';
  if (pct < 0.03) return 'bg-warn/30 text-ink';
  return 'bg-danger/30 text-ink';
}

const STATE_TONE: Record<'no_data' | 'pending' | 'clean' | 'leak', BadgeTone> = {
  no_data: 'neutral', // T4
  pending: 'neutral', // T4: waiting, never a false alarm
  clean: 'accent', // T3 calm
  leak: 'warning',
};

/** A figure that opens the panel: at the physical right of its column, and 44 px by 44 px under a finger. */
const FIGURE_LINK =
  'inline-flex items-center hover:text-primary ltr:justify-end [@media(pointer:coarse)]:min-h-11 [@media(pointer:coarse)]:min-w-11';

/** A cell of a branch that was loaded; one that was not shows its message in the place of every cell. */
const loaded = (cell: (b: LoadedBranch) => React.ReactNode) => (b: Branch) => (b.status === 'ok' ? cell(b) : null);

export default async function ChainMatrixPage({ searchParams }: { searchParams: Promise<SP> }) {
  const [caller, t, locale, sp] = await Promise.all([createServerCaller(), getT(chain), getLocale(), searchParams]);
  const view = parseView(sp);
  const viewInput = { period: view.period, ...(view.period === 'custom' ? { from: view.from, to: view.to } : {}) };
  const scopeRaw = one(sp.b);
  const peekId = one(sp.peek);

  let data: Matrix | null = null;
  let blocked: 'entitlement' | 'role' | 'notFound' | null = null;
  try {
    data = await caller.chain.matrix({ view: viewInput, compare: view.compare, scope: scopeRaw });
  } catch (err) {
    if (entitlementCauseOf(err)) blocked = 'entitlement';
    else if (err instanceof TRPCError && err.code === 'FORBIDDEN') blocked = 'role';
    else if (err instanceof TRPCError && err.code === 'NOT_FOUND') blocked = 'notFound';
    else throw err;
  }

  if (!data) {
    return (
      <div>
        <SectionHeader level={1} title={t('matrix.title')} subtitle={t('matrix.subtitle')} />
        {blocked === 'entitlement' ? (
          <EntitlementUpsell feature="chain" title={t('dashboard.upsell')} />
        ) : blocked === 'notFound' ? (
          <EmptyState
            icon={<Network className="h-6 w-6" />}
            title={t('errors.notFound')}
            action={
              <Link href={hrefWith(sp, { b: null, peek: null })} className="font-semibold text-primary hover:text-ink">
                {t('matrix.scopeAll')}
              </Link>
            }
          />
        ) : (
          <EmptyState icon={<Network className="h-6 w-6" />} title={t('dashboard.ownerOnly')} description={t('dashboard.ownerOnlyBody')} />
        )}
      </div>
    );
  }

  let peek: Peek | null = null;
  if (peekId) {
    peek = await caller.chain.branchPeek({ restaurantId: peekId, view: viewInput }).catch(() => null);
  }

  const ils = (v: number) => formatIls(v, { locale });
  const pct = (v: number | null) => (v === null ? '—' : formatPercent(v, locale, 1));
  const compared = data.compare !== 'off';
  const ok = data.branches.filter((b) => b.status === 'ok');
  // Display only: each row rounded like its own dashboard; the printed total is their sum (= the chain KPIs).
  const leakShown = wholeShekelRows(ok.map((b) => b.leakIls));
  const leakRow = new Map(ok.map((b, i) => [b.restaurantId, leakShown.rows[i]!]));
  const newestFirst = [...data.months].reverse(); // RTL: the newest month sits next to the names
  const { totals } = data;
  const activeId = data.pool.find((b) => b.isActive)?.restaurantId ?? null;
  const periodLabel = data.periodStart && data.periodEnd ? rangeLabel(view.period, data.periodStart, data.periodEnd, locale) : '';
  const peekHref = (id: string) => hrefWith(sp, { peek: id });
  const money = (v: number | null) => (v === null ? <span className="text-subtle">{t('matrix.recoveryOff')}</span> : ils(v));
  const monthOf = (b: LoadedBranch, m: string) => b.trend.find((p) => p.month === m);
  const monthPct = (b: LoadedBranch, m: string) => {
    const share = monthOf(b, m)?.leakPct ?? null;
    return share === null ? '—' : formatPercent(share, locale, 1);
  };
  const monthTint = (b: LoadedBranch, m: string) => heatClass(monthOf(b, m)?.leakPct ?? null, monthOf(b, m)?.leakIls ?? 0);
  const monthTitle = (b: LoadedBranch, m: string) => {
    const c = monthOf(b, m);
    return c ? `${monthLabel(m, locale)} · ${ils(c.leakIls)}` : monthLabel(m, locale);
  };

  return (
    <div className={cn(peek && 'lg:pe-[540px]')}>
      <SectionHeader
        level={1}
        title={t('matrix.title')}
        subtitle={
          <>
            {t('matrix.subtitle')}{' '}
            <Link href="/dashboard/chain" data-row-link="" className="font-semibold text-primary hover:text-ink" data-testid="matrix-back">
              {t('matrix.back')}
            </Link>
          </>
        }
      />
      <ViewToolbar page="chain" view={view} period compare saved={false} />

      {/* Scope chips: the URL is the source of truth, a click is a soft navigation (no reload). */}
      <nav aria-label={t('matrix.scopeLabel')} className="mb-4 flex flex-wrap gap-2" data-testid="matrix-scope">
        {[{ key: 'all', label: t('matrix.scopeAll'), href: hrefWith(sp, { b: null, peek: null }), on: data.scope.kind === 'all' }, ...data.pool.map((b) => ({
          key: b.restaurantId,
          label: b.name,
          href: hrefWith(sp, { b: b.restaurantId, peek: null }),
          on: data.scope.kind === 'branch' && data.scope.restaurantId === b.restaurantId,
        }))].map((c) => (
          <Link scroll={false}
            key={c.key}
            href={c.href}
            aria-current={c.on ? 'true' : undefined}
            data-row-link=""
            className={cn(
              'rounded-full px-3 py-1 text-sm ring-1',
              c.on ? 'bg-info/12 text-ink ring-info/40 font-semibold' : 'bg-surface text-muted ring-line hover:text-ink',
            )}
          >
            {c.label}
          </Link>
        ))}
      </nav>

      <p className="mb-3 text-xs text-subtle" data-testid="matrix-period">
        {periodLabel}
      </p>
      {data.truncated ? <p className="mb-3 text-xs text-warn">{t('dashboard.truncated', { count: formatNumber(data.branches.length, locale) })}</p> : null}
      {totals.partial ? (
        <p role="status" className="mb-3 rounded-lg bg-warn/12 px-3 py-2 text-sm text-ink ring-1 ring-warn/25" data-testid="matrix-partial">
          {t('matrix.partial')}
        </p>
      ) : null}

      <PlainTable
        testId="matrix-table"
        caption={t('matrix.title')}
        rows={data.branches}
        rowKey={(b) => b.restaurantId}
        rowMarks={(b) => ({ 'data-testid': b.status === 'error' ? 'matrix-row-error' : 'matrix-row', 'data-branch': b.restaurantId })}
        href={(b) => (b.status === 'error' ? undefined : peekHref(b.restaurantId))}
        scroll={false}
        selected={(b) => peek?.restaurantId === b.restaurantId}
        perLine={3}
        tight
        className="[--cell-px:12px]"
        instead={(b) =>
          b.status === 'error' ? (
            <span role="status" className="block rounded-lg bg-warn/12 px-3 py-2 ring-1 ring-warn/25">
              {t('matrix.branchError', { name: b.name })}
            </span>
          ) : null
        }
        // Pinned total row = the chain KPIs.
        total={{
          label: t('matrix.total'),
          testId: 'matrix-total',
          cells: {
            leak: ils(leakShown.total),
            leakPct: pct(totals.leakPct),
            delta: totals.prevLeakIls === null ? '—' : ils(totals.leakIls - totals.prevLeakIls),
            awaiting: ils(totals.awaitingIls),
            openCredit: money(totals.openCreditIls),
            recovered: money(totals.recoveredIls),
            completeness: pct(totals.completeness),
          },
        }}
        columns={[
          {
            id: 'branch',
            header: t('matrix.cols.branch'),
            identity: true,
            cell: (b) => <span className="font-semibold" {...originalProps(b.name)}>{b.name}</span>,
          },
          ...newestFirst.map((m): PlainColumn<Branch> => ({
            id: m,
            header: monthLabel(m, locale),
            tint: true,
            cell: loaded((b) => (
              <Link
                href={peekHref(b.restaurantId)}
                scroll={false}
                title={monthTitle(b, m)}
                data-row-link=""
                className={cn('flex items-center justify-center rounded px-1 py-1 text-xs tabular-nums', monthTint(b, m))}
              >
                {monthPct(b, m)}
              </Link>
            )),
            mobileCell: loaded((b) => <span className={cn('block rounded px-1 py-1.5 tabular-nums', monthTint(b, m))}>{monthPct(b, m)}</span>),
          })),
          {
            id: 'state',
            header: t('matrix.cols.state'),
            kind: 'status',
            mobile: 'primary',
            fold: true,
            cell: loaded((b) => <Badge tone={STATE_TONE[b.state]} className="whitespace-nowrap">{t(`matrix.state.${b.state}`)}</Badge>),
          },
          {
            id: 'leak',
            header: t('matrix.cols.leak'),
            kind: 'money',
            cell: loaded((b) => {
              const v = leakRow.get(b.restaurantId);
              // A missing row is "—", never a ₪0 door (G-16).
              if (v === undefined) return <span className="text-subtle" data-testid="matrix-leak">—</span>;
              return (
                <DrillLink
                  href={peekHref(b.restaurantId)}
                  totalAgorot={Math.round(v * 100)}
                  label={`${t('matrix.cols.leak')} · ${b.name}`}
                  context="hero"
                  className={FIGURE_LINK}
                >
                  <span data-testid="matrix-leak">{ils(v)}</span>
                </DrillLink>
              );
            }),
            // The card opens the same panel, so its figures are not doors of their own.
            mobileCell: loaded((b) => (leakRow.has(b.restaurantId) ? ils(leakRow.get(b.restaurantId)!) : '—')),
          },
          { id: 'leakPct', header: t('matrix.cols.leakPct'), kind: 'number', cell: loaded((b) => pct(b.leakPct)) },
          ...(compared
            ? [{ id: 'delta', header: t('matrix.cols.delta'), kind: 'money' as const, fold: true, cell: loaded((b) => (b.leakDeltaIls === null ? '—' : ils(b.leakDeltaIls))) }]
            : []),
          {
            id: 'awaiting',
            header: t('matrix.cols.awaiting'),
            kind: 'money',
            cell: loaded((b) => (
              <DrillLink
                href={peekHref(b.restaurantId)}
                totalAgorot={Math.round(b.awaitingIls * 100)}
                label={`${t('matrix.cols.awaiting')} · ${b.name}`}
                context="line"
                className={FIGURE_LINK}
              >
                {ils(b.awaitingIls)}
              </DrillLink>
            )),
            mobileCell: loaded((b) => ils(b.awaitingIls)),
          },
          { id: 'openCredit', header: t('matrix.cols.openCredit'), kind: 'money', cell: loaded((b) => money(b.openCreditIls)) },
          { id: 'recovered', header: t('matrix.cols.recovered'), kind: 'money', fold: true, cell: loaded((b) => money(b.recoveredIls)) },
          { id: 'completeness', header: t('matrix.cols.completeness'), kind: 'number', fold: true, cell: loaded((b) => pct(b.completeness)) },
        ]}
      />

      {peek ? (
        <aside
          aria-label={t('matrix.peek.title', { name: peek.name })}
          className="mt-6 w-full rounded-2xl bg-surface p-4 shadow-lg ring-1 ring-line lg:fixed lg:end-4 lg:top-20 lg:mt-0 lg:max-h-[calc(100vh-6rem)] lg:w-[520px] lg:overflow-y-auto"
          data-testid="matrix-peek"
        >
          <div className="mb-3 flex items-start justify-between gap-3">
            <h2 className="text-base font-semibold text-ink" {...originalProps(peek.name)}>
              {t('matrix.peek.title', { name: peek.name })}
            </h2>
            <Link scroll={false} href={hrefWith(sp, { peek: null })} aria-label={t('matrix.peek.close')} data-row-link="" className="justify-center rounded p-1 text-muted hover:text-ink">
              <X className="h-4 w-4" aria-hidden="true" />
            </Link>
          </div>
          <p className="mb-4 text-sm text-muted">
            <span className="font-mono font-semibold tabular-nums text-ink">{ils(peek.leakIls)}</span> · {pct(peek.leakPct)}
          </p>
          <h3 className="mb-2 text-xs font-semibold text-subtle">{t('matrix.peek.biggest')}</h3>
          {peek.biggestInvoices.length === 0 ? (
            <p className="mb-4 text-sm text-muted">{t('matrix.peek.none')}</p>
          ) : (
            <ul className="mb-4 space-y-2" data-testid="matrix-peek-invoices">
              {peek.biggestInvoices.map((inv) => (
                <li key={inv.invoiceId} className="flex items-center justify-between gap-3 rounded-lg bg-surface-2 px-3 py-2 text-sm">
                  <span className="min-w-0 break-words text-ink">
                    {(locale === 'en' ? inv.supplierNameEn : null) ?? inv.supplierName ?? '—'}
                    {inv.invoiceNumber ? <span className="text-subtle"> · {inv.invoiceNumber}</span> : null}
                  </span>
                  <span className="flex shrink-0 items-center gap-3">
                    <span className="font-mono tabular-nums text-ink">{ils(inv.leakIls)}</span>
                    {peek.restaurantId === activeId ? (
                      <Link scroll={false} href={`/dashboard/invoices/${inv.invoiceId}`} data-row-link="" className="font-semibold text-primary hover:text-ink" data-testid="matrix-peek-open">
                        {t('matrix.peek.openInvoice')}
                      </Link>
                    ) : null}
                  </span>
                </li>
              ))}
            </ul>
          )}
          {peek.restaurantId !== activeId && peek.biggestInvoices[0] ? (
            <SwitchBranchButton
              restaurantId={peek.restaurantId}
              branchName={peek.name}
              then={`/dashboard/invoices/${peek.biggestInvoices[0].invoiceId}`}
              label={t('matrix.peek.switchFirst')}
              testId="matrix-peek-switch"
            />
          ) : null}
          {peek.topSuppliers.length > 0 ? (
            <>
              <h3 className="mb-2 mt-4 text-xs font-semibold text-subtle">{t('matrix.peek.topSuppliers')}</h3>
              <ul className="space-y-1 text-sm">
                {peek.topSuppliers.map((s) => (
                  <li key={s.supplierId ?? s.name ?? ''} className="flex justify-between gap-3">
                    <span className="min-w-0 break-words text-ink">{(locale === 'en' ? s.nameEn : null) ?? s.name ?? '—'}</span>
                    <span className="font-mono tabular-nums text-ink">{ils(s.leakIls)}</span>
                  </li>
                ))}
              </ul>
            </>
          ) : null}
        </aside>
      ) : null}
    </div>
  );
}
