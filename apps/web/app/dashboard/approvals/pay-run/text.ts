import type { CsvColumn, CsvRow } from '@/lib/components/views';
import type { Locale } from '@/lib/i18n/config';
import { createTranslator, type Translator } from '@/lib/i18n/translate';
import { payRun } from '@/lib/i18n/messages/payRun';
import { formatIls } from '@/lib/money';
import { placeName } from '@/lib/invoices/places';
import { ddmmyyyy } from '@/lib/invoices/state';
import type { DecisionRecord, GapRole, PayBy } from '@/lib/invoices/types';
import {
  amountText,
  awaitingLinkText,
  basisText,
  countGapsText,
  countInvoicesText,
  decidedWhenText,
  gapLine,
  gapResultText,
  gapsOfText,
  openAmountText,
  payByDaysLeft,
  payByRemainderText,
  reasonText,
  roleWord,
  waitDays,
  waitText,
} from '@/lib/invoices/words';
import type { Group, HeldRow, HoldReason, HoldSentence, PayableRow, PayRunRow } from './model';

/**
 * INV-03 · the pay run's words, pure: every role word, rule phrase, wait, gap amount, decision
 * result and waiting-to-be-linked line is INV-00's (`apps/web/lib/invoices/words.ts`); the
 * screen's own words are `messages/payRun`. Every function that words a day takes "now" and the
 * restaurant's zone.
 */

type PayRunMessages = (typeof payRun)['he'];
export type PayRunT = Translator<PayRunMessages>;

const translators = new Map<Locale, PayRunT>();
/** The pay run's translator for a base locale (the screen passes the page's own `t` where it has one). */
export function payRunT(locale: Locale): PayRunT {
  let t = translators.get(locale);
  if (!t) {
    t = createTranslator(locale, payRun);
    translators.set(locale, t);
  }
  return t;
}

export interface Ctx {
  t: PayRunT;
  locale: Locale;
  now: Date;
  /** The restaurant's zone (`invoices.holding`'s `timeZone`). */
  timeZone: string;
}

/** ₪ of integer agorot to the agora, through `formatIls()`. */
export function ils(agorot: number, locale: Locale): string {
  return formatIls(agorot / 100, { locale, maximumFractionDigits: 2 });
}

/** A sentence-initial phrase (INV-00's rule phrases are written to follow "כי" / "because"). */
function sentenceCase(text: string, locale: Locale): string {
  return locale === 'en' ? text.charAt(0).toLocaleUpperCase('en') + text.slice(1) : text;
}

/** A group's name: "מחכות להחלטה שלכם", "מחכה להחלטה של הבעלים", "ממתינות לשיוך", "חסר מספר הקצאה", the last group's. */
export function groupTitle(g: Group, viewer: GapRole, c: Pick<Ctx, 't' | 'locale'>): string {
  switch (g.kind) {
    case 'decision':
      return g.id === 'mine'
        ? c.t('groups.mine', { count: g.count })
        : c.t('groups.role', { count: g.count, role: roleWord(g.role ?? 'manager', 'the', c.locale) });
    case 'link':
      return placeName('wait', viewer, c.locale);
    case 'alloc':
      return placeName('alloc', viewer, c.locale);
    case 'other':
      return c.t('groups.other');
    default: {
      const unnamed: never = g.kind;
      void unnamed;
      return '';
    }
  }
}

/** The short words of a reason said beside the first one ("an invoice with two reasons shows the second as text"). */
function alsoText(h: HoldReason, row: HeldRow, c: Ctx): string | null {
  switch (h.kind) {
    case 'missing_allocation':
      return c.t('holdReason.missingAllocation', { vat: ils(Math.round(h.vatIls * 100), c.locale) });
    case 'decision':
      // A decision after another reason: with whom, how long and why (the list's line), or no role.
      return row.holding ? gapLine(row.holding, c.now, c.locale, c.timeZone) : c.t('holdReason.decisionNoRole');
    case 'page_question':
      return c.t('holdShort.pageQuestion');
    case 'duplicate':
      return c.t('holdShort.duplicate');
    case 'pending_link':
      return c.t('holdShort.pendingLink');
    case 'awaiting_count':
      return c.t('holdShort.awaitingCount');
    case 'awaiting_question':
      return c.t('holdShort.awaitingQuestion');
    case 'awaiting_review':
      return c.t('holdShort.awaitingReview');
    case 'note_billed_twice':
      return c.t('holdShort.noteBilledTwice');
    case 'included_in':
      return null;
    default: {
      const unsaid: never = h;
      void unsaid;
      return null;
    }
  }
}

/** Why a held row waits, as the screen prints it: the main line, the line under it, and the other reasons. */
export interface RowWhy {
  line: string;
  /** The rule's phrase (a decision group) or with whom an open gap is (any other group); null when none. */
  sub: string | null;
  /** The other reasons, said in words; '' when none. */
  also: string;
}

