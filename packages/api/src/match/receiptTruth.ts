import type { SQLWrapper } from 'drizzle-orm';
import { sql } from '@restomatch/db';

/**
 * Receipt truth (G-04): what the 3-way match, the consolidated cross-match and the
 * stock / ledger readers may treat as "received". ONE definition, used everywhere:
 *
 * - a goods receipt counts only once it is CLOSED (`completed` / `partial`) — a
 *   pending receipt is a receiver still at the door (W1-06 autosaves every tap);
 * - a gr_line counts only once someone COUNTED it — W1-06 creates every line
 *   eagerly at 0/0 and an undo writes 0/0 back, so "the row exists" is never a count;
 * - a PO is matchable / pinnable unless it is a `draft` (a walk-in's retro PO before
 *   the manager confirms it) or `cancelled`. A `closed` platform PO (MarketMan /
 *   Zester sync it closed before the invoice arrives) still matches.
 *
 * The SQL helpers take the table ALIAS so they work in Drizzle builders (default:
 * the table name, as Drizzle renders it) and in raw `db.execute(sql…)` queries
 * (`closedReceiptSql('gr')`, `countedLineSql('gl')`).
 */

type SqlFragment = ReturnType<typeof sql>;

const IDENT = /^[A-Za-z_][A-Za-z0-9_]*$/;
/** A quoted SQL identifier for an alias / table name (validated: never user input). */
function ident(alias: string): SqlFragment {
  if (!IDENT.test(alias)) throw new Error(`receiptTruth: bad SQL alias ${JSON.stringify(alias)}`);
  return sql.raw(`"${alias}"`);
}

// ── Receipts ──────────────────────────────────────────────────────────────────

/** Goods-receipt statuses whose counts are final enough to match against. */
export const RECEIPT_CLOSED = ['completed', 'partial'] as const;
export type ClosedReceiptStatus = (typeof RECEIPT_CLOSED)[number];
export const isReceiptClosed = (status: string | null | undefined): status is ClosedReceiptStatus =>
  (RECEIPT_CLOSED as readonly string[]).includes(status ?? '');

/** `<gr>.status IN ('completed','partial')`. */
export const closedReceiptSql = (gr = 'goods_receipts'): SqlFragment =>
  sql`${ident(gr)}."status" IN ('completed', 'partial')`;

// ── Counted lines ─────────────────────────────────────────────────────────────

/**
 * Which marker says "counted". `interim` reads the W1-06 shape (quantities, a
 * reason, the `damaged` / `count:<method>` tokens in condition_notes); `counted_at`
 * reads G-03's durable `gr_lines.counted_at` column. Switch with this ONE constant
 * once G-03 is deployed — never a runtime probe per query.
 */
export const COUNTED_MARKER: 'interim' | 'counted_at' = 'interim';

/**
 * The count-method tokens W1-06 stores in condition_notes (`_count.ts` METHOD_RE).
 * `bulk_as_ordered` is decision 20's "all arrived" attestation: it IS a count.
 */
export const COUNT_METHODS = ['bulk_as_ordered', 'spot_check', 'per_line'] as const;

/**
 * Postgres twin of `_count.ts` METHOD_RE `/\bcount:(…)\b/`. JS `\b` is an ASCII
 * word boundary, so it is spelled out with ASCII classes (Postgres `\y` would treat
 * Hebrew letters as word characters and disagree).
 */
const METHOD_PG = `(^|[^A-Za-z0-9_])count:(${COUNT_METHODS.join('|')})([^A-Za-z0-9_]|$)`;

/**
 * `<gl>` was counted. Interim ≡ `fromGrLine` (apps/web/app/dashboard/receiving/
 * [poId]/_count.ts) exactly: received > 0, or rejected > 0, or any reject reason,
 * or a note starting `damaged`, or a `count:<method>` token. (The quantities are
 * NUMERIC(12,3), so `> 0` is the client's `> 0.0005`.) A free-text note alone on
 * an untouched row is NOT a count.
 */
