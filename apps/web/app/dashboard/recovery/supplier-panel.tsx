'use client';

import { useMemo } from 'react';
import Link from 'next/link';
import { X } from 'lucide-react';
import { trpc } from '@/lib/trpc/client';
import { Button, IconButton, Skeleton, StatusChip } from '@/lib/components';
import { Peek } from '@/lib/components/desk/Peek';
import { formatDate, formatDateTime, formatNumber } from '@/lib/i18n/format';
import { useLocale, useT } from '@/lib/i18n/client';
import { recovery } from '@/lib/i18n/messages/recovery';
import { useMediaMatch } from '@/lib/prefs';
import { LetterActions } from '../leaks/claims/letter-actions';
import { LetterDocument } from '../leaks/claims/letter-document';
import type { LetterView } from '../leaks/claims/letter-view';
import { useCountdownText } from './claim-cells';
import { CreditForm } from './credit-form';
import { LetterNotices } from './letter-send';
import { countdownOf, isAwaitingChaseWeb, type RecoveryStatus } from './logic';
import { SupplierReminder } from './reminder-drafts';
import { CREDITABLE, type Claim, type ClaimsApi, type Suggestion } from './use-claims';

const SCOPE = 'credit-letter';

export interface PanelProps {
  supplierId: string;
  name: string;
  claims: Claim[];
  letter: LetterView | null;
  api: ClaimsApi;
  nowIso: string;
  sender: { restaurant: string; signer: string };
  promptLetterhead: boolean;
  /** The credit form is open for this supplier (with the invoice line it starts from, if any). */
  credit: { line: Suggestion | null } | null;
  onCredit: (open: boolean) => void;
  onSaved: () => void;
  onMarked: () => void;
  onClose: () => void;
}

/**
 * One supplier beside the table, the way the invoice screen shows the scan (DS3-09): the letter to
 * send, or what happened since it went out (the date, the supplier's answer, a reminder draft), and
 * the credit invoice when it arrives. Under 1280 px it covers the list instead.
 */
export function SupplierPanel(props: PanelProps) {
  const wide = useMediaMatch('(min-width: 1280px)', true);
  const t = useT(recovery);
  const title = (
    <span className="flex flex-wrap items-baseline gap-x-3">
      {props.name}
      <Link href={`/dashboard/recovery/sheet/${props.supplierId}`} className="touch-target inline-flex items-center text-sub font-normal text-fg-link hover:underline">
        {t('sheet.open')}
      </Link>
    </span>
  );
  if (!wide) {
    return (
      <Peek open title={title} onClose={props.onClose}>
        <div data-testid="supplier-panel" className="-mx-4 -my-4">
          {/* Over the list the notices above it are covered, so they stand here too. */}
          <LetterNotices className="px-4 pt-4" />
          <Body {...props} />
        </div>
      </Peek>
    );
  }
  return (
    <aside
      aria-label={t('desk.panel', { supplier: props.name })}
      data-testid="supplier-panel"
      className="[--panel-head:2.75rem] sticky top-[calc(var(--rm-header-h,0px)+0.75rem)] flex max-h-[calc(100dvh-var(--rm-header-h,0px)-1.5rem)] flex-col overflow-y-auto rounded-card border border-line-rule bg-surface shadow-e1 print:border-0 print:shadow-none"
    >
      <header className="sticky top-0 z-10 flex min-h-11 items-center gap-2 border-b border-line-rule bg-surface ps-6 pe-2 print:hidden">
        <h2 className="min-w-0 flex-1 text-row-title text-fg">{title}</h2>
        <IconButton size="sm" label={t('desk.close')} icon={<X className="h-4 w-4" aria-hidden="true" />} onClick={props.onClose} />
      </header>
      <Body {...props} />
    </aside>
  );
}

function Body({ supplierId, name, claims, letter, api, nowIso, sender, promptLetterhead, credit, onCredit, onSaved, onMarked }: PanelProps) {
  const t = useT(recovery);
  const owed = claims.filter((c) => (CREDITABLE.includes(c.status) && c.outstandingAgorot > 0) || c.awaitingDocumentAgorot > 0);
  const sent = claims.filter((c) => c.letterSentAt && ['letter_sent', 'acknowledged', 'disputed'].includes(c.status));
  const record = trpc.recovery.recordCreditNote.useMutation({
    onSuccess: (res) => {
      api.setMessage({
        tone: 'ok',
        text: res.unallocatedAgorot > 0 ? t('creditForm.remainder', { amount: api.ils(res.unallocatedAgorot) }) : t('actions.saved'),
      });
      onSaved();
    },
    onError: () => api.setMessage({ tone: 'error', text: t('actions.failed') }),
  });

  return (
    <>
      <div id={`credit-${supplierId}`} className="print:hidden">
        {credit && owed.length > 0 ? (
          <div className="border-b border-line-rule px-6 py-5">
            <CreditForm
              key={credit.line?.invoiceLineId ?? 'manual'}
              supplier={name}
              supplierId={supplierId}
              claims={owed}
              line={credit.line}
              busy={record.isPending}
              onCancel={() => onCredit(false)}
              onSubmit={(v) =>
                record.mutate(
                  v.invoiceLineId
                    ? { claimIds: v.claimIds, invoiceLineId: v.invoiceLineId, idempotencyKey: v.idempotencyKey }
                    : {
                        claimIds: v.claimIds,
                        supplierId,
                        number: v.number,
                        printedAgorot: v.printedAgorot,
                        vat: v.vat,
                        issuedOn: v.issuedOn,
                        note: v.note,
                        idempotencyKey: v.idempotencyKey,
                      },
                )
              }
            />
            {record.isError ? (
              <p role="alert" className="mt-2 text-sub text-danger">
                {t('actions.failed')}
              </p>
            ) : null}
          </div>
        ) : null}
      </div>

      {sent.length > 0 ? <Waiting supplierId={supplierId} name={name} claims={sent} nowIso={nowIso} sender={sender} /> : null}

      {letter && !credit ? (
        <LetterDocument
          letter={letter}
          scope={SCOPE}
          promptLetterhead={promptLetterhead}
          actionsInView
          className="rounded-none border-0 shadow-none"
          actions={<LetterActions key={letter.key} letter={letter} scope={SCOPE} filled onMarked={onMarked} />}
        />
      ) : null}

      {!credit && owed.length > 0 ? (
        <div className="border-t border-line-rule px-6 py-3 print:hidden">
          <Button size="sm" variant={letter ? 'ghost' : 'primary'} className={letter ? '-ms-3' : undefined} onClick={() => onCredit(true)}>
            {t('actions.credit')}
          </Button>
        </div>
      ) : null}

      {/* Nothing waits for this supplier any more: the bell still leads to what was answered. */}
      {sent.length === 0 && !letter ? <Answers supplierId={supplierId} past className="px-6 py-5 print:hidden" /> : null}
    </>
  );
}

