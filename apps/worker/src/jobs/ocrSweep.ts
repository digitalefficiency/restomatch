/**
 * OCR retry sweep (wave 1).
 *
 * An invoice stays `ocr_pending` forever when its ocr-invoice job never ran:
 * the enqueue timed out while the queue database was unreachable (EN-7 — the
 * invoice is kept and the wizard says OCR wasn't queued) or the job was lost.
 * Every 5 minutes (cron.ts) this re-enqueues such invoices ONCE:
 *
 *   - stale = `ocr_pending`, created 10–25 minutes ago, with an http(s) scan URL.
 *     The upper bound is the scan's signed-URL lifetime (30 min, routers/scans.ts):
 *     an older URL can't be fetched any more, and re-signing needs storage
 *     credentials the worker doesn't hold — those stay for a human (the daily
 *     health digest lists invoices pending > 30 min). http(s) only, so a stub /
 *     smoke row (`smoke://…`) never turns into a paid call.
 *   - only invoices with NO ocr-invoice job on record (pending = a backlog, not a
 *     lost job; failed/done = it already ran and was metered — retrying a quota or
 *     bad-image failure would only meter and fail again). EXCEPT an original job
 *     refused by the tenant guard ("invoice … not found … refusing to process"):
 *     it read the row before the producer's transaction committed it (the commit
 *     race #72 narrows with a backoff, e.g. the S13 offline-sync path with nobody
 *     watching), never fetched the scan and never metered — so it counts as
 *     "never ran" and gets its one retry. The retry job's own refusal stays on
 *     record (no second retry).
 *   - at most one automatic retry per invoice: the job's dedupe_key
 *     `ocr-sweep-<invoiceId>` is unique, so overlapping sweeps (or two workers)
 *     can't double-enqueue — and the retry job itself counts as "on record".
 *   - the retry keeps the scan's goods receipt. A receiving scan's link to the
 *     receipt it was photographed on lives ONLY in its job (payload.grId —
 *     invoices has no receipt column), and the OCR job holds the match while
 *     that receipt is still being counted (#94). Without it the retry matched
 *     blind: discovery took a same-supplier sibling PO whose receipt was already
 *     closed, and the later submit never repaired it. So the retry carries the
 *     original job's grId (the refused job row is still on record). When there
 *     is no original job at all (the enqueue was lost), the OCR job itself holds
 *     a receipt-less photo scan while its supplier has a receipt being counted
 *     (ocrInvoice.ts, ocrAutoMatchDecision); that receipt's submit matches it.
 *
 * Only tenants on real OCR (ocrInvoice.ts ocrModeFor → 'claude': ANTHROPIC_API_KEY
 * set AND the restaurant in OCR_REAL_RESTAURANT_IDS) are swept. Anyone else's
 * retry could only be refused ('disabled') or re-stub the demo, so with nobody
 * listed the sweep does nothing.
 */
import { multiPageEnabled, REMATCH_PENDING_KEY, WINDOW_MAX_ATTEMPTS } from '@restomatch/api';
import type { Sql } from '@restomatch/queue';
import { insertJob } from '@restomatch/queue';
import { makeWorker, workerSql, type WorkerJob } from '../queue';
import { claudeOcrRestaurantIds, rowScanUrl } from './ocrInvoice';

export type OcrSweepJob = { now?: string };

export const OCR_SWEEP_STALE_AFTER_MS = 10 * 60_000;
/** Signed scan URLs live 30 min; leave a margin for the OCR fetch itself. */
export const OCR_SWEEP_MAX_AGE_MS = 25 * 60_000;
/** Max invoices re-enqueued per sweep. */
export const OCR_SWEEP_BATCH = 50;

/** ocrInvoice.ts's tenant-guard refusal: nothing was fetched or metered. */
export const NOT_FOUND_REFUSAL = /not found in restaurant=\S+ — refusing to process/;
/** The same pattern as a Postgres regex over job_queue.last_error. */
const NOT_FOUND_REFUSAL_PG = NOT_FOUND_REFUSAL.source;

