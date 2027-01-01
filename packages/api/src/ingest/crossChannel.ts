import { TRPCError } from '@trpc/server';
import { confirmedCopySql } from '@restomatch/charts';
import { and, eq, invoices, matchRuns, sql, type Database } from '@restomatch/db';
import { enqueueMatchInvoice } from '@restomatch/queue';
import { recordAudit } from '../audit';
import { invoiceQuestionCount, releaseQuestionHolds } from '../catalog/linkQuestions';
import { openPageQuestionSql } from '../documents/questions';
import { appError } from '../errors';
import { amountsClose, dayDiff, DUP_DAYS, israelDateKey, parseAgorot } from '../payRun/preflight';
import { originalsOfScansOn, receiptState, scanOwnerReceipt } from '../receiving/matchTriggers';
import { intakeOption } from './options';

/**
 * AU-10 (A15c) · the same paper that came in twice (a WhatsApp photo and an e-mailed PDF).
 *
 * One notion of "possible copy" in the product: the amounts and the days are AU-14's own rule
 * (`payRun/preflight.ts`: up to ₪1.00 or 0.5% apart, up to 3 Israel days). AU-14 asks when the
 * money is about to leave; this asks at intake, before the match, so the second paper never
 * becomes a second invoice to compare. It is a question and a hold: never a finding, never ₪ of a
 * leak, never a letter. An equal invoice number is held by
 * the unique number already (`raw.duplicateOf`, no basis); here a person answers that one too.
 */
export const COPY_REASON = 'possible_duplicate';
/** Kept on a row a person ruled a copy, so that no later answer about its lines releases it. */
export const CONFIRMED_COPY_REASON = 'confirmed_copy';
export const COPY_BASIS = 'cross_channel';

export interface CopyFacts {
  id: string;
  supplierId: string | null;
  invoiceNumber: string | null;
  /** COALESCE(invoice_date, created_at), ISO: the same day AU-14 compares. */
  at: string;
  /** Total incl. VAT, integer agorot. */
  totalAgorot: number;
  source: string;
  /** A tax invoice pairs with an invoice, a credit note with a credit note; a delivery note or a quote with nothing. */
  family: 'invoice' | 'credit' | null;
  /** The intake messages and the files it came from (none for a photo or an upload). */
  messageIds: readonly string[];
  shas: readonly string[];
  /** A copy already (by number or by a person), or itself waiting for this question. */
  marked: boolean;
  /** A page of a document that several invoices carry (G-09 asks about those). */
  page: boolean;
  /** Invoices a person ruled separate from this one. */
  notCopyOf: readonly string[];
}

const meets = (a: readonly string[], b: readonly string[]) => a.some((x) => b.includes(x));

/** Pure: may `other` be the same paper as `inv`? */
export function sameDocument(inv: CopyFacts, other: CopyFacts): boolean {
  if (inv.id === other.id || !inv.supplierId || inv.supplierId !== other.supplierId) return false;
  if (inv.page || other.page || other.marked) return false;
  if (!inv.family || inv.family !== other.family) return false;
  if (inv.notCopyOf.includes(other.id) || other.notCopyOf.includes(inv.id)) return false;
  if (inv.totalAgorot === 0 || other.totalAgorot === 0 || inv.totalAgorot > 0 !== other.totalAgorot > 0) return false;
  if (!amountsClose(inv.totalAgorot, other.totalAgorot)) return false;
  if (Math.abs(dayDiff(israelDateKey(inv.at), israelDateKey(other.at))) > DUP_DAYS) return false;
  if (inv.invoiceNumber && inv.invoiceNumber === other.invoiceNumber) return false;
  if (inv.source !== other.source) return true;
  // The same way in: two messages and two files, and no two printed numbers that say "two invoices"
  // (a daily order of the same amount is not a copy).
  if (inv.invoiceNumber && other.invoiceNumber) return false;
  return !meets(inv.messageIds, other.messageIds) && !meets(inv.shas, other.shas);
}

/** Pure: the likeliest original: the closest amount, then the closest day, then the first that came. */
export function pickOriginal(inv: CopyFacts, others: readonly CopyFacts[]): CopyFacts | null {
  const far = (o: CopyFacts) => Math.abs(o.totalAgorot - inv.totalAgorot);
  const days = (o: CopyFacts) => Math.abs(dayDiff(israelDateKey(inv.at), israelDateKey(o.at)));
  return (
    others
      .filter((o) => sameDocument(inv, o))
      .sort((a, b) => far(a) - far(b) || days(a) - days(b) || a.at.localeCompare(b.at) || a.id.localeCompare(b.id))[0] ?? null
  );
}

