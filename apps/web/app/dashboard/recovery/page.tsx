import Link from 'next/link';
import { notFound } from 'next/navigation';
import { FileCheck2, HandCoins, Mail, Send } from 'lucide-react';
import { auth } from '@/auth';
import { activeMembershipOf } from '@/lib/activeRestaurant';
import { createServerCaller } from '@/lib/trpc/server';
import { formatIls } from '@/lib/money';
import { formatNumber, formatPercent } from '@/lib/i18n/format';
import { getLocale, getT } from '@/lib/i18n/server';
import { recovery as recoveryNs } from '@/lib/i18n/messages/recovery';
import { Card, EmptyState, SectionHeader } from '@/lib/components';
import { displayName } from '../approvals/vocab';
import { TrackerClient } from './tracker-client';
import { ALL_CLAIMS, ANSWER_DAYS, PERIODS, followUps, funnelOf, inPeriod, isCappedAway, periodWindow, type FunnelPart, type Period } from './logic';

const PART_ORDER: FunnelPart[] = ['returned', 'credited', 'open', 'disputed', 'writtenOff'];
const PART_BAR: Record<FunnelPart, string> = {
  returned: 'bg-gold',
  credited: 'bg-primary',
  open: 'bg-ink/70',
  disputed: 'bg-warn',
  writtenOff: 'bg-line-strong',
};

