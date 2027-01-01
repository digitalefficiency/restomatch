import { createHash, randomUUID } from 'node:crypto';
import { TRPCError } from '@trpc/server';
import { expectedSourceOf } from '@restomatch/charts';
import { and, claimLetters, eq, inArray, sql, suppliers, type Database } from '@restomatch/db';
import { claimLinkUrl, MAX_LETTER_LINES } from '../claimPortal/service';
import { claimPortalSecret, signClaimToken, verifyClaimToken } from '../claimPortal/token';
import { poRefOf } from '../orders/supplierMessage';
import { supplierRefSql } from '../orders/supplierRef';
import { owedAgorot } from './owed';
import { CLAIM_ANSWER_DAYS, vatBasisOf, type VatBasis } from '../lib/claims';
import { isFeatureOn } from '../lib/featureGate';
import { supplierAppBaseUrl } from '../supplierConfirm/documentExtension';
import { assertSupplierOwned } from '../tenant';
import { validEmail, waPhoneE164 } from './chase';
import { lockClaims, lockRecovery, transitionClaims, UNSEND_WINDOW_MINUTES } from './service';

export { UNSEND_WINDOW_MINUTES };

/**
 * Claim letters (W2-10, leaks-06 / deep-fix class 6): ONE draft per supplier,
 * built ONLY from that supplier's `recovery_claims` in status `claimed` with ₪
 * still owed. Never from leak-breakdown sums and never from an undecided gap
 * (decision 18): a discrepancy only reaches a letter after its decision
 * materialised a claim. Each claim sits in exactly ONE section of ONE letter
 * (decision 19, one channel per state):
 *  - `beforePayment` "לקיזוז לפני תשלום": the invoice is not paid yet — offset it;
 *  - `forCredit` "לזיכוי": the invoice is paid — ask for a credit note.
 * Σ letter = Σ its claims' outstanding agorot, to the agora (integer agorot).
 *
 * A draft is computed, never saved. The press that sends it writes one
 * `claim_letters` row (running number, channel, the letter as it went out) and
 * points its claims at it, in the transaction that moves them to `letter_sent`.
 */

type Row = Record<string, unknown>;
const rowsOf = (res: unknown): Row[] => (Array.isArray(res) ? (res as Row[]) : ((res as { rows?: Row[] }).rows ?? []));
const num = (v: unknown): number | null => (v == null ? null : Number(v));
const iso = (v: unknown): string | null => (v == null ? null : v instanceof Date ? v.toISOString() : new Date(String(v)).toISOString());

/**
 * What the billed price of a PRICE_HIGHER line was compared with, so a letter never names an order or
 * an agreement that is not there: the order's own price; another agreed price (a contract's, or one
 * the order's line no longer shows); or this supplier's own prices of the last 90 days (the p90 rule).
 */
export type LetterPriceBasis = 'order' | 'agreed' | 'usual';

function priceBasisOf(r: Row): LetterPriceBasis | null {
  if (r.type !== 'PRICE_HIGHER') return null;
  if (expectedSourceOf(String(r.type), (r.tolerance_used as string | null) ?? null) === 'p90') return 'usual';
  const units4 = (v: unknown) => (v == null ? null : Math.round(Number(v) * 10_000));
  const ordered = r.po_id == null ? null : units4(r.unit_price_expected);
  return ordered !== null && ordered === units4(r.expected_value) ? 'order' : 'agreed';
}

const orderRefOf = (r: Row): string | null =>
  (r.po_ref as string | null) ?? (r.po_id != null && r.sent_channel != null ? poRefOf(String(r.po_id)) : null);

export interface ClaimLetterLine {
  claimId: string;
  discrepancyId: string;
  invoiceId: string | null;
  invoiceNumber: string | null;
  invoiceDate: string | null;
  invoicePaid: boolean;
  type: string;
  severity: string | null;
  productName: string | null;
  productNameEn: string | null;
  lineDescription: string | null;
  lineDescriptionEn: string | null;
  /** ₪ asked on this line: the claim's outstanding agorot (never recomputed). */
  amountAgorot: number;
  basis: VatBasis;
  /** The engine's expected / actual / Δ — display only (the why line). */
  expected: number | null;
  actual: number | null;
  deltaAmount: number | null;
  priceBasis: LetterPriceBasis | null;
  /** The order's number as the supplier knows it: theirs, or ours when the order was sent from here. */
  poRef: string | null;
  /** The day of that order (sent, else made here); null with no order, or one imported without its day. */
  orderDate: string | null;
  /** Evidence links (originals): the invoice, and the delivery receipt when there is one. */
  evidence: { invoiceId: string | null; goodsReceiptId: string | null; receivedAt: string | null; hasDockPhoto: boolean };
  claimedAt: string;
}

