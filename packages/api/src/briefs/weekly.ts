import type { Database, UserRole } from '@restomatch/db';
import type { MemberSession } from '../context';
import { heldRolesOf, holderOf, type HeldRoles } from '../invoices/holders';
import type { GapRole } from '../invoices/holding';
import { chaseOptionsFor, DESK_REMINDERS_PATH, findOverdue } from '../recovery/reminders';
import { featureEnabled } from '../lib/features';
import { payRunRouter, type HoldReason, type PayRunListResult } from '../routers/payRun';
import { vatAtRisk } from '../vat/vatAtRisk';
import { claimsBasis } from './claimsBasis';
import { briefCopy } from './copy';
import type { WeeklyHoldKind } from './copy/types';
import { eveningLines, type EveningInput } from './evening';
import { goLink } from './links';
import { addBasis, basisIls, NO_AGOROT, oneBasisIls, type BasisAgorot, type OneBasis } from './money';
import { briefHtml, briefText, type BriefHtmlLine, type BriefHtmlSection } from './render';
import type { BriefContext, BriefLocale, BriefMessage } from './types';

/** AU-12 (A17w) · the bookkeeper's week. Null = the source is off or has nothing: its line is left out. */
export interface WeeklyData {
  /** The Sunday, 'YYYY-MM-DD'. */
  weekStart: string;
  /** Invoices that can be paid, due by Saturday. Totals incl. VAT. */
  toPay: { count: number; agorot: number } | null;
  /** Invoices that can be paid and whose date has passed. */
  overdue: { count: number; agorot: number } | null;
  held: {
    count: number;
    agorot: number;
    decisions: Array<{ role: GapRole; count: number; disputed: BasisAgorot }>;
    reasons: Array<{ kind: WeeklyHoldKind; count: number }>;
  } | null;
  /** A figure of its own: never added to a gap, a claim or a payment. */
  vat: { count: number; agorot: number; nearestDeadline: string } | null;
  claims: { count: number; agorot: number; basis: OneBasis } | null;
}

const REASONS: readonly WeeklyHoldKind[] = [
  'duplicate',
  'pending_link',
  'awaiting_count',
  'awaiting_question',
  'awaiting_review',
  'missing_allocation',
  'note_billed_twice',
  'page_question',
];
const ag = (ils: number) => Math.round(ils * 100);

/** The pay run as the desk shows it; null when the feature is off. */
export async function payRunOf(db: Database, session: MemberSession, now: Date): Promise<PayRunListResult | null> {
  const run = await payRunRouter.createCaller({ db, session }).list({ now });
  return run.enabled ? run : null;
}

/** Pure: the pay-run part of the week, from the desk's own rows. */
export function weeklyPayments(run: PayRunListResult | null, staff: HeldRoles): Pick<WeeklyData, 'toPay' | 'overdue' | 'held'> {
  if (!run) return { toPay: null, overdue: null, held: null };
  // An invoice included in another one is paid there: its ₪ is counted once, at its carrier.
  const rows = run.rows.filter((r) => !r.paidWith);
  const sum = (of: typeof rows) => (of.length ? { count: of.length, agorot: of.reduce((s, r) => s + ag(r.totalInclVat), 0) } : null);
  const heldRows = rows.filter((r) => !r.selectable);
  const held = sum(heldRows);
  const decisions = new Map<GapRole, { count: number; disputed: BasisAgorot }>();
  const reasons = new Map<WeeklyHoldKind, number>();
  for (const r of heldRows) {
    for (const h of r.holds as readonly HoldReason[]) {
      if (h.kind === 'included_in') continue;
      if (h.kind !== 'decision') {
        reasons.set(h.kind, (reasons.get(h.kind) ?? 0) + 1);
        continue;
      }
      // The pay run names the holder already; a gap with no routing it leaves unnamed.
      const role = holderOf(h.waitingFor, staff);
      const e = decisions.get(role) ?? { count: 0, disputed: { ...NO_AGOROT } };
      e.count += 1;
      for (const c of r.claims) {
        if (c.resolutionStatus === 'open' || c.resolutionStatus === 'escalated') {
          e.disputed = addBasis(e.disputed, { ...NO_AGOROT, [c.basis]: ag(c.amount) });
        }
      }
      decisions.set(role, e);
    }
  }
  return {
    toPay: sum(rows.filter((r) => r.selectable && r.bucket === 'this_week')),
    overdue: sum(rows.filter((r) => r.selectable && r.bucket === 'overdue')),
    held: held && {
      ...held,
      decisions: (['owner', 'manager', 'bookkeeper'] as const).flatMap((role) => {
        const e = decisions.get(role);
        return e ? [{ role, ...e }] : [];
      }),
      reasons: REASONS.flatMap((kind) => (reasons.has(kind) ? [{ kind, count: reasons.get(kind)! }] : [])),
    },
  };
}

