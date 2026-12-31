import { invoices } from '@/lib/i18n/messages/invoices';
import { createTranslator } from '@/lib/i18n/translate';
import { awaitingLinkText, decidedByText, decidedWhenText, gapResultText, reasonText, waitText, withWhom } from '@/lib/invoices/words';
import type { RegisterRow, RowContext } from './model';

/**
 * INV-02 · the cell "אצל מי ולמה" (SPEC §3.6): with whom the gap is, how long and why; what was
 * decided; or what the invoice waits for. Every word is the shared module's or a message. Pure.
 */

export type WhoWords =
  /** An open gap: "אצלכם" · "10 ימים" · its reason; and what the invoice waits for when it is not linked yet. */
  | { kind: 'open'; mine: boolean; who: string; wait: string; reason: string | null; waiting: string | null }
  /** The gap was decided: "הפער: נוסף לבקשת הזיכוי" · "הוחלט היום" · "בעלים". */
  | { kind: 'decided'; result: string; when: string; by: string | null }
  | { kind: 'waiting'; text: string };

/**
 * What an invoice that is not linked yet waits for: its reading or its check when a person has to
 * do that first ("הקריאה נכשלה"), else "מחכה לשיוך להזמנה" (or the delivery notes, for a
 * consolidated invoice). Null when it does not wait to be linked.
 */
export function waitingText(row: Pick<RegisterRow, 'id' | 'state' | 'consolidated'>, ctx: RowContext): string | null {
  if (row.state !== 'awaiting_link') return null;
  const unread = ctx.unread[row.id];
  return unread ? createTranslator(ctx.locale, invoices)(`needsLines.reason.${unread}`) : awaitingLinkText(row.consolidated, ctx.locale);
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
  const result = lastDecision ? gapResultText(lastDecision.result, locale) : null;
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

/** The same cell as one line of text (the CSV export). */
export function whoText(row: RegisterRow, ctx: RowContext): string {
  const words = whoWords(row, ctx);
  if (!words) return '';
  const parts =
    words.kind === 'open'
      ? [words.who, words.wait, words.reason, words.waiting]
      : words.kind === 'decided'
        ? [words.result, words.when, words.by]
        : [words.text];
  return parts.filter((p): p is string => p != null && p !== '').join(' · ');
}