/** After the letter went out: when, until when an answer is due, what came back, and the next reminder. */
function Waiting({
  supplierId,
  name,
  claims,
  nowIso,
  sender,
}: {
  supplierId: string;
  name: string;
  claims: Claim[];
  nowIso: string;
  sender: { restaurant: string; signer: string };
}) {
  const t = useT(recovery);
  const locale = useLocale();
  const text = useCountdownText();
  const byDay = useMemo(() => {
    const days = new Map<string, Claim[]>();
    for (const c of claims) {
      const day = formatDate(c.letterSentAt!, locale);
      days.set(day, [...(days.get(day) ?? []), c]);
    }
    return [...days.entries()];
  }, [claims, locale]);
  const overdue = claims.some((c) => isAwaitingChaseWeb(c, nowIso));
  return (
    <div className="space-y-4 px-6 py-5 print:hidden">
      <ul className="space-y-1" data-testid="panel-sent">
        {byDay.map(([day, of]) => {
          const open = of.find((c) => c.status === 'letter_sent');
          const cd = open ? countdownOf({ status: open.status as RecoveryStatus, letterSentAt: open.letterSentAt, claimedAt: open.claimedAt }, nowIso) : null;
          return (
            <li key={day} className="flex flex-wrap items-baseline gap-x-2 text-body-sm text-fg">
              {t('desk.sentOn', { date: day })}
              <span className="text-sub text-fg-tertiary">{t('desk.lines', { count: formatNumber(of.length, locale) })}</span>
              {cd ? <span className={cd.tone === 'neutral' ? 'text-sub text-fg-tertiary' : 'text-sub font-medium text-warn'}>{text(cd)}</span> : null}
            </li>
          );
        })}
      </ul>
      <Answers supplierId={supplierId} />
      {overdue ? (
        <section aria-label={t('reminder.title')}>
          <ul>
            <SupplierReminder supplierId={supplierId} name={name} sender={sender} />
          </ul>
        </section>
      ) : null}
    </div>
  );
}

/** What the supplier wrote on the letter's link page. `past`: no answer is waited for, so only an answer that came is said. */
function Answers({ supplierId, past = false, className }: { supplierId: string; past?: boolean; className?: string }) {
  const t = useT(recovery);
  const locale = useLocale();
  const q = trpc.recovery.supplierAnswers.useQuery({ supplierId }, { staleTime: 60_000 });
  if (past && (q.isPending || q.data?.length === 0)) return null;
  return (
    <section aria-labelledby="supplier-answer-title" data-testid="supplier-answer" className={className}>
      <h3 id="supplier-answer-title" className="text-sub font-medium text-fg-secondary">
        {t('desk.answerTitle')}
      </h3>
      {q.isError ? (
        <p role="alert" className="mt-1 text-body-sm text-danger">
          {t('desk.answerFailed')}{' '}
          <button type="button" className="touch-target font-medium underline" onClick={() => void q.refetch()}>
            {t('actions.retry')}
          </button>
        </p>
      ) : !q.data ? (
        <div className="mt-1" role="status" aria-label={t('peek.loading')}>
          <Skeleton className="h-5 w-40" />
        </div>
      ) : q.data.length === 0 ? (
        <p className="mt-1 text-body-sm text-fg-secondary">{t('desk.answerNone')}</p>
      ) : (
        <ol className="mt-1 divide-y divide-line-rule">
          {q.data.map((a) => (
            <li key={a.answeredAt} className="space-y-1 py-2">
              <p className="text-sub text-fg-tertiary">
                <bdi>{formatDateTime(a.answeredAt, locale)}</bdi>
                {a.creditNoteNumber ? <> · {t('desk.creditNoteNo', { number: a.creditNoteNumber })}</> : null}
              </p>
              <ul className="space-y-1">
                {a.lines.map((l) => (
                  <li key={l.claimId} className="flex flex-wrap items-center gap-2 text-body-sm text-fg">
                    <StatusChip tone={l.answer === 'agree' ? 'info' : 'warn'} label={t(`desk.answer.${l.answer}`)} />
                    <bdi dir="ltr">{l.invoiceNumber ?? '—'}</bdi>
                    {l.note ? <span className="text-fg-secondary">{l.note}</span> : null}
                  </li>
                ))}
              </ul>
              {a.note ? <p className="text-body-sm text-fg">{a.note}</p> : null}
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}
