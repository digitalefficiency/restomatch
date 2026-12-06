import { Suspense } from 'react';
import Link from 'next/link';
import { ReceiptText } from 'lucide-react';
import { auth } from '@/auth';
import { createServerCaller } from '@/lib/trpc/server';
import { getLocale, getT } from '@/lib/i18n/server';
import { payRun as payRunNs } from '@/lib/i18n/messages/payRun';
import { EmptyState, SectionHeader, cn } from '@/lib/components';
import { DirIcon } from '@/lib/components/icon/Icon';
import { viewDefaults } from '@/lib/components/views/defaults';
import { formatDate, formatNumber } from '@/lib/i18n/format';
import type { GapRole, InvoiceHoldingEntry } from '@/lib/invoices/types';
import { AREA_TIME_ZONE, roleWord } from '@/lib/invoices/words';
import { displayName } from '../vocab';
import { BranchStrip } from '../../chain/branch-strip';
import { PayRunExport } from './export-button';
import { PayRunSelection } from './selection';
import { localMonth } from './dates';
import { agorotOf, allUnknown, buildPayRun, holdingChunks, unknownCount, type PayRunRow } from './model';
import { creditLineAmount, csvColumns, groupFileTitle, heldCsvRow, payableCsvRow, sentenceText, type Ctx } from './text';
import { PayRunTiles } from './tiles';
import { HeldGroups } from './held';
import { PayableTable } from './payable';

/**
 * `invoices.holding` answers at most this many ids a call (INV-00's `HOLDING_MAX_IDS`, which the
 * package does not export: a copy, named in the pull request).
 */
const HOLDING_MAX_IDS = 200;
/** Calls in flight at once: each holds one tenant transaction of the server's small pool. */
const HOLDING_CONCURRENCY = 2;

type Caller = Awaited<ReturnType<typeof createServerCaller>>;

/**
 * Who holds every listed invoice, from `invoices.holding` (INV-00), asked in calls of at most 200
 * ids, the held rows first and at most two calls at a time (`payRun.list` has no upper bound, and
 * the payable rows' entries only feed their notes). A call that fails leaves its rows without an
 * entry: they show their `payRun.list` reason and no role, and the sentence prints no sum.
 */
async function readHoldings(caller: Caller, rows: readonly PayRunRow[]): Promise<Map<string, InvoiceHoldingEntry>> {
  const chunks = holdingChunks(rows, HOLDING_MAX_IDS);
  const out = new Map<string, InvoiceHoldingEntry>();
  for (let at = 0; at < chunks.length; at += HOLDING_CONCURRENCY) {
    const batch = chunks.slice(at, at + HOLDING_CONCURRENCY);
    const settled = await Promise.allSettled(batch.map((invoiceIds) => caller.invoices.holding({ invoiceIds })));
    settled.forEach((s, i) => {
      if (s.status === 'fulfilled') for (const e of s.value) out.set(e.invoiceId, e);
      else console.error(`[pay-run] invoices.holding failed for ${batch[i]!.length} ids`, s.reason);
    });
  }
  return out;
}

/**
 * INV-03 · the pay run: why each invoice is held, and what can be paid. Held invoices are grouped
 * by who holds them (the viewer's own decisions first), each group with its sum, adding up to
 * "בהשהיה"; one sentence sets the gaps against what they hold; one "להחלטה" per group; then what
 * can be paid, in one table by due date. Nothing here records a payment ("סמנו כשולם" stays
 * behind the server flag PAY_RUN_MARK_PAID and is never the filled button). `?m=0|-1` keeps
 * the "by invoice month" filter. No route-level loading file (it stalled this filter's soft navigation).
 */
