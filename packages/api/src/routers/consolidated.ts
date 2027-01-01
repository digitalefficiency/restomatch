import { z } from 'zod';
import type { Database } from '@restomatch/db';
import { financeProcedure, invoiceReaderProcedure, managerProcedure, router } from '../trpc';
import { assertInvoiceOwned } from '../tenant';
import { appError } from '../errors';
import { isFeatureOn } from '../lib/featureGate';
import { withIdempotency } from '../lib/idempotency';
import { seesNoMoney } from '../lib/staffMoney';
import {
  consolidatedProposal,
  deliveryNoteCoverage,
  type ConsolidatedProposal,
  type DeliveryNoteCoverage,
} from '../match/consolidated';
import {
  chooseSet,
  consolidatedSetProposal,
  undoSetChoice,
  type ConsolidatedSetProposal,
  type SetChoiceView,
} from '../match/consolidatedChoice';
import { consolidatedReleaseView, releaseConsolidated, undoConsolidatedRelease, type ConsolidatedReleaseView } from '../match/consolidatedRelease';
import { linkMissingNote, missingNotesOf, unlinkMissingNote, type MissingNotes } from '../receiving/deliveryNote';
import { WAIVE_REASON_CODES } from './approvals';

/**
 * Consolidated invoice ↔ delivery notes cross-match (flag `consolidatedMatch`).
 * Proposals: no invoice row is written and no hero / report / letter / chain figure changes. Only
 * `release` (owner and management) lets the pay run pay the invoice, by an audit row. The proposal (₪ deltas) is for
 * finance roles; coverage for invoice readers (not the chef, like the invoice page).
 */
async function enabled(db: Parameters<typeof consolidatedProposal>[0], restaurantId: string): Promise<boolean> {
  return isFeatureOn(db, restaurantId, 'consolidatedMatch');
}

/** The two presses of AU-09 refuse while the flag is off (the reads answer null). */
async function assertEnabled(db: Database, restaurantId: string) {
  if (!(await enabled(db, restaurantId))) throw appError('FORBIDDEN', 'FEATURE_DISABLED', 'התכונה אינה פעילה למסעדה זו');
}

/** A delivery note as the coverage read returns it: no ₪ for staff roles (H-11). */
type DeliveryNoteCoverageView = Omit<DeliveryNoteCoverage, 'receivedValueIls'> & { receivedValueIls: number | null };

const NoteLink = z.object({ invoiceId: z.string().uuid(), receiptId: z.string().uuid(), number: z.string().min(1).max(20) });

