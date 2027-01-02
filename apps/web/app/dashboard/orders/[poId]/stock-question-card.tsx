import type { inferRouterOutputs } from '@trpc/server';
import type { AppRouter } from '@restomatch/api';
import { translateUnit } from '@restomatch/translate/units';
import { PackageX } from 'lucide-react';
import { Card, displayName } from '@/lib/components';
import { formatNumber } from '@/lib/i18n/format';
import { orders as ordersNs } from '@/lib/i18n/messages/orders';
import { getLocale, getT } from '@/lib/i18n/server';
import { AskStock } from './ask-stock';

export type StockQuestion = NonNullable<inferRouterOutputs<AppRouter>['orders']['stockQuestion']>;

/**
 * What did not come with the delivery and was not billed: no credit request, but a question to the supplier
 * whether they are out of it (owner, 02.01.2027). On the order that came short and on the draft that completes it.
 */
export async function StockQuestionCard({ question: q }: { question: StockQuestion }) {
  const [t, locale] = await Promise.all([getT(ordersNs), getLocale()]);
  const num = (v: number) => formatNumber(v, locale, { maximumFractionDigits: 3 });
  return (
    <Card elevated padding="md" className="mb-6" data-testid="stock-question">
      <h2 className="flex items-center gap-2 text-base font-semibold text-ink">
        <PackageX className="h-4 w-4 shrink-0 text-warn" aria-hidden="true" />
        {t('w2.stock.title', { count: q.lines.length })}
      </h2>
      <ul className="mt-2 space-y-1 text-sm text-ink">
        {q.lines.map((l) => (
          <li key={l.poLineId} className="tabular-nums" data-testid="stock-line">
            {t('w2.stock.line', {
              item: displayName(l.name, l.nameEn, locale).primary,
              received: num(l.received),
              ordered: num(l.ordered),
              unit: (locale === 'he' ? null : translateUnit(l.unit)) ?? l.unit,
            })}
          </li>
        ))}
      </ul>
      <AskStock
        poId={q.poId}
        supplier={displayName(q.supplierName, q.supplierNameEn, locale).primary}
        draft={{ text: q.text, waHref: q.waHref, mailtoHref: q.mailtoHref }}
        askedAt={q.askedAt}
      />
    </Card>
  );
}