/** "פער של ₪104.80 לפני מע״מ · 4 ימים" (never ₪0: a gap with no ₪ reads "פער אחד · 4 ימים"). */
function gapWhy(row: HeldRow, c: Ctx): string {
  const h = row.holding!;
  const gaps = gapsOfText(h.openCount, h.openAgorot, c.locale) ?? countGapsText(Math.max(1, h.openCount), c.locale);
  return `${gaps} · ${waitText(h.since, c.now, c.locale, c.timeZone)}`;
}

export function rowWhy(row: HeldRow, group: Group, c: Ctx): RowWhy {
  const also = row.others
    .map((h) => alsoText(h, row, c))
    .filter((s): s is string => !!s)
    .join(' · ');
  const withWhom = row.holding ? gapLine(row.holding, c.now, c.locale, c.timeZone) : null;
  const first = row.first;

  if (group.kind === 'decision' && row.holding) {
    if (first.kind === 'duplicate') {
      // Today's duplicate sentence, its ₪ on the basis the server returns (a duplicate's includes VAT).
      const amount = openAmountText(row.holding.openAgorot, c.locale);
      const wait = waitText(row.holding.since, c.now, c.locale, c.timeZone);
      return { line: [c.t('holdReason.duplicate'), amount, wait].filter(Boolean).join(' · '), sub: null, also };
    }
    const phrase = reasonText(row.holding, c.locale);
    return { line: gapWhy(row, c), sub: phrase ? `${sentenceCase(phrase, c.locale)}.` : null, also };
  }

  switch (first.kind) {
    case 'pending_link':
      return {
        line: row.entry ? `${awaitingLinkText(row.entry.consolidated, c.locale)}.` : c.t('holdReason.pendingLink'),
        sub: withWhom,
        also,
      };
    case 'missing_allocation':
      return { line: c.t('holdReason.allocAsk', { vat: ils(Math.round(first.vatIls * 100), c.locale) }), sub: withWhom, also };
    case 'page_question':
      return { line: c.t('holdReason.pageQuestion'), sub: withWhom, also };
    case 'duplicate':
      return { line: c.t('holdReason.duplicate'), sub: withWhom, also };
    case 'awaiting_count':
      return { line: c.t('holdReason.awaitingCount'), sub: withWhom, also };
    case 'awaiting_question':
      return { line: c.t('holdReason.awaitingQuestion'), sub: withWhom, also };
    case 'awaiting_review':
      return { line: c.t('holdReason.awaitingReview'), sub: withWhom, also };
    case 'note_billed_twice':
      return { line: c.t('holdReason.noteBilledTwice', { amount: ils(Math.round(first.ils * 100), c.locale) }), sub: withWhom, also };
    case 'decision':
      // Its holding could not be read (the call failed, or it was decided between the two reads): no role.
      return { line: c.t('holdReason.decisionNoRole'), sub: null, also };
    case 'included_in':
      return { line: c.t('holdReason.includedIn'), sub: null, also: '' };
    default: {
      const unsaid: never = first;
      void unsaid;
      return { line: '', sub: null, also };
    }
  }
}

/** The pay run's own date as INV-00's due-date words read it (null: no due date). */
export function payByOfRow(r: PayRunRow): PayBy | null {
  return r.dueDate && r.dueSource !== 'unknown' ? { date: r.dueDate, source: r.dueSource } : null;
}

/** The due cell: "20.11.2026" and its quiet remainder ("נותרו 26 ימים", "היום האחרון", "באיחור"); notices beside it. */
export interface DueText {
  /** dd.MM.yyyy, or null when there is no due date ("אין תנאי תשלום · הגדירו"). */
  date: string | null;
  rest: string | null;
  notices: string[];
}

export function dueText(r: PayRunRow, c: Ctx): DueText {
  const payBy = payByOfRow(r);
  const notices: string[] = [];
  if (r.exceedsLawLimit) notices.push(c.t('due.lawLimit'));
  if (r.termsCheck.verdict === 'shorter' && r.termsCheck.printedDue && r.termsCheck.agreedDue) {
    notices.push(
      c.t('due.shorterTerms', {
        printed: ddmmyyyy(`${r.termsCheck.printedDue}T12:00:00Z`, c.locale, c.timeZone),
        agreed: ddmmyyyy(`${r.termsCheck.agreedDue}T12:00:00Z`, c.locale, c.timeZone),
      }),
    );
  }
  if (!payBy) return { date: null, rest: null, notices };
  const left = payByDaysLeft(payBy, c.now, c.timeZone);
  return {
    // Noon UTC is the same calendar day in Israel all year (a 'YYYY-MM-DD' is a day, not an instant).
    date: ddmmyyyy(`${payBy.date}T12:00:00Z`, c.locale, c.timeZone),
    rest: Number.isFinite(left) && left < 0 ? c.t('due.late') : payByRemainderText(payBy, c.now, c.locale, c.timeZone),
    notices,
  };
}

