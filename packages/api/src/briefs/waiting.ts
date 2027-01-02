import { notZeroShortTwin } from '@restomatch/charts';
import { and, auditLog, discrepancies, eq, inArray, invoices, matchRuns, sql, suppliers, type Database } from '@restomatch/db';
import { awaitingDecisionDetail } from '../approvals/awaiting';
import { recordAudit } from '../audit';
import { heldRolesOf, holderOf, type HeldRoles } from '../invoices/holders';
import { areaTimeZoneOf, daysBetweenIn, loadPassOns, type GapRole } from '../invoices/holding';
import { discrepancyDecidableSql } from '../lifecycle/predicates';
import { bidiName } from '../notifications/copy';
import { briefCopy } from './copy';
import { goLink } from './links';
import { findingIdentity } from './matchAlert';
import { addBasis, basisIls, gapsIls, NO_AGOROT, type BasisAgorot } from './money';
import type { BriefHtmlLine, BriefHtmlSection } from './render';
import type { BriefContext, BriefLocale } from './types';

/**
 * AU-12 (A17) · nothing waits silently: a gap nobody decided for 24 hours reminds the person who
 * holds it, and after 48 hours the owner is told who holds it. It INFORMS only. It never decides,
 * never passes a gap on and never writes a gap's row: the only write is one audit row per gap per
 * level (`approvals.sla_nudged`), which is what makes each of them once.
 *
 *  • The set is the desk's: the same rows and ₪ as `awaitingDecision` (the predicates are its own,
 *    the ₪ are its claims), pinned by a parity test.
 *  • Whose a gap is = `invoices/holders.ts` `holderOf`: a role nobody holds is the owner's.
 *  • Since when = the desk's `since` (its pass-on to the owner, else its creation). A re-match
 *    writes the gap again with a new id and time, so the first reminder's audit row keeps the
 *    gap's identity (`findingIdentity` + its holder) and its first time: a gap that was reminded
 *    once stays reminded and keeps its true age. Known limit: a re-match in the first 24 hours
 *    starts the clock again, because nothing in the database carries the earlier time.
 */
export const SLA_AUDIT_ACTION = 'approvals.sla_nudged';
export const REMIND_AFTER_HOURS = 24;
export const OWNER_NOTICE_AFTER_HOURS = 48;
/** Gaps named one by one; the rest are counted. */
export const WAITING_ITEMS_SHOWN = 3;
const HOUR_MS = 3_600_000;

export type WaitingLevel = typeof REMIND_AFTER_HOURS | typeof OWNER_NOTICE_AFTER_HOURS;

export interface WaitingGap {
  discrepancyId: string;
  /** Stable across re-matches and staff: the finding's identity + whose it is. */
  key: string;
  invoiceId: string | null;
  invoiceNumber: string | null;
  supplierName: string | null;
  supplierNameEn: string | null;
  /** Whose it is now. */
  holder: GapRole;
  since: Date;
  hours: number;
  /** Whole calendar days in the restaurant's zone, as the desk counts a wait. */
  days: number;
  /** The claimable ₪ of this gap (`awaitingDecision`), or none. */
  agorot: BasisAgorot;
  /** The levels already told. */
  told: ReadonlySet<number>;
}

