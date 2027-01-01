import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  and, applyAuditImmutableRls, applyAuthCredentialTables, applyCoreTenantRls, auditLog, createDb, creditNotes, discrepancies, ensureRlsAppRole, eq, goodsReceipts, grLines, inArray,
  invoiceLines, invoices, matchRuns, memberships, poLines, purchaseOrders, recoveryClaims, recoveryEvents, restaurants, suppliers, testDbUrl, type Database, type UserRole,
} from '@restomatch/db';
import { payApprovalFor, payApprovalForMany } from '../approvals/payApproval';
import { appRouter } from '../index';
import { pastOfferOf } from '../payRun/markPaid';
import { runPreflight } from '../payRun/preflightData';
import { addGap, addInvoice, seedDesk, type Desk } from './approvals-desk.fixtures';
import { resetDb, seedPlans } from './fixtures';

/**
 * Marking as paid, its undo and the first day, on the RLS-enforced app role like production. What may
 * be marked is exactly what the pay run shows as payable; the undo leaves each invoice as it was.
 */
const URL = testDbUrl();
const ownerDb = createDb(URL);
let appDb: Database;
let A: Desk;
let B: Desk;

const as = (role: UserRole, t = A) => appRouter.createCaller({ db: appDb, adminDb: ownerDb, session: { userId: t.users[role], restaurantId: t.restaurantId, role } });
const key = () => `press-${randomUUID()}`;
const ROW = async (id: string) => (await ownerDb.select().from(invoices).where(eq(invoices.id, id)))[0]!;
const listed = async (id: string, role: UserRole = 'owner', t = A) => (await as(role, t).payRun.list({})).rows.find((r) => r.invoiceId === id);
const audits = (id: string, action?: string) =>
  ownerDb.select().from(auditLog).where(and(eq(auditLog.entityId, id), ...(action ? [eq(auditLog.action, action)] : []))).orderBy(auditLog.at);
const clean = async (n: string, total = '1170.00', t = A) => (await addInvoice(ownerDb, t, n, { totalInclVat: total })).invoiceId;
/** A supplier that was paid before: below ₪5,000 anyone of the finance roles marks it. */
const paidBefore = (t = A) => addInvoice(ownerDb, t, `old-${randomUUID().slice(0, 6)}`, { totalInclVat: '90.00', status: 'paid' });

async function mark(ids: string[], o: { role?: UserRole; t?: Desk; paidOn?: string; reference?: string; id?: string; ack?: boolean } = {}) {
  const rows = await Promise.all(ids.map(ROW));
  const kinds = ['first_payment', 'possible_duplicate', 'unusual_amount'] as const;
  return as(o.role ?? 'owner', o.t).payRun.markPaid({
    items: rows.map((r) => ({ invoiceId: r.id, expectedStatus: r.status })),
    paidOn: o.paidOn ?? '2026-12-28',
    method: 'check',
    reference: o.reference,
    acknowledgedFlags: o.ack === false ? [] : ids.map((invoiceId) => ({ invoiceId, kinds: [...kinds] })),
    clientMutationId: o.id ?? key(),
  });
}
const undo = (ids: string[], o: { role?: UserRole; undoOf?: string; reason?: string } = {}) =>
  as(o.role ?? 'owner').payRun.unmarkPaid({ items: ids.map((invoiceId) => ({ invoiceId, expectedStatus: 'paid' })), undoOf: o.undoOf, reason: o.reason, clientMutationId: key() });

beforeAll(async () => {
  await applyCoreTenantRls(URL);
  await applyAuditImmutableRls(URL);
  await applyAuthCredentialTables(URL);
  appDb = createDb(await ensureRlsAppRole(URL));
});
beforeEach(async () => {
  delete process.env.PAY_RUN_MARK_PAID;
  await resetDb(ownerDb);
  await seedPlans(ownerDb);
  A = await seedDesk(ownerDb, 'MA');
  B = await seedDesk(ownerDb, 'MB');
  await ownerDb.update(restaurants).set({ settings: { features: { payRun: true, consolidatedMatch: true, recovery: true, all: true } } as never });
});
afterAll(() => resetDb(ownerDb));

