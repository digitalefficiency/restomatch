import { cache } from 'react';
import { ChevronDown } from 'lucide-react';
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
import { ActiveBranchFigure, type BranchFigures } from './branch-figure';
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

/** The approvals figures, read once for the strip, for its folded form below the gap and for the empty desk's next step. */
export const approvalsByBranch = cache(async () => (await createServerCaller()).chain.byBranch({ kind: 'approvals' }).catch(() => null));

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
  const data =
    kind === 'payRun'
      ? await (await createServerCaller()).chain.byBranch({ kind, monthOffset: monthOffset ?? 'all' }).catch(() => null)
      : await approvalsByBranch();
  if (!data || data.rows.length < 2) return null;
  const t = await getT(chain);

  return (
    <Card padding="sm" className="mb-4" data-testid={`branch-strip-${kind}`}>
      <h2 className="mb-2 text-xs font-semibold text-subtle">{t('strip.title')}</h2>
      <BranchRows data={data} kind={kind} then={then} testId="branch-strip-row" />
      {data.totals.partial ? <p className="mt-2 text-xs text-muted">{t('strip.partial')}</p> : null}
    </Card>
  );
}

/** One row per branch: its name, its own figure for this screen, and the way into it. */
async function BranchRows({ data, kind, then, testId }: { data: BranchFigures; kind: Kind; then: string; testId: string }) {
  const [t, locale] = await Promise.all([getT(chain), getLocale()]);
  const ils = (v: number) => formatIls(v, { locale });
  return (
    <ul className="divide-y divide-line">
      {data.rows.map((r) => (
        <li
          key={r.restaurantId}
          className={cn(ROW, r.isActive && 'bg-info-subtle -mx-2 rounded-lg px-2')}
          data-testid={testId}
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
            {kind === 'approvals' && r.isActive ? (
              // The branch these gaps are decided in: its figure follows the decisions.
              <ActiveBranchFigure restaurantId={r.restaurantId} initial={{ ...data, rows: [r] }} />
            ) : r.status === 'error' ? (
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
  );
}

/**
 * UI-13 · the approvals strip on a phone or an upright tablet: one line below the gap, so the gap and its quantities
 * stand first. It opens by touch and holds what the strip holds. The line says how many wait in the other branches,
 * only when every one of them was read.
 */
export async function BranchFold({ then }: { then: string }) {
  const data = await approvalsByBranch();
  if (!data || data.rows.length < 2) return null;
  const [t, locale] = await Promise.all([getT(chain), getLocale()]);
  const others = data.rows.filter((r) => !r.isActive);
  const waiting = data.totals.partial ? 0 : others.reduce((sum, r) => sum + (r.status === 'ok' ? (r.approvals?.toDecideCount ?? 0) : 0), 0);
  return (
    <details data-testid="branch-fold" className="group mt-4 border-t border-line lg:hidden">
      <summary
        data-testid="branch-fold-toggle"
        className="flex min-h-12 cursor-pointer list-none items-center gap-1.5 rounded-control text-body-sm text-fg-secondary [&::-webkit-details-marker]:hidden"
      >
        <h2 className="font-medium text-fg">{t('strip.title')}</h2>
        {waiting > 0 ? (
          <span data-testid="branch-fold-waiting" className="num">
            {`· ${t(others.length === 1 ? 'strip.elsewhereOne' : 'strip.elsewhere', { count: formatNumber(waiting, locale) })}`}
          </span>
        ) : null}
        <ChevronDown className="ms-auto h-4 w-4 shrink-0 group-open:rotate-180" aria-hidden="true" />
      </summary>
      <div className="pb-2">
        <BranchRows data={data} kind="approvals" then={then} testId="branch-fold-row" />
        {data.totals.partial ? <p className="mt-2 text-xs text-muted">{t('strip.partial')}</p> : null}
      </div>
    </details>
  );
}
