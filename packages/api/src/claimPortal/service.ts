import { restaurants, sql, eq, recoveryEvents, type Database, type RecoveryStatus } from '@restomatch/db';
import { logDomainEvent } from '../activity';
import { vatBasisOf, type VatBasis } from '../lib/claims';
import { featureEnabled } from '../lib/features';
import { printedNumberSql } from '../lib/printedNumber';
import { canTransition, stampFor } from '../recovery/lifecycle';
import type { LetterLineFacts } from '../recovery/lineMath';
import { priceBasesOf, type LetterPriceBasis } from '../recovery/priceBasis';
import { signClaimToken, verifyClaimToken, type ClaimLinkClaims } from './token';

/**
 * H-06ʰ — the supplier's reply link for a "מכתב בקשת זיכוי".
 *
 * SECURITY MODEL (copies wave-1 supplierConfirm, minus the DB row)
 *  - The token is signed and stateless (token.ts). `resolveClaimLink` is the ONLY
 *    read that runs before a tenant is known; it reads one restaurants row (the
 *    flag) on the caller's auth connection. Everything else runs inside the
 *    link's withRestaurant() transaction under RLS, with explicit
 *    `restaurant_id` AND `supplier_id` filters on every statement.
 *  - A c2 link = ONE `claim_letters` row: exactly its claims, and nothing at all
 *    (NOT_FOUND, as a forged link) unless the letter is recorded as sent, belongs
 *    to this restaurant and supplier, and was not taken back. Its ₪ are the
 *    letter's own (`content_snapshot`), less what was credited since.
 *  - A c1 link = one supplier of one restaurant: the claims in `letter_sent`
 *    whose `letter_sent_at ≤ issuedAt`. Claims sent later need a new link.
 *  - The supplier can move a line only `letter_sent → acknowledged` ("מאשרים")
 *    or `letter_sent → disputed` ("נבדוק יחד"). The first answer per line wins.
 *    No ₪ is ever written: no amount, no credit, no credit_notes row — a credit
 *    is recorded by the restaurant from the real חשבונית זיכוי.
 *  - The view is a supplier-safe projection: no internal note, no type code, no
 *    status word, nothing about another supplier. How a sum was reached is told
 *    only from the letter's own record (`facts`): the numbers it printed.
 */

export type ClaimLinkError = 'NOT_FOUND' | 'EXPIRED';
export type ClaimLink = ClaimLinkClaims;

/** Lines one link may show (and one answer may touch). */
export const MAX_LETTER_LINES = 200;
export const MAX_NOTE_CHARS = 500;
export const MAX_CREDIT_NOTE_NUMBER_CHARS = 64;

type Row = Record<string, unknown>;
const rowsOf = (res: unknown): Row[] => (Array.isArray(res) ? (res as Row[]) : ((res as { rows?: Row[] }).rows ?? []));

/**
 * Token → link. Malformed / forged / portal-off / unknown restaurant / `recovery`
 * flag off ⇒ NOT_FOUND (indistinguishable); a genuine link past its lifetime ⇒ EXPIRED.
 * An expired c2 carries `link`: ask `letterIsOut` inside the tenant before saying "expired".
 */
export async function resolveClaimLink(
  adminDb: Database,
  token: string,
  now: Date = new Date(),
  env: NodeJS.ProcessEnv = process.env,
): Promise<{ ok: true; link: ClaimLink } | { ok: false; error: ClaimLinkError; link?: ClaimLink }> {
  const v = verifyClaimToken(token, now, env);
  const named = v.ok ? v.claims : v.link;
  if (!named) return v.ok ? { ok: false, error: 'NOT_FOUND' } : v;
  const [r] = await adminDb
    .select({ settings: restaurants.settings })
    .from(restaurants)
    .where(eq(restaurants.id, named.restaurantId))
    .limit(1);
  if (!r || !featureEnabled(r.settings, 'recovery', env)) return { ok: false, error: 'NOT_FOUND' };
  return v.ok ? { ok: true, link: v.claims } : v;
}

/** The reason a line is in the letter, in partner wording (GLOSSARY §1a/§2). Never a type code. */
export type ClaimLineReason =
  | 'price'
  | 'orderPrice'
  | 'agreedPrice'
  | 'usualPrice'
  | 'quantity'
  | 'overOrder'
  | 'underOrder'
  | 'missing'
  | 'unit'
  | 'duplicate'
  | 'vat'
  | 'total'
  | 'other';