export default async function PayRunPage({
  searchParams,
}: {
  searchParams: Promise<{ m?: string }>;
}) {
  const sp = await searchParams;
  const monthOffset: 0 | -1 | undefined = sp.m === '-1' ? -1 : sp.m === '0' ? 0 : undefined;
  const caller = await createServerCaller();
  const [t, locale] = await Promise.all([getT(payRunNs), getLocale()]);
  // One instant for both reads: the server's buckets and day counts and the page's waits agree.
  const now = new Date();
  const data = await caller.payRun.list(monthOffset === undefined ? { now } : { monthOffset, now });

  const back = (
    <Link
      href="/dashboard/approvals"
      className="mb-3 -ms-2 touch-target inline-flex items-center gap-1 rounded-control px-2 py-1 text-sm font-medium text-muted hover:text-ink"
    >
      <DirIcon kind="back" />
      {t('back')}
    </Link>
  );

  if (!data.enabled) {
    return (
      <div>
        {back}
        <SectionHeader level={1} title={t('title')} />
        <EmptyState icon={<ReceiptText className="h-6 w-6" />} title={t('disabled')} />
      </div>
    );
  }

  const [entries, session] = await Promise.all([readHoldings(caller, data.rows), auth()]);
  // The session's role: the one the server answered `invoices.holding` (`mine`, `canAct`) and
  // `payRun.list` (`canAnswer`) with, so the page never disagrees with its own data. The page is a
  // finance page: only the owner, the manager and the bookkeeper reach it.
  const role = session?.user?.role ?? null;
  const viewer: GapRole = role === 'manager' || role === 'bookkeeper' ? role : 'owner';
  // Dense rows by default for the bookkeeper at a desk, else the stored choice; regular on a touch device.
  const dense = (await viewDefaults(role)).density === 'compact';
  // ₪ once in the column head is the bookkeeper's compact table only (owner decision D8): the owner
  // and the manager get ₪ beside every amount, whatever density they chose.
  const figuresOnly = role === 'bookkeeper' && dense;

  const model = buildPayRun(data.rows, entries);
  // The held tile's invoices: every group's rows (an included invoice is in no tile).
  const heldRows = model.groups.flatMap((g) => g.rows);
  // "+ N ללא סכום ידוע" under a tile only some of whose invoices have no total.
  const plusUnknown = (rows: readonly { agorot: number }[]) => {
    const n = unknownCount(rows);
    return n > 0 && !allUnknown(rows) ? t('payable.plusUnknown', { count: n }) : null;
  };
  // The tiles print the server's totals and the groups the model's sums: they must agree to the agora.
  if (
    model.heldAgorot !== agorotOf(data.totals.heldIls) ||
    model.heldCount !== data.totals.heldCount ||
    model.payableAgorot !== agorotOf(data.totals.payableIls) ||
    model.payable.length !== data.totals.payableCount ||
    model.credit.agorot !== agorotOf(data.totals.creditIls)
  ) {
    console.error('[pay-run] the groups do not add up to the tiles', {
      held: [model.heldAgorot, agorotOf(data.totals.heldIls), model.heldCount, data.totals.heldCount],
      payable: [model.payableAgorot, agorotOf(data.totals.payableIls), model.payable.length, data.totals.payableCount],
      credit: [model.credit.agorot, agorotOf(data.totals.creditIls)],
    });
  }
  const ctx: Ctx = { t, locale, now, timeZone: model.timeZone ?? AREA_TIME_ZONE, today: data.today };
  const supplierOf = (r: { row: PayRunRow }) => displayName(locale, r.row.supplierName, r.row.supplierNameEn) || '—';
  const credit = creditLineAmount(model.credit, ctx);

  // The export: what the screen shows, row by row, with the reason and the basis of every amount.
  const columns = csvColumns(t);
  const payableName = t('desk.payable');
  const csvHeld = model.groups.flatMap((g) => {
    const name = groupFileTitle(g, viewer, ctx);
    return [...g.rows, ...g.included].map((r) => heldCsvRow(r, g, name, supplierOf(r), ctx));
  });
  const csvPayable = model.payable.map((p) => payableCsvRow(p, payableName, supplierOf(p), ctx));
  const csvByInvoice = new Map(model.payable.map((p, i) => [p.row.invoiceId, csvPayable[i]!]));
  const csvFile = t('csv.file', { month: data.monthStart ? localMonth(data.monthStart) : data.today }, { raw: ['month'] });

  const filterHref = (m: 0 | -1 | undefined) => `/dashboard/approvals/pay-run${m === undefined ? '' : `?m=${m}`}`;
  const month = data.monthStart ? formatDate(data.monthStart, locale, { month: 'long', year: 'numeric' }) : '';

  return (
    // The bookkeeper's dense rows at a desk (DS3 §7): the shell's density, set here too so the rows
    // can tighten as the desk's do (`group-data-[density=compact]/payrun:`); regular on a touch device.
    <div className="group/payrun" data-density={dense ? 'compact' : undefined}>
      {back}
      <SectionHeader
        level={1}
        title={t('title')}
        action={
          data.rows.length > 0 ? (
            <PayRunExport
              label={t('csv.button', { role: roleWord('bookkeeper', 'to', locale) })}
              filename={csvFile}
              columns={columns}
              rows={[...csvHeld, ...csvPayable]}
            />
          ) : undefined
        }
      />

      {/* W3-01: the per-branch strip (chain owners / bookkeepers with 2+ branches only). It streams
          in on its own (one pay-run read per branch), so it never holds up the page (review 4 of #384). */}
      <Suspense fallback={null}>
        <BranchStrip
          kind="payRun"
          monthOffset={monthOffset}
          then={monthOffset === undefined ? '/dashboard/approvals/pay-run' : `/dashboard/approvals/pay-run?m=${monthOffset}`}
        />
      </Suspense>

      {/* All open / this invoice month / last invoice month. */}
      <nav aria-label={t('desk.filterLabel')} className="mb-5 inline-flex rounded-control border border-line-rule bg-surface-sunken p-0.5 text-body-sm">
        {([undefined, 0, -1] as const).map((m) => (
          // A plain document link: same-route search-param soft navigations stalled under a loading boundary.
          <a
            key={String(m)}
            href={filterHref(m)}
            aria-current={m === monthOffset ? 'page' : undefined}
            data-testid={m === undefined ? 'payrun-month-all' : `payrun-month-${m === 0 ? 'this' : 'last'}`}
            className={cn(
              'touch-target inline-flex items-center rounded-control px-3 py-1 font-medium transition-colors',
              m === monthOffset ? 'bg-surface text-fg shadow-e1' : 'text-fg-secondary hover:text-fg',
            )}
          >
            {m === undefined ? t('desk.all') : m === 0 ? t('month.this') : t('month.last')}
          </a>
        ))}
      </nav>

      <PayRunTiles
        locale={locale}
        payable={{
          label: t('desk.payable'),
          count: data.totals.payableCount,
          agorot: agorotOf(data.totals.payableIls),
          allUnknown: allUnknown(model.payable),
          plus: plusUnknown(model.payable),
        }}
        held={{
          label: t('desk.held'),
          count: data.totals.heldCount,
          agorot: agorotOf(data.totals.heldIls),
          allUnknown: allUnknown(heldRows),
          plus: plusUnknown(heldRows),
        }}
        basis={t('basis.incl')}
        unknown={t('payable.unknown')}
        sentence={sentenceText(model.sentence, ctx)}
      />

      {/* The credit is a calm sentence in ink (a fresh credit request is neutral, never green), never a
          ₪0 tile; its amount states its VAT basis, or that its bases differ (never a guessed one). */}
      <p className="mb-2 text-sub text-fg-secondary" data-testid="payrun-credit">
        {credit ? (
          <>
            {t('desk.credit')}: <bdi className="num font-medium text-fg">{credit}</bdi>
          </>
        ) : (
          t('desk.zeroCredit')
        )}
      </p>

      {data.rows.length === 0 ? (
        <EmptyState
          className="mt-8"
          icon={<ReceiptText className="h-6 w-6" />}
          title={month ? t('empty', { month }) : t('emptyAll')}
        />
      ) : (
        <>
          <HeldGroups groups={model.groups} viewer={viewer} ctx={ctx} supplierOf={supplierOf} canAnswer={data.canAnswer} />
          {model.payable.length > 0 ? (
            <section aria-labelledby="payrun-payable-title" data-testid="payrun-payable" className="mt-8">
              <div className="mb-2 flex items-baseline gap-2">
                <h2 id="payrun-payable-title" className="text-title-sm text-fg">
                  {payableName}
                </h2>
                <span className="num text-body-sm text-fg-tertiary">{formatNumber(data.totals.payableCount, locale)}</span>
              </div>
              <PayRunSelection
                rows={model.payable.map((p) => ({
                  invoiceId: p.row.invoiceId,
                  invoiceNumber: p.row.invoiceNumber,
                  invoiceStatus: p.row.invoiceStatus,
                  agorot: p.agorot,
                  csv: csvByInvoice.get(p.row.invoiceId)!,
                }))}
                markPaidEnabled={data.markPaidEnabled}
                today={data.today}
                csvColumns={columns}
                csvFile={csvFile}
              >
                <PayableTable
                  rows={model.payable}
                  totalAgorot={model.payableAgorot}
                  count={data.totals.payableCount}
                  figuresOnly={figuresOnly}
                  ctx={ctx}
                  supplierOf={supplierOf}
                />
              </PayRunSelection>
            </section>
          ) : null}
        </>
      )}
    </div>
  );
}
