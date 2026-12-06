'use client';

import { useRef } from 'react';
import Link from 'next/link';
import { cn } from '@/lib/components/cn';
import type { Locale } from '@/lib/i18n/config';
import { useT } from '@/lib/i18n/client';
import { invoices } from '@/lib/i18n/messages/invoices';
import type { InvoiceHistory } from '@/lib/invoices/types';
import { historyItems, type ChainNode } from './screen-model';

const FOCUS = 'focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-info';

/**
 * INV-01 · "מה קרה עם החשבונית" (SPEC §4.8): a short list, newest first, from `invoices.history`, built
 * only from what the product records. A role beside every act, never a name, and "אתם" when the person
 * reading did it. An entry that came after the screen was first drawn (a decision, a pass-on, an undo)
 * is marked. A read that failed says so, never an empty story (G-16).
 */
export function HistorySection({
  history,
  failed,
  locale,
  timeZone,
}: {
  history: InvoiceHistory | null;
  failed: boolean;
  locale: Locale;
  timeZone: string;
}) {
  const t = useT(invoices);
  // What the screen first drew: anything else is fresh.
  const first = useRef<Set<string> | null>(null);
  const items = history ? historyItems(history.events, locale, timeZone) : [];
  if (history && first.current == null) first.current = new Set(items.map((i) => i.key));

  if (!failed && (!history || items.length === 0)) return null;
  return (
    <section aria-labelledby="invoice-history-title" data-testid="invoice-history" className="space-y-2">
      <h2 id="invoice-history-title" className="text-title-sm text-ink">
        {t('screen.history.title')}
      </h2>
      {failed && !history ? (
        <p data-testid="invoice-history-failed" className="text-sub text-muted">
          {t('screen.history.notLoaded')}
        </p>
      ) : (
        <ol className="max-w-[32.5rem]">
          {items.map((item, i) => {
            const fresh = first.current != null && !first.current.has(item.key);
            return (
              <li
                key={`${item.key}|${i}`}
                data-testid="invoice-history-item"
                data-fresh={fresh ? 'true' : undefined}
                className="relative grid grid-cols-[0.5rem_minmax(0,1fr)] gap-x-2.5 pb-3 last:pb-0"
              >
                <span
                  aria-hidden="true"
                  className={cn(
                    'row-span-3 mt-[0.3125rem] size-2 rounded-full',
                    // forced colours drop backgrounds: the dots keep system colours, the new one the highlight
                    fresh ? 'bg-fg forced-colors:bg-[Highlight]' : 'bg-line-strong forced-colors:bg-[CanvasText]',
                  )}
                />
                {i < items.length - 1 ? (
                  <span aria-hidden="true" className="absolute start-[0.21875rem] top-[0.9375rem] -bottom-[0.1875rem] w-px bg-line-rule forced-colors:bg-[GrayText]" />
                ) : null}
                {item.at ? (
                  <span className="col-start-2 text-caption text-muted">
                    <bdi dir="ltr" className="num">
                      {item.at}
                    </bdi>
                  </span>
                ) : null}
                <span className="col-start-2 text-sub text-ink">
                  {/* What is new since the screen first drew it is said, not only shown by the dot. */}
                  {fresh ? <span className="sr-only">{`${t('screen.history.fresh')}: `}</span> : null}
                  {item.text}
                  {item.by ? (
                    <small className="text-caption text-muted">
                      {' · '}
                      {item.by}
                      {item.byYou ? ` (${t('screen.history.you')})` : null}
                    </small>
                  ) : null}
                </span>
                {item.why ? <span className="col-start-2 break-words text-caption text-muted">{item.why}</span> : null}
              </li>
            );
          })}
        </ol>
      )}
      {history?.rematched ? <p className="text-caption text-muted">{t('screen.history.rematched')}</p> : null}
    </section>
  );
}

/**
 * INV-01 · the phone's chain "המסמכים שנבדקו" above the history (SPEC §4.8): the order, the receipt, this
 * invoice and the credit request, each with its own detail under its name.
 */
export function DocumentChain({ nodes }: { nodes: ChainNode[] }) {
  const t = useT(invoices);
  const name: Record<ChainNode['key'], string> = {
    po: t('cockpit.flow.po'),
    gr: t('cockpit.flow.gr'),
    invoice: t('cockpit.flow.invoice'),
    claim: t('cockpit.flow.claim'),
  };
  return (
    <section aria-labelledby="invoice-chain-title" data-testid="invoice-chain" className="space-y-2">
      <h2 id="invoice-chain-title" className="text-title-sm text-ink">
        {t('screen.chain.title')}
      </h2>
      <ol aria-label={t('screen.chain.aria.label')} className="flex flex-wrap gap-1 text-sub">
        {nodes.map((n) => {
          const body = (
            <>
              <span>{name[n.key]}</span>
              {n.sub ? (
                <small className="text-caption text-muted">
                  <bdi dir="ltr">{n.sub}</bdi>
                </small>
              ) : null}
            </>
          );
          return (
            <li
              key={n.key}
              aria-current={n.here ? 'page' : undefined}
              className={cn(
                'grid rounded-control border border-line-rule px-3 py-1.5',
                n.here ? 'bg-surface-2 font-medium text-ink' : n.off ? 'bg-surface text-muted' : 'bg-surface text-ink',
              )}
            >
              {n.href ? (
                <Link href={n.href} className={cn('grid min-h-11 content-center underline-offset-4 hover:underline', FOCUS)}>
                  {body}
                </Link>
              ) : (
                body
              )}
            </li>
          );
        })}
      </ol>
    </section>
  );
}
