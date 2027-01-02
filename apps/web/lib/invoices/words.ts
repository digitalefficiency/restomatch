import type { Locale } from '@/lib/i18n/config';
import { formatPercent } from '@/lib/i18n/format';
import { approvals } from '@/lib/i18n/messages/approvals';
import { createTranslator, type MessageKey, type Translator } from '@/lib/i18n/translate';
import { invoices } from '@/lib/i18n/messages/invoices';
import { formatIls } from '@/lib/money';
import { ddmmyyyy } from './state';
import type {
  AgorotByBasis,
  DecisionRecord,
  DecisionResult,
  GapReason,
  GapRole,
  GapSeverity,
  HistoryActor,
  PassedOn,
  PayBy,
  QueueRow,
  VatBasis,
  WaiveReasonCode,
} from './types';

/**
 * INV-00 · the words every screen of the invoices area shares (SPEC §2.2): with whom a gap
 * is, since when, why, what was decided and by which role. Pure: the server returns
 * structures (`./types.ts`), this module words them from `messages/invoices/gap.ts`, and no
 * screen writes a role word or a rule phrase of its own. Every function that words a wait or
 * a day takes "now" and the restaurant's zone (`timeZone`, carried by the payload: the list,
 * the invoice, `invoices.holding` entries, `approvals.queueSummary`). Every ₪ goes through
 * `formatIls()`.
 */

/** The three forms of a role word: "בעלים" · "הבעלים" · "לבעלים". */
export type RoleForm = 'bare' | 'the' | 'to';

/** What the line about one gap needs: the list's `holding`, or a queue row through `gapOfQueueRow()`. */
export interface GapLineInput {
  /** The role the gap waits for. */
  role: GapRole;
  /** Routed to the viewer's own role ("אצלכם"); never for a gap with no routed role. */
  mine: boolean;
  /** The owner's and management's alike: the line names both, for everyone. */
  shared?: boolean;
  /** When its wait started (the pass-on, else the gap row's creation). */
  since: Date;
  reason: GapReason;
  passedOn: PassedOn | null;
}

/**
 * The zone the server counts in when a restaurant stores none (`DEFAULT_AREA_TIME_ZONE`). A
 * screen passes the payload's `timeZone`; no function here falls back to this by itself.
 */
export const AREA_TIME_ZONE = 'Asia/Jerusalem';

type InvoicesT = Translator<(typeof invoices)['he']>;
const translators = new Map<Locale, InvoicesT>();
function tr(locale: Locale): InvoicesT {
  let t = translators.get(locale);
  if (!t) {
    t = createTranslator(locale, invoices);
    translators.set(locale, t);
  }
  return t;
}

/** The desk's own labels (`messages/approvals`): the reason codes and the frozen `decision.reviewedDone`. */
type ApprovalsMessages = (typeof approvals)['he'];
type ApprovalsT = Translator<ApprovalsMessages>;
const approvalsTranslators = new Map<Locale, ApprovalsT>();
function trApprovals(locale: Locale): ApprovalsT {
  let t = approvalsTranslators.get(locale);
  if (!t) {
    t = createTranslator(locale, approvals);
    approvalsTranslators.set(locale, t);
  }
  return t;
}

/**
 * The desk's label of each waive reason code (`messages/approvals`, INV-04's group): a code with
 * no label maps to null. A new code on the server fails the type check here until it is mapped.
 */
const REASON_CODE_LABEL: Readonly<Record<WaiveReasonCode, MessageKey<ApprovalsMessages> | null>> = {
  price_agreed: 'reasons.price_agreed',
  promo_missing: 'reasons.promo_missing',
  received_actual: 'reasons.received_actual',
  arrives_later: 'reasons.arrives_later',
  credited_elsewhere: 'reasons.credited_elsewhere',
  not_duplicate: 'reasons.not_duplicate',
  negligible: 'reasons.negligible',
  rule_wrong: 'reasons.rule_wrong',
  ordered_by_phone: 'reasons.ordered_by_phone',
  standing_service: 'reasons.standing_service',
  reviewed: 'decision.reviewedDone',
  other: 'reasons.other',
};

