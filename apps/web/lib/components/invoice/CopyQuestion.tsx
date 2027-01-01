'use client';

import { Fragment, useId, useRef } from 'react';
import Link from 'next/link';
import type { CopyQuestion as Question } from '@restomatch/api';
import { useLocale, useT } from '@/lib/i18n/client';
import { formatDay } from '@/lib/i18n/format';
import { ingest } from '@/lib/i18n/messages/ingest';
import { originalProps } from '@/lib/i18n/original';
import { localizeServerError } from '@/lib/serverErrors';
import { trpc } from '@/lib/trpc/client';
import { Button, LinkButton } from '../Button';
import { cn } from '../cn';
import { moneyText } from '../money/format';
import { useToast } from '../Toast';

const SOURCES = ['whatsapp', 'email', 'photo', 'manual'] as const;
type Verdict = 'same' | 'separate' | 'reopen';

/**
 * AU-10 · "is this the same invoice?": two papers of one supplier, near in amount and in day. It
 * waits for a person before the match. Neutral: a question, not a problem. Finance roles only: the
 * server gives nobody else the question, and refuses the press.
 *
 * `number`: the printed number is already on file for the supplier. Two invoices cannot share one, so
 * "a separate invoice" is not offered: the way out is to correct the number (owner and management).
 */
