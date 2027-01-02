import { notFound } from 'next/navigation';
import { createServerCaller } from '@/lib/trpc/server';
import { formatIls } from '@/lib/money';
import { formatNumber, formatPercent } from '@/lib/i18n/format';
import { getLocale, getT } from '@/lib/i18n/server';
import { recovery as recoveryNs } from '@/lib/i18n/messages/recovery';
import { EmptyState, LinkButton } from '@/lib/components';
import { loadLetterViews } from '../leaks/claims/load-letters';
import { basisCaption } from './basis';
import { CreditDocuments } from './credit-documents';
import { CreditsToOffset } from './credits-to-offset';
import { ClosedClaims } from './closed-claims';
import { takeBackable } from './handoff';
import { displayName } from '../approvals/vocab';
import { CreditsDesk } from './credits-desk';
import { WhatHappened } from './what-happened';
import { ALL_CLAIMS, PERIODS, followUps, funnelOf, inPeriod, periodWindow, checkingCount, stageTotals, sumBasis, type Period } from './logic';
import { PeriodNav } from './period-nav';
import { StageNavLinks } from './stage-nav-links';

/**
 * מעקב זיכויים (flag `recovery`), the one place to work on credits (DS3-09): what suppliers still
 * owe, the four stages, one row per supplier and the letter beside them. "מה קרה" keeps the funnel
 * (its printed whole shekels add up, Hamilton rounding), the ages, the sums per supplier and the
 * closed requests. Money arrives as integer agorot; shown via formatIls(agorot / 100).
 */
