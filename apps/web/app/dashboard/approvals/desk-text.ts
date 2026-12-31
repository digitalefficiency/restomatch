/**
 * The approvals desk's strings from facts (DS3-04 spec §2.8). Pure: a translator (`t`) and the locale in, a string
 * out — no React, no tRPC. Every ₪ goes through `ilsText` (formatIls with the viewer's locale and two decimals, R3),
 * every amount carries its VAT basis (R7), and the figure a decision names is one figure everywhere (P6, R5).
 */
import { formatIls } from '@/lib/money';
import { formatNumber } from '@/lib/i18n/format';
import type { he as approvalsHe } from '@/lib/i18n/messages/approvals/he';
import type { Translator } from '@/lib/i18n/translate';
import { translateUnit } from '@restomatch/translate/units';
import {
  amountBasisOf,
  barKindOf,
  costOf,
  decisionBlockOf,
  deltaAgorot,
  toNumber4,
  type AmountBasis,
  type BarKind,
} from './desk-facts';
import type { DeskController, QueueItem, QueueSummary } from './desk-types';
import { amountText, countInvoicesText, openAmountText, roleWord, withWhom } from '@/lib/invoices/words';
import { canEscalate, discrepancyLabel, displayName } from './vocab';

type T = Translator<typeof approvalsHe>;
type Locale = 'he' | 'en';
/** The row facts the names read (a QueueItem satisfies it). */
type NamedRow = Pick<QueueItem, 'productName' | 'productNameEn' | 'lineDescription' | 'lineDescriptionEn'>;

/** A label inside a sentence: English starts it lower-case (INV-00's "With you" → "3 gaps with you"); Hebrew has no
 *  case. */
export function midSentence(label: string, locale: Locale): string {
  return locale === 'en' && label ? label.charAt(0).toLowerCase() + label.slice(1) : label;
}

/** The catalog product's name, else the invoice line's own text. (Moved from list.tsx:1572-1577.) */
export function itemName(locale: Locale, d: NamedRow): string {
  return (
    displayName(locale, d.productName, d.productNameEn) ||
    displayName(locale, d.lineDescription, d.lineDescriptionEn)
  );
}

/** The row's title: its item, else the gap's type label (invoice-level gaps have no item). */
export function rowTitle(t: T, locale: Locale, row: NamedRow & Pick<QueueItem, 'type'>): string {
  return itemName(locale, row) || discrepancyLabel(t, row.type);
}

/** The supplier's name, or the copy's fallback ("ספק" / "the supplier"). */
function supplierText(t: T, supplier: string | null | undefined): string {
  return supplier && supplier.trim() ? supplier : t('desk.cost.supplierFallback');
}

/**
 * The row's second line (docs/ux/inv/SPEC.md §5.2): "<supplier> · <invoice number>", or the supplier alone when the
 * invoice has no number. An invoice-level gap whose amount is not before VAT STARTS with its basis ("כולל מע״מ, …",
 * "המע״מ עצמו, …"): the line truncates at its end (R7a). The gap's kind is on the third line (`rowKind`).
 */
export function rowSub(
  t: T,
  locale: Locale,
  row: NamedRow & Pick<QueueItem, 'type' | 'supplierName' | 'supplierNameEn' | 'invoiceNumber'>,
): string {
  const supplier = supplierText(t, displayName(locale, row.supplierName, row.supplierNameEn));
  const number = row.invoiceNumber?.trim();
  const name = number ? t('desk.row.sub', { supplier, number }) : supplier;
  const basis = itemName(locale, row) ? 'before' : amountBasisOf(row.type);
  if (basis === 'incl') return t('desk.row.subInclVat', { name });
  if (basis === 'vat') return t('desk.row.subVat', { name });
  return name;
}

/** The reasons whose phrase already says what is wrong ("חיוב על יותר ממה שהתקבל…", "עליית מחיר של…"). */
const NAMES_THE_GAP: ReadonlySet<QueueItem['reason']['kind']> = new Set(['billed_over_received', 'price_rise'] as const);

/**
 * The gap's kind, for the row's third line: said once, and only when nothing else on the row says it. An invoice-level
 * row has it as its title; the two phrases above name it themselves. `why` is the reason phrase the row prints, or null.
 */