export function countedLineSql(gl = 'gr_lines'): SqlFragment {
  const t = ident(gl);
  if (COUNTED_MARKER === 'counted_at') return sql`${t}."counted_at" IS NOT NULL`;
  return sql`(${t}."qty_received" > 0 OR ${t}."qty_rejected" > 0 OR ${t}."reject_reason" IS NOT NULL OR coalesce(${t}."condition_notes", '') ~ '^damaged' OR coalesce(${t}."condition_notes", '') ~ ${sql.raw(`'${METHOD_PG}'`)})`;
}

// ── POs ───────────────────────────────────────────────────────────────────────

/** PO statuses that never enter the match: a draft (unconfirmed) or a cancelled order. */
export const PO_UNMATCHABLE = ['draft', 'cancelled'] as const;
/** PO statuses discovery may match an invoice against (`closed` included: the Zester case). */
export const PO_MATCHABLE = ['sent', 'confirmed', 'partial', 'closed'] as const;
/** PO statuses a re-match may stay pinned to. Same set as PO_MATCHABLE, named for its use. */
export const PO_PINNABLE = PO_MATCHABLE;
export type MatchablePoStatus = (typeof PO_MATCHABLE)[number];
export const isPoMatchable = (status: string | null | undefined): status is MatchablePoStatus =>
  (PO_MATCHABLE as readonly string[]).includes(status ?? '');
export const isPoPinnable = isPoMatchable;

/** `<po>.status NOT IN ('draft','cancelled')`. */
export const poMatchableSql = (po = 'purchase_orders'): SqlFragment =>
  sql`${ident(po)}."status" NOT IN ('draft', 'cancelled')`;
export const poPinnableSql = poMatchableSql;

// ── Delivery-note numbers ─────────────────────────────────────────────────────

/**
 * ONE normalisation of a delivery-note number (like an invoice number): a `ת.מ.` /
 * `ת״מ` / `ת"מ` prefix dropped, letters and digits only, upper-case, leading zeros
 * dropped — `ת.מ. 007702` = `7702`. Null when nothing is left.
 */
