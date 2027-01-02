import type { Locale } from '@/lib/i18n/config';
import { invoices } from '@/lib/i18n/messages/invoices';
import { createTranslator } from '@/lib/i18n/translate';
import type { AgorotByBasis, VatBasis } from '@/lib/invoices/types';
import { basisText, openAmountText } from '@/lib/invoices/words';
import { formatIls } from '@/lib/money';
import type { RegisterRow } from './model';

/**
 * INV-02 · the gap a row prints, and the totals under the rows. Pure, integer agorot.
 *
 * `invoices.list` returns a row's gap as one number, `gapAgorot`, that adds gaps on different VAT
 * bases, and says the basis only of what is still open (`holding.openAgorot`) and of the last
 * decision (`lastDecision`). The column's head says "לפני מע״מ", so a part on another basis is
 * taken out of it here and printed with its own basis. A field with the whole split is asked for
 * from INV-00 (pull request, "Requests to other packages").
 */

const NONE: Readonly<AgorotByBasis> = Object.freeze({ excl: 0, incl: 0, vat: 0 });
const BASES = ['excl', 'incl', 'vat'] as const satisfies ReadonlyArray<VatBasis>;

type GapFields = Pick<RegisterRow, 'place' | 'state' | 'gapAgorot' | 'holding' | 'lastDecision'>;

/**
 * The gap of a row by VAT basis, or null when the row prints none: an invoice still waiting to be
 * read, counted or linked has no known gap (never "₪0"), and neither has a row without one.
 */
export function gapParts(row: GapFields): AgorotByBasis | null {
  if (row.place == null || row.place === 'wait' || !(row.gapAgorot > 0)) return null;
  // A held copy: its gap is the invoice's own total.
  if (row.state === 'held_duplicate') return { ...NONE, incl: row.gapAgorot };
  const split = { ...(row.holding?.openAgorot ?? NONE) };
  let rest = row.gapAgorot - (split.excl + split.incl + split.vat);
  const decided = row.lastDecision;
  // "Not a duplicate" closed no gap: its ₪ is the invoice's own total, and none of it is in `gapAgorot`.
  if (rest > 0 && decided && decided.basis !== 'excl' && decided.result !== 'not_duplicate') {
    const part = Math.min(rest, Math.max(0, decided.amountAgorot));
    split[decided.basis] += part;
    rest -= part;
  }
  split.excl += rest;
  return split;
}

/**
 * What is still open of the gap a row prints, on the bases the row prints it. A held copy's gap is its
 * own total, so a price gap of the copy is inside it and not a second amount.
 */
function openParts(row: GapFields): AgorotByBasis {
  const open = row.holding?.openAgorot ?? NONE;
  return row.state === 'held_duplicate' ? { ...NONE, incl: open.excl + open.incl + open.vat } : open;
}

/**
 * Some of the gap a row prints is still open. With no decision on the invoice all of it is, also where the server counts no
 * open ₪ (a suspected duplicate that has no order); after one, what is open may be another gap, one with no ₪.
 */
export function isGapOpen(row: GapFields): boolean {
  const open = openParts(row);
  return row.holding != null && (row.lastDecision == null || BASES.some((b) => open[b] !== 0));
}

/** An invoice whose open gaps carry no ₪ at all: one that arrived with no order, a line missing on it. */
export function hasOpenGapWithoutAmount({ holding }: Pick<RegisterRow, 'holding'>): boolean {
  return holding != null && BASES.every((b) => holding.openAgorot[b] === 0);
}

/**
 * A gap that "להחלטה" does not lead to: on an invoice that is being read or waits for its count, or on a
 * held copy whose own gap is that it has no order (is it a copy? comes first). An invoice that waits for its
 * order is decided: linked to one, or paid as billed.
 */
export function onlyToLink(row: Pick<RegisterRow, 'place' | 'state' | 'holding'>): boolean {
  if (row.place === 'wait') return row.state !== 'awaiting_link';
  const { holding } = row;
  return (
    row.state === 'held_duplicate' &&
    holding != null &&
    holding.reason.kind !== 'duplicate' &&
    BASES.every((b) => holding.openAgorot[b] === 0)
  );
}

