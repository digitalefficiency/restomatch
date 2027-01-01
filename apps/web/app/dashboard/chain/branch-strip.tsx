import { cache } from 'react';
import { MAX_CHAIN_BRANCHES, myMembershipRows, resolveMatrixScope } from '@restomatch/api';
import { auth } from '@/auth';
import { db } from '@/lib/db';
import { createServerCaller } from '@/lib/trpc/server';
import { formatIls } from '@/lib/money';
import { formatNumber } from '@/lib/i18n/format';
import { getLocale, getT } from '@/lib/i18n/server';
import { originalProps } from '@/lib/i18n/original';
import { chain } from '@/lib/i18n/messages/chain';
import { Badge, Card, cn } from '@/lib/components';
import { SwitchBranchButton } from './switch-button';

/**
 * W3-01 slice b · the "סניף" strip: one row per branch of the caller's chain
 * scope, with that branch's own figure for this screen (`chain.byBranch`, each
 * row read under its branch's RLS with the single-branch reader). Shown only to
 * an owner or bookkeeper of a chain with 2+ branches; everywhere else it renders
 * nothing. Acting stays in the row's own branch: "עבדו כסניף הזה" lands on the
 * same screen there (`then`).
 */
type Kind = 'approvals' | 'payRun';

const ROW = 'flex flex-wrap items-center justify-between gap-2 py-2';

/** Who the chain's numbers are for (`chain.byBranch` refuses anyone else, and a refusal is logged as an error). */
export const readsBranches = (role: string | null | undefined): boolean => role === 'owner' || role === 'bookkeeper';

/** The branches the strip will list, by the chain's own rule; none when it will not show. */
const stripBranches = cache(async () => {
  const user = (await auth())?.user;
  if (!user?.id || !readsBranches(user.role)) return [];
  const rows = await myMembershipRows(db, user.id);
  const { pool } = resolveMatrixScope(rows, user.restaurantId ?? null, { kind: 'all' });
  return pool.length < 2 ? [] : pool.slice(0, MAX_CHAIN_BRANCHES).map((b) => ({ ...b, isActive: b.restaurantId === user.restaurantId }));
});

/**
 * The strip's place while its figures are read: the strip's own card, title and rows, one per branch and
 * hidden, so it is as tall as the strip and nothing below moves. Nothing where the strip shows nothing.
 */
export async function BranchStripPlaceholder({ kind }: { kind: Kind }) {
  const branches = await stripBranches().catch(() => []);
  if (branches.length === 0) return null;
  const [t, locale] = await Promise.all([getT(chain), getLocale()]);
  const sum = formatIls(10_000, { locale });
  const figures =
    kind === 'payRun' ? t('strip.payRun', { pay: sum, hold: sum }) : t('strip.approvals', { count: formatNumber(10, locale), amount: sum });
  return (
    <Card padding="sm" className="mb-4" aria-hidden="true" data-testid={`branch-strip-${kind}-placeholder`}>
      <div className="invisible">
        <p className="mb-2 text-xs font-semibold">{t('strip.title')}</p>
        <ul className="divide-y divide-line">
          {branches.map((b) => (
            <li key={b.restaurantId} className={ROW}>
              <span className="min-w-0 break-words font-semibold">
                {b.name}
                {b.isActive ? (
                  <Badge tone="info" className="ms-2">
                    {t('strip.active')}
                  </Badge>
                ) : null}
              </span>
              <span className="flex items-center gap-3">
                <span className="font-mono text-sm tabular-nums">{figures}</span>
                {!b.isActive ? <SwitchBranchButton restaurantId={b.restaurantId} variant="ghost" /> : null}
              </span>
            </li>
          ))}
        </ul>
      </div>
    </Card>
  );
}

export async function BranchStrip({
  kind,
  then,
  monthOffset,
}: {
  kind: Kind;
  then: string;
  /** The pay-run page's window (`?m=0|-1`); undefined = all unpaid, like the page itself. */
  monthOffset?: 0 | -1;
}) {
  const caller = await createServerCaller();
  const data = await caller.chain
    .byBranch(kind === 'payRun' ? { kind, monthOffset: monthOffset ?? 'all' } : { kind })
    .catch(() => null);
  if (!data || data.rows.length < 2) return null;
  const [t, locale] = await Promise.all([getT(chain), getLocale()]);
  const ils = (v: number) => formatIls(v, { locale });

  return (
    <Card padding="sm" className="mb-4" data-testid={`branch-strip-${kind}`}>
      <h2 className="mb-2 text-xs font-semibold text-subtle">{t('strip.title')}</h2>
      <ul className="divide-y divide-line">
        {data.rows.map((r) => (
          <li
            key={r.restaurantId}
            className={cn(ROW, r.isActive && 'bg-info-subtle -mx-2 rounded-lg px-2')}
            data-testid="branch-strip-row"
            data-branch={r.restaurantId}
          >
            <span className="min-w-0 break-words font-semibold text-ink" {...originalProps(r.name)}>
              {r.name}
              {r.isActive ? (
                <Badge tone="info" className="ms-2">
                  {t('strip.active')}
                </Badge>
              ) : null}
            </span>
            <span className="flex items-center gap-3">
              {r.status === 'error' ? (
                <span className="text-sm text-muted">{t('strip.error')}</span>
              ) : kind === 'approvals' && r.approvals ? (
                <span className="font-mono text-sm tabular-nums text-ink">
                  {t('strip.approvals', {
                    count: formatNumber(r.approvals.toDecideCount, locale),
                    amount: ils(r.approvals.toDecideIls),
                  })}
                </span>
              ) : kind === 'payRun' && r.payRun ? (
                r.payRun.enabled ? (
                  <span className="font-mono text-sm tabular-nums text-ink">
                    {t('strip.payRun', { pay: ils(r.payRun.payableIls), hold: ils(r.payRun.heldIls) })}
                  </span>
                ) : (
                  <span className="text-sm text-muted">{t('strip.off')}</span>
                )
              ) : null}
              {!r.isActive ? (
                <SwitchBranchButton restaurantId={r.restaurantId} branchName={r.name} then={then} variant="ghost" />
              ) : null}
            </span>
          </li>
        ))}
      </ul>
      {data.totals.partial ? <p className="mt-2 text-xs text-muted">{t('strip.partial')}</p> : null}
    </Card>
  );
}
