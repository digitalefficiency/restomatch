import Link from 'next/link';
import { ChevronRight } from 'lucide-react';
import { auth } from '@/auth';
import { createServerCaller } from '@/lib/trpc/server';
import { formatIls } from '@/lib/money';
import { formatDate, formatNumber } from '@/lib/i18n/format';
import { getLocale, getT } from '@/lib/i18n/server';
import { leaks as leaksNs } from '@/lib/i18n/messages/leaks';
import { recovery as recoveryNs } from '@/lib/i18n/messages/recovery';
import { activeMembershipOf } from '@/lib/activeRestaurant';
import { EmptyState, LinkButton, StatusChip } from '@/lib/components';
import { displayName } from '../../approvals/vocab';
import { DeferredProvider } from '../../recovery/deferred';
import { ALL_CLAIMS, ANSWER_DAYS, ANSWER_WARN_DAYS } from '../../recovery/logic';
import { LetterList } from './letter-list';
import { letterView } from './letter-view';
import { canEditLetterhead, letterheadBlock } from './letterhead';
import { buildLetters, daysLeft, lettersFromServer, sumAgora } from './letters';
import { PrintButton } from './print-button';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Supplier credit-request letters: ONE letter per supplier
 * (letters.ts) with a "before payment" section (this month's unpaid invoices)
 * and a "for credit" section (₪-back claims still waiting for a letter), one
 * total, the ₪ basis of every line, a reply-by date and the ACTIVE restaurant
 * as the sender. Each letter prints alone, hands off to WhatsApp / email from
 * the user's own device, and "mark as sent" moves its claims to letter_sent.
 * `?m=-1` = previous month · `?sup=<id>` = one supplier.
 */
export default async function ClaimsPage({ searchParams }: { searchParams: Promise<{ m?: string; sup?: string }> }) {
  const sp = await searchParams;
  const parsed = Number.parseInt(sp.m ?? '0', 10);
  const monthOffset = Number.isFinite(parsed) ? Math.min(0, Math.max(-24, parsed)) : 0;
  const onlySupplier = sp.sup && UUID_RE.test(sp.sup) ? sp.sup : null;

  const caller = await createServerCaller();
  const session = await auth();
  const [t, tr, locale] = await Promise.all([getT(leaksNs), getT(recoveryNs), getLocale()]);
  const [rows, memberships, profile, flags, options, letterhead] = await Promise.all([
    caller.owner.leakBreakdown({ monthOffset, limit: 200 }),
    caller.onboarding.myMemberships(),
    caller.settings.profile(),
    caller.recovery.flags(),
    caller.owner.viewOptions(),
    caller.settings.letterhead(),
  ]);
  // Tracker claims (any status: `claimed` get letters, `letter_sent` show as sent, the rest are handled).
  // No .catch: a failed read is the route's error state ("not available · try again"), never "no letters".
  // W2-10: the letters themselves come ONLY from recovery_claims (server-built, `claimed`, decided).
  const [tracked, serverLetters] = await Promise.all([
    flags.recovery ? caller.recovery.list({ limit: ALL_CLAIMS }) : Promise.resolve([]),
    caller.recovery.letters(),
  ]);

  // The sender is the ACTIVE restaurant (the session's), never memberships[0].
  const restaurant =
    activeMembershipOf(memberships, session?.user?.restaurantId)?.restaurantName ?? profile.name ?? '';
  // The sender block: the letterhead the owner filled once (settings), the ח״פ falling back to the profile's.
  const sender = letterheadBlock(letterhead, profile.businessId);
  const role = (session?.user as { role?: string } | undefined)?.role;
  const signer = session?.user?.name?.trim() || '';
  const nowIso = new Date().toISOString();
  const today = formatDate(nowIso, locale);
  const ils = (v: number) => formatIls(v, { locale, maximumFractionDigits: 2 });
  const supplierIdByName = new Map(options.suppliers.map((s) => [s.name, s.id]));

  // The month breakdown only counts the UNDECIDED lines (a "decide first" prompt); it never adds a letter line.
  const { undecided: undecidedAll } = buildLetters({ month: rows, tracked });
  const built = { ...lettersFromServer(serverLetters, tracked), undecided: undecidedAll };
  const withIds = built.letters.map((l) => ({
    ...l,
    supplierId: l.supplierId ?? (l.supplierName ? (supplierIdByName.get(l.supplierName) ?? null) : null),
  }));
  const letters = onlySupplier ? withIds.filter((l) => l.supplierId === onlySupplier) : withIds;
  const sent = onlySupplier ? built.sent.filter((s) => s.supplierId === onlySupplier) : built.sent;
  // Lines nobody decided on yet are never in a letter (decision 18): a T2 "decide" prompt instead.
  const onlyName = onlySupplier ? (options.suppliers.find((s) => s.id === onlySupplier)?.name ?? '').trim() : null;
  const undecided = onlySupplier
    ? (built.undecided.bySupplier.get(onlyName || '—') ?? { count: 0, amount: 0 })
    : built.undecided;
  const lineCount = letters.reduce((n, l) => n + l.beforePayment.length + l.forCredit.length, 0);
  const pageTotal = sumAgora(letters.map((l) => l.total));
  const filteredName = onlySupplier
    ? displayName(locale, options.suppliers.find((s) => s.id === onlySupplier)?.name ?? null, options.suppliers.find((s) => s.id === onlySupplier)?.nameEn ?? null)
    : null;

  const supplierOf = (l: { supplierName: string | null; supplierNameEn: string | null }) =>
    displayName(locale, l.supplierName, l.supplierNameEn) || '—';
  const views = letters.map((l) => letterView(l, { restaurant, signer, sender, nowIso }, locale));
  const monthQuery = monthOffset ? `?m=${monthOffset}` : '';

  return (
    <div className="mx-auto w-full max-w-3xl">
      <div className="print:hidden">
        <Link
          href={`/dashboard/leaks/breakdown${monthQuery}`}
          className="touch-target -ms-1 mb-1 inline-flex items-center gap-1 rounded-control px-1 py-1 text-sub text-fg-secondary hover:text-fg"
        >
          <ChevronRight className="h-4 w-4 ltr:-scale-x-100" aria-hidden="true" />
          {t('breakdown.title')}
        </Link>
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <h1 className="text-title-lg text-fg">{t('claims.title')}</h1>
            {letters.length > 0 ? (
              <p className="mt-0.5 text-body-sm text-fg-secondary" data-testid="claims-summary" data-amount={pageTotal}>
                {t('claims.summary', {
                  suppliers: formatNumber(letters.length, locale),
                  lines: formatNumber(lineCount, locale),
                  amount: ils(pageTotal),
                })}
              </p>
            ) : (
              <p className="mt-0.5 text-body-sm text-fg-secondary">{t('claims.subtitle', { date: today })}</p>
            )}
          </div>
          {letters.length > 0 ? <PrintButton label={t('claims.print')} /> : null}
        </div>
        {filteredName ? (
          <p className="mt-2 text-body-sm text-fg-secondary">
            {t('claims.filtered', { supplier: filteredName })}{' '}
            <Link href={`/dashboard/leaks/claims${monthQuery}`} className="touch-target font-medium text-fg-link hover:underline">
              {t('claims.showAll')}
            </Link>
          </p>
        ) : null}
        {undecided.count > 0 ? (
          <div
            className="mt-4 flex flex-wrap items-center justify-between gap-x-4 gap-y-2 rounded-card border border-line-rule bg-surface px-4 py-2"
            data-testid="claims-undecided"
            data-amount={undecided.amount}
          >
            <p className="min-w-0 text-body-sm text-fg-secondary">
              <strong className="font-semibold tabular-nums text-fg">{ils(undecided.amount)}</strong>{' '}
              {t('claims.undecided.body', { count: formatNumber(undecided.count, locale) })}
            </p>
            <LinkButton href="/dashboard/approvals" variant="secondary" size="sm">
              {t('claims.undecided.cta')}
            </LinkButton>
          </div>
        ) : null}
      </div>

      {letters.length === 0 && sent.length === 0 ? (
        <EmptyState className="mt-6" kind="inbox-zero" title={t('claims.empty')} description={t('claims.note')} />
      ) : (
        <div className="mt-4 space-y-8">
          <DeferredProvider undoLabel={tr('undo.cta')} secondsLabel={tr('undo.seconds')}>
            <LetterList letters={views} promptLetterhead={canEditLetterhead(role)} />
          </DeferredProvider>

          {sent.length > 0 ? (
            <section aria-labelledby="sent-letters-title" className="print:hidden" data-testid="sent-letters">
              <div className="mb-2 flex flex-wrap items-baseline justify-between gap-2">
                <h2 id="sent-letters-title" className="scroll-mt-24 text-title-sm text-fg">
                  {t('claims.sentTitle')}
                </h2>
                <Link href="/dashboard/recovery" className="touch-target inline-flex items-center text-sub font-medium text-fg-link hover:underline">
                  {t('claims.toTracker')}
                </Link>
              </div>
              <ul className="divide-y divide-line-rule rounded-card border border-line-rule bg-surface">
                {sent.map((s) => {
                  const left = daysLeft(s.sentAt, ANSWER_DAYS, nowIso);
                  return (
                    <li key={s.key} className="flex min-h-11 flex-wrap items-center gap-x-3 gap-y-1 px-4 py-2 text-body-sm">
                      <span className="min-w-0 font-medium text-fg">{supplierOf(s)}</span>
                      <span className="text-sub text-fg-tertiary tabular-nums">{formatNumber(s.count, locale)}</span>
                      <span className="ms-auto flex flex-wrap items-center gap-3">
                        <StatusChip
                          tone={left <= ANSWER_WARN_DAYS ? 'warn' : 'info'}
                          label={
                            left < 0
                              ? t('claims.sentLate', { date: formatDate(s.sentAt, locale), days: formatNumber(-left, locale) })
                              : t('claims.sentBadge', { date: formatDate(s.sentAt, locale), days: formatNumber(left, locale) })
                          }
                        />
                        <span className="min-w-20 text-right font-semibold tabular-nums text-fg">{ils(s.outstandingAgorot / 100)}</span>
                        {left < 0 ? (
                          // Owner decision §8.16: a DRAFT reminder to the supplier, sent only by the user's own click.
                          <LinkButton
                            href={`https://wa.me/?text=${encodeURIComponent(
                              tr('reminder.body', {
                                supplier: supplierOf(s),
                                restaurant,
                                date: formatDate(s.sentAt, locale),
                                count: formatNumber(s.count, locale),
                                amount: ils(s.outstandingAgorot / 100),
                                signer: signer || restaurant,
                              }),
                            )}`}
                            hard
                            target="_blank"
                            rel="noopener noreferrer"
                            variant="secondary"
                            size="sm"
                            data-testid="sent-reminder"
                          >
                            {t('claims.reminder.cta')}
                          </LinkButton>
                        ) : null}
                      </span>
                    </li>
                  );
                })}
              </ul>
            </section>
          ) : null}
        </div>
      )}
    </div>
  );
}
