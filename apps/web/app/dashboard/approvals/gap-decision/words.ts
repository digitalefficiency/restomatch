/**
 * INV-04 · the decision's words for a host (WORKPLAN S9). They are the desk's own keys of `messages/approvals`, so the
 * desk and the invoice screen say the same thing: the message after a decision is the desk's "{verb} · {amount}
 * {basis}" (built by desk-text `toastText`), a refusal is the desk's note for it, and the line after an undo is the
 * desk's — except that a host with no queue gets it without "הפער חזר לתור" (KNOWN-ISSUES, "Approvals by role").
 * Pure: a translator and the locale in, a string out.
 */
import type { Locale } from '@/lib/i18n/config';
import type { he as approvalsHe } from '@/lib/i18n/messages/approvals/he';
import type { Translator } from '@/lib/i18n/translate';
import { notYoursText } from '@/lib/invoices/words';
import { amountBasisOf, type DecisionBlock } from '../desk-facts';
import type { FailureOutcome } from '../desk-state';
import { basisText, ilsText } from '../desk-text';
import type { QueueItem } from '../desk-types';

type T = Translator<typeof approvalsHe>;

/** Who shows the decision: the desk (it has a queue the gap returns to) or a screen with no queue. */
export type DecisionHostKind = 'queue' | 'screen';

/**
 * A gap the viewer may not decide (SPEC §2.7, INV-04 slice 3), in place of its buttons: "ההחלטה אצל הבעלים, ואין צורך
 * בפעולה מצדכם." (`full`), or "ההחלטה אצל הבעלים." (`short`: the foot of the invoice screen's whole-screen dialog).
 * The role is the one the gap is with (`routing`: a gap with no routed role is the manager's). INV-00's words.
 */
export function readOnlySentence(row: Pick<QueueItem, 'routing'>, form: 'full' | 'short', locale: Locale): string {
  return notYoursText(row.routing, form, locale);
}

/** The line after an undo: "ההחלטה בוטלה · הפער חזר לתור" on the desk, "ההחלטה בוטלה" where there is no queue. */
export function undoneLine(t: T, host: DecisionHostKind): string {
  return t(host === 'queue' ? 'undo.undone' : 'undo.undoneNoQueue');
}

/** A refusal in the desk's words, as one line of text (the bar draws the same notes, BarNotes / GapNotes). */
export function refusalText(
  t: T,
  locale: 'he' | 'en',
  outcome: FailureOutcome,
  row: Pick<QueueItem, 'type'>,
): string {
  switch (outcome.kind) {
    case 'amountChanged':
      return t('desk.amountChanged', {
        amount: ilsText(locale, outcome.nowAgorot),
        basis: basisText(t, amountBasisOf(row.type)),
      });
    case 'escalatedToYou':
      return t('desk.escalatedToYou');
    case 'elsewhere':
      return outcome.text;
    case 'forbidden':
      return t('card.forbidden');
    case 'blocked':
      return t('card.pageQuestionBody');
    case 'error':
      return t('card.error');
  }
}

/** #190's page question (DS3-04 §2.9): the words of the note that replaces claim + pay. */
export interface DecisionBlockText {
  title: string;
  body: string;
  cta: string;
  href: string;
}

/**
 * The words of a decision block (DS3-04 spec §0 Q10, §2.9). The only block is G-09's page question (#190): its three
 * `card.pageQuestion*` keys and the compare page of that invoice (`/dashboard/inbox/compare?invoice=<id>`).
 */
export function blockText(block: DecisionBlock | null, t: T): DecisionBlockText | null {
  switch (block?.kind) {
    case 'pageQuestion':
      return {
        title: t('card.pageQuestion'),
        body: t('card.pageQuestionBody'),
        cta: t('card.pageQuestionCta'),
        href: `/dashboard/inbox/compare?invoice=${block.invoiceId}`,
      };
    default:
      return null;
  }
}