/**
 * ₪-back tracker (flag `recovery`): claimed → letter sent → acknowledged →
 * credit note → money back. T1 = what suppliers still owe; one funnel
 * (נדרש → זוכה → הוחזר, plus open / disputed / written off) whose printed
 * whole shekels add up (Hamilton rounding); the supplier table is at 2 dp.
 * Money arrives as integer agorot; shown via formatIls(agorot / 100).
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
  const tabParam = Array.isArray(sp.tab) ? sp.tab[0] : sp.tab;
  // WF-3 (owner I5): לשליחה · מעקב · מה קרה. Old links (?tab=all|closed|todo) land on the nearest view.
  const asked: 'send' | 'track' | 'history' | null =
    tabParam === 'send'
      ? 'send'
      : tabParam === 'history' || tabParam === 'closed' || tabParam === 'all'
        ? 'history'
        : tabParam === 'track' || tabParam === 'todo'
          ? 'track'
          : null;
  const remind = (Array.isArray(sp.remind) ? sp.remind[0] : sp.remind) === '1';
  const pParam = Array.isArray(sp.p) ? sp.p[0] : sp.p;
  const period: Period = (PERIODS as readonly string[]).includes(pParam ?? '') ? (pParam as Period) : 'all';

  const [t, locale] = await Promise.all([getT(recoveryNs), getLocale()]);
  const [{ summary, returnedThisMonth: returnedNow }, allClaims, suggestions, returnedLast] = await Promise.all([
    caller.recovery.summary(),
    // Every claim: the banner, tab counts and cards sum them (never a 200-row first page).
    caller.recovery.list({ limit: ALL_CLAIMS }),
    caller.recovery.creditLineSuggestions(),
    period === 'last' ? caller.recovery.returnedThisMonth({ monthOffset: -1 }) : Promise.resolve(null),
  ]);
  // The period filter (acceptance 11): claimed, credited or recovered inside the window.
  const win = periodWindow(period, new Date().toISOString());
  const claims = allClaims.filter((c) => inPeriod(c, win));
  const returnedThisMonth = returnedLast ?? returnedNow;
  // The reminder draft is signed like the letters: the ACTIVE restaurant and the signed-in person.
  const [session, memberships, profile] = await Promise.all([auth(), caller.onboarding.myMemberships(), caller.settings.profile()]);
  const restaurantName = activeMembershipOf(memberships, session?.user?.restaurantId)?.restaurantName ?? profile.name ?? '';
  const signer = session?.user?.name?.trim() || restaurantName;
  const nowIso = new Date().toISOString();
  const exact = (agorot: number) => formatIls(agorot / 100, { locale, maximumFractionDigits: 2 });
  const whole = (shekels: number) => formatIls(shekels, { locale, maximumFractionDigits: 0 });
  const pct = (r: number | null) => (r == null ? '—' : formatPercent(r, locale, 0));
  const ageingTotal = Object.values(summary.ageing).reduce((s, v) => s + v, 0);
  const funnel = funnelOf(summary);
  // Decided and not sent yet (every period, like the head's other figures): "asked" is not true of it.
  const unsentAgorot = summary.byStatus.claimed.agorot;
  const queues = followUps(claims, nowIso);
  // "שלחו ל-6 ספקים": the requests to send go out per supplier (WF-3), so the button names suppliers.
  const unsentSuppliers = new Set(claims.filter((c) => c.status === 'claimed' && c.outstandingAgorot > 0).map((c) => c.supplierId ?? c.supplierName)).size;
  const tabCount = {
    // An open claim the invoice cap left at ₪0 has nothing to send (R5-4).
    send: claims.filter((c) => c.status === 'claimed' && !isCappedAway(c)).length,
    // The same predicates as the tracker's lists (tracker-client inView): a capped-away claim is tracked.
    track: claims.filter((c) => !['recovered', 'written_off'].includes(c.status) && (c.status !== 'claimed' || isCappedAway(c))).length,
  };
  // No tab asked: "מעקב" — unless nothing is out with suppliers yet and requests wait to be sent,
  // then "לשליחה" (never land the owner on an empty list while there is something to do).
  // Capped-away ₪0 rows are tracked but need nothing: they never pull the default away from "to send".
  const actionableTracked = claims.filter((c) => !['claimed', 'recovered', 'written_off'].includes(c.status) && !isCappedAway(c)).length;
  const defaultView: 'send' | 'track' = actionableTracked === 0 && tabCount.send > 0 ? 'send' : 'track';
  const view = asked ?? defaultView;

  return (
    <div className="space-y-6">
      <SectionHeader
        level={1}
        title={t('tracker.title')}
        subtitle={t('tracker.subtitle')}
        action={
          <Link
            href="/dashboard/leaks/claims"
            className="inline-flex min-h-11 items-center gap-1.5 rounded-xl border border-line bg-surface-2 px-3 py-2 text-sm font-semibold text-muted hover:border-primary/40 hover:text-primary"
          >
            <FileCheck2 className="h-4 w-4" aria-hidden="true" />
            {t('tracker.lettersLink')}
          </Link>
        }
      />

      {/* T4 — findings whose invoice waits for a count to close: not claimed yet, never an alarm. */}
      {summary.heldForCount.count > 0 && (
        <p
          role="status"
          data-testid="recovery-held-for-count"
          className="rounded-lg border border-line bg-surface-2/50 px-4 py-3 text-sm text-muted"
        >
          {t('tracker.heldForCount', { amount: exact(summary.heldForCount.agorot) })}
        </p>
      )}

      {summary.claimCount === 0 ? (
        <EmptyState
          icon={<HandCoins className="h-6 w-6" />}
          title={t('tracker.empty')}
          description={t('tracker.emptyHint')}
          action={
            <Link href="/dashboard/approvals" className="text-sm font-semibold text-primary hover:underline">
              {t('tracker.emptyCta')}
            </Link>
          }
        />
      ) : (
        <>
          {/* T1 — what suppliers still owe, then the one funnel every other ₪ on the page belongs to. */}
          <Card padding="lg" elevated data-testid="recovery-hero">
            <div className="flex flex-col gap-4 lg:flex-row lg:items-end lg:justify-between">
              <div>
                <p className="text-sm font-semibold text-muted">{t('tracker.outstanding')}</p>
                <p
                  className="mt-1 text-4xl font-semibold tabular-nums text-ink lg:text-5xl"
                  title={exact(summary.outstandingAgorot)}
                  data-testid="recovery-outstanding"
                >
                  <bdi>{whole(Math.round(summary.outstandingAgorot / 100))}</bdi>
                </p>
                <p className="mt-1 text-sm text-muted">
                  {t(unsentAgorot > 0 ? 'tracker.outstandingHintUnsent' : 'tracker.outstandingHint', { claimed: whole(funnel.stages.claimed), count: formatNumber(summary.claimCount, locale) })}
                </p>
                {unsentAgorot > 0 ? (
                  <p className="text-sm text-muted" data-testid="recovery-not-sent" data-agorot={unsentAgorot}>
                    {t('tracker.notSentYet', { amount: exact(unsentAgorot) })}
                  </p>
                ) : null}
              </div>
              <dl className="flex flex-wrap gap-x-6 gap-y-2 text-sm">
                <div>
                  <dt className="text-xs text-subtle">{t('tracker.rate')}</dt>
                  <dd className="font-semibold tabular-nums text-ink" title={t('tracker.rateHint')}>
                    {pct(summary.recoveryRate)}
                  </dd>
                </div>
                <div>
                  <dt className="text-xs text-subtle">{t('tracker.returnedThisMonthLabel')}</dt>
                  <dd className="font-semibold tabular-nums text-gold">{returnedThisMonth.returnedAgorot == null ? null : exact(returnedThisMonth.returnedAgorot)}</dd>
                </div>
              </dl>
            </div>

            {/* "למה?" — closed by default (owner 7.11): the funnel sentence behind the status line. */}
            <details className="mt-3 text-sm" data-testid="recovery-why">
              <summary className="inline-flex min-h-11 cursor-pointer items-center font-semibold text-primary underline-offset-2 hover:underline md:min-h-0">
                {t('tracker.why')}
              </summary>
              <p className="mt-1 text-muted">
                {t('funnel.sentence', {
                  claimed: whole(funnel.totalShekels),
                  returned: whole(funnel.shekels.returned),
                  credited: whole(funnel.shekels.credited),
                  open: whole(funnel.shekels.open),
                  disputed: whole(funnel.shekels.disputed),
                  writtenOff: whole(funnel.shekels.writtenOff),
                })}
              </p>
            </details>
          </Card>

          {/* T2 — the two follow-up queues, each with its one action. */}
          {queues.unsent.count > 0 || queues.waiting.count > 0 ? (
            <div className="grid gap-3 md:grid-cols-2" data-testid="recovery-followups">
              {queues.unsent.count > 0 ? (
                <Card padding="md" className="flex flex-wrap items-center justify-between gap-3">
                  <p
                    className="flex min-w-0 items-start gap-2 text-sm text-ink"
                    data-testid="recovery-followup-unsent"
                    data-agorot={queues.unsent.agorot}
                    data-count={queues.unsent.count}
                  >
                    <Send className="mt-0.5 h-4 w-4 shrink-0 text-primary" aria-hidden="true" />
                    <span>
                      <strong>{t('followUp.unsent', { count: formatNumber(queues.unsent.count, locale), amount: exact(queues.unsent.agorot) })}</strong>
                    </span>
                  </p>
                  <Link
                    href="/dashboard/leaks/claims"
                    className="inline-flex min-h-11 items-center rounded-xl bg-primary px-4 text-sm font-semibold text-on-primary hover:brightness-90"
                  >
                    {t('followUp.sendTo', { count: formatNumber(unsentSuppliers, locale) })}
                  </Link>
                </Card>
              ) : null}
              {queues.waiting.count > 0 ? (
                <Card padding="md" className="flex flex-wrap items-center justify-between gap-3 border-warn/40">
                  <div className="min-w-0 text-sm text-ink">
                    <p
                      className="flex items-start gap-2"
                      data-testid="recovery-followup-waiting"
                      data-agorot={queues.waiting.agorot}
                      data-count={queues.waiting.count}
                    >
                      <Mail className="mt-0.5 h-4 w-4 shrink-0 text-warn" aria-hidden="true" />
                      <strong>
                        {t('followUp.waiting', { count: formatNumber(queues.waiting.count, locale), amount: exact(queues.waiting.agorot), days: formatNumber(ANSWER_DAYS, locale) })}
                      </strong>
                    </p>
                  </div>
                  <Link
                    href="/dashboard/recovery?tab=track&remind=1#reminder-drafts"
                    className="inline-flex min-h-11 items-center rounded-xl border border-line-strong bg-surface px-4 text-sm font-semibold text-ink hover:border-primary/40"
                  >
                    {t('followUp.waitingCta')}
                  </Link>
                </Card>
              ) : null}
            </div>
          ) : null}

          {claims.length < summary.claimCount ? (
            // chain-27: never a silent cut — the tiles count everything, the list says what it shows.
            <p className="text-sm text-muted" role="status" data-testid="recovery-paged">
              {t('tracker.paged', { shown: formatNumber(claims.length, locale), total: formatNumber(summary.claimCount, locale) })}
            </p>
          ) : null}
          <nav aria-label={t('period.label')} className="flex flex-wrap items-center gap-2 text-sm" data-testid="recovery-period">
            <span className="text-muted">{t('period.label')}</span>
            {PERIODS.map((p) => {
              const q = new URLSearchParams();
              if (view !== defaultView) q.set('tab', view);
              if (p !== 'all') q.set('p', p);
              const qs = q.toString();
              return (
                <Link
                  key={p}
                  href={`/dashboard/recovery${qs ? `?${qs}` : ''}`}
                  aria-current={period === p ? 'true' : undefined}
                  className={`inline-flex min-h-11 min-w-11 items-center justify-center rounded-full border px-3 md:min-h-8 md:min-w-0 ${
                    period === p ? 'border-primary bg-primary/10 font-semibold text-ink' : 'border-line text-muted hover:text-ink'
                  }`}
                >
                  {t(`period.${p}`)}
                </Link>
              );
            })}
          </nav>

          <nav aria-label={t('tracker.claimsTitle')} className="flex gap-1 border-b border-line" data-testid="recovery-tabs">
            {(['send', 'track', 'history'] as const).map((v) => (
              <Link
                key={v}
                href={`/dashboard/recovery${v === defaultView ? (period === 'all' ? '' : `?p=${period}`) : `?tab=${v}${period === 'all' ? '' : `&p=${period}`}`}`}
                aria-current={view === v ? 'page' : undefined}
                className={`-mb-px inline-flex min-h-11 items-center gap-2 border-b-2 px-3 text-sm font-semibold ${
                  view === v ? 'border-primary text-ink' : 'border-transparent text-muted hover:text-ink'
                }`}
              >
                {t(`tracker.view.${v}`)}
                {v !== 'history' ? <span className="rounded-full bg-surface-2 px-2 text-xs tabular-nums">{formatNumber(tabCount[v], locale)}</span> : null}
              </Link>
            ))}
          </nav>

          {view !== 'history' ? (
            <TrackerClient
              claims={claims}
              suggestions={suggestions}
              nowIso={nowIso}
              view={view}
              remind={remind}
              sender={{ restaurant: restaurantName, signer }}
            />
          ) : (
          <>
          <Card padding="lg">
            <section className="" aria-labelledby="funnel-title" data-testid="recovery-funnel">
                <h2 id="funnel-title" className="text-sm font-semibold text-ink">
                  {t('funnel.title')}
                </h2>
                <ol className="mt-2 flex flex-wrap items-baseline gap-x-2 gap-y-1 text-sm" aria-label={t('funnel.stagesLabel')}>
                  {(['claimed', 'credited', 'returned'] as const).map((s, i) => (
                    <li key={s} className="flex items-baseline gap-2">
                      {i > 0 ? (
                        <span aria-hidden="true" className="text-subtle" data-testid="funnel-arrow">
                          {locale === 'he' ? '←' : '→'}
                        </span>
                      ) : null}
                      <span className="text-muted">{t(`funnel.stage.${s}`)}</span>
                      <span className="font-semibold tabular-nums text-ink" data-testid={`stage-${s}`}>
                        {whole(funnel.stages[s])}
                      </span>
                    </li>
                  ))}
                </ol>
                <div
                  className="mt-3 flex h-3 w-full overflow-hidden rounded-full bg-surface-2"
                  role="img"
                  aria-label={t('funnel.sentence', {
                    claimed: whole(funnel.totalShekels),
                    returned: whole(funnel.shekels.returned),
                    credited: whole(funnel.shekels.credited),
                    open: whole(funnel.shekels.open),
                    disputed: whole(funnel.shekels.disputed),
                    writtenOff: whole(funnel.shekels.writtenOff),
                  })}
                >
                  {PART_ORDER.map((p) =>
                    funnel.agorot[p] > 0 && funnel.totalAgorot > 0 ? (
                      <span key={p} className={PART_BAR[p]} style={{ width: `${(funnel.agorot[p] / funnel.totalAgorot) * 100}%` }} />
                    ) : null,
                  )}
                </div>
                <dl className="mt-3 grid grid-cols-2 gap-x-4 gap-y-2 text-sm sm:grid-cols-5">
                  {PART_ORDER.map((p) => (
                    <div key={p} className="flex items-baseline gap-2" data-testid="funnel-part" data-part={p}>
                      <span className={`mt-1 h-2.5 w-2.5 shrink-0 rounded-full ${PART_BAR[p]}`} aria-hidden="true" />
                      <dt className="text-muted">{t(`funnel.part.${p}`)}</dt>
                      <dd className="ms-auto font-semibold tabular-nums text-ink sm:ms-0" title={exact(funnel.agorot[p])} data-shekels={funnel.shekels[p]}>
                        {whole(funnel.shekels[p])}
                      </dd>
                    </div>
                  ))}
                </dl>
                <p className="mt-2 text-xs text-subtle">{t('funnel.note')}</p>
              </section>
          </Card>
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-[1fr_1.4fr] [&>*]:min-w-0">
            <Card padding="lg">
              <h2 className="text-sm font-semibold text-ink">{t('tracker.ageingTitle')}</h2>
              <ul className="mt-3 space-y-2">
                {(Object.keys(summary.ageing) as Array<keyof typeof summary.ageing>).map((b) => {
                  const v = summary.ageing[b];
                  const w = ageingTotal > 0 ? Math.round((v / ageingTotal) * 100) : 0;
                  return (
                    <li key={b} className="text-sm">
                      <div className="flex justify-between gap-2">
                        <span className="text-muted">{t(`tracker.ageing.${b}`)}</span>
                        <span className="tabular-nums text-ink">{exact(v)}</span>
                      </div>
                      <div className="mt-1 h-1.5 rounded-full bg-surface-2">
                        {/* Neutral ink: money still owed is not good news; warn only past 60 days. */}
                        <div
                          className={`h-1.5 rounded-full ${b === 'd90p' || b === 'd61_90' ? 'bg-warn' : 'bg-ink/60'}`}
                          style={{ width: `${w}%` }}
                        />
                      </div>
                    </li>
                  );
                })}
              </ul>
            </Card>

            <Card padding="lg">
              <h2 id="recovery-suppliers-title" className="text-sm font-semibold text-ink">
                {t('tracker.suppliersTitle')}
              </h2>
              {/* Desktop: the table at 2 dp, so each row reconciles to its claims. */}
              <table className="mt-3 hidden w-full text-sm md:table" aria-labelledby="recovery-suppliers-title" data-testid="recovery-suppliers">
                <thead className="border-b border-line text-xs text-subtle">
                  <tr>
                    <th scope="col" className="py-2 pe-3 text-start font-semibold">{t('tracker.colSupplier')}</th>
                    <th scope="col" className="py-2 pe-3 text-right font-semibold">{t('tracker.colOutstanding')}</th>
                    <th scope="col" className="py-2 pe-3 text-right font-semibold">{t('tracker.colClaimed')}</th>
                    <th scope="col" className="py-2 pe-3 text-right font-semibold">{t('tracker.colCredited')}</th>
                    <th scope="col" className="py-2 text-right font-semibold">{t('tracker.colRate')}</th>
                  </tr>
                </thead>
                <tbody>
                  {summary.bySupplier.map((s) => (
                    <tr key={s.supplierId ?? '—'} className="border-b border-line/60">
                      <td className="py-2 pe-3 text-ink">
                        {displayName(locale, s.supplierName, s.supplierNameEn) || '—'}
                        {s.supplierId ? (
                          <Link href={`/dashboard/recovery/sheet/${s.supplierId}`} className="ms-2 text-xs font-semibold text-primary hover:underline">
                            {t('sheet.open')}
                          </Link>
                        ) : null}
                      </td>
                      <td className="py-2 pe-3 text-right font-semibold tabular-nums text-ink">{exact(s.outstandingAgorot)}</td>
                      <td className="py-2 pe-3 text-right tabular-nums text-muted">{exact(s.claimedAgorot)}</td>
                      <td className="py-2 pe-3 text-right tabular-nums text-primary">{exact(s.creditedAgorot)}</td>
                      <td className="py-2 text-right tabular-nums text-muted">{pct(s.recoveryRate)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {/* Phone: one card per supplier, the outstanding ₪ first. */}
              <ul className="mt-3 divide-y divide-line/60 md:hidden">
                {summary.bySupplier.map((s) => (
                  <li key={s.supplierId ?? '—'} className="py-2.5">
                    <div className="flex items-baseline justify-between gap-3">
                      <span className="min-w-0 font-semibold text-ink">{displayName(locale, s.supplierName, s.supplierNameEn) || '—'}</span>
                      <span className="shrink-0 text-xl font-semibold tabular-nums text-ink">{exact(s.outstandingAgorot)}</span>
                    </div>
                    <p className="mt-0.5 text-xs text-muted">
                      {t('tracker.supplierLine', {
                        claimed: exact(s.claimedAgorot),
                        credited: exact(s.creditedAgorot),
                        rate: pct(s.recoveryRate),
                      })}
                    </p>
                  </li>
                ))}
              </ul>
            </Card>
          </div>
          <TrackerClient claims={claims} suggestions={[]} nowIso={nowIso} view="closed" sender={{ restaurant: restaurantName, signer }} />
          </>
          )}
        </>
      )}
    </div>
  );
}
