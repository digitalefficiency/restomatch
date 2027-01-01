import { TRPCError } from '@trpc/server';
import { classifyDocument } from '../ingest/docType';
import { z } from 'zod';
import {
  and,
  desc,
  eq,
  inArray,
  or,
  purchaseOrders,
  ingestChannels,
  ingestDocuments,
  ingestMessages,
  ingestSenders,
  invoices,
  restaurants,
  sql,
  suppliers,
  type Database,
} from '@restomatch/db';
import {
  generateIngestToken,
  hashIngestToken,
  ingestEmailAddress,
  ingestWhatsAppWebhookUrl,
  normalizeSender,
  tokenHint,
  type IngestKind,
} from '@restomatch/ingest';
import { appError } from '../errors';
import { featureEnabled } from '../lib/features';
import { enqueueIngestJobs, INGEST_FEATURE, refreshMessageStatus, registerIngestedDocument } from '../ingest/pipeline';
import { readOutcomes, registerLooseInvoice, type LooseResult, type ReadOutcome } from '../ingest/loose';
import { SHA256 } from '../ingest/looseRef';
import { intakeOption, requireOption } from '../ingest/options';
import { answerCopy, copyQuestions, crossChannelHold, rematchAnswered, type CopyAnswer, type CopyQuestion } from '../ingest/crossChannel';
import { acceptProposal, dismissProposal, senderProposals, type SenderProposal } from '../ingest/senderProposals';
import { waitingGroups, type WaitingGroup } from '../ingest/handwork';
import { recordAudit } from '../audit';
import { linkInvoiceSupplier, matchLinkedInvoice, type LinkSupplierResult } from '../ingest/invoiceSupplier';
import { openSupplierQuestions, type OpenSupplierQuestion } from '../ingest/supplierSuggest';
import { withIdempotency } from '../lib/idempotency';
import { PAGE_FLAGS, PAGE_ONE_FLAGS } from '../documents/settle';
import { openFlagSql, openPageQuestionSql, pageOfIncludesSql } from '../documents/questions';
import { carrierCoverage, groupOfInvoices, lockTogether, openSiblingPages, resolvePageFlag } from '../documents/resolve';
import { assertInvoiceOwned, assertSupplierOwned } from '../tenant';
import { captureSourceRef } from '../orders/captureOrder';
import { can, financeProcedure, managerProcedure, router } from '../trpc';
import { localScanStorageEnabled, localScanUrl } from '../lib/localScanStorage';
import { getServiceStorageClient } from '../lib/supabaseStorage';
import { INVOICE_SCANS_BUCKET } from '../lib/scanUrls';

const KindEnum = z.enum(['whatsapp', 'email']);

async function ingestFlags(db: Database, restaurantId: string): Promise<Record<IngestKind, boolean>> {
  const [r] = await db
    .select({ settings: restaurants.settings })
    .from(restaurants)
    .where(eq(restaurants.id, restaurantId))
    .limit(1);
  return {
    whatsapp: featureEnabled(r?.settings, INGEST_FEATURE.whatsapp),
    email: featureEnabled(r?.settings, INGEST_FEATURE.email),
  };
}

const disabled = () =>
  appError('FORBIDDEN', 'FEATURE_DISABLED', 'הפיצ׳ר אינו פעיל עבור המסעדה');

/** At least one ingest channel on (or the given kind on), else FEATURE_DISABLED. */
async function requireIngest(db: Database, restaurantId: string, kind?: IngestKind) {
  const flags = await ingestFlags(db, restaurantId);
  if (kind ? !flags[kind] : !flags.whatsapp && !flags.email) throw disabled();
  return flags;
}

/** A document of THIS restaurant (else NOT_FOUND — never reveal a foreign id). */
interface QuestionRow {
  document_id: string;
  flag: string;
  page_invoice_id: string;
  page_of: string | null;
  repeats: string | null;
  /** Round 11 (M6): every invoice the page may continue (raw.pageOf.invoiceIds). */
  heads?: unknown;
}
/** One open page question, from either of its invoices (round 8). */
function questionOf(r: QuestionRow, asPageOne: boolean) {
  return {
    documentId: r.document_id,
    /** 'page_belongs' when asked from page 1 (the page itself carries the real flag in `pageFlag`). */
    flag: asPageOne ? 'page_belongs' : r.flag,
    pageFlag: r.flag,
    pageInvoiceId: r.page_invoice_id,
    /** The invoice the page belongs to (page 1, settle's record) or repeats (a duplicate). */
    otherInvoiceId: r.page_of ?? r.repeats ?? null,
    /** Round 11 (M6): every recorded head, likeliest first — the compare page shows each. */
    heads: Array.isArray(r.heads) ? (r.heads as unknown[]).filter((h): h is string => typeof h === 'string') : [],
  };
}

/**
 * Round 10 (P4/Q4): the invoice the compared one is already "included in" (a previous
 * "checked together" answer) — the compare page says so and offers it as the payable one.
 */
