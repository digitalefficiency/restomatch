'use client';

import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { Button, Input, Select, useToast } from '@/lib/components';
import { useLocale, useT } from '@/lib/i18n/client';
import { payRun as payRunNs } from '@/lib/i18n/messages/payRun';
import { formatIls } from '@/lib/money';
import { localizeServerError } from '@/lib/serverErrors';
import { trpc } from '@/lib/trpc/client';
import type { AppRouter, PayRunPaymentMethod } from '@restomatch/api';
import type { inferRouterOutputs } from '@trpc/server';
import { displayName } from '../vocab';
import { ComesOff, showPaidNotes } from './comes-off';
import type { LeftOut } from './chosen';

/** One invoice to mark, as the screen showed it: the server refuses it when it is no longer so. */
export interface MarkItem {
  invoiceId: string;
  invoiceNumber: string | null;
  invoiceStatus: string;
  /** Total incl. VAT in integer agorot. */
  agorot: number;
  /** An open credit request on it, which the payment does not close. */
  creditOpen: boolean;
}

// Mirrors PAY_RUN_PAYMENT_METHODS (= H-03 0072 / G-05 PAYMENT_METHODS); `satisfies` breaks the build on drift.
const METHODS = ['bank_transfer', 'check', 'cash', 'card', 'offset', 'other'] as const satisfies readonly PayRunPaymentMethod[];
type Method = (typeof METHODS)[number];

type Plan = inferRouterOutputs<AppRouter>['payRun']['deductions'];
type Dialog = { kind: 'mark'; items: MarkItem[]; left: LeftOut; leaveOut: readonly string[]; key: string } | { kind: 'undo'; ids: string[] };
type ServerError = { data?: { code?: string; appCode?: string; appParams?: Record<string, string | number> } | null; message?: string };
const appCodeOf = (e: unknown) => (e as ServerError).data?.appCode;

/** The Israeli day now, 'YYYY-MM-DD'. */
export const israelToday = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jerusalem' }).format(new Date());

/**
 * "סימון כשולם" and its undo, for the pay run (several invoices) and the invoice screen (one): the
 * dialog, the message with an undo that asks for nothing, and the undo with a reason for later. The
 * server decides everything; this only shows what it says.
 */
