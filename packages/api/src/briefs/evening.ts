import { intakeOldestHours, type IntakeAttention } from '../ingest/attention';
import { briefCopy } from './copy';
import { goLink } from './links';
import { gapsIls, oneBasisIls, type BasisAgorot, type OneBasis } from './money';
import { briefHtml, briefText, type BriefHtmlLine, type BriefHtmlSection } from './render';
import type { BriefContext, BriefMessage } from './types';

/** Only finance roles get the evening digest; the chef and the receiver never do. */
export type EveningRole = 'owner' | 'manager' | 'bookkeeper';
export const EVENING_ROLES: readonly EveningRole[] = ['owner', 'manager', 'bookkeeper'];

/**
 * A7 · the 19:00 decision digest, one per person. Every figure is optional: a source that is off
 * or absent is passed as `null/undefined` and its line is omitted — never shown as 0.
 * ₪ comes ONLY from `awaitingDecision` (G-12), AU-03's claims and the day's findings, in integer
 * agorot and with its VAT basis; the bases are never added together.
 */
export interface EveningInput extends BriefContext {
  role: EveningRole | (string & {});
  ilDate: string;
  /** How many days the found gaps and the open receipts are of (`eveningDays`); 1 when left out. */
  days?: number;
  /** G-12 `awaitingDecision`, the rows this person decides; `priced` = those the ₪ is made of. */
  awaiting?: { count: number; priced: number; agorot: BasisAgorot; oldestDays: number } | null;
  /** Gaps with no routed role (in nobody's own list); owner and manager. */
  unrouted?: { count: number; priced: number; agorot: BasisAgorot } | null;
  /** Invoices whose gaps wait for an order link: no ₪ yet; owner and manager. */
  pendingLink?: { count: number } | null;
  /** Found in the message's days (`endOfDayFigures`); owner and manager. */
  caughtToday?: { count: number; agorot: number; basis: OneBasis } | null;
  /** `payRun.list`: held invoices that fall due within 2 days, or already did. */
  dueSoonHeld?: { count: number } | null;
  /** `goods_receipts.status = 'pending'` created in the message's days. No ₪. */
  openReceiptsToday?: { count: number } | null;
  /** AU-03 `findOverdue`: credit requests waiting 7+ days, answered or not. Count + ₪ only, no supplier list. */
  noReplyClaims?: { count: number; agorot: number; basis: OneBasis } | null;
  /** `eveningIntake(await intakeAttention(…), now)` (AU-02; owner/manager only). */
  intake?: { count: number; oldestHours: number } | null;
  /** AU-12: what waited a day, and the owner's notice (`waitingSections`). */
  sections?: readonly BriefHtmlSection[];
}

/** AU-02's read as the digest's line; null when no document waits (the line is then left out). */
export function eveningIntake(a: IntakeAttention, now: Date): NonNullable<EveningInput['intake']> | null {
  return a.needsReview.count > 0 ? { count: a.needsReview.count, oldestHours: intakeOldestHours(a, now) } : null;
}

/**
 * Pure: the lines, and whether they are worth a message by themselves. A day is quiet when all
 * there is to say carries no ₪ yet (review-only gaps, invoices waiting for an order link): such
 * lines join a message and never make one. After a day their reminder does.
 */
export function eveningLines(input: EveningInput): { lines: BriefHtmlLine[]; waiting: number; news: boolean } {
  const locale = input.locale ?? 'he';
  const c = briefCopy(locale).evening;
  const days = input.days ?? 1;
  const lines: BriefHtmlLine[] = [];
  let news = false;
  const add = (text: string, to: string, isNews = true) => {
    lines.push({ text, href: goLink(input.baseUrl, input.restaurantId, to), linkLabel: c.open });
    news ||= isNews;
  };
  const a = input.awaiting;
  if (a && a.count > 0) {
    const ils = gapsIls(a.count, a.priced, a.agorot, locale);
    add(c.awaiting(a.count, ils, a.oldestDays), '/dashboard/approvals', ils != null);
  }
  if (input.unrouted && input.unrouted.count > 0) {
    const ils = gapsIls(input.unrouted.count, input.unrouted.priced, input.unrouted.agorot, locale);
    add(c.unrouted(input.unrouted.count, ils), '/dashboard/approvals', ils != null);
  }
  if (input.pendingLink && input.pendingLink.count > 0) add(c.pendingLink(input.pendingLink.count), '/dashboard/approvals', false);
  if (input.dueSoonHeld && input.dueSoonHeld.count > 0) add(c.dueSoonHeld(input.dueSoonHeld.count), '/dashboard/invoices');
  if (input.openReceiptsToday && input.openReceiptsToday.count > 0) {
    add(c.openReceiptsToday(input.openReceiptsToday.count, days), '/dashboard/receiving');
  }
  const o = input.noReplyClaims;
  if (o && o.count > 0) add(c.noReplyClaims(o.count, oneBasisIls(o.agorot, o.basis, locale)), '/dashboard/recovery');
  const i = input.intake;
  if (i && i.count > 0 && input.role !== 'bookkeeper') add(c.intake(i.count, i.oldestHours), '/dashboard/inbox');
  const waiting = lines.length;
  // What was found is news, not something that waits: last, and never in the subject's count.
  const t = input.caughtToday;
  if (t && t.count > 0 && t.agorot > 0) add(c.caughtToday(t.count, oneBasisIls(t.agorot, t.basis, locale), days), '/dashboard/approvals');
  return { lines, waiting, news };
}

export function eveningBrief(input: EveningInput): BriefMessage | null {
  if (!(EVENING_ROLES as readonly string[]).includes(input.role)) return null;
  const locale = input.locale ?? 'he';
  const c = briefCopy(locale).evening;
  const sections = input.sections ?? [];
  const { lines, waiting, news } = eveningLines(input);
  if (!news && sections.length === 0) return null; // quiet day → no message
  const deepLink = lines[0]?.href ?? sections[0]?.lines[0]?.href ?? goLink(input.baseUrl, input.restaurantId, '/dashboard/approvals');
  const count = waiting + sections.length;
  const a = input.awaiting;
  const ils = a && a.count > 0 ? gapsIls(a.count, a.priced, a.agorot, locale) : null;
  const subject = a && ils ? c.awaitingSubject(a.count, ils) : count > 0 ? c.subject(count) : c.caughtSubject(input.caughtToday!.count, input.days ?? 1);
  const heading = count > 0 ? c.heading : c.newsHeading;
  const text = briefText(heading, lines, sections);
  const html = briefHtml({ locale, preview: lines[0]?.text ?? sections[0]!.title, heading, lines, sections });
  return { subject, text, html, deepLink, dedupeSuffix: input.ilDate, automationId: 'A7' };
}