async function withIncluded(db: Database, rid: string, q: ReturnType<typeof questionOf>) {
  const { coverage, linesShort } = await coverageOf(db, rid, q);
  if (!q.otherInvoiceId) return { ...q, otherIncludedIn: null as string | null, coverage, linesShort };
  const [r] = (await db.execute(sql`
    select ocr_payload -> 'raw' -> 'paidWith' ->> 'invoiceId' as inc
      from ${invoices} where id = ${q.otherInvoiceId} and restaurant_id = ${rid}`)) as unknown as Array<{ inc: string | null }>;
  return { ...q, otherIncludedIn: r?.inc ?? null, coverage, linesShort };
}

/**
 * Round 13 (#10) / round 17: the SERVER's verdict, per head the page may be compared with, on
 * each invoice of that group as the payable — the answer's own rule (carrierCoverage, with
 * the open sibling pages it pulls in when the lines fall short), so the dialog never judges
 * on its own: `coverage` = its printed total covers the lines; `linesShort` = the lines fall
 * short of it (the answer refuses that payable: group_lines_short).
 */
async function coverageOf(db: Database, rid: string, q: ReturnType<typeof questionOf>) {
  const page = q.pageInvoiceId ?? null;
  const heads = [...new Set([...q.heads, ...(q.otherInvoiceId ? [q.otherInvoiceId] : [])])];
  const coverage: Record<string, Record<string, boolean>> = {};
  const linesShort: Record<string, Record<string, boolean>> = {};
  if (!page) return { coverage, linesShort };
  for (const head of heads) {
    const group = await groupOfInvoices(db, rid, [page, head]);
    const base = await carrierCoverage(db, rid, group);
    coverage[head] = {};
    linesShort[head] = {};
    for (const [id, c] of base) {
      // round 18 (F1): the joined group only when it is then covered exactly (the answer's own rule)
      const siblings = c.linesShort ? await openSiblingPages(db, rid, group, id) : [];
      const w = siblings.length > 0 ? (await carrierCoverage(db, rid, await groupOfInvoices(db, rid, [...group, ...siblings]))).get(id) : undefined;
      const v = c.linesShort && w && w.ok && !w.linesShort ? w : c;
      coverage[head][id] = v.ok;
      linesShort[head][id] = v.linesShort;
    }
  }
  return { coverage, linesShort };
}

async function ownDocument(db: Database, restaurantId: string, documentId: string) {
  const [doc] = await db
    .select({
      id: ingestDocuments.id,
      status: ingestDocuments.status,
      storagePath: ingestDocuments.storagePath,
      kind: ingestMessages.kind,
      sender: ingestMessages.sender,
      messageId: ingestMessages.id,
      supplierId: ingestMessages.supplierId,
    })
    .from(ingestDocuments)
    .innerJoin(ingestMessages, eq(ingestMessages.id, ingestDocuments.messageId))
    .where(and(eq(ingestDocuments.id, documentId), eq(ingestDocuments.restaurantId, restaurantId)))
    .limit(1)
    // Row lock: a concurrent approve + reject of the same document serialise.
    .for('update', { of: ingestDocuments });
  if (!doc) throw new TRPCError({ code: 'NOT_FOUND', message: 'document not found' });
  return doc;
}

/** Preview URLs live at most a minute (W2-02 §7): signed per request, never stored. */
const PREVIEW_TTL_SEC = 60;

async function signPreview(restaurantId: string, storagePath: string): Promise<string | null> {
  if (!restaurantId || !storagePath.startsWith(`${restaurantId}/`) || storagePath.includes('..') || storagePath.includes('\\')) {
    return null;
  }
  const storage = getServiceStorageClient();
  if (!storage) {
    if (!localScanStorageEnabled()) return null;
    return localScanUrl(storagePath.slice(restaurantId.length + 1).replace(/\.[a-z0-9]+$/i, ''));
  }
  const { data } = await storage.storage.from(INVOICE_SCANS_BUCKET).createSignedUrl(storagePath, PREVIEW_TTL_SEC);
  return data?.signedUrl ?? null;
}

/** Register one reviewed document (approve → OCR). Shared by approveDocument and bulkApprove. */
async function approveOne(
  db: Database,
  rid: string,
  userId: string,
  input: { documentId: string; supplierId?: string; allowSender: boolean },
) {
  const doc = await ownDocument(db, rid, input.documentId);
  await requireIngest(db, rid, doc.kind);
  if (input.supplierId) await assertSupplierOwned(db, input.supplierId, rid);
  if (doc.status !== 'needs_review') throw appError('CONFLICT', 'input.invalid', 'המסמך כבר טופל');
  // Over-quota documents are metadata only — nothing to read; ask the sender to resend.
  if (!doc.storagePath) throw appError('BAD_REQUEST', 'input.invalid', 'אין קובץ שמור למסמך זה');
  const supplierId = input.supplierId ?? doc.supplierId ?? null;
  const reg = await registerIngestedDocument(db, {
    restaurantId: rid,
    documentId: doc.id,
    storagePath: doc.storagePath,
    kind: doc.kind,
    supplierId,
    userId,
  });
  if (input.allowSender) {
    await db
      .insert(ingestSenders)
      .values({ restaurantId: rid, kind: doc.kind, sender: doc.sender, supplierId, createdBy: userId })
      .onConflictDoNothing();
  }
  await refreshMessageStatus(db, rid, doc.messageId);
  return reg;
}