/** Every gap that waits for a decision now, oldest first. Reads only. */
export async function waitingGaps(
  db: Database,
  restaurantId: string,
  now: Date,
  opts: { held?: HeldRoles } = {},
): Promise<WaitingGap[]> {
  const { summary, claims } = await awaitingDecisionDetail(db, { session: { restaurantId, role: 'owner' } }, { scope: 'all' });
  if (summary.count === 0) return [];
  const rows = await db
    .select({
      id: discrepancies.id,
      type: discrepancies.type,
      status: discrepancies.resolutionStatus,
      routing: discrepancies.requiresRole,
      createdAt: discrepancies.createdAt,
      poLineId: discrepancies.poLineId,
      invoiceLineId: discrepancies.invoiceLineId,
      grLineId: discrepancies.grLineId,
      runId: discrepancies.matchRunId,
      invoiceId: matchRuns.invoiceId,
      invoiceNumber: invoices.invoiceNumber,
      supplierName: suppliers.name,
      supplierNameEn: suppliers.nameEn,
    })
    .from(discrepancies)
    .innerJoin(matchRuns, and(eq(matchRuns.id, discrepancies.matchRunId), eq(matchRuns.restaurantId, restaurantId)))
    .leftJoin(invoices, and(eq(invoices.id, matchRuns.invoiceId), eq(invoices.restaurantId, restaurantId)))
    .leftJoin(suppliers, and(eq(suppliers.id, invoices.supplierId), eq(suppliers.restaurantId, restaurantId)))
    .where(
      and(eq(discrepancies.restaurantId, restaurantId), discrepancyDecidableSql(discrepancies.resolutionStatus), notZeroShortTwin()),
    );
  const held = opts.held ?? (await heldRolesOf(db, restaurantId));
  const zone = await areaTimeZoneOf(db, restaurantId);
  const passOns = await loadPassOns(db, restaurantId, rows, zone);
  const ils = new Map(claims.map((c) => [c.line.discrepancyId, { ...NO_AGOROT, [c.basis]: Math.round(c.amountIls * 100) }]));
  const gaps = rows.map((r) => {
    const holder = holderOf(r.routing, held);
    return {
      row: r,
      holder,
      key: `${findingIdentity({ ...r, invoiceId: r.invoiceId ?? r.runId })}|${holder}`,
      since: passOns.get(r.id)?.at ?? r.createdAt,
    };
  });
  const told = await toldOf(
    db,
    restaurantId,
    gaps.map((g) => g.key),
  );
  return gaps
    .map(({ row, holder, key, since: own }): WaitingGap => {
      const t = told.get(key);
      const since = t?.since && t.since < own ? t.since : own;
      return {
        discrepancyId: row.id,
        key,
        invoiceId: row.invoiceId,
        invoiceNumber: row.invoiceNumber,
        supplierName: row.supplierName,
        supplierNameEn: row.supplierNameEn,
        holder,
        since,
        hours: (now.getTime() - since.getTime()) / HOUR_MS,
        days: Math.max(0, daysBetweenIn(since, now, zone)),
        agorot: ils.get(row.id) ?? { ...NO_AGOROT },
        told: t?.levels ?? new Set(),
      };
    })
    .sort((a, b) => a.since.getTime() - b.since.getTime() || a.key.localeCompare(b.key));
}

/** What was already told, by gap key: the levels, and the first time the gap began to wait. */
async function toldOf(
  db: Database,
  restaurantId: string,
  keys: readonly string[],
): Promise<Map<string, { levels: Set<number>; since: Date | null }>> {
  const out = new Map<string, { levels: Set<number>; since: Date | null }>();
  const unique = [...new Set(keys)];
  const keyOf = sql<string>`${auditLog.after}->>'key'`;
  for (let at = 0; at < unique.length; at += 500) {
    const rows = await db
      .select({ key: keyOf, level: sql<string>`${auditLog.after}->>'level'`, since: sql<string | null>`${auditLog.after}->>'since'` })
      .from(auditLog)
      .where(
        and(
          eq(auditLog.restaurantId, restaurantId),
          eq(auditLog.entityType, 'discrepancy'),
          eq(auditLog.action, SLA_AUDIT_ACTION),
          inArray(keyOf, unique.slice(at, at + 500)),
        ),
      );
    for (const r of rows) {
      const e = out.get(r.key) ?? { levels: new Set<number>(), since: null };
      e.levels.add(Number(r.level));
      const since = r.since ? new Date(r.since) : null;
      if (since && !Number.isNaN(since.getTime()) && (!e.since || since < e.since)) e.since = since;
      out.set(r.key, e);
    }
  }
  return out;
}

