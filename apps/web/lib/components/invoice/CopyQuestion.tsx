'use client';

import { useId, useRef } from 'react';
import Link from 'next/link';
import type { CopyQuestion as Question } from '@restomatch/api';
import { useLocale, useT } from '@/lib/i18n/client';
import { formatDay } from '@/lib/i18n/format';
import { ingest } from '@/lib/i18n/messages/ingest';
import { originalProps } from '@/lib/i18n/original';
import { localizeServerError } from '@/lib/serverErrors';
import { trpc } from '@/lib/trpc/client';
import { Button } from '../Button';
import { cn } from '../cn';
import { moneyText } from '../money/format';
import { useToast } from '../Toast';

const SOURCES = ['whatsapp', 'email', 'photo', 'manual'] as const;
type Verdict = 'same' | 'separate' | 'reopen';

/**
 * AU-10 · "is this the same invoice?": two papers of one supplier, near in amount and in day. It
 * waits for a person before the match. Neutral: a question, not a problem. Finance roles only: the
 * server gives nobody else the question, and refuses the press.
 */
export function CopyQuestion({
  question: q,
  link = true,
  onAnswered,
  className,
}: {
  question: Question;
  /** Offer the way to this invoice too (the inbox); on its own page it is already open. */
  link?: boolean;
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

  const facts = (p: { source: string; arrivedAt: string; totalInclVatAgorot: number | null }) => {
    const source = SOURCES.find((s) => s === p.source) ?? 'other';
    return t('copy.facts', {
      source: t(`copy.source.${source}`),
      date: formatDay(p.arrivedAt, locale),
      amount: p.totalInclVatAgorot === null ? '—' : moneyText(p.totalInclVatAgorot / 100, 'line', locale),
    });
  };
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
          {t(q.state === 'copy' ? 'copy.isCopy' : 'copy.title')}
        </p>
        <p className="text-sub text-muted">
          {t('copy.this')} {facts(q)}
        </p>
        <p className="text-sub text-muted">{q.other ? `${t('copy.other')} ${facts(q.other)}` : t('copy.otherGone')}</p>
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
            <Button size="sm" variant="secondary" className="min-h-11" disabled={answer.isPending} onClick={() => void press('separate')}>
              {t('copy.separate')}
            </Button>
          </>
        )}
      </div>
    </div>
  );
}

/** The invoice page: shows nothing unless this invoice has the question, or was ruled a copy. */
export function InvoiceCopyQuestion({ invoiceId, onAnswered, className }: { invoiceId: string; onAnswered: () => void; className?: string }) {
  const question = trpc.ingest.copyQuestionOf.useQuery({ invoiceId });
  if (!question.data) return null;
  return (
    <CopyQuestion
      question={question.data}
      link={false}
      className={className}
      onAnswered={async () => {
        await question.refetch();
        onAnswered();
      }}
    />
  );
}
