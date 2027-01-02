import Link from 'next/link';
import { notFound, redirect } from 'next/navigation';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { auth } from '@/auth';
import { createServerCaller } from '@/lib/trpc/server';
import { getLocale, getT } from '@/lib/i18n/server';
import { formatDate, formatNumber } from '@/lib/i18n/format';
import { accounting } from '@/lib/i18n/messages/accounting';
import { reports as reportsNs } from '@/lib/i18n/messages/reports';
import { missingDocs } from '@/lib/i18n/messages/missingDocs';
import { basisCaption } from '../recovery/basis';
import { followUps, stageTotals } from '../recovery/logic';
import { statusOf } from '../reports/monthly/logic';
import { loadDecide, loadRecoveryClaims, loadVatAtRisk } from '../home/data';
import { VatAtRiskCard } from '../vat-at-risk';
import { CloseChecklist, type StepView } from './checklist';
import { buildSteps, currentMonth, MAX_MONTHS_BACK, progress, resolveMonth, shiftMonth } from './steps';

/** Owner and bookkeeper close the month; the manager reads it. Receiver and chef see no purchase ₪ (§7). */
const CLOSE_ROLES = new Set(['owner', 'manager', 'bookkeeper']);

/** H-11: a VAT row with its ₪ (a role without ₪ gets them null; the close is finance-only, so all rows pass). */
function hasVatMoney<R extends { totalExclVat: number | null; vatAtRisk: number | null; thresholdIls: number | null }>(
  r: R,
): r is R & { totalExclVat: number; vatAtRisk: number; thresholdIls: number } {
  return r.totalExclVat !== null && r.vatAtRisk !== null && r.thresholdIls !== null;
}

/** A source that fails or is switched off reads as "not active" (T4), never as an alarm or a page error. */
async function settle<T>(p: Promise<T>): Promise<T | null> {
  try {
    return await p;
  } catch {
    return null;
  }
}

