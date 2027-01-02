import { Suspense } from 'react';
import Link from 'next/link';
import { ReceiptText } from 'lucide-react';
import { auth } from '@/auth';
import { createServerCaller } from '@/lib/trpc/server';
import { enabledFeatures } from '@/lib/ingest/features';
import { getLocale, getT } from '@/lib/i18n/server';
import { bankTransfers as bankTransfersNs } from '@/lib/i18n/messages/bankTransfers';
import { payRun as payRunNs } from '@/lib/i18n/messages/payRun';
import { EmptyState, SectionHeader } from '@/lib/components';
import { viewDefaults } from '@/lib/components/views/defaults';
import { formatDate, formatNumber } from '@/lib/i18n/format';
import type { GapRole, InvoiceHoldingEntry } from '@/lib/invoices/types';
import { AREA_TIME_ZONE, roleWord } from '@/lib/invoices/words';
import { displayName } from '../vocab';
import { BranchStrip, BranchStripPlaceholder, readsBranches } from '../../chain/branch-strip';
import { formatIls } from '@/lib/money';
import { PaidNotes } from './comes-off';
import { PayRunExport } from './export-button';
import { PayRunSelection } from './selection';
import { localMonth } from './dates';
import { agorotOf, allUnknown, buildPayRun, holdingChunks, type PayRunRow } from './model';
import { MonthChip } from './month-chip';
import { creditLineAmount, csvColumns, groupFileTitle, heldCsvRow, payableCsvRow, sentenceText, type Ctx } from './text';
import { PayRunTiles } from './tiles';
import { HeldGroups } from './held';
import { PayableTable } from './payable';
import { PastPayments } from './past-offer';
import { StatusDot } from '@/lib/components/feedback';

/**
 * `invoices.holding` answers at most this many ids a call (INV-00's `HOLDING_MAX_IDS`, which the
 * package does not export: a copy, named in the pull request).
 */
const HOLDING_MAX_IDS = 200;
/** Calls in flight at once: each holds one tenant transaction of the server's small pool. */
const HOLDING_CONCURRENCY = 2;

type Caller = Awaited<ReturnType<typeof createServerCaller>>;