/** The sentence beside the tiles (SPEC §6.2), with the two amounts to set in bold. */
export interface SentenceText {
  text: string;
  /** The amounts inside `text`, in order (the screen bolds them). */
  amounts: string[];
}

export function sentenceText(s: HoldSentence | null, c: Pick<Ctx, 't' | 'locale'>): SentenceText {
  if (!s) return { text: c.t('sentence.none'), amounts: [] };
  const gaps = gapsOfText(s.gaps, s.open, c.locale) ?? countGapsText(Math.max(1, s.gaps), c.locale);
  const holds = c.t('sentence.holds', {
    gaps: Math.max(1, s.gaps),
    invoices: s.invoices,
    amount: amountText(s.invoiceAgorot, 'incl', c.locale),
  });
  // The figures themselves (each basis's ₪, then the invoices'), as `formatIls()` printed them.
  const figures = (['excl', 'incl', 'vat'] as const).filter((b) => s.open[b] !== 0).map((b) => ils(s.open[b], c.locale));
  return { text: `${gaps} ${holds}`, amounts: [...figures, ils(s.invoiceAgorot, c.locale)] };
}

/** The note of a payable row: "₪38.70 בבקשת זיכוי, לפני מע״מ · הוחלט היום" or "הפער: שולם כפי שחויב · 22.11.2026". */
export function noteText(d: DecisionRecord | null, c: Ctx): string | null {
  if (!d) return null;
  const when = decidedWhenText(d, c.now, c.locale, c.timeZone);
  if (d.result === 'credit' && d.amountAgorot > 0) {
    return `${c.t('note.credit', { amount: ils(d.amountAgorot, c.locale), basis: basisText(d.basis, c.locale) })} · ${when}`;
  }
  const words = gapResultText(d.result, c.locale);
  return words ? `${words} · ${when}` : null;
}

/** A payable row decided today is tinted grey. */
export function decidedToday(d: DecisionRecord | null, c: Pick<Ctx, 'now' | 'timeZone'>): boolean {
  return !!d && waitDays(d.at, c.now, c.timeZone) === 0;
}

/** "סך הכול, 8 חשבוניות". */
export function totalText(count: number, c: Pick<Ctx, 't' | 'locale'>): string {
  return c.t('payable.total', { invoices: countInvoicesText(count, c.locale) });
}

// ── the export ───────────────────────────────────────────────────────────────────────────────

export const CSV_KEYS = ['supplier', 'invoice', 'date', 'due', 'group', 'reason', 'total', 'openExcl', 'openIncl', 'openVat'] as const;

export function csvColumns(t: PayRunT): CsvColumn[] {
  return CSV_KEYS.map((key) => ({ key, label: t(`csv.${key}`) }));
}

/** Integer agorot as a plain decimal for a spreadsheet ('' for none: an unknown is never 0). */
const dec = (agorot: number | null | undefined): string => (agorot ? (agorot / 100).toFixed(2) : '');

/** 'YYYY-MM-DD' of an instant on the restaurant's calendar. */
function ymdIn(iso: string, timeZone: string): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(iso));
}

/** One CSV line of a held row: the group it sits in, why, and every amount with its basis in its column head. */
export function heldCsvRow(row: HeldRow, group: Group, groupName: string, supplier: string, c: Ctx): CsvRow {
  const why = rowWhy(row, group, c);
  const included = row.first.kind === 'included_in';
  const open = group.kind === 'decision' ? row.holding?.openAgorot : undefined;
  return {
    supplier,
    invoice: row.row.invoiceNumber ?? '',
    date: ymdIn(row.row.invoiceDate, c.timeZone),
    due: row.row.dueDate ?? '',
    group: groupName,
    reason: [why.line, why.sub, why.also].filter(Boolean).join(' · '),
    // An included invoice's ₪ is its carrier's: never summed, so no amount here either.
    total: included ? '' : dec(row.agorot),
    openExcl: dec(open?.excl),
    openIncl: dec(open?.incl),
    openVat: dec(open?.vat),
  };
}

export function payableCsvRow(p: PayableRow, groupName: string, supplier: string, c: Ctx): CsvRow {
  return {
    supplier,
    invoice: p.row.invoiceNumber ?? '',
    date: ymdIn(p.row.invoiceDate, c.timeZone),
    due: p.row.dueDate ?? '',
    group: groupName,
    reason: noteText(p.decision, c) ?? '',
    total: dec(p.agorot),
    openExcl: '',
    openIncl: '',
    openVat: '',
  };
}
