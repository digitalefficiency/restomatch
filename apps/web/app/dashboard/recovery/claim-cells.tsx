'use client';

import { Money, Button, StatusChip, cn, type StatusTone } from '@/lib/components';
import { formatDate, formatNumber } from '@/lib/i18n/format';
import { useLocale, useT } from '@/lib/i18n/client';
import { recovery } from '@/lib/i18n/messages/recovery';
import { amountBasisOf } from '../approvals/desk-facts';
import { basisCaption } from './basis';
import { basisOf, countdownOf, isCappedAway, menuMoves, nextStep, type Countdown, type RecoveryStatus } from './logic';
import { RowMenu } from './row-menu';
import { CREDITABLE, type Claim, type ClaimsApi, type Move, type Status } from './use-claims';

/** What one request shows and does, the same in the desk's rows, on a phone and under "מה קרה". */

const TONE: Record<Status, StatusTone> = {
  claimed: 'neutral',
  letter_sent: 'info',
  acknowledged: 'info',
  credited: 'info',
  recovered: 'gold',
  disputed: 'warn',
  written_off: 'neutral',
};

/** Under a money cell: what the request asked, and what was credited with which document. */
export function ClaimAmount({ c, api }: { c: Claim; api: ClaimsApi }) {
  const t = useT(recovery);
  const locale = useLocale();
  const capped = isCappedAway(c);
  // Nothing owed: the request's basis (its capped share, never below what came back), "מתוך" beside it.
  const shown = c.outstandingAgorot > 0 || capped ? c.outstandingAgorot : basisOf(c);
  return (
    <>
      <span className="tabular-nums text-fg" data-testid={capped ? 'claim-capped-away' : undefined}>
        <Money agorot={shown} context="line" split />
      </span>
      <span className="block text-caption text-fg-tertiary">{basisCaption(amountBasisOf(c.discrepancyType ?? ''), locale)}</span>
      {capped ? (
        <span className="block text-caption text-fg-tertiary">{t('tracker.cappedAway', { amount: api.ils(c.amountAgorot) })}</span>
      ) : shown !== c.amountAgorot ? (
        <span className="block text-caption text-fg-tertiary">{t('tracker.ofClaimed', { amount: api.ils(c.amountAgorot) })}</span>
      ) : null}
      {c.creditedAgorot > 0 ? (
        <span className="block text-caption text-fg-secondary">
          {c.creditNoteNumber ? <bdi className="whitespace-nowrap">{c.creditNoteNumber}</bdi> : null}
          {c.creditNoteNumber ? ' · ' : ''}
          {t('tracker.creditedAmount', { amount: api.ils(c.creditedAgorot) })}
        </span>
      ) : null}
    </>
  );
}

export function useCountdownText() {
  const t = useT(recovery);
  const locale = useLocale();
  return (cd: Countdown) =>
    'daysToSend' in cd
      ? t('countdown.toSend', { days: formatNumber(cd.daysToSend, locale) })
      : cd.tone === 'danger'
        ? t('countdown.late', { days: formatNumber(cd.daysLate, locale) })
        : cd.daysLeft === 0
          ? t('countdown.today', { date: formatDate(cd.dueIso, locale) })
          : t('countdown.left', { days: formatNumber(cd.daysLeft, locale), date: formatDate(cd.dueIso, locale) });
}

export function ClaimStatus({ c, api, nowIso }: { c: Claim; api: ClaimsApi; nowIso: string }) {
  const t = useT(recovery);
  const locale = useLocale();
  const text = useCountdownText();
  const status = api.statusOf(c);
  // A request the invoice cap left at ₪0 has nothing to send (R5-4): no "waiting to be sent" line.
  // One the supplier approved did get its answer: no "no answer" line beside "approved".
  const cd =
    status === 'acknowledged' || (status === 'claimed' && isCappedAway(c))
      ? null
      : countdownOf({ status: status as RecoveryStatus, letterSentAt: c.letterSentAt, claimedAt: c.claimedAt }, nowIso);
  return (
    <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
      {/* Its line already says "waits to be sent": the same words twice would only fill the row. */}
      {cd && status === 'claimed' ? null : <StatusChip tone={TONE[status]} label={t(status !== 'recovered' || c.status !== status ? `status.${status}` : c.awaitingDocumentAgorot > 0 ? 'status.awaitingDocument' : c.cameOff ? 'status.cameOff' : 'status.recovered')} />}
      {cd ? (
        <span data-testid="countdown" data-tone={cd.tone} className={cn('text-caption', cd.tone === 'neutral' ? 'text-fg-tertiary' : 'font-medium text-warn')}>
          {text(cd)}
        </span>
      ) : null}
      {c.recoveredAt && status === 'recovered' ? <span className="text-caption text-fg-tertiary">{formatDate(c.recoveredAt, locale)}</span> : null}
    </span>
  );
}

