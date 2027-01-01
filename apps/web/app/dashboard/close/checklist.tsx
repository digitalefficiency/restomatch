'use client';

import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { useSearchParams } from 'next/navigation';
import { Check, ChevronDown } from 'lucide-react';
import { Button, LinkButton, Money, cn } from '@/lib/components';
import { formatNumber } from '@/lib/i18n/format';
import { useLocale, useT } from '@/lib/i18n/client';
import { accounting } from '@/lib/i18n/messages/accounting';
import { basisText } from '@/lib/invoices/words';
import { closeStep, landOn, openStep } from '../recovery/desk-url';
import type { Step, StepKey } from './steps';

export type StepView = Omit<Step, 'amountIls'> & { agorot: number | null; /** The VAT words under its amount, when its own sum decides them. */ basis?: string };

/** What each step's amount is counted in, as its own screen counts it. The VAT step is VAT itself. */
const BASIS: Record<StepKey, 'incl' | 'excl' | null> = {
  unchecked: 'incl',
  gaps: 'excl',
  // Requests are on several bases: the page says what this sum is.
  claims: null,
  consolidated: 'incl',
  deliveryNotes: 'excl',
  vat: null,
  exports: null,
};

const VAT_ID = 'vat-at-risk';
/** Mark, name, count, amount, action: one set of columns for every line. */
const LINE =
  'grid min-h-14 grid-cols-[1.75rem_minmax(0,1fr)_auto] items-center gap-x-3 px-4 py-2 lg:grid-cols-[1.75rem_minmax(0,1fr)_6rem_9rem_11rem] lg:gap-x-6 lg:py-1.5';

/**
 * The month close (DS3-09): one line per step with its count, its amount in one column and its action.
 * Finished steps fold into one line; the explanation opens from the step's name, and the VAT list is the
 * detail of its step. The open step is in the address. The package that will freeze a month's numbers
 * has its place under the last line.
 */
