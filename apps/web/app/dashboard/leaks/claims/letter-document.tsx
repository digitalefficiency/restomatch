'use client';

import type { ReactNode } from 'react';
import Link from 'next/link';
import { cn } from '@/lib/components';
import { useT } from '@/lib/i18n/client';
import { leaks } from '@/lib/i18n/messages/leaks';
import type { LetterView } from './letter-view';

/**
 * One supplier's credit-request letter as a sheet of paper: the letters page stacks them, the
 * credits table opens one beside itself (DS3-09). Both draw this component, and what it prints is
 * the letter and nothing else: the actions and the "complete the letterhead" link stay on screen.
 */
export function LetterDocument({
  letter,
  scope,
  promptLetterhead,
  actions,
  actionsInView = false,
  className,
}: {
  letter: LetterView;
  /** The print scope: only the letter that was asked for prints. */
  scope: string;
  /** Offer the settings link while the letterhead is empty (the roles that can fill it in). */
  promptLetterhead: boolean;
  actions: ReactNode;
  /** The actions above the letter and always in sight: beside the credits table its end is under the fold. */
  actionsInView?: boolean;
  className?: string;
}) {
  const t = useT(leaks);
  const { sender } = letter;
  return (
    <article
      data-testid="supplier-letter"
      data-print-root={scope}
      aria-labelledby={`${scope}-to`}
      className={cn(
        'flex flex-col rounded-card border border-line-rule bg-surface shadow-e1',
        // On paper every letter has its own page: one after another letter starts a new one, and a long one runs on.
        'print:[article~&]:break-before-page print:border-0 print:bg-white print:text-black print:shadow-none',
        className,
      )}
    >
      {actionsInView ? <div className="sticky top-[var(--panel-head,0px)] z-10 border-b border-line-rule bg-surface px-6 py-2 print:hidden">{actions}</div> : null}
      <div className="px-6 pb-6 pt-5 print:p-0">
        <div className="flex justify-between gap-4 text-sub text-fg-secondary print:text-black">
          <div className="min-w-0">
            <p id={`${scope}-to`} className="text-body-sm font-semibold text-fg print:text-black">
              {t('claims.to', { supplier: letter.supplier })}
            </p>
            <p className="mt-1" data-testid="letter-from">
              {t('claims.from', { restaurant: letter.restaurant })}
            </p>
            <div data-testid="letterhead">
              {sender.legalName ? <p data-testid="letterhead-legal-name">{sender.legalName}</p> : null}
              <p data-testid="letter-business-id">
                {sender.businessId ? (
                  t('claims.businessId', { id: sender.businessId })
                ) : (
                  <span className="text-warn print:text-black">{t('claims.businessIdMissing')}</span>
                )}
              </p>
              {sender.address ? <p data-testid="letterhead-address">{sender.address}</p> : null}
              {sender.phone || sender.email ? (
                <p data-testid="letterhead-contact">
                  {sender.phone ? (
                    <>
                      {t('claims.letterhead.phone')} <bdi dir="ltr">{sender.phone}</bdi>
                    </>
                  ) : null}
                  {sender.phone && sender.email ? ' · ' : null}
                  {sender.email ? (
                    <>
                      {t('claims.letterhead.email')} <bdi dir="ltr">{sender.email}</bdi>
                    </>
                  ) : null}
                </p>
              ) : null}
            </div>
            {sender.empty && promptLetterhead ? (
              <p className="print:hidden" data-testid="letterhead-prompt">
                <Link href="/dashboard/settings#letterhead" className="touch-target font-medium text-fg-link hover:underline">
                  {t('claims.letterhead.prompt')}
                </Link>
              </p>
            ) : null}
          </div>
          <p className="shrink-0">{t('claims.date', { date: letter.today })}</p>
        </div>

        <h2 className="mt-5 text-title-sm text-fg print:text-black" data-testid="letter-subject">
          {letter.subject}
        </h2>
        <p className="mt-2 text-body-sm text-fg-secondary print:text-black">
          {t('claims.intro')} <bdi className="font-semibold text-fg print:text-black">{letter.totalText}</bdi>
          {t('claims.introReplyBy', { date: letter.replyBy })}
        </p>

        {letter.sections.map((s) => {
          const title = s.kind === 'beforePayment' ? t('claims.sectionBeforePayment') : t('claims.sectionForCredit');
          return (
            <section key={s.kind} className="mt-5 print:!break-inside-auto" aria-label={title}>
              <h3 className="mb-2 text-body-sm font-semibold text-fg print:text-black">{title}</h3>
              <ul className="divide-y divide-line-rule border-y border-line-rule">
                {s.lines.map((l) => (
                  <li key={l.key} className="flex break-inside-avoid items-start justify-between gap-4 py-2.5 text-body-sm" data-testid="letter-line">
                    <div className="min-w-0">
                      <p className="text-fg print:text-black">
                        <bdi dir="ltr" className="whitespace-nowrap text-sub text-fg-secondary print:text-black">
                          {l.invoiceNumber}
                        </bdi>
                        {l.invoiceDate ? <span className="text-sub text-fg-secondary print:text-black"> · {l.invoiceDate}</span> : null}
                        <span className="font-medium"> · {l.item}</span>
                      </p>
                      <p className="text-sub text-fg-secondary print:text-black">{l.reason}</p>
                      {l.math ? (
                        <p className="text-sub text-fg print:text-black" data-testid="letter-math">
                          {l.math}
                        </p>
                      ) : null}
                    </div>
                    <div className="min-w-20 shrink-0 text-right">
                      <span className="font-semibold tabular-nums text-fg print:text-black" data-testid="letter-line-amount" data-amount={l.amount}>
                        {l.amountText}
                      </span>
                      <span className="block text-caption text-fg-tertiary print:text-black">{t(`claims.basis.${l.basis}`)}</span>
                    </div>
                  </li>
                ))}
              </ul>
              <p className="mt-2 flex justify-between gap-3 text-sub text-fg-secondary print:text-black">
                <span>{t('claims.subtotal')}</span>
                <span className="font-semibold tabular-nums text-fg print:text-black">{s.subtotalText}</span>
              </p>
            </section>
          );
        })}

        {/* On paper the sum, the closing words and the signature stand on one page. */}
        <p className="mt-4 flex items-baseline justify-between gap-3 border-t border-line-strong pt-3 print:break-after-avoid print:border-black">
          <span className="text-body-sm font-semibold text-fg print:text-black">{t('claims.total')}</span>
          <span className="text-title-md tabular-nums text-fg print:text-black" data-testid="letter-total" data-amount={letter.total}>
            {letter.totalText}
          </span>
        </p>
        {letter.mixedBasis ? <p className="mt-2 text-caption text-fg-tertiary print:break-after-avoid print:text-black">{t('claims.mixedBasis')}</p> : null}
        <p className="mt-4 text-body-sm text-fg-secondary print:break-after-avoid print:text-black">{t('claims.closing', { date: letter.replyBy })}</p>
        <p className="mt-4 text-body-sm text-fg-secondary print:text-black" data-testid="letter-signature">
          {t('claims.signature')}
          <br />
          {letter.signer ? (
            <>
              <span className="font-semibold text-fg print:text-black">{letter.signer}</span>
              <br />
            </>
          ) : null}
          <span className="font-semibold text-fg print:text-black">{letter.restaurant}</span>
        </p>
      </div>
      {actionsInView ? null : <div className="mt-auto border-t border-line-rule px-6 py-3 print:hidden">{actions}</div>}
    </article>
  );
}
