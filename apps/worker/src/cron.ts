/**
 * BullMQ Repeatable jobs — registered once at worker startup.
 *
 * Cron expressions are evaluated in `Asia/Jerusalem` (IL timezone).
 *
 * Schedule:
 *   • daily-expectations — every day at 06:00 IL: compute today's PO list
 *   • baselines          — every day at 02:00 IL: recompute price baselines
 *   • sync-platforms     — NOT scheduled. The consumer exists (handlers.ts);
 *                          a schedule is added only when a tenant has live
 *                          MarketMan/Zester credentials (Phase-6, human)
 *   • outbox-dispatch    — every 60 seconds: pick up queued notifications
 *                          and dispatch via real provider clients
 *   • price-alerts       — every day at 07:00 IL: sustained price increases
 *                          (wave-1 `priceAlerts`; no-op for tenants with the flag off)
 *   • recovery-reminders — every day at 08:30 IL: chase overdue credit
 *                          requests (flag `recovery`, wave 1)
 *   • monthly-report     — 10th of the month at 07:45 IL, after the closing: last month's
 *                          "one number" report (flag `monthlyReport`, wave 1)
 *   • missing-docs       — 8th of the month at 08:00 IL: what is missing for
 *                          last month (option `missingDocsReport`, AU-18)
 *   • weekly-digest      — Sunday at 08:00 IL: the bookkeeper's week (option
 *                          `weeklyDigest`, AU-12)
 *   • allocation-deadline — every day at 08:15 IL: invoices whose allocation
 *                          number is due (option `allocationCountdown`, AU-12)
 *   • leak-month-close   — every day at 04:15 IL: closes a month's leak on the 10th of
 *                          the next one, then records what changed since
 *   • ocr-sweep          — every 5 minutes: re-enqueue invoices stuck in
 *                          ocr_pending (once each)
 */
import { makeQueue } from './queue';
import type { AllocationDeadlineJob } from './jobs/allocationDeadline';
import type { BaselinesJob } from './jobs/baselines';
import type { DailyExpectationsJob } from './jobs/dailyExpectations';
import type { EndOfDayReportJob } from './jobs/endOfDayReport';
import type { LeakMonthCloseJob } from './jobs/leakMonthClose';
import type { MonthlyReportJob } from './jobs/monthlyReport';
import type { RecoveryRemindersJob } from './jobs/recoveryReminders';
import type { MissingDocsJob } from './jobs/missingDocs';
import type { HealthDigestJob } from './jobs/healthDigest';
import type { OcrSweepJob } from './jobs/ocrSweep';
import type { OrderRemindersJob } from './jobs/orderReminders';
import type { OutboxDispatchJob } from './jobs/outboxDispatch';
import type { PriceAlertsJob } from './jobs/priceAlerts';
import type { RetentionJob } from './jobs/retention';
import type { SupplierDelaysJob } from './jobs/supplierDelays';
import type { WeeklyDigestJob } from './jobs/weeklyDigest';

const dailyExpectationsQueue = makeQueue<DailyExpectationsJob>('daily-expectations');
const baselinesQueue = makeQueue<BaselinesJob>('baselines');
const outboxQueue = makeQueue<OutboxDispatchJob>('outbox-dispatch');
const orderRemindersQueue = makeQueue<OrderRemindersJob>('order-reminders');
const supplierDelaysQueue = makeQueue<SupplierDelaysJob>('supplier-delays');
const endOfDayReportQueue = makeQueue<EndOfDayReportJob>('end-of-day-report');
const retentionQueue = makeQueue<RetentionJob>('retention');
const priceAlertsQueue = makeQueue<PriceAlertsJob>('price-alerts');
const recoveryRemindersQueue = makeQueue<RecoveryRemindersJob>('recovery-reminders');
const monthlyReportQueue = makeQueue<MonthlyReportJob>('monthly-report');
const missingDocsQueue = makeQueue<MissingDocsJob>('missing-docs');
const weeklyDigestQueue = makeQueue<WeeklyDigestJob>('weekly-digest');
const allocationDeadlineQueue = makeQueue<AllocationDeadlineJob>('allocation-deadline');
const leakMonthCloseQueue = makeQueue<LeakMonthCloseJob>('leak-month-close');
const healthDigestQueue = makeQueue<HealthDigestJob>('health-digest');
const ocrSweepQueue = makeQueue<OcrSweepJob>('ocr-sweep');

