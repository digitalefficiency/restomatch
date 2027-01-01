import { qtyOverKindOf, units4 } from '@/app/dashboard/approvals/desk-facts';
import { itemName } from '@/app/dashboard/approvals/desk-text';
import { discrepancyLabel } from '@/app/dashboard/approvals/vocab';
import { approvals } from '@/lib/i18n/messages/approvals';
import { invoices } from '@/lib/i18n/messages/invoices';
import { createTranslator } from '@/lib/i18n/translate';
import { placeName } from '@/lib/invoices/places';
import type { AgorotByBasis, DecisionRecord, Holding, InvoiceDetail, QueueRow, VatBasis } from '@/lib/invoices/types';
import {
  decidedByText,
  decidedWhenText,
  decisionReasonText,
  gapLine,
  gapOfQueueRow,
  gapsOfText,
  notYoursText,
  openAmountText,
  resultText,
} from '@/lib/invoices/words';
import { onlyToLink } from './gaps';
import { deskHref, pageQuestionHref } from './links';
import type { RegisterRow, RowContext } from './model';
import { gapLinesOf, gapLinesText } from './summary-lines';

/**
 * INV-02 · what the summary of a row says (SPEC §3.7), read-only: with whom its gap is and why, the
 * gap and its two calculation lines, what was decided, or what the invoice waits for. The row's own
 * facts are said at once; what needs `invoices.detail` or `approvals.myQueue` says so while it is
 * read and when it could not be, and nothing is claimed before it is known. Pure.
 */

/** What a read gave: its data, or why there is none yet. */
export type Read<T> = T | 'loading' | 'failed';

type Finding = Pick<InvoiceDetail['headerFindings'][number], 'id' | 'decision'>;
/** `invoices.detail` of the open row: the fields the summary reads. */
export type SummaryDetail = Pick<InvoiceDetail, 'match' | 'payment'> & {
  lines: readonly (Pick<InvoiceDetail['lines'][number], 'qtyReceived' | 'notCounted'> & { findings: readonly Finding[] })[];
  headerFindings: readonly Finding[];
};

export type StoryAction =
  /** "להחלטה": the approvals desk, open on the gap. */
  | { kind: 'decide'; href: string }
  /** "למסך האישורים": the same address, for a gap that can only be linked there (`onlyToLink`). */
  | { kind: 'desk'; href: string }
  /** "להחלטה על העמוד": a page of the invoice is open in the inbox, so its gaps cannot be decided yet. */
  | { kind: 'page'; href: string }
  /** "ההחלטה אצל הבעלים.": the viewer may not decide. */
  | { kind: 'theirs'; text: string };

/** One line, in parts the screen joins with " · " (each part stands on its own: a person's words may be in any language). */
export interface NoteLine {
  parts: readonly string[];
  /** The result of a decision, the first part. When it was decided and by whom is the next line. */
  result?: true;
}

export interface Story {
  /** An open gap: "אצלכם 10 ימים, כי …". */
  line: string | null;
  /** The gap's kind and its item: "חיוב על יותר ממה שהתקבל · עגבניות שרי". */
  about: { kind: string; item: string | null } | null;
  /** The two calculation lines, then all of the invoice's open gaps when there are more. */
  figures: string[];
  /** What was decided, what the invoice waits for, or that nothing is open. */
  notes: NoteLine[];
  action: StoryAction | null;
  /** Part of the story is still being read, or could not be read. */
  missing: 'loading' | 'failed' | null;
}

export interface StoryInput {
  row: RegisterRow;
  ctx: RowContext;
  /** `approvals.myQueue({ scope: 'all', invoiceIds: [row.id] })`. */
  queue: Read<readonly QueueRow[]>;
  detail: Read<SummaryDetail>;
  /** The list itself is being read again: what the row says may be about to change. */
  reading?: boolean;
}

const EMPTY: Readonly<Story> = Object.freeze({ line: null, about: null, figures: [], notes: [], action: null, missing: null });
const BASES = ['excl', 'incl', 'vat'] as const satisfies ReadonlyArray<VatBasis>;
const onBasis = (basis: VatBasis, agorot: number): AgorotByBasis => ({ excl: 0, incl: 0, vat: 0, [basis]: agorot });
const isText = (s: string | null | undefined): s is string => s != null && s !== '';
const said = (...parts: string[]): NoteLine => ({ parts });

/** The gap the summary shows: the one "להחלטה" opens, else the one the row's words are about. */
export function shownGapId(holding: Pick<Holding, 'decideGapId' | 'leadingGapId'>): string {
  return holding.decideGapId ?? holding.leadingGapId;
}

