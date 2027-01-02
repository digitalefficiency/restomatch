import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createDb,
  eq,
  goodsReceipts,
  grLines,
  invoiceLines,
  invoices,
  matchRuns,
  memberships,
  notificationsOutbox,
  poLines,
  purchaseOrders,
  restaurants,
  suppliers,
  testDbUrl,
  users,
} from '@restomatch/db';
import { appRouter, type AppContext } from '@restomatch/api';
import { queueSql } from '@restomatch/queue';
import type { InvoiceOcrResult } from '@restomatch/types';

/**
 * UI-12, end to end: the delivery is closed with its photo, and whoever received it puts another
 * photo in its place while the first is still being read (registerInvoice, `replacePhoto`). Real
 * tRPC calls, real job_queue rows, the real reading job; the reader and the meter are spies.
 * The first photo never answers for the second: neither its late reading nor its late failure, and
 * its second attempt reads nothing at all.
 */
const h = vi.hoisted(() => ({
  /** The photos that were read, in order (each is a paid read). */
  read: [] as string[],
  /** What each successive reading does: an Error to throw, else the result. */
  script: [] as unknown[],
  /** Runs inside the next reading, before it answers (the photo is taken again meanwhile). */
  during: null as null | (() => Promise<unknown>),
  meter: vi.fn(async () => ({ metered: true, used: 1, limit: null })),
}));

vi.mock('@restomatch/ocr', async (importOriginal) => {
  const real = await importOriginal<typeof import('@restomatch/ocr')>();
  class FakeClaudeVision {
    readonly id = 'claude_vision' as const;
    async extract(image: unknown) {
      const step = h.script[h.read.length];
      h.read.push(String(image));
      const during = h.during;
      h.during = null;
      if (during) await during();
      if (step instanceof Error) throw step;
      return step as InvoiceOcrResult;
    }
  }
  return { ...real, ClaudeVision: FakeClaudeVision };
});
vi.mock('@restomatch/api', async (importOriginal) => {
  const real = await importOriginal<typeof import('@restomatch/api')>();
  return { ...real, meterOcrScan: h.meter };
});

const { runQueuedJobs } = await import('../serverless');
const { runOcrSweep } = await import('../jobs/ocrSweep');

const db = createDb(testDbUrl());
const qsql = queueSql(testDbUrl());
const SCAN_PREFIX = 'https://scans.test/storage/v1/object/sign/invoice-scans/';
const overloaded = () => Object.assign(new Error('Overloaded'), { name: 'APIError', status: 529 });
const badDocument = () => Object.assign(new Error('Could not process image'), { name: 'APIError', status: 400 });
const extraction = (invoiceNumber: string): InvoiceOcrResult => ({
  supplier: { name: 'ספק' },
  invoiceNumber,
  invoiceDate: '2026-10-30',
  allocationNumber: null,
  lines: [{ rawDescription: `גזר ${invoiceNumber}`, qty: 1, unit: 'kg', unitPrice: 5, lineTotal: 5, vatRate: 0.18, confidence: 0.99 }],
  totals: { subtotal: 5, vat: 0.9, total: 5.9 },
  confidence: 0.99,
});

const saved = { ...process.env };
let rid = '';
let userId = '';
let supplierId = '';
let poId = '';
let grId = '';

const caller = () =>
  appRouter.createCaller({ db, session: { userId, restaurantId: rid, role: 'receiver' } } as unknown as AppContext);
const photo = (n: string) => `${SCAN_PREFIX}${rid}/${n}.jpg`;
const register = (n: string, opts: { token?: string; replacePhoto?: boolean } = {}) =>
  caller().receiving.registerInvoice({
    grId,
    supplierId,
    imageUrl: `${photo(n)}?token=${opts.token ?? 't'}`,
    ...(opts.replacePhoto ? { replacePhoto: true } : {}),
  });
const row = async (id: string) => (await db.select().from(invoices).where(eq(invoices.id, id)))[0]!;
const linesOf = (id: string) => db.select({ text: invoiceLines.rawDescription }).from(invoiceLines).where(eq(invoiceLines.invoiceId, id));
const outbox = () => db.select().from(notificationsOutbox).where(eq(notificationsOutbox.restaurantId, rid));
const jobs = () =>
  qsql<Array<{ id: string; status: string; attempts: number; payload: { imageUrl: string; grId?: string } }>>`
    SELECT id::text, status, attempts, payload FROM job_queue WHERE queue = 'ocr-invoice' AND restaurant_id = ${rid} ORDER BY job_queue.id`;
/** Nothing is due until a test says so: a run takes every job that is due, and these tests look between two jobs. */
const hold = () =>
  qsql`UPDATE job_queue SET run_at = now() + interval '1 hour' WHERE queue = 'ocr-invoice' AND restaurant_id = ${rid} AND status = 'queued'`;
