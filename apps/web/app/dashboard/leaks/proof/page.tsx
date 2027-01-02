import Link from 'next/link';
import { heroWithMoney } from '@/lib/heroMoney';
import { notFound, permanentRedirect } from 'next/navigation';
import { FileText, ListChecks } from 'lucide-react';
import { createServerCaller } from '@/lib/trpc/server';
import { auth } from '@/auth';
import { canSeeRoute } from '@/lib/roles';
import { formatIls } from '@/lib/money';
import { formatDate, formatNumber, formatPercent } from '@/lib/i18n/format';
import { getLocale, getT } from '@/lib/i18n/server';
import { joinParts } from '@/lib/i18n/translate';
import { leakProof as leakProofNs } from '@/lib/i18n/messages/leakProof';
import { approvals as approvalsNs } from '@/lib/i18n/messages/approvals';
import { Card, SectionHeader } from '@/lib/components';
import { StatusDot } from '@/lib/components/feedback';
import { buildProof } from '@/lib/leakProof';
import { discrepancyLabel, displayName } from '../../approvals/vocab';
import { PrintButton } from './print-button';
import { WhyLine, whySegments } from '@/lib/components/flags';
import { legacyPeriodRedirect } from '../period-url';
import { leakWhyLabels } from '../why-labels';
import { ClosedMonthNote } from '../closed-note';
import { HubTabs } from '../hub-tabs';
import { approvedNotClaimed, sumAgora } from '../claims/letters';
import { ALL_CLAIMS } from '../../recovery/logic';
import { SHOW_CAUGHT_BEFORE_PAYMENT } from '@/lib/caughtGate';

/**
 * "How did we get to ₪X?" (flag `leakProof`): a print-friendly sheet that
 * proves the dashboard's leak hero — built only from owner.leakHero and
 * owner.leakBreakdown, so every ₪ here equals the hero to the agora.
 * Finance roles (the breakdown is finance detail, like /dashboard/leaks).
 */