/**
 * What an invoice that is not linked waits for. A failed read, a read with no lines and a held check
 * share the state `awaiting_link` (`invoices.needsLines` tells them apart), and so does an open
 * product question: then the state word alone stands, and no sentence about linking is printed.
 */
function waitingNotes({ row, ctx, detail }: StoryInput): Pick<Story, 'notes' | 'missing'> {
  if (row.creditNote) return { notes: [], missing: null }; // its state's word says what it waits for
  const t = createTranslator(ctx.locale, invoices);
  const unread = ctx.unread[row.id];
  if (unread) return { notes: [said(t(`needsLines.reason.${unread}`))], missing: null };
  if (detail === 'loading' || detail === 'failed') return { notes: [], missing: detail };
  if (!detail.payment?.reasons.includes('pending_link')) return { notes: [], missing: null };
  // The month's spend leaves an unlinked invoice out; the leak does not when it already has a gap.
  const outside = row.gapAgorot === 0 ? [t('list.summary.notCounted')] : [];
  const sentences = row.consolidated
    ? [t('list.summary.consolidated'), t(ctx.releases ? 'list.summary.consolidatedRelease' : 'list.summary.consolidatedNote'), ...outside]
    : [t('list.summary.waitOrder'), ...outside];
  return { notes: sentences.map((sentence) => said(sentence)), missing: null };
}

function actionOf(row: RegisterRow, holding: Holding, pageOpen: boolean, ctx: RowContext): StoryAction {
  if (holding.decideGapId == null) return { kind: 'theirs', text: notYoursText(holding.role, 'short', ctx.locale, holding.shared) };
  if (pageOpen) return { kind: 'page', href: pageQuestionHref(row.id) };
  return { kind: onlyToLink(row) ? 'desk' : 'decide', href: deskHref(row.id, holding.decideGapId) };
}

function gapStory(input: StoryInput, holding: Holding): Story {
  const { row, ctx, queue, detail } = input;
  const { locale, now, timeZone, viewer } = ctx;
  const id = shownGapId(holding);
  const waits = row.state === 'awaiting_link' ? waitingNotes(input) : { notes: [], missing: null };
  // What was already decided on the invoice's other gaps is said too: the row's gap is both parts.
  const unanswered = typeof detail === 'string' ? detail : null;
  const notes = [...waits.notes, ...(typeof detail === 'string' ? [] : decidedNotes(decisionsOf(detail), ctx))];
  const unsaid = (row.lastDecision && unanswered) ?? waits.missing;
  // The row's own words are about its leading gap; another gap's wait for the queue.
  const known = id === holding.leadingGapId ? gapLine(holding, now, locale, timeZone) : null;
  const gap = typeof queue === 'string' ? undefined : queue.find((g) => g.id === id);
  if (!gap) {
    return {
      ...EMPTY,
      line: known,
      notes,
      action: actionOf(row, holding, row.pageQuestionOpen, ctx),
      // A queue without the gap (decided a moment ago) leaves the kind and the figures unsaid too, until the row is as new.
      missing: typeof queue === 'string' ? queue : (unsaid ?? (input.reading ? 'loading' : 'failed')),
    };
  }

  const t = createTranslator(locale, approvals);
  // Only "received 0" needs the detail: was the line counted at all?
  const asksDetail = qtyOverKindOf(gap) === '5b' && units4(gap.expectedValue) === 0n;
  const line = typeof detail === 'string' ? undefined : detail.lines.find((l) => l.findings.some((f) => f.id === gap.id));
  const loading = asksDetail && detail === 'loading';
  const calc = gapLinesText(gapLinesOf(gap, line?.notCounted ?? null), locale);
  // One gap is shown. That more are open is said too, with the ₪ of them all when it is not the one shown.
  const shown = onBasis(gap.claimBasis, gap.claimed ? 0 : gap.claimAgorot);
  const isAll = BASES.every((b) => shown[b] === holding.openAgorot[b]);
  const all =
    holding.openCount > 1
      ? [
          createTranslator(locale, invoices)('list.places.openCount', { count: holding.openCount }),
          isAll ? null : openAmountText(holding.openAgorot, locale),
        ]
          .filter(isText)
          .join(' · ')
      : null;
  // An arrival with no order has no item, and its name only repeats that the invoice waits for one:
  // it is not printed for the moment before that sentence either. And "חשבונית כפולה" would say as a
  // fact what the state above it says as a question, "כפולה אפשרית".
  const repeats =
    (gap.type === 'UNORDERED_ARRIVAL' && (waits.notes.length > 0 || waits.missing === 'loading')) ||
    (gap.type === 'DUPLICATE_INVOICE' && row.state === 'held_duplicate');
  return {
    line: gapLine(gapOfQueueRow(gap, viewer), now, locale, timeZone),
    about: repeats ? null : { kind: discrepancyLabel(t, gap.type), item: itemName(locale, gap) || null },
    figures: loading ? [] : [calc.first, calc.second, all].filter(isText),
    notes,
    action: actionOf(row, holding, row.pageQuestionOpen || gap.pageQuestion, ctx),
    missing: (asksDetail && unanswered) || unsaid,
  };
}