export interface OcrSweepResult {
  requeued: string[];
  /** Candidates that lost the dedupe race (another sweep enqueued them first). */
  raced: string[];
  /** G-09: held multi-page pages released to the match after the hold cap. */
  released?: string[];
}

/** G-09: a page held for its siblings' OCR is released to the match after this long. */
export const G09_HOLD_MAX_MS = 30 * 60_000;
/** G-09: path-form scans are signed at sweep time, so they have no URL expiry; look back a day. */
export const G09_PATH_MAX_AGE_MS = 24 * 60 * 60_000;
/** G-09 (round 12 #9): a stamped group re-match still pending after this long is re-enqueued. */
export const G09_REMATCH_RETRY_MS = 5 * 60_000;

/**
 * `restaurantIds` = the tenants on real OCR (claudeOcrRestaurantIds); others are
 * never re-enqueued. Defaults to the environment's list (empty = nothing swept).
 */
export async function runOcrSweep(
  sql: Sql,
  now = new Date(),
  restaurantIds: Iterable<string> = claudeOcrRestaurantIds(),
): Promise<OcrSweepResult> {
  const only = [...restaurantIds].map((id) => id.toLowerCase());
  if (only.length === 0) return { requeued: [], raced: [] };
  const staleBefore = new Date(now.getTime() - OCR_SWEEP_STALE_AFTER_MS);
  const notBefore = new Date(now.getTime() - OCR_SWEEP_MAX_AGE_MS);
  // A scan is pending since it was registered — or since its latest RETAKE
  // (registerInvoice: same invoice, new photo, back to ocr_pending; audited
  // 'receiving.invoice_retaken'). Only jobs from that moment on are "on record":
  // the first read's finished job says nothing about the retake's.
  const stale = await sql<
    Array<{ id: string; restaurant_id: string; supplier_id: string | null; raw_image_url: string; gr_id: string | null; retaken_at: Date | null }>
  >`
    SELECT s.id, s.restaurant_id, s.supplier_id, s.raw_image_url, s.retaken_at,
           -- the receipt the scan was taken on, from its original (refused) job
           (SELECT j.payload->>'grId' FROM job_queue j
             WHERE j.queue = 'ocr-invoice' AND j.payload->>'invoiceId' = s.id::text
               AND j.payload->>'restaurantId' = s.restaurant_id::text AND j.payload->>'grId' IS NOT NULL
             ORDER BY j.id LIMIT 1) AS gr_id
      FROM (
        SELECT i.id, i.restaurant_id, i.supplier_id, i.raw_image_url, i.created_at, r.retaken_at,
               greatest(i.created_at, coalesce(r.retaken_at, i.created_at)) AS pending_since
          FROM invoices i
          LEFT JOIN LATERAL (
            SELECT max(a.at) AS retaken_at FROM audit_log a
             WHERE a.entity_id = i.id AND a.restaurant_id = i.restaurant_id
               AND a.action = 'receiving.invoice_retaken'
          ) r ON true
         WHERE i.status = 'ocr_pending'
           -- ONE text parameter, split in SQL: postgres.js serialises sql.array()
           -- as a bare string on a connection that has not loaded its types yet
           -- (the first query of a fresh serverless / pooler connection) →
           -- "malformed array literal". The ids are validated UUIDs (no commas).
           AND i.restaurant_id::text = ANY(string_to_array(${only.join(',')}, ','))
           AND i.raw_image_url ~* '^https?://'
      ) s
     WHERE s.pending_since < ${staleBefore}
       AND s.pending_since >= ${notBefore}
       AND NOT EXISTS (
         SELECT 1 FROM job_queue j
          WHERE j.queue = 'ocr-invoice' AND j.payload->>'invoiceId' = s.id::text
            AND j.created_at >= s.pending_since - interval '5 seconds'
            -- the ORIGINAL job's commit-race refusal never ran: not "on record"
            AND NOT (
              j.status = 'failed'
              AND NOT starts_with(coalesce(j.dedupe_key, ''), 'ocr-sweep-' || s.id::text)
              AND coalesce(j.last_error, '') ~ ${NOT_FOUND_REFUSAL_PG}
            )
       )
     ORDER BY s.pending_since
     LIMIT ${OCR_SWEEP_BATCH}`;

  const result: OcrSweepResult = { requeued: [], raced: [] };
  for (const inv of stale) {
    const inserted = await insertJob(
      sql,
      'ocr-invoice',
      {
        restaurantId: inv.restaurant_id,
        invoiceId: inv.id,
        supplierId: inv.supplier_id,
        imageUrl: inv.raw_image_url,
        ...(inv.gr_id ? { grId: inv.gr_id } : {}),
      },
      // One sweep retry per read: a retake's read gets its own key.
      { restaurantId: inv.restaurant_id, dedupeKey: inv.retaken_at ? `ocr-sweep-${inv.id}-r${new Date(inv.retaken_at).getTime()}` : `ocr-sweep-${inv.id}` },
    );
    (inserted ? result.requeued : result.raced).push(inv.id);
  }
  // G-09 sweep — multi-page documents (api/documents). Path-form scans
  // (`<restaurantId>/scan-….<ext>`, never an expiring URL) are signed HERE, so a
  // lost enqueue is retried; the dedupe key carries the page count, so an
  // invoice re-opened for a composed re-OCR is retried too.
  const pathSince = new Date(now.getTime() - G09_PATH_MAX_AGE_MS);
  const pathStale = await sql<
    Array<{ id: string; restaurant_id: string; supplier_id: string | null; raw_image_url: string; object: string; gen: number }>
  >`
    SELECT x.* FROM (
    SELECT i.id, i.restaurant_id, i.supplier_id, i.raw_image_url, i.updated_at,
           -- the OCR dedupe key is per (invoice, object, re-open generation)
           regexp_replace(split_part(i.raw_image_url, '/', 2), '\.[A-Za-z0-9]+$', '') AS object,
           (SELECT count(*)::int FROM audit_log a
             WHERE a.entity_type = 'invoice' AND a.entity_id = i.id AND a.restaurant_id = i.restaurant_id
               AND a.action = 'document.reopened_for_ocr') AS gen
      FROM invoices i
     WHERE i.status = 'ocr_pending'
       AND i.raw_image_url !~* '^[a-z][a-z0-9+.-]*:'
       AND split_part(i.raw_image_url, '/', 1) = i.restaurant_id::text
       AND i.restaurant_id::text = ANY(string_to_array(${only.join(',')}, ','))
       AND i.updated_at < ${staleBefore}
       AND i.updated_at >= ${pathSince}
    ) x
     WHERE NOT EXISTS (
         SELECT 1 FROM job_queue j
          WHERE j.queue = 'ocr-invoice' AND j.payload->>'invoiceId' = x.id::text
            AND j.dedupe_key IN ('ocr:' || x.id::text || ':' || x.object || ':' || x.gen::text,
                                 'ocr-sweep-' || x.id::text || ':' || x.object || ':' || x.gen::text)
            AND NOT (
              j.status = 'failed'
              AND j.dedupe_key NOT LIKE 'ocr-sweep-%'
              AND coalesce(j.last_error, '') ~ ${NOT_FOUND_REFUSAL_PG}
            )
       )
     ORDER BY x.updated_at
     LIMIT ${OCR_SWEEP_BATCH}`;
  for (const inv of pathStale) {
    // The SAME exact tenant-path allowlist as the OCR job (S13 rowScanUrl).
    const imageUrl = await rowScanUrl(inv.restaurant_id, inv.raw_image_url).catch(() => null);
    if (!imageUrl || /^[a-z][a-z0-9+.-]*:/i.test(inv.raw_image_url)) {
      // Not this tenant's object, or storage unavailable: never enqueue a foreign path.
      console.warn(`[ocr-sweep] G-09: could not sign the scan of invoice=${inv.id}; not re-enqueued`);
      continue;
    }
    const inserted = await insertJob(
      sql,
      'ocr-invoice',
      { restaurantId: inv.restaurant_id, invoiceId: inv.id, supplierId: inv.supplier_id, imageUrl },
      { restaurantId: inv.restaurant_id, dedupeKey: `ocr-sweep-${inv.id}:${inv.object}:${inv.gen}` },
    );
    (inserted ? result.requeued : result.raced).push(inv.id);
  }

  // Held pages: an ingested page, read ('matched'), never matched and with no
  // match job, waited G09_HOLD_MAX_MS for a sibling that never settled (a lost
  // job, a crash, or the switch turned OFF meanwhile — so it does not need the
  // switch ON, only that it was ever set: switch-off is the rollback). Release it: a plain
  // match job is idempotent and the engine skips an invoice that already has a
  // run. Never a re-shot duplicate (it waits for a person), and not while a
  // sibling page of the same sender is merely slow (still ocr_pending).
  const holdBefore = new Date(now.getTime() - G09_HOLD_MAX_MS);
  const siblingSince = new Date(now.getTime() - 2 * G09_HOLD_MAX_MS);
  const held = await sql<Array<{ id: string; restaurant_id: string }>>`
    SELECT i.id, i.restaurant_id
      FROM invoices i
     WHERE i.status = 'matched'
       AND i.restaurant_id::text = ANY(string_to_array(${only.join(',')}, ','))
       -- only where the switch was EVER set (on, or turned off since: the
       -- rollback); a restaurant that never had multi-page is untouched
       AND EXISTS (SELECT 1 FROM restaurants r
                    WHERE r.id = i.restaurant_id AND coalesce(r.settings -> 'features', '{}'::jsonb) ? 'multiPage')
       AND coalesce(i.updated_at, i.created_at) < ${holdBefore}
       AND coalesce(i.updated_at, i.created_at) >= ${pathSince}
       AND EXISTS (SELECT 1 FROM ingest_documents d
                    WHERE d.invoice_id = i.id AND d.restaurant_id = i.restaurant_id AND d.status = 'registered')
       -- Round 9 (L6) / round 10 (Q2): the switch was really ON for this tenant — G-09
       -- writes invoice_scans mappings only then (main never writes one). Tenant-level, so a
       -- page registered seconds before the switch went ON is still released; a tenant whose
       -- features merely STORE multiPage:false stays exactly as main.
       AND EXISTS (SELECT 1 FROM invoice_scans sc WHERE sc.restaurant_id = i.restaurant_id)
       AND NOT EXISTS (SELECT 1 FROM ingest_documents d
                        WHERE d.invoice_id = i.id AND d.restaurant_id = i.restaurant_id AND d.error = 'page_duplicate')
       AND NOT EXISTS (
         SELECT 1
           FROM ingest_documents d
           JOIN ingest_messages m ON m.id = d.message_id AND m.restaurant_id = d.restaurant_id
           JOIN ingest_documents d2 ON d2.restaurant_id = d.restaurant_id AND d2.status = 'registered'
           JOIN ingest_messages m2 ON m2.id = d2.message_id AND m2.restaurant_id = d2.restaurant_id
           JOIN invoices i2 ON i2.id = d2.invoice_id AND i2.restaurant_id = d2.restaurant_id
          WHERE d.invoice_id = i.id AND d.restaurant_id = i.restaurant_id
            AND m2.channel_id = m.channel_id AND m2.sender = m.sender
            AND i2.id <> i.id AND i2.status = 'ocr_pending'
            AND m2.received_at BETWEEN m.received_at - interval '2 hours' AND m.received_at + interval '2 hours'
            -- a sibling blocks while it is plausibly still being read: updated
            -- within 2× the hold cap, or with a live (queued / active) OCR job
            AND (coalesce(i2.updated_at, i2.created_at) >= ${siblingSince}
                 OR EXISTS (SELECT 1 FROM job_queue jq
                             WHERE jq.queue = 'ocr-invoice' AND jq.payload->>'invoiceId' = i2.id::text
                               AND jq.status IN ('queued', 'active'))))
       AND NOT EXISTS (SELECT 1 FROM match_runs m WHERE m.invoice_id = i.id AND m.restaurant_id = i.restaurant_id)
       -- Round 8: a FINISHED G-09 window / release / retry job is no match on
       -- record (its chain may have skipped); only a live job or any other
       -- match job blocks the release.
       AND NOT EXISTS (SELECT 1 FROM job_queue j
                        WHERE j.queue = 'match-invoice' AND j.payload->>'invoiceId' = i.id::text
                          AND (j.status IN ('queued', 'active') OR coalesce(j.dedupe_key, '') NOT LIKE 'g09-%'))
     ORDER BY i.created_at
     LIMIT ${OCR_SWEEP_BATCH}`;
  result.released = [];
  for (const inv of held) {
    const inserted = await insertJob(
      sql,
      'match-invoice',
      // Round 7: settle-aware, as the LAST attempt — a live sibling still wins
      // (skip), a transient merge failure becomes a person's question, and only
      // then is the page matched alone (api/documents/settle.ts windowCloseGate).
      { restaurantId: inv.restaurant_id, invoiceId: inv.id, g09Window: true, g09Attempt: WINDOW_MAX_ATTEMPTS },
      // one release per hour at most (the gate may re-check a still-alive sibling)
      { restaurantId: inv.restaurant_id, dedupeKey: `g09-release-${inv.id}-${Math.floor(now.getTime() / 3_600_000)}`, maxAttempts: 3 },
    );
    if (inserted) result.released.push(inv.id);
  }

  // Round 8 (M12): a G-09 re-read that ended outside settle (stall recovery
  // dead-letters the job and marks the invoice failed, never settling) still
  // reaches the failed-re-read guard: settle-aware job, last attempt.
  // Round 9 (L11): settle is a no-op with the switch OFF (or killed) — never enqueue one.
  const multiPageLive = multiPageEnabled({ features: { multiPage: true } });
  const unsettled = !multiPageLive ? [] : await sql<Array<{ id: string; restaurant_id: string }>>`
    SELECT i.id, i.restaurant_id
      FROM invoices i
     WHERE i.restaurant_id::text = ANY(string_to_array(${only.join(',')}, ','))
       AND EXISTS (SELECT 1 FROM restaurants r
                    WHERE r.id = i.restaurant_id AND (r.settings -> 'features' ->> 'multiPage') = 'true')
       AND i.status <> 'ocr_pending'
       AND coalesce((i.ocr_payload -> 'raw' ->> 'ocrFailed')::boolean, false)
       AND coalesce(i.updated_at, i.created_at) >= ${pathSince}
       AND EXISTS (SELECT 1 FROM audit_log a
                    WHERE a.entity_type = 'invoice' AND a.entity_id = i.id AND a.restaurant_id = i.restaurant_id
                      AND a.action IN ('document.pages_recomposed', 'document.reopened_for_ocr', 'document.split_from'))
       AND EXISTS (SELECT 1 FROM ingest_documents d
                    WHERE d.invoice_id = i.id AND d.restaurant_id = i.restaurant_id AND d.status = 'registered' AND d.error IS NULL)
     ORDER BY i.updated_at
     LIMIT ${OCR_SWEEP_BATCH}`;
  for (const inv of unsettled) {
    const inserted = await insertJob(
      sql,
      'match-invoice',
      { restaurantId: inv.restaurant_id, invoiceId: inv.id, g09Window: true, g09Attempt: WINDOW_MAX_ATTEMPTS },
      { restaurantId: inv.restaurant_id, dedupeKey: `g09-unsettled-${inv.id}-${Math.floor(now.getTime() / 3_600_000)}`, maxAttempts: 3 },
    );
    if (inserted) result.released.push(inv.id);
  }
  // end G-09 sweep

  return result;
}

