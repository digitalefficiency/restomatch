import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { billingAccounts, createDb, eq, invoices, plans, PLAN_SEED, restaurants, subscriptions, suppliers, testDbUrl, usageCounters } from '@restomatch/db';
import { insertJob, queueSql } from '@restomatch/queue';
import type { InvoiceOcrResult } from '@restomatch/types';

/**
 * A picture that arrives while new work is stopped (an ended plan): what happens to it,
 * then and after the plan is renewed. The REAL meter; only the Claude provider is a spy.
 */
const h = vi.hoisted(() => ({ calls: 0 }));
vi.mock('@restomatch/ocr', async (importOriginal) => {
  const real = await importOriginal<typeof import('@restomatch/ocr')>();
  class FakeClaudeVision {
    readonly id = 'claude_vision' as const;
    async extract(): Promise<InvoiceOcrResult> {
      h.calls += 1;
      return {
        supplier: { name: 'ספק' },
        invoiceNumber: 'STOP-1',
        invoiceDate: '2026-12-30',
        allocationNumber: null,
        lines: [{ rawDescription: 'גזר', qty: 1, unit: 'kg', unitPrice: 5, lineTotal: 5, vatRate: 0.18, confidence: 0.99 }],
        totals: { subtotal: 5, vat: 0.9, total: 5.9 },
        confidence: 0.99,
      };
    }
  }
  return { ...real, ClaudeVision: FakeClaudeVision };
});

const { runOcrSweep } = await import('../jobs/ocrSweep');
const { runQueuedJobs } = await import('../serverless');

const db = createDb(testDbUrl());
const qsql = queueSql(testDbUrl());
const SCAN_PREFIX = 'https://scans.test/storage/v1/object/sign/invoice-scans/';
const MINUTE = 60_000;

describe('a picture uploaded while new work is stopped', () => {
  const saved = { ...process.env };
  let rid = '';
  let supplierId = '';
  let accountId = '';

  beforeEach(async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(console, 'log').mockImplementation(() => {});
    h.calls = 0;
    const seed = PLAN_SEED.pro;
    await db
      .insert(plans)
      .values({ key: 'pro', nameHe: seed.nameHe, priceAgorotMonthly: seed.priceAgorotMonthly, limits: seed.limits, features: seed.features })
      .onConflictDoNothing();
    const [plan] = await db.select({ id: plans.id }).from(plans).where(eq(plans.key, 'pro'));
    const [acct] = await db.insert(billingAccounts).values({ name: 'stopped' }).returning();
    accountId = acct!.id;
    await db.insert(subscriptions).values({ billingAccountId: accountId, planId: plan!.id, status: 'canceled' });
    const [r] = await db.insert(restaurants).values({ name: 'OCR stopped plan QA', billingAccountId: accountId }).returning();
    rid = r!.id;
    const [s] = await db.insert(suppliers).values({ restaurantId: rid, name: 'ספק' }).returning();
    supplierId = s!.id;
    Object.assign(process.env, {
      DATABASE_URL: testDbUrl(),
      INVOICE_SCAN_URL_PREFIX: SCAN_PREFIX,
      ANTHROPIC_API_KEY: 'test-key-not-real',
      OCR_REAL_RESTAURANT_IDS: rid,
    });
    await qsql`DELETE FROM job_queue WHERE queue = 'ocr-invoice'`;
  });
  afterEach(async () => {
    await qsql`DELETE FROM job_queue WHERE restaurant_id = ${rid}`;
    await db.delete(restaurants).where(eq(restaurants.id, rid));
    await db.delete(billingAccounts).where(eq(billingAccounts.id, accountId));
    process.env = { ...saved };
    vi.restoreAllMocks();
  });

  const invoice = async (id: string) => (await db.select().from(invoices).where(eq(invoices.id, id)))[0]!;
  const run = () => runQueuedJobs({ budgetMs: 20_000, queues: ['ocr-invoice'], ocrHeadroomMs: 0, sql: qsql });

  it('is kept and never read or counted; after renewal nothing reads it by itself, and a new picture is read', async () => {
    const scan = `${SCAN_PREFIX}${rid}/a.jpg?token=t`;
    const upload = async () => {
      const [inv] = await db
        .insert(invoices)
        .values({ restaurantId: rid, supplierId, status: 'ocr_pending', source: 'photo', rawImageUrl: scan })
        .returning();
      await insertJob(qsql, 'ocr-invoice', { restaurantId: rid, invoiceId: inv!.id, supplierId: null, imageUrl: 'ignored' }, { restaurantId: rid, maxAttempts: 2 });
      return inv!.id;
    };
    const waiting = await upload();
    expect(await run()).toMatchObject({ failed: 1, retried: 0 });

    // Kept: the row and its picture stay. Not read, and not counted as a use.
    const stopped = await invoice(waiting);
    expect(stopped).toMatchObject({ rawImageUrl: scan, status: 'parsed' });
    expect(stopped.ocrPayload?.raw).toEqual({ ocrFailed: true, reason: 'quota_exceeded' });
    expect(h.calls).toBe(0);
    expect(await db.select().from(usageCounters).where(eq(usageCounters.billingAccountId, accountId))).toEqual([]);

    // Renewed. Neither the queue nor the sweep comes back to it, at any age.
    await db.update(subscriptions).set({ status: 'active' }).where(eq(subscriptions.billingAccountId, accountId));
    for (const minutes of [0, 15, 60, 24 * 60]) {
      const swept = await runOcrSweep(qsql, new Date(Date.now() + minutes * MINUTE), [rid]);
      expect(swept.requeued, `${minutes} minutes later`).toEqual([]);
      await run();
    }
    expect(h.calls).toBe(0);
    expect((await invoice(waiting)).status).toBe('parsed');

    // New work is open again for a new picture.
    const fresh = await upload();
    await run();
    expect(h.calls).toBe(1);
    expect((await invoice(fresh)).invoiceNumber).toBe('STOP-1');
  });
});