/** Every decision on the invoice's gaps, the last one first (the row carries only the last). */
function decisionsOf(detail: SummaryDetail): DecisionRecord[] {
  return [...detail.lines.flatMap((l) => l.findings), ...detail.headerFindings]
    .flatMap((f) => (f.decision ? [f.decision] : []))
    .sort((a, b) => new Date(b.at).getTime() - new Date(a.at).getTime());
}

/**
 * "נוסף לבקשת הזיכוי · ₪38.70 לפני מע״מ" and "הוחלט היום · בעלים · סוכם עם הספק". Decisions that share
 * all of it (the result, the day, the role, the reason) are said once, their ₪ added up by VAT basis;
 * anything that differs is said apart, so no day and no role is said of ₪ it is not true for.
 */
function decidedNotes(decisions: readonly DecisionRecord[], { locale, now, timeZone }: RowContext): NoteLine[] {
  const t = createTranslator(locale, invoices);
  const alike = new Map<string, { of: DecisionRecord; count: number; agorot: AgorotByBasis; second: string[] }>();
  for (const decision of decisions) {
    const reason = decision.result === 'reviewed' ? null : decisionReasonText(decision, locale);
    const second = [decidedWhenText(decision, now, locale, timeZone), decidedByText(decision, locale), reason].filter(isText);
    const key = JSON.stringify([decision.result, ...second]);
    const same = alike.get(key) ?? { of: decision, count: 0, agorot: onBasis('excl', 0), second };
    same.count += 1;
    same.agorot[decision.basis] += decision.amountAgorot;
    alike.set(key, same);
  }
  return [...alike.values()].flatMap(({ of, count, agorot, second }) => {
    const closed = of.result === 'as_billed' || of.result === 'not_duplicate';
    const result = closed ? t('list.summary.asBilled') : resultText(of.result, locale);
    // The money of a gap closed as billed stayed with the supplier: "פער של", never the amount alone.
    // "Not a duplicate" had no gap: its ₪ is the invoice's own total.
    const amount =
      of.result === 'not_duplicate'
        ? null
        : closed
          ? gapsOfText(count, agorot, locale)
          : openAmountText(agorot, locale);
    return [{ parts: [result, amount].filter(isText), result: true }, said(...second)];
  });
}

/** The invoice was matched with an order and a counted receipt: the state `clean` alone does not say so. */
function isMatched(detail: SummaryDetail): boolean {
  const { match, lines } = detail;
  return (
    match?.overallStatus === 'clean' &&
    match.poId != null &&
    match.grId != null &&
    lines.length > 0 &&
    lines.every((l) => l.qtyReceived != null && l.qtyReceived > 0 && !l.notCounted)
  );
}

export function storyOf(input: StoryInput): Story {
  const { row, ctx, detail } = input;
  if (row.holding) return gapStory(input, row.holding);
  const alloc: NoteLine[] = row.allocationMissing ? [said(placeName('alloc', ctx.viewer, ctx.locale))] : [];
  if (row.lastDecision) {
    // The row knows its last decision; when the gap is more than that one, the others are read first.
    // The ₪ of "not a duplicate" is the invoice's own total, no part of a gap.
    const last = row.lastDecision;
    const more = row.gapAgorot !== (last.result === 'not_duplicate' ? 0 : last.amountAgorot);
    if (more && detail === 'loading') return { ...EMPTY, notes: alloc, missing: 'loading' };
    const all = typeof detail === 'string' ? [] : decisionsOf(detail);
    return {
      ...EMPTY,
      notes: [...decidedNotes(all.length > 0 ? all : [last], ctx), ...alloc],
      missing: more && detail === 'failed' ? 'failed' : null,
    };
  }
  if (row.state === 'awaiting_link') return { ...EMPTY, ...waitingNotes(input) };
  if (row.state === 'clean') {
    if (detail === 'loading') return { ...EMPTY, notes: alloc, missing: 'loading' };
    const matched = detail !== 'failed' && isMatched(detail);
    const clear = matched ? createTranslator(ctx.locale, invoices)('list.summary.clear') : placeName('ok', ctx.viewer, ctx.locale);
    return { ...EMPTY, notes: [said(clear), ...alloc], missing: detail === 'failed' ? 'failed' : null };
  }
  // In reading, waiting for its count, approved, paid or held as a copy: the state word says it all.
  return { ...EMPTY, notes: alloc };
}