export default async function LeakProofPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const sp = await searchParams;
  // W2-09c: the old `?m=-1` answers a 308 to the one period grammar (`?p=last_month`).
  const legacy = legacyPeriodRedirect('/dashboard/leaks/proof', sp, new Date());
  if (legacy) permanentRedirect(legacy);
  const p = Array.isArray(sp.p) ? sp.p[0] : sp.p;
  // The proof sheet is a month: this month, or last month (`p=last_month`).
  const monthOffset = p === 'last_month' ? -1 : 0;
  const caller = await createServerCaller();
  // G-08: the mapper link only for a role that may answer (never the bookkeeper).
  const role = ((await auth())?.user as { role?: string } | undefined)?.role;
  const canAnswer = !!role && canSeeRoute(role as Parameters<typeof canSeeRoute>[0], '/dashboard/catalog/mapping');
  const flags = await caller.recovery.flags();
  if (!flags.leakProof) notFound();

  const [t, ta, locale, hero, breakdown] = await Promise.all([
    getT(leakProofNs),
    getT(approvalsNs),
    getLocale(),
    caller.owner.leakHero({ monthOffset }).then(heroWithMoney),
    // The whole month (pending rows sort last, and a pending invoice can still
    // carry leak) so the top 5 can never miss a catch.
    caller.owner.leakBreakdown({ monthOffset, limit: 200 }),
  ]);
  // H-11: leakBreakdown is finance-only, so the hero always carries its ₪ here.
  if (!hero) notFound();
  const proof = buildProof(hero, breakdown);
  // On screen, the catches + "and N more" add up to the number, to the agora.
  const topIls = sumAgora(proof.top.map((c) => c.leakIls));
  // The rows of a closed month are as of today: they do not add up to its number, and the sheet says so.
  const restIls = hero.closedAt ? 0 : Math.round((hero.leakIls - topIls) * 100) / 100;
  const restCount = Math.max(0, hero.invoicesWithLeak - proof.top.length);
  // "טופל" lines are in "approved to claim" but no letter claims them: name them.
  const tracked = flags.recovery ? await caller.recovery.list({ limit: ALL_CLAIMS }).catch(() => null) : null;
  // Of a closed month the tile is as of the closing and these lines as of today: not one sentence.
  const resolved = (tracked && !hero.closedAt ? approvedNotClaimed(breakdown, tracked) : []).map(({ invoice, line }) => ({
    amount: Math.abs(line.deltaAmount),
    type: line.type,
    supplier: displayName(locale, invoice.supplierName, invoice.supplierNameEn),
  }));
  const resolvedIls = sumAgora(resolved.map((r) => r.amount));
  const resolvedItems = [...new Set(resolved.map((r) => `${discrepancyLabel(ta, r.type)}, ${r.supplier}`))].slice(0, 3).join(' · ');
  const exact = (ils: number) => formatIls(ils, { locale, maximumFractionDigits: 2 });
  const num = (n: number) => formatNumber(n, locale);
  const month = formatDate(hero.monthStart, locale, { month: 'long', year: 'numeric' });
  // W2-09c: each finding's verified basis, from the same breakdown rows (no second query).
  const why = leakWhyLabels(locale);
  const evidenceById = new Map(breakdown.flatMap((inv) => inv.lines.map((l) => [l.discrepancyId, l.evidence] as const)));

  return (
    <div className="mx-auto max-w-3xl space-y-6 print:max-w-none print:space-y-4" data-testid="leak-proof">
      {/* Print: the sheet only — no app chrome, no buttons. */}
      <style>{'@media print { header, nav, [data-print-hide] { display: none !important; } }'}</style>

      <SectionHeader level={1} title={t('title', { amount: exact(hero.leakIls) })} subtitle={t('subtitle', { month })} action={<span data-print-hide><PrintButton label={t('print')} /></span>} />
      <div data-print-hide>
        <HubTabs active="proof" />
      </div>

      {/* T1 — the number and how it is made. */}
      <Card padding="lg" elevated data-testid="proof-number">
        <div className="flex items-center gap-2.5">
          {hero.leakIls > 0 ? <StatusDot tone="leak" /> : null}
          <h2 className="text-sm font-semibold text-ink">
            {t('numberTitle', { month: formatDate(hero.monthStart, locale, { month: 'long' }) })}
          </h2>
        </div>
        <p className="mt-1 text-4xl font-semibold tabular-nums text-ink" data-testid="proof-leak">
          {exact(hero.leakIls)}
        </p>
        <ClosedMonthNote hero={hero} />
        <p className="mt-2 text-sm text-ink">
          {t('number', {
            amount: exact(hero.leakIls),
            withLeak: hero.invoicesWithLeak,
            matched: num(hero.matchedInvoiceCount),
            total: num(hero.invoiceCount),
          })}
        </p>
        <div className="mt-5 border-t border-line pt-4">
          <h2 className="text-sm font-semibold text-ink">{t('pctTitle')}</h2>
          <p className="mt-1 text-sm text-ink" data-testid="proof-pct">
            {hero.leakPct != null && hero.spendIls > 0
              ? t('pct', { pct: formatPercent(hero.leakPct, locale, 2), amount: exact(hero.leakIls), spend: exact(hero.spendIls) })
              : t('pctNone')}
          </p>
        </div>
      </Card>

      {/* T4 — pending invoices: neutral, never an alarm. Of a closed month these counts are the closing's:
          linked or answered since, it is a correction. */}
      {hero.closedAt ? null : (
        <Card padding="lg" className="bg-surface-2" data-testid="proof-pending">
          <h2 className="text-sm font-semibold text-ink">{t('pendingTitle')}</h2>
          <p className="mt-1 text-sm text-muted">
            {hero.pendingLinkCount > 0
              ? t('pending', { count: hero.pendingLinkCount, amount: exact(hero.pendingLinkIls) })
              : t('pendingNone')}
          </p>
          {/* G-08: held for a "זה אותו מוצר?" question — in neither leak nor spend. */}
          {(hero.awaitingQuestionCount ?? 0) > 0 ? (
            <p className="mt-1 text-sm text-muted" data-testid="proof-awaiting-question">
              {t('awaitingQuestion', { count: hero.awaitingQuestionCount ?? 0, amount: exact(hero.awaitingQuestionIls ?? 0) })}{' '}
              {canAnswer ? (
                <Link href="/dashboard/catalog/mapping" className="font-medium text-primary underline-offset-2 hover:underline">
                  {t('awaitingQuestionCta')}
                </Link>
              ) : null}
            </p>
          ) : null}
        </Card>
      )}

      {/* The biggest catches, each finding linked to its invoice line (or the invoice). */}
      <section data-testid="proof-top">
        {/* A month with no gap has no largest ones: on screen the one line below says it; the printed sheet keeps its heading. */}
        <SectionHeader title={t('topTitle')} subtitle={t('topHint')} className={proof.top.length === 0 ? 'hidden print:flex' : undefined} />
        {proof.top.length === 0 ? (
          <Card padding="lg">
            <p className="text-sm text-muted">{t('none')}</p>
          </Card>
        ) : (
          <ol className="space-y-3" data-record="">
            {proof.top.map((c, i) => (
              <li key={c.invoiceId} className="break-inside-avoid">
                <Card padding="none" className="overflow-hidden" data-testid="proof-catch">
                  <div className="flex flex-wrap items-center justify-between gap-3 border-b border-line px-4 py-3">
                    <div className="flex min-w-0 items-center gap-2">
                      <span className="grid h-6 w-6 shrink-0 place-items-center rounded-full bg-surface-2 text-xs font-semibold text-muted">
                        {i + 1}
                      </span>
                      <div className="min-w-0">
                        <p className="truncate text-sm font-semibold text-ink">
                          {displayName(locale, c.supplierName, c.supplierNameEn) || '—'}
                        </p>
                        <Link href={c.href} className="text-xs text-muted hover:text-primary hover:underline">
                          {joinParts([t('invoice', { number: c.invoiceNumber ?? t('noNumber') }), c.invoiceDate ? formatDate(c.invoiceDate, locale) : null], locale)}
                        </Link>
                      </div>
                    </div>
                    <div className="text-end">
                      <p className="text-xl font-semibold tabular-nums text-ink" data-testid="proof-catch-amount">
                        {exact(c.leakIls)}
                      </p>
                      {c.capped ? <p className="text-xs text-muted">{t('capped')}</p> : null}
                    </div>
                  </div>
                  <ul className="divide-y divide-line">
                    {c.findings.map((f) => {
                      const item =
                        displayName(locale, f.productName, f.productNameEn) ||
                        displayName(locale, f.lineDescription, f.lineDescriptionEn);
                      return (
                        <li key={f.discrepancyId} className="flex flex-wrap items-center justify-between gap-2 px-4 py-2 text-sm">
                          <span className="min-w-0">
                            <span className="font-medium text-ink">{discrepancyLabel(ta, f.type)}</span>
                            {f.level === 'line' && item ? <span className="text-muted"> · {item}</span> : null}
                            {f.level === 'invoice' ? <span className="text-muted"> · {t('invoiceLevel')}</span> : null}
                            {evidenceById.get(f.discrepancyId) ? (
                              <WhyLine groups={whySegments(evidenceById.get(f.discrepancyId)!.facts, why)} className="text-xs" />
                            ) : null}
                          </span>
                          <span className="flex shrink-0 items-center gap-3">
                            <span className="tabular-nums text-ink">{exact(f.amountIls)}</span>
                            <Link
                              href={f.href}
                              data-print-hide
                              className="inline-flex min-h-11 items-center gap-1 text-xs font-medium text-primary hover:underline sm:min-h-0"
                            >
                              <FileText className="h-3.5 w-3.5" aria-hidden="true" />
                              {f.level === 'line' ? t('openLine') : t('openInvoice')}
                            </Link>
                          </span>
                        </li>
                      );
                    })}
                  </ul>
                </Card>
              </li>
            ))}
            {restIls > 0.005 ? (
              <li data-testid="proof-rest" data-amount={restIls}>
                <Card padding="md" className="flex flex-wrap items-center justify-between gap-3 bg-surface-2">
                  <span className="text-sm text-ink">{t('rest', { count: restCount, amount: exact(restIls) })}</span>
                  <Link
                    href={`/dashboard/leaks/breakdown${monthOffset ? `?m=${monthOffset}` : ''}`}
                    data-print-hide
                    className="inline-flex min-h-11 items-center text-sm font-semibold text-primary hover:underline"
                  >
                    {t('restLink')}
                  </Link>
                </Card>
              </li>
            ) : null}
          </ol>
        )}
        {proof.top.length > 0 && !hero.closedAt ? (
          <p className="mt-2 text-sm font-semibold text-ink" data-testid="proof-sum" data-amount={sumAgora([topIls, Math.max(0, restIls)])}>
            {t('topSum', { count: hero.invoicesWithLeak, amount: exact(sumAgora([topIls, Math.max(0, restIls)])) })}
          </p>
        ) : null}
      </section>

      {/* Caught before payment (T3) and approved to ask for (ink: not back yet), with the hero's own definitions. */}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 [&>*]:min-w-0">
        {SHOW_CAUGHT_BEFORE_PAYMENT ? (
          <Card padding="lg" data-testid="proof-caught">
            <h2 className="text-sm font-semibold text-ink">{t('caughtTitle')}</h2>
            <p className="mt-1 text-2xl font-semibold tabular-nums text-gold">{exact(hero.caughtBeforePaymentIls)}</p>
            <p className="mt-1 text-xs text-muted">{t('caught', { amount: exact(hero.caughtBeforePaymentIls) })}</p>
          </Card>
        ) : null}
        <Card padding="lg" data-testid="proof-recovered">
          <h2 className="text-sm font-semibold text-ink">{t('recoveredTitle')}</h2>
          <p className="mt-1 text-2xl font-semibold tabular-nums text-ink">{exact(hero.recoveredIls)}</p>
          {/* A 0 needs no explanation on screen; the printed sheet keeps it. */}
          <p className={`mt-1 text-xs text-muted ${hero.recoveredIls === 0 ? 'hidden print:block' : ''}`}>{t('recovered', { amount: exact(hero.recoveredIls) })}</p>
          {resolvedIls > 0 ? (
            <p className="mt-1 text-xs text-muted" data-testid="proof-resolved-note">
              {t('resolvedNote', { amount: exact(resolvedIls), items: resolvedItems })}
            </p>
          ) : null}
        </Card>
      </div>

      <Card padding="lg">
        <div className="flex items-start gap-3">
          <ListChecks className="mt-0.5 h-5 w-5 shrink-0 text-muted" aria-hidden="true" />
          <div className="min-w-0">
            <h2 className="text-sm font-semibold text-ink">{t('rulesTitle')}</h2>
            <p className="mt-1 text-sm text-muted">{t('rules')}</p>
          </div>
        </div>
      </Card>

      <p className="text-center text-xs text-subtle">{t('footer')}</p>
    </div>
  );
}