/** Runs the oldest waiting job, and only that one. */
const runNext = async () => {
  await hold();
  await qsql`UPDATE job_queue SET run_at = now() WHERE id = (
    SELECT min(id) FROM job_queue WHERE queue = 'ocr-invoice' AND restaurant_id = ${rid} AND status = 'queued')`;
  return runQueuedJobs({ budgetMs: 20_000, queues: ['ocr-invoice'], ocrHeadroomMs: 0, sql: qsql });
};
/** The photo is taken again while the first is being read. */
const takenAgainMeanwhile = async () => {
  await register('second', { replacePhoto: true });
  await hold();
};
const readOf = (n: string) => expect.stringContaining(`/${n}.jpg`);

beforeEach(async () => {
  for (const level of ['error', 'log', 'warn'] as const) vi.spyOn(console, level).mockImplementation(() => {});
  process.env.DATABASE_URL = testDbUrl();
  process.env.INVOICE_SCAN_URL_PREFIX = SCAN_PREFIX;
  process.env.ANTHROPIC_API_KEY = 'test-key-not-real';
  h.read = [];
  h.script = [];
  h.during = null;
  h.meter.mockClear();
  const [r] = await db.insert(restaurants).values({ name: 'Photo replaced QA' }).returning();
  rid = r!.id;
  process.env.OCR_REAL_RESTAURANT_IDS = rid;
  const [u] = await db.insert(users).values({ email: `photo-${rid.slice(0, 8)}@test.local`, name: 'Receiver', emailVerified: new Date() }).returning();
  userId = u!.id;
  await db.insert(memberships).values({ userId, restaurantId: rid, role: 'receiver' });
  const [s] = await db.insert(suppliers).values({ restaurantId: rid, name: 'ספק' }).returning();
  supplierId = s!.id;
  const [po] = await db
    .insert(purchaseOrders)
    .values({ restaurantId: rid, supplierId, expectedDeliveryAt: new Date(), status: 'sent', source: 'manual' })
    .returning();
  poId = po!.id;
  const [pl] = await db
    .insert(poLines)
    .values({ poId, rawDescription: 'גזר', qtyOrdered: '2', unit: 'kg', unitPriceExpected: '5' })
    .returning();
  const [gr] = await db.insert(goodsReceipts).values({ restaurantId: rid, poId, receivedBy: userId, status: 'pending' }).returning();
  grId = gr!.id;
  await db.insert(grLines).values({ grId, poLineId: pl!.id, qtyReceived: '1' });
  await qsql`DELETE FROM job_queue WHERE queue = 'ocr-invoice'`;
});
afterEach(async () => {
  await qsql`DELETE FROM job_queue WHERE restaurant_id = ${rid} OR queue = 'ocr-invoice'`;
  await db.delete(notificationsOutbox).where(eq(notificationsOutbox.restaurantId, rid));
  await db.delete(matchRuns).where(eq(matchRuns.restaurantId, rid));
  await db.delete(invoices).where(eq(invoices.restaurantId, rid));
  await db.delete(grLines).where(eq(grLines.grId, grId));
  await db.delete(goodsReceipts).where(eq(goodsReceipts.restaurantId, rid));
  await db.delete(poLines).where(eq(poLines.poId, poId));
  await db.delete(purchaseOrders).where(eq(purchaseOrders.restaurantId, rid));
  await db.delete(suppliers).where(eq(suppliers.restaurantId, rid));
  await db.delete(memberships).where(eq(memberships.restaurantId, rid));
  await db.delete(restaurants).where(eq(restaurants.id, rid));
  await db.delete(users).where(eq(users.id, userId));
  process.env = { ...saved };
  vi.restoreAllMocks();
});

/** Counted short, photographed and closed: what stands on the closing screen. */
async function closedWithFirst(): Promise<string> {
  const { invoiceId } = await register('first');
  await caller().receiving.submitReceipt({ grId });
  return invoiceId;
}

