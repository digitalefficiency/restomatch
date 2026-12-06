import postgres from 'postgres';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  backoffMs,
  claimJob,
  completeJob,
  enqueue,
  enqueueMatchInvoice,
  enqueueOcrInvoice,
  MATCH_INVOICE_QUEUE,
  OCR_INVOICE_QUEUE,
  failJob,
  failedJobs,
  isTerminalJobError,
  OCR_JOB_HEADROOM_DEFAULT_MS,
  OCR_JOB_HEADROOM_MAX_MS,
  OCR_JOB_HEADROOM_MIN_MS,
  ocrJobDeadlineMs,
  ocrJobHeadroomMs,
  TERMINAL_JOB_ERROR,
  insertJob,
  pruneJobs,
  queueCounts,
  recoverStalled,
  renewLocks,
} from '../index';

/** The Postgres queue against a real database (0061 job_queue must be migrated). */
const URL = process.env.DATABASE_URL_TEST ?? process.env.DATABASE_URL ?? 'postgres://postgres:postgres@localhost:5432/restomatch_test';
const sql = postgres(URL, { max: 8, prepare: false, onnotice: () => {} });
const Q = `test-${process.pid}`;

beforeEach(async () => {
  await sql`DELETE FROM job_queue WHERE queue LIKE ${`${Q}%`}`;
});
afterAll(async () => {
  await sql`DELETE FROM job_queue WHERE queue LIKE ${`${Q}%`}`;
  await sql.end();
});