describe('the mark', () => {
  it('writes the day, the full amount, the method and the reference, one audit row, and nothing else', async () => {
    const id = await clean('1');
    const r = await mark([id], { reference: '1044' });
    expect(r).toMatchObject({ invoiceIds: [id], totalAgorot: 117_000, paidOn: '2026-12-28' });
    const row = await ROW(id);
    expect(row).toMatchObject({ status: 'paid', paidAmount: '1170.00', paymentMethod: 'check', paymentRef: '1044' });
    // 00:00 in Israel of that day, and the row was touched now, not then.
    expect(row.paidAt!.toISOString()).toBe('2026-12-27T22:00:00.000Z');
    expect(Date.now() - row.updatedAt.getTime()).toBeLessThan(60_000);
    expect((await audits(id)).map((a) => a.action)).toEqual(['invoice.marked_paid']);
    expect(await listed(id)).toBeUndefined();
    const d = await as('bookkeeper').invoices.detail({ invoiceId: id });
    expect(d.payment!.status).toBe('paid');
    // Of a supplier never paid before: the owner's mark, so the owner's undo.
    expect(d.paymentRecord).toEqual({ mark: null, paid: { on: '2026-12-28', method: 'check', reference: '1044', canUndo: false, agorot: 117_000, cameOff: [] } });
  });

  it('an invoice whose gaps are decided is payable; an open one holds it, whatever the leak', async () => {
    const { invoiceId, matchRunId } = await addInvoice(ownerDb, A, 'gap');
    const gap = await addGap(ownerDb, A, matchRunId, { deltaAmount: '40.00' });
    await expect(mark([invoiceId])).rejects.toMatchObject({ code: 'PRECONDITION_FAILED', cause: { appCode: 'payment.held' } });
    await ownerDb.update(discrepancies).set({ resolutionStatus: 'accepted', resolvedAt: new Date() }).where(eq(discrepancies.id, gap));
    expect(await listed(invoiceId)).toMatchObject({ status: 'claim', creditIls: 40, canMark: true });
    await mark([invoiceId]);
    // The credit request stays: the gap is still accepted.
    expect((await ownerDb.select().from(discrepancies).where(eq(discrepancies.id, gap)))[0]).toMatchObject({ resolutionStatus: 'accepted' });
  });

  it('may be marked exactly when the pay run says payable, over every kind of row at once', async () => {
    await clean('a');
    const b = await addInvoice(ownerDb, A, 'b');
    await addGap(ownerDb, A, b.matchRunId, { deltaAmount: '300.00', type: 'DUPLICATE_INVOICE', severity: 'block' });
    await ownerDb.insert(invoices).values({ restaurantId: A.restaurantId, supplierId: A.supplierId, status: 'parsed', source: 'email', totalInclVat: '50.00', invoiceNumber: 'link' });
    for (const r of (await as('owner').payRun.list({})).rows) {
      const tried = await mark([r.invoiceId]).then(() => true, () => false);
      expect([r.invoiceNumber, tried]).toEqual([r.invoiceNumber, r.canMark]);
    }
  });

  it('all or nothing: one held invoice in the batch and none is marked', async () => {
    const ok = await clean('ok');
    const held = await addInvoice(ownerDb, A, 'held');
    await addGap(ownerDb, A, held.matchRunId, { deltaAmount: '40.00' });
    await expect(mark([ok, held.invoiceId])).rejects.toMatchObject({ code: 'PRECONDITION_FAILED' });
    expect((await ROW(ok)).status).toBe('matched');
    expect(await audits(ok)).toEqual([]);
  });

  it('the same press sent again is the same answer, and writes nothing more', async () => {
    const id = await clean('1');
    const before = await ROW(id);
    const input = { items: [{ invoiceId: id, expectedStatus: before.status }], paidOn: '2026-12-28', method: 'cash' as const, acknowledgedFlags: [{ invoiceId: id, kinds: ['first_payment' as const] }], clientMutationId: key() };
    const first = await as('owner').payRun.markPaid(input);
    expect(await as('owner').payRun.markPaid(input)).toEqual(first);
    expect(await audits(id)).toHaveLength(1);
    await expect(as('owner').payRun.markPaid({ ...input, method: 'check' })).rejects.toMatchObject({ code: 'CONFLICT' });
  });

  it('two people at once: one payment, the other reads that it changed', async () => {
    await paidBefore();
    const id = await clean('1');
    const both = await Promise.allSettled([mark([id]), mark([id], { role: 'bookkeeper' })]);
    expect(both.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected']);
    expect((both.find((r) => r.status === 'rejected') as PromiseRejectedResult).reason).toMatchObject({ code: 'CONFLICT', cause: { appCode: 'payment.changed' } });
    expect(await audits(id, 'invoice.marked_paid')).toHaveLength(1);
  });

  it('a screen that is behind is refused: another status or another total', async () => {
    const id = await clean('1');
    const press = (item: object) => as('owner').payRun.markPaid({ items: [{ invoiceId: id, expectedStatus: 'matched', ...item }], paidOn: '2026-12-28', method: 'cash', acknowledgedFlags: [{ invoiceId: id, kinds: ['first_payment'] }], clientMutationId: key() });
    await expect(press({ expectedStatus: 'approved' })).rejects.toMatchObject({ code: 'CONFLICT' });
    await expect(press({ expectedTotalAgorot: 116_999 })).rejects.toMatchObject({ code: 'CONFLICT' });
    expect((await ROW(id)).status).toBe('matched');
    await press({ expectedTotalAgorot: 117_000 });
  });

  it('a day that is not a day, or is still ahead, is refused', async () => {
    const id = await clean('1');
    for (const paidOn of ['2026-02-30', '2099-01-01', '1999-12-31']) await expect(mark([id], { paidOn })).rejects.toMatchObject({ cause: { appCode: 'payment.badDate' } });
  });

  it('with no total, or a credit note, there is no amount to record: said before the press', async () => {
    for (const total of [null, '-118.00']) {
      const id = await clean(`t${total}`);
      await ownerDb.update(invoices).set({ totalInclVat: total }).where(eq(invoices.id, id));
      expect(await listed(id)).toMatchObject({ selectable: true, noAmount: true, canMark: false });
      await expect(mark([id])).rejects.toMatchObject({ code: 'PRECONDITION_FAILED', cause: { appCode: 'payment.noAmount' } });
    }
  });

  it('switched off, or the restaurant has no pay run: nothing is offered and nothing is written', async () => {
    const id = await clean('1');
    process.env.PAY_RUN_MARK_PAID = '0';
    expect(await as('owner').payRun.list({})).toMatchObject({ markPaidEnabled: false, past: null });
    expect((await listed(id))!.canMark).toBe(false);
    expect((await as('owner').invoices.detail({ invoiceId: id })).paymentRecord).toEqual({ paid: null, mark: null });
    await expect(mark([id])).rejects.toMatchObject({ code: 'NOT_IMPLEMENTED' });
    delete process.env.PAY_RUN_MARK_PAID;
    expect((await listed(id))!.canMark).toBe(true);
    await ownerDb.update(restaurants).set({ settings: {} }).where(eq(restaurants.id, A.restaurantId));
    await expect(mark([id])).rejects.toMatchObject({ code: 'PRECONDITION_FAILED' });
  });
});

describe('who', () => {
  it('a receiver and the kitchen never; another restaurant’s invoice does not exist', async () => {
    const id = await clean('1');
    const theirs = await clean('b', '1170.00', B);
    for (const role of ['receiver', 'chef'] as const) {
      await expect(mark([id], { role })).rejects.toMatchObject({ code: 'FORBIDDEN' });
      await expect(undo([id], { role, reason: 'נרשם בטעות' })).rejects.toMatchObject({ code: 'FORBIDDEN' });
      await expect(as(role).payRun.pastPreview({ until: '2026-12-31' })).rejects.toMatchObject({ code: 'FORBIDDEN' });
    }
    expect((await as('receiver').invoices.detail({ invoiceId: id })).paymentRecord).toBeNull();
    for (const ids of [[theirs], [id, theirs]]) {
      await expect(mark(ids)).rejects.toMatchObject({ code: 'NOT_FOUND' });
      await expect(undo(ids, { reason: 'נרשם בטעות' })).rejects.toMatchObject({ code: 'NOT_FOUND' });
      await expect(as('owner').payRun.markPast({ until: '2026-12-31', invoiceIds: ids, clientMutationId: key() })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    }
    expect([(await ROW(id)).status, (await ROW(theirs)).status]).toEqual(['matched', 'matched']);
  });

  it('the owner’s rows are named before the press, and a bookkeeper’s press on one is refused', async () => {
    await paidBefore();
    const big = await clean('big', '5000.00');
    const small = await clean('small', '4999.99');
    const [s] = await ownerDb.insert(suppliers).values({ restaurantId: A.restaurantId, name: 'חדש' }).returning();
    const fresh = await clean('fresh', '10.00');
    await ownerDb.update(invoices).set({ supplierId: s!.id }).where(eq(invoices.id, fresh));
    for (const role of ['bookkeeper', 'manager', 'owner'] as const) {
      const rows = new Map((await as(role).payRun.list({})).rows.map((r) => [r.invoiceId, [r.ownerOnly, r.canMark]]));
      const mine = role === 'owner';
      expect([rows.get(big), rows.get(fresh), rows.get(small)]).toEqual([[true, mine], [true, mine], [false, true]]);
    }
    const seen = JSON.stringify(await as('bookkeeper').payRun.list({}));
    for (const word of ['over_amount', 'new_supplier', 'threshold']) expect(seen).not.toContain(word);
    expect((await as('bookkeeper').invoices.detail({ invoiceId: big })).paymentRecord!.mark).toMatchObject({ ownerOnly: true, canMark: false });
    const refused = await mark([small, big], { role: 'bookkeeper' }).catch((e: unknown) => e as { cause: { appParams?: unknown } });
    expect(refused).toMatchObject({ code: 'FORBIDDEN', cause: { appCode: 'payment.ownerApprovalRequired' } });
    expect((refused as { cause: { appParams?: unknown } }).cause.appParams).toBeUndefined();
    expect((await ROW(small)).status).toBe('matched');
    await mark([small], { role: 'bookkeeper' });
    await mark([big]);
    // What the owner alone marked, the owner alone takes back.
    await expect(undo([big], { role: 'bookkeeper', reason: 'נרשם בטעות' })).rejects.toMatchObject({ code: 'FORBIDDEN', cause: { appCode: 'payment.ownerUndo' } });
  });

  it('the batched rule is the rule, and its reads do not grow with the rows', async () => {
    await paidBefore();
    const ids: string[] = [];
    for (let i = 0; i < 12; i += 1) {
      const id = await clean(`n${i}`, i % 3 === 0 ? '6000.00' : '200.00');
      if (i % 4 === 0) await ownerDb.insert(invoiceLines).values({ invoiceId: id, rawDescription: 'שמן', qtyBilled: '1', unit: 'יח', unitPriceBilled: '7000', lineTotal: '7000.00' });
      if (i % 5 === 0) await ownerDb.update(invoices).set({ supplierId: null }).where(eq(invoices.id, id));
      ids.push(id);
    }
    const many = await payApprovalForMany(ownerDb, A.restaurantId, [...ids, B.invoiceId], { lock: false });
    expect(many.has(B.invoiceId)).toBe(false);
    for (const id of ids) expect(many.get(id)).toEqual(await payApprovalFor(ownerDb, A.restaurantId, id));
    const reads = async (n: number) => {
      let count = 0;
      const counted = new Proxy(ownerDb, { get: (t, k) => (['execute', 'select', 'selectDistinctOn'].includes(String(k)) && (count += 1), Reflect.get(t, k)) });
      await payApprovalForMany(counted, A.restaurantId, ids.slice(0, n), { lock: false });
      return count;
    };
    expect(await reads(12)).toBe(await reads(5));
  });
});

/** Everything an undo must leave as it was, `updated_at` apart. */
const facts = async (id: string) => {
  const { updatedAt: _u, ...row } = await ROW(id);
  return { row, listed: await listed(id), detail: (await as('owner').invoices.detail({ invoiceId: id })).state };
};

describe('the undo leaves the invoice exactly as it was', () => {
  async function note(qty: number) {
    const day = new Date(Date.UTC(2026, 11, 1, 9));
    const [po] = await ownerDb.insert(purchaseOrders).values({ restaurantId: A.restaurantId, supplierId: A.supplierId, expectedDeliveryAt: day, status: 'closed', source: 'manual' }).returning();
    const [pl] = await ownerDb.insert(poLines).values({ poId: po!.id, productId: A.productId, qtyOrdered: String(qty), unit: 'kg', unitPriceExpected: '8.5' }).returning();
    const [gr] = await ownerDb.insert(goodsReceipts).values({ restaurantId: A.restaurantId, poId: po!.id, receivedAt: day, status: 'completed' }).returning();
    await ownerDb.insert(grLines).values({ grId: gr!.id, poLineId: pl!.id, productId: A.productId, qtyReceived: String(qty), qtyRejected: '0' });
  }
  /** A consolidated invoice that a person released: it stays `parsed`, or `matched` with no line to compare. */
  async function consolidated(comparable: boolean) {
    await note(10);
    const [inv] = await ownerDb
      .insert(invoices)
      .values({
        restaurantId: A.restaurantId, supplierId: A.supplierId, invoiceNumber: `C-${comparable}`, invoiceDate: new Date(Date.UTC(2026, 11, 1, 9)), totalExclVat: '85.00', vatAmount: '15.30', totalInclVat: '100.30',
        status: 'parsed', source: 'email',
        ocrPayload: { raw: { kind: 'consolidated', periodStart: '2026-12-01', periodEnd: '2026-12-28', deliveryNotes: [], reviewReasons: ['consolidated'] } } as never,
      })
      .returning();
    if (comparable) await ownerDb.insert(invoiceLines).values({ invoiceId: inv!.id, productId: A.productId, rawDescription: 'עגבניות', qtyBilled: '10', unit: 'kg', unitPriceBilled: '8.5', lineTotal: '85.00' });
    const view = (await as('owner').consolidated.releaseView({ invoiceId: inv!.id }))!;
    await as('owner').consolidated.release({ invoiceId: inv!.id, seen: view.seen, clientMutationId: randomUUID(), reasonCode: 'price_agreed', reason: 'סוכם' });
    return inv!.id;
  }
  async function arrival() {
    const { invoiceId, matchRunId } = await addInvoice(ownerDb, A, 'arrival');
    const gap = await addGap(ownerDb, A, matchRunId, { type: 'UNORDERED_ARRIVAL', severity: 'block', deltaAmount: '1170.00', requiresRole: 'owner' });
    await as('owner').approvals.reject({ discrepancyId: gap, reason: 'הוזמן בטלפון', reasonCode: 'ordered_by_phone', expectedStatus: 'open' });
    return invoiceId;
  }
  async function decided() {
    const { invoiceId, matchRunId } = await addInvoice(ownerDb, A, 'decided');
    const gap = await addGap(ownerDb, A, matchRunId, { deltaAmount: '40.00' });
    await as('owner').approvals.approve({ discrepancyId: gap });
    await ownerDb.update(invoices).set({ status: 'disputed' }).where(eq(invoices.id, invoiceId));
    return invoiceId;
  }
  async function approved() {
    const id = await clean('approved');
    await ownerDb.update(invoices).set({ status: 'approved' }).where(eq(invoices.id, id));
    return id;
  }
  it.each<[string, string, () => Promise<string>]>([
    ['matched', 'matched', () => clean('matched')],
    ['approved', 'approved', approved],
    ['disputed, its gap decided', 'disputed', decided],
    ['consolidated, released', 'parsed', () => consolidated(true)],
    ['consolidated that cannot be compared, released', 'parsed', () => consolidated(false)],
    ['came without an order, released', 'matched', arrival],
  ])('%s', async (_name, status, make) => {
    const id = await make();
    const before = await facts(id);
    expect(before.row.status).toBe(status);
    expect(before.listed).toMatchObject({ holds: [], canMark: true });
    const { markId } = await mark([id], { reference: 'x' });
    expect((await ROW(id)).status).toBe('paid');
    await undo([id], { undoOf: markId });
    expect(await facts(id)).toEqual(before);
    // And once more, from a payment of another day.
    await mark([id], { paidOn: '2026-12-20' });
    await undo([id], { reason: 'נרשם בטעות' });
    expect(await facts(id)).toEqual(before);
  });

  it('right after the mark no reason is asked; later, or by someone else, one is', async () => {
    await paidBefore();
    const id = await clean('1');
    const { markId } = await mark([id], { role: 'bookkeeper' });
    const asked = { code: 'BAD_REQUEST', cause: { appCode: 'payment.reasonRequired' } };
    await expect(undo([id], { role: 'bookkeeper' })).rejects.toMatchObject(asked);
    await expect(undo([id], { role: 'manager', undoOf: markId })).rejects.toMatchObject(asked);
    await ownerDb.update(auditLog).set({ at: new Date(Date.now() - 3 * 60_000) }).where(eq(auditLog.entityId, id));
    await expect(undo([id], { role: 'bookkeeper', undoOf: markId })).rejects.toMatchObject(asked);
    await undo([id], { role: 'bookkeeper', reason: 'שולמה חשבונית אחרת' });
    expect((await audits(id, 'invoice.unmarked_paid'))[0]!.after).toMatchObject({ to: 'matched', payload: { reason: 'שולמה חשבונית אחרת' } });
  });

  it('a paid invoice with no record of how it came to be paid is not taken back to a guess', async () => {
    const { invoiceId } = await paidBefore();
    expect((await as('owner').invoices.detail({ invoiceId })).paymentRecord!.paid).toEqual({ on: null, method: null, reference: null, canUndo: false, agorot: null, cameOff: [] });
    await expect(undo([invoiceId], { reason: 'נרשם בטעות' })).rejects.toMatchObject({ code: 'PRECONDITION_FAILED', cause: { appCode: 'payment.noRecord' } });
  });

  it('a credit that the payment closed as offset is open again, with the note it had', async () => {
    const paying = await clean('pays', '20.00');
    const [line] = await ownerDb.insert(invoiceLines).values({ invoiceId: paying, rawDescription: 'זיכוי', qtyBilled: '1', unit: 'יח׳', unitPriceBilled: '-100.00', lineTotal: '-100.00' }).returning();
    const [cn] = await ownerDb.insert(creditNotes).values({ restaurantId: A.restaurantId, supplierId: A.supplierId, invoiceId: paying, invoiceLineId: line!.id, amountAgorot: 10_000, issuedOn: '2026-12-01', source: 'invoice_line' }).returning();
    const creditedAt = new Date(Date.now() - 60_000);
    const [claim] = await ownerDb
      .insert(recoveryClaims)
      .values({ restaurantId: A.restaurantId, discrepancyId: A.discrepancyId, supplierId: A.supplierId, invoiceId: A.invoiceId, status: 'credited', amountAgorot: 10_000, creditedAgorot: 10_000, creditNoteId: cn!.id, creditedAt, note: 'הערה' })
      .returning();
    const read = async () => (({ updatedAt: _u, ...c }) => c)((await ownerDb.select().from(recoveryClaims).where(eq(recoveryClaims.id, claim!.id)))[0]!);
    const before = await read();
    const { markId } = await mark([paying], { paidOn: '2026-12-20' });
    expect(await read()).toMatchObject({ status: 'recovered', note: 'קוזז בחשבונית DESK-pays ששולמה 20.12' });
    await undo([paying], { undoOf: markId });
    expect(await read()).toEqual(before);
    const story = await ownerDb.select().from(recoveryEvents).where(eq(recoveryEvents.claimId, claim!.id)).orderBy(recoveryEvents.createdAt);
    expect(story.map((e) => [e.fromStatus, e.toStatus])).toEqual([['credited', 'recovered'], ['recovered', 'credited']]);
  });
});

describe('the first day', () => {
  const PRESS = (invoiceIds: string[], until = '2026-12-31') => ({ until, invoiceIds, clientMutationId: key() });
  async function past() {
    const [other] = await ownerDb.insert(suppliers).values({ restaurantId: A.restaurantId, name: 'ספק אחר' }).returning();
    const [a, b, c] = [await clean('a', '9000.00'), await clean('b', '100.00'), await clean('c', '40.00')];
    await ownerDb.update(invoices).set({ supplierId: other!.id }).where(eq(invoices.id, c));
    const held = await addInvoice(ownerDb, A, 'held');
    await addGap(ownerDb, A, held.matchRunId, { deltaAmount: '40.00' });
    const late = await clean('late');
    await ownerDb.update(invoices).set({ invoiceDate: new Date('2026-12-30T23:30:00Z') }).where(eq(invoices.id, late));
    await ownerDb.delete(discrepancies).where(eq(discrepancies.id, A.discrepancyId));
    await ownerDb.delete(matchRuns).where(eq(matchRuns.invoiceId, A.invoiceId));
    await ownerDb.delete(invoices).where(eq(invoices.id, A.invoiceId));
    return { a, b, c, held: held.invoiceId, late };
  }

  it('the owner alone sees it, chooses a day and reads how many, how much per supplier, and what is held', async () => {
    const p = await past();
    for (const role of ['manager', 'bookkeeper'] as const) {
      expect((await as(role).payRun.list({})).past).toBeNull();
      await expect(as(role).payRun.pastPreview({ until: '2026-12-31' })).rejects.toMatchObject({ code: 'FORBIDDEN' });
      await expect(as(role).payRun.markPast(PRESS([p.b]))).rejects.toMatchObject({ code: 'FORBIDDEN' });
      await expect(as(role).payRun.undoPast({ markId: 'x'.repeat(8), clientMutationId: key() })).rejects.toMatchObject({ code: 'FORBIDDEN' });
      await expect(as(role).payRun.dismissPast()).rejects.toMatchObject({ code: 'FORBIDDEN' });
    }
    expect((await as('owner').payRun.list({})).past).toEqual({ offer: true, standing: null });
    // `late` is dated 31.12 in Israel: outside a batch up to 30.12.
    const v = await as('owner').payRun.pastPreview({ until: '2026-12-30' });
    expect(v).toMatchObject({ count: 3, agorot: 914_000, tooMany: false });
    expect(v.suppliers.map((s) => [s.invoices.length, s.agorot])).toEqual([[2, 910_000], [1, 4_000]]);
    expect(v.held.map((h) => [h.invoiceId, h.reason])).toEqual([[p.held, 'decision']]);
    expect((await as('owner').payRun.pastPreview({ until: '2026-12-31' })).count).toBe(4);
  });

  it('marks what was left ticked, on a day nobody knows; one undo takes the whole batch back', async () => {
    const p = await past();
    const before = new Map(await Promise.all([p.a, p.c].map(async (id) => [id, await facts(id)] as const)));
    await expect(as('owner').payRun.markPast(PRESS([p.a, p.held]))).rejects.toMatchObject({ code: 'CONFLICT' });
    await expect(as('owner').payRun.markPast(PRESS([p.a, p.late], '2026-12-30'))).rejects.toMatchObject({ code: 'CONFLICT' });
    const press = PRESS([p.a, p.c]);
    const r = await as('owner').payRun.markPast(press);
    expect(r).toEqual({ markId: press.clientMutationId, count: 2 });
    expect(await as('owner').payRun.markPast(press)).toEqual(r);
    for (const id of [p.a, p.c]) {
      expect(await ROW(id)).toMatchObject({ status: 'paid', paidAt: null, paidAmount: null, paymentMethod: null, paymentRef: null });
      expect(await audits(id, 'invoice.marked_paid')).toHaveLength(1);
      expect((await as('owner').invoices.detail({ invoiceId: id })).paymentRecord!.paid).toMatchObject({ on: null, canUndo: true });
      expect((await as('bookkeeper').invoices.detail({ invoiceId: id })).paymentRecord!.paid).toMatchObject({ canUndo: false });
    }
    expect((await ROW(p.b)).status).toBe('matched');
    // The supplier was paid before now: the next one below ₪5,000 is not the owner's alone.
    expect(await listed(p.b, 'bookkeeper')).toMatchObject({ ownerOnly: false, canMark: true });
    const pre = await runPreflight(ownerDb, A.restaurantId, { invoiceIds: [p.b] });
    expect((pre.flags.get(p.b) ?? []).map((f) => f.kind)).not.toContain('first_payment');
    expect((await as('owner').payRun.list({})).past).toMatchObject({ offer: false, standing: { markId: r.markId, count: 2 } });
    // The line about the batch stands for 30 days; each invoice keeps its own undo after that.
    const at = (days: number) => pastOfferOf(ownerDb, A.restaurantId, new Date(Date.now() + days * 86_400_000));
    expect((await at(29)).standing).toMatchObject({ markId: r.markId });
    expect(await at(31)).toEqual({ offer: false, standing: null });
    await ownerDb.update(auditLog).set({ at: new Date(Date.now() - 86_400_000) }).where(inArray(auditLog.action, ['invoice.marked_paid', 'pay_run.past_marked']));
    await expect(as('owner').payRun.undoPast({ markId: r.markId, clientMutationId: key() })).rejects.toMatchObject({ cause: { appCode: 'payment.reasonRequired' } });
    expect(await as('owner').payRun.undoPast({ markId: r.markId, reason: 'תאריך שגוי', clientMutationId: key() })).toEqual({ count: 2 });
    for (const [id, was] of before) expect(await facts(id)).toEqual(was);
    expect((await as('owner').payRun.list({})).past).toEqual({ offer: true, standing: null });
  });

  it('one that was taken back alone since is no longer of the batch', async () => {
    const p = await past();
    const { markId } = await as('owner').payRun.markPast(PRESS([p.b, p.c]));
    await undo([p.b], { reason: 'עוד לא שולמה' });
    await mark([p.b], { paidOn: '2026-12-29' });
    expect(await as('owner').payRun.undoPast({ markId, clientMutationId: key() })).toEqual({ count: 1 });
    expect([(await ROW(p.b)).status, (await ROW(p.c)).status]).toEqual(['paid', 'matched']);
  });

  it('another restaurant’s batch cannot be taken back: the same answer as for one that never was', async () => {
    const theirs = await clean('b', '100.00', B);
    const { markId } = await as('owner', B).payRun.markPast(PRESS([theirs]));
    const answer = (id: string) => as('owner').payRun.undoPast({ markId: id, reason: 'תאריך שגוי', clientMutationId: key() }).then(() => 'done', (e) => [e.code, e.cause?.appCode]);
    const real = await answer(markId);
    expect(real).not.toBe('done');
    expect(real).toEqual(await answer(key()));
    expect((await ROW(theirs)).status).toBe('paid');
  });

  it('dismissed once, it is not offered again', async () => {
    await as('owner').payRun.dismissPast();
    await as('owner').payRun.dismissPast();
    expect((await as('owner').payRun.list({})).past).toEqual({ offer: false, standing: null });
    expect((await as('owner', B).payRun.list({})).past).toEqual({ offer: true, standing: null });
    expect(await ownerDb.select().from(auditLog).where(eq(auditLog.action, 'pay_run.past_dismissed'))).toHaveLength(1);
  });
});

describe('the invoice’s history tells of the payment', () => {
  const story = async (id: string, role: UserRole = 'owner') =>
    (await as(role).invoices.history({ invoiceId: id })).events.filter((e) => e.kind === 'marked_paid' || e.kind === 'unmarked_paid');

  it('who marked it and for what day, who took it back and why; roles only', async () => {
    await paidBefore();
    const id = await clean('told', '100.00');
    const r = await mark([id], { role: 'bookkeeper', paidOn: '2026-12-28', reference: 'REF-9' });
    await undo([id], { role: 'bookkeeper', undoOf: r.markId });
    await mark([id], { role: 'manager', paidOn: '2026-12-27' });
    await undo([id], { role: 'owner', reason: 'חשבונית אחרת' });
    const events = await story(id, 'manager');
    expect(events).toEqual([
      { kind: 'unmarked_paid', at: expect.any(Date), gapId: null, by: 'owner', byYou: false, reasonText: 'חשבונית אחרת' },
      { kind: 'marked_paid', at: expect.any(Date), gapId: null, by: 'manager', byYou: true, paidOn: '2026-12-27', past: false },
      { kind: 'unmarked_paid', at: expect.any(Date), gapId: null, by: 'bookkeeper', byYou: false, reasonText: null },
      { kind: 'marked_paid', at: expect.any(Date), gapId: null, by: 'bookkeeper', byYou: false, paidOn: '2026-12-28', past: false },
    ]);
    for (const u of Object.values(A.users)) expect(JSON.stringify(events)).not.toContain(u);
  });

  it('the role is the one held then, also after it changed', async () => {
    await paidBefore();
    const id = await clean('then', '100.00');
    await mark([id], { role: 'bookkeeper' });
    await ownerDb.update(memberships).set({ role: 'manager' }).where(and(eq(memberships.userId, A.users.bookkeeper), eq(memberships.restaurantId, A.restaurantId)));
    expect(await story(id)).toMatchObject([{ kind: 'marked_paid', by: 'bookkeeper' }]);
  });

  it('a first-day batch says so and names no day; another restaurant reads nothing', async () => {
    const id = await clean('old');
    const until = new Date().toISOString().slice(0, 10);
    await as('owner').payRun.markPast({ until, invoiceIds: [id], clientMutationId: key() });
    expect(await story(id)).toMatchObject([{ kind: 'marked_paid', by: 'owner', byYou: true, paidOn: null, past: true }]);
    await expect(as('owner', B).invoices.history({ invoiceId: id })).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });
});

describe('what came in with the intake and the supplier’s answers', () => {
  it('a paper a person ruled a copy is never marked, alone or with the old invoices, and is counted nowhere', async () => {
    await paidBefore();
    const original = await clean('paper');
    const copy = await clean('paper-copy');
    const before = (await as('owner').payRun.list({})).totals;
    await ownerDb
      .update(invoices)
      .set({ ocrPayload: { raw: { duplicateOf: { invoiceId: original, invoiceNumber: 'paper', basis: 'cross_channel' } } } as never })
      .where(eq(invoices.id, copy));
    const after = await as('owner').payRun.list({});
    expect(after.rows.map((r) => r.invoiceId)).not.toContain(copy);
    expect(after.totals.payableCount).toBe(before.payableCount - 1);
    expect((await as('owner').invoices.detail({ invoiceId: copy })).paymentRecord).toEqual({ paid: null, mark: null });
    await expect(mark([copy])).rejects.toMatchObject({ code: 'CONFLICT', cause: { appCode: 'payment.changed' } });
    await expect(mark([original, copy])).rejects.toMatchObject({ code: 'CONFLICT' });
    const until = new Date().toISOString().slice(0, 10);
    const preview = await as('owner').payRun.pastPreview({ until });
    expect(JSON.stringify(preview)).not.toContain(copy);
    await expect(as('owner').payRun.markPast({ until, invoiceIds: [copy], clientMutationId: key() })).rejects.toMatchObject({ code: 'CONFLICT' });
    for (const id of [original, copy]) expect((await ROW(id)).status).toBe('matched');
    expect(await audits(copy, 'invoice.marked_paid')).toHaveLength(0);
  });

  it.each(['disputed', 'acknowledged'] as const)('the supplier’s answer "%s" stays as it was through a mark and its undo', async (status) => {
    await paidBefore();
    const { invoiceId, matchRunId } = await addInvoice(ownerDb, A, `answer-${status}`);
    const gap = await addGap(ownerDb, A, matchRunId, { deltaAmount: '40.00' });
    await as('owner').approvals.approve({ discrepancyId: gap });
    await ownerDb.update(recoveryClaims).set({ status, note: 'תשובת הספק' }).where(eq(recoveryClaims.discrepancyId, gap));
    const claims = () => ownerDb.select().from(recoveryClaims).where(eq(recoveryClaims.discrepancyId, gap));
    const before = await claims();
    expect(before).toMatchObject([{ status }]);
    const { markId } = await mark([invoiceId]);
    expect((await ROW(invoiceId)).status).toBe('paid');
    expect(await claims()).toEqual(before);
    await undo([invoiceId], { undoOf: markId });
    expect(await claims()).toEqual(before);
  });
});

describe('a document that is no purchase', () => {
  const KINDS = ['credit_note', 'delivery_note', 'quote', 'receipt'] as const;
  const SUM = 50_000;
  /** As the read leaves it: held for a person, with its kind. */
  async function paper(kind: string, n: string, status: 'parsed' | 'matched' | 'paid' = 'parsed') {
    const id = await clean(n, '590.00');
    await ownerDb.update(invoices).set({ status, totalExclVat: '500.00', vatAmount: '90.00', ocrPayload: { raw: { kind, reviewReasons: [`doc_kind_${kind}`] } } as never }).where(eq(invoices.id, id));
    return id;
  }
  const notesOf = (id: string) => ownerDb.select().from(creditNotes).where(eq(creditNotes.idempotencyKey, id));
  const paidTab = async () => (await as('owner').invoices.list({})).counts.paid;

  /** Every door to "paid", and every place that would say so. */
  async function neverPaid(id: string) {
    const other = await clean(`beside-${randomUUID().slice(0, 6)}`);
    const before = { status: (await ROW(id)).status, paid: await paidTab() };
    expect(await listed(id)).toBeUndefined();
    await expect(mark([id])).rejects.toMatchObject({ code: 'CONFLICT', cause: { appCode: 'payment.changed' } });
    await expect(mark([other, id])).rejects.toMatchObject({ code: 'CONFLICT' });
    const until = new Date().toISOString().slice(0, 10);
    const preview = await as('owner').payRun.pastPreview({ until });
    expect(JSON.stringify(preview)).toContain(other);
    expect(JSON.stringify(preview)).not.toContain(id);
    await expect(as('owner').payRun.markPast({ until, invoiceIds: [other, id], clientMutationId: key() })).rejects.toMatchObject({ code: 'CONFLICT' });
    expect(await as('owner').invoices.detail({ invoiceId: id })).toMatchObject({ notPurchase: true, payment: null, paymentRecord: null });
    expect((await ROW(id)).status).toBe(before.status);
    expect((await ROW(other)).status).toBe('matched');
    expect(await audits(id, 'invoice.marked_paid')).toHaveLength(0);
    expect(await paidTab()).toBe(before.paid);
  }

  it.each(KINDS)('%s: not by the mark, not on the first day, in no count', async (kind) => {
    await paidBefore();
    await neverPaid(await paper(kind, `no-${kind}`));
  });

  it('a credit note that was recorded: the same, whatever its row says later', async () => {
    await paidBefore();
    const id = await paper('credit_note', 'rec');
    await as('owner').recovery.recordCreditDocument({ invoiceId: id, claimIds: [], expectedExclVatAgorot: SUM });
    await neverPaid(id);
    await ownerDb.update(invoices).set({ status: 'matched' }).where(eq(invoices.id, id));
    await neverPaid(id);
  });

  it('ruled a regular invoice: an invoice like any other, and once it is paid the credits desk takes none of its presses', async () => {
    await paidBefore();
    const id = await paper('credit_note', 'back');
    await as('owner').recovery.creditDocumentIsInvoice({ invoiceId: id });
    await ownerDb.update(invoices).set({ status: 'matched' }).where(eq(invoices.id, id));
    await mark([id]);
    await paidStays(id);
  });

  /** A paid row refuses every press of the credits desk: no credit, the payment as it was. */
  async function paidStays(id: string) {
    const before = await ROW(id);
    expect(before.status).toBe('paid');
    expect((await as('owner').recovery.creditDocuments()).map((d) => d.invoiceId)).not.toContain(id);
    const refused = { code: 'CONFLICT', message: 'not_a_waiting_credit_note' };
    await expect(as('owner').recovery.recordCreditDocument({ invoiceId: id, claimIds: [], expectedExclVatAgorot: SUM })).rejects.toMatchObject(refused);
    await expect(as('owner').recovery.confirmCreditDocumentRecorded({ invoiceId: id })).rejects.toMatchObject(refused);
    await expect(as('owner').recovery.creditDocumentIsInvoice({ invoiceId: id })).rejects.toMatchObject(refused);
    expect(await notesOf(id)).toEqual([]);
    expect(await ROW(id)).toEqual(before);
  }

  it('already paid and then seen to be a credit note, its credit typed on the desk: still refused', async () => {
    const id = await paper('credit_note', 'late', 'paid');
    const number = (await ROW(id)).invoiceNumber!;
    await ownerDb.insert(creditNotes).values({ restaurantId: A.restaurantId, supplierId: A.supplierId, number, amountAgorot: SUM, issuedOn: '2026-12-01', source: 'manual' });
    await paidStays(id);
  });

  it.each(['record', 'isInvoice'] as const)('paid and %s at the same moment: never both a credit and a payment', async (press) => {
    await paidBefore();
    for (let i = 0; i < 6; i++) {
      const id = await paper('credit_note', `race-${press}-${i}`);
      const desk =
        press === 'record'
          ? as('owner').recovery.recordCreditDocument({ invoiceId: id, claimIds: [], expectedExclVatAgorot: SUM })
          : as('owner').recovery.creditDocumentIsInvoice({ invoiceId: id });
      // Whoever is second reads again under the locks (or the database cancels one of the two).
      await Promise.allSettled([mark([id]), desk]);
      const row = await ROW(id);
      expect({ paid: row.status === 'paid', credit: (await notesOf(id)).length > 0 }).not.toEqual({ paid: true, credit: true });
    }
  });
});
