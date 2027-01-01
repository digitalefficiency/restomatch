'use client';

import type { inferRouterOutputs } from '@trpc/server';
import type { AppRouter } from '@restomatch/api';
import { formatDate } from '@/lib/i18n/format';
import { useLocale, useT } from '@/lib/i18n/client';
import { approvals } from '@/lib/i18n/messages/approvals';
import { bankTransfers } from '@/lib/i18n/messages/bankTransfers';
import { payRun as payRunNs } from '@/lib/i18n/messages/payRun';
import { formatIls } from '@/lib/money';
import { discrepancyLabel, displayName } from '../vocab';

export type ComesOffOption = inferRouterOutputs<AppRouter>['payRun']['deductions'][number]['options'][number];

/**
 * What comes off one supplier's payment, a row each: the kind and number, "not told yet", and the sum
 * incl. VAT. A press takes a row out of this payment or brings it back. Used wherever a payment is shown.
 */
export function ComesOffRows({ options, busy = false, onToggle }: { options: readonly ComesOffOption[]; busy?: boolean; onToggle: (key: string) => void }) {
  const t = useT(payRunNs);
  const ta = useT(approvals);
  const tb = useT(bankTransfers);
  const locale = useLocale();
  const ils = (agorot: number) => formatIls(agorot / 100, { locale, maximumFractionDigits: 2 });
  return (
    <>
      {options.map((o) => (
        <label key={o.key} className="flex min-h-11 items-center gap-2 py-1" data-testid="comes-off-row" data-kind={o.kind} data-taken={o.takenAgorot}>
          <input type="checkbox" className="h-5 w-5 shrink-0 accent-primary" checked={o.on} disabled={busy || o.inFile} onChange={() => onToggle(o.key)} />
          <span className="min-w-0 flex-1 text-ink">
            {t(`batch.off.${o.kind}`, { number: o.number ?? t('batch.off.noNumber') })}
            <span className="block text-sub text-muted">
              {o.kind === 'credit' ? formatDate(new Date(`${o.issuedOn}T12:00:00Z`), locale) : displayName(locale, o.productName, o.productNameEn) || discrepancyLabel(ta, o.type ?? '')}
              {o.told ? null : ` · ${t('batch.off.notTold')}`}
              {/* A gap comes off its own invoice only: what does not stays a request to the supplier. */}
              {o.inFile ? ` · ${tb('list.inOtherFile')}` : o.takenAgorot === 0 ? ` · ${t(o.kind === 'gap' ? 'batch.off.staysAsked' : 'batch.off.waits')}` : o.takenAgorot < o.leftAgorot ? ` · ${t(o.kind === 'gap' ? 'batch.off.restAsked' : 'batch.off.rest', { amount: ils(o.leftAgorot - o.takenAgorot) })}` : null}
            </span>
          </span>
          <span className={o.takenAgorot > 0 ? 'num text-ink' : 'num text-muted'}>
            <bdi>{o.takenAgorot > 0 ? ils(-o.takenAgorot) : ils(o.leftAgorot)}</bdi>
          </span>
        </label>
      ))}
    </>
  );
}