export const consolidatedRouter = router({
  /**
   * The cross-match proposal for one consolidated invoice; null when the flag is off
   * or it is not a ריכוז. Finance roles only (owner, manager, bookkeeper): it shows
   * ₪ differences, which a receiver does not see.
   */
  proposal: financeProcedure
    .input(z.object({ invoiceId: z.string().uuid() }))
    .query(async ({ ctx, input }): Promise<ConsolidatedProposal | null> => {
      const { restaurantId } = ctx.session;
      await assertInvoiceOwned(ctx.db, input.invoiceId, restaurantId);
      if (!(await enabled(ctx.db, restaurantId))) return null;
      return consolidatedProposal(ctx.db, restaurantId, input.invoiceId);
    }),

  /**
   * AU-09: which delivery notes the invoice covers (one set, two or three that fit equally, or
   * none), what the gap is made of, and the check that stands. Null as `proposal`. Reads only.
   */
  proposeSet: financeProcedure
    .input(z.object({ invoiceId: z.string().uuid() }))
    .query(async ({ ctx, input }): Promise<ConsolidatedSetProposal | null> => {
      const { restaurantId } = ctx.session;
      await assertInvoiceOwned(ctx.db, input.invoiceId, restaurantId);
      if (!(await enabled(ctx.db, restaurantId))) return null;
      return consolidatedSetProposal(ctx.db, restaurantId, input.invoiceId);
    }),

  /**
   * AU-09: "נבדק". Records that a person checked the invoice against these notes, as they saw them
   * (`seen`, from `proposeSet`). One audit row: no invoice, receipt, gap, claim or payment changes.
   */
  chooseSet: financeProcedure
    .input(
      z.object({
        invoiceId: z.string().uuid(),
        grIds: z.array(z.string().uuid()).min(1).max(400),
        seen: z.string().length(64),
        clientMutationId: z.string().trim().min(8).max(64),
      }),
    )
    .mutation(async ({ ctx, input }): Promise<SetChoiceView & { recorded: boolean }> => {
      const { restaurantId } = ctx.session;
      await assertInvoiceOwned(ctx.db, input.invoiceId, restaurantId);
      await assertEnabled(ctx.db, restaurantId);
      const { clientMutationId, ...request } = input;
      return withIdempotency(ctx, { key: clientMutationId, procedure: 'consolidated.chooseSet', input: request }, () =>
        chooseSet(ctx.db, ctx.session, request),
      );
    }),

  /** AU-09: takes the check back, by any role that may check, until the invoice is matched, approved or paid. */
  undoSet: financeProcedure
    .input(z.object({ invoiceId: z.string().uuid(), choiceId: z.string().uuid() }))
    .mutation(async ({ ctx, input }): Promise<{ undone: true }> => {
      const { restaurantId } = ctx.session;
      await assertInvoiceOwned(ctx.db, input.invoiceId, restaurantId);
      await assertEnabled(ctx.db, restaurantId);
      return undoSetChoice(ctx.db, ctx.session, input);
    }),

  /** The notes the invoice lists that no receipt carries, and the closed receipts of the period with no number. Null as `proposal`. */
  missingNotes: financeProcedure
    .input(z.object({ invoiceId: z.string().uuid() }))
    .query(async ({ ctx, input }): Promise<MissingNotes | null> => {
      const { restaurantId } = ctx.session;
      await assertInvoiceOwned(ctx.db, input.invoiceId, restaurantId);
      if (!(await enabled(ctx.db, restaurantId))) return null;
      return missingNotesOf(ctx.db, restaurantId, input.invoiceId);
    }),

  /** A person says which receipt a listed note is: its number is written on the receipt. Nothing else changes. */
  linkNote: financeProcedure.input(NoteLink.extend({ clientMutationId: z.string().trim().min(8).max(64) })).mutation(async ({ ctx, input }): Promise<{ number: string }> => {
    const { restaurantId } = ctx.session;
    await assertInvoiceOwned(ctx.db, input.invoiceId, restaurantId);
    await assertEnabled(ctx.db, restaurantId);
    const { clientMutationId, ...request } = input;
    return withIdempotency(ctx, { key: clientMutationId, procedure: 'consolidated.linkNote', input: request }, () => linkMissingNote(ctx.db, ctx.session, request));
  }),

  /** Takes that press back. */
  unlinkNote: financeProcedure.input(NoteLink).mutation(async ({ ctx, input }): Promise<{ undone: true }> => {
    const { restaurantId } = ctx.session;
    await assertInvoiceOwned(ctx.db, input.invoiceId, restaurantId);
    await assertEnabled(ctx.db, restaurantId);
    return unlinkMissingNote(ctx.db, ctx.session, input);
  }),

  /** Whether the invoice waits for a release for payment, and the one that stands. Null as `proposal`. Reads only. */
  releaseView: financeProcedure
    .input(z.object({ invoiceId: z.string().uuid() }))
    .query(async ({ ctx, input }): Promise<ConsolidatedReleaseView | null> => {
      const { restaurantId, role } = ctx.session;
      await assertInvoiceOwned(ctx.db, input.invoiceId, restaurantId);
      if (!(await enabled(ctx.db, restaurantId))) return null;
      return consolidatedReleaseView(ctx.db, restaurantId, input.invoiceId, role);
    }),

  /**
   * Owner decision 01.01.2027: the owner or management releases the invoice for payment, any sum, as
   * they saw it (`seen`, from `releaseView`). A reason is asked unless everything fits. Every other hold stays.
   */
  release: managerProcedure
    .input(
      z.object({
        invoiceId: z.string().uuid(),
        seen: z.string().length(64),
        reasonCode: z.enum(WAIVE_REASON_CODES).optional(),
        reason: z.string().trim().min(1).max(500).optional(),
        clientMutationId: z.string().trim().min(8).max(64),
      }),
    )
    .mutation(async ({ ctx, input }): Promise<{ releaseId: string; recorded: boolean }> => {
      const { restaurantId } = ctx.session;
      await assertInvoiceOwned(ctx.db, input.invoiceId, restaurantId);
      await assertEnabled(ctx.db, restaurantId);
      const { clientMutationId, ...request } = input;
      return withIdempotency(ctx, { key: clientMutationId, procedure: 'consolidated.release', input: request }, () =>
        releaseConsolidated(ctx.db, ctx.session, request),
      );
    }),

  /** Takes the release back, by the owner or management, until the invoice is paid. */
  undoRelease: managerProcedure
    .input(z.object({ invoiceId: z.string().uuid(), releaseId: z.string().uuid() }))
    .mutation(async ({ ctx, input }): Promise<{ undone: true }> => {
      const { restaurantId } = ctx.session;
      await assertInvoiceOwned(ctx.db, input.invoiceId, restaurantId);
      await assertEnabled(ctx.db, restaurantId);
      return undoConsolidatedRelease(ctx.db, ctx.session, input);
    }),

  /** Each delivery note of a supplier in [from, to) and what covers it — for the supplier ledger (כרטסת). */
  coverage: invoiceReaderProcedure
    .input(
      z.object({
        supplierId: z.string().uuid(),
        from: z.string().datetime({ offset: true }),
        to: z.string().datetime({ offset: true }),
      }),
    )
    .query(async ({ ctx, input }): Promise<DeliveryNoteCoverageView[]> => {
      const { restaurantId } = ctx.session;
      if (!(await enabled(ctx.db, restaurantId))) return [];
      const notes = await deliveryNoteCoverage(ctx.db, restaurantId, input.supplierId, new Date(input.from), new Date(input.to));
      // H-11 strip (slice c): the receiver (an invoice reader) gets the notes and
      // their state, never the received ₪.
      return seesNoMoney(ctx.session.role) ? notes.map((n) => ({ ...n, receivedValueIls: null })) : notes;
    }),
});