export default async function ClosePage({ searchParams }: { searchParams: Promise<{ month?: string }> }) {
  const { month: rawMonth } = await searchParams;
  const caller = await createServerCaller();
  const [session, memberships, locale, t, td, tr] = await Promise.all([
    auth(),
    caller.onboarding.myMemberships(),
    getLocale(),
    getT(accounting),
    getT(missingDocs),
    getT(reportsNs),
  ]);
  if (memberships.length === 0) redirect('/onboarding');
  const active = memberships.find((m) => m.restaurantId === session?.user?.restaurantId) ?? memberships[0]!;
  if (!CLOSE_ROLES.has(active.role)) notFound();

  const now = new Date();
  const month = resolveMonth(rawMonth, now);
  const [checklist, decide, claims, vat] = await Promise.all([
    caller.close.checklist({ month }),
    settle(loadDecide()),
    settle(loadRecoveryClaims()),
    settle(loadVatAtRisk(active.restaurantId, active.role)),
  ]);
  const unsent = claims ? followUps(claims, now.toISOString()).unsent : null;
  const steps = buildSteps({
    monthOffset: checklist.monthOffset,
    unchecked: checklist.unchecked,
    consolidated: checklist.consolidated,
    deliveryNotes: checklist.deliveryNotes,
    gaps: decide ? { count: decide.count, amountIls: decide.amountIls } : null,
    claims: unsent ? { count: unsent.count, amountIls: unsent.agorot / 100 } : null,
    // H-11: a role without ₪ gets a null total; the close is finance-only, so this never fires.
    vat: vat && vat.totalVatAtRisk !== null ? { count: vat.count, amountIls: vat.totalVatAtRisk } : null,
  });
  const { done, total, open } = progress(steps);
  const gaps = statusOf(checklist.gapsClose);

  const [y, m] = month.split('-').map(Number) as [number, number];
  const monthName = formatDate(new Date(Date.UTC(y, m - 1, 15)), locale, { month: 'long', year: 'numeric', timeZone: 'UTC' });
  const prev = shiftMonth(month, -1);
  const next = shiftMonth(month, 1);
  const hasNext = next <= currentMonth(now);
  const hasPrev = prev >= shiftMonth(currentMonth(now), -MAX_MONTHS_BACK);
  const n = (v: number) => formatNumber(v, locale);

  const views: StepView[] = steps.map((st) => ({
    key: st.key,
    state: st.state,
    count: st.count,
    agorot: st.amountIls == null ? null : Math.round(st.amountIls * 100),
    href: st.href,
    primary: st.primary,
    openNow: st.openNow,
    ...(st.key === 'claims' && claims ? { basis: basisCaption(stageTotals(claims).send.basis, locale) } : {}),
  }));
  const arrow = 'inline-flex h-9 w-9 items-center justify-center rounded-control text-fg-secondary transition-colors duration-micro ease-standard hover:bg-surface-2 hover:text-fg max-lg:h-11 max-lg:w-11';

  return (
    <div data-testid="close-page">
      <div className="flex flex-wrap items-center gap-x-6 gap-y-1">
        <h1 tabIndex={-1} className="text-title-lg text-fg outline-none">
          {t('close.title')}
        </h1>
        <nav aria-label={t('close.monthLabel')} className="flex items-center">
          {hasPrev ? (
            <Link href={`/dashboard/close?month=${prev}`} aria-label={t('close.prevMonth')} className={arrow}>
              {/* RTL: "previous" points right. */}
              <ChevronRight className="h-5 w-5 ltr:-scale-x-100" aria-hidden />
            </Link>
          ) : (
            <span className="h-9 w-9 max-lg:h-11 max-lg:w-11" aria-hidden />
          )}
          <h2 className="min-w-32 text-center text-title-sm text-fg" data-testid="close-month">
            {monthName}
          </h2>
          {hasNext ? (
            <Link href={`/dashboard/close?month=${next}`} aria-label={t('close.nextMonth')} className={arrow}>
              <ChevronLeft className="h-5 w-5 ltr:-scale-x-100" aria-hidden />
            </Link>
          ) : (
            <span className="h-9 w-9 max-lg:h-11 max-lg:w-11" aria-hidden />
          )}
        </nav>
        <p className="text-body-sm tabular-nums text-fg-secondary lg:ms-auto" data-testid="close-progress">
          {open === 0 ? t('close.allDone') : t('close.progress', { done: n(done), total: n(total) })}
        </p>
        {/* The month report's own status line: the gaps close by themselves, whatever the steps say. */}
        <p className="w-full text-body-sm text-fg-secondary" data-testid="close-gaps-status" data-state={gaps.state}>
          {tr(`status.${gaps.state}`, { date: gaps.date ? formatDate(gaps.date, locale) : '' })}
        </p>
      </div>

      {checklist.heldDocuments.creditNotes + checklist.heldDocuments.other > 0 ? (
        <ul className="mt-4 divide-y divide-line-rule rounded-card border border-line-rule bg-surface px-4 text-body-sm text-fg-secondary" data-testid="close-held-documents">
          {(
            [
              ['credits', checklist.heldDocuments.creditNotes, claims ? '/dashboard/recovery#credit-documents' : `/dashboard/invoices?month=${checklist.monthOffset}&view=awaiting`],
              ['other', checklist.heldDocuments.other, `/dashboard/invoices?month=${checklist.monthOffset}&view=awaiting`],
            ] as const
          ).map(([key, count, href]) =>
            count > 0 ? (
              <li key={key} className="flex min-h-11 flex-wrap items-center justify-between gap-x-4 gap-y-1 py-1">
                <span>{t(`close.held.${key}`, { count })}</span>
                <Link href={href} className="touch-target inline-flex items-center font-medium text-fg-link underline-offset-2 hover:underline">
                  {t(`close.held.${key}Verb`)}
                </Link>
              </li>
            ) : null,
          )}
        </ul>
      ) : null}

      <CloseChecklist
        key={month}
        steps={views}
        vat={
          /* AU-08: the allocation-number request / reminder hand-off (flag vatAtRisk; null when off). */
          vat && vat.currentThresholdIls != null ? (
            <VatAtRiskCard
              rows={vat.rows.filter(hasVatMoney)}
              total={vat.totalVatAtRisk ?? 0}
              thresholdIls={vat.currentThresholdIls}
              restaurantName={active.restaurantName}
            />
          ) : null
        }
      />
      <p className="mt-3 text-body-sm">
        <Link href={`/dashboard/close/missing-docs?month=${month}`} className="touch-target inline-flex items-center text-fg-link underline-offset-2 hover:underline">
          {td('title')}
        </Link>
      </p>
    </div>
  );
}