export function normalizeDeliveryNoteNumber(raw: string | number | null | undefined): string | null {
  if (raw == null) return null;
  const s = String(raw)
    .toUpperCase()
    .replace(/^\s*ת\s*[.״"׳']?\s*מ\s*[.״"׳']?\s*/, '')
    .replace(/^\s*DN\s*#?\s*/, '')
    .replace(/[^\p{L}\p{N}]/gu, '')
    .replace(/^0+/, '');
  return s.length > 0 ? s : null;
}

/** The note prefix in free text: `ת.מ.`, `ת.מ`, `ת"מ`, `ת״מ` (a mark between ת and מ is required: `תמר` is a date). */
const HE_PREFIX = String.raw`(?<![א-ת])ת\s*[.״"׳']\s*מ(?![א-ת])\s*[.״"׳']?`;
const DN_PREFIX = String.raw`\bDN\b`;
const NUM = String.raw`\s*#?\s*(\d[0-9A-Za-z]*)`;
const NOTE_RE = new RegExp(`(?:${HE_PREFIX}|${DN_PREFIX})${NUM}`, 'i');
/** A RANGE ("ת.מ. 61036-61043", "61036 עד 61043") — a month line: it bills the pool. */
const RANGE_RE = new RegExp(`(?:${HE_PREFIX}|${DN_PREFIX})\\s*#?\\s*\\d+\\s*(?:[-–—]|עד|to)\\s*\\d+`, 'i');
/** A LIST ("ת.מ. 61036, 61037", "61036/61037", "61036 ו-61037") — also the pool. */
const LIST_RE = new RegExp(`(?:${HE_PREFIX}|${DN_PREFIX})\\s*#?\\s*\\d+\\s*(?:[,،;/]|ו-?)\\s*\\d+`, 'i');

/**
 * The ONE delivery-note number named in free text (an invoice line, a receipt's
 * notes), normalised; null for none, a range or a list (those bill the month's pool).
 */
export function deliveryNoteNumberIn(text: string | null | undefined): string | null {
  if (!text) return null;
  if (RANGE_RE.test(text) || LIST_RE.test(text)) return null;
  const m = NOTE_RE.exec(text);
  return m ? normalizeDeliveryNoteNumber(m[1]!) : null;
}

/** Not a quantity, a price or a date: "9001, 12 ק״ג", "9001, 5.50". */
const NOT_A_QTY = String.raw`(?![0-9A-Za-z])(?!\s*(?:\.\d|%|₪|[x×*]|ש["״]ח|ק["״]?ג|קילו|גר|ג['׳]|יח|ל['׳]|ליטר|מ["״]ל|ארגז|קרטון|kg|gr?\b|l\b|ml\b))`;
/** A bare "משלוח" is a fee more often than a note: only with a number of four digits or more that is no sum. */
const BARE_DELIVERY = String.raw`(?<![א-ת])(?<!דמי )משלוח(?=\s*(?:מס['׳.]?\s*)?[:#]?\s*\d{4,}${NOT_A_QTY})`;
/** Every way a line says "delivery note": `ת.מ.`, `ת. משלוח`, `תעודה`, `תע׳`, `תעודת משלוח מס׳`, `משלוח 9077`, `DN`, `D.N.`, `delivery note`, `delivery no.`. */
const NOTE_WORDS = String.raw`(?:${HE_PREFIX}|(?<![א-ת])ת\s*[.״"׳']\s*משלוח|(?<![א-ת])[הולבמש]{0,2}תעוד(?:ה|ת|ות)(?:\s+ה?משלוח)?(?![א-ת])|(?<![א-ת])תע['׳.]|${BARE_DELIVERY}|${DN_PREFIX}|\bD\.\s*N\b\.?|\bdelivery\s+(?:notes?\b|(?=nos?\b|#)))\s*(?:מס(?:פר|פרי)?['׳.]?|nos?\.?)?\s*[:#–-]?\s*`;
const NOTES_RE = new RegExp(`${NOTE_WORDS}((?:[A-Za-z]{1,3}[-/]?)?\\d[0-9A-Za-z]*)((?:\\s*(?:[,،;/+&–—-]|ו-?|עד|and|to)\\s*(?:${NOTE_WORDS})?\\d+${NOT_A_QTY})*)`, 'gi');
const MORE_RE = new RegExp(`\\s*([,،;/+&–—-]|ו-?|עד|and|to)\\s*(?:${NOTE_WORDS})?(\\d+)`, 'gi');
const DATE_RE = /(?<!\d)\d{1,2}[./]\d{1,2}[./]\d{2,4}(?!\d)/g;
/** "05/10" after a number of three digits or more: the note's date. ("ת.מ. 12/10" may be two notes.) */
const SHORT_DATE_RE = /(?<=\d{3}[ ,;()–—-]{1,3})(?:0?[1-9]|[12]\d|3[01])[./](?:0?[1-9]|1[0-2])(?![\d./])/g;
/** More text than a line of an invoice has is not read: the patterns are slow on a text made to be slow. */
const MAX_LINE_TEXT = 300;
const lineText = (text: string) => {
  const t = text.replace(/\s+/g, ' ');
  return t.length <= MAX_LINE_TEXT ? t : t.slice(0, MAX_LINE_TEXT).replace(/[0-9A-Za-z]+$/, '');
};
/** The dates of a text taken out: the long ones, and the short ones that stand after a number. */
const withoutDates = (text: string) => lineText(text).replace(DATE_RE, ' ').replace(SHORT_DATE_RE, ' ').replace(/\(\s*\)/g, ' ');

/**
 * EVERY delivery-note number a line names, normalised, and the ranges it gives ("9001-9003", whose two
 * ends are among the numbers). Wider than {@link deliveryNoteNumberIn}, for a person's check of an
 * invoice (AU-09) and not for a comparison: it reads "תעודה 9077", lists and ranges, and when it is not
 * sure it names a number too many, which is a question, and not one too few. "9001/2" is 9001 and 9002.
 */
export function deliveryNoteNumbersIn(text: string | null | undefined): { numbers: string[]; ranges: Array<[number, number]> } {
  const numbers = new Set<string>();
  const ranges: Array<[number, number]> = [];
  const add = (raw: string) => {
    const n = normalizeDeliveryNoteNumber(raw);
    if (n) numbers.add(n);
  };
  for (const m of withoutDates(text ?? '').matchAll(NOTES_RE)) {
    let last = m[1]!;
    add(last);
    for (const [, separator, digits] of (m[2] ?? '').matchAll(MORE_RE)) {
      const next = digits!.length < last.length && /^\d+$/.test(last) ? last.slice(0, last.length - digits!.length) + digits! : digits!;
      add(next);
      if (/^(?:[–—-]|עד|to)$/i.test(separator!) && Number(next) > Number(last)) ranges.push([Number(last), Number(next)]);
      last = next;
    }
  }
  return { numbers: [...numbers], ranges };
}

/** What may stand beside a note's number and still say nothing but the note: its date, "לפי", "סה״כ". */
const BESIDE_A_NOTE = /(?<![א-תA-Za-z])(?:מתאריך|בתאריך|תאריך|מיום|ביום|מ-|לפי|עבור|בגין|סה["״]כ|סך הכל|date|dated|of|from|for|total)(?![א-תA-Za-z])/gi;
/** The one note of a text that says nothing else ("תעודת משלוח 9001 מתאריך 05/10"), normalised; else null. */
export function onlyNoteNumberIn(text: string | null | undefined): string | null {
  const { numbers, ranges } = deliveryNoteNumbersIn(text);
  if (numbers.length !== 1 || ranges.length > 0) return null;
  const rest = withoutDates(text ?? '').replace(NOTES_RE, ' ').replace(/\d{1,2}[./]\d{1,2}/g, ' ').replace(BESIDE_A_NOTE, ' ');
  return /[\p{L}\p{N}]/u.test(rest) ? null : numbers[0]!;
}

/** Postgres twins of the patterns (ARE has the same look-around; `''` is a quote inside the literal). */
const NOTE_PG_HE = `(?<![א-ת])ת\\s*[.״"׳'']\\s*מ(?![א-ת])\\s*[.״"׳'']?\\s*#?\\s*([0-9][0-9A-Za-z]*)`;
const NOTE_PG_DN = `(?<![A-Za-z0-9_])[Dd][Nn](?![A-Za-z0-9_])\\s*#?\\s*([0-9][0-9A-Za-z]*)`;

/** The SQL twin of {@link normalizeDeliveryNoteNumber} over an already-extracted token. */
const normalizeSql = (token: SqlFragment): SqlFragment =>
  sql`nullif(regexp_replace(regexp_replace(upper(${token}), '[^[:alnum:]]', '', 'g'), '^0+', ''), '')`;

/**
 * The delivery-note number in a text column (a receipt's `notes`: `ת.מ. <n>`),
 * normalised exactly like {@link deliveryNoteNumberIn}. `col` is a column
 * reference (`goodsReceipts.notes`, or `sql\`gr.notes\`` in raw SQL).
 */
export function deliveryNoteNumberSql(col: SQLWrapper): SqlFragment {
  const he = sql`(regexp_match(${col}, ${sql.raw(`'${NOTE_PG_HE}'`)}))[1]`;
  const dn = sql`(regexp_match(${col}, ${sql.raw(`'${NOTE_PG_DN}'`)}))[1]`;
  return sql`${normalizeSql(sql`coalesce(${he}, ${dn})`)}`;
}
