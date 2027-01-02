import type { CsvColumn, CsvRow } from '@/lib/components/views';
import type { Locale } from '@/lib/i18n/config';
import { createTranslator, type Translator } from '@/lib/i18n/translate';
import { payRun } from '@/lib/i18n/messages/payRun';
import { formatIls } from '@/lib/money';
import { placeName } from '@/lib/invoices/places';
import { ddmmyyyy } from '@/lib/invoices/state';
import type { AgorotByBasis, DecisionRecord, GapRole, PayBy } from '@/lib/invoices/types';
import {
  AREA_TIME_ZONE,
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
  payByRemainderText,
  reasonText,
  roleWord,
  waitText,
} from '@/lib/invoices/words';
import { creditByBasis, type CreditByBasis, type Group, type HeldRow, type HoldReason, type HoldSentence, type PayableRow, type PayRunRow } from './model';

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
  /** The one instant both reads were asked at (`payRun.list` gets it as `now`). */
  now: Date;
  /** The restaurant's zone (`invoices.holding`'s `timeZone`): waits and "הוחלט היום". */
  timeZone: string;
  /**
   * `payRun.list`'s own Israeli day ('YYYY-MM-DD'): the due words count from it, in its zone, so
   * "נותרו N ימים" is its `daysToDue` and "באיחור" is exactly its `overdue` bucket.
   */
  today: string;
  /** Consolidated invoices are released for payment here (the feature `consolidatedMatch`), and whether the viewer may. */
  releases?: boolean;
  mayRelease?: boolean;
}

/** The zone a due date ('YYYY-MM-DD') is a day in: `payRun.list` computes due dates and buckets on the Israeli calendar. */
const DUE_TIME_ZONE = AREA_TIME_ZONE;

/** A calendar day ('YYYY-MM-DD') as dd.MM.yyyy: a day, not an instant, so it is formatted in UTC (never shifted by a zone). */
function dayText(day: string, locale: Locale): string {
  return ddmmyyyy(`${day}T12:00:00Z`, locale, 'UTC');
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

/** A group's name in the export, a file that leaves the viewer: the viewer's own group is named by its role, never "שלכם". */
export function groupFileTitle(g: Group, viewer: GapRole, c: Pick<Ctx, 't' | 'locale'>): string {
  return g.id === 'mine' ? c.t('groups.role', { count: g.count, role: roleWord(g.role ?? viewer, 'the', c.locale) }) : groupTitle(g, viewer, c);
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
  // With whom an open gap is (SPEC §6.3, §8.3): said once. When a decision is among the other
  // reasons, `also` already says it.
  const withWhom = row.holding && !row.others.some((h) => h.kind === 'decision') ? gapLine(row.holding, c.now, c.locale, c.timeZone) : null;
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
        line: row.entry ? `${awaitingLinkText(row.entry.consolidated, c.locale, c.releases)}.` : c.t('holdReason.pendingLink'),
        sub: withWhom,
        also,
      };
    case 'missing_allocation':
      // Its first reason comes after a decision's in the server's order, so an open gap it has holds
      // no payment (decision 6): unsaid, as on a payable row.
      return { line: c.t('holdReason.allocAsk', { vat: ils(Math.round(first.vatIls * 100), c.locale) }), sub: null, also };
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
    case 'decision': {
      // Decided between the two reads: `invoices.holding` answered, nothing waits any more, and its
      // last decision says what was decided (the row stays held, as `payRun.list` counted it).
      const d = row.entry && !row.holding ? row.entry.lastDecision : null;
      const result = d ? gapResultText(d.result, c.locale) : null;
      if (d && result) return { line: `${result} · ${decidedWhenText(d, c.now, c.locale, c.timeZone)}`, sub: null, also };
      // Its holding could not be read (the call failed): its reason, and no role.
      return { line: c.t('holdReason.decisionNoRole'), sub: null, also };
    }
    case 'included_in':
      return { line: c.t('holdReason.includedIn'), sub: null, also: '' };
    default: {
      const unsaid: never = first;
      void unsaid;
      return { line: '', sub: null, also };
    }
  }
}