describe('job_queue lifecycle', () => {
  it('claims FIFO, one job per claim, then completes', async () => {
    await insertJob(sql, Q, { n: 1 });
    await insertJob(sql, Q, { n: 2 });
    const a = await claimJob<{ n: number }>(sql, Q, 'w1');
    const b = await claimJob<{ n: number }>(sql, Q, 'w2');
    expect(a?.payload.n).toBe(1);
    expect(b?.payload.n).toBe(2);
    expect(a?.attempts).toBe(1);
    expect(await claimJob(sql, Q, 'w3')).toBeNull();
    await completeJob(sql, a!.id, 'w1');
    expect(await queueCounts(sql, Q)).toMatchObject({ active: 1, done: 1, waiting: 0 });
  });

  it('a worker cannot complete a job it does not hold', async () => {
    await insertJob(sql, Q, {});
    const j = await claimJob(sql, Q, 'w1');
    await completeJob(sql, j!.id, 'intruder');
    expect(await queueCounts(sql, Q)).toMatchObject({ active: 1, done: 0 });
  });

  it('dedupe_key admits one job per key (the cron-slot guarantee)', async () => {
    expect(await insertJob(sql, Q, {}, { dedupeKey: 'cron:x:2026-10-24T06:00Z' })).not.toBeNull();
    expect(await insertJob(sql, Q, {}, { dedupeKey: 'cron:x:2026-10-24T06:00Z' })).toBeNull();
    expect(await insertJob(sql, Q, {}, { dedupeKey: 'cron:x:2026-10-24T06:01Z' })).not.toBeNull();
    expect((await queueCounts(sql, Q)).waiting).toBe(2);
  });

  it('retries with backoff while attempts remain, then fails', async () => {
    await insertJob(sql, Q, {}, { maxAttempts: 2 });
    const first = await claimJob(sql, Q, 'w1');
    expect(await failJob(sql, first!, 'boom 1', 'w1')).toBe('retry');
    // Backed off: not claimable yet.
    expect(await claimJob(sql, Q, 'w1')).toBeNull();
    expect((await queueCounts(sql, Q)).delayed).toBe(1);
    await sql`UPDATE job_queue SET run_at = now() WHERE queue = ${Q}`;
    const second = await claimJob(sql, Q, 'w1');
    expect(second?.attempts).toBe(2);
    expect(await failJob(sql, second!, 'boom 2', 'w1')).toBe('failed');
    const failed = await failedJobs(sql, Q);
    expect(failed).toHaveLength(1);
    expect(failed[0]).toMatchObject({ name: Q, failedReason: 'boom 2' });
    expect(backoffMs(1)).toBe(5_000);
    expect(backoffMs(20)).toBe(600_000);
  });

  it('recovers stalled jobs (lost lock) and leaves fresh locks alone', async () => {
    await insertJob(sql, Q, { stale: true }, { maxAttempts: 2 });
    await insertJob(sql, Q, { stale: false });
    const stale = await claimJob(sql, Q, 'dead-worker');
    const fresh = await claimJob(sql, Q, 'live-worker');
    await sql`UPDATE job_queue SET locked_at = now() - interval '10 minutes' WHERE id = ${stale!.id}`;
    await renewLocks(sql, [fresh!.id], 'live-worker');
    expect((await recoverStalled(sql, 2 * 60_000)).requeued).toBeGreaterThanOrEqual(1); // global: other suites' rows may count
    const [freshRow] = await sql<Array<{ status: string }>>`SELECT status FROM job_queue WHERE id = ${fresh!.id}`;
    expect(freshRow?.status).toBe('active'); // fresh lock left alone
    const again = await claimJob<{ stale: boolean }>(sql, Q, 'w2');
    expect(again?.payload.stale).toBe(true);
    // A stall gives the claim's attempt back (BullMQ: stalled ≠ failed attempt).
    expect(again?.attempts).toBe(1);
  });

  it('never recovers the ids a live worker says are its own in-flight jobs', async () => {
    await insertJob(sql, Q, {});
    const mine = await claimJob(sql, Q, 'me');
    await sql`UPDATE job_queue SET locked_at = now() - interval '10 minutes' WHERE id = ${mine!.id}`;
    const status = async () => (await sql<Array<{ status: string }>>`SELECT status FROM job_queue WHERE id = ${mine!.id}`)[0]?.status;
    await recoverStalled(sql, 2 * 60_000, [mine!.id]);
    expect(await status()).toBe('active');
    await recoverStalled(sql, 2 * 60_000);
    expect(await status()).toBe('queued');
  });

  it('keeps finished cron-slot rows (catch-up history) for 40 days', async () => {
    await insertJob(sql, Q, {}, { dedupeKey: 'cron:x:2026-09-01T07:45' });
    await insertJob(sql, Q, {}, { dedupeKey: 'plain' });
    await sql`UPDATE job_queue SET status = 'done', finished_at = now() - interval '10 days' WHERE queue = ${Q}`;
    // pruneJobs is global (other suites share this DB): assert on this queue's rows.
    const keys = async () => (await sql`SELECT dedupe_key FROM job_queue WHERE queue = ${Q}`).map((r) => r.dedupe_key);
    expect(await pruneJobs(sql, 7 * 24 * 3600_000)).toBeGreaterThanOrEqual(1);
    expect(await keys()).toEqual(['cron:x:2026-09-01T07:45']);
    await sql`UPDATE job_queue SET finished_at = now() - interval '41 days' WHERE queue = ${Q}`;
    expect(await pruneJobs(sql, 7 * 24 * 3600_000)).toBeGreaterThanOrEqual(1);
    expect(await keys()).toEqual([]);
  });

  it('prunes every-N schedule slots with the other finished jobs (no 40-day history)', async () => {
    await insertJob(sql, Q, {}, { dedupeKey: 'cron:every-min:2026-09-01T07:45:00.000Z' });
    await insertJob(sql, Q, {}, { dedupeKey: 'cron:every-min-daily:2026-09-01T07:45' });
    await insertJob(sql, Q, {}, { dedupeKey: 'cron:daily:2026-09-01T07:45' });
    await sql`UPDATE job_queue SET status = 'done', finished_at = now() - interval '10 days' WHERE queue = ${Q}`;
    const keys = async () => (await sql`SELECT dedupe_key FROM job_queue WHERE queue = ${Q} ORDER BY dedupe_key`).map((r) => r.dedupe_key);
    // A prefix match is on the whole id: 'every-min' never takes 'every-min-daily'.
    expect(await pruneJobs(sql, 7 * 24 * 3600_000, ['every-min'])).toBeGreaterThanOrEqual(1);
    expect(await keys()).toEqual(['cron:daily:2026-09-01T07:45', 'cron:every-min-daily:2026-09-01T07:45']);
    // Younger than the cutoff: kept.
    await insertJob(sql, Q, {}, { dedupeKey: 'cron:every-min:2026-09-02T07:45:00.000Z' });
    await sql`UPDATE job_queue SET status = 'done', finished_at = now() - interval '1 day' WHERE dedupe_key = 'cron:every-min:2026-09-02T07:45:00.000Z'`;
    await pruneJobs(sql, 7 * 24 * 3600_000, ['every-min']);
    expect(await keys()).toContain('cron:every-min:2026-09-02T07:45:00.000Z');
  });

  it('prunes finished jobs older than the cutoff only', async () => {
    await insertJob(sql, Q, {});
    const j = await claimJob(sql, Q, 'w');
    await completeJob(sql, j!.id, 'w');
    // pruneJobs is global (other suites share this DB): assert on this row.
    const exists = async () => (await sql`SELECT 1 FROM job_queue WHERE id = ${j!.id}`).length === 1;
    await pruneJobs(sql, 60_000);
    expect(await exists()).toBe(true); // finished just now: kept
    await sql`UPDATE job_queue SET finished_at = now() - interval '8 days' WHERE id = ${j!.id}`;
    expect(await pruneJobs(sql, 7 * 24 * 3600_000)).toBeGreaterThanOrEqual(1);
    expect(await exists()).toBe(false);
  });

  it('enqueue() writes payload + restaurant_id from the payload', async () => {
    const prev = process.env.QUEUE_DATABASE_URL;
    process.env.QUEUE_DATABASE_URL = URL;
    try {
      const [r] = await sql<Array<{ id: string }>>`INSERT INTO restaurants (name) VALUES ('queue test') RETURNING id`;
      expect(await enqueue(`${Q}-e`, { restaurantId: r!.id, invoiceId: 'x' })).toBe(true);
      const [row] = await sql<Array<{ restaurant_id: string; payload: { invoiceId: string } }>>`
        SELECT restaurant_id, payload FROM job_queue WHERE queue = ${`${Q}-e`}`;
      expect(row).toMatchObject({ restaurant_id: r!.id, payload: { invoiceId: 'x' } });
      await sql`DELETE FROM restaurants WHERE id = ${r!.id}`;
    } finally {
      if (prev === undefined) delete process.env.QUEUE_DATABASE_URL;
      else process.env.QUEUE_DATABASE_URL = prev;
    }
  });
});