const TZ = 'Asia/Jerusalem';

/** Retention is opt-in: only schedule it when explicitly enabled (E.8). */
const RETENTION_CRON_ENABLED = process.env.RETENTION_CRON_ENABLED === '1';

export async function registerCronSchedules(): Promise<void> {
  // Daily expectations — every day 06:00 IL
  await dailyExpectationsQueue.upsertJobScheduler(
    'daily-expectations-06',
    { pattern: '0 6 * * *', tz: TZ },
    { name: 'daily-expectations', data: {} },
  );

  // Baselines — every day 02:00 IL
  await baselinesQueue.upsertJobScheduler(
    'baselines-02',
    { pattern: '0 2 * * *', tz: TZ },
    { name: 'baselines', data: {} },
  );

  // Outbox dispatch — every 60 seconds
  await outboxQueue.upsertJobScheduler(
    'outbox-dispatch-60s',
    { every: 60_000 },
    { name: 'outbox-dispatch', data: {} },
  );

  // Order reminders — every day 09:00 IL: alert on order-days with no PO placed
  await orderRemindersQueue.upsertJobScheduler(
    'order-reminders-09',
    { pattern: '0 9 * * *', tz: TZ },
    { name: 'order-reminders', data: {} },
  );

  // Supplier delays — every day 10:00 IL: alert on placed POs past delivery
  await supplierDelaysQueue.upsertJobScheduler(
    'supplier-delays-10',
    { pattern: '0 10 * * *', tz: TZ },
    { name: 'supplier-delays', data: {} },
  );

  // End-of-day report — every day 19:00 IL: open-credits digest to managers
  await endOfDayReportQueue.upsertJobScheduler(
    'end-of-day-report-19',
    { pattern: '0 19 * * *', tz: TZ },
    { name: 'end-of-day-report', data: {} },
  );

  // Price-trend alerts — every day 07:00 IL (after the 02:00 baselines run)
  await priceAlertsQueue.upsertJobScheduler(
    'price-alerts-07',
    { pattern: '0 7 * * *', tz: TZ },
    { name: 'price-alerts', data: {} },
  );

  // Wave 1 (S12). Both jobs are no-ops for restaurants without their flag.
  // Recovery reminders — every day 08:30 IL: chase overdue credit requests
  await recoveryRemindersQueue.upsertJobScheduler(
    'recovery-reminders-0830',
    { pattern: '30 8 * * *', tz: TZ },
    { name: 'recovery-reminders', data: {} },
  );

  // Monthly report — 10th of the month 07:45 IL, after the month closed at 04:15. The id stays: the
  // live SERVERLESS_CRON_SKIP names it, and a new id would start sending.
  await monthlyReportQueue.upsertJobScheduler(
    'monthly-report-1st-0745',
    { pattern: '45 7 10 * *', tz: TZ },
    { name: 'monthly-report', data: {} },
  );

  // What is missing for last month — 8th of the month at 08:00 IL (AU-18)
  await missingDocsQueue.upsertJobScheduler(
    'missing-docs-8th-0800',
    { pattern: '0 8 8 * *', tz: TZ },
    { name: 'missing-docs', data: {} },
  );

  // Month closing — every day 04:15 IL (see jobs/leakMonthClose.ts; a day with nothing to do writes nothing)
  await leakMonthCloseQueue.upsertJobScheduler(
    'leak-month-close-0415',
    { pattern: '15 4 * * *', tz: TZ },
    { name: 'leak-month-close', data: {} },
  );

  // Wave 1 monitoring: daily ops digest (queue depths, failed jobs, stale OCR,
  // outbox failures) → outbox email. Additive; no other schedule changed.
  await healthDigestQueue.upsertJobScheduler(
    'health-digest-0645',
    { pattern: '45 6 * * *', tz: TZ },
    { name: 'health-digest', data: {} },
  );

  // Wave 1: re-enqueue invoices stuck in ocr_pending (once each; see ocrSweep.ts).
  await ocrSweepQueue.upsertJobScheduler(
    'ocr-sweep-5m',
    { every: 5 * 60_000 },
    { name: 'ocr-sweep', data: {} },
  );

  // The bookkeeper's week — Sunday 08:00 IL (AU-12). The 19:00 run then sends the normal evening message.
  await weeklyDigestQueue.upsertJobScheduler(
    'weekly-digest-sun-0800',
    { pattern: '0 8 * * 0', tz: TZ },
    { name: 'weekly-digest', data: {} },
  );

  // Allocation-number countdown — every day 08:15 IL (AU-12, A13). Off per restaurant by default.
  await allocationDeadlineQueue.upsertJobScheduler(
    'allocation-deadline-0815',
    { pattern: '15 8 * * *', tz: TZ },
    { name: 'allocation-deadline', data: {} },
  );

  // Retention purge — every day 03:30 IL. Opt-in via RETENTION_CRON_ENABLED; even
  // when scheduled it dry-runs unless RETENTION_PURGE_ENABLED=1 (see retention.ts).
  if (RETENTION_CRON_ENABLED) {
    await retentionQueue.upsertJobScheduler(
      'retention-0330',
      { pattern: '30 3 * * *', tz: TZ },
      { name: 'retention', data: {} },
    );
  }

  console.log(
    '[cron] registered: daily-expectations(06:00), baselines(02:00), outbox-dispatch(60s), ' +
      'order-reminders(09:00), supplier-delays(10:00), end-of-day-report(19:00), price-alerts(07:00), ' +
      'recovery-reminders(08:30), monthly-report(10th 07:45), missing-docs(8th 08:00), leak-month-close(04:15), health-digest(06:45), ocr-sweep(5m), ' +
      'weekly-digest(Sun 08:00), allocation-deadline(08:15)' +
      (RETENTION_CRON_ENABLED ? ', retention(03:30)' : ''),
  );
}

