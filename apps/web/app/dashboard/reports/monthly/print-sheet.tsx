import type { ComponentProps } from 'react';
import Link from 'next/link';
import { ArrowLeft, ListChecks, TrendingDown, TrendingUp } from 'lucide-react';
import { Badge, Card, cn } from '@/lib/components';
import { StatusDot } from '@/lib/components/feedback';
import { MetricTile, Money } from '@/lib/components/money';
import type { Locale } from '@/lib/i18n/config';
import { formatDate } from '@/lib/i18n/format';
import { getT } from '@/lib/i18n/server';
import { overview as overviewNs } from '@/lib/i18n/messages/overview';
import { reports as reportsNs } from '@/lib/i18n/messages/reports';
import type { SameDaysChange } from '../../home/same-days';
import type { createServerCaller } from '@/lib/trpc/server';
import type { Delta, NextStep, ReportStatus, pctState } from './logic';
import { Corrections } from './corrections';
import { rich } from './rich';

/**
 * The printed report. DS3-08 gave the screen a new layout; the printed page stays what it was, so its cover and its
 * first part keep their old markup here. Never shown on a screen (`hidden print:block`), so it carries no test ids
 * and no headings of its own.
 */
type ReportData = Awaited<
  ReturnType<Awaited<ReturnType<typeof createServerCaller>>['monthlyReport']['preview']>
>['data'];

export async function PrintCover({
  kicker,
  coverMonth,
  coverRestaurant,
  status,
  locale,
}: {
  kicker: string;
  coverMonth: string;
  coverRestaurant: string;
  status: ReportStatus;
  locale: Locale;
}) {
  const t = await getT(reportsNs);
  const day = (iso: string) => formatDate(iso, locale);
  return (
    <div className="hidden print:block">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div className="min-w-0">
          <p className="report-display text-base text-muted">{kicker}</p>
          <p className="report-display mt-1 text-3xl text-ink sm:text-4xl">{coverMonth}</p>
          {coverRestaurant ? (
            <p className="report-display mt-1 text-lg text-ink">{coverRestaurant}</p>
          ) : null}
          <div className="mt-3 flex flex-wrap items-center gap-2">
            <Badge tone="neutral">
              <span>
                {t(`status.${status.state}`, { date: status.date ? day(status.date) : '' })}
              </span>
            </Badge>
            <span className="text-xs text-muted">
              {t(`status.${status.state}Hint`)}
            </span>
          </div>
        </div>
      </div>
    </div>
  );
}