export default async function RecoveryPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const caller = await createServerCaller();
  const flags = await caller.recovery.flags();
  if (!flags.recovery) notFound();
  const sp = await searchParams;
  const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);
  const tab = one(sp.tab);
  // Old links keep working: `track` / `todo` are every open request, `closed` / `all` are "מה קרה".
  const history = tab === 'history' || tab === 'closed' || tab === 'all';
  const pParam = one(sp.p);
  const period: Period = (PERIODS as readonly string[]).includes(pParam ?? '') ? (pParam as Period) : 'all';

  const [t, locale] = await Promise.all([getT(recoveryNs), getLocale()]);
  const [{ summary, returnedThisMonth: returnedNow }, allClaims, suggestions, returnedLast] = await Promise.all([
    caller.recovery.summary(),
    // Every claim: the stages and the suppliers sum them (never a 200-row first page).
    caller.recovery.list({ limit: ALL_CLAIMS }),
    caller.recovery.creditLineSuggestions(),
    period === 'last' ? caller.recovery.returnedThisMonth({ monthOffset: -1 }) : Promise.resolve(null),
  ]);
  const nowIso = new Date().toISOString();
  const credits = await caller.recovery.credits();
  const waitingDocuments = history ? null : (
    <div key="documents">
      <CreditDocuments documents={await caller.recovery.creditDocuments()} />
      <CreditsToOffset credits={credits} view="waiting" />
    </div>
  );
  // The period filter (acceptance 11): claimed, credited or recovered inside the window.
  const claims = allClaims.filter((c) => inPeriod(c, periodWindow(period, nowIso)));
  const returnedThisMonth = returnedLast ?? returnedNow;
  const exact = (agorot: number) => formatIls(agorot / 100, { locale, maximumFractionDigits: 2 });
  const whole = (shekels: number) => formatIls(shekels, { locale, maximumFractionDigits: 0 });
  const pct = (r: number | null) => (r == null ? '—' : formatPercent(r, locale, 0));
  const funnel = funnelOf(summary);
  // Decided and not sent yet (every period, like the head's other figures): "asked" is not true of it.
  const unsentAgorot = summary.byStatus.claimed.agorot;

  const head = (
    <div key="head" className="min-w-0">
      <h1 tabIndex={-1} className="text-title-lg text-fg outline-none">
        {t('tracker.title')}
      </h1>
      {summary.claimCount > 0 ? (
        <div className="mt-1 flex flex-wrap items-baseline gap-x-6 gap-y-1" data-testid="recovery-hero">
          <p className="flex items-baseline gap-2">
            <span className="text-title-lg tabular-nums text-fg" title={exact(summary.outstandingAgorot)} data-testid="recovery-outstanding">
              <bdi>{whole(Math.round(summary.outstandingAgorot / 100))}</bdi>
            </span>
            <span className="text-body-sm text-fg-secondary">{t('tracker.outstanding')}</span>
            <span className="text-caption text-fg-tertiary" data-testid="recovery-outstanding-basis">
              {basisCaption(sumBasis(allClaims, (c) => c.outstandingAgorot), locale)}
            </span>
          </p>
          <p className="text-body-sm text-fg-secondary" title={t('tracker.rateHint')}>
            {t('tracker.rate')} <span className="font-medium tabular-nums text-fg">{pct(summary.recoveryRate)}</span>
          </p>
          {returnedThisMonth.returnedAgorot == null ? null : (
            <p className="text-body-sm text-fg-secondary">
              {t('tracker.returnedThisMonthLabel')}{' '}
              <span className={`font-medium tabular-nums ${returnedThisMonth.returnedAgorot > 0 ? 'text-gold' : 'text-fg'}`}>{exact(returnedThisMonth.returnedAgorot)}</span>
            </p>
          )}
          {/* Closed by default (owner 7.11): what the figure is made of, on request. */}
          <details className="text-body-sm open:basis-full" data-testid="recovery-why">
            <summary className="touch-target inline-flex cursor-pointer items-center font-medium text-fg-link underline-offset-2 hover:underline">{t('tracker.why')}</summary>
            <div className="mt-1 max-w-prose space-y-1 text-fg-secondary">
              <p>
                {t(unsentAgorot > 0 ? 'tracker.outstandingHintUnsent' : 'tracker.outstandingHint', {
                  claimed: whole(funnel.stages.claimed),
                  count: formatNumber(summary.claimCount, locale),
                })}
              </p>
              {unsentAgorot > 0 ? (
                <p data-testid="recovery-not-sent" data-agorot={unsentAgorot}>
                  {t('tracker.notSentYet', { amount: exact(unsentAgorot) })}
                </p>
              ) : null}
              <p>
                {t('funnel.sentence', {
                  claimed: whole(funnel.totalShekels),
                  returned: whole(funnel.shekels.returned),
                  credited: whole(funnel.shekels.credited),
                  open: whole(funnel.shekels.open),
                  disputed: whole(funnel.shekels.disputed),
                  writtenOff: whole(funnel.shekels.writtenOff),
                })}
              </p>
            </div>
          </details>
        </div>
      ) : null}
    </div>
  );

  /* Gaps whose invoice waits for a count to close: not asked yet, never an alarm. */
  const held =
    summary.heldForCount.count > 0 ? (
      <p role="status" data-testid="recovery-held-for-count" className="mb-4 rounded-card border border-line-rule bg-surface px-4 py-2 text-body-sm text-fg-secondary">
        {t('tracker.heldForCount', { amount: exact(summary.heldForCount.agorot) })}
      </p>
    ) : null;

  if (summary.claimCount === 0) {
    return (
      <div>
        {held}
        {head}
        {waitingDocuments}
        <CreditsToOffset credits={credits} view="used" />
        <EmptyState
          className="mt-6"
          kind="inbox-zero"
          title={t('tracker.empty')}
          description={t('tracker.emptyHint')}
          action={
            <LinkButton href="/dashboard/approvals" variant="secondary">
              {t('tracker.emptyCta')}
            </LinkButton>
          }
        />
      </div>
    );
  }

  // Never a silent cut (chain-27): the head counts everything, the list says what it shows.
  const paged =
    claims.length < summary.claimCount ? (
      <p className="mb-2 text-sub text-fg-secondary" role="status" data-testid="recovery-paged">
        {t('tracker.paged', { shown: formatNumber(claims.length, locale), total: formatNumber(summary.claimCount, locale) })}
      </p>
    ) : null;

  if (history) {
    return (
      <div>
        {held}
        {head}
        <div className="mt-4">
          <StageNavLinks totals={stageTotals(claims)} checking={checkingCount(claims)} period={period} unsent={followUps(claims, nowIso).unsent} />
        </div>
        <div className="mb-3 mt-3">
          <PeriodNav period={period} tab="history" />
        </div>
        {paged}
        <WhatHappened summary={summary} funnel={funnel} timings={await caller.recovery.timings()} />
        <CreditsToOffset credits={credits} view="used" />
        <ClosedClaims claims={claims} nowIso={nowIso} />
      </div>
    );
  }

  const { letters, restaurant, signer, promptLetterhead, canAddPhone } = await loadLetterViews(caller, allClaims, locale);
  const nameOf = (id: string) => {
    const c = allClaims.find((x) => x.supplierId === id);
    return displayName(locale, c?.supplierName ?? null, c?.supplierNameEn ?? null) || '—';
  };
  return (
    <div>
      {held}
      {paged}
      <CreditsDesk
        claims={claims}
        letters={letters}
        suggestions={suggestions}
        documents={waitingDocuments}
        nowIso={nowIso}
        period={period}
        sender={{ restaurant, signer: signer || restaurant }}
        promptLetterhead={promptLetterhead}
        sentLetters={takeBackable(allClaims, nameOf, nowIso)}
        canAddPhone={canAddPhone}
        head={head}
      />
    </div>
  );
}