describe('producer payloads reach the worker unchanged', () => {
  it('enqueueMatchInvoice carries rematch + poId (and the max_attempts of match-invoice)', async () => {
    const prev = process.env.QUEUE_DATABASE_URL;
    process.env.QUEUE_DATABASE_URL = URL;
    const [r] = await sql<Array<{ id: string }>>`INSERT INTO restaurants (name) VALUES ('queue test') RETURNING id`;
    try {
      const payload = { restaurantId: r!.id, invoiceId: 'inv-1', rematch: true, poId: 'po-7' };
      expect(await enqueueMatchInvoice(payload)).toBe(true);
      const job = await claimJob<typeof payload>(sql, MATCH_INVOICE_QUEUE, 'w-test');
      expect(job?.payload).toEqual(payload); // what the worker's processor gets as job.data
      expect(job?.restaurantId).toBe(r!.id);
      expect(job?.maxAttempts).toBe(3);
      // The minimal producer shape still works (both fields optional).
      expect(await enqueueMatchInvoice({ restaurantId: r!.id, invoiceId: 'inv-2' })).toBe(true);
      const plain = await claimJob(sql, MATCH_INVOICE_QUEUE, 'w-test');
      expect(plain?.payload).toEqual({ restaurantId: r!.id, invoiceId: 'inv-2' });
    } finally {
      await sql`DELETE FROM restaurants WHERE id = ${r!.id}`; // cascades its job rows
      if (prev === undefined) delete process.env.QUEUE_DATABASE_URL;
      else process.env.QUEUE_DATABASE_URL = prev;
    }
  });

  it('enqueueOcrInvoice carries grId (#94: the OCR job holds its match while that receipt is counted)', async () => {
    const prev = process.env.QUEUE_DATABASE_URL;
    process.env.QUEUE_DATABASE_URL = URL;
    const [r] = await sql<Array<{ id: string }>>`INSERT INTO restaurants (name) VALUES ('queue test') RETURNING id`;
    try {
      const payload = { restaurantId: r!.id, invoiceId: 'inv-ocr', supplierId: null, imageUrl: 'https://x.test/a.jpg', grId: 'gr-3' };
      expect(await enqueueOcrInvoice(payload)).toBe(true);
      const job = await claimJob<typeof payload>(sql, OCR_INVOICE_QUEUE, 'w-test');
      expect(job?.payload).toEqual(payload); // job.data.grId reaches ocrAutoMatchDecision
      expect(job?.restaurantId).toBe(r!.id);
      expect(job?.maxAttempts).toBe(2); // OCR-A: one retry of a transient failure, never more
      // A scan with no receipt (e-mail / WhatsApp ingest) has no grId and matches at once.
      const { grId: _omit, ...noReceipt } = payload;
      expect(await enqueueOcrInvoice(noReceipt)).toBe(true);
      const plain = await claimJob<Record<string, unknown>>(sql, OCR_INVOICE_QUEUE, 'w-test');
      expect(plain?.payload).toEqual(noReceipt);
      expect(plain?.payload).not.toHaveProperty('grId');
    } finally {
      await sql`DELETE FROM restaurants WHERE id = ${r!.id}`; // cascades its job rows
      if (prev === undefined) delete process.env.QUEUE_DATABASE_URL;
      else process.env.QUEUE_DATABASE_URL = prev;
    }
  });
});