const familyOf = (kind: unknown): CopyFacts['family'] =>
  kind == null || kind === 'tax_invoice' || kind === 'consolidated' ? 'invoice' : kind === 'credit_note' ? 'credit' : null;
/** Reasons that product links answer: an invoice held only for them was read clean. */
const LINK_REASONS = ['unlinked', 'unlinkedPo'];

const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);
const objectOf = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {});

/** The invoice and every read invoice of its supplier near its day. */
async function factsAround(db: Database, restaurantId: string, invoiceId: string): Promise<{ self: CopyFacts | null; others: CopyFacts[] }> {
  const rows = (await db.execute(sql`
    with me as (
      select id, supplier_id, coalesce(invoice_date, created_at) as at from invoices
       where id = ${invoiceId}::uuid and restaurant_id = ${restaurantId}::uuid
    )
    select i.id, i.supplier_id, i.invoice_number, coalesce(i.invoice_date, i.created_at) as at, i.total_incl_vat, i.source,
           i.ocr_payload -> 'raw' ->> 'kind' as kind, i.ocr_payload -> 'raw' -> 'notCopyOf' as not_copy_of,
           coalesce((i.ocr_payload -> 'raw') ?| array['duplicateOf', 'possibleDuplicateOf'], false) as marked,
           coalesce((i.ocr_payload -> 'raw') ?| array['paidWith', 'pageOf', 'carrierOf'], false) as page,
           (select jsonb_agg(d.message_id) from ingest_documents d where d.invoice_id = i.id and d.restaurant_id = i.restaurant_id) as messages,
           (select jsonb_agg(d.sha256) from ingest_documents d where d.invoice_id = i.id and d.restaurant_id = i.restaurant_id) as shas
      from invoices i join me on me.supplier_id = i.supplier_id
     where i.restaurant_id = ${restaurantId}::uuid
       and (i.id = me.id or i.status <> 'ocr_pending')
       and coalesce(i.invoice_date, i.created_at) between me.at - make_interval(days => ${DUP_DAYS + 1}) and me.at + make_interval(days => ${DUP_DAYS + 1})
  `)) as unknown as Array<Record<string, unknown>>;
  const all = rows.map(
    (r): CopyFacts => ({
      id: String(r.id),
      supplierId: r.supplier_id == null ? null : String(r.supplier_id),
      invoiceNumber: (r.invoice_number as string | null)?.trim() || null,
      at: new Date(r.at as string | Date).toISOString(),
      totalAgorot: parseAgorot(r.total_incl_vat),
      source: String(r.source),
      family: familyOf(r.kind),
      messageIds: strings(r.messages),
      shas: strings(r.shas),
      marked: r.marked === true,
      page: r.page === true,
      notCopyOf: strings(r.not_copy_of),
    }),
  );
  return { self: all.find((f) => f.id === invoiceId) ?? null, others: all.filter((f) => f.id !== invoiceId) };
}

const withReason = (raw: Record<string, unknown>, add: string | null): Record<string, unknown> => {
  const { reviewReasons: _r, ...rest } = raw;
  const reasons = strings(raw.reviewReasons).filter((r) => r !== COPY_REASON && r !== CONFIRMED_COPY_REASON);
  if (add) reasons.push(add);
  return { ...rest, ...(reasons.length > 0 ? { reviewReasons: reasons } : {}) };
};

async function readRow(db: Database, restaurantId: string, invoiceId: string) {
  const own = and(eq(invoices.id, invoiceId), eq(invoices.restaurantId, restaurantId));
  const [inv] = await db
    .select({ status: invoices.status, source: invoices.source, supplierId: invoices.supplierId, invoiceNumber: invoices.invoiceNumber, ocrPayload: invoices.ocrPayload })
    .from(invoices)
    .where(own)
    .limit(1)
    .for('update');
  if (!inv) return null;
  const [run] = await db
    .select({ id: matchRuns.id })
    .from(matchRuns)
    .where(and(eq(matchRuns.invoiceId, invoiceId), eq(matchRuns.restaurantId, restaurantId)))
    .limit(1);
  const payload = objectOf(inv.ocrPayload);
  return { ...inv, own, payload, raw: objectOf(payload.raw), hasRun: !!run };
}

/**
 * After a read (or once the supplier is known), before the match: hold the invoice when it may be
 * the same paper as another. True = held, and the caller enqueues no match. The status returns to
 * 'parsed' in the same UPDATE, so closing a receipt never matches it either. Never holds an invoice
 * that was matched already: from there AU-14 asks before payment.
 */
