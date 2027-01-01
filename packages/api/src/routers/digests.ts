import { TRPCError } from '@trpc/server';
import { eq, restaurants } from '@restomatch/db';
import { z } from 'zod';
import {
  dueWaiting,
  eveningBrief,
  eveningFacts,
  eveningInputFor,
  waitingGaps,
  waitingSections,
  weeklyData,
  weeklyDigest,
  weeklyEvening,
  weekStartOf,
  type BriefMessage,
} from '../briefs';
import { automationOption } from '../automations/options';
import { startOfDayInTz } from '../lib/time';
import { appBaseUrl } from '../notifications/notify';
import { financeProcedure, router } from '../trpc';

const TZ = 'Asia/Jerusalem';
const PREVIEW_ROLES = ['owner', 'manager', 'bookkeeper'] as const;

/** What the page shows. `message` null = a quiet day: nothing would be sent. */
export interface DigestPreview {
  kind: 'evening' | 'weekly';
  role: (typeof PREVIEW_ROLES)[number];
  /** The owner's switch for this message. */
  enabled: boolean;
  message: Pick<BriefMessage, 'subject' | 'text' | 'html'> | null;
}

/**
 * AU-12 · "כך ייראו ההודעות שלכם": the next evening message and the bookkeeper's week, built from
 * live data by the same builders the jobs use. It sends nothing and writes nothing.
 */
export const digestsRouter = router({
  /** The owner may look as any finance role; the manager and the bookkeeper only as themselves. */
  preview: financeProcedure
    .input(
      z.object({
        kind: z.enum(['evening', 'weekly']),
        asRole: z.enum(PREVIEW_ROLES).optional(),
        locale: z.enum(['he', 'en']).default('he'),
      }),
    )
    .query(async ({ ctx, input }): Promise<DigestPreview> => {
      const own = ctx.session.role as (typeof PREVIEW_ROLES)[number];
      const role = input.asRole ?? own;
      if (role !== own && own !== 'owner') {
        throw new TRPCError({ code: 'FORBIDDEN', message: 'Only the owner previews another role' });
      }
      // The week is the bookkeeper's message: nobody else receives one.
      if (input.kind === 'weekly' && role !== 'bookkeeper') {
        throw new TRPCError({ code: 'FORBIDDEN', message: 'The weekly summary goes to the bookkeeper' });
      }
      const rid = ctx.session.restaurantId;
      const now = new Date();
      const [r] = await ctx.db.select({ settings: restaurants.settings }).from(restaurants).where(eq(restaurants.id, rid)).limit(1);
      const settings = r?.settings;
      const start = startOfDayInTz(now, TZ);
      const day = { start, end: startOfDayInTz(new Date(start.getTime() + 36 * 3_600_000), TZ) };
      const ilDate = new Intl.DateTimeFormat('en-CA', { timeZone: TZ }).format(now);
      const ctxOf = { restaurantId: rid, baseUrl: appBaseUrl(), locale: input.locale };

      const eveningOn = automationOption(settings, 'eveningDigest');
      const facts = eveningOn ? await eveningFacts(ctx.db, { session: ctx.session, settings, now, day }) : null;
      const sections = automationOption(settings, 'slaNudge')
        ? waitingSections(ctxOf, role, dueWaiting(await waitingGaps(ctx.db, rid, now)))
        : [];
      const evening = { ...(facts ? eveningInputFor(facts, role) : { role }), ...ctxOf, ilDate, sections };

      let message: BriefMessage | null;
      if (input.kind === 'evening') {
        message = eveningBrief(evening);
      } else {
        const data = await weeklyData(ctx.db, { session: ctx.session, settings, now, weekStart: weekStartOf(ilDate) });
        message = weeklyDigest(data, { ...ctxOf, evening: weeklyEvening(evening) });
      }
      return {
        kind: input.kind,
        role,
        enabled: automationOption(settings, input.kind === 'weekly' ? 'weeklyDigest' : 'eveningDigest'),
        message: message && { subject: message.subject, text: message.text, html: message.html },
      };
    }),
});