/** The result words of each decision (the desk's vocabulary); a waived duplicate is paid as billed. */
const RESULT_KEY: Readonly<Record<DecisionResult, MessageKey<(typeof invoices)['he']>>> = {
  credit: 'gap.result.credit',
  as_billed: 'gap.result.asBilled',
  duplicate_held: 'gap.result.duplicateHeld',
  not_duplicate: 'gap.result.asBilled',
  reviewed: 'gap.result.reviewed',
};

const DAY_MS = 86_400_000;
const dayFormatters = new Map<string, Intl.DateTimeFormat>();

/**
 * The calendar day of `at` in `timeZone`, as a whole number of days since 1970-01-01. A page
 * that passes a payload through JSON gets its Dates back as ISO strings; they are read the same.
 */
function dayNumberIn(at: Date | string, timeZone: string): number {
  let f = dayFormatters.get(timeZone);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' });
    dayFormatters.set(timeZone, f);
  }
  const parts = f.formatToParts(at instanceof Date ? at : new Date(at));
  const part = (type: Intl.DateTimeFormatPartTypes) => Number(parts.find((p) => p.type === type)?.value);
  return Math.round(Date.UTC(part('year'), part('month') - 1, part('day')) / DAY_MS);
}

/** Signed whole calendar days from `from` to `to` in `timeZone`. */
function calendarDaysBetween(from: Date | string, to: Date | string, timeZone: string): number {
  return dayNumberIn(to, timeZone) - dayNumberIn(from, timeZone);
}

/** ₪ of integer agorot, through `formatIls()`: always to the agora ("₪38.70"), or whole shekels without agorot ("₪50"). */
function ils(agorot: number, locale: Locale, wholeWithoutAgorot = false): string {
  const whole = wholeWithoutAgorot && agorot % 100 === 0;
  return formatIls(agorot / 100, { maximumFractionDigits: whole ? 0 : 2, locale });
}

/** A role word in one of its three forms ("בעלים", "הבעלים", "לבעלים"). */
export function roleWord(role: GapRole, form: RoleForm, locale: Locale): string {
  return tr(locale)(`gap.role.${role}.${form}`);
}

/** With whom a gap is: "אצלכם" when it is routed to the viewer's role, else "אצל הבעלים" / "אצל הניהול" / "אצל הנהלת החשבונות". */
export function withWhom(gap: { role: GapRole; mine: boolean }, locale: Locale): string {
  return tr(locale)(gap.mine ? 'gap.who.mine' : `gap.who.${gap.role}`);
}

/**
 * The line-input of a queue row (`approvals.myQueue`) for `viewer`: the same words as the list's
 * `holding`. Whose the gap is comes from the server (`routing`: the owner's when nobody holds the
 * routed role), never from `requiredRole`. A row with no routed role (`waitingOn: 'unrouted'`) is
 * nobody's own, as `holding` returns it ("אצל הניהול" for every viewer, where there is a manager).
 */
export function gapOfQueueRow(row: QueueRow, viewer: GapRole): GapLineInput {
  return {
    role: row.routing,
    mine: row.waitingOn === viewer,
    shared: row.shared,
    since: row.passedOn?.at ?? row.createdAt,
    reason: row.reason,
    passedOn: row.passedOn,
  };
}

/** Whole days from `since` to `now` on the restaurant's calendar (`timeZone`; 0 on the same day). */
export function waitDays(since: Date, now: Date, timeZone: string): number {
  // A start after "now" (a clock a little ahead) has waited no day yet.
  return Math.max(0, calendarDaysBetween(since, now, timeZone));
}

/** How long a gap has waited: "מהיום" on its first day (or the day it was passed on), else "יום אחד" / "יומיים" / "N ימים". */
export function waitText(since: Date, now: Date, locale: Locale, timeZone: string): string {
  const days = waitDays(since, now, timeZone);
  return days === 0 ? tr(locale)('gap.wait.today') : tr(locale)('gap.wait.days', { days });
}

