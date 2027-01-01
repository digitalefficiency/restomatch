import { invoices, sql, type Database } from '@restomatch/db';
import { openFlagSql } from '../documents/questions';

/**
 * A read still pending after this long is stuck: a scan's signed URL lives 30 minutes, so the
 * sweep (apps/worker ocrSweep.ts) no longer retries it. One threshold for both.
 */
export const OCR_STUCK_MAX_AGE_MS = 25 * 60_000;

/** What waits for a person in intake. Counts and ages only: never an amount. */
export interface IntakeAttention {
  /** Documents in review and open page questions: the inbox's own number. */
  needsReview: { count: number; oldestAt: Date | null };
  /** Reads still pending past OCR_STUCK_MAX_AGE_MS since they were registered (or taken again). */
  ocrStuck: { count: number };
  /** Read invoices with no supplier that are not settled. A failed read and a continuation page ask something else. */
  supplierUnknown: { count: number };
}

/** AU-02 (A10b) · read-only, one restaurant. It sends nothing: its readers do (AU-04's evening digest, Ask). */
export async function intakeAttention(db: Database, restaurantId: string, now: Date): Promise<IntakeAttention> {
  const stuckBefore = new Date(now.getTime() - OCR_STUCK_MAX_AGE_MS).toISOString();
  const [r] = (await db.execute(sql`
    select
      (select count(*)::int from ingest_documents d
        where d.restaurant_id = ${restaurantId}::uuid and d.status = 'needs_review') as docs,
      (select count(distinct d.invoice_id)::int from ingest_documents d
        where d.restaurant_id = ${restaurantId}::uuid and ${openFlagSql('d')}) as pages,
      (select min(d.created_at) from ingest_documents d
        where d.restaurant_id = ${restaurantId}::uuid and (d.status = 'needs_review' or ${openFlagSql('d')})) as oldest,
      (select count(*)::int from ${invoices} i
        where i.restaurant_id = ${restaurantId}::uuid and i.status = 'ocr_pending'
          and greatest(i.created_at, coalesce((select max(a.at) from audit_log a
                where a.restaurant_id = i.restaurant_id and a.entity_id = i.id
                  and a.action = 'receiving.invoice_retaken'), i.created_at)) < ${stuckBefore}::timestamptz) as stuck,
      (select count(*)::int from ${invoices} i
        where i.restaurant_id = ${restaurantId}::uuid and i.supplier_id is null
          and i.status not in ('ocr_pending', 'approved', 'paid')
          and coalesce(i.ocr_payload -> 'raw' ->> 'ocrFailed', '') <> 'true'
          and not coalesce((i.ocr_payload -> 'raw') ? 'pageOf', false)) as no_supplier
  `)) as unknown as Array<{ docs: number; pages: number; oldest: string | Date | null; stuck: number; no_supplier: number }>;
  return {
    needsReview: { count: r!.docs + r!.pages, oldestAt: r!.oldest ? new Date(r!.oldest) : null },
    ocrStuck: { count: r!.stuck },
    supplierUnknown: { count: r!.no_supplier },
  };
}

/** Whole hours since the oldest document in review arrived (0 when nothing waits). */
export function intakeOldestHours(a: IntakeAttention, now: Date): number {
  return a.needsReview.oldestAt ? Math.max(0, Math.floor((now.getTime() - a.needsReview.oldestAt.getTime()) / 3_600_000)) : 0;
}