export interface ClaimLetter {
  supplierId: string | null;
  supplierName: string | null;
  supplierNameEn: string | null;
  beforePayment: ClaimLetterLine[];
  forCredit: ClaimLetterLine[];
  beforePaymentAgorot: number;
  forCreditAgorot: number;
  totalAgorot: number;
  /** Every claim of this letter — what "mark as sent" moves (expected status `claimed`). */
  claimIds: string[];
}

export async function buildClaimLetters(db: Database, restaurantId: string, opts: { supplierId?: string } = {}): Promise<ClaimLetter[]> {
  const res = await db.execute(sql`
    SELECT c.id, c.discrepancy_id, c.invoice_id, c.supplier_id, c.claimed_at,
           GREATEST(0, c.amount_agorot - c.credited_agorot) AS outstanding, c.credited_agorot,
           mr.invoice_id AS finding_invoice_id,
           s.name AS supplier_name, s.name_en AS supplier_name_en,
           i.invoice_number, COALESCE(i.invoice_date, i.created_at) AS invoice_date, (i.status = 'paid') AS paid,
           d.type, d.severity, d.expected_value, d.actual_value, d.delta_amount,
           p.canonical_name AS product_name, p.name_en AS product_name_en,
           il.raw_description AS line_description, il.raw_description_en AS line_description_en,
           d.tolerance_used, pl.unit_price_expected, po.id AS po_id, po.sent_channel, ${supplierRefSql(sql`po`)} AS po_ref,
           COALESCE(po.sent_at, CASE WHEN po.source_platform IS NULL THEN po.created_at END) AS po_date,
           gr.id AS gr_id, gr.received_at, (jsonb_array_length(COALESCE(gr.photos, '[]'::jsonb)) > 0) AS has_photo
    FROM recovery_claims c
    JOIN discrepancies d ON d.id = c.discrepancy_id AND d.restaurant_id = ${restaurantId}
    LEFT JOIN match_runs mr ON mr.id = d.match_run_id AND mr.restaurant_id = ${restaurantId}
    -- The gap's own order line first: an invoice of several orders has none on its match. A walk-in is no order.
    LEFT JOIN po_lines pl ON pl.id = d.po_line_id
    LEFT JOIN purchase_orders po ON po.id = COALESCE(pl.po_id, mr.po_id) AND po.restaurant_id = ${restaurantId}
      AND COALESCE(po.source_ref, '') NOT LIKE 'walk_in:%'
    LEFT JOIN goods_receipts gr ON gr.id = mr.gr_id AND gr.restaurant_id = ${restaurantId}
    LEFT JOIN suppliers s ON s.id = c.supplier_id AND s.restaurant_id = ${restaurantId}
    LEFT JOIN invoices i ON i.id = c.invoice_id AND i.restaurant_id = ${restaurantId}
    LEFT JOIN products p ON p.id = d.product_id AND p.restaurant_id = ${restaurantId}
    -- G-09 (round 12 #12): a carrier's finding may sit on a line of a page "included in" it.
    LEFT JOIN invoice_lines il ON il.id = d.invoice_line_id AND (il.invoice_id = c.invoice_id OR EXISTS (
      SELECT 1 FROM invoices m WHERE m.id = il.invoice_id AND m.restaurant_id = ${restaurantId}
        AND m.ocr_payload -> 'raw' -> 'paidWith' ->> 'invoiceId' = c.invoice_id::text))
    WHERE c.restaurant_id = ${restaurantId}
      AND c.status = 'claimed'
      AND c.amount_agorot > c.credited_agorot
      ${opts.supplierId ? sql`AND c.supplier_id = ${opts.supplierId}` : sql``}
    ORDER BY c.claimed_at, c.id
  `);
  const rows = rowsOf(res);
  // G-14 Q3 R4-2: a letter asks for a claim's share of its invoice's cap (the one allocator: live
  // claims first, at LEAST(claim, |Δ|)) less what was credited — never Σ stored amounts above the
  // cap (an invoice total lowered after the claims were made). A claim the cap leaves ₪0 is not asked.
  const owedOf = await owedAgorot(db, restaurantId, rows as never);
  const groups = new Map<string, ClaimLetter>();
  for (const [k, r] of rows.entries()) {
    const owed = owedOf[k]!;
    if (owed <= 0) continue;
    const key = r.supplier_id == null ? `name:${String(r.supplier_name ?? '').trim()}` : String(r.supplier_id);
    let g = groups.get(key);
    if (!g) {
      g = {
        supplierId: (r.supplier_id as string | null) ?? null,
        supplierName: (r.supplier_name as string | null) ?? null,
        supplierNameEn: (r.supplier_name_en as string | null) ?? null,
        beforePayment: [],
        forCredit: [],
        beforePaymentAgorot: 0,
        forCreditAgorot: 0,
        totalAgorot: 0,
        claimIds: [],
      };
      groups.set(key, g);
    }
    const paid = r.paid === true;
    const line: ClaimLetterLine = {
      claimId: String(r.id),
      discrepancyId: String(r.discrepancy_id),
      invoiceId: (r.invoice_id as string | null) ?? null,
      invoiceNumber: (r.invoice_number as string | null) ?? null,
      invoiceDate: iso(r.invoice_date),
      invoicePaid: paid,
      type: String(r.type),
      severity: (r.severity as string | null) ?? null,
      productName: (r.product_name as string | null) ?? null,
      productNameEn: (r.product_name_en as string | null) ?? null,
      lineDescription: (r.line_description as string | null) ?? null,
      lineDescriptionEn: (r.line_description_en as string | null) ?? null,
      amountAgorot: owed,
      basis: vatBasisOf(String(r.type)),
      expected: num(r.expected_value),
      actual: num(r.actual_value),
      deltaAmount: num(r.delta_amount),
      priceBasis: priceBasisOf(r),
      poRef: orderRefOf(r),
      orderDate: iso(r.po_date),
      evidence: {
        invoiceId: (r.invoice_id as string | null) ?? null,
        goodsReceiptId: (r.gr_id as string | null) ?? null,
        receivedAt: iso(r.received_at),
        hasDockPhoto: r.has_photo === true,
      },
      claimedAt: iso(r.claimed_at)!,
    };
    if (paid) {
      g.forCredit.push(line);
      g.forCreditAgorot += line.amountAgorot;
    } else {
      g.beforePayment.push(line);
      g.beforePaymentAgorot += line.amountAgorot;
    }
    g.totalAgorot += line.amountAgorot;
    g.claimIds.push(line.claimId);
  }
  return [...groups.values()].sort(
    (a, b) => b.totalAgorot - a.totalAgorot || (a.supplierName ?? '').localeCompare(b.supplierName ?? '') || String(a.supplierId).localeCompare(String(b.supplierId)),
  );
}