describe('the first photo never answers for the second', () => {
  it('its late reading is dropped; the second photo is read once and lands', async () => {
    const id = await closedWithFirst();
    h.script = [extraction('FIRST'), extraction('SECOND')];
    h.during = takenAgainMeanwhile;
    await runNext();
    expect(h.read).toEqual([readOf('first')]);
    expect(await row(id)).toMatchObject({ status: 'ocr_pending', invoiceNumber: null, rawImageUrl: `${photo('second')}?token=t` });
    expect(await linesOf(id)).toEqual([]);

    await runNext();
    expect(h.read).toEqual([readOf('first'), readOf('second')]);
    expect(await row(id)).toMatchObject({ invoiceNumber: 'SECOND', rawImageUrl: `${photo('second')}?token=t` });
    expect(await linesOf(id)).toEqual([{ text: 'גזר SECOND' }]);
    // One invoice, and one reading for each photo.
    expect(await db.select({ id: invoices.id }).from(invoices).where(eq(invoices.restaurantId, rid))).toEqual([{ id }]);
    expect(await jobs()).toHaveLength(2);
  });

  it('its late failure is dropped too: the invoice still waits for the second photo, and nobody is told', async () => {
    const id = await closedWithFirst();
    h.script = [badDocument(), extraction('SECOND')];
    h.during = takenAgainMeanwhile;
    await runNext();
    expect(await row(id)).toMatchObject({ status: 'ocr_pending', rawImageUrl: `${photo('second')}?token=t` });
    expect((await row(id)).ocrPayload?.raw).toEqual({ scanGrId: grId });
    expect(await outbox()).toEqual([]);

    await runNext();
    expect(await row(id)).toMatchObject({ invoiceNumber: 'SECOND' });
  });

  it('its second attempt, after the photo was taken again, reads nothing, counts nothing and changes nothing', async () => {
    const id = await closedWithFirst();
    h.script = [overloaded(), extraction('SECOND')];
    await runNext();
    expect((await jobs())[0]).toMatchObject({ status: 'queued', attempts: 1 }); // waits for its second attempt
    await register('second', { replacePhoto: true });
    const before = await row(id);

    await runNext();
    expect(h.read).toEqual([readOf('first')]);
    expect(h.meter).toHaveBeenCalledTimes(1);
    expect(await row(id)).toEqual(before);
    expect(await outbox()).toEqual([]);
    // It ended quietly: done, not failed, and nothing is left to run but the second photo's job.
    expect((await jobs()).map((j) => j.status)).toEqual(['done', 'queued']);

    await runNext();
    expect(h.read).toEqual([readOf('first'), readOf('second')]);
    expect(await row(id)).toMatchObject({ invoiceNumber: 'SECOND' });
  });

  it('taken again before the first job ran at all: only the second photo is read and counted', async () => {
    const id = await closedWithFirst();
    await register('second', { replacePhoto: true });
    h.script = [extraction('SECOND')];
    await runNext();
    expect(h.read).toEqual([]);
    await runNext();
    expect(h.read).toEqual([readOf('second')]);
    expect(h.meter).toHaveBeenCalledTimes(1);
    expect(await row(id)).toMatchObject({ invoiceNumber: 'SECOND' });
  });
});

describe('every other job reads as before', () => {
  it('an ordinary second attempt of an unchanged photo still reads, also when its address was signed again', async () => {
    const id = await closedWithFirst();
    h.script = [overloaded(), extraction('FIRST')];
    await runNext();
    await db.update(invoices).set({ rawImageUrl: `${photo('first')}?token=signed-again` }).where(eq(invoices.id, id));
    await runNext();
    expect(h.read).toEqual([readOf('first'), readOf('first')]);
    expect(h.meter).toHaveBeenCalledTimes(1);
    expect(await row(id)).toMatchObject({ invoiceNumber: 'FIRST' });
  });

  it('a final failure of an unchanged photo is still marked and told', async () => {
    const id = await closedWithFirst();
    h.script = [badDocument()];
    await runNext();
    expect(await row(id)).toMatchObject({ status: 'parsed' });
    expect((await row(id)).ocrPayload?.raw).toMatchObject({ ocrFailed: true, reason: 'unsupported_format', scanGrId: grId });
    expect((await outbox()).length).toBeGreaterThan(0);
  });

  it.each([
    ['without a receipt (a page of a longer document has another address in its job than on its row)', false],
    ['of a receipt, with no retake on record', true],
  ])('an address that merely differs stops nothing, the row says which photo is read: a job %s', async (_which, ofReceipt) => {
    const id = await closedWithFirst();
    await qsql`UPDATE job_queue SET payload = payload || ${qsql.json({ imageUrl: 'https://scans.test/elsewhere.jpg' })}
                WHERE queue = 'ocr-invoice' AND restaurant_id = ${rid}`;
    if (!ofReceipt) await qsql`UPDATE job_queue SET payload = payload - 'grId' WHERE queue = 'ocr-invoice' AND restaurant_id = ${rid}`;
    h.script = [extraction('FIRST')];
    await runNext();
    expect(h.read).toEqual([readOf('first')]);
    expect(await row(id)).toMatchObject({ invoiceNumber: 'FIRST' });
  });
});

describe('the sweep (ocrSweep.ts)', () => {
  it('picks up a second photo whose job never ran: the retake is on record, the first job says nothing about it', async () => {
    const id = await closedWithFirst();
    await register('second', { replacePhoto: true });
    // The second job was lost on the way to the queue, and the first has ended.
    const [first, second] = await jobs();
    await qsql`DELETE FROM job_queue WHERE id = ${second!.id}`;
    await qsql`UPDATE job_queue SET status = 'done', finished_at = now(), created_at = now() - interval '1 minute' WHERE id = ${first!.id}`;

    const at = (minutes: number) => new Date(Date.now() + minutes * 60_000);
    expect((await runOcrSweep(qsql, at(5), [rid])).requeued).toEqual([]); // still its own job's turn
    expect((await runOcrSweep(qsql, at(12), [rid])).requeued).toEqual([id]);
    const retry = (await jobs()).at(-1)!;
    expect(retry.payload).toMatchObject({ imageUrl: `${photo('second')}?token=t`, grId });
    expect((await runOcrSweep(qsql, at(13), [rid])).requeued).toEqual([]); // once only

    h.script = [extraction('SECOND')];
    await runNext();
    expect(h.read).toEqual([readOf('second')]);
    expect(await row(id)).toMatchObject({ invoiceNumber: 'SECOND' });
  });
});
