import type { Locale } from '@/lib/i18n/config';
import { formatDate } from '@/lib/i18n/format';
import type { GapSeverity, InvoiceState } from './types';

/**
 * INV-00 · how an invoice's state is drawn (SPEC §2.3): a dot or an icon and a word, never
 * colour alone; colour only when money waits for a person. The state's word is the frozen key
 * `invoices.state.<state>` (messages/invoices/he.ts, group `state`); this module holds no
 * word. Pure: it returns tone keys, never class names.
 */

/**
 * `block` · red: an open gap that blocks payment, or a possible duplicate;
 * `warn` · amber: open gaps that are all warnings;
 * `wait` · grey with a clock: being read, waiting for the count, waiting to be linked;
 * `credit` · grey with the credit icon: a credit to ask for (never green);
 * `quiet` · a quiet word, no pill: clean, approved for payment, paid, and a page included in
 *   another invoice (G-09: its ₪ is the carrier's; main's register draws it calm, never an alarm).
 */
export type StateTone = 'block' | 'warn' | 'wait' | 'credit' | 'quiet';

export interface StateLook {
  tone: StateTone;
  /** Drawn as a tinted pill (false: a quiet word). */
  pill: boolean;
  /** The icon before the word, if any. */
  icon: 'clock' | 'credit' | null;
}

/**
 * The dot of a gap, a group or a place (SPEC §2.3): `block` red when a gap blocks payment,
 * `warn` amber when a person must act, `done` grey once decided, null for none. `waits`: the
 * thing waits for nothing from a person (no dot); `decided`: it was decided (grey).
 */
export function severityDot(
  worst: GapSeverity | null,
  opts: { decided?: boolean; waits?: boolean } = {},
): 'block' | 'warn' | 'done' | null {
  if (opts.decided) return 'done';
  if (opts.waits || worst == null) return null;
  // An open gap waits for a person: red when it blocks payment, amber otherwise (an open
  // gap at the level "מידע" still waits for a decision, and no dot has a third colour).
  return worst === 'block' ? 'block' : 'warn';
}

/** The key of a state's word in the `invoices` messages (the frozen group `state`). */
export function stateKey<S extends InvoiceState>(state: S): `state.${S}` {
  return `state.${state}`;
}

const QUIET: Readonly<StateLook> = Object.freeze({ tone: 'quiet', pill: false, icon: null });

/**
 * How a state is drawn. `worstSeverity` is the worst severity of the invoice's open gaps
 * (`holding.worstSeverity`), which colours "פער פתוח": red when one blocks payment, amber when
 * all are warnings.
 */
export function stateLook(state: InvoiceState, worstSeverity: GapSeverity | null): StateLook {
  switch (state) {
    case 'flagged_open':
      return { tone: worstSeverity === 'block' ? 'block' : 'warn', pill: true, icon: null };
    case 'held_duplicate':
      return { tone: 'block', pill: true, icon: null };
    case 'in_ocr':
    case 'awaiting_count':
    case 'awaiting_link':
      // Pending is never a warning: grey, with a clock.
      return { tone: 'wait', pill: true, icon: 'clock' };
    case 'claim_open':
      // A fresh credit request is neutral, never green.
      return { tone: 'credit', pill: true, icon: 'credit' };
    case 'clean':
    case 'approved':
    case 'paid':
      return { ...QUIET };
    case 'included':
      // G-09: counted at its carrier, waiting for nobody — calm, as main's register draws it
      // (columns.tsx STATE_TONE: neutral, subtle). It has no place (the lead's decision, 06.12.2026).
      return { ...QUIET };
    default: {
      // A new canonical state must choose its look here.
      const undrawn: never = state;
      void undrawn;
      return { ...QUIET };
    }
  }
}

/**
 * The word and the look of an invoice. A paper a person ruled a copy (AU-10) keeps the state
 * `held_duplicate`, but it is settled: a quiet "סומנה כעותק", not a question that waits. A supplier's
 * credit note waits for its recording and not for an order, and once recorded it is a quiet word.
 * A delivery note whose number is on its receipt is a quiet word too.
 */
export function drawnState(
  state: InvoiceState,
  worstSeverity: GapSeverity | null,
  confirmedCopy = false,
  creditNote: 'waiting' | 'recorded' | null = null,
  deliveryNoteRecorded = false,
): { key: `state.${InvoiceState}` | 'markedCopy' | 'noteRecorded' | 'creditWaiting' | 'creditRecorded'; look: StateLook } {
  if (confirmedCopy && state === 'held_duplicate') return { key: 'markedCopy', look: { ...QUIET } };
  if (deliveryNoteRecorded) return { key: 'noteRecorded', look: { ...QUIET } };
  if (creditNote === 'recorded') return { key: 'creditRecorded', look: { ...QUIET } };
  if (creditNote === 'waiting' && state === 'awaiting_link') return { key: 'creditWaiting', look: stateLook(state, worstSeverity) };
  return { key: stateKey(state), look: stateLook(state, worstSeverity) };
}

/**
 * dd.MM.yyyy on the restaurant's calendar (`timeZone`, the payload's `timeZone`) in both
 * locales (owner spec); '' for no date.
 */
export function ddmmyyyy(value: Date | string | null | undefined, locale: Locale, timeZone: string): string {
  if (value == null || value === '') return '';
  return formatDate(value, locale, { day: '2-digit', month: '2-digit', year: 'numeric', timeZone }).replace(/\//g, '.');
}

/** dd.MM.yyyy · HH:mm on the restaurant's calendar and clock (`timeZone`). */
export function ddmmyyyyHHmm(value: Date | string | null | undefined, locale: Locale, timeZone: string): string {
  if (value == null || value === '') return '';
  const time = formatDate(value, locale, { hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone });
  return `${ddmmyyyy(value, locale, timeZone)} · ${time}`;
}