/** The pay run's own date as INV-00's due-date words read it (null: no due date); late is exactly its `overdue` bucket. */
export function payByOfRow(r: PayRunRow): PayBy | null {
  return r.dueDate && r.dueSource !== 'unknown' ? { date: r.dueDate, source: r.dueSource, late: r.bucket === 'overdue' } : null;
}

/** The due cell: "20.11.2026" and its quiet remainder ("נותרו 26 ימים", "היום האחרון", "באיחור"); notices beside it. */
export interface DueText {
  /** dd.MM.yyyy, or null when there is no due date ("אין תנאי תשלום · הגדירו"). */
  date: string | null;
  rest: string | null;
  notices: string[];
}

export function dueText(r: PayRunRow, c: Pick<Ctx, 't' | 'locale' | 'today'>): DueText {
  const payBy = payByOfRow(r);
  const notices: string[] = [];
  if (r.exceedsLawLimit) notices.push(c.t('due.lawLimit'));
  if (r.termsCheck.verdict === 'shorter' && r.termsCheck.printedDue && r.termsCheck.agreedDue) {
    notices.push(c.t('due.shorterTerms', { printed: dayText(r.termsCheck.printedDue, c.locale), agreed: dayText(r.termsCheck.agreedDue, c.locale) }));
  }
  if (!payBy) return { date: null, rest: null, notices };
  // Counted from the server's own day, on its calendar: the remainder is its `daysToDue`.
  const serverDay = new Date(`${c.today}T12:00:00Z`);
  return {
    date: dayText(payBy.date, c.locale),
    // A late invoice keeps the fact today's "באיחור" section gave it, as quiet text; never amber.
    rest: payByRemainderText(payBy, serverDay, c.locale, DUE_TIME_ZONE),
    notices,
  };
}

/** The sentence beside the tiles (SPEC §6.2), with the two amounts to set in bold. */
export interface SentenceText {
  text: string;
  /** The amounts inside `text`, in order (the screen bolds them). */
  amounts: string[];
}

export function sentenceText(s: HoldSentence, c: Pick<Ctx, 't' | 'locale'>): SentenceText {
  if (s.kind === 'none') return { text: c.t('sentence.none'), amounts: [] };
  // Some holdings did not load: no sum rather than a short one (decision 6 must stay true).
  if (s.kind === 'unknown') return { text: c.t('sentence.unknown'), amounts: [] };
  const gaps = gapsOfText(s.gaps, s.open, c.locale) ?? countGapsText(Math.max(1, s.gaps), c.locale);
  // The figures themselves (each basis's ₪, then the invoices'), as `formatIls()` printed them.
  const figures = (['excl', 'incl', 'vat'] as const).filter((b) => s.open[b] !== 0).map((b) => ils(s.open[b], c.locale));
  // An invoice without a total (the server sends 0) is never summed into the invoices' ₪ as if known:
  // the sentence says how many there are, and how many have no amount.
  if (s.unknownInvoices > 0) {
    const holds =
      s.unknownInvoices >= s.invoices
        ? c.t('sentence.holdsNoAmount', { gaps: Math.max(1, s.gaps), invoices: s.invoices })
        : c.t('sentence.holdsSomeAmount', { gaps: Math.max(1, s.gaps), invoices: s.invoices, unknown: s.unknownInvoices });
    return { text: `${gaps} ${holds}`, amounts: figures };
  }
  const holds = c.t('sentence.holds', {
    gaps: Math.max(1, s.gaps),
    invoices: s.invoices,
    amount: amountText(s.invoiceAgorot, 'incl', c.locale),
  });
  return { text: `${gaps} ${holds}`, amounts: [...figures, ils(s.invoiceAgorot, c.locale)] };
}

/** "₪38.70 בבקשת זיכוי, לפני מע״מ", a part per basis; with no proven basis, "…, בסיסי מע״מ שונים". */
function creditWords(byBasis: AgorotByBasis | null, agorot: number, c: Pick<Ctx, 't' | 'locale'>): string {
  if (!byBasis) return c.t('note.credit', { amount: ils(agorot, c.locale), basis: c.t('basis.mixed') });
  return (['excl', 'incl', 'vat'] as const)
    .filter((b) => byBasis[b] > 0)
    .map((b) => c.t('note.credit', { amount: ils(byBasis[b], c.locale), basis: basisText(b, c.locale) }))
    .join(' · ');
}

