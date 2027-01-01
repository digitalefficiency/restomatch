import { TRPCError } from '@trpc/server';
import { z } from 'zod';
import { eq, restaurants, type Database, type UserRole } from '@restomatch/db';
import { recordAudit } from '../audit';
import { providerConfigured } from '../notifications/delivery';
import { appBaseUrl } from '../notifications/notify';
import {
  MISSING_DOCS_ID,
  missingDocsReport,
  missingDocsSupplierDraft,
  monthInRange,
  previousMonth,
  type MissingDocsDraft,
  type MissingDocsReport,
} from '../missingDocs/report';
import { queueMissingDocs } from '../missingDocs/send';
import { bookkeeperProcedure, financeProcedure, router } from '../trpc';

/**
 * AU-18 · what is missing for last month. Reads and supplier drafts: owner, manager, bookkeeper.
 * The report by e-mail: owner and bookkeeper, to themselves only. Receiving and the kitchen are
 * refused (purchase ₪). Nothing here sends anything to a supplier.
 */

const MAY_SEND: ReadonlyArray<UserRole> = ['owner', 'bookkeeper'];
const Month = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/);

async function monthOf(db: Database, restaurantId: string, month: string | undefined, now: Date): Promise<string> {
  const [r] = await db.select({ tz: restaurants.timezone }).from(restaurants).where(eq(restaurants.id, restaurantId)).limit(1);
  const tz = r?.tz ?? 'Asia/Jerusalem';
  if (!month) return previousMonth(now, tz);
  if (!monthInRange(month, tz, now)) throw new TRPCError({ code: 'BAD_REQUEST', message: 'month out of range' });
  return month;
}

export interface SendMissingDocsResult {
  queued: boolean;
  /** When it goes out, if later than now (night, Shabbat). */
  scheduledAt: Date | null;
  /** Why nothing was queued. */
  reason?: 'already_sent' | 'empty' | 'no_address' | 'not_connected';
}

export const missingDocsRouter = router({
  /** The month's list. Default: the month before this one. */
  report: financeProcedure
    .input(z.object({ month: Month.optional() }))
    .query(async ({ ctx, input }): Promise<MissingDocsReport & { canSend: boolean }> => {
      const rid = ctx.session.restaurantId;
      const now = new Date();
      const report = await missingDocsReport(ctx.db, rid, await monthOf(ctx.db, rid, input.month, now), now);
      return { ...report, canSend: MAY_SEND.includes(ctx.session.role) };
    }),

  /** "שלחו לי את הדוח": one e-mail to the caller, at most one a month (the message's own key). */
  sendNow: bookkeeperProcedure
    .input(z.object({ month: Month }))
    .mutation(async ({ ctx, input }): Promise<SendMissingDocsResult> => {
      const { restaurantId: rid, userId } = ctx.session;
      const now = new Date();
      const report = await missingDocsReport(ctx.db, rid, await monthOf(ctx.db, rid, input.month, now), now);
      if (report.openItems === 0) return { queued: false, scheduledAt: null, reason: 'empty' };
      // A queued row would be parked and still use up the person's one message for this month.
      if (!providerConfigured('email')) return { queued: false, scheduledAt: null, reason: 'not_connected' };
      const res = await queueMissingDocs(ctx.db, { restaurantId: rid, report, audience: { userIds: [userId] }, baseUrl: appBaseUrl(), now });
      if (res.failed > 0) throw new TRPCError({ code: 'INTERNAL_SERVER_ERROR', message: 'the report was not queued' });
      if (res.enqueued === 0) return { queued: false, scheduledAt: null, reason: res.deduped > 0 ? 'already_sent' : 'no_address' };
      await recordAudit(ctx.db, {
        restaurantId: rid,
        userId,
        action: 'missingDocs.sent',
        entityType: 'restaurant',
        entityId: rid,
        after: { month: report.month, openItems: report.openItems, automationId: MISSING_DOCS_ID },
      });
      return { queued: true, scheduledAt: res.rows[0]?.scheduledAt ?? null };
    }),

  /** The text for one supplier, to copy or to open in one's own mail or WhatsApp. Records who opened it. */
  requestDraft: financeProcedure
    .input(z.object({ supplierId: z.string().uuid(), month: Month }))
    .mutation(async ({ ctx, input }): Promise<MissingDocsDraft> => {
      const { restaurantId: rid, userId } = ctx.session;
      const now = new Date();
      const month = await monthOf(ctx.db, rid, input.month, now);
      const draft = await missingDocsSupplierDraft(ctx.db, rid, input.supplierId, month, now);
      if (!draft) throw new TRPCError({ code: 'NOT_FOUND', message: 'supplier not found' });
      if (draft.text) {
        await recordAudit(ctx.db, {
          restaurantId: rid,
          userId,
          action: 'missingDocs.request_opened',
          entityType: 'supplier',
          entityId: input.supplierId,
          after: { month, automationId: MISSING_DOCS_ID },
        });
      }
      return draft;
    }),
});
