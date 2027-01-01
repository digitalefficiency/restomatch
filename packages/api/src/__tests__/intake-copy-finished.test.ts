import { randomUUID } from 'node:crypto';
import { computeLeakBreakdown, computeLeakHero } from '@restomatch/charts';
import { eq, goodsReceipts, grLines, invoiceLines, invoices, matchRuns, poLines, purchaseOrders, restaurants, sql, type Database, type UserRole } from '@restomatch/db';
import { queueSql } from '@restomatch/queue';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { crossChannelHold } from '../ingest/crossChannel';
import { invoiceStateOf } from '../invoices/state';
import { computeLedgerGrid, computeSupplierLedger } from '../ledger/ledger';
import { runPreflight } from '../payRun/preflightData';
import { computeMonthlyReport } from '../reports/monthly';
import { vatAtRisk } from '../vat/vatAtRisk';
import type { Desk } from './approvals-desk.fixtures';
import { resetDb } from './fixtures';
import { TEST_DB_URL, areaDbs, callerOn, seedTwo } from './invoice-area.fixtures';

/** AU-10 follow-up: a paper a person ruled a copy is finished. It waits for nobody and is in no sum. */
describe('a confirmed copy is finished', () => {
  let ownerDb: Database;
  let appDb: Database;
  let A: Desk;
  let B: Desk;
  const qsql = queueSql(TEST_DB_URL);
  // Inside the running month for every clock (the register, the hero, the ledger and the close read it).
  const now = new Date();
  const today = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), 9));
  const month = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jerusalem', year: 'numeric', month: '2-digit' }).format(today).slice(0, 7);
  const day = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jerusalem' }).format(today);

  async function invoice(over: Partial<typeof invoices.$inferInsert> = {}, raw: Record<string, unknown> = {}) {
    const [i] = await ownerDb
      .insert(invoices)
      .values({ restaurantId: A.restaurantId, supplierId: A.supplierId, status: 'matched', source: 'whatsapp', invoiceDate: today, totalExclVat: '10000.00', vatAmount: '1800.00', totalInclVat: '11800.00', ocrPayload: { raw: { kind: 'tax_invoice', ...raw } } as never, ...over })
      .returning();
    await ownerDb.insert(invoiceLines).values({ invoiceId: i!.id, productId: A.productId, rawDescription: 'x', unit: 'kg', qtyBilled: '1', unitPriceBilled: '10000', lineTotal: '10000' });
    return i!.id;
  }
  const answer = (invoiceId: string, verdict: 'same' | 'separate' | 'reopen', role: UserRole = 'bookkeeper') =>
    callerOn(appDb, A, role).ingest.resolvePossibleDuplicate({ invoiceId, verdict, clientMutationId: randomUUID() });
  const rawOf = async (id: string) => (await ownerDb.select().from(invoices).where(eq(invoices.id, id)))[0]!.ocrPayload?.raw as Record<string, unknown>;

  /** Every ₪ figure a copy could be counted in, and every count of work. */
  async function figures() {
    const owner = callerOn(appDb, A, 'owner');
    const books = callerOn(appDb, A, 'bookkeeper');
    const period = { from: `${month}-01`, to: day };
    const list = await owner.invoices.list({ monthOffset: 0 });
    const ledger = await computeSupplierLedger(ownerDb, A.restaurantId, A.supplierId, 1);
    const preview = await books.exports.preview(period);
    const hero = await computeLeakHero(ownerDb, A.restaurantId);
    const monthly = await computeMonthlyReport(ownerDb, A.restaurantId, month);
    return {
      registerTotal: list.totals,
      places: list.places.map((p) => [p.id, p.totalInclVatAgorot]),
      waiting: list.counts.awaiting,
      ledger: ledger.months,
      ledgerGrid: (await computeLedgerGrid(ownerDb, A.restaurantId, 1)).suppliers,
      vat: await vatAtRisk(ownerDb, A.restaurantId, 'all').then((v) => [v.count, v.totalVatAtRisk]),
      csv: (await books.exports.invoicesCsv(period)).content,
      uniform: (await books.exports.uniform1000(period)).content,
      exportSum: await books.exports.summary(period),
      preview: { ...preview, excluded: preview.excluded.filter((g) => g.reason !== 'duplicate') },
      // The papers of the month are counted as they are; their ₪ is not.
      spend: { ...hero, invoiceCount: null },
      purchases: { ...monthly, hero: null, generatedAt: null, invoiceCount: null },
      unlinked: (await computeLeakBreakdown(ownerDb, A.restaurantId)).filter((r) => r.pendingLink).map((r) => r.invoiceId),
      close: await books.close.checklist({ month }),
      payRun: (await owner.payRun.list()).totals,
      payRunMonth: (await owner.payRun.month({ monthOffset: 0 })).totals,
      needsLines: (await books.invoices.needsLines()).count,
      copies: (await books.ingest.handwork()).copies.length,
    };
  }

  beforeAll(async () => {
    ({ ownerDb, appDb } = await areaDbs());
  });
  beforeEach(async () => {
    await qsql`DELETE FROM job_queue`;
    ({ A, B } = await seedTwo(ownerDb, 'AU10D'));
    await ownerDb
      .update(restaurants)
      .set({ settings: { features: { payRun: true, supplierLedger: true, vatAtRisk: true } } as never })
      .where(eq(restaurants.id, A.restaurantId));
  });
  afterAll(async () => {
    await qsql`DELETE FROM job_queue`;
    await resetDb(ownerDb);
  });

  it.each([
    ['an ordinary invoice', {}, {}],
    ['one read with other reasons open', {}, { reviewReasons: ['subtotal_mismatch'] }],
    ['a month invoice', {}, { kind: 'consolidated' }],
    ['no printed date', { invoiceDate: null }, {}],
  ])('no sum and no task changes by it, and undoing the mark asks again: %s', async (_name, over, raw) => {
    const first = await invoice({ invoiceNumber: '77', createdAt: today });
    const before = await figures();
    const copy = await invoice({ source: 'email', createdAt: today, ...over }, raw);
    expect(await crossChannelHold(ownerDb, A.restaurantId, copy)).toBe(true);
    // The figures do see it while nobody has answered: this comparison is worth something.
    expect((await figures()).registerTotal).not.toEqual(before.registerTotal);
    await answer(copy, 'same');
    expect(await figures()).toEqual(before);

    const row = (await callerOn(appDb, A, 'owner').invoices.list({ monthOffset: 0 })).rows.find((r) => r.id === copy);
    expect(row).toMatchObject({ state: 'held_duplicate', place: 'dup', tab: 'held', holding: null, confirmedCopy: true });
    expect(await invoiceStateOf(ownerDb, A.restaurantId, copy)).toMatchObject({ state: 'held_duplicate', duplicate: true, pendingLink: false, awaitingCount: false });
    const detail = await callerOn(appDb, A, 'bookkeeper').invoices.detail({ invoiceId: copy });
    expect(detail).toMatchObject({ state: 'held_duplicate', confirmedCopy: true, payment: { status: 'held', reasons: ['duplicate'] } });
    expect((await callerOn(appDb, A, 'owner').invoices.detail({ invoiceId: first })).confirmedCopy).toBe(false);

    await answer(copy, 'reopen');
    expect((await invoiceStateOf(ownerDb, A.restaurantId, copy))!.state).toBe('awaiting_link');
    expect((await callerOn(appDb, A, 'owner').invoices.needsLines()).rows.map((r) => r.id)).toContain(copy);
  });

  it('a dock photo ruled a copy does not wait for its count', async () => {
    const [po] = await ownerDb.insert(purchaseOrders).values({ restaurantId: A.restaurantId, supplierId: A.supplierId, status: 'sent', expectedDeliveryAt: today, currency: 'ILS', vatRate: '0.18' } as never).returning();
    const [gr] = await ownerDb.insert(goodsReceipts).values({ restaurantId: A.restaurantId, poId: po!.id, status: 'pending', receivedAt: today } as never).returning();
    await invoice({ source: 'email', invoiceNumber: '77' });
    const photo = await invoice({ source: 'photo' }, { scanGrId: gr!.id, heldForReceipts: [gr!.id] });
    expect(await crossChannelHold(ownerDb, A.restaurantId, photo)).toBe(true);
    expect((await invoiceStateOf(ownerDb, A.restaurantId, photo))!.state).toBe('awaiting_count');
    await answer(photo, 'same');
    expect(await invoiceStateOf(ownerDb, A.restaurantId, photo)).toMatchObject({ state: 'held_duplicate', awaitingCount: false, pendingLink: false });
    expect((await computeLeakHero(ownerDb, A.restaurantId)).awaitingCountCount).toBe(0);
  });

  describe('e-mail first, the dock photo is the copy: the e-mailed invoice is compared with that delivery', () => {
    /** The seed has another receipt of the supplier being counted: alone, an e-mail would fit both. */
    async function delivery(over: { matchedBefore: boolean }) {
      const [po] = await ownerDb.insert(purchaseOrders).values({ restaurantId: A.restaurantId, supplierId: A.supplierId, status: 'sent', expectedDeliveryAt: today, currency: 'ILS', vatRate: '0.18' } as never).returning();
      const [line] = await ownerDb.insert(poLines).values({ poId: po!.id, productId: A.productId, unit: 'kg', qtyOrdered: '1', unitPriceExpected: '10000', lineTotalExpected: '10000' } as never).returning();
      const mailed = await invoice({ source: 'email', invoiceNumber: '77' });
      if (over.matchedBefore) await ownerDb.insert(matchRuns).values({ restaurantId: A.restaurantId, invoiceId: mailed, poId: po!.id, overallStatus: 'clean', totalDiscrepancyAmount: '0' });
      const [gr] = await ownerDb.insert(goodsReceipts).values({ restaurantId: A.restaurantId, poId: po!.id, status: 'pending', receivedAt: today } as never).returning();
      await ownerDb.insert(grLines).values({ grId: gr!.id, poLineId: line!.id, productId: A.productId, qtyReceived: '1', unit: 'kg' } as never);
      const photo = await invoice({ source: 'photo' }, { scanGrId: gr!.id, heldForReceipts: [gr!.id] });
      expect(await crossChannelHold(ownerDb, A.restaurantId, photo)).toBe(true);
      return { mailed, photo, grId: gr!.id, poId: po!.id };
    }
    const close = (grId: string) => callerOn(appDb, A, 'receiver').receiving.submitReceipt({ grId });
    const jobs = async () => (await qsql`SELECT payload->>'invoiceId' AS id, payload->>'poId' AS po, payload->>'rematch' AS again FROM job_queue WHERE queue = 'match-invoice'`).map((r) => [r.id, r.po, r.again]);

    it.each([[true], [false]])('ruled a copy before the count closed (matched before the goods came: %s)', async (matchedBefore) => {
      const d = await delivery({ matchedBefore });
      await answer(d.photo, 'same');
      expect(await jobs()).toEqual([]);
      await close(d.grId);
      expect(await jobs()).toEqual([[d.mailed, d.poId, 'true']]);
    });

    it('ruled a copy after the count closed', async () => {
      const d = await delivery({ matchedBefore: true });
      await close(d.grId);
      expect(await jobs()).toEqual([]);
      await answer(d.photo, 'same');
      expect(await jobs()).toEqual([[d.mailed, d.poId, 'true']]);
    });

    it('never an invoice a person already approved', async () => {
      const d = await delivery({ matchedBefore: true });
      await ownerDb.update(invoices).set({ status: 'approved' }).where(eq(invoices.id, d.mailed));
      await answer(d.photo, 'same');
      await close(d.grId);
      expect(await jobs()).toEqual([]);
    });
  });

  describe('the pay run check', () => {
    it('paying the original asks nothing about a copy a person confirmed, and the copy itself is held', async () => {
      const first = await invoice({ invoiceNumber: '77' });
      const copy = await invoice({ source: 'email' });
      await crossChannelHold(ownerDb, A.restaurantId, copy);
      await answer(copy, 'same');
      const { flags: byInvoice } = await runPreflight(ownerDb, A.restaurantId, { now });
      expect((byInvoice.get(first) ?? []).map((f) => f.kind)).not.toContain('possible_duplicate');
      expect(byInvoice.get(copy)).toEqual(expect.arrayContaining([expect.objectContaining({ kind: 'confirmed_copy', severity: 'hold' })]));
    });

    it('nor about a copy by number, which nobody answered yet', async () => {
      const first = await invoice({ invoiceNumber: '77' });
      await invoice({ source: 'email', status: 'parsed' }, { duplicateOf: { invoiceId: first, invoiceNumber: '77' } });
      const { flags: byInvoice } = await runPreflight(ownerDb, A.restaurantId, { now });
      expect((byInvoice.get(first) ?? []).map((f) => f.kind)).not.toContain('possible_duplicate');
    });
  });

  describe('a number already on file', () => {
    async function byNumber(over: Partial<typeof invoices.$inferInsert> = {}) {
      const first = await invoice({ source: 'photo', invoiceNumber: '77' });
      const second = await invoice({ source: 'email', status: 'parsed', ...over }, { duplicateOf: { invoiceId: first, invoiceNumber: '77' } });
      return { first, second };
    }

    it('asks the same question, with both numbers, both printed dates and both amounts', async () => {
      const { first, second } = await byNumber({ totalInclVat: '9999.00' });
      const want = {
        state: 'number',
        invoiceNumber: '77',
        invoiceDate: today.toISOString(),
        totalInclVatAgorot: 999_900,
        other: { invoiceId: first, invoiceNumber: '77', invoiceDate: today.toISOString(), totalInclVatAgorot: 1_180_000 },
      };
      const books = callerOn(appDb, A, 'bookkeeper');
      expect(await books.ingest.copyQuestionOf({ invoiceId: second })).toMatchObject(want);
      expect((await books.ingest.handwork()).copies).toMatchObject([{ invoiceId: second, state: 'number' }]);
    });

    it('"same" finishes it like any copy; undoing the mark brings the number question back', async () => {
      await invoice({ source: 'photo', invoiceNumber: '77' });
      const before = await figures();
      const [first] = await ownerDb.select({ id: invoices.id }).from(invoices).where(sql`${invoices.restaurantId} = ${A.restaurantId} and ${invoices.invoiceNumber} = '77'`);
      const second = await invoice({ source: 'email', status: 'parsed' }, { duplicateOf: { invoiceId: first!.id, invoiceNumber: '77' } });
      await answer(second, 'same');
      expect(await figures()).toEqual(before);
      expect((await invoiceStateOf(ownerDb, A.restaurantId, second))!.state).toBe('held_duplicate');
      expect((await callerOn(appDb, A, 'owner').ingest.copyQuestionOf({ invoiceId: second }))!.state).toBe('copy');
      await answer(second, 'reopen');
      expect((await rawOf(second)).duplicateOf).toEqual({ invoiceId: first!.id, invoiceNumber: '77' });
      expect((await callerOn(appDb, A, 'owner').ingest.copyQuestionOf({ invoiceId: second }))!.state).toBe('number');
    });

    it('two invoices cannot share a number: "separate" is refused and changes nothing', async () => {
      const { second } = await byNumber();
      const before = await rawOf(second);
      await expect(answer(second, 'separate')).rejects.toMatchObject({ code: 'CONFLICT' });
      expect(await rawOf(second)).toEqual(before);
    });

    it('correcting the number ends the question', async () => {
      const { second } = await byNumber();
      await callerOn(appDb, A, 'manager').receiving.updateInvoiceHeader({ invoiceId: second, patch: { invoiceNumber: '78' } });
      expect(await callerOn(appDb, A, 'owner').ingest.copyQuestionOf({ invoiceId: second })).toBeNull();
    });

    it('the wrong restaurant gets NOT_FOUND and the wrong role FORBIDDEN', async () => {
      const { second } = await byNumber();
      await expect(callerOn(appDb, B, 'owner').ingest.resolvePossibleDuplicate({ invoiceId: second, verdict: 'same', clientMutationId: randomUUID() })).rejects.toMatchObject({ code: 'NOT_FOUND' });
      await expect(answer(second, 'same', 'receiver')).rejects.toMatchObject({ code: 'FORBIDDEN' });
      expect((await callerOn(appDb, B, 'owner').ingest.handwork()).copies).toEqual([]);
    });
  });
});
