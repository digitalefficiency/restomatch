import Link from 'next/link';
import { Card, LinkButton } from '@/lib/components';
import { StatusChip } from '@/lib/components/feedback/StatusChip';
import { formatDate } from '@/lib/i18n/format';
import { getLocale, getT } from '@/lib/i18n/server';
import { suppliers as suppliersNs } from '@/lib/i18n/messages/suppliers';
import { formatIls } from '@/lib/money';
import { deliveryLabel } from '../delivery-label';
import { actNowCards, waitsForDecision } from './act-now';
import { loadLeakCardOnce, loadSupplierOverview, loadSupplierQueue } from './overview-data';
import { ServerMoney } from './server-money';
import { rhythmParts } from './rhythm';
import { fromFirstPurchase } from './spend';

/**
 * W2-11 · "what do I do with this supplier now, in ₪". The leak ₪ itself lives
 * in the header (one home per number); this tab carries the act-now cards
 * (₪-ranked), the order rhythm, up to 6 months of spend and the last
 * 5 invoices. The WHY (the leak card) renders below it, on demand.
 *
 * A card's name is plain text; the solid red pill appears only as "חוסם תשלום",
 * as on the home screen (UNSLOP-06, item 14).
 */
export async function SupplierOverviewTab({ supplierId, leakCard }: { supplierId: string; leakCard: boolean }) {
  const [overview, queue, card, t, locale] = await Promise.all([
    loadSupplierOverview(supplierId),
    loadSupplierQueue(supplierId),
    leakCard ? loadLeakCardOnce(supplierId).catch(() => null) : Promise.resolve(null),
    getT(suppliersNs),
    getLocale(),
  ]);

  // TODO(W2-12): the over-contract card ("מעל חוזה") once findOverContractLines is on the base.
  const cards = actNowCards(queue, leakCard ? (card?.letterAgorot ?? null) : undefined);
  const about = {
    awaiting: { label: t('overview.awaiting'), href: `/dashboard/approvals?sup=${supplierId}`, cta: t('overview.awaitingCta') },
    claim: { label: t('overview.openToClaim'), href: `/dashboard/leaks/claims?sup=${supplierId}`, cta: t('overview.openToClaimCta') },
  };

  const rhythm = overview?.rhythm ? rhythmParts(overview.rhythm, locale) : null;
  // No order schedule: still name the next delivery (an open order or a saved delivery day).
  const next = !rhythm && overview?.nextDelivery ? deliveryLabel(overview.nextDelivery, locale) : null;
  const spend = fromFirstPurchase(overview?.spend ?? []);
  const monthYear = (m: string) => formatDate(`${m}-01T12:00:00Z`, locale, { month: 'long', year: 'numeric' });
  const spendAria =
    spend.length > 1
      ? t('overview.spendAria', {
          from: monthYear(spend[0]!.month),
          to: monthYear(spend[spend.length - 1]!.month),
          values: spend.map((s) => formatIls(s.agorot / 100, { locale })).join(', '),
        })
      : undefined;

  return (
    <div className="space-y-6" data-testid="supplier-overview">
      <section aria-labelledby="act-now" className="space-y-3">
        <h2 id="act-now" className="text-base font-semibold text-ink">
          {t('overview.actNowTitle')}
        </h2>
        {cards.length === 0 ? (
          <p className="text-sm text-muted">{t('overview.allClear')}</p>
        ) : (
          <ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {cards.map((c) => (
              <li key={c.key}>
                <Card padding="md" className="flex h-full flex-col gap-2" data-testid={`act-now-${c.key}`}>
                  <h3 className="text-sm font-semibold text-muted">{about[c.key].label}</h3>
                  {c.agorot === null ? (
                    <p className="text-sm text-muted">{t('overview.unavailable')}</p>
                  ) : c.agorot === undefined ? null : (
                    <ServerMoney agorot={c.agorot} decimals={0} locale={locale} unavailableText={t('overview.unavailable')} className="text-metric-lg text-2xl font-semibold" />
                  )}
                  {c.count != null ? (
                    <span className="text-xs text-subtle">
                      {t('overview.lines', { count: c.count })}
                      {c.blocking ? (
                        <>
                          {' '}
                          {/* The separator travels with the pill, as on the home screen. */}
                          <span className="whitespace-nowrap">
                            {'· '}
                            <StatusChip tone="danger" emphasis="bold" label={t('overview.blocking')} className="align-middle" />
                          </span>
                        </>
                      ) : null}
                    </span>
                  ) : null}
                  <LinkButton
                    href={about[c.key].href}
                    size="sm"
                    variant={c.key === 'awaiting' && waitsForDecision(queue) ? 'primary' : 'secondary'}
                    className="mt-auto self-start"
                  >
                    {about[c.key].cta}
                  </LinkButton>
                </Card>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section aria-labelledby="rhythm" className="space-y-1">
        <h2 id="rhythm" className="text-sm font-semibold text-muted">
          {t('overview.rhythmTitle')}
        </h2>
        {!overview ? (
          <p className="text-sm text-muted">{t('overview.unavailable')}</p>
        ) : rhythm ? (
          <p className="text-base text-ink tabular-nums" data-testid="order-rhythm">
            {t('overview.rhythm', rhythm)}
          </p>
        ) : next ? (
          <p className="text-base text-ink tabular-nums" data-testid="next-delivery">
            {t('overview.nextDelivery', { delivery: next })}
          </p>
        ) : (
          <p className="text-sm text-muted">
            {t('overview.rhythmNone')}{' '}
            <Link className="font-semibold text-primary underline-offset-2 hover:underline" href={`/dashboard/suppliers/${supplierId}?tab=details#days-and-times`}>
              {t('overview.rhythmSet')}
            </Link>
          </p>
        )}
      </section>

      <div className="grid items-start gap-4 lg:grid-cols-2">
        <Card padding="md" className="space-y-2">
          <h2 className="text-sm font-semibold text-muted">{t('overview.spendTitle', { count: spend.length || SPEND_MONTHS })}</h2>
          {!overview ? (
            <p className="text-sm text-muted">{t('overview.unavailable')}</p>
          ) : spend.length === 0 ? (
            <p className="text-sm text-muted">{t('overview.spendNone')}</p>
          ) : (
            <SpendBars spend={spend} locale={locale} label={spendAria} />
          )}
        </Card>
        <Card padding="md" className="space-y-2">
          <h2 className="text-sm font-semibold text-muted">{t('overview.lastInvoicesTitle')}</h2>
          {!overview ? (
            <p className="text-sm text-muted">{t('overview.unavailable')}</p>
          ) : overview.lastInvoices.length === 0 ? (
            <p className="text-sm text-muted">{t('overview.noInvoices')}</p>
          ) : (
            <ul className="divide-y divide-line">
              {overview.lastInvoices.map((inv) => (
                <li key={inv.id} className="flex items-center justify-between gap-3 py-2 text-sm">
                  <Link href={`/dashboard/invoices/${inv.id}`} className="flex min-h-11 min-w-0 items-center gap-3 text-ink hover:underline [@media(pointer:fine)]:min-h-6">
                    <span className="truncate">
                      {inv.invoiceNumber ? t('overview.invoiceNo', { number: inv.invoiceNumber }) : t('overview.invoiceNoNumber')}
                    </span>
                    <span className="shrink-0 text-xs text-subtle tabular-nums">
                      {formatDate(inv.at, locale, { day: '2-digit', month: '2-digit', year: 'numeric' })}
                    </span>
                  </Link>
                  <ServerMoney agorot={inv.totalAgorot} decimals={2} locale={locale} unavailableText={t('overview.unavailable')} />
                </li>
              ))}
            </ul>
          )}
        </Card>
      </div>
    </div>
  );
}

/** The period `suppliers.overview` reads (packages/api/src/ledger/overview.ts). */
const SPEND_MONTHS = 6;

/**
 * The checked spend as labelled bars, from the first month with purchases: each month with its ₪ (0 dp). The leak's
 * months (`leaks/month-strip.tsx`) are the model: time runs left to right in both languages, so the newest month stands
 * on the same side in both charts; grey bars on a baseline (green is for money that came back), and a month with no
 * purchases is the baseline alone. Few months keep the width of a bar instead of stretching.
 */
export function SpendBars({ spend, locale, label }: { spend: { month: string; agorot: number }[]; locale: 'he' | 'en'; label?: string }) {
  const max = Math.max(1, ...spend.map((s) => s.agorot));
  const monthName = (m: string) => formatDate(`${m}-15T12:00:00Z`, locale, { month: 'short' });
  return (
    <figure aria-label={label} className="m-0">
      <ol
        dir="ltr"
        data-testid="spend-bars"
        className="grid items-end gap-2"
        style={{ gridTemplateColumns: `repeat(${spend.length}, minmax(0, 1fr))`, maxWidth: `${spend.length * 8}rem` }}
      >
        {spend.map((s) => {
          const amount = formatIls(s.agorot / 100, { locale });
          return (
            <li key={s.month} data-month={s.month} data-amount={s.agorot / 100} className="text-center text-caption">
              {/* Read as the leak's months are: the month, its year, the sum. */}
              <span className="sr-only">{`${monthName(s.month)} ${s.month.slice(0, 4)}: ${amount}`}</span>
              <span aria-hidden="true" className="flex flex-col items-center gap-1">
                <bdi className="num text-fg">{amount}</bdi>
                <span className="flex w-full max-w-8 items-end border-b border-line-strong">
                  <span className="block w-full rounded-t-xs bg-viz-prev" style={{ height: `${s.agorot > 0 ? Math.max(3, Math.round((s.agorot / max) * 64)) : 0}px` }} />
                </span>
                <span className="text-fg-tertiary">{monthName(s.month)}</span>
              </span>
            </li>
          );
        })}
      </ol>
    </figure>
  );
}
