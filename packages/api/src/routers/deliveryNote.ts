import { z } from 'zod';
import { matchLinkedInvoice } from '../ingest/invoiceSupplier';
import { deliveryNoteIsInvoice, typeDeliveryNote } from '../receiving/deliveryNote';
import { can, receiverProcedure, router } from '../trpc';

/** The delivery note's number on a receipt, and the paper it came on (receiving/deliveryNote.ts). No ₪. */
export const deliveryNoteRouter = router({
  /** Typed by a person; an empty number takes it off. */
  set: receiverProcedure
    .input(z.object({ receiptId: z.string().uuid(), number: z.string().max(64).nullable() }))
    .mutation(({ ctx, input }) => typeDeliveryNote(ctx.db, ctx.session, input)),

  /** The paper is a regular invoice after all: it goes back to the normal route and into the sums. */
  isInvoice: can('invoice.correct')
    .input(z.object({ invoiceId: z.string().uuid() }))
    .mutation(async ({ ctx, input }) => {
      const { restaurantId, userId } = ctx.session;
      const out = await deliveryNoteIsInvoice(ctx.db, restaurantId, { invoiceId: input.invoiceId, actorId: userId });
      if (out.matching) ctx.afterCommit((db) => matchLinkedInvoice(db, restaurantId, input.invoiceId));
      return out;
    }),
});