/** The Israeli day of an instant, 'YYYY-MM-DD'. */
const dayOf = (iso: string) => new Intl.DateTimeFormat('en-CA', { timeZone: AREA_TIME_ZONE }).format(new Date(iso));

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
 * can be paid, in one table by due date, where chosen invoices are marked as paid (never the filled
 * button; the server switch PAY_RUN_MARK_PAID turns it off). The owner reads first which of them wait
 * for the owner alone, and, until used or dismissed, a quiet offer to mark the old ones together. `?m=0|-1` keeps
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

  // No back link: the reference's head is the title, the quiet chip and the export (SPEC §6.1); the pay run
  // and "אישורים" are both items of the menu and of the phone's bar (lib/nav/routes/approvals.ts).
  if (!data.enabled) {
    return (
      <div>
        <SectionHeader level={1} title={t('title')} />
        <EmptyState icon={<ReceiptText className="h-6 w-6" />} title={t('disabled')} />
      </div>
    );
  }

  const [entries, session, filesWaiting, tb] = await Promise.all([readHoldings(caller, data.rows), auth(), caller.bankTransfers.waiting(), getT(bankTransfersNs)]);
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
  const features = await enabledFeatures(session?.user?.restaurantId);
  const releases = features.includes('consolidatedMatch');
  // The credits suppliers already gave, not used yet: including VAT, so beside the open gaps, never added to them.
  const given = features.includes('recovery') ? await caller.recovery.credits().catch(() => null) : null;
  const givenAgorot = given ? given.waiting.reduce((n, c) => n + c.leftAgorot, 0) : 0;
  const ctx: Ctx = { t, locale, now, timeZone: model.timeZone ?? AREA_TIME_ZONE, today: data.today, releases, mayRelease: releases && (role === 'owner' || role === 'manager') };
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

  // The owner's own rows, and whether an older month still has something to mark.
  const onlyYou = data.markPaidEnabled ? model.payable.filter((p) => p.row.ownerOnly && p.row.canMark).length : 0;
  const hasPast = model.payable.some((p) => dayOf(p.row.invoiceDate) < `${data.today.slice(0, 7)}-01`);

  const filterHref = (m: 0 | -1 | undefined) => `/dashboard/approvals/pay-run${m === undefined ? '' : `?m=${m}`}`;
  const month = data.monthStart ? formatDate(data.monthStart, locale, { month: 'long', year: 'numeric' }) : '';

  return (
    // The bookkeeper's dense rows at a desk (DS3 §7): the shell's density, set here too so the rows
    // can tighten as the desk's do (`group-data-[density=compact]/payrun:`); regular on a touch device.
    <div className="group/payrun" data-density={dense ? 'compact' : undefined}>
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
      {readsBranches(role) ? (
        <Suspense fallback={<BranchStripPlaceholder kind="payRun" />}>
          <BranchStrip
            kind="payRun"
            monthOffset={monthOffset}
            then={monthOffset === undefined ? '/dashboard/approvals/pay-run' : `/dashboard/approvals/pay-run?m=${monthOffset}`}
          />
        </Suspense>
      ) : null}

      {/* The reference's quiet chip "כל מה שפתוח" (SPEC §6.1), with main's month filter behind it: all open /
          this invoice month / last invoice month. Closed, only the period in force shows. */}
      <MonthChip
        filterLabel={t('desk.filterLabel')}
        choices={([undefined, 0, -1] as const).map((m) => ({
          href: filterHref(m),
          label: m === undefined ? t('desk.all') : m === 0 ? t('month.this') : t('month.last'),
          current: m === monthOffset,
          testId: m === undefined ? 'payrun-month-all' : `payrun-month-${m === 0 ? 'this' : 'last'}`,
        }))}
      />

      <PayRunTiles
        locale={locale}
        payable={{
          label: t('desk.payable'),
          count: data.totals.payableCount,
          agorot: agorotOf(data.totals.payableIls),
          allUnknown: allUnknown(model.payable),
        }}
        held={{
          label: t('desk.held'),
          count: data.totals.heldCount,
          agorot: agorotOf(data.totals.heldIls),
          allUnknown: allUnknown(heldRows),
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
        ) : givenAgorot === 0 ? (
          t('desk.zeroCredit')
        ) : null}
        {givenAgorot > 0 ? (
          <span data-testid="payrun-credit-given" className={credit ? 'block' : undefined}>
            {t('desk.creditGiven', { amount: formatIls(givenAgorot / 100, { locale, maximumFractionDigits: 2 }) })}
          </span>
        ) : null}
      </p>

      {/* AU-19: a file that went to the bank and was not marked. Only where the bank file is on. */}
      {filesWaiting.files > 0 ? (
        <p className="mb-2 flex flex-wrap items-center gap-x-2 text-sub text-fg" data-testid="payrun-files">
          <StatusDot tone="warn" />
          {tb('files.waiting', { count: filesWaiting.files })}
          <Link href="/dashboard/approvals/pay-run/transfers" className="touch-target inline-flex min-h-6 items-center font-medium underline underline-offset-2">
            {tb('files.open')}
          </Link>
        </p>
      ) : null}

      {data.past ? (
        <PastPayments
          standing={data.past.standing ? { markId: data.past.standing.markId, count: data.past.standing.count, on: formatDate(data.past.standing.at, locale) } : null}
          offer={data.past.offer && hasPast}
        />
      ) : null}

      <PaidNotes />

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
              {onlyYou > 0 ? (
                <p className="mb-2 flex items-center gap-1.5 text-sub text-fg" data-testid="payrun-only-you">
                  <StatusDot tone="warn" />
                  {t('mark.onlyYouCount', { count: onlyYou })}
                </p>
              ) : null}
              <PayRunSelection
                rows={model.payable.map((p) => ({
                  invoiceId: p.row.invoiceId,
                  invoiceNumber: p.row.invoiceNumber,
                  invoiceStatus: p.row.invoiceStatus,
                  agorot: p.agorot,
                  creditOpen: p.row.creditIls > 0,
                  canMark: p.row.canMark,
                  noAmount: p.row.noAmount,
                  csv: csvByInvoice.get(p.row.invoiceId)!,
                }))}
                markPaidEnabled={data.markPaidEnabled}
                csvColumns={columns}
                csvFile={csvFile}
              >
                <PayableTable
                  rows={model.payable}
                  totalAgorot={model.payableAgorot}
                  count={data.totals.payableCount}
                  figuresOnly={figuresOnly}
                  marking={data.markPaidEnabled}
                  inFile={{ ids: new Set(filesWaiting.invoiceIds), text: tb('files.inRow') }}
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