/**
 * Why a gap is with its role, as the approved phrase without "כי" (SPEC §2.2), or null when
 * the owner has not read a phrase for its rule, or its numbers are not proven. When `passedOn`
 * is set, the reason is the pass-on phrase (approved for a gap the manager passed on, with
 * its `waitedDays`) or null, never the rule's phrase: the rule's phrase belongs to the first
 * routing (the history's `routed` event).
 */
export function reasonText(gap: { reason: GapReason; passedOn: PassedOn | null }, locale: Locale): string | null {
  const t = tr(locale);
  const p = gap.passedOn;
  if (p) {
    // The approved phrase names the manager and the days the gap waited before. A pass-on by
    // another role, one carried through a re-match, or one on the gap's first day prints none.
    const days = p.waitedDays;
    return p.byRole === 'manager' && !p.carried && days != null && Number.isFinite(days) && days > 0
      ? t('gap.reason.passedOnByManager', { days })
      : null;
  }
  const r = gap.reason;
  switch (r.kind) {
    case 'billed_over_received':
      return t('gap.reason.billedOverReceived');
    case 'price_rise':
      return r.blockPricePercent != null && Number.isFinite(r.blockPricePercent)
        ? t('gap.reason.priceRise', { percent: formatPercent(r.blockPricePercent, locale) })
        : null;
    case 'medium':
      return r.bandAgorot != null
        ? t('gap.reason.mediumBand', { min: ils(r.bandAgorot.min, locale, true), max: ils(r.bandAgorot.max, locale, true) })
        : null;
    // No phrase the owner read yet (SPEC §8, points 4 and 18): with whom and how long only.
    case 'duplicate':
    case 'large_without_order':
    case 'unordered_item':
    case 'blocking':
    case 'large':
    case 'fallback':
    case 'other':
      return null;
    default: {
      const unworded: never = r.kind;
      void unworded;
      return null;
    }
  }
}

/** The full line: "אצלכם 10 ימים, כי חיוב על יותר ממה שהתקבל חוסם תשלום." or, with no phrase, "אצל הבעלים 4 ימים." */
export function gapLine(gap: GapLineInput, now: Date, locale: Locale, timeZone: string): string {
  const t = tr(locale);
  const who = gap.shared ? t('gap.either.who') : withWhom(gap, locale);
  const days = waitDays(gap.since, now, timeZone);
  const reason = reasonText(gap, locale);
  if (days === 0) return reason ? t('gap.line.today', { who, reason }) : t('gap.line.todayPlain', { who });
  const wait = t('gap.wait.days', { days });
  return reason ? t('gap.line.days', { who, wait, reason }) : t('gap.line.daysPlain', { who, wait });
}

/** A gap's level: "חוסם תשלום" or "אזהרה". */
export function levelText(severity: GapSeverity, locale: Locale): string {
  return tr(locale)(`gap.level.${severity}`);
}

/** A decision's result ("נוסף לבקשת הזיכוי", "שולם כפי שחויב"), or null for a result with no approved words. */
export function resultText(result: DecisionResult, locale: Locale): string | null {
  const key = RESULT_KEY[result];
  return key ? tr(locale)(key) : null;
}

/**
 * Beside the gap's amount: "הפער: שולם כפי שחויב" / "הפער: נוסף לבקשת הזיכוי" (the amount is the
 * gap's; nothing records a payment). The owner read the prefix with these two results (a waived
 * duplicate reads as billed); a held copy and a gap marked as checked keep the desk's own words.
 */
export function gapResultText(result: DecisionResult, locale: Locale): string | null {
  const words = resultText(result, locale);
  if (!words) return null;
  return result === 'credit' || result === 'as_billed' || result === 'not_duplicate'
    ? tr(locale)('gap.gapResult', { result: words })
    : words;
}