/** Pure: what this evening tells about. `remind` goes to each gap's holder, `notice` to the owner. */
export function dueWaiting(gaps: readonly WaitingGap[]): { remind: WaitingGap[]; notice: WaitingGap[] } {
  return {
    remind: gaps.filter((g) => g.hours >= REMIND_AFTER_HOURS && !g.told.has(REMIND_AFTER_HOURS)),
    notice: gaps.filter((g) => g.holder !== 'owner' && g.hours >= OWNER_NOTICE_AFTER_HOURS && !g.told.has(OWNER_NOTICE_AFTER_HOURS)),
  };
}

/** One audit row per gap: this level was told. In the same transaction as the message that told it. */
export async function recordTold(db: Database, restaurantId: string, gaps: readonly WaitingGap[], level: WaitingLevel): Promise<void> {
  for (const g of gaps) {
    await recordAudit(db, {
      restaurantId,
      action: SLA_AUDIT_ACTION,
      entityType: 'discrepancy',
      entityId: g.discrepancyId,
      after: { level, automationId: 'A17', key: g.key, holder: g.holder, since: g.since.toISOString(), invoiceId: g.invoiceId },
    });
  }
}

interface SectionContext extends BriefContext {
  locale: BriefLocale;
}

function itemLines(ctx: SectionContext, gaps: readonly WaitingGap[]): BriefHtmlLine[] {
  const c = briefCopy(ctx.locale).waiting;
  const go = (to: string) => goLink(ctx.baseUrl, ctx.restaurantId, to);
  const nameOf = (g: WaitingGap) => (ctx.locale === 'en' ? g.supplierNameEn : null) ?? g.supplierName;
  const lines: BriefHtmlLine[] = gaps.slice(0, WAITING_ITEMS_SHOWN).map((g) => ({
    text: c.item(
      nameOf(g) && bidiName(nameOf(g)!, ctx.locale),
      g.invoiceNumber,
      basisIls(g.agorot, ctx.locale, { exact: true }),
      g.days,
    ),
    href: go(g.invoiceId ? `/dashboard/approvals?invoice=${encodeURIComponent(g.invoiceId)}` : '/dashboard/approvals'),
    linkLabel: c.decide,
  }));
  const rest = gaps.length - lines.length;
  if (rest > 0) lines.push({ text: c.more(rest), href: go('/dashboard/approvals'), linkLabel: briefCopy(ctx.locale).evening.open });
  return lines;
}

const ilsOf = (gaps: readonly WaitingGap[], locale: BriefLocale) =>
  gapsIls(
    gaps.length,
    gaps.filter((g) => g.agorot.excl + g.agorot.incl + g.agorot.vat > 0).length,
    gaps.reduce((s, g) => addBasis(s, g.agorot), { ...NO_AGOROT }),
    locale,
  );
const oldestDays = (gaps: readonly WaitingGap[]) => Math.max(...gaps.map((g) => g.days));

/**
 * Pure: the sections of one person's message. Their own gaps past a day; and for the owner, per
 * holder, the gaps past two days. `remind` / `notice` are `dueWaiting`'s lists for the restaurant.
 */
export function waitingSections(
  ctx: SectionContext,
  role: GapRole,
  due: { remind: readonly WaitingGap[]; notice: readonly WaitingGap[] },
): BriefHtmlSection[] {
  const c = briefCopy(ctx.locale).waiting;
  const out: BriefHtmlSection[] = [];
  const mine = due.remind.filter((g) => g.holder === role);
  if (mine.length) {
    out.push({ title: c.dayTitle(mine.length, ilsOf(mine, ctx.locale), oldestDays(mine)), lines: itemLines(ctx, mine) });
  }
  if (role === 'owner') {
    for (const holder of ['manager', 'bookkeeper'] as const) {
      const theirs = due.notice.filter((g) => g.holder === holder);
      if (!theirs.length) continue;
      out.push({
        title: c.twoDaysTitle(c.role[holder], theirs.length, ilsOf(theirs, ctx.locale), oldestDays(theirs)),
        lines: itemLines(ctx, theirs),
      });
    }
  }
  return out;
}
