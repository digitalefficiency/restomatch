import { and, eq, goodsReceipts, gte, lt, sql, type Database } from '@restomatch/db';
import { awaitingDecisionDetail, type AwaitingClaim, type IlsByBasis } from '../approvals/awaiting';
import type { MemberSession } from '../context';
import { areaTimeZoneOf, daysBetweenIn } from '../invoices/holding';
import { intakeAttention } from '../ingest/attention';
import { featureEnabled } from '../lib/features';
import { chaseOptionsFor, findOverdue } from '../recovery/reminders';
import { endOfDayFigures } from './caught';
import { claimsBasis } from './claimsBasis';
import { eveningIntake, type EveningInput, type EveningRole } from './evening';
import { oneBasisOf, type BasisAgorot } from './money';
import { payRunOf } from './weekly';

/**
 * AU-12 · what the 19:00 message is made of, read ONCE per restaurant: the job sends it and the
 * preview shows it, so a person never previews one thing and receives another. Reads only.
 */
export interface EveningFacts {
  awaiting: Record<EveningRole, NonNullable<EveningInput['awaiting']>>;
  unrouted: NonNullable<EveningInput['unrouted']>;
  pendingLink: NonNullable<EveningInput['pendingLink']>;
  caughtToday: NonNullable<EveningInput['caughtToday']>;
  /** Null when the pay run is off. */
  dueSoonHeld: { count: number } | null;
  openReceiptsToday: { count: number };
  /** Null when the credit-request tracker is off. */
  noReplyClaims: NonNullable<EveningInput['noReplyClaims']> | null;
  intake: NonNullable<EveningInput['intake']> | null;
}

const agorotOf = (ils: IlsByBasis | null): BasisAgorot => ({
  excl: Math.round((ils?.excl ?? 0) * 100),
  incl: Math.round((ils?.incl ?? 0) * 100),
  vat: Math.round((ils?.vat ?? 0) * 100),
});

/** The gaps that carry ₪. */
const pricedOf = (claims: readonly AwaitingClaim[]) => new Set(claims.filter((c) => c.amountIls > 0).map((c) => c.line.discrepancyId)).size;

/**
 * `session` = a finance member the pay run is read as (its rows are the same for all three
 * roles). `day` = the Israel days the message is about (`eveningDays`).
 */
export async function eveningFacts(
  db: Database,
  args: { session: MemberSession; settings: unknown; now: Date; day: { start: Date; end: Date } },
): Promise<EveningFacts> {
  const { session, settings, now, day } = args;
  const rid = session.restaurantId;
  const zone = await areaTimeZoneOf(db, rid);
  const mine = async (role: EveningRole) => {
    const { summary: a, claims } = await awaitingDecisionDetail(db, { session: { restaurantId: rid, role } }, { scope: 'mine' });
    return { count: a.count, priced: pricedOf(claims), agorot: agorotOf(a.ils), oldestDays: a.oldestAt ? Math.max(0, daysBetweenIn(a.oldestAt, now, zone)) : 0 };
  };
  const { summary: all, claims: allClaims } = await awaitingDecisionDetail(db, { session: { restaurantId: rid, role: 'owner' } }, { scope: 'all' });
  const unrouted = all.byRole.find((r) => r.role === 'unrouted');
  const caught = await endOfDayFigures(db, rid, day.start, day.end);
  const run = await payRunOf(db, session, now);
  const [receipts] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(goodsReceipts)
    .where(
      and(
        eq(goodsReceipts.restaurantId, rid),
        eq(goodsReceipts.status, 'pending'),
        gte(goodsReceipts.createdAt, day.start),
        lt(goodsReceipts.createdAt, day.end),
      ),
    );
  const claims = featureEnabled(settings, 'recovery') ? await findOverdue(db, rid, now, chaseOptionsFor(settings)) : null;
  // The owner's own rows are every routed one, so what is left carries no routing.
  const owner = await mine('owner');
  return {
    awaiting: { owner, manager: await mine('manager'), bookkeeper: await mine('bookkeeper') },
    unrouted: { count: unrouted?.count ?? 0, priced: pricedOf(allClaims) - owner.priced, agorot: agorotOf(unrouted?.ils ?? null) },
    pendingLink: { count: all.pendingLink.count },
    caughtToday: { count: caught.todayCount, agorot: Math.round(caught.todayIls * 100), basis: oneBasisOf(caught.todayTypes) },
    dueSoonHeld: run && {
      count: run.rows.filter((r) => !r.selectable && !r.paidWith && r.daysToDue != null && r.daysToDue <= 2).length,
    },
    openReceiptsToday: { count: Number(receipts?.n ?? 0) },
    noReplyClaims: claims && {
      count: claims.count,
      agorot: claims.totalAgorot,
      basis: await claimsBasis(db, rid, claims.claimIds),
    },
    intake: eveningIntake(await intakeAttention(db, rid, now), now),
  };
}

/** Pure: one role's share of the facts. The bookkeeper gets no receiving, intake or order-link lines. */
export function eveningInputFor(facts: EveningFacts, role: EveningRole): Omit<EveningInput, 'restaurantId' | 'baseUrl' | 'ilDate'> {
  const common = { role, awaiting: facts.awaiting[role], dueSoonHeld: facts.dueSoonHeld, noReplyClaims: facts.noReplyClaims };
  if (role === 'bookkeeper') return common;
  return {
    ...common,
    unrouted: facts.unrouted,
    pendingLink: facts.pendingLink,
    openReceiptsToday: facts.openReceiptsToday,
    intake: facts.intake,
    caughtToday: facts.caughtToday,
  };
}

/** Pure: the Sunday that opens the week of an Israel day key ('YYYY-MM-DD'). */
export function weekStartOf(dayKey: string): string {
  const d = new Date(`${dayKey}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() - d.getUTCDay());
  return d.toISOString().slice(0, 10);
}
