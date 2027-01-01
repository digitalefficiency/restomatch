import { RECOVERY_STATUSES } from '@restomatch/db';
import { z } from 'zod';
import { assertFeatureOn, isFeatureOn } from '../lib/featureGate';
import {
  claimHistory,
  computeRecoverySummary,
  heldForCountTotals,
  creditLineSuggestions,
  creditVatRateBp,
  exclVatAgorot,
  listClaims,
  lockClaims,
  MAX_CLAIMS,
  recordCreditNote,
  returnedInMonth,
  summarize,
  transitionClaim,
  transitionClaims,
} from '../recovery/service';
import { seesMoney } from '../lib/moneyVisibility';
import { exportRecovery } from '../recovery/export';
import { MAX_LETTER_TEXT, openClaimLetters, sendLetter, unsendLetter } from '../recovery/letters';
import { supplierAnswers } from '../recovery/answers';
import { recoveryTimings } from '../recovery/timings';
import { recordReminder, supplierReminderDraft } from '../recovery/reminders';
import { proposeCreditAllocation } from '../recovery/allocation';
import { matchLinkedInvoice } from '../ingest/invoiceSupplier';
import { confirmCreditDocumentRecorded, creditDocumentIsInvoice, creditDocuments, recordCreditDocument, undoCreditDocument } from '../recovery/creditDocument';
import { creditsDesk, settleCredit, unsettleCredit } from '../recovery/creditUse';
import { confirmCreditSuggestion, creditSuggestions } from '../recovery/creditSuggest';
import { financeProcedure, memberProcedure } from '../trpc';
import { router } from '../trpc';

/**
 * "₪ back" tracker (flag `recovery`). Money is integer agorot end to end; the
 * web formats with formatIls() at display. Every procedure runs under RLS
 * (member transaction) and filters by ctx.session.restaurantId; client ids are
 * verified to belong to the restaurant before any write (service.ts).
 */
const flagged = <T extends typeof financeProcedure | typeof memberProcedure>(p: T) =>
  p.use(async ({ ctx, next }) => {
    await assertFeatureOn(ctx.db, ctx.session.restaurantId, 'recovery');
    return next();
  }) as T;

const recoveryProcedure = flagged(financeProcedure);
const status = z.enum(RECOVERY_STATUSES);
const monthOffset = z.number().int().min(-24).max(0).optional();