const REASON_BY_TYPE: Record<string, ClaimLineReason> = {
  QTY_SHORT: 'underOrder',
  MISSING_ON_INVOICE: 'missing',
  UNORDERED_ITEM: 'other',
  UNORDERED_ARRIVAL: 'other',
  UNIT_MISMATCH: 'unit',
  DUPLICATE_INVOICE: 'duplicate',
  VAT_MISMATCH: 'vat',
  TOTAL_MISMATCH: 'total',
};

/** The letter's own word for what the price was compared with; `price` is the one in the restaurant's books. */
const PRICE_REASON: Record<LetterPriceBasis, ClaimLineReason> = { order: 'orderPrice', agreed: 'agreedPrice', usual: 'usualPrice', ours: 'price' };

/** A QTY_OVER blocks when more was billed than came; otherwise more came than was ordered, and the bill is for what came. */
function reasonOf(type: string, severity: string, basis: LetterPriceBasis | null): ClaimLineReason {
  if (type === 'PRICE_HIGHER') return PRICE_REASON[basis ?? 'ours'];
  if (type === 'QTY_OVER') return severity === 'block' ? 'quantity' : 'overOrder';
  return REASON_BY_TYPE[type] ?? 'other';
}

export interface ClaimLetterLine {
  claimId: string;
  /** As printed on the paper, also while another invoice holds that number. Null: none is known. */
  invoiceNumber: string | null;
  /** Invoice date, `YYYY-MM-DD` (the restaurant's calendar date). */
  invoiceDate: string | null;
  item: string | null;
  itemEn: string | null;
  reason: ClaimLineReason;
  /** What the letter still asks for on this line, integer agorot. */
  amountAgorot: number;
  /** What that amount is counted in: the letter's own rule. */
  basis: VatBasis;
  /**
   * How the letter reached the sum, as it was printed in it; never today's numbers. Null: the letter printed no
   * calculation, went out before it kept one, or is not named by this link.
   */
  facts: LetterLineFacts | null;
}

export interface ClaimLetterView {
  restaurantName: string;
  supplierName: string | null;
  supplierNameEn: string | null;
  /** When the letter went out (the earliest `letter_sent_at` among its lines). */
  sentAt: string | null;
  expiresAt: string;
  lines: ClaimLetterLine[];
  /** Every line added up, whatever its VAT basis: a check figure, never shown. */
  totalAgorot: number;
  /** What the page shows: one sum for each VAT basis, before VAT first. */
  totals: { basis: VatBasis; agorot: number }[];
}

/** Which claims this link may reach: its letter (c2), or what was sent to the supplier before it was issued (c1). */
function scopeSql(link: ClaimLink) {
  return link.letterId
    ? sql`AND c.letter_id = ${link.letterId}::uuid`
    : sql`AND c.letter_sent_at <= ${link.issuedAt.toISOString()}::timestamptz`;
}

interface LetterRow {
  /** What the letter asked on each claim, what was already credited then, how it named the price and how it reached the sum. */
  lines: Map<string, { amountAgorot: number; creditedAgorot: number; priceBasis: LetterPriceBasis | null; facts: LetterLineFacts | null }>;
}

/** The c2 link's letter when it is out (recorded as sent, not taken back), else null. */
async function loadLetterRow(db: Database, link: ClaimLink, opts: { lock?: boolean } = {}): Promise<LetterRow | null> {
  const [row] = rowsOf(
    await db.execute(sql`
      SELECT content_snapshot -> 'lines' AS lines
      FROM claim_letters
      WHERE id = ${link.letterId}::uuid
        AND restaurant_id = ${link.restaurantId}
        AND supplier_id = ${link.supplierId}
        AND status IN ('sent', 'answered')
      ${opts.lock ? sql`FOR UPDATE` : sql``}
    `),
  );
  if (!row) return null;
  const lines = (Array.isArray(row.lines) ? row.lines : []) as {
    claimId: string;
    amountAgorot: number;
    creditedAgorot: number;
    priceBasis?: LetterPriceBasis | null;
    facts?: LetterLineFacts | null;
  }[];
  return {
    lines: new Map(
      lines.map((l) => [
        l.claimId,
        { amountAgorot: Number(l.amountAgorot), creditedAgorot: Number(l.creditedAgorot), priceBasis: l.priceBasis ?? null, facts: l.facts ?? null },
      ]),
    ),
  };
}

