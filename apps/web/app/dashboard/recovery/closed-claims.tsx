'use client';

import { useState } from 'react';
import { Button } from '@/lib/components';
import { formatNumber } from '@/lib/i18n/format';
import { useLocale, useT } from '@/lib/i18n/client';
import { approvals } from '@/lib/i18n/messages/approvals';
import { recovery } from '@/lib/i18n/messages/recovery';
import { discrepancyLabel } from '../approvals/vocab';
import { ClaimActions, ClaimAmount, ClaimStatus, DeskMessage } from './claim-cells';
import { ClaimPeek } from './claim-peek';
import { UndoBar } from './deferred';
import { CLOSED } from './logic';
import { useClaims, type Claim } from './use-claims';

const PAGE_ROWS = 12;

/** "מה קרה": the requests that were closed, newest ₪ first, each with its history and a way to reopen. */
export function ClosedClaims({ claims, nowIso }: { claims: Claim[]; nowIso: string }) {
  const t = useT(recovery);
  const ta = useT(approvals);
  const locale = useLocale();
  const api = useClaims(claims);
  const [rows, setRows] = useState(PAGE_ROWS);
  const [peekId, setPeekId] = useState<string | null>(null);
  const shown = api.claims.filter((c) => CLOSED.includes(api.statusOf(c)));
  const peek = peekId ? api.byId.get(peekId) : undefined;
  return (
    <section aria-labelledby="closed-title" className="mt-6">
      <h2 id="closed-title" className="mb-2 text-title-sm text-fg">
        {t('desk.closedTitle')}
      </h2>
      <DeskMessage api={api} />
      {shown.length === 0 ? (
        <p className="rounded-card border border-line-rule bg-surface px-4 py-8 text-center text-body-sm text-fg-secondary">{t('tracker.viewEmpty.closed')}</p>
      ) : (
        <ul className="divide-y divide-line-rule rounded-card border border-line-rule bg-surface">
          {shown.slice(0, rows).map((c) => (
            <li
              key={c.id}
              data-testid="claim-row"
              data-status={api.statusOf(c)}
              className="grid gap-x-4 gap-y-1 px-4 py-2 text-body-sm md:grid-cols-[minmax(0,1.2fr)_minmax(0,1.6fr)_8rem_minmax(0,1.4fr)_11rem] md:items-center"
            >
              <span className="text-row-title text-fg">{api.supplierOf(c)}</span>
              <span className="text-fg">
                {api.itemOf(c)}
                <span className="block text-caption text-fg-tertiary">
                  <bdi dir="ltr">{c.invoiceNumber ?? '—'}</bdi> · {discrepancyLabel(ta, c.discrepancyType)}
                </span>
              </span>
              <span className="md:text-right">
                <ClaimAmount c={c} api={api} />
              </span>
              <ClaimStatus c={c} api={api} nowIso={nowIso} />
              <div>
                <ClaimActions c={c} api={api} onPeek={setPeekId} />
              </div>
            </li>
          ))}
        </ul>
      )}
      {shown.length > rows ? (
        <Button size="sm" variant="ghost" className="mt-2" onClick={() => setRows((n) => n + PAGE_ROWS)} data-testid="recovery-show-more" data-record="">
          {t('tracker.showMore', { shown: formatNumber(Math.min(rows, shown.length), locale), total: formatNumber(shown.length, locale) })}
        </Button>
      ) : null}
      {api.confirmDialog}
      <ClaimPeek
        claim={
          peek
            ? {
                id: peek.id,
                invoiceId: peek.invoiceId,
                invoiceNumber: peek.invoiceNumber,
                supplierLabel: api.supplierOf(peek),
                itemLabel: api.itemOf(peek),
                amountAgorot: peek.amountAgorot,
                outstandingAgorot: peek.outstandingAgorot,
              }
            : null
        }
        onClose={() => setPeekId(null)}
      />
      <UndoBar
        pending={api.queue.pending}
        onUndo={api.queue.undo}
        onHold={api.queue.hold}
        undoLabel={t('undo.cta')}
        countdownLabel={(s) => t('undo.seconds', { seconds: formatNumber(s, locale) })}
      />
    </section>
  );
}
