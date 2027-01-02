'use client';

/**
 * UI-13 · the empty desk's next step: to send the requests that were approved, and in a chain to go on to the next branch
 * that waits. Each is offered only while it is true: the credits desk is on and this person may send (`send`, the
 * server's word), a request waits to be sent, a branch of this person's has gaps to decide. With neither, the desk says
 * its usual words (`empty(null)`).
 *
 * Right after the last decision the two figures are not known yet: the place is held, empty, until they are in
 * (`decisionCounts.pending`), so no figure is shown that is about to change and nothing below moves.
 */
import { useSyncExternalStore } from 'react';
import { LinkButton, cn } from '@/lib/components';
import { decisionCounts } from '@/lib/components/notifications/decision-counts';
import { useLocale, useT } from '@/lib/i18n/client';
import { formatNumber } from '@/lib/i18n/format';
import { approvals } from '@/lib/i18n/messages/approvals';
import { chain } from '@/lib/i18n/messages/chain';
import { originalProps } from '@/lib/i18n/original';
import { formatIls } from '@/lib/money';
import { trpc } from '@/lib/trpc/client';
import type { BranchFigures } from '../chain/branch-figure';
import { SwitchBranchButton } from '../chain/switch-button';
import type { DrawNextStep } from './desk-types';

export interface NextStepData {
  /** The credits desk is on and this person may send from it. */
  send: boolean;
  /** How many requests wait to be sent, when the page opened with nothing to decide; otherwise read here. */
  toSend: number | null;
  /** The chain's branches with their own figures, as the strip has them; null where there is no strip. */
  branches: BranchFigures | null;
}

/** As the branch's own row and the menu's badges. */
const FRESH_MS = 30_000;

/** The next branch after this one, in the strip's order, with gaps to decide. */
export function nextBranch(data: Pick<BranchFigures, 'rows'> | null | undefined) {
  const rows = data?.rows ?? [];
  const here = rows.findIndex((r) => r.isActive);
  for (const r of [...rows.slice(here + 1), ...rows.slice(0, Math.max(here, 0))]) {
    if (r.status === 'ok' && r.approvals && r.approvals.toDecideCount > 0) return { ...r, approvals: r.approvals };
  }
  return null;
}

export function NextStep({
  send,
  toSend,
  branches,
  undoLive,
  empty,
}: NextStepData & {
  /** The last decision can still be taken back: the step is offered without weight. */
  undoLive: boolean;
  /** The empty desk around the step (`DeskEmpty`). */
  empty: Parameters<DrawNextStep>[0];
}) {
  const t = useT(approvals);
  const tc = useT(chain);
  const locale = useLocale();
  const counting = useSyncExternalStore(decisionCounts.subscribe, decisionCounts.pending, () => false);
  const claims = trpc.recovery.summary.useQuery(undefined, { enabled: send, staleTime: FRESH_MS });
  const figures = trpc.chain.byBranch.useQuery(
    { kind: 'approvals' },
    { enabled: (branches?.rows.length ?? 0) > 1, initialData: branches ?? undefined, staleTime: FRESH_MS },
  );

  const known = claims.data?.summary.byStatus.claimed.count ?? toSend;
  const waits = counting || (claims.isLoading && known === null);
  const count = send && !claims.isError ? (known ?? 0) : 0;
  const branch = figures.isError ? null : nextBranch(figures.data);
  const sends = count > 0 || (waits && send);
  if (!sends && !branch) return empty(null);
  return empty(
    <div
      data-testid="desk-next-step"
      aria-hidden={waits || undefined}
      className={cn('flex flex-col items-center gap-4 text-center', sends ? 'mt-1' : 'mt-3', waits && 'invisible')}
    >
      {sends ? (
        <div data-testid="desk-next-send" className="flex flex-col items-center gap-3">
          <p className="text-body-sm text-fg-secondary">{t('desk.nextStep.send', { count })}</p>
          <LinkButton href="/dashboard/recovery?tab=send" variant={undoLive ? 'secondary' : 'primary'}>
            {t('desk.nextStep.sendVerb', { count })}
          </LinkButton>
        </div>
      ) : null}
      {branch ? (
        <div data-testid="desk-next-branch" className="flex flex-wrap items-center justify-center gap-x-3 gap-y-2 text-body-sm">
          <span className="min-w-0 break-words font-semibold" {...originalProps(branch.name)}>
            {branch.name}
          </span>
          <span className="num text-fg-secondary">
            {tc('strip.approvals', {
              count: formatNumber(branch.approvals.toDecideCount, locale),
              amount: formatIls(branch.approvals.toDecideIls, { locale }),
            })}
          </span>
          <SwitchBranchButton restaurantId={branch.restaurantId} branchName={branch.name} then="/dashboard/approvals" />
        </div>
      ) : null}
    </div>,
  );
}