/**
 * Invoice ingestion settings + inbox (flags ingestWhatsapp / ingestEmail).
 * Reads are financeProcedure; anything that changes routing (tokens, the
 * allow-list, approving a document into OCR) is managerProcedure. Every id
 * from the client is re-checked against ctx.session.restaurantId.
 */
export const ingestRouter = router({
  overview: financeProcedure.query(async ({ ctx }) => {
    const flags = await requireIngest(ctx.db, ctx.session.restaurantId);
    const channels = await ctx.db
      .select({
        kind: ingestChannels.kind,
        tokenHint: ingestChannels.tokenHint,
        phoneNumberId: ingestChannels.phoneNumberId,
        createdAt: ingestChannels.createdAt,
      })
      .from(ingestChannels)
      .where(and(eq(ingestChannels.restaurantId, ctx.session.restaurantId), eq(ingestChannels.active, true)));
    const pending = await ctx.db
      .select({ id: ingestDocuments.id })
      .from(ingestDocuments)
      .where(
        and(eq(ingestDocuments.restaurantId, ctx.session.restaurantId), eq(ingestDocuments.status, 'needs_review')),
      );
    // G-09 (round 6): open page questions need a person too (page_separate is answered).
    // Round 7: one question per INVOICE (a merged document's rows count once), open ones only.
    const pageQuestions = (await ctx.db.execute(sql`
      select distinct d.invoice_id from ${ingestDocuments} d
       where d.restaurant_id = ${ctx.session.restaurantId} and ${openFlagSql('d')}`)) as unknown as unknown[];
    return {
      features: flags,
      emailDomain: process.env.INGEST_EMAIL_DOMAIN || null,
      channels,
      needsReview: pending.length + pageQuestions.length,
      pageQuestions: pageQuestions.length,
    };
  }),

  /** G-09 (round 6): the open page question on one invoice (null when none) — the invoice page shows it as held. */
  pageQuestionOf: financeProcedure.input(z.object({ invoiceId: z.string().uuid() })).query(async ({ ctx, input }) => {
    const rid = ctx.session.restaurantId;
    // Round 8: the whole question — the flagged page, its invoice and the invoice it
    // belongs to / repeats — so the invoice page, approvals and the pay run can
    // open it from any invoice id. (Not gated on intake: answering is not intake.)
    const own = (await ctx.db.execute(sql`
      select d.id as document_id, d.error as flag, d.invoice_id::text as page_invoice_id,
             i.ocr_payload -> 'raw' -> 'pageOf' ->> 'invoiceId' as page_of,
             i.ocr_payload -> 'raw' -> 'pageOf' -> 'invoiceIds' as heads,
             coalesce(i.ocr_payload -> 'raw' -> 'pageRepeats' ->> 'invoiceId', i.ocr_payload -> 'raw' -> 'duplicateOf' ->> 'invoiceId') as repeats
        from ${ingestDocuments} d
        join ${invoices} i on i.id = d.invoice_id and i.restaurant_id = d.restaurant_id
       where d.restaurant_id = ${rid} and d.invoice_id = ${input.invoiceId} and ${openFlagSql('d')}
       limit 1`)) as unknown as QuestionRow[];
    if (own[0]) return withIncluded(ctx.db, rid, questionOf(own[0], false));
    // Round 7/8: page 1 of a page that probably belongs to it (raw.pageOf) waits too.
    const one = (await ctx.db.execute(sql`
      select d.id as document_id, d.error as flag, d.invoice_id::text as page_invoice_id,
             -- round 10 (P9): from ANY head, the page is compared with its LIKELIEST head
             -- (the answer covers the whole question, so it is given where it is truthful)
             coalesce(i.ocr_payload -> 'raw' -> 'pageOf' ->> 'invoiceId', ${input.invoiceId}::text) as page_of, null::text as repeats,
             i.ocr_payload -> 'raw' -> 'pageOf' -> 'invoiceIds' as heads
        from ${ingestDocuments} d
        join ${invoices} i on i.id = d.invoice_id and i.restaurant_id = d.restaurant_id
       where d.restaurant_id = ${rid} and ${openFlagSql('d')} and d.error in (${sql.join(PAGE_ONE_FLAGS.map((f) => sql`${f}`), sql`, `)})
         and ${pageOfIncludesSql('i', sql`${input.invoiceId}`)}
       limit 1`)) as unknown as QuestionRow[];
    return one[0] ? withIncluded(ctx.db, rid, questionOf(one[0], true)) : null;
  }),

  /**
   * AU-02: "whose invoice is this?" for one read invoice that has no supplier; null when it has one
   * (or is still being read). `suggestion` = the one active supplier with the printed ח״פ. Finance
   * roles only: the receiver and the chef never see it. Not gated on intake: a photo asks it too.
   */
  supplierSuggestionOf: financeProcedure
    .input(z.object({ invoiceId: z.string().uuid() }))
    .query(async ({ ctx, input }): Promise<OpenSupplierQuestion | null> => {
      const rid = ctx.session.restaurantId;
      await assertInvoiceOwned(ctx.db, input.invoiceId, rid);
      return (await openSupplierQuestions(ctx.db, rid, [input.invoiceId])).get(input.invoiceId) ?? null;
    }),

  /**
   * AU-02: one press links a read invoice to its supplier, and the match runs after the commit.
   * Never overwrites a supplier (CONFLICT `intake.supplierAlreadySet`). A number already on file at
   * that supplier links nothing and answers `duplicateOf`. Foreign ids → NOT_FOUND.
   */
  setInvoiceSupplier: can('intake.approve', financeProcedure)
    .input(
      z.object({
        invoiceId: z.string().uuid(),
        supplierId: z.string().uuid(),
        /** What the screen showed: no supplier. */
        expectedSupplierId: z.null(),
        clientMutationId: z.string().uuid(),
      }),
    )
    .mutation(async ({ ctx, input }): Promise<LinkSupplierResult> => {
      const { restaurantId, userId } = ctx.session;
      const { clientMutationId, ...request } = input;
      await assertInvoiceOwned(ctx.db, input.invoiceId, restaurantId);
      await assertSupplierOwned(ctx.db, input.supplierId, restaurantId);
      return withIdempotency(ctx, { key: clientMutationId, procedure: 'ingest.setInvoiceSupplier', input: request }, async () => {
        const out = await linkInvoiceSupplier(ctx.db, { restaurantId, userId, invoiceId: input.invoiceId, supplierId: input.supplierId });
        // AU-10: only now is it known whose invoice it is, so only now can it be seen to be the same paper as another.
        if (out.linked && (await crossChannelHold(ctx.db, restaurantId, input.invoiceId))) return { ...out, matching: false };
        if (out.linked && out.matching) ctx.afterCommit((db) => matchLinkedInvoice(db, restaurantId, input.invoiceId));
        return out;
      });
    }),

  /**
   * AU-10: an invoice that came without a delivery. The file was stored by `scans.upload` under the id
   * derived from its bytes, so the same file is one invoice however often, and by whomever, it is sent.
   * Needs no intake channel: a restaurant with WhatsApp and e-mail off uploads too.
   */
  registerLooseInvoice: can('intake.approve', financeProcedure)
    .input(
      z.object({
        storagePath: z.string().min(1).max(512),
        sha256: z.string().regex(SHA256),
        supplierId: z.string().uuid().nullable().default(null),
        clientMutationId: z.string().uuid(),
      }),
    )
    .mutation(async ({ ctx, input }): Promise<LooseResult> => {
      const { restaurantId, userId } = ctx.session;
      const { clientMutationId, ...request } = input;
      await requireOption(ctx.db, restaurantId, 'looseUpload');
      if (input.supplierId) await assertSupplierOwned(ctx.db, input.supplierId, restaurantId);
      return withIdempotency(ctx, { key: clientMutationId, procedure: 'ingest.registerLooseInvoice', input: request }, async () => {
        const { job, ...out } = await registerLooseInvoice(ctx.db, { restaurantId, userId, ...request });
        if (job) ctx.afterCommit(() => enqueueIngestJobs([job]));
        return out;
      });
    }),

  /** AU-10: how the reading of the files just uploaded is going. Foreign and unknown ids are absent. */
  readStatus: financeProcedure
    .input(z.object({ invoiceIds: z.array(z.string().uuid()).min(1).max(50) }))
    .query(async ({ ctx, input }): Promise<Array<{ invoiceId: string } & ReadOutcome>> => {
      const out = await readOutcomes(ctx.db, ctx.session.restaurantId, input.invoiceIds);
      return [...out].map(([invoiceId, o]) => ({ invoiceId, ...o }));
    }),

  /**
   * AU-10: what needs a hand, in one read: the waiting documents by sender, the known senders to add,
   * and the invoices that may be one paper twice. Open with the channels off too: then only the last.
   */
  handwork: financeProcedure.query(
    async ({ ctx }): Promise<{ groups: WaitingGroup[]; proposals: SenderProposal[]; copies: CopyQuestion[]; canUpload: boolean }> => {
      const rid = ctx.session.restaurantId;
      const flags = await ingestFlags(ctx.db, rid);
      return {
        groups: await waitingGroups(ctx.db, rid, flags),
        proposals: (await intakeOption(ctx.db, rid, 'senderProposals')) ? await senderProposals(ctx.db, rid, new Date(), flags) : [],
        copies: await copyQuestions(ctx.db, rid),
        canUpload: await intakeOption(ctx.db, rid, 'looseUpload'),
      };
    },
  ),

  /** AU-10: one press puts a known sender on the list. A basis that no longer holds, or a sender already listed → CONFLICT. */
  acceptSenderProposal: managerProcedure
    .input(
      z.object({
        kind: KindEnum,
        sender: z.string().min(3).max(320),
        supplierId: z.string().uuid(),
        basis: z.enum(['supplier_contact', 'approved_twice']),
        clientMutationId: z.string().uuid(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const { restaurantId, userId } = ctx.session;
      const { clientMutationId, ...request } = input;
      const on = await requireIngest(ctx.db, restaurantId, input.kind);
      await requireOption(ctx.db, restaurantId, 'senderProposals');
      await assertSupplierOwned(ctx.db, input.supplierId, restaurantId);
      return withIdempotency(ctx, { key: clientMutationId, procedure: 'ingest.acceptSenderProposal', input: request }, () =>
        acceptProposal(ctx.db, { restaurantId, userId, ...request, now: new Date(), on }),
      );
    }),

  /** AU-10: "not now": the same proposal is not shown for 90 days. Writes only the audit row. */
  dismissSenderProposal: managerProcedure
    .input(z.object({ kind: KindEnum, sender: z.string().min(3).max(320) }))
    .mutation(async ({ ctx, input }) => {
      const { restaurantId, userId } = ctx.session;
      const on = await requireIngest(ctx.db, restaurantId, input.kind);
      await requireOption(ctx.db, restaurantId, 'senderProposals');
      // Only what is proposed can be dismissed: a second press, or any other sender, writes nothing.
      const shown = (await senderProposals(ctx.db, restaurantId, new Date(), on)).some((p) => p.kind === input.kind && p.sender === input.sender);
      if (shown) await dismissProposal(ctx.db, { restaurantId, userId, kind: input.kind, sender: input.sender });
      return { dismissed: shown };
    }),

  /** AU-10: may this invoice be the same paper as another, or was it ruled so? Null when neither. Finance roles only. */
  copyQuestionOf: financeProcedure
    .input(z.object({ invoiceId: z.string().uuid() }))
    .query(async ({ ctx, input }): Promise<CopyQuestion | null> => {
      const rid = ctx.session.restaurantId;
      await assertInvoiceOwned(ctx.db, input.invoiceId, rid);
      return (await copyQuestions(ctx.db, rid, { invoiceId: input.invoiceId }))[0] ?? null;
    }),

  /**
   * AU-10: the answer. `same` keeps the invoice out of the match and the payment; `separate` lets it
   * go on; `reopen` takes `same` back. Works with the channels and the option off: an answer is not
   * intake, and a question already open must never be stranded.
   */
  resolvePossibleDuplicate: can('intake.approve', financeProcedure)
    .input(z.object({ invoiceId: z.string().uuid(), verdict: z.enum(['same', 'separate', 'reopen']), clientMutationId: z.string().uuid() }))
    .mutation(async ({ ctx, input }): Promise<CopyAnswer> => {
      const { restaurantId, userId } = ctx.session;
      const { clientMutationId, ...request } = input;
      await assertInvoiceOwned(ctx.db, input.invoiceId, restaurantId);
      return withIdempotency(ctx, { key: clientMutationId, procedure: 'ingest.resolvePossibleDuplicate', input: request }, async () => {
        const out = await answerCopy(ctx.db, { restaurantId, userId, ...request });
        if (out.match === 'first') ctx.afterCommit((db) => matchLinkedInvoice(db, restaurantId, input.invoiceId));
        if (out.match === 'again') ctx.afterCommit(() => rematchAnswered(restaurantId, input.invoiceId));
        const { recount } = out;
        if (recount) ctx.afterCommit(() => rematchAnswered(restaurantId, recount.invoiceId, recount.poId));
        return out;
      });
    }),

  /** New secret for a channel; the old one stops working at once. Plaintext returned ONCE. */
  rotateChannel: managerProcedure
    .input(z.object({ kind: KindEnum, phoneNumberId: z.string().regex(/^\d{5,32}$/).optional() }))
    .mutation(async ({ ctx, input }) => {
      await requireIngest(ctx.db, ctx.session.restaurantId, input.kind);
      const token = generateIngestToken(input.kind);
      const previous = await ctx.db
        .update(ingestChannels)
        .set({ active: false, revokedAt: new Date() })
        .where(
          and(
            eq(ingestChannels.restaurantId, ctx.session.restaurantId),
            eq(ingestChannels.kind, input.kind),
            eq(ingestChannels.active, true),
          ),
        )
        .returning({ phoneNumberId: ingestChannels.phoneNumberId });
      await ctx.db.insert(ingestChannels).values({
        restaurantId: ctx.session.restaurantId,
        kind: input.kind,
        tokenHash: hashIngestToken(token),
        tokenHint: tokenHint(token),
        // A rotation replaces the secret, not the WhatsApp number: keep the
        // binding unless a new one is given (an unbound channel rejects every
        // message in production).
        phoneNumberId: input.phoneNumberId ?? previous[0]?.phoneNumberId ?? null,
        createdBy: ctx.session.userId,
      });
      return {
        kind: input.kind,
        token,
        address: input.kind === 'email' ? ingestEmailAddress(token) : null,
        webhookUrl: input.kind === 'whatsapp' ? ingestWhatsAppWebhookUrl(token) : null,
      };
    }),

  revokeChannel: managerProcedure.input(z.object({ kind: KindEnum })).mutation(async ({ ctx, input }) => {
    await requireIngest(ctx.db, ctx.session.restaurantId, input.kind);
    const rows = await ctx.db
      .update(ingestChannels)
      .set({ active: false, revokedAt: new Date() })
      .where(
        and(
          eq(ingestChannels.restaurantId, ctx.session.restaurantId),
          eq(ingestChannels.kind, input.kind),
          eq(ingestChannels.active, true),
        ),
      )
      .returning({ id: ingestChannels.id });
    return { revoked: rows.length };
  }),

  senders: financeProcedure.query(async ({ ctx }) => {
    await requireIngest(ctx.db, ctx.session.restaurantId);
    return ctx.db
      .select({
        id: ingestSenders.id,
        kind: ingestSenders.kind,
        sender: ingestSenders.sender,
        label: ingestSenders.label,
        supplierId: ingestSenders.supplierId,
        supplierName: suppliers.name,
        createdAt: ingestSenders.createdAt,
      })
      .from(ingestSenders)
      .leftJoin(
        suppliers,
        and(eq(suppliers.id, ingestSenders.supplierId), eq(suppliers.restaurantId, ctx.session.restaurantId)),
      )
      .where(eq(ingestSenders.restaurantId, ctx.session.restaurantId))
      .orderBy(desc(ingestSenders.createdAt));
  }),

  addSender: managerProcedure
    .input(
      z.object({
        kind: KindEnum,
        sender: z.string().min(3).max(320),
        supplierId: z.string().uuid().optional(),
        label: z.string().max(120).optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      await requireIngest(ctx.db, ctx.session.restaurantId, input.kind);
      const sender = normalizeSender(input.kind, input.sender);
      if (!sender) throw appError('BAD_REQUEST', 'input.invalid', 'כתובת / מספר לא תקינים');
      if (input.supplierId) await assertSupplierOwned(ctx.db, input.supplierId, ctx.session.restaurantId);
      const [row] = await ctx.db
        .insert(ingestSenders)
        .values({
          restaurantId: ctx.session.restaurantId,
          kind: input.kind,
          sender,
          supplierId: input.supplierId ?? null,
          label: input.label ?? null,
          createdBy: ctx.session.userId,
        })
        .onConflictDoUpdate({
          target: [ingestSenders.restaurantId, ingestSenders.kind, ingestSenders.sender],
          set: { supplierId: input.supplierId ?? null, label: input.label ?? null },
        })
        .returning({ id: ingestSenders.id, sender: ingestSenders.sender });
      return row!;
    }),

  removeSender: managerProcedure.input(z.object({ id: z.string().uuid() })).mutation(async ({ ctx, input }) => {
    await requireIngest(ctx.db, ctx.session.restaurantId);
    const rows = await ctx.db
      .delete(ingestSenders)
      .where(and(eq(ingestSenders.id, input.id), eq(ingestSenders.restaurantId, ctx.session.restaurantId)))
      .returning({ id: ingestSenders.id });
    if (rows.length === 0) throw new TRPCError({ code: 'NOT_FOUND', message: 'sender not found' });
    return { removed: true };
  }),

  /** Received messages with their documents, newest first. */
  inbox: financeProcedure
    .input(
      z
        .object({ filter: z.enum(['all', 'needs_review', 'errors']).default('all'), limit: z.number().int().min(1).max(100).default(50) })
        .default({}),
    )
    .query(async ({ ctx, input }) => {
      await requireIngest(ctx.db, ctx.session.restaurantId);
      const rid = ctx.session.restaurantId;
      const statusFilter =
        input.filter === 'needs_review'
          ? inArray(ingestMessages.status, ['needs_review'])
          : input.filter === 'errors'
            ? // G-09: a message with a flagged page (the inbox's one question) is an error too.
              or(
                inArray(ingestMessages.status, ['failed', 'rejected']),
                sql`exists (select 1 from ${ingestDocuments} d where d.message_id = ${ingestMessages.id}
                      and d.restaurant_id = ${ingestMessages.restaurantId}
                      and d.error in (${sql.join(PAGE_FLAGS.map((f) => sql`${f}`), sql`, `)}))`,
              )
            : undefined;
      const messages = await ctx.db
        .select({
          id: ingestMessages.id,
          kind: ingestMessages.kind,
          sender: ingestMessages.sender,
          senderAllowed: ingestMessages.senderAllowed,
          subject: ingestMessages.subject,
          status: ingestMessages.status,
          error: ingestMessages.error,
          receivedAt: ingestMessages.receivedAt,
          supplierName: suppliers.name,
        })
        .from(ingestMessages)
        .leftJoin(suppliers, and(eq(suppliers.id, ingestMessages.supplierId), eq(suppliers.restaurantId, rid)))
        .where(statusFilter ? and(eq(ingestMessages.restaurantId, rid), statusFilter) : eq(ingestMessages.restaurantId, rid))
        .orderBy(desc(ingestMessages.receivedAt))
        .limit(input.limit);
      const ids = messages.map((m) => m.id);
      const docs = ids.length
        ? await ctx.db
            .select({
              id: ingestDocuments.id,
              messageId: ingestDocuments.messageId,
              filename: ingestDocuments.filename,
              mimeType: ingestDocuments.mimeType,
              sizeBytes: ingestDocuments.sizeBytes,
              status: ingestDocuments.status,
              error: ingestDocuments.error,
              invoiceId: ingestDocuments.invoiceId,
              storagePath: ingestDocuments.storagePath,
              // Round 7: does this page still ask something (an unreadable page whose invoice got lines does not)?
              questionOpen: sql<boolean>`${openFlagSql('"ingest_documents"')}`,
              // G-09: the invoice a page_duplicate repeats, when the OCR recorded it.
              repeatsInvoiceId: sql<string | null>`(select coalesce(i.ocr_payload -> 'raw' -> 'pageRepeats' ->> 'invoiceId', i.ocr_payload -> 'raw' -> 'duplicateOf' ->> 'invoiceId')
                from ${invoices} i where i.id = ${ingestDocuments.invoiceId} and i.restaurant_id = ${ingestDocuments.restaurantId})`,
              // G-09 (round 8): the chain's page 1 settle recorded for this page (raw.pageOf) — "בדקו את שתיהן יחד".
              relatedInvoiceId: sql<string | null>`(select i.ocr_payload -> 'raw' -> 'pageOf' ->> 'invoiceId'
                from ${invoices} i where i.id = "ingest_documents"."invoice_id" and i.restaurant_id = "ingest_documents"."restaurant_id")`,
              // G-09 (round 6): what is at stake on a page question — the page invoice's ₪ and supplier.
              invoiceTotal: sql<string | null>`(select coalesce(i.total_incl_vat, i.total_excl_vat)::text
                from ${invoices} i where i.id = ${ingestDocuments.invoiceId} and i.restaurant_id = ${ingestDocuments.restaurantId})`,
              invoiceSupplier: sql<string | null>`(select coalesce(s.name, i.ocr_payload -> 'raw' -> 'reconciled' -> 'supplier' ->> 'name')
                from ${invoices} i left join ${suppliers} s on s.id = i.supplier_id and s.restaurant_id = i.restaurant_id
                where i.id = "ingest_documents"."invoice_id" and i.restaurant_id = "ingest_documents"."restaurant_id")`,
            })
            .from(ingestDocuments)
            .where(and(eq(ingestDocuments.restaurantId, rid), inArray(ingestDocuments.messageId, ids)))
        : [];
      // orderCapture: a forwarded order (WhatsApp text, no files) links to the
      // draft PO captured from it (same idempotency key as captureOrderDraft).
      const refOf = new Map<string, string>();
      for (const m of messages) {
        if (m.kind === 'whatsapp' && m.subject && !docs.some((d) => d.messageId === m.id)) {
          refOf.set(m.id, captureSourceRef(m.subject));
        }
      }
      const orderPos = refOf.size
        ? await ctx.db
            .select({ id: purchaseOrders.id, sourceRef: purchaseOrders.sourceRef, status: purchaseOrders.status })
            .from(purchaseOrders)
            .where(and(eq(purchaseOrders.restaurantId, rid), inArray(purchaseOrders.sourceRef, [...refOf.values()])))
        : [];
      // W2-02 (approvals-38): the OCR outcome inline — supplier, ₪, lines, or the failure reason.
      const invoiceIds = [...new Set(docs.map((d) => d.invoiceId).filter((x): x is string => !!x))];
      const ocrOf = await readOutcomes(ctx.db, rid, invoiceIds);
      // AU-02: the supplier question of a read invoice that has none (the chip on its row).
      const supplierQuestions = await openSupplierQuestions(ctx.db, rid, invoiceIds);
      // Never expose storage paths — only whether a file is stored.
      return messages.map((m) => ({
        ...m,
        order: refOf.has(m.id)
          ? (() => {
              const po = orderPos.find((p) => p.sourceRef === refOf.get(m.id));
              return po ? { poId: po.id, poStatus: po.status } : m.error === 'order_needs_supplier' ? { poId: null, poStatus: null } : null;
            })()
          : null,
        documents: docs
          .filter((d) => d.messageId === m.id)
          .map(({ storagePath, ...d }) => ({
            ...d,
            stored: storagePath !== null,
            ocr: d.invoiceId ? (ocrOf.get(d.invoiceId) ?? null) : null,
            supplierSuggestion: d.invoiceId ? (supplierQuestions.get(d.invoiceId)?.suggestion ?? null) : null,
            // W3-11: a suggestion only (chip on the row); the user confirms it.
            docTypeSuggestion: classifyDocument({ filename: d.filename, subject: m.subject }),
          })),
      }));
    }),

  /** Approve a document from an unknown sender: register it → OCR. Optionally allow-list the sender. */
  approveDocument: can('intake.approve', financeProcedure)
    .input(
      z.object({
        documentId: z.string().uuid(),
        supplierId: z.string().uuid().optional(),
        allowSender: z.boolean().default(false),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      // The list of senders is the owner's and management's, here as in `addSender`.
      if (input.allowSender && ctx.session.role !== 'owner' && ctx.session.role !== 'manager') {
        throw new TRPCError({ code: 'FORBIDDEN', message: 'only the owner or management adds a sender' });
      }
      const out = await approveOne(ctx.db, ctx.session.restaurantId, ctx.session.userId, input);
      await enqueueIngestJobs(out.job ? [out.job] : []);
      // G-09 (round 8): one page per approval — never a page nobody looked at.
      return { invoiceId: out.invoiceId, invoiceIds: [out.invoiceId] };
    }),

  /**
   * G-09: the one action on a flagged page (owner/manager). `separate` — it is
   * its own invoice (sticky; audited; matched); `delete_duplicate` — retire a
   * re-shot copy behind every refusal guard. Foreign ids → NOT_FOUND.
   */
  resolvePageFlag: managerProcedure
    .input(
      z.object({
        documentId: z.string().uuid(),
        action: z.enum(['separate', 'delete_duplicate', 'close_unreadable', 'checked_together', 'undo_checked_together']),
        /** Round 9 (N4): checked_together — the invoice that carries the total and is paid. */
        payableInvoiceId: z.string().uuid().optional(),
        withInvoiceId: z.string().uuid().optional(),
        acceptShortTotal: z.boolean().optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const rid = ctx.session.restaurantId;
      // Round 19 (C): the restaurant's page-answer lock BEFORE this document's row lock — an
      // answer also locks other pages' document rows, so the reverse order deadlocked.
      await lockTogether(ctx.db, rid);
      const doc = await ownDocument(ctx.db, rid, input.documentId);
      // Round 8 (M9): answering a page question is not intake — it works with the
      // channel switched off (a rollback must never strand a hold).
      const res = await resolvePageFlag(ctx.db, {
        restaurantId: rid,
        documentId: doc.id,
        action: input.action,
        userId: ctx.session.userId,
        ...(input.payableInvoiceId ? { payableInvoiceId: input.payableInvoiceId } : {}),
        ...(input.withInvoiceId ? { withInvoiceId: input.withInvoiceId } : {}),
        ...(input.acceptShortTotal ? { acceptShortTotal: true } : {}),
      });
      await refreshMessageStatus(ctx.db, rid, doc.messageId);
      return res;
    }),

  /**
   * W2-02 bulk "פענחו N": send N reviewed documents to OCR. Not a payment
   * approval (no ₪ moves), so no bulk ₪ cap; each id is tenant-checked and the
   * whole batch fails on a foreign id before anything is enqueued.
   */
  bulkApprove: can('intake.approve', financeProcedure)
    .input(z.object({ documentIds: z.array(z.string().uuid()).min(1).max(50) }))
    .mutation(async ({ ctx, input }) => {
      const jobs = [];
      const invoiceIds: string[] = [];
      for (const documentId of [...new Set(input.documentIds)]) {
        const out = await approveOne(ctx.db, ctx.session.restaurantId, ctx.session.userId, { documentId, allowSender: false });
        if (out.job) jobs.push(out.job);
        invoiceIds.push(out.invoiceId);
        await recordAudit(ctx.db, {
          restaurantId: ctx.session.restaurantId,
          userId: ctx.session.userId,
          action: 'ingest.bulk_approved',
          entityType: 'ingest_document',
          entityId: documentId,
          after: { invoiceId: out.invoiceId, automationId: 'A15' },
        });
      }
      await enqueueIngestJobs(jobs);
      return { invoiceIds };
    }),

  /**
   * W2-02 intake preview: a ≤60 s URL for the stored file of one of the
   * caller's documents. The path is read from the row and checked against the
   * tenant prefix before signing; nothing is persisted. Foreign id → NOT_FOUND.
   */
  documentPreview: can('intake.approve', financeProcedure)
    .input(z.object({ documentId: z.string().uuid() }))
    .query(async ({ ctx, input }) => {
      const rid = ctx.session.restaurantId;
      const [doc] = await ctx.db
        .select({ storagePath: ingestDocuments.storagePath, mimeType: ingestDocuments.mimeType })
        .from(ingestDocuments)
        .where(and(eq(ingestDocuments.id, input.documentId), eq(ingestDocuments.restaurantId, rid)))
        .limit(1);
      if (!doc) throw new TRPCError({ code: 'NOT_FOUND', message: 'document not found' });
      const url = doc.storagePath ? await signPreview(rid, doc.storagePath) : null;
      return {
        url,
        mimeType: doc.mimeType,
        kind: doc.mimeType === 'application/pdf' ? ('pdf' as const) : doc.mimeType?.startsWith('image/') ? ('image' as const) : ('other' as const),
        expiresInSec: url ? PREVIEW_TTL_SEC : null,
      };
    }),

  rejectDocument: can('intake.approve', financeProcedure).input(z.object({ documentId: z.string().uuid() })).mutation(async ({ ctx, input }) => {
    const rid = ctx.session.restaurantId;
    const doc = await ownDocument(ctx.db, rid, input.documentId);
    await requireIngest(ctx.db, rid, doc.kind);
    if (doc.status !== 'needs_review') throw appError('CONFLICT', 'input.invalid', 'המסמך כבר טופל');
    await ctx.db
      .update(ingestDocuments)
      .set({ status: 'rejected', error: 'rejected_by_user', updatedAt: new Date() })
      .where(and(eq(ingestDocuments.id, doc.id), eq(ingestDocuments.restaurantId, rid)));
    await refreshMessageStatus(ctx.db, rid, doc.messageId);
    return { rejected: true };
  }),
});