/** Everything the weekly message says, from the same reads the screens use. Reads only. */
export async function weeklyData(
  db: Database,
  args: { session: MemberSession; settings: unknown; now: Date; weekStart: string; held?: HeldRoles },
): Promise<WeeklyData> {
  const { session, settings, now } = args;
  const rid = session.restaurantId;
  const run = await payRunOf(db, session, now);
  const vat = featureEnabled(settings, 'vatAtRisk') ? await vatAtRisk(db, rid, 'open', { now }) : null;
  const claims = featureEnabled(settings, 'recovery') ? await findOverdue(db, rid, now, chaseOptionsFor(settings)) : null;
  return {
    weekStart: args.weekStart,
    ...weeklyPayments(run, args.held ?? (await heldRolesOf(db, rid))),
    vat:
      vat && vat.count > 0
        ? { count: vat.count, agorot: ag(vat.totalVatAtRisk), nearestDeadline: vat.rows.map((r) => r.deductionDeadline).sort()[0]! }
        : null,
    claims:
      claims && claims.count > 0
        ? { count: claims.count, agorot: claims.totalAgorot, basis: await claimsBasis(db, rid, claims.claimIds) }
        : null,
  };
}

/** 'YYYY-MM-DD' → dd.MM.yyyy. */
export function dayText(day: string): string {
  const [y, m, d] = day.slice(0, 10).split('-');
  return `${d}.${m}.${y}`;
}

/**
 * Pure: the week's message, or null when there is nothing to say about the week itself.
 * `evening` = what that person's 19:00 message would have said, appended last: on a Sunday
 * evening this message replaces that one.
 */
export function weeklyDigest(
  data: WeeklyData,
  ctx: BriefContext & { locale?: BriefLocale; evening?: { lines: readonly BriefHtmlLine[]; sections: readonly BriefHtmlSection[] } },
): BriefMessage | null {
  const locale = ctx.locale ?? 'he';
  const c = briefCopy(locale).weekly;
  const roles = briefCopy(locale).waiting.role;
  const line = (text: string, to: string): BriefHtmlLine => ({
    text,
    href: goLink(ctx.baseUrl, ctx.restaurantId, to),
    linkLabel: c.open,
  });
  const incl = (agorot: number) => basisIls({ ...NO_AGOROT, incl: agorot }, locale) ?? '';
  const lines: BriefHtmlLine[] = [];
  if (data.overdue) lines.push(line(c.overdue(data.overdue.count, incl(data.overdue.agorot)), '/dashboard/approvals/pay-run'));
  if (data.toPay) lines.push(line(c.toPay(data.toPay.count, incl(data.toPay.agorot)), '/dashboard/approvals/pay-run'));
  if (data.held) lines.push(line(c.held(data.held.count, incl(data.held.agorot)), '/dashboard/approvals/pay-run'));
  if (data.vat) {
    const ils = basisIls({ ...NO_AGOROT, vat: data.vat.agorot }, locale) ?? '';
    lines.push(line(c.vat(data.vat.count, ils, dayText(data.vat.nearestDeadline)), '/dashboard/close#vat-at-risk'));
  }
  if (data.claims) {
    lines.push(line(c.claims(data.claims.count, oneBasisIls(data.claims.agorot, data.claims.basis, locale)), DESK_REMINDERS_PATH));
  }
  if (lines.length === 0) return null;
  const sections: BriefHtmlSection[] = [];
  const why: BriefHtmlLine[] = [
    ...(data.held?.decisions ?? []).map((d) => ({ text: c.reasonDecision(roles[d.role], d.count, basisIls(d.disputed, locale)) })),
    ...(data.held?.reasons ?? []).map((r) => ({ text: c.reason[r.kind](r.count) })),
  ];
  if (why.length) sections.push({ title: c.heldTitle, lines: why });
  if (ctx.evening?.lines.length) sections.push({ title: c.eveningTitle, lines: [...ctx.evening.lines] });
  sections.push(...(ctx.evening?.sections ?? []));
  return {
    subject: c.subject(dayText(data.weekStart)),
    text: briefText(c.heading, lines, sections),
    html: briefHtml({ locale, preview: lines[0]!.text, heading: c.heading, lines, sections }),
    deepLink: lines[0]!.href!,
    dedupeSuffix: data.weekStart,
    automationId: 'A17w',
  };
}

/** Pure: the evening part of the weekly message, without the two lines the week already says in full. */
export function weeklyEvening(input: EveningInput): { lines: BriefHtmlLine[]; sections: readonly BriefHtmlSection[] } {
  return { lines: eveningLines({ ...input, dueSoonHeld: null, noReplyClaims: null }).lines, sections: input.sections ?? [] };
}

/** Who gets the week: the restaurant's own bookkeepers. */
export const WEEKLY_ROLES: readonly UserRole[] = ['bookkeeper'];