export function useMarkPaid(onChanged: (marked: boolean) => void): {
  /** `left`: what was chosen with them and stays as it is. `leaveOut`: what a screen before already took out of this payment. */
  openMark: (items: MarkItem[], left?: LeftOut, leaveOut?: readonly string[]) => void;
  openUndo: (ids: string[]) => void;
  dialogs: ReactNode;
} {
  const t = useT(payRunNs);
  const locale = useLocale();
  const toast = useToast();
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const utils = trpc.useUtils();
  const markPaid = trpc.payRun.markPaid.useMutation();
  const unmarkPaid = trpc.payRun.unmarkPaid.useMutation();
  const close = useCallback(() => setDialog(null), []);

  const errText = (e: unknown) => {
    const { data, message } = e as ServerError;
    const changed = data?.appCode === 'payment.changed' ? data.appParams?.invoiceNumber : undefined;
    if (changed) return t('batch.payChanged', { number: String(changed) });
    if (data?.appCode) return localizeServerError(e as never, locale);
    // AU-14 refuses with its own message: a warning that showed up after the dialog was read.
    if (data?.code === 'PRECONDITION_FAILED' && message?.startsWith('preflight_')) return t('batch.checkAgain');
    if (data?.code === 'NOT_IMPLEMENTED') return t('batch.notYet');
    return localizeServerError(e as never, locale);
  };

  const undo = async (ids: string[], by: { undoOf: string } | { reason: string }) => {
    try {
      await unmarkPaid.mutateAsync({ items: ids.map((invoiceId) => ({ invoiceId, expectedStatus: 'paid' as const })), ...by, clientMutationId: crypto.randomUUID() });
      close();
      showPaidNotes([]);
      void utils.payRun.deductions.invalidate();
      toast.success(t('batch.undone'));
      onChanged(false);
    } catch (e) {
      // The moment after the press has passed: the same undo, with a reason.
      if (appCodeOf(e) === 'payment.reasonRequired') setDialog({ kind: 'undo', ids });
      else toast.error(errText(e));
    }
  };

  const mark = async (d: Extract<Dialog, { kind: 'mark' }>, form: MarkForm) => {
    const payOf = new Map(form.plan.flatMap((s) => s.invoices.map((i) => [i.invoiceId, i.payAgorot] as const)));
    try {
      const done = await markPaid.mutateAsync({
        items: d.items.map((r) => ({ invoiceId: r.invoiceId, expectedStatus: r.invoiceStatus as never, expectedTotalAgorot: r.agorot, expectedPayAgorot: payOf.get(r.invoiceId) ?? r.agorot })),
        paidOn: form.paidOn,
        method: form.method,
        reference: form.reference || undefined,
        acknowledgedFlags: form.acknowledgedFlags,
        leaveOut: form.leaveOut,
        seen: form.plan.flatMap((s) => s.deductions.map((x) => ({ key: x.claimId ? `gap:${x.claimId}` : `credit:${x.creditNoteId}`, invoiceId: x.invoiceId, amountAgorot: x.amountAgorot }))),
        clientMutationId: d.key,
      });
      close();
      showPaidNotes(
        form.plan.flatMap((s) => (s.supplierId ? [{ supplierId: s.supplierId, name: displayName(locale, s.supplierName, s.supplierNameEn) || '—', invoiceIds: s.invoices.map((i) => i.invoiceId), paidOn: form.paidOn }] : [])),
      );
      void utils.payRun.deductions.invalidate();
      toast.success(t('batch.done', { count: done.invoiceIds.length, amount: formatIls(done.payAgorot / 100, { locale, maximumFractionDigits: 2 }) }), {
        action: { label: t('batch.undo'), onClick: () => void undo(done.invoiceIds, { undoOf: done.markId }) },
      });
      onChanged(true);
    } catch (e) {
      // Something else comes off now: the open dialog reads it again.
      void utils.payRun.deductions.invalidate();
      toast.error(errText(e));
    }
  };

  return {
    openMark: useCallback((items, left = { owner: 0, noAmount: 0 }, leaveOut = []) => setDialog({ kind: 'mark', items, left, leaveOut, key: crypto.randomUUID() }), []),
    openUndo: useCallback((ids) => setDialog({ kind: 'undo', ids }), []),
    dialogs:
      dialog?.kind === 'mark' ? (
        <MarkPaidDialog items={dialog.items} left={dialog.left} initialLeaveOut={dialog.leaveOut} busy={markPaid.isPending} onCancel={close} onConfirm={(f) => void mark(dialog, f)} />
      ) : dialog ? (
        <UndoDialog busy={unmarkPaid.isPending} onCancel={close} onConfirm={(reason) => void undo(dialog.ids, { reason })} />
      ) : null,
  };
}

function useModal(onCancel: () => void) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = ref.current;
    if (d && !d.open) d.showModal();
    d?.addEventListener('close', onCancel);
    return () => d?.removeEventListener('close', onCancel);
  }, [onCancel]);
  return ref;
}
const DIALOG = '!m-auto max-h-[calc(100dvh-2rem)] w-[min(32rem,calc(100vw-2rem))] overflow-y-auto rounded-card border border-line bg-surface p-5 text-start text-ink';

interface MarkForm {
  leaveOut: string[];
  plan: Plan;
  paidOn: string;
  method: Method;
  reference: string;
  acknowledgedFlags: Array<{ invoiceId: string; kinds: Array<'possible_duplicate' | 'bank_changed' | 'first_payment' | 'unusual_amount' | 'confirmed_copy'> }>;
}

