'use client';

import { Calculator } from 'lucide-react';
import { trpc } from '@/lib/trpc/client';
import { Button, Card, LinkButton, Money, Skeleton, StatusDot, friendlyError } from '@/lib/components';
import { useLocale, useT } from '@/lib/i18n/client';
import { components } from '@/lib/i18n/messages/components';
import { inventory as inventoryNs } from '@/lib/i18n/messages/inventory';
import { recipes as recipesNs } from '@/lib/i18n/messages/recipes';
import { basisText } from '@/lib/invoices/words';
import { dayText, overTarget, pct } from './inventory-ui';

/**
 * The actual food cost in one line, above the dishes: the number, the basis and the dates of the
 * card on the stock count screen (`PeriodCard`), from the same answer. Everything else stays on that
 * card: the formula, the sales field, what is unexplained. When it cannot be counted, the line says
 * what is missing, and its link leads to where that is entered.
 */
export function PeriodLine() {
  const t = useT(inventoryNs);
  const tr = useT(recipesNs);
  const tc = useT(components);
  const locale = useLocale();
  const q = trpc.inventory.period.useQuery(undefined, { staleTime: 30_000 });
  const p = q.data;
  const range = p?.available ? t('period.range', { from: dayText(p.opening.countDate, locale), to: dayText(p.closing.countDate, locale) }) : null;

  return (
    <Card
      padding="sm"
      className="flex flex-wrap items-center gap-x-3 gap-y-1 md:flex-nowrap"
      data-testid="food-cost-period"
      aria-busy={q.isLoading || undefined}
    >
      {/* Title and number on one line of writing. On a phone the text goes under the title, in the full width, and the link stays beside the title. */}
      <div className="contents md:flex md:min-w-0 md:flex-1 md:items-baseline md:gap-x-3">
        <h2 className="flex min-w-0 flex-1 items-baseline gap-2 text-base font-semibold text-ink md:flex-none">
          <Calculator className="h-4 w-4 shrink-0 self-center text-muted" aria-hidden="true" />
          {t('period.title')}
        </h2>
        <div className="order-last flex min-w-0 basis-full flex-wrap items-baseline gap-x-3 gap-y-0.5 text-sm text-muted md:order-none md:flex-1 md:basis-0">
          {q.isLoadingError ? (
            <p role="status">{friendlyError(q.error, tc)}</p>
          ) : !p ? (
            <Skeleton delayed className="h-[3.1875rem] w-full md:h-5 md:w-96" />
          ) : !p.available ? (
            <p>{t(p.reason === 'needOpening' ? 'period.needOpening' : 'period.noCounts')}</p>
          ) : p.implausible ? (
            <p data-testid="food-cost-implausible">
              <span className="font-semibold text-ink">{t('period.implausibleTitle')}</span> {range}
            </p>
          ) : (
            <>
              <p className="whitespace-nowrap">
                <span className="num text-xl font-semibold text-ink" data-testid="food-cost-actual">
                  {p.actualBp != null ? pct(p.actualBp, locale) : <Money agorot={p.actualAgorot} context="tile" />}
                </span>{' '}
                {p.actualBp != null ? t('period.ofSales') : basisText('excl', locale)}
              </p>
              {p.actualBp != null ? (
                <p className="whitespace-nowrap">
                  <Money agorot={p.actualAgorot} context="inline" /> {basisText('excl', locale)}
                </p>
              ) : null}
              <p className="whitespace-nowrap">{range}</p>
              {/* After the dates: beside the number it would read "41.6% above the desired cost". */}
              {overTarget(p) ? (
                <p className="inline-flex items-baseline gap-2 text-ink">
                  <StatusDot tone="warn" className="self-center" />
                  {tr('list.light.red')}
                </p>
              ) : null}
              {p.salesAgorot == null ? <p>{t('period.salesMissing')}</p> : null}
              {[p.opening, p.closing]
                .filter((end) => !end.coverage.complete)
                .map((end) => (
                  <p key={end.id}>
                    {t('period.coveragePart', { date: dayText(end.countDate, locale), counted: end.coverage.counted - end.coverage.unpriced, lines: end.coverage.lines })}
                  </p>
                ))}
            </>
          )}
        </div>
      </div>
      {q.isLoadingError ? (
        <Button size="sm" variant="secondary" className="touch-target shrink-0" onClick={() => void q.refetch()}>
          {t('count.retry')}
        </Button>
      ) : (
        <LinkButton href="/dashboard/inventory" size="sm" variant="secondary" className="touch-target shrink-0">
          {t('period.open')}
        </LinkButton>
      )}
    </Card>
  );
}
