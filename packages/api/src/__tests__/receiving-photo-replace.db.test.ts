import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  and,
  auditLog,
  createDb,
  creditNotes,
  discrepancies,
  eq,
  goodsReceipts,
  invoiceLines,
  invoices,
  matchRuns,
  memberships,
  recoveryClaims,
  testDbUrl,
  users,
  type OcrPayload,
} from '@restomatch/db';
import { appRouter } from '../index';
import type { AppContext, Session } from '../context';
import { resetDb, seedPlans, seedTenant, type Tenant } from './fixtures';

const enqueueOcrInvoice = vi.fn(async (_job: { invoiceId: string; grId?: string; imageUrl: string }) => true);
vi.mock('@restomatch/queue', async (orig) => ({
  ...(await orig<typeof import('@restomatch/queue')>()),
  enqueueOcrInvoice: (job: { invoiceId: string; grId?: string; imageUrl: string }) => enqueueOcrInvoice(job),
}));

/**
 * UI-12: "צלמו שוב" on the closing screen is true. A clear photo closes the delivery by itself, so
 * whoever received it may still put another photo in its place, on purpose (`replacePhoto`), as long
 * as nothing was read from the first one: same invoice, one new reading. Everything rule B protects
 * (receiving-one-invoice.test.ts, "round 3 B") stays protected; that the first photo's late answer
 * never lands is tested with the real job in apps/worker (photoReplaced.db.test.ts).
 */
const db = createDb(testDbUrl());
let A: Tenant;
let B: Tenant;
/** Whoever received the delivery, and a colleague of the same restaurant and role. */
let received = '';
let colleague = '';

const as = (userId: string, role: Session['role'], t: Tenant = A) =>
  appRouter.createCaller({ db, session: { userId, restaurantId: t.restaurantId, role } } as AppContext);
const scan = (n: string) => `https://example.com/scans/${n}.jpg`;
const register = (userId: string, role: Session['role'], n: string, replacePhoto?: boolean) =>
  as(userId, role).receiving.registerInvoice({
    grId: A.grId,
    imageUrl: scan(n),
    supplierId: A.supplierId,
    ...(replacePhoto === undefined ? {} : { replacePhoto }),
  });
const rowOf = async (id: string) => (await db.select().from(invoices).where(eq(invoices.id, id)))[0]!;
const countOf = async (t: Tenant) => (await db.select({ id: invoices.id }).from(invoices).where(eq(invoices.restaurantId, t.restaurantId))).length;
const retakes = (id: string) =>
  db.select().from(auditLog).where(and(eq(auditLog.entityId, id), eq(auditLog.action, 'receiving.invoice_retaken')));
const FAILED: OcrPayload = { provider: 'claude_vision', raw: { ocrFailed: true, reason: 'extraction_failed' } };
const failed = (extra: Record<string, unknown> = {}) => ({
  status: 'parsed' as const,
  ocrConfidence: '0',
  ocrPayload: { ...FAILED, raw: { ...(FAILED.raw as object), scanGrId: A.grId, ...extra } } as OcrPayload,
});

async function person(tag: string): Promise<string> {
  const [u] = await db.insert(users).values({ email: `${tag}@photo.test`, name: tag }).returning();
  await db.insert(memberships).values({ userId: u!.id, restaurantId: A.restaurantId, role: 'receiver' });
  return u!.id;
}

/** The delivery as the closing screen leaves it: counted short, its photo registered, the receipt closed. */
async function closedWithPhoto(n = 'first'): Promise<string> {
  const first = await register(received, 'receiver', n);
  await as(received, 'receiver').receiving.submitReceipt({ grId: A.grId });
  const [gr] = await db.select({ status: goodsReceipts.status }).from(goodsReceipts).where(eq(goodsReceipts.id, A.grId));
  expect(gr!.status).toBe('partial');
  enqueueOcrInvoice.mockClear();
  return first.invoiceId;
}

