'use client';

import { useEffect, useMemo, useState } from 'react';
import { useRouter } from 'next/navigation';
import type { inferRouterOutputs } from '@trpc/server';
import type { AppRouter } from '@restomatch/api';
import { trpc } from '@/lib/trpc/client';
import { formatIls } from '@/lib/money';
import { formatNumber } from '@/lib/i18n/format';
import { useLocale, useT } from '@/lib/i18n/client';
import { recovery } from '@/lib/i18n/messages/recovery';
import { approvals } from '@/lib/i18n/messages/approvals';
import { ConfirmDialog, cn } from '@/lib/components';
import { discrepancyLabel, displayName } from '../approvals/vocab';
import { useDeferredCommit, type DeferredCommit } from './deferred';
import { CONFIRMED_MOVES, confirmAgorot } from './logic';

export type Out = inferRouterOutputs<AppRouter>['recovery'];
export type Claim = Out['list'][number];
export type Suggestion = Out['creditLineSuggestions'][number];
export type Status = Claim['status'];
export type Move = Exclude<Status, 'credited'>;

export const CREDITABLE: readonly Status[] = ['claimed', 'letter_sent', 'acknowledged', 'credited', 'disputed'];
const WRITE_OFF_REASONS = ['refused', 'trivial', 'ourMistake', 'other'] as const;
const RECOVERED_REASONS = ['offset', 'refund', 'other'] as const;

/**
 * The credit requests of a screen and every way to move them. No money state ever changes on a
 * select's `change`: a reversible move shows at once and is written after 10 s unless undone; ending
 * a request (write-off, money back) goes through a confirm that names the ₪ and the supplier, with
 * the reason sent as the transition note. Several requests move in ONE call.
 */