describe('concurrency: 50 jobs, 2 workers', () => {
  it('every job is processed exactly once', async () => {
    for (let i = 0; i < 50; i++) await insertJob(sql, Q, { n: i });
    const seen: number[] = [];
    // Each "worker" runs 4 concurrent claim loops on its own connections.
    const worker = async (id: string) => {
      const pool = postgres(URL, { max: 4, prepare: false, onnotice: () => {} });
      const loop = async () => {
        for (;;) {
          const j = await claimJob<{ n: number }>(pool, Q, id);
          if (!j) return;
          seen.push(j.payload.n);
          await completeJob(pool, j.id, id);
        }
      };
      await Promise.all([loop(), loop(), loop(), loop()]);
      await pool.end();
    };
    await Promise.all([worker('w-a'), worker('w-b')]);
    expect(seen).toHaveLength(50);
    expect(new Set(seen).size).toBe(50);
    expect(await queueCounts(sql, Q)).toMatchObject({ done: 50, active: 0, waiting: 0 });
  });
});

describe('OCR-A PR-OCR-3: terminal errors and OCR headroom', () => {
  it('a terminal error is dead-lettered at once, even with attempts left', async () => {
    await insertJob(sql, Q, {}, { maxAttempts: 2 });
    const first = await claimJob(sql, Q, 'w1');
    expect(await failJob(sql, first!, `${TERMINAL_JOB_ERROR}quota exceeded`, 'w1')).toBe('failed');
    const [row] = await sql<Array<{ status: string; attempts: number }>>`SELECT status, attempts FROM job_queue WHERE id = ${first!.id}`;
    expect(row).toEqual({ status: 'failed', attempts: 1 });
    expect(isTerminalJobError('[terminal] x')).toBe(true);
    expect(isTerminalJobError('boom [terminal]')).toBe(false);
  });

  it('OCR_JOB_HEADROOM_MS: default 120 s; a number overrides; garbage falls back to the default', () => {
    expect(OCR_JOB_HEADROOM_DEFAULT_MS).toBe(120_000);
    expect(ocrJobHeadroomMs({})).toBe(120_000);
    expect(ocrJobHeadroomMs({ OCR_JOB_HEADROOM_MS: ' 90000 ' })).toBe(90_000);
    for (const bad of ['', 'abc', '-5', 'Infinity']) expect(ocrJobHeadroomMs({ OCR_JOB_HEADROOM_MS: bad })).toBe(120_000);
  });

  it('OCR_JOB_HEADROOM_MS is clamped below the cron claim window (one warning); the job deadline keeps a persistence margin', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect(OCR_JOB_HEADROOM_MAX_MS).toBe(200_000);
    expect(ocrJobHeadroomMs({ OCR_JOB_HEADROOM_MS: '300000' })).toBe(200_000);
    expect(ocrJobHeadroomMs({ OCR_JOB_HEADROOM_MS: '999999' })).toBe(200_000);
    expect(warn).toHaveBeenCalledTimes(1);
    warn.mockRestore();
    expect(ocrJobDeadlineMs({})).toBe(100_000); // 120 s headroom − 20 s to persist
  });

  it('OCR_JOB_HEADROOM_MS is clamped UP to 60 s (one warning): the job deadline is never shorter than a read', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect(OCR_JOB_HEADROOM_MIN_MS).toBe(60_000);
    expect(ocrJobHeadroomMs({ OCR_JOB_HEADROOM_MS: '0' })).toBe(60_000);
    expect(ocrJobHeadroomMs({ OCR_JOB_HEADROOM_MS: '30000' })).toBe(60_000);
    expect(ocrJobHeadroomMs({ OCR_JOB_HEADROOM_MS: '60000' })).toBe(60_000);
    expect(warn).toHaveBeenCalledTimes(1);
    warn.mockRestore();
    // 40 s, not the old 10 s floor (a 10 s deadline cut every read off: paid twice).
    expect(ocrJobDeadlineMs({ OCR_JOB_HEADROOM_MS: '0' })).toBe(40_000);
    expect(ocrJobDeadlineMs({ OCR_JOB_HEADROOM_MS: '30000' })).toBe(40_000);
  });
});
