import Link from 'next/link';
import type { inferRouterOutputs } from '@trpc/server';
import type { AppRouter } from '@restomatch/api';
import { formatIls } from '@/lib/money';
import { formatPercent } from '@/lib/i18n/format';
import { getLocale, getT } from '@/lib/i18n/server';
import { recovery as recoveryNs } from '@/lib/i18n/messages/recovery';
import { displayName } from '../approvals/vocab';
import type { Funnel, FunnelPart } from './logic';

const PART_ORDER: FunnelPart[] = ['returned', 'credited', 'open', 'disputed', 'writtenOff'];
/** Green is money that came back and nothing else; the parts still on the way are shades of ink. */
const PART_BAR: Record<FunnelPart, string> = {
  returned: 'bg-gold',
  credited: 'bg-ink/80',
  open: 'bg-ink/50',
  disputed: 'bg-warn',
  writtenOff: 'bg-line-strong',
};
const CARD = 'rounded-card border border-line-rule bg-surface px-5 py-4';
const TH = 'border-b border-line-rule py-2 text-caption font-medium text-fg-tertiary';

/** "מה קרה": the one funnel every ₪ belongs to, how long the open ones wait, and the sums per supplier. */
export async function WhatHappened({
  summary,
  funnel,
  timings,
}: {
  summary: inferRouterOutputs<AppRouter>['recovery']['summary']['summary'];
  funnel: Funnel;
  timings: inferRouterOutputs<AppRouter>['recovery']['timings'];
}) {
  const [t, locale] = await Promise.all([getT(recoveryNs), getLocale()]);
  const exact = (agorot: number) => formatIls(agorot / 100, { locale, maximumFractionDigits: 2 });
  const whole = (shekels: number) => formatIls(shekels, { locale, maximumFractionDigits: 0 });
  const pct = (r: number | null) => (r == null ? '—' : formatPercent(r, locale, 0));
  const days = (d: number | null) => (d == null ? t('timings.none') : t('timings.days', { days: d }));
  const timingRows = [
    { key: 'all', name: t('timings.all'), ...timings.all },
    ...summary.bySupplier.flatMap((s) => {
      const own = timings.bySupplier.find((x) => x.supplierId === s.supplierId);
      return own ? [{ key: s.supplierId ?? '—', name: displayName(locale, s.supplierName, s.supplierNameEn) || '—', ...own }] : [];
    }),
  ];
  const ageingTotal = Object.values(summary.ageing).reduce((s, v) => s + v, 0);
  return (
    <div className="space-y-4">
      <section className={CARD} aria-labelledby="funnel-title" data-testid="recovery-funnel">
        <div className="flex flex-wrap items-baseline justify-between gap-x-6 gap-y-1">
          <h2 id="funnel-title" className="text-title-sm text-fg">
            {t('funnel.title')}
          </h2>
          <ol className="flex flex-wrap items-baseline gap-x-2 gap-y-1 text-body-sm" aria-label={t('funnel.stagesLabel')}>
            {(['claimed', 'credited', 'returned'] as const).map((s, i) => (
              <li key={s} className="flex items-baseline gap-2">
                {i > 0 ? (
                  <span aria-hidden="true" className="text-fg-tertiary" data-testid="funnel-arrow">
                    {locale === 'he' ? '←' : '→'}
                  </span>
                ) : null}
                <span className="text-fg-secondary">{t(`funnel.stage.${s}`)}</span>
                <span className="font-medium tabular-nums text-fg" data-testid={`stage-${s}`}>
                  {whole(funnel.stages[s])}
                </span>
              </li>
            ))}
          </ol>
        </div>
        <div
          className="mt-3 flex h-2 w-full overflow-hidden rounded-full bg-surface-2"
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
        <dl className="mt-3 flex flex-wrap gap-x-6 gap-y-1 text-body-sm">
          {PART_ORDER.map((p) => (
            <div key={p} className="flex items-baseline gap-2" data-testid="funnel-part" data-part={p}>
              <span className={`h-2 w-2 shrink-0 rounded-full ${PART_BAR[p]}`} aria-hidden="true" />
              <dt className="text-fg-secondary">{t(`funnel.part.${p}`)}</dt>
              <dd
                className={`font-medium tabular-nums ${p === 'returned' && funnel.shekels[p] > 0 ? 'text-gold' : 'text-fg'}`}
                title={exact(funnel.agorot[p])}
                data-shekels={funnel.shekels[p]}
              >
                {whole(funnel.shekels[p])}
              </dd>
            </div>
          ))}
        </dl>
      </section>

      <section className={CARD} aria-labelledby="timings-title" data-testid="recovery-timings">
        <h2 id="timings-title" className="text-title-sm text-fg">
          {t('timings.title')}
        </h2>
        <p className="mt-0.5 text-sub text-fg-secondary">{t('timings.hint')}</p>
        <ul className="mt-1 divide-y divide-line-rule" data-record="">
          {timingRows.map((r) => (
            <li key={r.key} className="grid gap-x-6 gap-y-1 py-2 text-body-sm lg:grid-cols-[minmax(0,1fr)_7rem_minmax(0,2.4fr)] lg:items-baseline" data-timing={r.key}>
              <span className="flex items-baseline justify-between gap-3 lg:contents">
                <span className="min-w-0 text-row-title text-fg">{r.name}</span>
                <span className={`shrink-0 tabular-nums ${r.totalDays == null ? 'text-fg-secondary' : 'font-medium text-fg'}`}>{days(r.totalDays)}</span>
              </span>
              {r.totalDays == null ? null : (
                <dl className="flex flex-wrap gap-x-5 gap-y-1 text-sub text-fg-secondary">
                  {(['decision', 'letter', 'answer', 'credit'] as const).map((s) => (
                    <div key={s} className="flex gap-1.5">
                      <dt>{t(`timings.step.${s}`)}</dt>
                      <dd className="tabular-nums text-fg">{days(r.steps[s])}</dd>
                    </div>
                  ))}
                </dl>
              )}
            </li>
          ))}
        </ul>
      </section>

      <div className="grid grid-cols-1 items-start gap-4 lg:grid-cols-[1fr_1.8fr] [&>*]:min-w-0">
        <section className={CARD} aria-labelledby="ageing-title">
          <h2 id="ageing-title" className="text-title-sm text-fg">
            {t('tracker.ageingTitle')}
          </h2>
          <ul className="mt-2 divide-y divide-line-rule">
            {(Object.keys(summary.ageing) as Array<keyof typeof summary.ageing>).map((b) => {
              const v = summary.ageing[b];
              const w = ageingTotal > 0 ? Math.round((v / ageingTotal) * 100) : 0;
              return (
                <li key={b} className="grid grid-cols-[5.5rem_minmax(0,1fr)_5.5rem] items-center gap-3 py-2 text-body-sm">
                  <span className="text-fg-secondary">{t(`tracker.ageing.${b}`)}</span>
                  <span className="h-1.5 rounded-full bg-surface-2" aria-hidden="true">
                    {/* Money still owed is not good news: ink, and amber only past 60 days. */}
                    <span className={`block h-1.5 rounded-full ${b === 'd90p' || b === 'd61_90' ? 'bg-warn' : 'bg-ink/50'}`} style={{ width: `${w}%` }} />
                  </span>
                  <span className="text-right tabular-nums text-fg">{exact(v)}</span>
                </li>
              );
            })}
          </ul>
        </section>

        <section className={CARD} aria-labelledby="recovery-suppliers-title">
          <h2 id="recovery-suppliers-title" className="text-title-sm text-fg">
            {t('tracker.suppliersTitle')}
          </h2>
          {/* Desktop: the table at 2 dp, so each row reconciles to its requests. */}
          <table className="mt-1 hidden w-full border-separate border-spacing-0 text-body-sm md:table" aria-labelledby="recovery-suppliers-title" data-testid="recovery-suppliers">
            <thead>
              <tr>
                <th scope="col" className={`${TH} pe-3 text-start`}>{t('tracker.colSupplier')}</th>
                <th scope="col" className={`${TH} pe-3 text-right`}>{t('tracker.colOutstanding')}</th>
                <th scope="col" className={`${TH} pe-3 text-right`}>{t('tracker.colClaimed')}</th>
                <th scope="col" className={`${TH} pe-3 text-right`}>{t('tracker.colCredited')}</th>
                <th scope="col" className={`${TH} text-right`}>{t('tracker.colRate')}</th>
              </tr>
            </thead>
            <tbody className="[&>tr:not(:last-child)>td]:border-b [&>tr>td]:border-line-rule">
              {summary.bySupplier.map((s) => (
                <tr key={s.supplierId ?? '—'}>
                  <td className="py-2 pe-3 text-row-title text-fg">
                    {displayName(locale, s.supplierName, s.supplierNameEn) || '—'}
                    {s.supplierId ? (
                      <Link href={`/dashboard/recovery/sheet/${s.supplierId}`} className="ms-2 text-sub font-normal text-fg-link hover:underline">
                        {t('sheet.open')}
                      </Link>
                    ) : null}
                  </td>
                  <td className="py-2 pe-3 text-right font-medium tabular-nums text-fg">{exact(s.outstandingAgorot)}</td>
                  <td className="py-2 pe-3 text-right tabular-nums text-fg-secondary">{exact(s.claimedAgorot)}</td>
                  <td className="py-2 pe-3 text-right tabular-nums text-fg-secondary">{exact(s.creditedAgorot)}</td>
                  <td className="py-2 text-right tabular-nums text-fg-secondary">{pct(s.recoveryRate)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {/* Phone: one line per supplier, the outstanding ₪ first. */}
          <ul className="mt-1 divide-y divide-line-rule md:hidden">
            {summary.bySupplier.map((s) => (
              <li key={s.supplierId ?? '—'} className="py-2.5">
                <div className="flex items-baseline justify-between gap-3">
                  <span className="min-w-0 text-row-title text-fg">{displayName(locale, s.supplierName, s.supplierNameEn) || '—'}</span>
                  <span className="shrink-0 font-medium tabular-nums text-fg">{exact(s.outstandingAgorot)}</span>
                </div>
                <p className="mt-0.5 text-sub text-fg-secondary">
                  {t('tracker.supplierLine', { claimed: exact(s.claimedAgorot), credited: exact(s.creditedAgorot), rate: pct(s.recoveryRate) })}
                </p>
              </li>
            ))}
          </ul>
        </section>
      </div>
    </div>
  );
}