export function CopyQuestion({
  question: q,
  link = true,
  canFixNumber = false,
  onFixNumber,
  onAnswered,
  className,
}: {
  question: Question;
  /** Offer the way to this invoice too (the inbox); on its own page it is already open. */
  link?: boolean;
  /** May correct the number: from the inbox, a way to the invoice opened for correction. */
  canFixNumber?: boolean;
  /** On the invoice's own page: open its details for correction. */
  onFixNumber?: () => void;
  onAnswered: () => void | Promise<unknown>;
  className?: string;
}) {
  const t = useT(ingest);
  const locale = useLocale();
  const toast = useToast();
  const id = useId();
  const answer = trpc.ingest.resolvePossibleDuplicate.useMutation();
  /** One key per press that got no answer: a retry replays it. */
  const keys = useRef(new Map<Verdict, string>());

  async function press(verdict: Verdict) {
    const key = keys.current.get(verdict) ?? crypto.randomUUID();
    keys.current.set(verdict, key);
    try {
      await answer.mutateAsync({ invoiceId: q.invoiceId, verdict, clientMutationId: key });
      keys.current.clear();
      if (verdict === 'same') toast.success(t('copy.markedSame'), { action: { label: t('copy.undo'), onClick: () => void press('reopen') } });
      else toast.success(t(verdict === 'separate' ? 'copy.markedSeparate' : 'copy.reopened'));
      await onAnswered();
    } catch (err) {
      toast.error(localizeServerError(err, locale));
      if ((err as { data?: { code?: string } } | null)?.data?.code === 'CONFLICT') {
        keys.current.clear();
        await onAnswered();
      }
    }
  }

  const facts = (p: Omit<NonNullable<Question['other']>, 'invoiceId'>) => {
    const source = SOURCES.find((s) => s === p.source) ?? 'other';
    return [
      t(`copy.source.${source}`),
      p.invoiceNumber ? (
        <span key="number" className="whitespace-nowrap">
          {t('copy.fact.number')}{' '}
          <bdi dir="ltr" className="num">
            {p.invoiceNumber}
          </bdi>
        </span>
      ) : null,
      p.invoiceDate ? t('copy.fact.printed', { date: formatDay(p.invoiceDate, locale) }) : null,
      t('copy.fact.arrived', { date: formatDay(p.arrivedAt, locale) }),
      p.totalInclVatAgorot === null ? null : t('copy.fact.amount', { amount: moneyText(p.totalInclVatAgorot / 100, 'line', locale) }),
    ]
      .filter((f) => f !== null)
      .map((f, i) => (
        <Fragment key={i}>
          {i > 0 ? ', ' : null}
          {f}
        </Fragment>
      ));
  };
  const byNumber = q.state === 'number';
  const sums = [q.totalInclVatAgorot, q.other?.totalInclVatAgorot ?? null];
  const differs = byNumber && sums[0] !== null && sums[1] !== null && sums[0] !== sums[1];
  const open = 'inline-flex min-h-11 items-center text-sm font-semibold text-primary underline-offset-4 hover:underline';
  return (
    <div
      role="group"
      aria-labelledby={`${id}-title`}
      data-testid="copy-question"
      data-state={q.state}
      className={cn('flex flex-wrap items-center justify-between gap-x-4 gap-y-2 rounded-control bg-surface-2 px-3 py-2.5', className)}
    >
      <div className="min-w-0 flex-1 basis-64">
        <p id={`${id}-title`} className="text-sm font-semibold text-ink">
          {q.supplierName && link ? (
            <>
              <span {...originalProps(q.supplierName)}>{q.supplierName}</span>
              {' · '}
            </>
          ) : null}
          {t(q.state === 'copy' ? 'copy.isCopy' : byNumber ? 'copy.number' : 'copy.title')}
        </p>
        <p className="text-sub text-muted">
          {t('copy.this')} {facts(q)}
        </p>
        <p className="text-sub text-muted">{q.other ? (
            <>
              {t('copy.other')} {facts(q.other)}
            </>
          ) : (
            t('copy.otherGone')
          )}
        </p>
        {differs ? <p className="text-sub font-medium text-ink">{t('copy.numberDiffers')}</p> : null}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        {link ? (
          <Link href={`/dashboard/invoices/${q.invoiceId}?from=inbox`} className={open}>
            {t('copy.openThis')}
          </Link>
        ) : null}
        {q.other ? (
          <Link href={`/dashboard/invoices/${q.other.invoiceId}`} className={open}>
            {t('copy.openOther')}
          </Link>
        ) : null}
        {q.state === 'copy' ? (
          <Button size="sm" variant="secondary" className="min-h-11" disabled={answer.isPending} onClick={() => void press('reopen')}>
            {t('copy.undoMark')}
          </Button>
        ) : (
          <>
            {q.other ? (
              <Button size="sm" variant="secondary" className="min-h-11" disabled={answer.isPending} onClick={() => void press('same')}>
                {t('copy.same')}
              </Button>
            ) : null}
            {!byNumber ? (
              <Button size="sm" variant="secondary" className="min-h-11" disabled={answer.isPending} onClick={() => void press('separate')}>
                {t('copy.separate')}
              </Button>
            ) : onFixNumber ? (
              <Button size="sm" variant="secondary" className="min-h-11" disabled={answer.isPending} onClick={onFixNumber}>
                {t('copy.fixNumber')}
              </Button>
            ) : canFixNumber ? (
              <LinkButton href={`/dashboard/invoices/${q.invoiceId}?from=inbox&edit=1`} size="sm" variant="secondary" className="min-h-11">
                {t('copy.fixNumber')}
              </LinkButton>
            ) : null}
          </>
        )}
      </div>
    </div>
  );
}

/** The invoice page: shows nothing unless this invoice has the question, or was ruled a copy. */
export function InvoiceCopyQuestion({
  invoiceId,
  onAnswered,
  onFixNumber,
  otherwise = null,
  className,
}: {
  invoiceId: string;
  onAnswered: () => void;
  onFixNumber?: () => void;
  /** Shown when there is nothing to ask. */
  otherwise?: React.ReactNode;
  className?: string;
}) {
  const question = trpc.ingest.copyQuestionOf.useQuery({ invoiceId });
  if (!question.data) return question.isPending ? null : otherwise;
  return (
    <CopyQuestion
      question={question.data}
      link={false}
      onFixNumber={onFixNumber}
      className={className}
      onAnswered={async () => {
        await question.refetch();
        onAnswered();
      }}
    />
  );
}