/** What the press needs, prepared by the read: the letter's own id and link, and where it goes. Nothing is written. */
export interface LetterHandoff {
  /** The id the letter will have once the press records it; fresh on every read. */
  letterId: string;
  /** The signed c2 token and its page, or null while the reply page is off (no secret, or the feature is off). */
  token: string | null;
  replyUrl: string | null;
  /** The exact lines and ₪ of this draft: the press sends it back, so a letter that changed is refused. */
  fingerprint: string;
  /** The supplier's own number (E.164 digits) and address; null when there is none on file. */
  whatsapp: string | null;
  email: string | null;
}

export type OpenClaimLetter = ClaimLetter & { handoff: LetterHandoff | null };

/** SHA-256 over every claim id and its ₪, in id order. */
export function letterFingerprint(letter: Pick<ClaimLetter, 'beforePayment' | 'forCredit'>): string {
  const lines = [...letter.beforePayment, ...letter.forCredit].map((l) => `${l.claimId}:${l.amountAgorot}`).sort();
  return createHash('sha256').update(lines.join('|')).digest('hex');
}

/** The reply page answers only with a secret and with the restaurant's `recovery` feature on. */
export async function replyPageOn(db: Database, restaurantId: string, env: NodeJS.ProcessEnv = process.env): Promise<boolean> {
  return claimPortalSecret(env) !== null && (await isFeatureOn(db, restaurantId, 'recovery'));
}

