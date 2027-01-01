import { and, auditLog, eq, sql, type Database } from '@restomatch/db';
import { recordAudit } from '../audit';
import { notify, type Audience, type NotifyResult } from '../notifications/notify';
import { missingDocsEmail } from './email';
import { MISSING_DOCS_ID, type MissingDocsReport } from './report';

/** One message per person per month: the button and the job on the 8th share this key. */
export const missingDocsEvent = (month: string) => `au:${MISSING_DOCS_ID}:${month}`;

/** Queue the month's report to people of this restaurant. Never to a supplier: the audience is members. */
export async function queueMissingDocs(
  db: Database,
  args: { restaurantId: string; report: MissingDocsReport; audience: Audience; baseUrl: string; now?: Date },
): Promise<NotifyResult> {
  return notify(db, {
    restaurantId: args.restaurantId,
    event: missingDocsEvent(args.report.month),
    audience: args.audience,
    template: `brief:${MISSING_DOCS_ID}`,
    entity: { type: 'restaurant', id: args.restaurantId },
    channels: ['email'],
    now: args.now,
    payload: { automationId: MISSING_DOCS_ID, month: args.report.month },
    render: ({ locale }) => {
      const m = missingDocsEmail(args.report, { restaurantId: args.restaurantId, baseUrl: args.baseUrl, locale });
      return m && { subject: m.subject, body: m.text, html: m.html };
    },
  });
}

/** What the job on the 8th did for one restaurant: sent the list, or ran and found nothing missing (one row a month). */
export async function recordMissingDocsRun(
  db: Database,
  restaurantId: string,
  run: { month: string; openItems: number; people: number },
): Promise<void> {
  const clean = run.openItems === 0;
  const action = clean ? 'missingDocs.clean' : 'missingDocs.sent';
  if (clean) {
    const [prior] = await db
      .select({ id: auditLog.id })
      .from(auditLog)
      .where(and(eq(auditLog.restaurantId, restaurantId), eq(auditLog.action, action), sql`${auditLog.after}->>'month' = ${run.month}`))
      .limit(1);
    if (prior) return;
  }
  await recordAudit(db, {
    restaurantId,
    action,
    entityType: 'restaurant',
    entityId: restaurantId,
    after: { ...run, automationId: MISSING_DOCS_ID },
  });
}