/** Is the letter of this link out? A c1 link names no letter: always true. Run inside the link's tenant. */
export async function letterIsOut(db: Database, link: ClaimLink): Promise<boolean> {
  return !link.letterId || (await loadLetterRow(db, link)) !== null;
}

/**
 * The lines the page shows, and therefore the only ones an answer may touch:
 * one function for both, so they cannot drift apart.
 */
async function shownRows(db: Database, link: ClaimLink, letter: LetterRow | null): Promise<(Row & { asked: number })[]> {
  const rows = rowsOf(
    await db.execute(sql`
      SELECT c.id, c.amount_agorot, c.credited_agorot, c.letter_sent_at,
             d.id AS discrepancy_id, d.type AS discrepancy_type, d.severity,
             ${printedNumberSql('i')} AS invoice_number, to_char(i.invoice_date AT TIME ZONE tz.tz, 'YYYY-MM-DD') AS invoice_date,
             COALESCE(p.canonical_name, il.raw_description) AS item,
             COALESCE(p.name_en, il.raw_description_en) AS item_en
      ${linesSql(link)}
      ${LINE_ORDER}
      LIMIT ${MAX_LETTER_LINES}
    `),
  );
  return rows
    .map((r) => {
      const credited = Number(r.credited_agorot);
      const sent = letter?.lines.get(String(r.id));
      const asked = sent ? sent.amountAgorot - Math.max(0, credited - sent.creditedAgorot) : Number(r.amount_agorot) - credited;
      return { ...r, asked: Math.max(0, asked) };
    })
    .filter((r) => r.asked > 0);
}

function linesSql(link: ClaimLink) {
  return sql`
    FROM recovery_claims c
    CROSS JOIN (SELECT COALESCE(timezone, 'Asia/Jerusalem') AS tz FROM restaurants WHERE id = ${link.restaurantId}) tz
    JOIN discrepancies d ON d.id = c.discrepancy_id AND d.restaurant_id = ${link.restaurantId}
    LEFT JOIN invoices i ON i.id = c.invoice_id AND i.restaurant_id = ${link.restaurantId}
    LEFT JOIN products p ON p.id = d.product_id AND p.restaurant_id = ${link.restaurantId}
    -- G-09 (round 12 #12): a carrier's finding may sit on a line of a page "included in" it.
    LEFT JOIN invoice_lines il ON il.id = d.invoice_line_id AND (il.invoice_id = c.invoice_id OR EXISTS (
      SELECT 1 FROM invoices m WHERE m.id = il.invoice_id AND m.restaurant_id = ${link.restaurantId}
        AND m.ocr_payload -> 'raw' -> 'paidWith' ->> 'invoiceId' = c.invoice_id::text))
    WHERE c.restaurant_id = ${link.restaurantId}
      AND c.supplier_id = ${link.supplierId}
      AND c.status = 'letter_sent'
      AND c.letter_sent_at IS NOT NULL
      ${scopeSql(link)}
      AND c.amount_agorot > c.credited_agorot
  `;
}

/** The view's order: the answer accepts exactly the lines the page can show. */
const LINE_ORDER = sql`ORDER BY i.invoice_date ASC NULLS LAST, i.invoice_number ASC NULLS LAST, c.claimed_at ASC, c.id`;

/**
 * The letter as the supplier sees it. `db` must be the link's tenant
 * transaction (withRestaurant). Returns null (the page says "not found") when
 * a c2 link's letter is not out, or the restaurant row is not visible.
 */