/** Nothing moved: the answer says so, the row keeps its photo, no reading was ordered, nothing was written down. */
async function expectKept(id: string, answer: unknown, n = 'first') {
  expect(answer).toEqual({ invoiceId: id, alreadyExisted: true, resumed: true });
  expect((await rowOf(id)).rawImageUrl).toBe(scan(n));
  expect(enqueueOcrInvoice).not.toHaveBeenCalled();
  expect(await retakes(id)).toHaveLength(0);
}

beforeEach(async () => {
  await resetDb(db);
  await seedPlans(db);
  A = await seedTenant(db, 'PA');
  B = await seedTenant(db, 'PB');
  received = await person('receiver-one');
  colleague = await person('receiver-two');
  await db.delete(matchRuns).where(eq(matchRuns.restaurantId, A.restaurantId)); // the receipt has no invoice yet
  await db.update(goodsReceipts).set({ receivedBy: received }).where(eq(goodsReceipts.id, A.grId));
  enqueueOcrInvoice.mockClear();
});
afterAll(() => resetDb(db));

describe('registerInvoice, replacePhoto: another photo in place of the first', () => {
  it('while the first is still being read, after the close: the same invoice, one new reading, no second row', async () => {
    const id = await closedWithPhoto();
    const before = await countOf(A);
    const answer = await register(received, 'receiver', 'second', true);
    expect(answer).toEqual({ invoiceId: id, alreadyExisted: false, ocrQueued: true });
    expect(await rowOf(id)).toMatchObject({ status: 'ocr_pending', rawImageUrl: scan('second') });
    expect(((await rowOf(id)).ocrPayload?.raw as { scanGrId?: string }).scanGrId).toBe(A.grId);
    expect(await countOf(A)).toBe(before);
    expect(enqueueOcrInvoice).toHaveBeenCalledTimes(1);
    expect(enqueueOcrInvoice).toHaveBeenCalledWith(expect.objectContaining({ invoiceId: id, grId: A.grId, imageUrl: scan('second') }));
    // Written down as every retake is, with the photo it replaced: the sweep counts from this row (ocrSweep.ts).
    const audits = await retakes(id);
    expect(audits).toHaveLength(1);
    expect(audits[0]).toMatchObject({
      userId: received,
      before: { status: 'ocr_pending', rawImageUrl: scan('first'), droppedFindings: 0 },
      after: { status: 'ocr_pending', rawImageUrl: scan('second') },
    });
    // The receipt itself is not touched: closed stays closed.
    const [gr] = await db.select({ status: goodsReceipts.status }).from(goodsReceipts).where(eq(goodsReceipts.id, A.grId));
    expect(gr!.status).toBe('partial');
  });

  it('after the reading of the first failed: the same, and the failure is gone', async () => {
    const id = await closedWithPhoto();
    await db.update(invoices).set(failed()).where(eq(invoices.id, id));
    const answer = await register(received, 'receiver', 'second', true);
    expect(answer).toMatchObject({ invoiceId: id, alreadyExisted: false });
    expect(await rowOf(id)).toMatchObject({ status: 'ocr_pending', rawImageUrl: scan('second'), ocrConfidence: null });
    expect((await rowOf(id)).ocrPayload?.raw).toEqual({ scanGrId: A.grId });
  });

  it('while the delivery is still being counted, the first photo is replaced too; without the word it is kept, as before', async () => {
    const first = await register(received, 'receiver', 'first');
    enqueueOcrInvoice.mockClear();
    await expectKept(first.invoiceId, await register(received, 'receiver', 'second'));
    expect(await register(received, 'receiver', 'second', true)).toMatchObject({ invoiceId: first.invoiceId, alreadyExisted: false });
    expect((await rowOf(first.invoiceId)).rawImageUrl).toBe(scan('second'));
  });

  it('the same press sent twice, or at the same moment, orders one reading', async () => {
    const id = await closedWithPhoto();
    const both = await Promise.all([register(received, 'receiver', 'second', true), register(received, 'receiver', 'second', true)]);
    expect(both.map((r) => r.invoiceId)).toEqual([id, id]);
    await register(received, 'receiver', 'second', true);
    expect(enqueueOcrInvoice).toHaveBeenCalledTimes(1);
    expect(await retakes(id)).toHaveLength(1);
  });

  it('the first photo arriving late (a slow line, sent again) never takes the place of the second', async () => {
    const id = await closedWithPhoto();
    await register(received, 'receiver', 'second', true);
    enqueueOcrInvoice.mockClear();
    expect(await register(received, 'receiver', 'first')).toEqual({ invoiceId: id, alreadyExisted: true, resumed: true });
    expect((await rowOf(id)).rawImageUrl).toBe(scan('second'));
    expect(enqueueOcrInvoice).not.toHaveBeenCalled();
  });
});