/** A decision as a history line: "נוסף לבקשת הזיכוי, ₪38.70 לפני מע״מ" / "הפער של ₪38.70 לפני מע״מ נסגר, שולם כפי שחויב". */
export function decisionLine(decision: DecisionRecord, locale: Locale): string | null {
  const t = tr(locale);
  // A decision with no ₪ (a gap marked as checked, or no amount recorded) prints no amount: never "₪0".
  if (decision.amountAgorot > 0) {
    const amount = amountText(decision.amountAgorot, decision.basis, locale);
    if (decision.result === 'credit') return t('gap.history.credit', { amount });
    if (decision.result === 'as_billed' || decision.result === 'not_duplicate') return t('gap.history.asBilled', { amount });
  }
  return resultText(decision.result, locale);
}

/** Who decided, as a role: "בעלים", or "בעלים, במקום הניהול" when the owner decided another role's gap. */
export function decidedByText(decision: DecisionRecord, locale: Locale): string | null {
  if (!decision.role) return null;
  const by = roleWord(decision.role, 'bare', locale);
  return decision.inPlaceOf && decision.inPlaceOf !== decision.role
    ? tr(locale)('gap.decided.inPlaceOf', { role: by, other: roleWord(decision.inPlaceOf, 'the', locale) })
    : by;
}

/** "הוחלט היום" when it was decided on `now`'s day (in `timeZone`); on an earlier day the date itself (dd.MM.yyyy). */
export function decidedWhenText(decision: DecisionRecord, now: Date, locale: Locale, timeZone: string): string {
  return calendarDaysBetween(decision.at, now, timeZone) === 0
    ? tr(locale)('gap.decided.today')
    : ddmmyyyy(decision.at, locale, timeZone);
}

/**
 * The reason a person gave: the words they typed, else the desk's label of the reason code
 * (`messages/approvals` `reasons.*`, INV-04's group: its keys must stay; 'reviewed' reads the
 * frozen `decision.reviewedDone`); null when none.
 */
export const decisionReasonText = (decision: DecisionRecord, locale: Locale): string | null => waiveReasonText(decision, locale);

/** The same for a release of a consolidated invoice, which is no decision on a gap. */
export function waiveReasonText(decision: Pick<DecisionRecord, 'reasonCode' | 'reasonText'>, locale: Locale): string | null {
  const typed = decision.reasonText?.trim();
  if (typed) return typed;
  if (decision.reasonCode == null) return null;
  const key = REASON_CODE_LABEL[decision.reasonCode];
  return key ? trApprovals(locale)(key) : null;
}

/** After the owner decided another role's gap: "החלטתם במקום הניהול". */
export function youDecidedInPlaceOf(role: GapRole, locale: Locale): string {
  return tr(locale)('gap.decided.youInPlaceOf', { role: roleWord(role, 'the', locale) });
}

/** The note on another role's group or gap the viewer may not decide: "לקריאה בלבד". */
export function readOnlyText(locale: Locale): string {
  return tr(locale)('gap.note.readOnly');
}

/** The note beside the action when the owner looks at another role's gap: "גם אתם רשאים להחליט". */
export function mayDecideTooText(locale: Locale): string {
  return tr(locale)('gap.note.mayDecideToo');
}

/**
 * For a role that may not decide: "ההחלטה אצל הבעלים, ואין צורך בפעולה מצדכם." (`full`), or
 * "ההחלטה אצל הבעלים." (`short`; `shared`: "אצל הבעלים או הניהול"; the list's summary and the foot of the whole-screen document).
 */
export function notYoursText(role: GapRole, form: 'full' | 'short', locale: Locale, shared = false): string {
  const who = shared ? tr(locale)('gap.either.the') : roleWord(role, 'the', locale);
  return tr(locale)(form === 'full' ? 'gap.notYours.full' : 'gap.notYours.short', { role: who });
}

/** An invoice that waits to be linked: "מחכה לשיוך להזמנה", or "השיוך לתעודות המשלוח עוד לא פעיל" for a consolidated invoice (no full stop: a screen adds it in a sentence). */
/** `releases`: consolidated invoices are released for payment here (the feature `consolidatedMatch`). */
export function awaitingLinkText(consolidated: boolean, locale: Locale, releases = false): string {
  return tr(locale)(consolidated ? (releases ? 'gap.link.release' : 'gap.link.deliveryNotes') : 'gap.link.order');
}