function MarkPaidDialog({ items, left, initialLeaveOut, busy, onCancel, onConfirm }: { items: MarkItem[]; left: LeftOut; initialLeaveOut: readonly string[]; busy: boolean; onCancel: () => void; onConfirm: (f: MarkForm) => void }) {
  const t = useT(payRunNs);
  const locale = useLocale();
  const ref = useModal(onCancel);
  const today = israelToday();
  const [paidOn, setPaidOn] = useState(today);
  const [method, setMethod] = useState<Method>('bank_transfer');
  const [reference, setReference] = useState('');
  const [read, setRead] = useState(false);
  // AU-14: what to look at before the money leaves, asked for exactly these invoices.
  const check = trpc.payRun.preflight.useQuery({ invoiceIds: items.map((i) => i.invoiceId) }, { refetchOnWindowFocus: false });
  const flagged = check.data?.invoices ?? [];
  const stops = new Set(flagged.flatMap((i) => i.flags.filter((f) => f.severity !== 'soft').map((f) => f.kind)));
  const blocked = stops.size > 0;
  const [leaveOut, setLeaveOut] = useState<string[]>([...initialLeaveOut]);
  const comesOff = trpc.payRun.deductions.useQuery({ invoiceIds: items.map((i) => i.invoiceId), leaveOut }, { placeholderData: (prev) => prev, refetchOnWindowFocus: false, staleTime: 0, gcTime: 0 });
  const plan = comesOff.data;
  const reading = comesOff.isPending || comesOff.isPlaceholderData || comesOff.isFetching;
  const pay = plan?.reduce((n, s) => n + s.payAgorot, 0);
  // A request that is open and does not come off now stays as it is, and the dialog says so.
  const offNow = new Set(plan?.flatMap((s) => s.deductions.filter((x) => x.kind === 'gap').map((x) => x.invoiceId)));
  const creditStays = plan !== undefined && items.some((i) => i.creditOpen && !offNow.has(i.invoiceId));
  const amount = formatIls((pay ?? items.reduce((s, r) => s + r.agorot, 0)) / 100, { locale, maximumFractionDigits: 2 });
  return (
    <dialog ref={ref} className={DIALOG} data-testid="payrun-mark-dialog" aria-labelledby="mark-paid-title">
      <form
        method="dialog"
        className="space-y-3"
        onSubmit={(e) => {
          e.preventDefault();
          if (busy || reading || !plan || comesOff.isError) return;
          onConfirm({ plan, leaveOut, paidOn, method, reference: reference.trim(), acknowledgedFlags: flagged.map((i) => ({ invoiceId: i.invoiceId, kinds: i.flags.map((f) => f.kind) })) });
        }}
      >
        <h2 id="mark-paid-title" className="text-title-sm text-ink">
          {t('batch.dialogTitle', { count: items.length, amount })}
        </h2>
        {left.owner + left.noAmount > 0 ? (
          <div className="text-sub text-muted" data-testid="mark-paid-left">
            {left.owner > 0 ? <p>{t('batch.leftOwner', { count: left.owner })}</p> : null}
            {left.noAmount > 0 ? <p>{t('batch.leftNoAmount', { count: left.noAmount })}</p> : null}
          </div>
        ) : null}
        <ComesOff
          plan={plan}
          failed={comesOff.isError}
          busy={busy || reading}
          onRetry={() => void comesOff.refetch()}
          onToggle={(key) => setLeaveOut((prev) => (prev.includes(key) ? prev.filter((k) => k !== key) : [...prev, key]))}
        />
        <label className="grid gap-1.5 text-body-sm font-medium">
          {t('batch.paidOn')}
          <Input type="date" required min="2000-01-01" max={today} value={paidOn} onChange={(e) => setPaidOn(e.target.value)} />
        </label>
        <label className="grid gap-1.5 text-body-sm font-medium">
          {t('batch.method')}
          <Select value={method} onChange={(e) => setMethod(e.target.value as Method)}>
            {METHODS.map((m) => (
              <option key={m} value={m}>
                {t(`batch.methods.${m}`)}
              </option>
            ))}
          </Select>
        </label>
        <label className="grid gap-1.5 text-body-sm font-medium">
          {t('batch.reference')}
          <Input value={reference} maxLength={120} dir="auto" onChange={(e) => setReference(e.target.value)} />
        </label>
        {creditStays ? (
          <p className="text-sub text-muted" data-testid="mark-paid-credit">
            {t('batch.creditStays')}
          </p>
        ) : null}
        {flagged.length > 0 ? (
          <section aria-labelledby="mark-paid-check" data-testid="mark-paid-check" className="space-y-2 rounded-control border border-line p-3">
            <h3 id="mark-paid-check" className="text-body-sm font-medium">
              {t('batch.check')}
            </h3>
            <ul className="max-h-40 space-y-1 overflow-y-auto text-sub text-muted">
              {flagged.flatMap((i) =>
                i.flags.map((f) => (
                  <li key={`${i.invoiceId}-${f.kind}`}>
                    <bdi dir="ltr" className="num">
                      {i.invoiceNumber ?? '—'}
                    </bdi>
                    {' · '}
                    {f.text[locale]}
                  </li>
                )),
              )}
            </ul>
            {blocked ? (
              <div className="text-sub text-ink" data-testid="mark-paid-blocked">
                {stops.has('confirmed_copy') ? <p>{t('batch.blocked')}</p> : null}
                {stops.has('bank_changed') ? <p>{t('batch.blockedBank')}</p> : null}
              </div>
            ) : (
              <label className="flex items-center gap-2 text-body-sm">
                <input type="checkbox" className="h-5 w-5 accent-primary" checked={read} onChange={(e) => setRead(e.target.checked)} data-testid="mark-paid-ack" />
                {t('batch.checked')}
              </label>
            )}
          </section>
        ) : null}
        <div className="flex justify-end gap-2 pt-2">
          <Button type="button" variant="tertiary" onClick={onCancel}>
            {t('batch.cancel')}
          </Button>
          {/* Records a payment: never the filled button (SPEC §6.6). */}
          <Button type="submit" variant="secondary" loading={busy || check.isLoading || (reading && !comesOff.isError)} disabled={blocked || comesOff.isError || (flagged.length > 0 && !read)}>
            {t('batch.confirm', { count: items.length })}
          </Button>
        </div>
      </form>
    </dialog>
  );
}

