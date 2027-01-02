import { TRPCError } from '@trpc/server';
import { z } from 'zod';
import { eq, restaurants, sql, type Database, type UserRole } from '@restomatch/db';
import { recordAudit } from '../audit';
import { appError } from '../errors';
import { markPaidEnabled, payRunOptionOn } from '../payRun/markPaid';
import { acknowledgedFlagsSchema } from '../payRun/procedures';
import { TRANSFERS_MAX } from '../payRun/bank/details';
import { buildBankFile, listTransfers, markBankFilePaid, masavCodesOf, masavFor, setBankFileAside } from '../payRun/bank/transfers';
import { filesWaiting } from '../payRun/bank/waiting';
import { financeProcedure, ownerProcedure, router } from '../trpc';

/**
 * From the payments to the bank (payRun/bank/transfers.ts): the list per supplier, which is part of
 * the pay run, and for a restaurant with the option `masavFile` one Masav file of it. A person uploads
 * the file and signs at the bank; nothing here moves money.
 */
const ID = z.string().uuid().toLowerCase();
/** What may come off a payment, as `supplierPayments` names it. */
const LEAVE_OUT = z.array(z.string().regex(/^(credit|gap):[0-9a-f-]{36}$/)).max(2000).default([]);
const DAY = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

const actorOf = (ctx: { db: Database; session: { restaurantId: string; userId: string; role: UserRole } }) => ({ db: ctx.db, ...ctx.session });
async function assertPayRun(db: Database, restaurantId: string): Promise<void> {
  if (!(await payRunOptionOn(db, restaurantId))) throw new TRPCError({ code: 'PRECONDITION_FAILED', message: 'payRun.disabled' });
}

export const bankTransfersRouter = router({
  list: financeProcedure.input(z.object({ invoiceIds: z.array(ID).max(TRANSFERS_MAX), leaveOut: LEAVE_OUT })).query(async ({ ctx, input }) => {
    if (!(await payRunOptionOn(ctx.db, ctx.session.restaurantId))) return { enabled: false as const };
    return { enabled: true as const, markPaidEnabled: await markPaidEnabled(ctx.db), ...(await listTransfers(actorOf(ctx), input.invoiceIds, input.leaveOut)) };
  }),

  /** For the pay run: how many files wait for their mark, and which invoices wait in them. */
  waiting: financeProcedure.query(({ ctx }) => filesWaiting(ctx.db, ctx.session.restaurantId)),

  /** The answer holds the file, once. It is not kept for a replay: pressing again makes another one. */
  buildFile: financeProcedure
    .input(
      z.object({
        items: z
          .array(z.object({ invoiceId: ID, expectedAgorot: z.number().int() }))
          .min(1)
          .max(TRANSFERS_MAX)
          .refine((l) => new Set(l.map((i) => i.invoiceId)).size === l.length, 'a file lists each invoice once'),
        payOn: DAY,
        leaveOut: LEAVE_OUT,
        again: z.boolean().default(false),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      await assertPayRun(ctx.db, ctx.session.restaurantId);
      return buildBankFile(actorOf(ctx), input);
    }),

  markPaid: financeProcedure
    .input(z.object({ fileId: ID, paidOn: DAY, acknowledgedFlags: acknowledgedFlagsSchema, clientMutationId: z.string().min(8).max(70) }))
    .mutation(async ({ ctx, input }) => {
      await assertPayRun(ctx.db, ctx.session.restaurantId);
      if (!(await markPaidEnabled(ctx.db))) throw new TRPCError({ code: 'NOT_IMPLEMENTED', message: 'payRun.markPaidOff' });
      return markBankFilePaid(actorOf(ctx), input);
    }),

  /** "לא הועלה לבנק": the file is finished, and what came off in it is free. */
  setAside: financeProcedure.input(z.object({ fileId: ID })).mutation(async ({ ctx, input }) => {
    await assertPayRun(ctx.db, ctx.session.restaurantId);
    return setBankFileAside(actorOf(ctx), input.fileId, true);
  }),
  undoSetAside: financeProcedure.input(z.object({ fileId: ID })).mutation(async ({ ctx, input }) => {
    await assertPayRun(ctx.db, ctx.session.restaurantId);
    return setBankFileAside(actorOf(ctx), input.fileId, false);
  }),

  /** `null` while the file is not offered to this restaurant: the settings then say nothing of it. */
  codes: financeProcedure.query(async ({ ctx }) => {
    const masav = await masavFor(ctx.db, ctx.session.restaurantId);
    return masav ? { codes: masav.codes, canEdit: ctx.session.role === 'owner' } : null;
  }),

  setCodes: ownerProcedure.input(z.object({ instituteCode: z.string().trim().regex(/^\d{8}$/), senderCode: z.string().trim().regex(/^\d{5}$/) })).mutation(async ({ ctx, input }) => {
    const { restaurantId, userId } = ctx.session;
    if (!(await masavFor(ctx.db, restaurantId))) throw appError('PRECONDITION_FAILED', 'OPTION_OFF', 'OPTION_OFF');
    const [before] = await ctx.db.select({ settings: restaurants.settings }).from(restaurants).where(eq(restaurants.id, restaurantId)).for('update').limit(1);
    await ctx.db.execute(sql`
      UPDATE restaurants SET settings = COALESCE(settings, '{}'::jsonb) || jsonb_build_object('masav', ${JSON.stringify(input)}::jsonb), updated_at = now()
      WHERE id = ${restaurantId}::uuid
    `);
    await recordAudit(ctx.db, { restaurantId, userId, action: 'settings.masav_codes_updated', entityType: 'restaurant', entityId: restaurantId, before: masavCodesOf(before?.settings), after: input });
    return input;
  }),
});