export async function crossChannelHold(db: Database, restaurantId: string, invoiceId: string): Promise<boolean> {
  if (!(await intakeOption(db, restaurantId, 'crossChannelHold'))) return false;
  return db.transaction(async (rawTx) => {
    const tx = rawTx as unknown as Database;
    const [who] = await tx.select({ supplierId: invoices.supplierId }).from(invoices).where(and(eq(invoices.id, invoiceId), eq(invoices.restaurantId, restaurantId))).limit(1);
    if (!who?.supplierId) return false;
    // Two papers of one supplier read at the same moment: the second sees the first, never both each other.
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`copy-check:${restaurantId}:${who.supplierId}`}))`);
    const inv = await readRow(tx, restaurantId, invoiceId);
    if (!inv || inv.hasRun || (inv.status !== 'parsed' && inv.status !== 'matched')) return false;
    const before = objectOf(inv.raw.duplicateOf);
    const write = (raw: Record<string, unknown>, status: 'parsed' | 'matched') =>
      tx.update(invoices).set({ ocrPayload: { ...inv.payload, raw } as never, status, updatedAt: new Date() }).where(inv.own);
    // Read again after a person ruled it a copy: it stays one.
    if (before.basis === COPY_BASIS) {
      await write(withReason(inv.raw, CONFIRMED_COPY_REASON), 'parsed');
      return true;
    }
    if (inv.raw.duplicateOf !== undefined) return false;
    const { self, others } = await factsAround(tx, restaurantId, invoiceId);
    const original = self ? pickOriginal(self, others) : null;
    const { possibleDuplicateOf: _earlier, ...raw } = inv.raw;
    if (!original) {
      // An earlier read asked; this one reads another amount or number: the question is gone.
      if (_earlier !== undefined) await write(withReason(raw, null), inv.status);
      return false;
    }
    const held = strings(raw.reviewReasons).filter((r) => r !== COPY_REASON);
    const clean = inv.status === 'matched' || (held.length > 0 && held.every((r) => LINK_REASONS.includes(r)));
    await write(withReason({ ...raw, possibleDuplicateOf: { invoiceId: original.id, clean } }, COPY_REASON), 'parsed');
    await recordAudit(tx, {
      restaurantId,
      userId: null,
      action: 'ingest.copy_held',
      entityType: 'invoice',
      entityId: invoiceId,
      after: { otherInvoiceId: original.id, automationId: 'A15' },
    });
    return true;
  });
}

/** One open question: this invoice may be the same paper as `other` (null = it is gone; only "separate" is left). */
export interface CopyQuestion {
  invoiceId: string;
  /**
   * `open`: may be the same paper. `number`: its printed number is already on file for the supplier, so
   * it is a copy or the number was read wrong (two invoices cannot share one). `copy`: a person ruled it one.
   */
  state: 'open' | 'number' | 'copy';
  supplierName: string | null;
  invoiceNumber: string | null;
  /** The printed date, when it was read; `arrivedAt` is when the paper came in. */
  invoiceDate: string | null;
  source: string;
  arrivedAt: string;
  totalInclVatAgorot: number | null;
  other: { invoiceId: string; invoiceNumber: string | null; invoiceDate: string | null; source: string; arrivedAt: string; totalInclVatAgorot: number | null } | null;
}

/** The open questions of the restaurant (oldest first), or what is known about one invoice. */
export async function copyQuestions(db: Database, restaurantId: string, opts: { invoiceId?: string; limit?: number } = {}): Promise<CopyQuestion[]> {
  // A number already on file, unless the paper is a page of a longer document (G-09 asks about those).
  const byNumber = sql`((i.ocr_payload -> 'raw') ? 'duplicateOf' and i.ocr_payload -> 'raw' -> 'duplicateOf' ->> 'basis' is null
    and i.status = 'parsed' and o.id is not null and o.supplier_id = i.supplier_id
    and not coalesce((o.ocr_payload -> 'raw') ? 'duplicateOf', false)
    and not ((i.ocr_payload -> 'raw') ?| array['paidWith', 'pageOf', 'carrierOf', 'pageRepeats'])
    and not ${openPageQuestionSql(restaurantId, sql`i.id`)}
    and not exists (select 1 from match_runs mr where mr.invoice_id = i.id and mr.restaurant_id = i.restaurant_id))`;
  const scope = opts.invoiceId
    ? sql`i.id = ${opts.invoiceId}::uuid and ((i.ocr_payload -> 'raw') ? 'possibleDuplicateOf' or ${confirmedCopySql('i')} or ${byNumber})`
    : sql`((i.ocr_payload -> 'raw') ? 'possibleDuplicateOf' or ${byNumber})`;
  const rows = (await db.execute(sql`
    select i.id, i.invoice_date, i.source, i.created_at, i.total_incl_vat, s.name as supplier_name,
           -- the number it printed is not stored on it while another invoice holds it
           coalesce(i.invoice_number, case when ${confirmedCopySql('i')} and i.ocr_payload -> 'raw' -> 'duplicateOf' ->> 'byNumber' is null
             then null else i.ocr_payload -> 'raw' -> 'duplicateOf' ->> 'invoiceNumber' end) as invoice_number,
           ${confirmedCopySql('i')} as copy, o.invoice_date as o_date,
           (i.ocr_payload -> 'raw') ? 'possibleDuplicateOf' as open,
           o.id as o_id, o.invoice_number as o_number, o.source as o_source, o.created_at as o_at, o.total_incl_vat as o_total,
           coalesce((o.ocr_payload -> 'raw') ? 'duplicateOf', false) as o_copy
      from invoices i
      left join suppliers s on s.id = i.supplier_id and s.restaurant_id = i.restaurant_id
      left join invoices o on o.restaurant_id = i.restaurant_id
       and o.id::text = coalesce(i.ocr_payload -> 'raw' -> 'possibleDuplicateOf' ->> 'invoiceId', i.ocr_payload -> 'raw' -> 'duplicateOf' ->> 'invoiceId')
     where i.restaurant_id = ${restaurantId}::uuid and ${scope}
     order by i.created_at, i.id
     limit ${opts.limit ?? 50}
  `)) as unknown as Array<Record<string, unknown>>;
  const agorot = (v: unknown) => (v == null ? null : parseAgorot(v));
  const text = (v: unknown) => (v == null ? null : String(v));
  const iso = (v: unknown) => new Date(v as string | Date).toISOString();
  return rows.map((r) => ({
    invoiceId: String(r.id),
    state: r.open === true ? 'open' : r.copy === true ? 'copy' : 'number',
    supplierName: text(r.supplier_name),
    invoiceNumber: text(r.invoice_number),
    invoiceDate: r.invoice_date == null ? null : iso(r.invoice_date),
    source: String(r.source),
    arrivedAt: iso(r.created_at),
    totalInclVatAgorot: agorot(r.total_incl_vat),
    other:
      r.o_id == null || r.o_copy === true
        ? null
        : { invoiceId: String(r.o_id), invoiceNumber: text(r.o_number), invoiceDate: r.o_date == null ? null : iso(r.o_date), source: String(r.o_source), arrivedAt: iso(r.o_at), totalInclVatAgorot: agorot(r.o_total) },
  }));
}

export type CopyVerdict = 'same' | 'separate' | 'reopen';
/** `match` — what to run after the commit: nothing, the first match, or a match over an earlier run. */
export interface CopyAnswer {
  invoiceId: string;
  match: 'none' | 'first' | 'again';
  /** `same`, and the copy was photographed at a delivery already counted: the other invoice is compared with that count. */
  recount?: { invoiceId: string; poId: string | null };
}

const stale = () => appError('CONFLICT', 'intake.copyStale', 'השאלה כבר נענתה או השתנתה');

/**
 * A person's answer. `same`: a copy, kept out of the match and of the pay run (`raw.duplicateOf`,
 * the shape every reader of a copy knows). `separate`: its own invoice, asked about once and matched
 * like any other (never for a number already on file: that number is corrected instead).
 * `reopen`: takes `same` back, to the question it answered. Nothing is deleted, and no finding is written.
 */
export async function answerCopy(
  db: Database,
  args: { restaurantId: string; userId: string; invoiceId: string; verdict: CopyVerdict },
): Promise<CopyAnswer> {
  const { restaurantId, invoiceId, verdict } = args;
  const inv = await readRow(db, restaurantId, invoiceId);
  if (!inv) throw new TRPCError({ code: 'NOT_FOUND', message: 'invoice not found' });
  const byNumber = verdict === 'same' && inv.raw.possibleDuplicateOf === undefined;
  if (byNumber && (await copyQuestions(db, restaurantId, { invoiceId }))[0]?.state !== 'number') throw stale();
  const marker = objectOf(verdict === 'reopen' || byNumber ? inv.raw.duplicateOf : inv.raw.possibleDuplicateOf);
  const otherId = typeof marker.invoiceId === 'string' ? marker.invoiceId : null;
  if (!otherId || (verdict === 'reopen' && marker.basis !== COPY_BASIS)) throw stale();
  const settled = inv.status === 'approved' || inv.status === 'paid';
  if (settled && verdict !== 'separate') throw stale();
  /** Nothing but this question, and product links, kept it from its match. */
  const clean = marker.clean === true;
  const { possibleDuplicateOf: _q, duplicateOf: _d, ...rest } = inv.raw;
  const write = (raw: Record<string, unknown>) =>
    db.update(invoices).set({ ocrPayload: { ...inv.payload, raw } as never, updatedAt: new Date() }).where(inv.own);
  const audit = () =>
    recordAudit(db, {
      restaurantId,
      userId: args.userId,
      action: 'ingest.copy_resolved',
      entityType: 'invoice',
      entityId: invoiceId,
      after: { verdict, otherInvoiceId: otherId, automationId: 'A15' },
    });
  const again = inv.hasRun && !settled ? ('again' as const) : ('none' as const);

  if (verdict === 'reopen') {
    if (marker.byNumber === true) await write(withReason({ ...rest, duplicateOf: { invoiceId: otherId, invoiceNumber: marker.invoiceNumber } }, null));
    else await write(withReason({ ...rest, possibleDuplicateOf: { invoiceId: otherId, clean } }, COPY_REASON));
    await audit();
    return { invoiceId, match: again };
  }
  if (verdict === 'same') {
    const [other] = await db
      .select({ invoiceNumber: invoices.invoiceNumber, ocrPayload: invoices.ocrPayload })
      .from(invoices)
      .where(and(eq(invoices.id, otherId), eq(invoices.restaurantId, restaurantId)))
      .limit(1);
    // The other one is gone, or is a copy itself by now: nothing would be left to pay.
    if (!other || objectOf(objectOf(other.ocrPayload).raw).duplicateOf !== undefined) throw stale();
    const invoiceNumber = other.invoiceNumber || inv.invoiceNumber || '—';
    await write(withReason({ ...rest, duplicateOf: { invoiceId: otherId, invoiceNumber, basis: COPY_BASIS, clean, ...(byNumber ? { byNumber } : {}) } }, CONFIRMED_COPY_REASON));
    await audit();
    const recount = await countedOriginal(db, restaurantId, inv, otherId);
    return { invoiceId, match: again, ...(recount ? { recount } : {}) };
  }
  const raw = withReason({ ...rest, ...(inv.raw.duplicateOf !== undefined ? { duplicateOf: inv.raw.duplicateOf } : {}), notCopyOf: [...new Set([...strings(rest.notCopyOf), otherId])] }, null);
  await write(raw);
  await audit();
  if (inv.status !== 'parsed' || inv.hasRun) return { invoiceId, match: 'none' };
  // It waits for nothing else: back to what the read had decided, and its match runs.
  const free = raw.reviewReasons === undefined && raw.duplicateOf === undefined && raw.ocrFailed !== true && raw.manualLines !== true;
  if (clean && free && (await invoiceQuestionCount(db, restaurantId, invoiceId)) === 0) {
    await db.update(invoices).set({ status: 'matched' }).where(and(inv.own, eq(invoices.status, 'parsed')));
    return { invoiceId, match: 'first' };
  }
  const released = await releaseQuestionHolds(db, restaurantId, [invoiceId]);
  return { invoiceId, match: released.length > 0 ? 'first' : 'none' };
}

/** The original to compare now: its copy's receipt is closed. A receipt still being counted does it when it closes. */
async function countedOriginal(db: Database, restaurantId: string, copy: { ocrPayload: unknown; source: string }, originalId: string): Promise<CopyAnswer['recount'] | null> {
  const grId = scanOwnerReceipt(copy.ocrPayload, copy.source);
  if (!grId) return null;
  const receipt = await receiptState(db, restaurantId, grId);
  if (receipt.open || !(await originalsOfScansOn(db, restaurantId, grId)).includes(originalId)) return null;
  return { invoiceId: originalId, poId: receipt.poId };
}

/** A copy that was matched before the answer: its match runs again, and the finding says "copy" (or no longer does). */
export async function rematchAnswered(restaurantId: string, invoiceId: string, poId: string | null = null): Promise<void> {
  await enqueueMatchInvoice({ restaurantId, invoiceId, rematch: true, ...(poId ? { poId } : {}) });
}