/**
 * The note of a payable row (SPEC §6.4): the credit to offset before paying is the invoice's own
 * (`creditIls`, every decided gap of it, by basis), never only its last decision's; then the last
 * decision's words when it is not a credit, and when it was taken ("הוחלט היום" or the date).
 * "₪38.70 בבקשת זיכוי, לפני מע״מ · הוחלט היום" · "הפער: שולם כפי שחויב · 22.11.2026".
 */
export function noteText(p: Pick<PayableRow, 'row' | 'decision'>, c: Ctx): string | null {
  const d = p.decision;
  const creditAgorot = Math.round(p.row.creditIls * 100);
  const credit = creditAgorot > 0 ? creditWords(creditByBasis(p.row), creditAgorot, c) : null;
  const other = d && (!credit || d.result !== 'credit') ? gapResultText(d.result, c.locale) : null;
  const what = [credit, other].filter(Boolean).join(' · ');
  if (!what) return null;
  return d ? `${what} · ${decidedWhenText(d, c.now, c.locale, c.timeZone)}` : what;
}

/**
 * What "סימון כשולם" says of a payable row before anyone presses it: no amount to record; the owner's
 * alone (never the threshold or the reason); null for a row the viewer may simply mark.
 */
export function markText(row: Pick<PayRunRow, 'noAmount' | 'ownerOnly' | 'canMark'>, c: Pick<Ctx, 't'>): string | null {
  if (row.noAmount) return c.t('mark.noAmount');
  if (!row.ownerOnly) return null;
  return row.canMark ? c.t('mark.onlyYou') : c.t('mark.ownerOnly');
}

/** The credit line's amount: "₪120.00 לפני מע״מ · ₪17.00 מע״מ"; with no proven basis, "₪137.00 · בסיסי מע״מ שונים". */
export function creditLineAmount(credit: CreditByBasis, c: Pick<Ctx, 't' | 'locale'>): string | null {
  if (credit.agorot <= 0) return null;
  if (!credit.byBasis) return `${ils(credit.agorot, c.locale)} · ${c.t('basis.mixed')}`;
  return openAmountText(credit.byBasis, c.locale);
}

/** 'YYYY-MM-DD' of an instant on a zone's calendar. */
function dayKeyIn(at: Date | string, timeZone: string): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(at instanceof Date ? at : new Date(at));
}

/** A payable row decided today is tinted grey: "today" exactly as `decidedWhenText` says "הוחלט היום". */
export function decidedToday(d: DecisionRecord | null, c: Pick<Ctx, 'now' | 'timeZone'>): boolean {
  return !!d && dayKeyIn(d.at, c.timeZone) === dayKeyIn(c.now, c.timeZone);
}

/** "סך הכול, 8 חשבוניות". */
export function totalText(count: number, c: Pick<Ctx, 't' | 'locale'>): string {
  return c.t('payable.total', { invoices: countInvoicesText(count, c.locale) });
}

// ── the export ───────────────────────────────────────────────────────────────────────────────

export const CSV_KEYS = [
  'supplier',
  'invoice',
  'date',
  'due',
  'group',
  'reason',
  'total',
  'openExcl',
  'openIncl',
  'openVat',
  // Main's "זיכוי לבקש", by basis: a credit line is before VAT or the VAT itself. The two incl. types,
  // a duplicate copy and an unordered arrival, are never a credit (packages/api/src/lib/claims.ts).
  'creditExcl',
  'creditVat',
] as const;

export function csvColumns(t: PayRunT): CsvColumn[] {
  return CSV_KEYS.map((key) => ({ key, label: t(`csv.${key}`) }));
}

/**
 * Integer agorot as a number for a spreadsheet (a number, so a negative amount stays a number and
 * is never prefixed as text); '' for none: an unknown is never 0.
 */
const dec = (agorot: number | null | undefined): number | '' => (agorot ? agorot / 100 : '');

/** A cell of words: without the direction marks and no-break spaces a screen needs and a spreadsheet shows as noise. */
const plain = (text: string): string => text.replace(/[\u200e\u200f\u2066-\u2069]/g, '').replace(/\u00a0/g, ' ');