/** One request's own step and its ⋯ menu. The supplier's row carries the usual way; this is for one line alone. */
export function ClaimActions({
  c,
  api,
  onCredit,
  onPeek,
  wide = false,
}: {
  c: Claim;
  api: ClaimsApi;
  onCredit?: (supplierId: string) => void;
  onPeek: (claimId: string) => void;
  wide?: boolean;
}) {
  const t = useT(recovery);
  const status = api.statusOf(c);
  const usual = nextStep(status as RecoveryStatus);
  // A request goes out with its supplier's letter; alone, "sent" is in the ⋯ menu.
  const step = usual?.kind === 'move' && usual.to === 'letter_sent' ? null : usual;
  const pending = api.isPending(c.id);
  const name = t('actions.rowLabel', { invoice: c.invoiceNumber ?? '—', item: api.itemOf(c) });
  const menu: Array<{ key: string; label: string; danger: boolean; onSelect: () => void }> = menuMoves(
    status as RecoveryStatus,
    pending ? [] : c.next,
  ).map((to) => ({
    key: to,
    label: t(`actions.${to as Move}`),
    danger: to === 'written_off',
    onSelect: () => api.request([c.id], to as Move),
  }));
  if (usual && !step && !pending && !isCappedAway(c)) {
    menu.unshift({ key: 'letter_sent', label: t('step.letter_sent'), danger: false, onSelect: () => api.request([c.id], 'letter_sent') });
  }
  menu.push({ key: 'history', label: t('peek.open'), danger: false, onSelect: () => onPeek(c.id) });
  if (onCredit && CREDITABLE.includes(status) && step?.kind !== 'credit' && c.outstandingAgorot > 0 && c.supplierId) {
    menu.push({ key: 'credit', label: t('actions.credit'), danger: false, onSelect: () => onCredit(c.supplierId!) });
  }
  const label = step ? (step.kind === 'credit' ? t('step.credit') : t(`step.${step.to as 'letter_sent' | 'recovered' | 'claimed'}`)) : '';
  return (
    <>
      <div className={cn('flex items-center gap-1', wide ? 'w-full' : 'justify-end')}>
        {step && !isCappedAway(c) && (step.kind !== 'credit' || onCredit) ? (
          <Button
            size="sm"
            variant={wide ? 'secondary' : 'ghost'}
            disabled={pending}
            aria-label={`${label} · ${name}`}
            onClick={() => (step.kind === 'credit' ? c.supplierId && onCredit?.(c.supplierId) : api.request([c.id], step.to as Move))}
            className={cn(wide && 'flex-1')}
          >
            {label}
          </Button>
        ) : null}
        {!pending ? <RowMenu label={t('actions.menu', { name })} items={menu} /> : null}
      </div>
      {api.rowErrors[c.id] ? (
        <p role="alert" className="mt-1 flex items-center gap-2 text-caption text-danger" data-testid="row-error">
          {t('actions.failedRow')}
          <button type="button" className="min-h-11 font-medium underline md:min-h-0" onClick={api.rowErrors[c.id]}>
            {t('actions.retry')}
          </button>
        </p>
      ) : null}
    </>
  );
}

/** What the last action did, once, above the list. */
export function DeskMessage({ api }: { api: ClaimsApi }) {
  if (!api.message) return null;
  return (
    <p
      role="status"
      className={cn(
        'mb-2 rounded-control border px-3 py-2 text-body-sm text-fg',
        api.message.tone === 'ok' ? 'border-line-rule bg-surface' : 'border-danger/40 bg-danger/10',
      )}
    >
      {api.message.text}
    </p>
  );
}