export function useClaims(
  serverClaims: Claim[],
  /** The letter pressed a moment ago, before the server's rows say so. */
  pressed: (c: Claim) => 'letter_sent' | 'claimed' | null = () => null,
) {
  const t = useT(recovery);
  const ta = useT(approvals);
  const locale = useLocale();
  const router = useRouter();
  // Rows are local state: a move updates its row in place (optimistic, then the server's answer),
  // and a failed row shows its own error with "נסו שוב", with no page reload (chain-26).
  const [claims, setClaims] = useState(serverClaims);
  useEffect(() => setClaims(serverClaims), [serverClaims]);
  const [rowErrors, setRowErrors] = useState<Record<string, () => void>>({});
  const [message, setMessage] = useState<{ tone: 'ok' | 'error'; text: string } | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [confirm, setConfirm] = useState<{ ids: string[]; to: 'written_off' | 'recovered' } | null>(null);
  const [reason, setReason] = useState<string>('');
  const [reasonMissing, setReasonMissing] = useState(false);

  const ils = (agorot: number) => formatIls(agorot / 100, { locale, maximumFractionDigits: 2 });
  const supplierOf = (c: { supplierName: string | null; supplierNameEn: string | null }) =>
    displayName(locale, c.supplierName, c.supplierNameEn) || '—';
  const itemOf = (c: Claim) =>
    displayName(locale, c.productName, c.productNameEn) ||
    displayName(locale, c.lineDescription, c.lineDescriptionEn) ||
    discrepancyLabel(ta, c.discrepancyType);

  const transition = trpc.recovery.transition.useMutation();
  const queue = useDeferredCommit({
    onCommitted: () => router.refresh(),
    onFailed: () => {
      setMessage({ tone: 'error', text: t('actions.failed') });
      router.refresh();
    },
  });
  /** The server's answer on the rows at once; the refresh that follows reads everything again. */
  const landed = (moved: ReadonlyArray<{ id: string; status: Status }>) => {
    const next = new Map(moved.map((m) => [m.id, m.status]));
    const now = new Date().toISOString();
    setClaims((rows) =>
      rows.map((c) => {
        const status = next.get(c.id);
        if (!status) return c;
        return status === 'letter_sent' && c.status !== status ? { ...c, status, letterSentAt: now, daysOverdue: 0 } : { ...c, status };
      }),
    );
  };
  /** The queue as the letter beside the table uses it: its requests stay "sent" until the refresh lands. */
  const deferred: DeferredCommit = {
    ...queue,
    schedule: (p) =>
      queue.schedule({
        ...p,
        run: async () => {
          await p.run();
          landed(p.keys.map((id) => ({ id, status: p.to as Status })));
        },
      }),
  };

  /** The status a row shows: a pending (undoable) move wins. */
  const statusOf = (c: Claim): Status => (queue.pendingTo(c.id) as Status | null) ?? pressed(c) ?? c.status;
  const byId = useMemo(() => new Map(claims.map((c) => [c.id, c])), [claims]);
  /** A row whose move is still in its undo window is not selectable (it acts on a status not yet written). */
  const isPending = (id: string) => queue.pendingTo(id) != null;
  const sumOf = (ids: string[]) => ids.reduce((s, id) => s + (byId.get(id)?.outstandingAgorot ?? 0), 0);
  /** The ₪ a closing confirm names: money back for "recovered", the remainder for a write-off. */
  const confirmSum = (ids: string[], to: 'written_off' | 'recovered') =>
    confirmAgorot(ids.map((id) => byId.get(id)).filter((c): c is Claim => c != null), to);
  const nameOfIds = (ids: string[]) => {
    const names = [...new Set(ids.map((id) => byId.get(id)).filter(Boolean).map((c) => supplierOf(c!)))];
    return names.length === 1 ? names[0]! : t('undo.suppliers', { count: formatNumber(names.length, locale) });
  };
  const itemsOf = (ids: string[]) => ids.map((claimId) => ({ claimId, expectedStatus: byId.get(claimId)!.status }));
  /** Whether the server says this move needs a reason for any of the requests (closing edges, a short "money back"). */
  const needsReason = (ids: string[], to: Move) =>
    ids.some((id) => byId.get(id)?.next.find((e) => e.to === to)?.requiresReason === true);

  /** A failed move: the row says so in place, with "נסו שוב" that repeats exactly that move. */
  const markFailed = (ids: string[], retry: () => void) =>
    setRowErrors((prev) => {
      const next = { ...prev };
      for (const id of ids)
        next[id] = () => {
          setRowErrors((p) => {
            const q = { ...p };
            for (const x of ids) delete q[x];
            return q;
          });
          retry();
        };
      return next;
    });

  /** A reversible move: optimistic now, written after 10 s unless undone. */
  function moveLater(ids: string[], to: Move) {
    if (ids.length === 0) return;
    setMessage(null);
    queue.schedule({
      keys: ids,
      to,
      label: t('undo.moved', {
        status: t(`status.${to}`),
        count: formatNumber(ids.length, locale),
        amount: ils(sumOf(ids)),
        supplier: nameOfIds(ids),
      }),
      // Guarded: each request must still be in the status this screen showed (CONFLICT otherwise).
      run: async () => landed(await transition.mutateAsync({ items: itemsOf(ids), to })),
      onFailed: () => markFailed(ids, () => moveLater(ids, to)),
    });
    setSelected(new Set());
  }

  function request(all: string[], to: Move) {
    const ids = all.filter((id) => !isPending(id));
    if (ids.length === 0) return;
    if ((CONFIRMED_MOVES as readonly string[]).includes(to)) {
      setReason('');
      setReasonMissing(false);
      setConfirm({ ids, to: to as 'written_off' | 'recovered' });
    } else moveLater(ids, to);
  }

  async function confirmNow() {
    if (!confirm) return;
    const reasons = confirm.to === 'written_off' ? WRITE_OFF_REASONS : RECOVERED_REASONS;
    const note = reason && (reasons as readonly string[]).includes(reason) ? t(`confirm.reasons.${confirm.to}.${reason}` as never) : undefined;
    if (!note && needsReason(confirm.ids, confirm.to)) {
      setReasonMissing(true);
      return;
    }
    try {
      landed(await transition.mutateAsync({ items: itemsOf(confirm.ids), to: confirm.to, note }));
      setMessage({ tone: 'ok', text: t('actions.saved') });
      setConfirm(null);
      setSelected(new Set());
      router.refresh();
    } catch {
      setMessage({ tone: 'error', text: t('actions.failed') });
    }
  }

  const confirmDialog = (
    <ConfirmDialog
      open={confirm != null}
      danger={confirm?.to === 'written_off'}
      loading={transition.isPending}
      title={
        confirm
          ? t(confirm.to === 'written_off' ? 'confirm.writeOffTitle' : 'confirm.recoveredTitle', {
              amount: ils(confirmSum(confirm.ids, confirm.to)),
              supplier: nameOfIds(confirm.ids),
            })
          : ''
      }
      body={
        confirm ? (
          <>
            <p>{t(confirm.to === 'written_off' ? 'confirm.writeOffBody' : 'confirm.recoveredBody', { count: formatNumber(confirm.ids.length, locale) })}</p>
            {confirm.to === 'recovered' && confirmSum(confirm.ids, 'written_off') > 0 ? (
              // A partial credit: closing it lets the rest go, and the dialog says how much.
              <p className="font-semibold text-fg" data-testid="confirm-let-go">
                {t('confirm.recoveredLetGo', { amount: ils(confirmSum(confirm.ids, 'written_off')) })}
              </p>
            ) : null}
            <fieldset>
              <legend className="mb-1.5 text-sub font-medium text-fg-secondary">{t('confirm.reason')}</legend>
              <div role="radiogroup" className="flex flex-wrap gap-2">
                {(confirm.to === 'written_off' ? WRITE_OFF_REASONS : RECOVERED_REASONS).map((r) => (
                  <button
                    key={r}
                    type="button"
                    role="radio"
                    aria-checked={reason === r}
                    onClick={() => {
                      setReason(r);
                      setReasonMissing(false);
                    }}
                    className={cn(
                      'min-h-11 rounded-control border px-3 text-body-sm md:min-h-9',
                      reason === r ? 'border-primary bg-primary-subtle font-medium text-primary' : 'border-line text-fg-secondary hover:text-fg',
                    )}
                  >
                    {t(`confirm.reasons.${confirm.to}.${r}` as never)}
                  </button>
                ))}
              </div>
              {reasonMissing ? (
                <p role="alert" className="mt-1.5 text-body-sm font-medium text-danger" data-testid="confirm-reason-missing">
                  {t('confirm.reasonRequired')}
                </p>
              ) : null}
            </fieldset>
          </>
        ) : null
      }
      confirmLabel={
        confirm
          ? confirm.to === 'written_off'
            ? t('confirm.writeOffCta', { amount: ils(confirmSum(confirm.ids, 'written_off')) })
            : t('confirm.recoveredCta')
          : ''
      }
      cancelLabel={t('confirm.cancel')}
      onConfirm={() => void confirmNow()}
      onClose={() => setConfirm(null)}
    />
  );

  return {
    claims,
    byId,
    message,
    setMessage,
    selected,
    setSelected,
    rowErrors,
    queue,
    deferred,
    statusOf,
    isPending,
    sumOf,
    ils,
    supplierOf,
    itemOf,
    request,
    confirmDialog,
  };
}

export type ClaimsApi = ReturnType<typeof useClaims>;