/**
 * The export's dates are ISO 'YYYY-MM-DD' on purpose (a spreadsheet sorts and reads them as dates;
 * dd.MM.yyyy is the screen's format). The invoice's date is its day on the restaurant's calendar.
 */
function ymdIn(iso: string, timeZone: string): string {
  return dayKeyIn(iso, timeZone);
}

/**
 * The credit to ask for, for the export: by basis in its two columns; when the split cannot be
 * proved (or would need an incl. column), both stay empty and `words` says the whole credit as the
 * screen does ("₪137.00 בבקשת זיכוי, בסיסי מע״מ שונים"), so no credit is ever left out of the file.
 */
function creditCells(row: PayRunRow, c: Pick<Ctx, 't' | 'locale'>): { creditExcl: number | ''; creditVat: number | ''; words: string | null } {
  const agorot = Math.round(row.creditIls * 100);
  if (agorot <= 0) return { creditExcl: '', creditVat: '', words: null };
  const split = creditByBasis(row);
  if (!split || split.incl > 0) return { creditExcl: '', creditVat: '', words: creditWords(split, agorot, c) };
  return { creditExcl: dec(split.excl), creditVat: dec(split.vat), words: null };
}

/** One CSV line of a held row: the group it sits in, why, and every amount with its basis in its column head. */
export function heldCsvRow(row: HeldRow, group: Group, groupName: string, supplier: string, c: Ctx): CsvRow {
  const why = rowWhy(row, group, c);
  const included = row.first.kind === 'included_in';
  // Every open gap of a held row, whatever placed it (as main's "ממתין להחלטה" column did).
  const open = row.holding?.openAgorot;
  const credit = creditCells(row.row, c);
  return {
    supplier,
    invoice: row.row.invoiceNumber ?? '',
    date: ymdIn(row.row.invoiceDate, c.timeZone),
    due: row.row.dueDate ?? '',
    group: plain(groupName),
    reason: plain([why.line, why.sub, why.also, credit.words].filter(Boolean).join(' · ')),
    // An included invoice's ₪ is its carrier's: never summed, so no amount here either.
    total: included ? '' : dec(row.agorot),
    openExcl: dec(open?.excl),
    openIncl: dec(open?.incl),
    openVat: dec(open?.vat),
    creditExcl: credit.creditExcl,
    creditVat: credit.creditVat,
  };
}

export function payableCsvRow(p: PayableRow, groupName: string, supplier: string, c: Ctx): CsvRow {
  // The note already says a credit the columns cannot carry.
  const credit = creditCells(p.row, c);
  return {
    supplier,
    invoice: p.row.invoiceNumber ?? '',
    date: ymdIn(p.row.invoiceDate, c.timeZone),
    due: p.row.dueDate ?? '',
    group: plain(groupName),
    reason: plain(noteText(p, c) ?? ''),
    total: dec(p.agorot),
    openExcl: '',
    openIncl: '',
    openVat: '',
    creditExcl: credit.creditExcl,
    creditVat: credit.creditVat,
  };
}

/**
 * The one link a held row keeps, in whatever group it sits, over all its reasons in main's order: an
 * included invoice's carrier, an open page, a question (for a role that answers it), a held reading, and
 * the release of a consolidated invoice, on its screen (`mayRelease`).
 * A reason the mock-up does not draw keeps its action (INV-03 acceptance 9), wherever its row is.
 */
export type RowActionKind = 'carrier' | 'inbox' | 'questions' | 'invoice' | 'release';

export function rowActionOf(row: Pick<HeldRow, 'first' | 'others'> & { entry?: HeldRow['entry'] }, canAnswer: boolean, mayRelease = false): RowActionKind | null {
  if (row.first.kind === 'included_in') return 'carrier';
  const kinds = new Set([row.first.kind, ...row.others.map((h) => h.kind)]);
  if (kinds.has('page_question')) return 'inbox';
  if (kinds.has('awaiting_question') && canAnswer) return 'questions';
  if (kinds.has('awaiting_review')) return 'invoice';
  if (mayRelease && row.first.kind === 'pending_link' && row.entry?.consolidated) return 'release';
  return null;
}