/** Whole days from `now`'s day to the pay-by day (`payBy.date`, 'YYYY-MM-DD'): 0 on the day, negative when late. */
export function payByDaysLeft(payBy: PayBy, now: Date, timeZone: string): number {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(payBy.date);
  if (!m) return Number.NaN;
  const due = Math.round(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])) / DAY_MS);
  return due - dayNumberIn(now, timeZone);
}

/**
 * The quiet remainder after a due date (SPEC §2.3): "נותרו N ימים" ("נותר יום אחד"), "היום
 * האחרון" on the day itself, and "באיחור" once the server says so (`payBy.late`, the pay run's
 * own rule); never an alarm colour. Null when `payBy` is null, when the day passed only on this
 * clock (a page left open since the last day), and for a paid invoice (the screen does not call
 * it). Days on the restaurant's calendar (`timeZone`).
 */
export function payByRemainderText(payBy: PayBy | null, now: Date, locale: Locale, timeZone: string): string | null {
  if (!payBy) return null;
  if (payBy.late) return tr(locale)('gap.payBy.late');
  const days = payByDaysLeft(payBy, now, timeZone);
  if (!Number.isFinite(days) || days < 0) return null;
  return days === 0 ? tr(locale)('gap.payBy.lastDay') : tr(locale)('gap.payBy.left', { days });
}

/**
 * The role beside an act of an invoice's story (SPEC §4.8): a role word ("בעלים", "ניהול",
 * "הנהלת חשבונות", "קבלת סחורה", "מטבח"), "המערכת" for what the product did, or null when
 * the product does not record who did it.
 */
export function actorText(by: HistoryActor, locale: Locale): string | null {
  switch (by) {
    case null:
      return null;
    case 'owner':
    case 'manager':
    case 'bookkeeper':
      return roleWord(by, 'bare', locale);
    case 'receiver':
    case 'chef':
    case 'system':
      return tr(locale)(`gap.actor.${by}`);
    default: {
      const unworded: never = by;
      void unworded;
      return null;
    }
  }
}

/** "פער אחד" / "N פערים". */
export function countGapsText(count: number, locale: Locale): string {
  return tr(locale)('gap.count.gaps', { count });
}

/** "חשבונית אחת" / "N חשבוניות". */
export function countInvoicesText(count: number, locale: Locale): string {
  return tr(locale)('gap.count.invoices', { count });
}

/** The VAT basis an amount is on: "לפני מע״מ", "כולל מע״מ", or "מע״מ" (a VAT mismatch is the VAT itself). */
export function basisText(basis: VatBasis, locale: Locale): string {
  return tr(locale)(`gap.basis.${basis}`);
}

/** The VAT bases in the order an amount on several bases is printed: before VAT first. */
const BASIS_ORDER = ['excl', 'incl', 'vat'] as const satisfies ReadonlyArray<VatBasis>;

/**
 * Open ₪ on all its bases: each non-zero part with its own basis, before VAT first ("₪143.50
 * לפני מע״מ · ₪1,170.00 כולל מע״מ"); null when all three are 0 (never "₪0").
 */
export function openAmountText(open: AgorotByBasis, locale: Locale): string | null {
  const parts = BASIS_ORDER.filter((b) => open[b] !== 0).map((b) => amountText(open[b], b, locale));
  return parts.length > 0 ? parts.join(' · ') : null;
}

/** "פער של ₪38.70 לפני מע״מ" / "פערים של ₪143.50 לפני מע״מ" (and the parts on other bases); null with no ₪. */
export function gapsOfText(count: number, open: AgorotByBasis, locale: Locale): string | null {
  const amount = openAmountText(open, locale);
  return amount ? tr(locale)('gap.gapsOf', { count, amount }) : null;
}

/** An amount with its basis, from integer agorot: "₪38.70 לפני מע״מ" (through `formatIls()`). */
export function amountText(agorot: number, basis: VatBasis, locale: Locale): string {
  return tr(locale)('gap.amount', { amount: ils(agorot, locale), basis: basisText(basis, locale) });
}
