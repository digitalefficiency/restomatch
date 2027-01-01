'use client';

import { LeakHero } from '@/lib/components/hero';
import { useLocale, useT } from '@/lib/i18n/client';
import { formatNumber } from '@/lib/i18n/format';
import { overview } from '@/lib/i18n/messages/overview';
import { showcase } from '@/lib/i18n/messages/showcase';
import { formatIls } from '@/lib/money';
import { NeedsYou, type NeedRow } from '../../../dashboard/home/needs-you';
import { PRODUCT_LABEL_KEYS } from './productLabels';
import {
  SAMPLE_GOOD_NEWS_ILS,
  SAMPLE_INVOICES_CHECKED,
  SAMPLE_INVOICES_IN_CHECK,
  SAMPLE_INVOICES_WITH_GAP,
  SAMPLE_LEAK_ILS,
  SAMPLE_LEAK_PCT,
  SAMPLE_NEEDS,
  SAMPLE_PAID_ILS,
  SAMPLE_PURCHASING_ILS,
  SAMPLE_UNPAID_ILS,
} from '../../../(marketing)/_components/sampleMonth';

/**
 * W3-06 (design-system-23): the showcase owner home IS the product's owner
 * home — the real `LeakHero` (T1) and `NeedsYou` (T2) components with the
 * product's own title, labels and two-column layout (`app/dashboard/home/finance.tsx`),
 * fed from the one static sample month, plus one plain line that quotes only decided
 * money. Labelled "דוגמה" under the title. Static on purpose (W3-06 review M11): the mock
 * pages behind the showcase don't reconcile to this month, so nothing here
 * links into them — no amount, part, row or CTA is a link.
 */
export function SampleOwnerHome() {
  const t = useT(showcase);
  const o = useT(overview);
  const locale = useLocale();
  const ils = (n: number) => formatIls(n, { locale });
  const num = (n: number) => formatNumber(n, locale);
  const K = PRODUCT_LABEL_KEYS;

  const rows: NeedRow[] = SAMPLE_NEEDS.map((n) =>
    n.key === 'decide'
      ? {
          key: n.key,
          type: 'decision' as const,
          tone: n.tone,
          label: o(K.decideLabel),
          // Sample figures are whole shekels → exact integer agorot for <Money>.
          agorot: n.amountIls * 100,
          decimals: 0 as const,
          countText: null,
          sub: o(K.decideSub, { count: num(n.count) }),
          verb: o(K.decideVerb),
        }
      : {
          key: n.key,
          type: 'claim_to_send' as const,
          tone: n.tone,
          // As on the product's home: only pending, so the dot is grey.
          dot: 'neutral' as const,
          label: t('dashboard.needs.credit.label'),
          agorot: n.amountIls * 100,
          decimals: 0 as const,
          countText: null,
          sub: t('dashboard.needs.credit.sub', { count: n.count }),
          verb: t('dashboard.needs.credit.verb'),
        },
  );

  return (
    <div data-testid="sample-owner-home">
      <h1 className="text-title-lg text-fg">{o(K.title)}</h1>
      <p className="mt-1 text-body text-fg-secondary" data-testid="sample-badge">
        {t('dashboard.sample')}
      </p>
      <div className="mt-6 grid w-full gap-4 lg:grid-cols-12 lg:items-start lg:gap-6">
        <LeakHero
          state="leak"
          eyebrow=""
          className="lg:col-span-7"
          label={t('dashboard.hero.label')}
          amount={ils(SAMPLE_LEAK_ILS)}
          pctLine={t('dashboard.hero.pct', {
            pct: `${formatNumber(SAMPLE_LEAK_PCT, locale, { maximumFractionDigits: 1 })}%`,
          })}
          baseLine={t('dashboard.hero.base', { amount: ils(SAMPLE_PURCHASING_ILS) })}
          splitLabel={o(K.split)}
          parts={[
            { label: o(K.unpaid), value: ils(SAMPLE_UNPAID_ILS), testId: 'sample-part-unpaid' },
            { label: o(K.paid), value: ils(SAMPLE_PAID_ILS), testId: 'sample-part-paid' },
          ]}
          completeness={{
            text: t('dashboard.hero.completeness', {
              checked: SAMPLE_INVOICES_CHECKED,
              withGap: SAMPLE_INVOICES_WITH_GAP,
              inCheck: SAMPLE_INVOICES_IN_CHECK,
            }),
          }}
        />
        <div className="flex flex-col gap-4 lg:col-span-5">
          <NeedsYou
            title={o(K.needsTitle)}
            rows={rows}
            zero={t('dashboard.needs.zero')}
            moreLabel={(count) => o(K.needsMore, { count: num(count) })}
          />
          <p
            className="rounded-card border border-line-rule bg-surface px-5 py-3.5 text-body text-fg shadow-e1"
            data-testid="sample-good-news"
          >
            {t('dashboard.goodNews', { amount: ils(SAMPLE_GOOD_NEWS_ILS) })}
          </p>
        </div>
      </div>
    </div>
  );
}