export const recoveryRouter = router({
  /** Which of this area's flags are on for the caller's restaurant (nav / hero / routes). Never gated. */
  flags: memberProcedure.query(async ({ ctx }) => {
    const [recovery, monthlyReport, monthlyDigestPreview, leakProof] = await Promise.all([
      isFeatureOn(ctx.db, ctx.session.restaurantId, 'recovery'),
      isFeatureOn(ctx.db, ctx.session.restaurantId, 'monthlyReport'),
      isFeatureOn(ctx.db, ctx.session.restaurantId, 'monthlyDigestPreview'),
      isFeatureOn(ctx.db, ctx.session.restaurantId, 'leakProof'),
    ]);
    return { recovery, monthlyReport, monthlyDigestPreview, leakProof };
  }),

  /**
   * Totals, ageing, per-supplier recovery rate + this month's returned ₪.
   * A read writes nothing: claims are created at decision time
   * (`materializeClaims`, W2-10a), never by whoever opens the screen.
   */
  summary: recoveryProcedure.query(async ({ ctx }) => {
    const now = new Date();
    const [claims, returned, heldForCount] = await Promise.all([
      listClaims(ctx.db, ctx.session.restaurantId, { now, limit: null }),
      returnedInMonth(ctx.db, ctx.session.restaurantId, { now }),
      // #216 round 9: findings of a run its invoice waits to replace (a count
      // still open) — not filed as claims; shown as "waiting for the count".
      heldForCountTotals(ctx.db, ctx.session.restaurantId),
    ]);
    return { summary: { ...summarize(claims), heldForCount }, returnedThisMonth: returned };
  }),

  /** One page of claims; `limit` (default 200, at most MAX_CLAIMS) lets a screen that sums them ask for all. */
  list: recoveryProcedure
    .input(
      z
        .object({
          status: status.optional(),
          supplierId: z.string().uuid().optional(),
          limit: z.number().int().min(1).max(MAX_CLAIMS).optional(),
        })
        .optional(),
    )
    .query(({ ctx, input }) => {
      // Read-only (W2-10a): no claim is materialised here.
      return listClaims(ctx.db, ctx.session.restaurantId, {
        status: input?.status,
        supplierId: input?.supplierId,
        limit: input?.limit,
      });
    }),

  history: recoveryProcedure
    .input(z.object({ claimId: z.string().uuid() }))
    .query(({ ctx, input }) => claimHistory(ctx.db, ctx.session.restaurantId, input.claimId)),

  /** DS3-09: what this supplier answered through the letter's link page, newest first. Read-only. */
  supplierAnswers: recoveryProcedure
    .input(z.object({ supplierId: z.string().uuid() }))
    .query(({ ctx, input }) => supplierAnswers(ctx.db, ctx.session.restaurantId, input.supplierId)),

  /**
   * Move one or more claims (letter sent, acknowledged, disputed, written off,
   * recovered, re-open).
   *  - `items[{claimId, expectedStatus}]` (W2-10, the desk): all-or-nothing,
   *    a per-item CONFLICT when a claim moved meanwhile, and a reason on
   *    terminal edges (`requiresReason`).
   *  - `claimIds` (legacy, wave-1 callers and the attack suite): unguarded
   *    single moves in one transaction. TODO(W2-10): drop once no caller sends it.
   */
  transition: recoveryProcedure
    .input(
      z
        .object({
          claimIds: z.array(z.string().uuid()).min(1).max(200).optional(),
          items: z
            .array(z.object({ claimId: z.string().uuid(), expectedStatus: status }))
            .min(1)
            .max(200)
            .optional(),
          to: status.exclude(['credited']),
          note: z.string().trim().max(500).optional(),
        })
        .refine((v) => (v.claimIds ? 1 : 0) + (v.items ? 1 : 0) === 1, { message: 'send claimIds or items, not both' }),
    )
    .mutation(async ({ ctx, input }) => {
      if (input.items) {
        return transitionClaims(ctx.db, ctx.session.restaurantId, {
          items: input.items,
          to: input.to,
          note: input.note ?? null,
          actorId: ctx.session.userId,
        });
      }
      const out = [];
      const ids = await lockClaims(ctx.db, ctx.session.restaurantId, input.claimIds!);
      for (const claimId of ids) {
        out.push(
          await transitionClaim(ctx.db, ctx.session.restaurantId, {
            claimId,
            to: input.to,
            note: input.note ?? null,
            actorId: ctx.session.userId,
          }),
        );
      }
      return out;
    }),

  /** Credit note — manual (supplier, number, amount, date) or matched to a later invoice's credit line. */
  recordCreditNote: recoveryProcedure
    .input(
      z
        .object({
          claimIds: z.array(z.string().uuid()).min(1).max(200),
          supplierId: z.string().uuid().optional(),
          number: z.string().trim().max(64).optional(),
          /** Legacy: the amount BEFORE VAT. The desk sends `printedAgorot` + `vat` instead. */
          amountAgorot: z.number().int().positive().max(100_000_000_00).optional(),
          /** The amount exactly as printed on the credit note … */
          printedAgorot: z.number().int().positive().max(100_000_000_00).optional(),
          /** … and how it was printed: incl. or excl. VAT. No default (chain-09). */
          vat: z.enum(['incl', 'excl']).optional(),
          issuedOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
          invoiceLineId: z.string().uuid().optional(),
          note: z.string().trim().max(500).optional(),
          /** One per form submission (client crypto.randomUUID()): a double submit records once. */
          idempotencyKey: z.string().uuid().optional(),
        })
        .refine((v) => (v.printedAgorot == null) === (v.vat == null), {
          message: 'a printed amount needs its VAT mode (incl. or excl.)',
        })
        .refine((v) => !(v.printedAgorot != null && v.amountAgorot != null), { message: 'send amountAgorot or printedAgorot, not both' })
        .refine((v) => v.invoiceLineId || (v.supplierId && (v.amountAgorot || v.printedAgorot) && v.issuedOn), {
          message: 'manual credit notes need supplier, amount and date',
        }),
    )
    .mutation(async ({ ctx, input }) => {
      const { printedAgorot, vat, ...rest } = input;
      let amountAgorot = rest.amountAgorot;
      if (printedAgorot != null && vat && rest.supplierId && !rest.invoiceLineId) {
        // Server-side conversion, in agorot, half-up, at the supplier's rate.
        const rateBp = await creditVatRateBp(ctx.db, ctx.session.restaurantId, rest.supplierId);
        amountAgorot = exclVatAgorot(printedAgorot, vat, rateBp);
      }
      return recordCreditNote(ctx.db, ctx.session.restaurantId, { ...rest, amountAgorot, ...(vat === 'incl' ? { totalAgorot: printedAgorot } : {}), actorId: ctx.session.userId });
    }),

  /**
   * Claim letters (W2-10): one draft per supplier, built ONLY from that
   * supplier's `claimed` claims, in two sections (before payment / for credit).
   * Each carries its hand-off: a fresh letter id, its signed link while the reply page is
   * on, and the supplier's own number and address. Reads only. Finance tier, not behind the `recovery` flag: the composer
   * (/dashboard/leaks/claims) works without the tracker screen, as before.
   */
  letters: financeProcedure
    .input(z.object({ supplierId: z.string().uuid().optional() }).optional())
    .query(({ ctx, input }) => openClaimLetters(ctx.db, ctx.session.restaurantId, { supplierId: input?.supplierId })),

  /**
   * Record that a letter went out: the press that opens WhatsApp / mail, or "marked as sent" for
   * paper. One `claim_letters` row and its claims → letter_sent, all or nothing. Sends nothing.
   */
  sendLetter: financeProcedure
    .input(
      z.object({
        supplierId: z.string().uuid(),
        claimIds: z.array(z.string().uuid()).min(1).max(500),
        channel: z.enum(['whatsapp', 'email', 'print']),
        /** The signed token inside the letter that went out (names its id); absent when it carried no link. */
        token: z.string().max(200).nullish(),
        letterId: z.string().uuid().optional(),
        fingerprint: z.string().length(64).optional(),
        text: z.string().max(MAX_LETTER_TEXT).optional(),
      })
        // A prepared letter says which letter it was, so one that changed since is refused.
        .refine((v) => (!v.token && !v.letterId) || v.fingerprint !== undefined, { path: ['fingerprint'], message: 'required with a prepared letter' }),
    )
    .mutation(({ ctx, input }) => sendLetter(ctx.db, ctx.session.restaurantId, { ...input, actorId: ctx.session.userId })),

  /** Take a sent letter back within the window (guarded letter_sent → claimed). */
  unsendLetter: financeProcedure
    .input(z.object({ claimIds: z.array(z.string().uuid()).min(1).max(500) }))
    .mutation(({ ctx, input }) => unsendLetter(ctx.db, ctx.session.restaurantId, { claimIds: input.claimIds, actorId: ctx.session.userId })),

  /** Owner decision 16: the data of a per-supplier overdue reminder DRAFT (opened on a click; nothing is sent). */
  reminderDraft: recoveryProcedure
    .input(z.object({ supplierId: z.string().uuid() }))
    .query(({ ctx, input }) => supplierReminderDraft(ctx.db, ctx.session.restaurantId, input.supplierId)),

  /** The press that opens a reminder in WhatsApp / mail: recorded on its claims, once a day. Sends nothing. */
  recordReminder: recoveryProcedure
    .input(
      z.object({
        supplierId: z.string().uuid(),
        claimIds: z.array(z.string().uuid()).min(1).max(500),
        channel: z.enum(['whatsapp', 'email']),
      }),
    )
    .mutation(({ ctx, input }) => recordReminder(ctx.db, ctx.session.restaurantId, { ...input, actorId: ctx.session.userId })),

  /** CSV / XLSX of every claim (no 200-row cut) plus its history. */
  export: recoveryProcedure
    .input(z.object({ format: z.enum(['csv', 'xlsx']), status: status.optional(), supplierId: z.string().uuid().optional() }))
    .query(({ ctx, input }) => exportRecovery(ctx.db, ctx.session.restaurantId, input)),

  /**
   * W3-11 · "שיוך זיכוי": which open credit requests of the supplier a credit note of
   * this amount (before VAT) answers. Read only; "אשר שיוך" = recordCreditNote with the ids.
   */
  suggestAllocation: recoveryProcedure
    .input(
      z
        .object({
          supplierId: z.string().uuid(),
          /** Legacy: the amount BEFORE VAT. The desk sends `printedAgorot` + `vat` instead. */
          amountAgorot: z.number().int().positive().max(100_000_000_00).optional(),
          /** The amount exactly as printed on the credit note, and how it was printed. */
          printedAgorot: z.number().int().positive().max(100_000_000_00).optional(),
          vat: z.enum(['incl', 'excl']).optional(),
        })
        .refine((v) => (v.printedAgorot == null) === (v.vat == null), {
          message: 'a printed amount needs its VAT mode (incl. or excl.)',
        })
        .refine((v) => (v.amountAgorot == null) !== (v.printedAgorot == null), {
          message: 'send amountAgorot or printedAgorot (with vat), exactly one',
        }),
    )
    .query(async ({ ctx, input }) => {
      // The same before-VAT conversion recordCreditNote books (#197: the supplier's rate,
      // integer agorot, half-up), so "אשר שיוך" allocates exactly what was suggested.
      let amountAgorot = input.amountAgorot;
      if (input.printedAgorot != null && input.vat) {
        const rateBp = await creditVatRateBp(ctx.db, ctx.session.restaurantId, input.supplierId);
        amountAgorot = exclVatAgorot(input.printedAgorot, input.vat, rateBp);
      }
      return proposeCreditAllocation(ctx.db, ctx.session.restaurantId, { supplierId: input.supplierId, amountAgorot: amountAgorot! });
    }),

  creditLineSuggestions: recoveryProcedure
    .input(z.object({ supplierId: z.string().uuid().optional() }).optional())
    .query(({ ctx, input }) => creditLineSuggestions(ctx.db, ctx.session.restaurantId, input ?? {})),

  /**
   * AU-03 (A12): credit lines on later invoices with a PROPOSED oldest-first
   * allocation over the supplier's open claims. Read only — books nothing.
   */
  creditSuggestions: recoveryProcedure.query(({ ctx }) => creditSuggestions(ctx.db, ctx.session.restaurantId)),

  /**
   * AU-03 (A12): a human confirms a credit suggestion with the claims they
   * ticked. Foreign line/claim → NOT_FOUND; a claim of another supplier →
   * BAD_REQUEST supplier_mismatch; books through recordCreditNote.
   */
  confirmCreditSuggestion: recoveryProcedure
    .input(
      z.object({
        invoiceLineId: z.string().uuid(),
        claimIds: z.array(z.string().uuid()).min(1).max(200),
        idempotencyKey: z.string().uuid().optional(),
      }),
    )
    .mutation(({ ctx, input }) =>
      confirmCreditSuggestion(ctx.db, ctx.session.restaurantId, { ...input, actorId: ctx.session.userId }),
    ),

  /** Median days from the gap to the credit, and per step, overall and per supplier. Read only, no amounts. */
  timings: recoveryProcedure.query(({ ctx }) => recoveryTimings(ctx.db, ctx.session.restaurantId)),

  /** The suppliers' credit notes that arrived as documents and wait for a press. Read only. */
  creditDocuments: recoveryProcedure.query(({ ctx }) => creditDocuments(ctx.db, ctx.session.restaurantId)),

  /** A person records the document as the supplier's credit, over the requests they left ticked. Sends nothing. */
  recordCreditDocument: recoveryProcedure
    .input(
      z.object({
        invoiceId: z.string().uuid(),
        claimIds: z.array(z.string().uuid()).max(200),
        expectedExclVatAgorot: z.number().int().positive().max(100_000_000_00),
        /** "זה זיכוי אחר": not the one typed in for the same sum. Without it, such a document is refused. */
        another: z.boolean().optional(),
      }),
    )
    .mutation(({ ctx, input }) => recordCreditDocument(ctx.db, ctx.session.restaurantId, { ...input, actorId: ctx.session.userId })),

  /** A person confirms that the document's credit is already on file (typed by hand): ties them, adds nothing. */
  confirmCreditDocumentRecorded: recoveryProcedure
    .input(z.object({ invoiceId: z.string().uuid() }))
    .mutation(({ ctx, input }) => confirmCreditDocumentRecorded(ctx.db, ctx.session.restaurantId, { ...input, actorId: ctx.session.userId })),

  /** Takes the recording back while no money came off by it. */
  undoCreditDocument: recoveryProcedure
    .input(z.object({ invoiceId: z.string().uuid() }))
    .mutation(({ ctx, input }) => undoCreditDocument(ctx.db, ctx.session.restaurantId, { ...input, actorId: ctx.session.userId })),

  /**
   * The credits suppliers gave that have not come off yet, incl. VAT, and those that did lately.
   * With or without a request behind them. Read only.
   */
  credits: recoveryProcedure.query(({ ctx }) => creditsDesk(ctx.db, ctx.session.restaurantId)),

  /** A credit that was settled outside the system: all that is left of it, once. */
  settleCredit: recoveryProcedure
    .input(z.object({ creditNoteId: z.string().uuid() }))
    .mutation(({ ctx, input }) => settleCredit({ db: ctx.db, restaurantId: ctx.session.restaurantId, userId: ctx.session.userId }, input.creditNoteId)),
  unsettleCredit: recoveryProcedure
    .input(z.object({ settlementId: z.string().uuid() }))
    .mutation(({ ctx, input }) => unsettleCredit({ db: ctx.db, restaurantId: ctx.session.restaurantId, userId: ctx.session.userId }, input.settlementId)),

  /** A person rules it a regular invoice after all: it goes back to the normal route and into the sums. */
  creditDocumentIsInvoice: recoveryProcedure
    .input(z.object({ invoiceId: z.string().uuid() }))
    .mutation(async ({ ctx, input }) => {
      const { restaurantId, userId } = ctx.session;
      const out = await creditDocumentIsInvoice(ctx.db, restaurantId, { invoiceId: input.invoiceId, actorId: userId });
      if (out.matching) ctx.afterCommit((db) => matchLinkedInvoice(db, restaurantId, input.invoiceId));
      return out;
    }),

  /**
   * Hero tile: "₪ actually returned this month" — aggregate only, any member.
   * H-11 strip: receiver and chef get `returnedAgorot: null` (the count stays).
   */
  returnedThisMonth: flagged(memberProcedure)
    .input(z.object({ monthOffset }).optional())
    .query(
      async ({
        ctx,
        input,
      }): Promise<{ monthStart: string; monthEnd: string; returnedAgorot: number | null; claimCount: number }> => {
        const r = await returnedInMonth(ctx.db, ctx.session.restaurantId, { monthOffset: input?.monthOffset });
        return seesMoney(ctx.session.role) ? r : { ...r, returnedAgorot: null };
      },
    ),
});

export { computeRecoverySummary };