export function rowKind(
  t: T,
  locale: Locale,
  row: NamedRow & Pick<QueueItem, 'type' | 'reason' | 'passedOn'>,
  why: string | null,
): string | null {
  if (!itemName(locale, row)) return null;
  if (why && !row.passedOn && NAMES_THE_GAP.has(row.reason.kind)) return null;
  return discrepancyLabel(t, row.type);
}

/** A unit as written (Hebrew), or its English name when one exists (as vocab.ts does for the why-line). */
export function unitText(locale: Locale, raw: string | null): string {
  if (!raw) return '';
  return locale === 'he' ? raw : (translateUnit(raw) ?? raw);
}

/** "3 ק״ג": the quantity (up to 3 decimals, the viewer's digits) and its unit. Display only. */
export function qtyText(locale: Locale, v4: bigint, unit: string | null): string {
  const n = formatNumber(toNumber4(v4), locale, { maximumFractionDigits: 3 });
  const u = unitText(locale, unit);
  return u ? `${n} ${u}` : n;
}

/** R3: every ₪ string of the desk — never formatIls' defaults (0 dp, Hebrew), which print "‏105 ₪" for 104.80. */
export function ilsText(locale: Locale, agorot: bigint | number): string {
  return formatIls(Number(agorot) / 100, { locale, maximumFractionDigits: 2 });
}

/** The reasons row's cost line: "תשלמו ל{ספק} ₪X …" (amount = |Δ|, the quantity for the qty forms). */
export function costText(t: T, locale: Locale, cost: ReturnType<typeof costOf>, supplier: string | null): string {
  return t(`desk.cost.${cost.form}`, {
    supplier: supplierText(t, supplier),
    amount: ilsText(locale, cost.amountAgorot),
    qty: cost.qty4 != null ? qtyText(locale, cost.qty4, cost.unit ?? null) : '',
  });
}

/** INV-04 slice 10 · what the current row allows, for the keys legend and the screen reader's list name (SPEC §5.2). */
export interface KeysAllowed {
  /** 1 (and 2): the bar's kind, when the current gap is open, the viewer may decide it and no page question holds it. */
  decide: BarKind | null;
  /** 3, where `canEscalate` allows it (a page question does not stop a pass-on). */
  escalate: boolean;
  /** Z, while a decision can be taken back. */
  undo: boolean;
}

/** The keys the current row allows: decided from the same facts the bar draws (`barKindOf`, `decisionBlockOf`). */
export function keysAllowed(
  c: Pick<DeskController, 'current' | 'currentState' | 'undo'>,
  viewerRole: string | null,
): KeysAllowed {
  const g = c.current;
  const canAct = g != null && c.currentState === 'open' && g.canAct !== false;
  return {
    decide: g && canAct && !decisionBlockOf(g) ? barKindOf(g) : null,
    escalate: g != null && canAct && canEscalate(g.requiredRole, viewerRole),
    undo: c.undo != null && !c.undo.failed,
  };
}

/** The rows' accessible description (`#desk-keys-sr`): the same keys as the legend, in one sentence. */
export function keysSrText(t: T, locale: Locale, k: KeysAllowed): string {
  const parts = [t('desk.sr.keys.move')];
  if (k.decide) parts.push(t(`desk.sr.keys.${k.decide}`));
  if (k.escalate) parts.push(t('desk.sr.keys.escalate', { role: roleWord('owner', 'to', locale) }));
  if (k.undo) parts.push(t('desk.sr.keys.undo'));
  return parts.join(', ');
}

/** The rows' description while the reasons question is open: only Escape acts, as the legend then says
 *  ("Esc חזרה בלי להחליט", its own words). */
export function keysAskingSrText(t: T): string {
  return `Esc ${t('desk.legend.asking')}`;
}

/** INV-04 slice 10: the gaps the viewer may decide, the server's count over the routings it may decide
 *  (`queueSummary.byRouting`, `canAct`), never the loaded rows. Under `?invoice=` it is that invoice's. */
export function mayDecideCount(summary: Pick<QueueSummary, 'byRouting'>): number {
  return summary.byRouting.reduce((n, e) => n + (e.canAct ? e.count : 0), 0);
}

