import { z } from 'zod';
import { assertFeatureOn, isFeatureOn } from '../lib/featureGate';
import { recipientsForRestaurant } from '../notifications/recipients';
import { loadMonthlyReport, monthlyReportEmail, monthlyReportWhatsApp, previousMonthKey } from '../reports/monthly';
import { renderMonthlyReportPdf } from '../reports/pdf';
import { LEAK_CLOSE_DAY, computeLeakPartition, computeLeakReportWithPartition } from '@restomatch/charts';
import { financeProcedure, router } from '../trpc';

/**
 * Monthly "one number" report (flag `monthlyReport`): preview this month's (or
 * any past month's) report in the dashboard — the data, with a closed month's own numbers and the corrections
 * since; the email and the WhatsApp text, as they went out once they did — and download the PDF. Finance roles: owner,
 * manager and the bookkeeper, who reads every month report read-only (owner
 * decision I3, 7.11; W3-08). Receiver and chef never (it lists supplier spend).
 * No report data is written here, with one caveat: computeMonthlyReport runs syncClaims (recovery flag on), the same
 * claim sync recovery.summary/list already trigger for these roles.
 */
const reportProcedure = financeProcedure.use(async ({ ctx, next }) => {
  await assertFeatureOn(ctx.db, ctx.session.restaurantId, 'monthlyReport');
  return next();
});

/** In-app preview of the monthly email (flag `monthlyDigestPreview`) — independent of `monthlyReport`. */
const digestProcedure = financeProcedure.use(async ({ ctx, next }) => {
  await assertFeatureOn(ctx.db, ctx.session.restaurantId, 'monthlyDigestPreview');
  return next();
});

/** 'YYYY-MM' of the month containing `now`, in Israel time. */
function currentMonthKey(now: Date): string {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jerusalem', year: 'numeric', month: '2-digit' }).formatToParts(now);
  return `${parts.find((p) => p.type === 'year')!.value}-${parts.find((p) => p.type === 'month')!.value}`;
}

/** The closing day of the month after `month`: the email goes out that morning, on the closed number. */
function sendDateFor(month: string): string {
  const [y, m] = month.split('-').map(Number) as [number, number];
  const day = String(LEAK_CLOSE_DAY).padStart(2, '0');
  return m === 12 ? `${y + 1}-01-${day}` : `${y}-${String(m + 1).padStart(2, '0')}-${day}`;
}

const monthInput = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/);
const localeInput = z.enum(['he', 'en']).default('he');

export const monthlyReportRouter = router({
  preview: reportProcedure
    .input(z.object({ month: monthInput.optional(), locale: localeInput }).optional())
    .query(async ({ ctx, input }) => {
      const month = input?.month ?? previousMonthKey(new Date());
      const locale = input?.locale ?? 'he';
      const { data, close, sent } = await loadMonthlyReport(ctx.db, ctx.session.restaurantId, month);
      // What went out stays as it went out, also when the month closed on another number.
      const message = sent?.data ?? data;
      return {
        data,
        close,
        sent: sent && { generatedAt: sent.generatedAt, sentAt: sent.sentAt, leakAgorot: sent.data.leakAgorot },
        email: monthlyReportEmail(message, { locale }),
        whatsapp: monthlyReportWhatsApp(message, { locale }),
      };
    }),

  pdf: reportProcedure
    .input(z.object({ month: monthInput, locale: localeInput }))
    .query(async ({ ctx, input }) => {
      const { data } = await loadMonthlyReport(ctx.db, ctx.session.restaurantId, input.month);
      const bytes = await renderMonthlyReportPdf(data, { locale: input.locale });
      return {
        filename: `restomatch-report-${input.month}-${input.locale}.pdf`,
        base64: Buffer.from(bytes).toString('base64'),
      };
    }),

  /**
   * "לפי ספק וסוג" of "דוח החודש" (W3-08): the month's breakdown (a closed month's: as it closed) by
   * supplier and by discrepancy type, the same computeLeakReport behind
   * owner.leakReport, behind this router's finance gate so the bookkeeper can
   * read it (I3). Caller-scoped: no id input, the session's restaurant only.
   */
  breakdown: reportProcedure.input(z.object({ month: monthInput })).query(async ({ ctx, input }) => {
    // DS3-08: `partition` = where every agora of this month's leak stands (one state each, the ledger's own).
    const { report: r, partition: ledger } = await computeLeakReportWithPartition(ctx.db, ctx.session.restaurantId, input.month);
    const pathOf = (p: typeof ledger) => ({ states: p.states, heroAgorot: p.heroAgorot, driftAgorot: p.driftAgorot });
    // A closed month: `path` is where the money stood at the closing, `pathToday` where the same invoices' money stands now.
    const today = r.hero.closedAt
      ? await computeLeakPartition(ctx.db, ctx.session.restaurantId, { period: 'this_month', now: new Date(`${input.month}-15T12:00:00Z`) })
      : null;
    return {
      month: r.month,
      hero: r.hero,
      byType: r.byType,
      bySupplier: r.bySupplier,
      capAdjustmentIls: r.capAdjustmentIls,
      path: pathOf(ledger),
      pathToday: today && pathOf(today),
    };
  }),

  /**
   * The monthly email as the owner would receive it — this month so far by
   * default — for an in-app preview. Same numbers as the report and the hero
   * (loadMonthlyReport). Pure read: nothing is queued or sent from here; the
   * real send stays the outbox path behind `monthlyReport`.
   */
  digest: digestProcedure
    .input(z.object({ month: monthInput.optional(), locale: localeInput }).optional())
    .query(async ({ ctx, input }) => {
      const month = input?.month ?? currentMonthKey(new Date());
      const locale = input?.locale ?? 'he';
      const [{ data, sent }, recipients, fullReport] = await Promise.all([
        loadMonthlyReport(ctx.db, ctx.session.restaurantId, month),
        recipientsForRestaurant(ctx.db, ctx.session.restaurantId, ['owner']),
        isFeatureOn(ctx.db, ctx.session.restaurantId, 'monthlyReport'),
      ]);
      return {
        data,
        sent: sent && { generatedAt: sent.generatedAt, sentAt: sent.sentAt },
        subject: monthlyReportEmail(sent?.data ?? data, { locale }).subject,
        to: recipients.map((r) => r.email),
        sendOn: sendDateFor(month),
        fullReport,
      };
    }),
});