/** An undo after the moment has passed: a reason is required (owner decision I7). */
export function UndoDialog({ busy, onCancel, onConfirm, title }: { busy: boolean; onCancel: () => void; onConfirm: (reason: string) => void; title?: string }) {
  const t = useT(payRunNs);
  const ref = useModal(onCancel);
  const [reason, setReason] = useState('');
  const ok = reason.trim().length >= 3;
  return (
    <dialog ref={ref} className={DIALOG} data-testid="payrun-undo-dialog" aria-labelledby="undo-paid-title">
      <form
        method="dialog"
        className="space-y-3"
        onSubmit={(e) => {
          e.preventDefault();
          if (ok && !busy) onConfirm(reason.trim());
        }}
      >
        <h2 id="undo-paid-title" className="text-title-sm text-ink">
          {title ?? t('batch.undoTitle')}
        </h2>
        <label className="grid gap-1.5 text-body-sm font-medium">
          {t('batch.reason')}
          <Input required minLength={3} maxLength={300} value={reason} onChange={(e) => setReason(e.target.value)} autoFocus />
        </label>
        <div className="flex justify-end gap-2 pt-2">
          <Button type="button" variant="tertiary" onClick={onCancel}>
            {t('batch.cancel')}
          </Button>
          <Button type="submit" variant="secondary" disabled={!ok} loading={busy}>
            {t('batch.undoConfirm')}
          </Button>
        </div>
      </form>
    </dialog>
  );
}
