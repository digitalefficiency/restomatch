'use client';

import Link from 'next/link';
import { trpc } from '@/lib/trpc/client';
import { formatIls } from '@/lib/money';
import { formatDateTime } from '@/lib/i18n/format';
import { useLocale, useT } from '@/lib/i18n/client';
import { recovery } from '@/lib/i18n/messages/recovery';
import { Peek } from '@/lib/components/desk/Peek';
import type { RecoveryStatus } from './logic';

const ROLES = ['owner', 'manager', 'bookkeeper', 'receiver', 'chef'] as const;

/**
 * The claim dossier (chain-05): its ₪, the invoice link and the full history —
 * who moved it (name + role in this restaurant), when (dd.MM.yyyy HH:mm,
 * Asia/Jerusalem) and why. Reads `recovery.history` only when opened.
 */
export function ClaimPeek({
  claim,
  onClose,
}: {
  claim: {
    id: string;
    invoiceId: string | null;
    invoiceNumber: string | null;
    supplierLabel: string;
    itemLabel: string;
    amountAgorot: number;
    outstandingAgorot: number;
  } | null;
  onClose: () => void;
}) {
  const t = useT(recovery);
  const locale = useLocale();
  const history = trpc.recovery.history.useQuery({ claimId: claim?.id ?? '' }, { enabled: claim != null });
  const ils = (agorot: number) => formatIls(agorot / 100, { locale, maximumFractionDigits: 2 });
  const when = (v: string | Date) => formatDateTime(v, locale);
  const roleOf = (r: string | null) => ((ROLES as readonly string[]).includes(r ?? '') ? t(`peek.role.${r as (typeof ROLES)[number]}`) : '');
  /** The server's own notes are codes; what a person wrote is shown as it is. */
  const noteText = (note: string) => {
    if (note === 'letter taken back') return t('peek.note.back');
    const channel = /^(?:letter|reminder) sent \((whatsapp|email|print)\)$/.exec(note)?.[1];
    return channel ? t(`peek.note.${channel as 'whatsapp' | 'email' | 'print'}`) : note;
  };
  return (
    <Peek open={claim != null} title={claim ? `${claim.supplierLabel} · ${claim.itemLabel}` : ''} onClose={onClose}>
      {claim ? (
        <div className="space-y-4 text-body-sm" data-testid="claim-peek">
          <dl className="grid grid-cols-2 gap-2">
            <div>
              <dt className="text-caption text-fg-tertiary">{t('peek.claimed')}</dt>
              <dd className="text-right font-semibold tabular-nums text-fg">{ils(claim.amountAgorot)}</dd>
            </div>
            <div>
              <dt className="text-caption text-fg-tertiary">{t('peek.owed')}</dt>
              <dd className="text-right font-semibold tabular-nums text-fg">{ils(claim.outstandingAgorot)}</dd>
            </div>
          </dl>
          {claim.invoiceId ? (
            <Link href={`/dashboard/invoices/${claim.invoiceId}`} className="inline-flex min-h-11 items-center font-semibold text-fg-link hover:underline">
              {t('peek.invoice', { number: claim.invoiceNumber ?? '—' })}
            </Link>
          ) : null}
          <section aria-labelledby="claim-peek-history">
            <h3 id="claim-peek-history" className="mb-2 text-sub font-medium text-fg-secondary">
              {t('peek.history')}
            </h3>
            {history.isError ? (
              <p role="alert" className="text-danger">
                {t('actions.failed')}{' '}
                <button type="button" className="font-semibold underline" onClick={() => void history.refetch()}>
                  {t('peek.retry')}
                </button>
              </p>
            ) : !history.data ? (
              <p className="text-fg-secondary">{t('peek.loading')}</p>
            ) : (
              <ol className="space-y-3" data-testid="claim-history">
                {history.data.map((e) => (
                  <li key={e.id}>
                    <p className="text-fg">
                      <span className="font-semibold">{e.note?.startsWith('reminder sent') ? t('peek.reminded') : t(`status.${e.toStatus as RecoveryStatus}`)}</span>
                      {e.amountAgorot != null ? <span className="tabular-nums"> · {ils(e.amountAgorot)}</span> : null}
                    </p>
                    <p className="text-sub text-fg-secondary">
                      <bdi>{when(e.createdAt)}</bdi> ·{' '}
                      {e.actorName ? (
                        <>
                          {e.actorName}
                          {e.actorRole ? ` (${roleOf(e.actorRole)})` : ''}
                        </>
                      ) : (
                        t('peek.system')
                      )}
                    </p>
                    {e.note ? <p className="text-sub text-fg-secondary">{noteText(e.note)}</p> : null}
                  </li>
                ))}
              </ol>
            )}
          </section>
        </div>
      ) : null}
    </Peek>
  );
}
