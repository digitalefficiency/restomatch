import type { Locale } from '@/lib/i18n/config';
import { invoices } from '@/lib/i18n/messages/invoices';
import { createTranslator } from '@/lib/i18n/translate';
import { placeName } from '@/lib/invoices/places';
import type { DecisionRecord } from '@/lib/invoices/types';
import {
  awaitingLinkText,
  decidedByText,
  decidedWhenText,
  decisionLine,
  gapResultText,
  reasonText,
  waitText,
  withWhom,
} from '@/lib/invoices/words';
import { gapParts } from './gaps';
import type { RegisterRow, RowContext } from './model';

/**
 * INV-02 · the cell "אצל מי ולמה" (SPEC §3.6): with whom the gap is, how long and why; what was
 * decided; or what the invoice waits for. Every word is the shared module's or a message. Pure.
 */

export type WhoWords =
  /** An open gap: "אצלכם" · "10 ימים" · its reason (`asSentence`); and what the invoice waits for when it is not linked yet. */
  | { kind: 'open'; mine: boolean; who: string; wait: string; reason: string | null; waiting: string | null }
  /** The gap was decided: "הפער: נוסף לבקשת הזיכוי" · "הוחלט היום" · "בעלים". */
  | { kind: 'decided'; result: string; when: string; by: string | null }
  | { kind: 'waiting'; text: string };

/**
 * What an invoice that is not linked yet waits for: its reading or its check when a person has to
 * do that first ("הקריאה נכשלה"), else "מחכה לשיוך להזמנה" (or the delivery notes, for a
 * consolidated invoice). Null when it does not wait to be linked.
 */
function waitingText(row: Pick<RegisterRow, 'id' | 'state' | 'consolidated' | 'creditNote'>, ctx: RowContext): string | null {
  // A credit note waits for its recording: its state's word says it, and no order is its.
  if (row.state !== 'awaiting_link' || row.creditNote) return null;
  const unread = ctx.unread[row.id];
  return unread ? createTranslator(ctx.locale, invoices)(`needsLines.reason.${unread}`) : awaitingLinkText(row.consolidated, ctx.locale, ctx.releases);
}

/** The rule's phrase on a line of its own: "חיוב על יותר ממה שהתקבל חוסם תשלום." (in English with a capital). */
export function asSentence(phrase: string): string {
  return `${phrase.charAt(0).toUpperCase()}${phrase.slice(1)}.`;
}

/**
 * "הפער: נוסף לבקשת הזיכוי". When a credit is asked for and the last decision is not about all of the
 * row's gap, another part may have been decided the other way: the decision then says its own ₪.
 */
function decidedText(row: RegisterRow, decision: DecisionRecord, locale: Locale): string | null {
  const gap = gapParts(row);
  const whole = gap ? gap.excl + gap.incl + gap.vat : 0;
  const isPart = row.state === 'claim_open' && decision.amountAgorot > 0 && decision.amountAgorot !== whole;
  return isPart ? decisionLine(decision, locale) : gapResultText(decision.result, locale);
}

/** The cell's words, or null for an empty cell (nobody has to act). */
export function whoWords(row: RegisterRow, ctx: RowContext): WhoWords | null {
  const { locale, now, timeZone } = ctx;
  const { holding, lastDecision } = row;
  const waiting = waitingText(row, ctx);
  if (holding) {
    return {
      kind: 'open',
      mine: holding.mine,
      who: withWhom(holding, locale),
      wait: waitText(holding.since, now, locale, timeZone),
      reason: reasonText(holding, locale),
      waiting,
    };
  }
  const result = lastDecision ? decidedText(row, lastDecision, locale) : null;
  if (lastDecision && result != null) {
    return {
      kind: 'decided',
      result,
      when: decidedWhenText(lastDecision, now, locale, timeZone),
      by: decidedByText(lastDecision, locale),
    };
  }
  return waiting != null ? { kind: 'waiting', text: waiting } : null;
}

/**
 * The same cell as one line of a file (the CSV export). A file is read by others too: the role is named, never "אצלכם".
 * And it has no cards: that an allocation number is missing, which on the screen is a place, is said on its row.
 */
export function whoText(row: RegisterRow, ctx: RowContext): string {
  const words = whoWords({ ...row, holding: row.holding && { ...row.holding, mine: false } }, ctx);
  if (!words) return row.place === 'alloc' ? placeName(row.place, ctx.viewer, ctx.locale) : '';
  const parts =
    words.kind === 'open'
      ? [words.who, words.wait, words.reason, words.waiting]
      : words.kind === 'decided'
        ? [words.result, words.when, words.by]
        : [words.text];
  return parts.filter((p): p is string => p != null && p !== '').join(' · ');
}
