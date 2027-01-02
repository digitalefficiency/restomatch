'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import type { inferRouterOutputs } from '@trpc/server';
import type { AppRouter } from '@restomatch/api';
import { Button } from '@/lib/components';
import { formatDate } from '@/lib/i18n/format';
import { useLocale, useT } from '@/lib/i18n/client';
import { recovery } from '@/lib/i18n/messages/recovery';
import { formatIls } from '@/lib/money';
import { localizeServerError } from '@/lib/serverErrors';
import { trpc } from '@/lib/trpc/client';
import { displayName } from '../approvals/vocab';
import { RowMenu } from './row-menu';

type Credits = inferRouterOutputs<AppRouter>['recovery']['credits'];
type Credit = Credits['waiting'][number];
// The day at noon UTC, so no time zone moves it.
const day = (d: string, locale: 'he' | 'en') => formatDate(new Date(`${d}T12:00:00Z`), locale);

/**
 * The credits suppliers gave, with or without a request behind them: what comes off the next payment
 * (`waiting`), or what already came off and when (`used`). Nothing here moves money; a credit that was
 * settled outside the system is marked so, and the mark can be taken back.
 */
export function CreditsToOffset({ credits, view }: { credits: Credits; view: 'waiting' | 'used' }) {
  const t = useT(recovery);
  const locale = useLocale();
  const router = useRouter();
  const settle = trpc.recovery.settleCredit.useMutation();
  const unsettle = trpc.recovery.unsettleCredit.useMutation();
  const undoDocument = trpc.recovery.undoCreditDocument.useMutation();
  const busy = settle.isPending || unsettle.isPending || undoDocument.isPending;
  const [said, setSaid] = useState<{ text: string; settlementId?: string } | null>(null);
  const [error, setError] = useState<string | null>(null);

  const run = async (action: () => Promise<{ text: string; settlementId?: string }>) => {
    setError(null);
    try {
      setSaid(await action());
    } catch (e) {
      setSaid(null);
      setError(localizeServerError(e as never, locale));
    }
    router.refresh();
  };
  const putBack = (settlementId: string) => run(async () => (await unsettle.mutateAsync({ settlementId }), { text: t('credits.undone') }));

  const rows: Array<Credit & { on?: string; how?: 'payment' | 'outside'; settlementId?: string | null }> = credits[view];
  if (rows.length === 0 && !said && !error) return null;
  const ils = (agorot: number) => formatIls(agorot / 100, { locale, maximumFractionDigits: 2 });
  const title = `credits-${view}-title`;
  return (
    <section aria-labelledby={title} className="mt-3 rounded-card border border-line-rule bg-surface px-4 py-3" data-testid={`credits-${view}`}>
      <h2 id={title} className="text-title-sm text-fg">
        {t(view === 'waiting' ? 'credits.title' : 'credits.used')}
      </h2>
      <div role="status" className="flex flex-wrap items-center gap-x-3 text-body-sm text-fg-secondary">
        {said ? <span>{said.text}</span> : null}
        {said?.settlementId ? (
          <Button size="sm" variant="ghost" className="max-md:min-h-11" disabled={busy} onClick={() => void putBack(said.settlementId!)} data-testid="credit-settle-undo">
            {t('credits.undo')}
          </Button>
        ) : null}
      </div>
      {error ? (
        <p role="alert" className="text-body-sm text-fg">
          {error}
        </p>
      ) : null}
      <ul className="divide-y divide-line-rule" data-record="">
        {rows.map((c) => {
          const supplier = displayName(locale, c.supplierName, c.supplierNameEn) || '—';
          const shown = view === 'waiting' ? c.leftAgorot : c.valueAgorot;
          return (
            <li key={c.creditNoteId} data-testid="credit-row" data-agorot={shown} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 py-2 text-body-sm">
              <p className="min-w-0">
                <span className="text-row-title text-fg">{supplier}</span>
                <bdi dir={c.number ? 'ltr' : undefined} className="ms-2 whitespace-nowrap text-sub text-fg-secondary">
                  {c.number ?? t('credits.noNumber')}
                </bdi>
                <span className="ms-2 whitespace-nowrap text-sub text-fg-secondary">{day(c.issuedOn, locale)}</span>
                <span className="block text-caption text-fg-tertiary">
                  {view === 'waiting'
                    ? t('credits.next')
                    : t(c.how === 'outside' ? 'credits.outsideOn' : 'credits.offOn', { date: day(c.on!, locale) }, { raw: ['date'] })}
                </span>
              </p>
              <div className="flex items-center gap-2 max-md:w-full max-md:justify-between">
                <p className="text-end tabular-nums text-fg">
                  {ils(shown)}
                  <span className="block text-caption text-fg-tertiary">
                    {t('credits.basis')}
                    {view === 'waiting' && c.leftAgorot < c.valueAgorot ? ` · ${t('credits.of', { amount: ils(c.valueAgorot) })}` : null}
                  </span>
                </p>
                {view === 'waiting' ? (
                  <span className="flex items-center">
                    <Button
                      size="sm"
                      variant="ghost"
                      className="max-md:min-h-11"
                      disabled={busy}
                      aria-label={`${t('credits.settle')} · ${supplier} ${c.number ?? ''}`}
                      onClick={() => void run(async () => ({ text: t('credits.settled'), settlementId: (await settle.mutateAsync({ creditNoteId: c.creditNoteId })).settlementId }))}
                      data-testid="credit-settle"
                    >
                      {t('credits.settle')}
                    </Button>
                    {c.documentId && c.leftAgorot === c.valueAgorot ? (
                      <RowMenu
                        label={t('credits.menu', { name: `${supplier} ${c.number ?? ''}` })}
                        items={[
                          {
                            key: 'undo-document',
                            label: t('credits.undoDocument'),
                            onSelect: () => void run(async () => (await undoDocument.mutateAsync({ invoiceId: c.documentId! }), { text: t('credits.documentUndone') })),
                          },
                        ]}
                      />
                    ) : null}
                  </span>
                ) : c.settlementId ? (
                  <Button size="sm" variant="ghost" className="max-md:min-h-11" disabled={busy} onClick={() => void putBack(c.settlementId!)}>
                    {t('credits.undo')}
                  </Button>
                ) : null}
              </div>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