export function CloseChecklist({ steps, vat }: { steps: StepView[]; vat: ReactNode }) {
  const t = useT(accounting);
  const locale = useLocale();
  const openKey = useSearchParams().get('open');
  const done = steps.filter((s) => s.state === 'done');
  const [unfolded, setUnfolded] = useState(() => done.some((s) => s.key === openKey));

  // Links from before the list moved into its step end with #vat-at-risk.
  const hasVat = steps.some((s) => s.key === 'vat' && s.state !== 'off');
  useEffect(() => {
    const follow = () => {
      if (hasVat && window.location.hash === `#${VAT_ID}`) landOn('open', 'vat');
    };
    follow();
    window.addEventListener('hashchange', follow);
    return () => window.removeEventListener('hashchange', follow);
  }, [hasVat]);

  // A link may open a step that stands below a phone's first screen.
  const list = useRef<HTMLOListElement>(null);
  const linked = useRef(openKey);
  useEffect(() => {
    if (linked.current) list.current?.querySelector(`[data-step="${CSS.escape(linked.current)}"]`)?.scrollIntoView({ block: 'nearest' });
  }, []);

  const toggle = (key: StepKey) => (openKey === key ? closeStep('open') : openStep('open', key));

  const onKeyDown = (e: KeyboardEvent<HTMLElement>) => {
    if (e.key === 'Escape' && openKey) {
      const back = e.currentTarget.querySelector<HTMLElement>(`[data-step-name="${openKey}"]`);
      closeStep('open');
      back?.focus();
      return;
    }
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    if (!(e.target as HTMLElement).hasAttribute('data-step-name')) return;
    const names = [...e.currentTarget.querySelectorAll<HTMLElement>('li:not([hidden]) [data-step-name]')];
    const to = names[names.indexOf(e.target as HTMLElement) + (e.key === 'ArrowDown' ? 1 : -1)];
    if (!to) return;
    e.preventDefault();
    to.focus();
  };

  return (
    <div className="mt-4 overflow-hidden rounded-card border border-line-rule bg-surface shadow-e1" onKeyDown={onKeyDown}>
      <ol ref={list} className="divide-y divide-line-rule" data-testid="close-steps">
        {steps.map((s, i) => {
          const copy = `close.steps.${s.key}` as const;
          const open = openKey === s.key;
          const detail = s.key === 'vat' && vat ? VAT_ID : `close-detail-${s.key}`;
          return (
            <li
              key={s.key}
              data-step={s.key}
              className="scroll-my-24"
              data-state={s.state}
              data-primary={s.primary ? 'true' : undefined}
              hidden={s.state === 'done' && !unfolded}
            >
              <div className={LINE}>
                {s.state === 'done' ? (
                  <span className="flex h-7 w-7 items-center justify-center rounded-full bg-surface-2 text-fg-secondary">
                    <Check className="h-4 w-4" aria-hidden="true" />
                  </span>
                ) : (
                  <span
                    aria-hidden="true"
                    className={cn(
                      'flex h-7 w-7 items-center justify-center rounded-full border text-sub tabular-nums',
                      s.state === 'todo' ? 'border-line-strong font-medium text-fg' : 'border-line-rule text-fg-tertiary',
                    )}
                  >
                    {formatNumber(i + 1, locale)}
                  </span>
                )}
                <div className="min-w-0">
                  <button
                    type="button"
                    data-step-name={s.key}
                    aria-expanded={open}
                    aria-controls={detail}
                    onClick={() => toggle(s.key)}
                    className="touch-target inline-flex max-w-full items-center gap-1.5 rounded-control text-start text-row-title text-fg"
                  >
                    {t(`${copy}.title`)}
                    <ChevronDown
                      className={cn('h-4 w-4 shrink-0 text-fg-tertiary transition-transform duration-micro ease-standard motion-reduce:transition-none', open && 'rotate-180')}
                      aria-hidden="true"
                    />
                  </button>
                  {s.state === 'todo' ? null : <span className="ms-2 text-sub text-fg-secondary">{t(`close.state.${s.state}`)}</span>}
                </div>
                <div className="contents" data-testid={`close-figure-${s.key}`}>
                  {/* Phones: the amount beside the name, the count under it. */}
                  <span className="text-right text-body-sm tabular-nums text-fg-secondary max-lg:col-start-3 max-lg:row-start-2 max-lg:text-sub">
                    {s.key === 'exports' || s.state === 'off' ? null : t('close.count', { count: formatNumber(s.count ?? 0, locale) })}
                  </span>
                  <span className="text-right max-lg:col-start-3 max-lg:row-start-1">
                    {s.key === 'exports' ? (
                      <span className="text-sub text-fg-secondary">{t('close.notTracked')}</span>
                    ) : s.state === 'off' || s.agorot == null ? (
                      <span className="text-body-sm text-fg-tertiary">—</span>
                    ) : (
                      <>
                        <span className={cn('block text-metric-sm', s.state === 'todo' ? 'text-fg' : 'text-fg-secondary')}>
                          <Money agorot={s.agorot} context="line" split quietParts />
                        </span>
                        {s.basis || BASIS[s.key] ? (
                          <span className="block text-caption text-fg-tertiary">{s.basis ?? basisText(BASIS[s.key]!, locale)}</span>
                        ) : null}
                      </>
                    )}
                  </span>
                </div>
                {s.href ? (
                  <div className="max-lg:col-span-2 max-lg:col-start-1 max-lg:row-start-2 max-lg:ps-10 lg:text-end">
                    <LinkButton
                      href={s.href}
                      variant={s.primary ? 'primary' : 'secondary'}
                      size="sm"
                      data-testid={`close-link-${s.key}`}
                      {...(s.key === 'vat'
                        ? {
                            'aria-expanded': open,
                            onClick: (e: React.MouseEvent) => {
                              e.preventDefault();
                              toggle('vat');
                            },
                          }
                        : {})}
                    >
                      {t(`${copy}.verb`)}
                    </LinkButton>
                  </div>
                ) : null}
              </div>
              <div id={detail} hidden={!open} className="scroll-mt-24 pb-4 pe-4 ps-14 lg:ps-16">
                <p className="max-w-prose text-body-sm text-fg-secondary">
                  {/* The VAT card explains itself. */}
                  {s.key === 'vat' && vat ? null : t(`${copy}.body`)}
                  {s.openNow && s.state !== 'off' ? <span className="block">{t('close.openNow')}</span> : null}
                </p>
                {s.key === 'vat' && vat ? (
                  // The shared card inside a line: no second frame, and its button never competes with the next step's.
                  <div className="mt-3 [&>section]:!mt-0 [&>section]:!rounded-none [&>section]:!border-0 [&>section]:!p-0 [&>section]:!shadow-none [&_[data-testid=vat-request-cta]]:!border [&_[data-testid=vat-request-cta]]:!border-line-strong [&_[data-testid=vat-request-cta]]:!bg-surface [&_[data-testid=vat-request-cta]]:!text-fg">
                    {vat}
                  </div>
                ) : null}
              </div>
            </li>
          );
        })}
      </ol>
      {done.length > 0 ? (
        <div className="flex min-h-12 items-center gap-3 border-t border-line-rule px-4">
          <span className="flex h-7 w-7 items-center justify-center text-fg-secondary">
            <Check className="h-4 w-4" aria-hidden="true" />
          </span>
          <Button
            variant="ghost"
            size="sm"
            className="-ms-3"
            aria-expanded={unfolded}
            onClick={() => setUnfolded((v) => !v)}
            data-testid="close-finished"
            iconEnd={<ChevronDown className={cn('h-4 w-4', unfolded && 'rotate-180')} aria-hidden="true" />}
          >
            {t('close.finished', { count: done.length })}
          </Button>
        </div>
      ) : null}
    </div>
  );
}