export interface GapLine {
  basis: VatBasis;
  agorot: number;
  /** With its basis, for a place with no column heads (a phone): "פער לפני מע״מ". */
  label: string;
  /** The basis beside an amount whose column says "לפני מע״מ"; null for an amount that is. */
  beside: string | null;
}

/**
 * A text as it is drawn: a VAT basis stays on one line, so that none ends with "לפני" and the next holds "מע״מ" alone.
 * What is announced, named or written to a file keeps the plain text.
 */
export function wholeBases(text: string, locale: Locale): string {
  return BASES.reduce((out, b) => {
    const basis = basisText(b, locale);
    return out.replaceAll(basis, basis.replaceAll(' ', '\u00a0'));
  }, text);
}

/** A gap as it is printed: one line per VAT basis, the one before VAT first. */
export function gapLines(gap: AgorotByBasis, locale: Locale): GapLine[] {
  const t = createTranslator(locale, invoices);
  const label = { excl: t('register.col.gap'), incl: t('list.csv.gapIncl'), vat: t('list.csv.gapVat') };
  // The bare word "מע״מ" under a sum before VAT would read as the VAT of that sum.
  const beside = { excl: null, incl: basisText('incl', locale), vat: t('list.table.vatOnly') };
  return BASES.filter((b) => gap[b] !== 0).map((basis) => ({
    basis,
    agorot: gap[basis],
    label: label[basis],
    beside: beside[basis],
  }));
}

/** An invoice whose total was not read yet arrives as 0: unknown, never printed as "₪0". */
export function knownTotal(row: Pick<RegisterRow, 'totalInclVatAgorot'>): number | null {
  return row.totalInclVatAgorot === 0 ? null : row.totalInclVatAgorot;
}

export interface ListTotals {
  count: number;
  /** Incl. VAT, over the totals that are known; null when none of the rows has one. */
  totalAgorot: number | null;
  /** The sum of the gaps the rows print, by VAT basis. */
  gap: AgorotByBasis;
  /** What is still open of it. */
  open: AgorotByBasis;
  /** Part of the gap of one of the rows was decided. */
  decided: boolean;
}

/** The invoices among the rows: a recorded credit or delivery note is listed, and the month's places do not count it. */
export const invoiceCount = (rows: readonly RegisterRow[]): number => rows.filter((r) => r.creditNote !== 'recorded' && !r.deliveryNoteRecorded).length;

/** The totals of the given rows: each is the sum of what those rows print. */
export function listTotals(rows: readonly RegisterRow[]): ListTotals {
  const totals: ListTotals = { count: invoiceCount(rows), totalAgorot: null, gap: { ...NONE }, open: { ...NONE }, decided: false };
  for (const row of rows) {
    if (row.confirmedCopy || row.notPurchase) continue; // AU-10: its ₪ is the other invoice's, or no purchase: as in the server's sums
    const known = knownTotal(row);
    if (known != null) totals.totalAgorot = (totals.totalAgorot ?? 0) + known;
    const gap = gapParts(row);
    if (!gap) continue;
    const open = openParts(row);
    for (const b of BASES) {
      totals.gap[b] += gap[b];
      totals.open[b] += open[b];
    }
    if (row.lastDecision && BASES.some((b) => open[b] < gap[b])) totals.decided = true;
  }
  return totals;
}

/**
 * "פתוח ₪296.00" under the sum of the gaps: once part of them is decided, what is still open; else
 * null. Under the column's head an amount before VAT stands bare; with no heads (a phone) it says so.
 */
export function stillOpenText({ open, decided }: ListTotals, locale: Locale, underHead: boolean): string | null {
  if (!decided) return null;
  const bare = underHead && open.incl === 0 && open.vat === 0 && open.excl !== 0;
  const amount = bare ? formatIls(open.excl / 100, { maximumFractionDigits: 2, locale }) : openAmountText(open, locale);
  return amount == null ? null : createTranslator(locale, invoices)('list.foot.open', { amount });
}
