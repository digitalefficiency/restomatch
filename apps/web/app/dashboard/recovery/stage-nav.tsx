'use client';

import type { MouseEvent } from 'react';
import Link from 'next/link';
import { History } from 'lucide-react';
import { Money, cn } from '@/lib/components';
import { formatNumber } from '@/lib/i18n/format';
import { useLocale, useT } from '@/lib/i18n/client';
import { recovery } from '@/lib/i18n/messages/recovery';
import { basisCaption } from './basis';
import { STAGES, type Stage, type StageTotal } from './logic';

const PRESSED =
  'border-line-strong border-b-fg bg-surface-sunken shadow-[inset_0_-1px_0_rgb(var(--c-ink))] forced-colors:outline forced-colors:outline-2 forced-colors:-outline-offset-2 forced-colors:outline-[color:Highlight]';
const REST = 'border-line-rule bg-surface hover:bg-surface-sunken';

/** A plain press filters in place; a new tab, a middle press and "מה קרה" follow the link. */
const plain = (e: MouseEvent) => e.button === 0 && !e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey;

/**
 * The one row of stages (DS3-09): how many requests stand where and for how much. Pressing a stage
 * shows only its suppliers, pressing it again shows every open one. Only money that came back is green.
 */
export function StageNav({
  totals,
  checking,
  current,
  history,
  hrefOf,
  unsent,
  onPick,
}: {
  totals: Record<Stage, StageTotal>;
  /** Requests in `wait` that the supplier did answer: "נבדוק יחד". Named apart, never as waiting for an answer. */
  checking: number;
  current: Stage | null;
  /** "מה קרה" is on screen. */
  history: boolean;
  hrefOf: (tab: Stage | 'history' | null) => string;
  /** The home row's figure for requests not sent yet (one predicate, read by its spec). */
  unsent: { count: number; agorot: number };
  /** Filter without reading the server again. Absent under "מה קרה". */
  onPick?: (stage: Stage | null) => void;
}) {
  const t = useT(recovery);
  const locale = useLocale();
  return (
    <nav aria-label={t('desk.stages')} data-testid="recovery-tabs" className="flex items-end gap-4 max-lg:flex-col max-lg:items-stretch max-lg:gap-1">
      <div className="flex min-w-0 flex-1 gap-1.5 max-lg:grid max-lg:grid-cols-2 max-lg:gap-2">
        {STAGES.map((s) => {
          const on = current === s;
          const back = s === 'returned' && totals[s].agorot > 0;
          const count = totals[s].count - (s === 'wait' ? checking : 0);
          const probe = s === 'send' ? { 'data-testid': 'recovery-followup-unsent', 'data-agorot': unsent.agorot, 'data-count': unsent.count } : {};
          return (
            <Link
              key={s}
              href={hrefOf(on ? null : s)}
              scroll={false}
              aria-current={on ? 'true' : undefined}
              data-stage={s}
              data-record=""
              onClick={(e) => {
                if (!onPick || !plain(e)) return;
                e.preventDefault();
                onPick(on ? null : s);
              }}
              className={cn(
                'relative grid min-w-0 max-w-[232px] flex-1 content-start gap-px rounded-card border px-[11px] py-2 text-start transition-colors duration-micro ease-standard max-lg:max-w-none',
                on ? PRESSED : REST,
              )}
            >
              <span className="text-sub font-medium text-fg-secondary">
                {t(`desk.stage.${s}`)}
                <span className="ms-1 font-normal tabular-nums text-fg-tertiary">{formatNumber(count, locale)}</span>
                {s === 'wait' && checking > 0 ? <span className="ms-1 font-normal text-fg-tertiary">· {t('desk.checking', { count: checking })}</span> : null}
              </span>
              <span className={cn('text-metric-sm', back ? 'text-gold' : 'text-fg')} {...probe}>
                <Money agorot={totals[s].agorot} context="line" split quietParts={!back} />
              </span>
              <span className="text-caption text-fg-tertiary">{basisCaption(totals[s].basis, locale)}</span>
            </Link>
          );
        })}
      </div>
      <Link
        href={hrefOf('history')}
        aria-current={history ? 'page' : undefined}
        className={cn(
          'inline-flex min-h-11 items-center lg:min-h-9 gap-1.5 rounded-control px-2 text-body-sm max-lg:self-start',
          history ? 'bg-surface-sunken font-medium text-fg' : 'text-fg-secondary hover:text-fg',
        )}
      >
        <History className="h-4 w-4" aria-hidden="true" />
        {t('tracker.view.history')}
      </Link>
    </nav>
  );
}