export async function loadClaimLetter(db: Database, link: ClaimLink): Promise<ClaimLetterView | null> {
  const head = rowsOf(
    await db.execute(sql`
      SELECT r.name AS restaurant_name, s.name AS supplier_name, s.name_en AS supplier_name_en
      FROM restaurants r
      LEFT JOIN suppliers s ON s.id = ${link.supplierId} AND s.restaurant_id = r.id
      WHERE r.id = ${link.restaurantId}
    `),
  )[0];
  if (!head) return null;
  const letter = link.letterId ? await loadLetterRow(db, link) : null;
  if (link.letterId && !letter) return null;
  const rows = await shownRows(db, link, letter);
  // The page says what the letter said; a link that names no letter asks the same rule the letter asks.
  const asked = rows.filter((r) => r.discrepancy_type === 'PRICE_HIGHER' && !letter?.lines.get(String(r.id))?.priceBasis);
  const bases = await priceBasesOf(db, link.restaurantId, asked.map((r) => String(r.discrepancy_id)));
  let sentAt: Date | null = null;
  const lines: ClaimLetterLine[] = rows.map((r) => {
      const sent = r.letter_sent_at ? new Date(r.letter_sent_at as string) : null;
      if (sent && (!sentAt || sent < sentAt)) sentAt = sent;
      return {
        claimId: String(r.id),
        invoiceNumber: (r.invoice_number as string | null) ?? null,
        invoiceDate: (r.invoice_date as string | null) ?? null,
        item: (r.item as string | null) ?? null,
        itemEn: (r.item_en as string | null) ?? null,
        reason: reasonOf(String(r.discrepancy_type), String(r.severity), letter?.lines.get(String(r.id))?.priceBasis ?? bases.get(String(r.discrepancy_id)) ?? null),
        amountAgorot: r.asked,
        basis: vatBasisOf(String(r.discrepancy_type)),
        facts: letter?.lines.get(String(r.id))?.facts ?? null,
      };
    });
  return {
    restaurantName: String(head.restaurant_name),
    supplierName: (head.supplier_name as string | null) ?? null,
    supplierNameEn: (head.supplier_name_en as string | null) ?? null,
    sentAt: sentAt ? (sentAt as Date).toISOString() : null,
    expiresAt: link.expiresAt.toISOString(),
    lines,
    totalAgorot: lines.reduce((s, l) => s + l.amountAgorot, 0),
    totals: (['excl', 'incl', 'vat'] as const)
      .map((basis) => ({ basis, agorot: lines.reduce((s, l) => (l.basis === basis ? s + l.amountAgorot : s), 0) }))
      .filter((t) => t.agorot > 0),
  };
}

export type ClaimAnswer = 'agree' | 'check';

export interface ClaimAnswerInput {
  lines: { claimId: string; answer: ClaimAnswer; note?: string | null }[];
  /** The number of the חשבונית זיכוי the supplier says they will issue / issued. Recorded as text only. */
  creditNoteNumber?: string | null;
  note?: string | null;
}

export type ClaimAnswerResult =
  | { ok: true; acknowledged: number; checking: number }
  | { ok: false; error: 'INVALID_LINES' | 'ALREADY_ANSWERED' | 'NOT_FOUND' };

/** The bell's row of a supplier's "מאשרים" (`activity_events.metadata.kind`). Only the roles that see the credits get it: routers/activity.ts. */
export const SUPPLIER_AGREED = 'claim.supplier_agreed';

const TARGET: Record<ClaimAnswer, RecoveryStatus> = { agree: 'acknowledged', check: 'disputed' };
const ANSWER_HE: Record<ClaimAnswer, string> = { agree: 'מאשרים', check: 'נבדוק יחד' };

/** Strip control characters (keeps \n) and trim; caps length. */
function clean(s: string | null | undefined, max: number): string | null {
  if (s == null) return null;
  // eslint-disable-next-line no-control-regex
  const t = s.replace(/[\u0000-\u0009\u000B-\u001F\u007F\u061C\u200B-\u200F\u2028\u2029\u202A-\u202E\u2060\u2066-\u2069\uFEFF]/g, '').trim();
  return t ? t.slice(0, max) : null;
}

/**
 * Record the supplier's answer. `db` must be the link's tenant transaction:
 * every line is checked and moved in it, so the answer is all-or-nothing.
 *  - an empty list, a duplicate id, or an id that is not this letter's ⇒ INVALID_LINES;
 *  - a line of this letter that is no longer `letter_sent` ⇒ ALREADY_ANSWERED;
 *  - a c2 link whose letter is not out (never sent, taken back) ⇒ NOT_FOUND.
 * The claim's own (internal) `note` is never overwritten: the supplier's words
 * go into the recovery_events row only, with `actor_id` NULL.
 */