/** Round 15 (N3): when the sweep last re-enqueued this invoice's group re-match. */
export const REMATCH_TRIED_KEY = 'groupRematchTriedAt';

/**
 * G-09 (rounds 12/13 #9/#8): a "checked together" re-match whose enqueue was lost — the
 * answer stamped raw.groupRematchPending in its own transaction; the job clears it once a
 * run was saved. Runs for EVERY tenant (an answer is never real-OCR-only), in its own step.
 */
export async function runGroupRematchSweep(sql: Sql, now = new Date()): Promise<string[]> {
  const before = new Date(now.getTime() - G09_REMATCH_RETRY_MS);
  // A group exists only where multi-page was ever switched on (the key is set, ON or OFF):
  // only those tenants' invoices are looked at — by restaurant, never a whole-table scan.
  const tenants = await sql<Array<{ id: string }>>`
    SELECT id FROM restaurants WHERE coalesce(settings -> 'features', '{}'::jsonb) ? 'multiPage'`;
  if (tenants.length === 0) return [];
  // Round 14 (N3/m12): by restaurant (the index — a uuid[], never a ::text cast), and never an
  // invoice whose re-match is skipped for good (signed off, paid, or itself included elsewhere).
  // Round 15 (N3): every pick is stamped (raw.groupRematchTriedAt) and the batch takes the
  // LEAST RECENTLY TRIED first, a tried one only again after the retry window — so stamps
  // that skip for a legitimate, passing reason (a held group, an open receipt, a claim in
  // progress) rotate to the back instead of filling every batch ahead of a lost re-match.
  const pending = await sql<Array<{ id: string; restaurant_id: string }>>`
    WITH picked AS (
      SELECT i.id FROM invoices i
       WHERE i.restaurant_id = ANY(string_to_array(${tenants.map((t) => t.id).join(',')}, ',')::uuid[])
         AND (i.ocr_payload -> 'raw') ? ${REMATCH_PENDING_KEY}
         AND (i.ocr_payload -> 'raw' ->> ${REMATCH_PENDING_KEY})::timestamptz < ${before}
         AND (NOT ((i.ocr_payload -> 'raw') ? ${REMATCH_TRIED_KEY})
              OR (i.ocr_payload -> 'raw' ->> ${REMATCH_TRIED_KEY})::timestamptz < ${before})
         AND i.status NOT IN ('approved', 'paid')
         AND NOT coalesce((i.ocr_payload -> 'raw') ? 'paidWith', false)
       ORDER BY greatest((i.ocr_payload -> 'raw' ->> ${REMATCH_PENDING_KEY})::timestamptz,
                         coalesce((i.ocr_payload -> 'raw' ->> ${REMATCH_TRIED_KEY})::timestamptz, '-infinity'::timestamptz)),
                i.id
       LIMIT ${OCR_SWEEP_BATCH}
       FOR UPDATE OF i SKIP LOCKED)
    UPDATE invoices u
       SET ocr_payload = jsonb_set(u.ocr_payload, ${`{raw,${REMATCH_TRIED_KEY}}`}::text[], to_jsonb(${now}::timestamptz), true)
      FROM picked
     WHERE u.id = picked.id
    RETURNING u.id, u.restaurant_id`;
  const requeued: string[] = [];
  for (const inv of pending) {
    const inserted = await insertJob(
      sql,
      'match-invoice',
      { restaurantId: inv.restaurant_id, invoiceId: inv.id, rematch: true },
      { restaurantId: inv.restaurant_id, dedupeKey: `g09-rematch-${inv.id}-${Math.floor(now.getTime() / 3_600_000)}`, maxAttempts: 3 },
    );
    if (inserted) requeued.push(inv.id);
  }
  return requeued;
}

export function startOcrSweepWorker() {
  return makeWorker<OcrSweepJob>('ocr-sweep', processOcrSweep);
}

/** The ocr-sweep job: run by the worker loop (above) and by the serverless runner (handlers.ts). */
export async function processOcrSweep(job: WorkerJob<OcrSweepJob>) {
  // G-09 (round 13 #8): lost group re-matches, for every tenant — before the real-OCR gate.
  const rematched = await runGroupRematchSweep(workerSql(), job.data.now ? new Date(job.data.now) : new Date());
  if (rematched.length) console.log(`[ocr-sweep] group re-matches re-enqueued: ${rematched.length}`);
  const only = claudeOcrRestaurantIds();
  if (only.size === 0) return { skipped: 'no tenant on real OCR (ANTHROPIC_API_KEY + OCR_REAL_RESTAURANT_IDS)' };
  const result = await runOcrSweep(workerSql(), job.data.now ? new Date(job.data.now) : new Date(), only);
  if (result.requeued.length) console.log(`[ocr-sweep] ${JSON.stringify(result)}`);
  return result;
}