/**
 * INV-04 slice 10 · the bar's hint (SPEC §5.3): what is left for the viewer after this gap. "אחריו נשארים עוד 2 פערים" /
 * "אחריו נשאר עוד פער אחד"; nothing left: "הפער האחרון שמחכה לכם" on a gap of the viewer's own group (its `routing`, the
 * role the desk groups it under: an unrouted gap is the manager's), else "הפער האחרון שנשאר פתוח" (the owner on the
 * manager's last gap). The landing says the same: it is narrowed to one invoice, and so is the count. Never "זה הפער
 * האחרון" while others' gaps stay open.
 */
export function hintText(
  t: T,
  summary: Pick<QueueSummary, 'byRouting'>,
  row: Pick<QueueItem, 'routing' | 'canAct'>,
  viewerRole: string | null,
): string {
  const left = Math.max(0, mayDecideCount(summary) - (row.canAct !== false ? 1 : 0));
  if (left > 0) return t('desk.hint.left', { count: left });
  return row.routing === viewerRole ? t('desk.hint.lastMine') : t('desk.hint.lastOpen');
}

/** R7: the basis word beside an amount: excl "לפני מע״מ", vat "סכום המע״מ עצמו", incl "כולל מע״מ". */
export function basisText(t: T, basis: AmountBasis): string {
  if (basis === 'vat') return t('desk.calc.vatItself');
  if (basis === 'incl') return t('desk.basis.incl');
  return t('summary.atRiskBasis');
}

/**
 * P6 + R5: the figure a decision names (the button, the toast and the announcer agree). The claim variant names the
 * claim (claimAgorot, what the server commits as seenClaimAgorot); hold-the-copy, review, pay as billed and escalate
 * name |Δ|. Null when that figure is 0 (a ₪0 claim, a Δ-0 gap): then no amount and no basis are printed.
 */
export function decisionAmount(
  row: Pick<QueueItem, 'type' | 'deltaAmount' | 'claimAgorot'>,
  kind: 'claim' | 'delta',
): { agorot: bigint; basis: AmountBasis } | null {
  const basis = amountBasisOf(row.type);
  if (kind === 'claim') {
    const claim = Number.isFinite(row.claimAgorot) ? Math.trunc(row.claimAgorot) : 0;
    return claim > 0 ? { agorot: BigInt(claim), basis } : null;
  }
  const delta = deltaAgorot(row);
  return delta != null && delta > 0n ? { agorot: delta, basis } : null;
}

/** The decision toast: "{verb} · {amount} {basis}", or the verb alone when the decision names no amount (R5). */
export function toastText(t: T, locale: Locale, verb: string, amount: { agorot: bigint; basis: AmountBasis } | null): string {
  if (!amount) return verb;
  return t('desk.toast.done', { verb, amount: ilsText(locale, amount.agorot), basis: basisText(t, amount.basis) });
}

/** The bulk / group toast: always before VAT (a VAT gap never joins a batch, R6). */
export function batchToastText(t: T, locale: Locale, count: number, sumAgorot: number): string {
  return t('desk.toast.batchDone', { count, amount: ilsText(locale, sumAgorot) });
}

/**
 * The announcer after a decision (§5.12): "{verb} · {what}. נותרו # פערים. הבא: {next}" (or the last-gap sentence);
 * `what` = the decided gap's title and the amount with its basis; `remaining` = remainingAfter(the count BEFORE the
 * decision); while single keys are on (the store, read by the caller at that moment) the undo key follows (R15).
 */
export function announceDecided(
  t: T,
  locale: Locale,
  verb: string,
  decided: QueueItem,
  amount: { agorot: bigint; basis: AmountBasis } | null,
  next: QueueItem | null,
  remaining: number,
  singleKeys: boolean,
  /** INV-04: the owner on another role's gap, "החלטתם במקום הניהול" (gap-decision `inPlaceEnding`). */
  inPlace: string | null = null,
): string {
  const what = withInPlace(t, decidedWhat(t, locale, decided, amount), inPlace);
  const said = next
    ? t('desk.sr.decided', {
        verb,
        what,
        count: remaining,
        next: [discrepancyLabel(t, next.type), itemName(locale, next)].filter(Boolean).join(', '),
      })
    : t('desk.sr.decidedLast', { verb, what });
  return withUndoKey(t, said, singleKeys);
}