export async function submitClaimAnswer(
  db: Database,
  link: ClaimLink,
  input: ClaimAnswerInput,
  now: Date = new Date(),
): Promise<ClaimAnswerResult> {
  const ids = input.lines.map((l) => l.claimId);
  if (ids.length === 0 || ids.length > MAX_LETTER_LINES || new Set(ids).size !== ids.length) {
    return { ok: false, error: 'INVALID_LINES' };
  }
  // Every id must belong to this restaurant + supplier and to this letter,
  // whatever its status now. Locked for the transition.
  const held = rowsOf(
    await db.execute(sql`
      SELECT c.id, c.status
      FROM recovery_claims c
      WHERE c.restaurant_id = ${link.restaurantId}
        AND c.supplier_id = ${link.supplierId}
        AND c.letter_sent_at IS NOT NULL
        ${scopeSql(link)}
        AND c.id IN (${sql.join(
          ids.map((id) => sql`${id}::uuid`),
          sql`, `,
        )})
      FOR UPDATE OF c
    `),
  );
  // The letter is read after its claims are locked, in the take-back's own order (claims, then
  // letter): a take-back that got in first reads "not found" here, and of two answers to
  // different lines the second sees the first, so the last one closes the letter.
  const letter = link.letterId ? await loadLetterRow(db, link, { lock: true }) : null;
  if (link.letterId && !letter) return { ok: false, error: 'NOT_FOUND' };
  if (held.length !== ids.length) return { ok: false, error: 'INVALID_LINES' };
  if (held.some((h) => h.status !== 'letter_sent')) return { ok: false, error: 'ALREADY_ANSWERED' };
  // Exactly the page's line set (same joins, credited filter, order and cap):
  // a line the supplier was never shown cannot be answered.
  const shown = new Map((await shownRows(db, link, letter)).map((r) => [String(r.id), r]));
  if (ids.some((id) => !shown.has(id))) return { ok: false, error: 'INVALID_LINES' };

  const creditNo = clean(input.creditNoteNumber, MAX_CREDIT_NOTE_NUMBER_CHARS);
  const general = clean(input.note, MAX_NOTE_CHARS);
  let acknowledged = 0;
  let checking = 0;
  for (const line of input.lines) {
    const to = TARGET[line.answer];
    if (!canTransition('letter_sent', to)) return { ok: false, error: 'INVALID_LINES' };
    const stamp = stampFor(to);
    const parts = [`תשובת הספק בקישור: ${ANSWER_HE[line.answer]}`];
    const own = clean(line.note, MAX_NOTE_CHARS);
    if (own) parts.push(`הערה: ${own}`);
    if (creditNo) parts.push(`מס׳ חשבונית זיכוי: ${creditNo}`);
    if (general) parts.push(`הערה כללית: ${general}`);
    const stampSql =
      stamp === 'acknowledgedAt' ? sql`, acknowledged_at = ${now.toISOString()}::timestamptz` : sql``;
    const res = await db.execute(sql`
      UPDATE recovery_claims SET status = ${to}, updated_at = ${now.toISOString()}::timestamptz ${stampSql}
      WHERE id = ${line.claimId}::uuid
        AND restaurant_id = ${link.restaurantId}
        AND supplier_id = ${link.supplierId}
        AND status = 'letter_sent'
      RETURNING id
    `);
    if (rowsOf(res).length !== 1) throw new Error('claim portal: a locked line changed under the answer');
    await db.insert(recoveryEvents).values({
      restaurantId: link.restaurantId,
      claimId: line.claimId,
      fromStatus: 'letter_sent',
      toStatus: to,
      actorId: null,
      note: parts.join(' · '),
      createdAt: now,
    });
    if (to === 'acknowledged') acknowledged++;
    else checking++;
  }
  if (link.letterId) {
    await db.execute(sql`
      UPDATE claim_letters SET status = 'answered', version = version + 1
      WHERE id = ${link.letterId}::uuid AND restaurant_id = ${link.restaurantId} AND status = 'sent'
        AND NOT EXISTS (SELECT 1 FROM recovery_claims c
          WHERE c.letter_id = claim_letters.id AND c.restaurant_id = ${link.restaurantId} AND c.status = 'letter_sent')
    `);
  }
  await tellAgreed(db, link, input.lines.filter((l) => l.answer === 'agree').map((l) => shown.get(l.claimId)!));
  return { ok: true, acknowledged, checking };
}