/** The open letters as the screen opens them: each with its hand-off, so the press needs no further read. */
export async function openClaimLetters(
  db: Database,
  restaurantId: string,
  opts: { supplierId?: string; now?: Date; env?: NodeJS.ProcessEnv } = {},
): Promise<OpenClaimLetter[]> {
  const env = opts.env ?? process.env;
  const letters = await buildClaimLetters(db, restaurantId, { supplierId: opts.supplierId });
  const ids = letters.map((l) => l.supplierId).filter((id): id is string => id !== null);
  if (ids.length === 0) return letters.map((l) => ({ ...l, handoff: null }));
  const contacts = new Map(
    (
      await db
        .select({ id: suppliers.id, whatsapp: suppliers.contactWhatsapp, email: suppliers.contactEmail })
        .from(suppliers)
        .where(and(eq(suppliers.restaurantId, restaurantId), inArray(suppliers.id, ids)))
    ).map((s) => [s.id, s]),
  );
  const on = await replyPageOn(db, restaurantId, env);
  return letters.map((l) => {
    if (!l.supplierId) return { ...l, handoff: null };
    const letterId = randomUUID();
    // The page shows MAX_LETTER_LINES at most: a longer letter goes out without a link.
    const token = on && l.claimIds.length <= MAX_LETTER_LINES ? signClaimToken({ restaurantId, supplierId: l.supplierId, letterId, now: opts.now }, env).token : null;
    const contact = contacts.get(l.supplierId);
    return {
      ...l,
      handoff: {
        letterId,
        token,
        replyUrl: token ? claimLinkUrl(supplierAppBaseUrl(env), token) : null,
        fingerprint: letterFingerprint(l),
        whatsapp: waPhoneE164(contact?.whatsapp ?? null),
        email: validEmail(contact?.email ?? null),
      },
    };
  });
}

/** The message may carry many lines; a letter longer than this is not one a person typed or sent. */
export const MAX_LETTER_TEXT = 50_000;

const changed = () =>
  new TRPCError({ code: 'CONFLICT', message: 'this letter changed since it was opened — refresh and send again' });

export interface SendLetterInput {
  supplierId: string;
  claimIds: string[];
  channel: 'whatsapp' | 'email' | 'print';
  /** The c2 token that went out inside the letter; it names the letter's id. */
  token?: string | null;
  /** Without a token (the reply page is off): the id the read prepared, so a repeated press records once. */
  letterId?: string;
  /** `letterFingerprint` of the letter on the screen. */
  fingerprint?: string;
  /** The message as it was handed over, kept with the letter. */
  text?: string;
  actorId: string;
  at?: Date;
  env?: NodeJS.ProcessEnv;
}

export interface SentLetter {
  letterId: string;
  seqNo: number;
  sentAt: string;
  /** Until when `unsendLetter` takes it back. */
  takeBackUntil: string;
  claimIds: string[];
}

const takeBackUntil = (sentAt: Date) => new Date(sentAt.getTime() + UNSEND_WINDOW_MINUTES * 60_000).toISOString();

/**
 * Record a letter as sent: the person's press, never a server send. In ONE
 * transaction it writes the `claim_letters` row (next number under the
 * restaurant's recovery lock, channel, answer date, the letter as it went out)
 * and moves ALL of one supplier's letter claims `claimed → letter_sent`,
 * pointing at it.
 *  - The id comes from the signed token that is inside the letter: a token of
 *    another restaurant or supplier, a forged or an expired one, is refused.
 *  - The same id again returns the same letter and writes nothing; an id that
 *    was taken back is never used again.
 *  - A claim that moved, left the letter, or a ₪ that changed since the screen
 *    was opened is a CONFLICT and nothing moves.
 */