export async function PrintProof(p: {
  data: ReportData;
  closed: ComponentProps<typeof Corrections>['close'] | null;
  month: string;
  offset: number;
  locale: Locale;
  sameDays: SameDaysChange | null;
  delta: Delta | null;
  prevName: string;
  share: ReturnType<typeof pctState>;
  undecidedAgorot: number;
  steps: NextStep[];
  pct: (r: number | null) => string;
}) {
  const {
    data,
    closed,
    month,
    offset,
    locale,
    sameDays,
    delta,
    prevName,
    share,
    undecidedAgorot,
    steps,
    pct,
  } = p;
  const [t, tHome] = await Promise.all([getT(reportsNs), getT(overviewNs)]);
  const tracked = data.recoveryTracked !== false;
  return (
    <div className="hidden space-y-6 print:block">
      {/* T1 — the number, once. */}
      <Card padding="lg" elevated>
        <div className="flex items-center gap-2.5">
          {data.leakAgorot > 0 ? <StatusDot tone="leak" /> : null}
          <p className="text-sm font-semibold text-ink">
            {t('proof.numberTitle', {
              month: formatDate(`${month}-15T12:00:00Z`, locale, { month: 'long' }),
            })}
          </p>
        </div>
        <p className="mt-1 text-ink">
          <Money
            agorot={data.leakAgorot}
            context="hero"
            decimals={2}
            state={data.leakAgorot > 0 ? 'leak' : 'zero'}
            locale={locale}
          />
        </p>
        {sameDays ? (
          'none' in sameDays ? (
            <p className="mt-1 text-sm text-muted">{sameDays.none}</p>
          ) : (
            <p className="mt-1 flex items-center gap-1.5 text-sm font-semibold text-ink">
              {sameDays.direction === 'up' ? (
                <TrendingUp className="h-4 w-4 shrink-0 stroke-danger-dot" aria-hidden="true" />
              ) : sameDays.direction === 'down' ? (
                <TrendingDown className="h-4 w-4 shrink-0" aria-hidden="true" />
              ) : null}
              <span>
                {sameDays.word} {sameDays.text}
              </span>
            </p>
          )
        ) : delta ? (
          <p
            className={cn(
              'mt-1 flex items-center gap-1.5 text-sm font-semibold',
              delta.bad ? 'text-ink' : 'text-muted',
            )}
          >
            {/* The words and the amount stay in ink; only the arrow of a rise is red. */}
            {delta.direction === 'up' ? (
              <TrendingUp className="h-4 w-4 shrink-0 stroke-danger-dot" aria-hidden="true" />
            ) : delta.direction === 'down' ? (
              <TrendingDown className="h-4 w-4 shrink-0" aria-hidden="true" />
            ) : null}
            <span>
              {delta.direction === 'same'
                ? t('delta.same', { month: prevName })
                : rich(
                    t(delta.direction === 'up' ? 'delta.up' : 'delta.down', {
                      amount: '{amount}',
                      month: prevName,
                    }),
                    {
                      amount: (
                        <Money
                          agorot={Math.abs(delta.agorot)}
                          context="inline"
                          decimals={2}
                          locale={locale}
                        />
                      ),
                    },
                  )}
            </span>
          </p>
        ) : null}
        <p className="mt-3 text-sm text-ink">
          {t('proof.number', { withLeak: data.invoicesWithLeak, total: data.invoiceCount })}
        </p>
        <p className="mt-1 text-sm text-muted">
          {share === 'none'
            ? t('proof.pctNone')
            : rich(
                share === 'pct'
                  ? t('proof.pct', { pct: pct(data.leakPct), spend: '{spend}' })
                  : tHome('hero.spendBase', { spend: '{spend}' }),
                {
                  spend: <Money agorot={data.spendAgorot} context="inline" locale={locale} />,
                },
              )}
        </p>
        {share === 'thin' ? (
          <p className="mt-0.5 text-sm text-muted">
            {tHome('hero.thinBase', { count: data.checkedInvoiceCount ?? 0 })}
          </p>
        ) : null}
      </Card>

      {closed ? (
        <Corrections close={closed} locale={locale} print />
      ) : (
        /* T4 — pending invoices: neutral, never an alarm. */
        <Card padding="lg" className="bg-surface-2">
          <p className="text-sm font-semibold text-ink">{t('proof.pendingTitle')}</p>
          <p className="mt-1 text-sm text-muted">
            {data.pendingLinkCount > 0
              ? t('proof.pending', { count: data.pendingLinkCount })
              : t('proof.pendingNone')}
          </p>
        </Card>
      )}

      {/* What happened to the money: green only for what came back; asked for is ink, still open is neutral. */}
      <section>
        <p className="mb-3 text-base font-semibold text-ink">
          {t('proof.moneyTitle')}
          {closed ? <span className="ms-2 text-xs font-normal text-muted">{t('path.asOf', { date: formatDate(data.generatedAt, locale) })}</span> : null}
        </p>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <MetricTile
            label={t('proof.claimed')}
            state="claimed"
            value={<Money agorot={data.claimedAgorot} context="tile" locale={locale} />}
            context={t('proof.claimedHint')}
          />
          {tracked ? (
            <MetricTile
              label={t('proof.returned')}
              state="returned"
              value={<Money agorot={data.returnedAgorot} context="tile" locale={locale} />}
              context={t('proof.returnedHint')}
            />
          ) : null}
          {tracked ? (
            <MetricTile
              label={t('proof.awaiting')}
              state="pending"
              value={<Money agorot={data.outstandingAgorot} context="tile" locale={locale} />}
              context={t('proof.awaitingHint')}
            />
          ) : null}
          <MetricTile
            label={t('proof.undecided')}
            state="pending"
            value={<Money agorot={undecidedAgorot} context="tile" locale={locale} />}
            context={t('proof.undecidedHint')}
          />
        </div>
      </section>

      {/* Next steps: T2 rows (₪ + one verb link); "all clear" is calm. */}
      <section>
        <p className="mb-3 text-base font-semibold text-ink">{t('proof.nextTitle')}</p>
        <ul className="divide-y divide-line overflow-hidden rounded-card border border-line bg-surface">
          {steps.map((s, i) => (
            <StepRow key={`${s.code}-${i}`} step={s} />
          ))}
        </ul>
      </section>

      {/* Audit screen: the rules are the content, so they stay open (IA-SPEC:162). */}
      <Card padding="lg">
        <div className="flex items-start gap-3">
          <ListChecks className="mt-0.5 h-5 w-5 shrink-0 text-muted" aria-hidden="true" />
          <div className="min-w-0">
            <p className="text-sm font-semibold text-ink">{t('proof.rulesTitle')}</p>
            <p className="mt-1 text-sm text-muted">{t('proof.rules')}</p>
            <Link
              href={`/dashboard/leaks/breakdown${offset ? `?m=${offset}` : ''}`}
              data-print-hide
              className="mt-2 inline-flex min-h-11 items-center gap-1 text-sm font-semibold text-primary hover:underline"
            >
              {t('proof.explainLink')}
              <ArrowLeft className="h-4 w-4 ltr:-scale-x-100" aria-hidden="true" />
            </Link>
          </div>
        </div>
      </Card>
    </div>
  );

  function StepRow({ step }: { step: NextStep }) {
    if (step.tier === 'T3') {
      return <li className="px-4 py-3 text-sm font-semibold text-primary">{t('next.allClear')}</li>;
    }
    const label =
      step.code === 'talkToSupplier'
        ? t('next.talkToSupplier', {
            supplier: locale === 'en' ? step.supplier!.en : step.supplier!.he,
            pct: pct(step.pct ?? 0),
          })
        : t(`next.${step.code}`, { count: step.count ?? 0 });
    return (
      <li className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
        <span className="flex min-w-0 items-center gap-2 text-sm text-ink">
          <span className="h-2 w-2 shrink-0 rounded-full bg-warn" aria-hidden="true" />
          {label}
        </span>
        <span className="flex shrink-0 items-center gap-3">
          {step.agorot != null ? (
            <span className="text-sm font-semibold text-ink">
              <Money agorot={step.agorot} context="line" locale={locale} />
            </span>
          ) : null}
          {step.href ? (
            <Link
              href={step.href}
              data-print-hide
              className="inline-flex min-h-11 items-center gap-1 rounded-control border border-line bg-surface-2 px-3 text-sm font-semibold text-ink hover:border-primary/40"
            >
              {t(`next.${step.code as Exclude<NextStep['code'], 'allClear'>}Cta`)}
              <ArrowLeft className="h-4 w-4 ltr:-scale-x-100" aria-hidden="true" />
            </Link>
          ) : null}
        </span>
      </li>
    );
  }
}