describe('registerInvoice, replacePhoto: who may not, and what it never touches', () => {
  it('without the word nothing changes after the close, as before', async () => {
    const id = await closedWithPhoto();
    await expectKept(id, await register(received, 'receiver', 'second'));
    await expectKept(id, await register(received, 'receiver', 'second', false));
  });

  it.each(['receiver', 'manager', 'owner'] as const)('another person of the restaurant (%s) is refused, and nothing moves', async (role) => {
    const id = await closedWithPhoto();
    await expectKept(id, await register(colleague, role, 'second', true));
  });

  it('another restaurant is refused, and nothing moves', async () => {
    const id = await closedWithPhoto();
    await expect(
      as(B.ownerUserId, 'owner', B).receiving.registerInvoice({ grId: A.grId, imageUrl: scan('second'), supplierId: B.supplierId, replacePhoto: true }),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
    // …also when the same person works in both: the restaurant of the session decides.
    await db.insert(memberships).values({ userId: received, restaurantId: B.restaurantId, role: 'receiver' });
    await expect(
      as(received, 'receiver', B).receiving.registerInvoice({ grId: A.grId, imageUrl: scan('second'), supplierId: A.supplierId, replacePhoto: true }),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
    expect((await rowOf(id)).rawImageUrl).toBe(scan('first'));
    expect(enqueueOcrInvoice).not.toHaveBeenCalled();
  });

  it('a photo that was read stays: after the count another photo is the call of the owner or the manager (rule B)', async () => {
    const id = await closedWithPhoto();
    for (const status of ['parsed', 'matched', 'disputed', 'approved', 'paid'] as const) {
      await db.update(invoices).set({ status }).where(eq(invoices.id, id));
      await expectKept(id, await register(received, 'receiver', 'second', true));
      expect((await rowOf(id)).status).toBe(status);
    }
  });

  it.each(['ocr_pending', 'parsed'] as const)('a match run with an open finding stands on it (%s): nothing is erased', async (status) => {
    const id = await closedWithPhoto();
    await db.update(invoices).set(status === 'parsed' ? failed() : { status }).where(eq(invoices.id, id));
    const [run] = await db
      .insert(matchRuns)
      .values({ restaurantId: A.restaurantId, poId: A.poId, grId: A.grId, invoiceId: id, overallStatus: 'major', totalDiscrepancyAmount: '20.00' })
      .returning();
    await db.insert(discrepancies).values({ matchRunId: run!.id, restaurantId: A.restaurantId, type: 'PRICE_HIGHER', severity: 'warn', deltaAmount: '20.00' });
    await expectKept(id, await register(received, 'receiver', 'second', true));
    expect(await db.select().from(discrepancies).where(eq(discrepancies.matchRunId, run!.id))).toHaveLength(1);
    // A decision on the finding: the same, and it stands.
    await db.update(discrepancies).set({ resolutionStatus: 'accepted', resolvedAt: new Date() }).where(eq(discrepancies.matchRunId, run!.id));
    await expectKept(id, await register(received, 'receiver', 'second', true));
  });

  it('a claim or a credit note stands on it: kept', async () => {
    const id = await closedWithPhoto();
    await db.update(invoices).set(failed()).where(eq(invoices.id, id));
    // The finding a claim needs, on another invoice and without this receipt (else it would be the receipt's own).
    const [run] = await db
      .insert(matchRuns)
      .values({ restaurantId: A.restaurantId, poId: A.poId, grId: null, invoiceId: A.invoiceId, overallStatus: 'major', totalDiscrepancyAmount: '20.00' })
      .returning();
    const [gap] = await db
      .insert(discrepancies)
      .values({ matchRunId: run!.id, restaurantId: A.restaurantId, type: 'PRICE_HIGHER', severity: 'warn', deltaAmount: '20.00' })
      .returning();
    const [claim] = await db
      .insert(recoveryClaims)
      .values({ restaurantId: A.restaurantId, discrepancyId: gap!.id, supplierId: A.supplierId, invoiceId: id, amountAgorot: 2_000 })
      .returning();
    await expectKept(id, await register(received, 'receiver', 'second', true));
    await db.delete(recoveryClaims).where(eq(recoveryClaims.id, claim!.id));

    // The two ways a credit note hangs on an invoice: on one of its lines, or recorded for the whole of it.
    const [line] = await db
      .insert(invoiceLines)
      .values({ invoiceId: id, rawDescription: 'זיכוי', qtyBilled: '1', unit: 'kg', unitPriceBilled: '-20', lineTotal: '-20' })
      .returning();
    for (const on of [{ invoiceId: id, invoiceLineId: line!.id, source: 'invoice_line' as const }, { idempotencyKey: id }]) {
      const [note] = await db
        .insert(creditNotes)
        .values({ restaurantId: A.restaurantId, supplierId: A.supplierId, amountAgorot: 2_000, issuedOn: '2026-12-01', number: 'CN-UI-12', ...on })
        .returning();
      await expectKept(id, await register(received, 'receiver', 'second', true));
      await db.delete(creditNotes).where(eq(creditNotes.id, note!.id));
    }

    // With both gone it is again a photo whose reading failed: the guards above were what held it.
    expect(await register(received, 'receiver', 'second', true)).toMatchObject({ invoiceId: id, alreadyExisted: false });
  });

  it.each(['manualLines', 'headerEntered', 'linesCorrected'] as const)('a correction by a person stands on it (%s): kept', async (mark) => {
    const id = await closedWithPhoto();
    await db.update(invoices).set(failed({ [mark]: true })).where(eq(invoices.id, id));
    await expectKept(id, await register(received, 'receiver', 'second', true));
  });

  it('lines and a heading that a manager typed after the reading failed are never read away', async () => {
    const id = await closedWithPhoto();
    await db.update(invoices).set(failed()).where(eq(invoices.id, id));
    await as(A.ownerUserId, 'owner').receiving.updateInvoiceHeader({ invoiceId: id, patch: { invoiceNumber: 'TYPED-1' } });
    await expectKept(id, await register(received, 'receiver', 'second', true));
    const added = await as(A.ownerUserId, 'owner').receiving.addInvoiceLine({
      invoiceId: id,
      line: { rawDescription: 'ידני', qtyBilled: 1, unit: 'kg', unitPriceBilled: 5 },
    });
    await expectKept(id, await register(received, 'receiver', 'second', true));
    expect(await db.select().from(invoiceLines).where(eq(invoiceLines.id, added.lineId))).toHaveLength(1);
    expect((await rowOf(id)).invoiceNumber).toBe('TYPED-1');
  });

  it('whoever received the delivery and is also its owner keeps every right a manager had', async () => {
    await db.update(goodsReceipts).set({ receivedBy: A.ownerUserId }).where(eq(goodsReceipts.id, A.grId));
    const first = await register(A.ownerUserId, 'owner', 'first');
    await as(A.ownerUserId, 'owner').receiving.submitReceipt({ grId: A.grId });
    // Still being read: with the word, replaced.
    expect(await register(A.ownerUserId, 'owner', 'second', true)).toMatchObject({ invoiceId: first.invoiceId, alreadyExisted: false });
    // Read: the manager's own retake (item 4), with the word as without it.
    for (const [n, word] of [['third', true], ['fourth', undefined]] as const) {
      await db.update(invoices).set({ status: 'matched' }).where(eq(invoices.id, first.invoiceId));
      expect(await register(A.ownerUserId, 'owner', n, word)).toMatchObject({ invoiceId: first.invoiceId, alreadyExisted: false });
      expect((await rowOf(first.invoiceId)).rawImageUrl).toBe(scan(n));
    }
  });
});