export async function sendLetter(db: Database, restaurantId: string, input: SendLetterInput): Promise<SentLetter> {
  await assertSupplierOwned(db, input.supplierId, restaurantId);
  await lockRecovery(db, restaurantId);
  const want = [...new Set(input.claimIds)].sort();
  const at = input.at ?? new Date();

  // A repeat is recognised before the token's age is asked: the letter is already out.
  const named = input.token ? verifyClaimToken(input.token, at, input.env) : null;
  const link = named ? (named.ok ? named.claims : named.link) : null;
  if (named && (!link || link.restaurantId !== restaurantId || link.supplierId !== input.supplierId || !link.letterId)) throw changed();
  const letterId = link?.letterId ?? input.letterId ?? randomUUID();
  const [known] = await db
    .select()
    .from(claimLetters)
    .where(and(eq(claimLetters.id, letterId), eq(claimLetters.restaurantId, restaurantId)));
  if (known) {
    const ids = ((known.contentSnapshot?.lines ?? []) as { claimId: string }[]).map((l) => l.claimId).sort();
    const same = known.supplierId === input.supplierId && ids.length === want.length && ids.every((id, i) => id === want[i]);
    const stale = input.fingerprint !== undefined && known.contentSnapshot?.fingerprint !== input.fingerprint;
    if (!same || stale || !known.sentAt || (known.status !== 'sent' && known.status !== 'answered')) throw changed();
    return {
      letterId,
      seqNo: known.seqNo,
      sentAt: known.sentAt.toISOString(),
      takeBackUntil: takeBackUntil(known.sentAt),
      claimIds: ids,
    };
  }
  if (named && !named.ok) throw changed();

  const [letter] = await buildClaimLetters(db, restaurantId, { supplierId: input.supplierId });
  // The claims must exist and be ours first (NOT_FOUND before any state leaks) …
  const moved = await transitionClaims(db, restaurantId, {
    items: want.map((claimId) => ({ claimId, expectedStatus: 'claimed' as const })),
    to: 'letter_sent',
    note: `letter sent (${input.channel})`,
    actorId: input.actorId,
    at,
  });
  // … and be exactly this supplier's current letter: a stale screen is a CONFLICT (rolls back).
  const have = [...(letter?.claimIds ?? [])].sort();
  if (!letter || want.length !== have.length || want.some((id, i) => id !== have[i])) throw changed();
  const fingerprint = letterFingerprint(letter);
  if (input.fingerprint && input.fingerprint !== fingerprint) throw changed();

  const idList = sql.join(want.map((id) => sql`${id}::uuid`), sql`, `);
  const creditedOf = new Map(
    rowsOf(
      await db.execute(sql`SELECT id, credited_agorot FROM recovery_claims WHERE restaurant_id = ${restaurantId} AND id IN (${idList})`),
    ).map((r) => [String(r.id), Number(r.credited_agorot)]),
  );
  const snapshot = {
    supplierName: letter.supplierName,
    lines: [...letter.beforePayment, ...letter.forCredit].map((l) => ({ ...l, creditedAgorot: creditedOf.get(l.claimId) ?? 0 })),
    beforePaymentAgorot: letter.beforePaymentAgorot,
    forCreditAgorot: letter.forCreditAgorot,
    totalAgorot: letter.totalAgorot,
    fingerprint,
    // The link is a credential: the record keeps that there was one (hasLink), never the link itself.
    text: (input.token ? input.text?.replaceAll(input.token, '…') : input.text)?.slice(0, MAX_LETTER_TEXT) ?? null,
    hasLink: link !== null,
    sentBy: input.actorId,
  };
  const [row] = rowsOf(
    await db.execute(sql`
      INSERT INTO claim_letters (id, restaurant_id, supplier_id, seq_no, status, channel, sent_at, reply_by, content_snapshot)
      SELECT ${letterId}::uuid, r.id, ${input.supplierId}::uuid,
             (SELECT COALESCE(max(l.seq_no), 0) + 1 FROM claim_letters l WHERE l.restaurant_id = r.id),
             'sent', ${input.channel}, ${at.toISOString()}::timestamptz,
             (${at.toISOString()}::timestamptz AT TIME ZONE COALESCE(r.timezone, 'Asia/Jerusalem'))::date + ${CLAIM_ANSWER_DAYS}::int,
             ${JSON.stringify(snapshot)}::jsonb
      FROM restaurants r WHERE r.id = ${restaurantId}
      ON CONFLICT (id) DO NOTHING
      RETURNING seq_no
    `),
  );
  // The id is taken by a row this restaurant cannot see: refuse, as any unknown id.
  if (!row) throw changed();
  await db.execute(sql`
    UPDATE recovery_claims SET letter_id = ${letterId}::uuid WHERE restaurant_id = ${restaurantId} AND id IN (${idList})
  `);
  return {
    letterId,
    seqNo: Number(row.seq_no),
    sentAt: at.toISOString(),
    takeBackUntil: takeBackUntil(at),
    claimIds: moved.map((m) => m.id),
  };
}