export async function unregisterCronSchedules(): Promise<void> {
  await dailyExpectationsQueue.removeJobScheduler('daily-expectations-06');
  await baselinesQueue.removeJobScheduler('baselines-02');
  await outboxQueue.removeJobScheduler('outbox-dispatch-60s');
  await orderRemindersQueue.removeJobScheduler('order-reminders-09');
  await supplierDelaysQueue.removeJobScheduler('supplier-delays-10');
  await endOfDayReportQueue.removeJobScheduler('end-of-day-report-19');
  await healthDigestQueue.removeJobScheduler('health-digest-0645');
  await ocrSweepQueue.removeJobScheduler('ocr-sweep-5m');
  await retentionQueue.removeJobScheduler('retention-0330');
  await priceAlertsQueue.removeJobScheduler('price-alerts-07');
  await recoveryRemindersQueue.removeJobScheduler('recovery-reminders-0830');
  await monthlyReportQueue.removeJobScheduler('monthly-report-1st-0745');
  await missingDocsQueue.removeJobScheduler('missing-docs-8th-0800');
  await weeklyDigestQueue.removeJobScheduler('weekly-digest-sun-0800');
  await allocationDeadlineQueue.removeJobScheduler('allocation-deadline-0815');
  await leakMonthCloseQueue.removeJobScheduler('leak-month-close-0415');
}
