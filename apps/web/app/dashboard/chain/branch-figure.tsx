'use client';

import { useEffect, useRef } from 'react';
import type { inferRouterOutputs } from '@trpc/server';
import type { AppRouter } from '@restomatch/api';
import { trpc } from '@/lib/trpc/client';
import { formatIls } from '@/lib/money';
import { formatNumber } from '@/lib/i18n/format';
import { useLocale, useT } from '@/lib/i18n/client';
import { chain } from '@/lib/i18n/messages/chain';

export type BranchFigures = inferRouterOutputs<AppRouter>['chain']['byBranch'];

/** As the menu's badges (NavBadgesProvider): the two stand in one window and say the same. */
const FRESH_MS = 30_000;
const AGAIN_MS = 120_000;

/**
 * UI-13 · the figure of the branch one works in, in the approvals strip ("5 להחלטה · ₪296"). The server's on the first
 * paint; then it is read again after every decision and undo (`refreshDecisionCounts`), so it never counts a gap that
 * was just decided. The words and the count are the strip's own.
 */
export function ActiveBranchFigure({ restaurantId, initial }: { restaurantId: string; initial: BranchFigures }) {
  const t = useT(chain);
  const locale = useLocale();
  const q = trpc.chain.byBranch.useQuery(
    { kind: 'approvals', scope: restaurantId },
    { initialData: initial, staleTime: FRESH_MS, refetchInterval: AGAIN_MS },
  );
  // The page was drawn again with another figure (a filter, a refresh): ask, rather than trust an answer that may have
  // been read before the last decision.
  const row0 = initial.rows[0];
  const drawn = row0?.status === 'ok' ? `${row0.approvals?.toDecideCount}:${row0.approvals?.toDecideIls}` : 'error';
  const last = useRef(drawn);
  const { refetch } = q;
  useEffect(() => {
    if (last.current === drawn) return;
    last.current = drawn;
    void refetch();
  }, [drawn, refetch]);

  const row = q.data.rows[0];
  if (row?.status !== 'ok' || !row.approvals) return <span className="text-sm text-muted">{t('strip.error')}</span>;
  return (
    <span data-testid="branch-strip-figure" className="font-mono text-sm tabular-nums text-ink">
      {t('strip.approvals', {
        count: formatNumber(row.approvals.toDecideCount, locale),
        amount: formatIls(row.approvals.toDecideIls, { locale }),
      })}
    </span>
  );
}