/**
 * Take a sent letter back within UNSEND_WINDOW_MINUTES (guarded
 * `letter_sent → claimed`): every claim must still be `letter_sent`, sent
 * inside the window (CONFLICT otherwise — the screen is stale or it is too
 * late; then the claim moves on through the normal lifecycle). A letter goes
 * back whole or not at all. Its row stays, `closed`, as the record of what was
 * pressed; its link answers "not found" from this moment and its id is spent.
 */
export async function unsendLetter(
  db: Database,
  restaurantId: string,
  input: { claimIds: string[]; actorId: string; now?: Date },
): Promise<{ claimIds: string[] }> {
  const ids = await lockClaims(db, restaurantId, [...new Set(input.claimIds)]);
  const now = input.now ?? new Date();
  const idList = sql.join(ids.map((id) => sql`${id}::uuid`), sql`, `);
  const res = await db.execute(sql`
    -- A letter's own row says when it went out: a claim that came back to letter_sent later is stamped anew.
    SELECT c.id, c.status, c.letter_id, (c.letter_id IS NOT NULL AND l.status IS DISTINCT FROM 'sent') AS answered,
           (CASE WHEN c.letter_id IS NULL THEN c.letter_sent_at ELSE l.sent_at END
             >= ${now.toISOString()}::timestamptz - make_interval(mins => ${UNSEND_WINDOW_MINUTES})) AS in_window
    FROM recovery_claims c
    LEFT JOIN claim_letters l ON l.id = c.letter_id AND l.restaurant_id = ${restaurantId}
    WHERE c.restaurant_id = ${restaurantId} AND c.id IN (${idList})
    FOR UPDATE OF c
  `);
  const letterIds = new Set<string>();
  for (const r of rowsOf(res)) {
    if (r.status !== 'letter_sent') {
      throw new TRPCError({ code: 'CONFLICT', message: `claim ${String(r.id)} is ${String(r.status)}, not letter_sent — refresh` });
    }
    if (r.answered === true) throw new TRPCError({ code: 'CONFLICT', message: 'the supplier already answered this letter — refresh' });
    if (r.in_window !== true) {
      throw new TRPCError({ code: 'CONFLICT', message: `the letter was sent more than ${UNSEND_WINDOW_MINUTES} minutes ago — it can no longer be taken back` });
    }
    if (r.letter_id) letterIds.add(String(r.letter_id));
  }
  if (letterIds.size > 0) {
    const letterList = sql.join([...letterIds].map((id) => sql`${id}::uuid`), sql`, `);
    const left = rowsOf(
      await db.execute(sql`
        SELECT 1 FROM recovery_claims
        WHERE restaurant_id = ${restaurantId} AND letter_id IN (${letterList}) AND id NOT IN (${idList}) LIMIT 1
      `),
    );
    if (left.length > 0) throw new TRPCError({ code: 'CONFLICT', message: 'a letter is taken back whole — refresh' });
    await db.execute(sql`
      UPDATE claim_letters
      SET status = 'closed', version = version + 1,
          content_snapshot = COALESCE(content_snapshot, '{}'::jsonb)
            || jsonb_build_object('takenBackAt', ${now.toISOString()}::text, 'takenBackBy', ${input.actorId}::text)
      WHERE restaurant_id = ${restaurantId} AND id IN (${letterList})
    `);
  }
  await db.execute(sql`
    UPDATE recovery_claims SET status = 'claimed', letter_sent_at = NULL, letter_id = NULL
    WHERE restaurant_id = ${restaurantId} AND id IN (${idList})
  `);
  await db.execute(sql`
    INSERT INTO recovery_events (restaurant_id, claim_id, from_status, to_status, actor_id, note)
    SELECT ${restaurantId}, x, 'letter_sent', 'claimed', ${input.actorId}::uuid, 'letter taken back'
    FROM unnest(ARRAY[${idList}]) AS x
  `);
  return { claimIds: ids };
}