/**
 * The announcer when the next gap is not known — the server holds more but its next page did not load: "{verb} ·
 * {what}" (the undo key after it while single keys are on). Never `desk.sr.decidedLast` ("אין עוד פערים"): the queue
 * is not empty. Composed with " · " as the bulk announcement is (§5.12: "{verb} · {desk.toast.batchDone}").
 */
export function announceDecidedNoNext(
  t: T,
  locale: Locale,
  verb: string,
  decided: QueueItem,
  amount: { agorot: bigint; basis: AmountBasis } | null,
  singleKeys: boolean,
  inPlace: string | null = null,
): string {
  return withUndoKey(t, `${verb} · ${withInPlace(t, decidedWhat(t, locale, decided, amount), inPlace)}`, singleKeys);
}

/**
 * INV-04: the announcer when the viewer may decide no other loaded gap while gaps routed to others stay open: "{verb} ·
 * {what}. אין פער שמחכה לכם" (never "אין עוד פערים": the desk is not empty). The undo key follows as in the others.
 */
export function announceNoneMine(
  t: T,
  locale: Locale,
  verb: string,
  decided: QueueItem,
  amount: { agorot: bigint; basis: AmountBasis } | null,
  singleKeys: boolean,
  inPlace: string | null = null,
): string {
  const what = withInPlace(t, decidedWhat(t, locale, decided, amount), inPlace);
  return withUndoKey(t, t('desk.sr.decidedNoneMine', { verb, what }), singleKeys);
}

/** The decided gap's words, ended with "החלטתם במקום …" when the owner decided another role's gap. */
function withInPlace(t: T, what: string, inPlace: string | null): string {
  return inPlace ? t('desk.sr.inPlace', { what, inPlace }) : what;
}

/** The decided gap in the announcer: its title and the amount with its basis (R7d). */
function decidedWhat(t: T, locale: Locale, decided: QueueItem, amount: { agorot: bigint; basis: AmountBasis } | null): string {
  return [rowTitle(t, locale, decided), amount ? `${ilsText(locale, amount.agorot)} ${basisText(t, amount.basis)}` : null]
    .filter(Boolean)
    .join(' · ');
}

/** R15: while single keys are on (the store, read by the caller at that moment) the undo key follows. */
function withUndoKey(t: T, said: string, singleKeys: boolean): string {
  return singleKeys ? `${said} ${t('desk.sr.undoKey')}` : said;
}

/**
 * The head's two lines as plain text (SPEC §5.2; the view renders the same words with <Template>, the count isolated):
 * 1. what is with the viewer, from the own routing in `byRouting`: "3 פערים אצלכם, ‏143.50 ₪ לפני מע״מ." (every basis
 *    of its open ₪, INV-00's `openAmountText`), "{gaps} אצלכם." with no ₪, "אין פער שמחכה לכם." when gaps are open
 *    elsewhere, "אין פערים פתוחים." when none is;
 * 2. "2 חשבוניות עם פער פתוח, ‏2,360.00 ₪ כולל מע״מ." (`summary.invoices`), or null when no invoice is open.
 */
export function headLines(
  t: T,
  locale: Locale,
  summary: Pick<QueueSummary, 'byRouting' | 'invoices'>,
): { mine: string; invoices: string | null } {
  const own = summary.byRouting.find((e) => e.mine);
  const open = summary.byRouting.reduce((n, e) => n + e.count, 0);
  let mine: string;
  if (own && own.count > 0) {
    const gaps = t('desk.head.gaps', { count: own.count, n: formatNumber(own.count, locale) });
    const who = midSentence(withWhom({ role: own.role, mine: true }, locale), locale);
    const amount = openAmountText(own.openAgorot, locale);
    mine = amount ? t('desk.head.mine', { gaps, who, amount }) : t('desk.head.mineNoSum', { gaps, who });
  } else {
    mine = open > 0 ? t('desk.head.noneMine') : t('desk.head.empty');
  }
  const inv = summary.invoices;
  const invoices =
    inv.count > 0
      ? t('desk.head.invoices', {
          invoices: countInvoicesText(inv.count, locale),
          amount: amountText(inv.totalInclVatAgorot, 'incl', locale),
        })
      : null;
  return { mine, invoices };
}

/** English row lines: INV-00's reason phrases are written to follow "because"; a line of its own starts upper-case. */
export function sentenceCase(text: string): string {
  return text.length > 0 ? text[0]!.toUpperCase() + text.slice(1) : text;
}
