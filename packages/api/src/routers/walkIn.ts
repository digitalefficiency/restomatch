import { z } from 'zod';
import { withIdempotency } from '../receiving/deps';
import {
  addWalkInLine,
  confirmWalkIn,
  discardWalkIn,
  rejectWalkIn,
  removeWalkInLine,
  startWalkIn,
  undoWalkIn,
  walkInForInvoice,
  walkInItems,
  walkInReview,
  walkInsWaiting,
  walkInSuppliers,
} from '../receiving/walkIn';
import { registerLooseInvoice } from '../ingest/loose';
import { enqueueIngestJobs } from '../ingest/pipeline';
import { SHA256 } from '../ingest/looseRef';
import { requireOption } from '../ingest/options';
import { hasCap } from '../lib/capabilities';
import { appError } from '../errors';
import type { MemberSession } from '../context';
import { queueRematchOnPoSent } from '../match/rematchOnPoSent';
import { requeueInvoicesForRematch } from './mapping';
import { can, managerProcedure, receiverProcedure, router } from '../trpc';

const id = z.string().uuid();
const Answer = z.object({ receiptId: id, version: z.string().min(1).max(64), invoiceId: id.optional(), clientMutationId: id });

/** Who answers is one rule (`receipt.confirm_walk_in`), whatever tier the procedure has. */
function assertMayAnswer(session: MemberSession): void {
  if (!hasCap(session.role, 'receipt.confirm_walk_in')) throw appError('FORBIDDEN', 'capability.required', 'capability required');
}

/** Goods that arrived with no order (receiving/walkIn.ts). The door reads and writes no ₪. */
export const walkInRouter = router({
  suppliers: receiverProcedure.query(({ ctx }) => walkInSuppliers(ctx.db, ctx.session.restaurantId)),

  start: receiverProcedure
    .input(z.object({ supplierId: id, otherDelivery: z.boolean().optional(), clientMutationId: id }))
    .mutation(({ ctx, input }) => {
      const { clientMutationId, ...request } = input;
      return withIdempotency({ db: ctx.db, session: ctx.session }, { key: clientMutationId, procedure: 'walkIn.start', input: request }, () =>
        startWalkIn(ctx.db, ctx.session, request),
      );
    }),

  /**
   * The supplier is not in the list: the invoice's photo alone goes to the incoming invoices, for the
   * owner or management. The person at the door learns nothing of it but that it was sent.
   */
  photo: can('scan.upload', receiverProcedure)
    .input(z.object({ storagePath: z.string().min(1).max(512), sha256: z.string().regex(SHA256), clientMutationId: id }))
    .mutation(async ({ ctx, input }) => {
      const { restaurantId, userId } = ctx.session;
      const { clientMutationId, ...request } = input;
      await requireOption(ctx.db, restaurantId, 'looseUpload');
      return withIdempotency({ db: ctx.db, session: ctx.session }, { key: clientMutationId, procedure: 'walkIn.photo', input: request }, async () => {
        const { job } = await registerLooseInvoice(ctx.db, { restaurantId, userId, ...request, supplierId: null });
        if (job) ctx.afterCommit(() => enqueueIngestJobs([job]));
        return { ok: true as const };
      });
    }),

  discard: receiverProcedure.input(z.object({ receiptId: id })).mutation(({ ctx, input }) => discardWalkIn(ctx.db, ctx.session, input.receiptId)),

  items: receiverProcedure.input(z.object({ receiptId: id })).query(({ ctx, input }) => walkInItems(ctx.db, ctx.session.restaurantId, input.receiptId)),

  addLine: receiverProcedure
    .input(
      z.object({
        receiptId: id,
        name: z.string().trim().min(1).max(400),
        unit: z.string().trim().min(1).max(32),
        productId: id.nullish(),
        supplierSku: z.string().trim().max(64).nullish(),
      }),
    )
    .mutation(({ ctx, input }) => addWalkInLine(ctx.db, ctx.session, input)),

  removeLine: receiverProcedure.input(z.object({ receiptId: id, grLineId: id })).mutation(({ ctx, input }) => removeWalkInLine(ctx.db, ctx.session, input)),

  /** What was counted, with the expected prices and what the viewer may answer. */
  review: managerProcedure
    .input(z.object({ poId: id }))
    .query(({ ctx, input }) => walkInReview(ctx.db, ctx.session, { poId: input.poId })),

  /** The same, for an invoice that arrived with no order; null when no such delivery waits. */
  forInvoice: managerProcedure.input(z.object({ invoiceId: id })).query(({ ctx, input }) => walkInForInvoice(ctx.db, ctx.session, input.invoiceId)),

  waiting: managerProcedure.query(({ ctx }) => walkInsWaiting(ctx.db, ctx.session)),

  confirm: managerProcedure.input(Answer).mutation(async ({ ctx, input }) => {
    assertMayAnswer(ctx.session);
    const { clientMutationId, ...request } = input;
    const out = await withIdempotency({ db: ctx.db, session: ctx.session }, { key: clientMutationId, procedure: 'walkIn.confirm', input: request }, () =>
      confirmWalkIn(ctx.db, ctx.session, request),
    );
    // One re-match per answer: the queue's key is (order, its last change, invoice).
    queueRematchOnPoSent(ctx, ctx.session.restaurantId, out.poId);
    return { ok: true as const, poId: out.poId };
  }),

  reject: managerProcedure.input(Answer).mutation(async ({ ctx, input }) => {
    assertMayAnswer(ctx.session);
    const { clientMutationId, ...request } = input;
    const out = await withIdempotency({ db: ctx.db, session: ctx.session }, { key: clientMutationId, procedure: 'walkIn.reject', input: request }, () =>
      rejectWalkIn(ctx.db, ctx.session, request),
    );
    return { ok: true as const, poId: out.poId };
  }),

  undo: managerProcedure.input(z.object({ receiptId: id })).mutation(async ({ ctx, input }) => {
    assertMayAnswer(ctx.session);
    const out = await undoWalkIn(ctx.db, ctx.session, input.receiptId);
    if (out.rematch.length > 0) {
      ctx.afterCommit((db) =>
        requeueInvoicesForRematch(db, ctx.session.restaurantId, out.rematch, { dedupeKey: (i) => `rematch:walk-in-undo:${input.receiptId}:${Date.now()}:${i}` }),
      );
    }
    return { ok: true as const, poId: out.poId };
  }),
});