/**
 * "מאשרים" is seen where the day's events are (the bell, "מה קרה"): one row for an answer, in its own transaction.
 * What the supplier asked to check together is a task already, in the same panel, so it is not in the row. The ₪
 * are the page's own and stand only in `amountAgorot`, with their VAT basis; two bases are never one sum, and then
 * the row gives the number of lines alone. A row that cannot be written never takes the answer with it.
 */
async function tellAgreed(db: Database, link: ClaimLink, agreed: (Row & { asked: number })[]): Promise<void> {
  if (agreed.length === 0) return;
  try {
    await db.transaction(async (raw) => {
      const sp = raw as unknown as Database;
      const [supplier] = rowsOf(
        await sp.execute(sql`SELECT name, name_en FROM suppliers WHERE id = ${link.supplierId} AND restaurant_id = ${link.restaurantId}`),
      );
      const [basis, second] = new Set(agreed.map((l) => vatBasisOf(String(l.discrepancy_type))));
      await logDomainEvent(sp, {
        restaurantId: link.restaurantId,
        kind: SUPPLIER_AGREED,
        title: SUPPLIER_AGREED,
        entityType: link.letterId ? 'claim_letter' : 'supplier',
        entityId: link.letterId ?? link.supplierId,
        metadata: {
          v: 2,
          supplierId: link.supplierId,
          supplierName: (supplier?.name as string | null) ?? null,
          supplierNameEn: (supplier?.name_en as string | null) ?? null,
          letterId: link.letterId,
          count: agreed.length,
          ...(second ? {} : { amountAgorot: agreed.reduce((s, l) => s + l.asked, 0), basis }),
        },
        throwOnError: true,
      });
    });
  } catch (err) {
    console.error('[claim portal] the answer is kept, its activity row is not', err);
  }
}

/**
 * Mint the reply link for a supplier's sent letter. `db` must be scoped to
 * `restaurantId` (a member transaction). Returns null when the portal is off,
 * the supplier is not this restaurant's, or nothing of theirs is in
 * `letter_sent`. With a `letterId` the claims must be that letter's: a fresh
 * link to the same letter, for a reminder. The raw token is returned once and
 * never stored.
 */
export async function mintClaimLink(
  db: Database,
  restaurantId: string,
  supplierId: string,
  opts: { now?: Date; env?: NodeJS.ProcessEnv; /** claim_letters.id (signed into a c2 token). */ letterId?: string | null } = {},
): Promise<{ token: string; expiresAt: Date } | null> {
  const env = opts.env ?? process.env;
  const now = opts.now ?? new Date();
  const [row] = rowsOf(
    await db.execute(sql`
      SELECT count(*)::int AS n
      FROM recovery_claims c
      JOIN suppliers s ON s.id = c.supplier_id AND s.restaurant_id = ${restaurantId}
      WHERE c.restaurant_id = ${restaurantId}
        AND c.supplier_id = ${supplierId}
        AND c.status = 'letter_sent'
        AND c.letter_sent_at IS NOT NULL
        AND c.letter_sent_at <= ${now.toISOString()}::timestamptz
        ${
          opts.letterId
            ? sql`AND c.letter_id = ${opts.letterId}::uuid AND EXISTS (SELECT 1 FROM claim_letters l
                WHERE l.id = c.letter_id AND l.restaurant_id = ${restaurantId} AND l.supplier_id = ${supplierId} AND l.status IN ('sent', 'answered'))`
            : sql``
        }
    `),
  );
  // The page shows MAX_LETTER_LINES at most: a longer letter has no link, rather than a page that differs from it.
  if (!row || Number(row.n) === 0 || (opts.letterId && Number(row.n) > MAX_LETTER_LINES)) return null;
  try {
    const { token, expiresAt } = signClaimToken({ restaurantId, supplierId, letterId: opts.letterId ?? null, now }, env);
    return { token, expiresAt };
  } catch {
    return null;
  }
}

/** Absolute link for a raw token (`/s/c/<token>`). */
export function claimLinkUrl(baseUrl: string, token: string): string {
  let end = baseUrl.length;
  while (end > 0 && baseUrl.charCodeAt(end - 1) === 47) end--;
  return `${baseUrl.slice(0, end)}/s/c/${token}`;
}
