import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  and, applyAuditImmutableRls, applyAuthCredentialTables, applyCoreTenantRls, asc, auditLog, createDb, discrepancies, ensureRlsAppRole, eq, goodsReceipts, grLines, inArray,
  invoiceLines, invoices, matchRuns, poLines, purchaseOrders, restaurants, sql, supplierContractPrices, testDbUrl, type Database, type UserRole,
} from '@restomatch/db';
import { appRouter } from '../index';
import { computePayRunPayable } from '../routers/payRun';
import { resetDb, seedPlans, seedTenant, type Tenant } from './fixtures';

/**
 * Owner decision 01.01.2027 on the RLS-enforced app role: `consolidated.releaseView` / `release` /
 * `undoRelease`, and that every place that says what holds an invoice says the same after each press.
 */
const URL = testDbUrl();
const ownerDb = createDb(URL);
let appDb: Database;
let A: Tenant;
let B: Tenant;

const as = (role: UserRole, t = A) => appRouter.createCaller({ db: appDb, session: { userId: t.ownerUserId, restaurantId: t.restaurantId, role } });
const now = new Date();
/** A day of this month that has passed in every month (the 1st), so the month reads list it. */
const day = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1, 9));
const key = (d: Date) => d.toISOString().slice(0, 10);

async function note(qty: number, number: string | null = null, t = A) {
  const [po] = await ownerDb.insert(purchaseOrders).values({ restaurantId: t.restaurantId, supplierId: t.supplierId, expectedDeliveryAt: day, status: 'closed', source: 'manual' }).returning();
  const [pl] = await ownerDb.insert(poLines).values({ poId: po!.id, productId: t.productId, qtyOrdered: String(qty), unit: 'kg', unitPriceExpected: '8.5' }).returning();
  const [gr] = await ownerDb.insert(goodsReceipts).values({ restaurantId: t.restaurantId, poId: po!.id, receivedAt: day, status: 'completed', notes: number ? `ת.מ. ${number}` : null }).returning();
  await ownerDb.insert(grLines).values({ grId: gr!.id, poLineId: pl!.id, productId: t.productId, qtyReceived: String(qty), qtyRejected: '0' });
  return gr!.id;
}
async function invoice(qty: number, o: { price?: number; raw?: Record<string, unknown>; status?: string; lines?: boolean; supplier?: boolean; sign?: 1 | -1; unlinked?: boolean } = {}, t = A) {
  const total = qty * (o.price ?? 8.5) * (o.sign ?? 1);
  const [inv] = await ownerDb
    .insert(invoices)
    .values({
      restaurantId: t.restaurantId, supplierId: o.supplier === false ? null : t.supplierId, invoiceNumber: `R-${randomUUID().slice(0, 8)}`, invoiceDate: day,
      totalExclVat: total.toFixed(2), vatAmount: (total * 0.18).toFixed(2), totalInclVat: (total * 1.18).toFixed(2), status: (o.status ?? 'parsed') as never, source: 'email',
      ocrPayload: { raw: { kind: 'consolidated', periodStart: key(day), periodEnd: key(new Date(day.getTime() + 27 * 86_400_000)), deliveryNotes: [], reviewReasons: ['consolidated'], ...o.raw } } as never,
    })
    .returning();
  if (o.lines !== false)
    await ownerDb.insert(invoiceLines).values({ invoiceId: inv!.id, productId: o.unlinked ? null : t.productId, rawDescription: 'עגבניות', qtyBilled: String(qty), unit: 'kg', unitPriceBilled: String(o.price ?? 8.5), lineTotal: total.toFixed(2) });
  return inv!.id;
}
const view = async (id: string, role: UserRole = 'owner', t = A) => (await as(role, t).consolidated.releaseView({ invoiceId: id }))!;
const WHY = { reasonCode: 'price_agreed', reason: 'המחיר סוכם' } as const;
async function release(id: string, role: UserRole = 'owner', o: { reasonCode?: 'price_agreed'; reason?: string; seen?: string } = {}) {
  const { seen, ...why } = o;
  return as(role).consolidated.release({ invoiceId: id, seen: seen ?? (await view(id)).seen, clientMutationId: randomUUID(), ...why });
}
const records = (id: string) =>
  ownerDb.select().from(auditLog).where(and(eq(auditLog.entityId, id), inArray(auditLog.action, ['consolidated.released', 'consolidated.release_undone']))).orderBy(asc(auditLog.at));

/** What each place says of the invoice; they must agree, so the answer is one. */
async function held(id: string, role: UserRole = 'owner') {
  const me = as(role);
  const list = await me.payRun.list({});
  const inMonth = await me.payRun.list({ monthOffset: 0 });
  const month = (await me.payRun.month({ monthOffset: 0 })).suppliers.flatMap((s) => s.invoices).find((i) => i.invoiceId === id)!;
  const detail = await me.invoices.detail({ invoiceId: id });
  const register = (await me.invoices.list({})).rows.find((r) => r.id === id)!;
  const row = list.rows.find((r) => r.invoiceId === id)!;
  const holds = row.holds.map((h) => h.kind);
  expect(inMonth.rows.find((r) => r.invoiceId === id)!.holds.map((h) => h.kind)).toEqual(holds);
  expect(detail.payment).toMatchObject({ status: holds.length ? 'held' : 'payable', reasons: holds });
  expect(month.pendingLink).toBe(holds.includes('pending_link'));
  expect(month.status === 'pay' || month.status === 'claim').toBe(holds.length === 0);
  expect(detail.state === 'awaiting_link').toBe(holds.includes('pending_link'));
  expect(register.state).toBe(detail.state);
  const payable = await computePayRunPayable(ownerDb, A.restaurantId, role);
  expect(payable).toMatchObject({ payableCount: list.rows.filter((r) => r.holds.length === 0).length, payableIls: list.totals.payableIls });
  expect((await me.nav.badges()).badges.payRun?.count ?? 0).toBe(payable.payableCount);
  return holds;
}

beforeAll(async () => {
  await applyCoreTenantRls(URL);
  await applyAuditImmutableRls(URL);
  await applyAuthCredentialTables(URL);
  appDb = createDb(await ensureRlsAppRole(URL));
});
beforeEach(async () => {
  await resetDb(ownerDb);
  await seedPlans(ownerDb);
  A = await seedTenant(ownerDb, 'A');
  B = await seedTenant(ownerDb, 'B');
  await ownerDb.update(restaurants).set({ settings: { features: { consolidatedMatch: true, payRun: true, contracts: true } } as never });
});
afterAll(() => resetDb(ownerDb));

describe('everything fits', () => {
  it.each<UserRole>(['owner', 'manager'])('%s releases in one press without a reason, and every place agrees; the undo puts it back', async (role) => {
    await note(10);
    const id = await invoice(10);
    expect(await held(id)).toEqual(['pending_link']);
    expect(await view(id, role)).toMatchObject({ waiting: true, canRelease: true, fits: true, release: null, canUndo: false });
    const r = await release(id, role);
    expect(r.recorded).toBe(true);
    expect(await held(id)).toEqual([]);
    expect(await view(id, role)).toMatchObject({ waiting: false, canRelease: false, canUndo: true, release: { releaseId: r.releaseId, role, upToDate: true } });
    await as(role === 'owner' ? 'manager' : 'owner').consolidated.undoRelease({ invoiceId: id, releaseId: r.releaseId });
    expect(await held(id)).toEqual(['pending_link']);
    // Asked twice, the same answer, and no second row.
    await as(role).consolidated.undoRelease({ invoiceId: id, releaseId: r.releaseId });
    expect((await records(id)).map((x) => x.action)).toEqual(['consolidated.released', 'consolidated.release_undone']);
    // It can be released again.
    expect((await release(id, role)).recorded).toBe(true);
    expect(await held(id)).toEqual([]);
  });

  it('the history has both, by role and with the reason, and never a name', async () => {
    await note(10);
    const id = await invoice(10, { price: 9 });
    const { releaseId } = await release(id, 'manager', { reasonCode: 'price_agreed', reason: 'המחיר עודכן בהסכמה' });
    await as('owner').consolidated.undoRelease({ invoiceId: id, releaseId });
    const story = await as('owner').invoices.history({ invoiceId: id });
    expect(story.events.slice(0, 2)).toMatchObject([
      { kind: 'release_undone', by: 'owner', gapId: null },
      { kind: 'released', by: 'manager', gapId: null, reasonCode: 'price_agreed', reasonText: null },
    ]);
    expect(JSON.stringify(story)).not.toContain(A.ownerUserId);
  });

  it('any sum is management’s', async () => {
    await note(2000);
    const id = await invoice(2000);
    await release(id, 'manager');
    expect(await held(id, 'manager')).not.toContain('pending_link');
  });

  it('an undo long after the press is taken, until the invoice is paid', async () => {
    await note(10);
    const id = await invoice(10);
    const { releaseId } = await release(id);
    await ownerDb.update(invoices).set({ status: 'paid' }).where(eq(invoices.id, id));
    await expect(as('owner').consolidated.undoRelease({ invoiceId: id, releaseId })).rejects.toMatchObject({ code: 'CONFLICT' });
    expect(await view(id)).toMatchObject({ waiting: false, canRelease: false, canUndo: false });
  });
});

describe('who', () => {
  it.each<UserRole>(['bookkeeper', 'receiver', 'chef'])('%s never releases or takes back', async (role) => {
    await note(10);
    const id = await invoice(10);
    const { seen } = await view(id);
    await expect(as(role).consolidated.release({ invoiceId: id, seen, clientMutationId: randomUUID() })).rejects.toMatchObject({ code: 'FORBIDDEN' });
    const { releaseId } = await release(id);
    await expect(as(role).consolidated.undoRelease({ invoiceId: id, releaseId })).rejects.toMatchObject({ code: 'FORBIDDEN' });
    if (role !== 'bookkeeper') await expect(as(role).consolidated.releaseView({ invoiceId: id })).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });
  it('the bookkeeper reads that it waits, and has no button', async () => {
    await note(10);
    expect(await view(await invoice(10), 'bookkeeper')).toMatchObject({ waiting: true, canRelease: false });
  });
  it('another restaurant’s invoice does not exist', async () => {
    const theirs = await invoice(10, {}, B);
    const { seen } = await view(theirs, 'owner', B);
    await expect(as('owner').consolidated.release({ invoiceId: theirs, seen, clientMutationId: randomUUID() })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(as('owner').consolidated.releaseView({ invoiceId: theirs })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(as('owner').consolidated.undoRelease({ invoiceId: theirs, releaseId: randomUUID() })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    expect(await records(theirs)).toEqual([]);
  });
  it('an ordinary invoice has no release; the flag off has none either', async () => {
    expect(await as('owner').consolidated.releaseView({ invoiceId: A.invoiceId })).toBeNull();
    await expect(as('owner').consolidated.release({ invoiceId: A.invoiceId, seen: 'x'.repeat(64), clientMutationId: randomUUID() })).rejects.toMatchObject({ code: 'BAD_REQUEST' });
    const id = await invoice(10);
    const { seen } = await view(id);
    await ownerDb.update(restaurants).set({ settings: { features: { payRun: true } } as never });
    await expect(as('owner').consolidated.release({ invoiceId: id, seen, clientMutationId: randomUUID() })).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });
});

describe('not everything fits', () => {
  const cases: Array<[string, () => Promise<string>]> = [
    ['a gap', async () => (await note(10), invoice(10, { price: 9 }))],
    ['no note at all', () => invoice(10)],
    ['a listed note that is not in the system', async () => (await note(10, '9001'), invoice(10, { raw: { deliveryNotes: [{ number: '9001' }, { number: '9002' }] } }))],
    ['no supplier: it could not be checked', () => invoice(10, { supplier: false })],
    ['no lines: it could not be checked', () => invoice(10, { lines: false })],
    ['a reading that asks for a look', async () => (await note(10), invoice(10, { raw: { reviewReasons: ['consolidated', 'checks'] } }))],
  ];
  it.each(cases)('%s: refused without a reason, released with one', async (_name, make) => {
    const id = await make();
    expect(await view(id)).toMatchObject({ canRelease: true, fits: false });
    await expect(release(id)).rejects.toMatchObject({ code: 'BAD_REQUEST' });
    await expect(release(id, 'owner', { reasonCode: 'price_agreed', reason: '   ' })).rejects.toMatchObject({ code: 'BAD_REQUEST' });
    await release(id, 'manager', WHY);
    expect(await held(id)).toEqual([]);
    const [row] = await records(id);
    expect(row!.after).toMatchObject({ role: 'manager', fits: false, reasonCode: 'price_agreed', reason: 'המחיר סוכם' });
    expect(JSON.stringify(await view(id))).not.toContain(A.ownerUserId);
  });
  it('the reading that asked for a look leaves the home list with the release', async () => {
    const id = await invoice(10, { raw: { reviewReasons: ['consolidated', 'checks'] } });
    const rows = async () => (await as('owner').invoices.needsLines()).rows.map((r) => r.id);
    expect(await rows()).toContain(id);
    await release(id, 'owner', WHY);
    expect(await rows()).not.toContain(id);
  });
});

describe('something changed since', () => {
  const changes: Array<[string, (id: string, gr: string) => Promise<unknown>]> = [
    ['a line', (id) => ownerDb.update(invoiceLines).set({ unitPriceBilled: '8.6' }).where(eq(invoiceLines.invoiceId, id))],
    ['the total', (id) => ownerDb.update(invoices).set({ totalInclVat: '500.00' }).where(eq(invoices.id, id))],
    ['what came on a note', (_id, gr) => ownerDb.update(grLines).set({ qtyReceived: '9' }).where(eq(grLines.grId, gr))],
    ['a note billed on another invoice', (_id, gr) => ownerDb.update(matchRuns).set({ grId: gr }).where(eq(matchRuns.invoiceId, A.invoiceId))],
    ['a lower contract price', () => ownerDb.insert(supplierContractPrices).values({ restaurantId: A.restaurantId, supplierId: A.supplierId, productId: A.productId, unit: 'kg', contractPrice: '8.0000', validFrom: '2020-01-01' })],
    ['disputed', (id) => ownerDb.update(invoices).set({ status: 'disputed' }).where(eq(invoices.id, id))],
  ];
  it.each(changes)('%s: held again, and the old press is refused', async (_name, change) => {
    const gr = await note(10);
    const id = await invoice(10);
    const before = (await view(id)).seen;
    await release(id);
    expect(await held(id)).toEqual([]);
    await change(id, gr);
    expect(await held(id)).toContain('pending_link');
    expect((await view(id)).release).toMatchObject({ upToDate: false });
    await expect(release(id, 'owner', { seen: before, ...WHY })).rejects.toMatchObject({ code: 'CONFLICT' });
  });
  it('a stale screen is refused and writes nothing; then the new one is taken', async () => {
    await note(10);
    const id = await invoice(10);
    const { seen } = await view(id);
    await note(3);
    await ownerDb.update(invoiceLines).set({ unitPriceBilled: '9' }).where(eq(invoiceLines.invoiceId, id));
    await expect(release(id, 'owner', { seen, ...WHY })).rejects.toMatchObject({ code: 'CONFLICT' });
    expect(await records(id)).toEqual([]);
    await release(id, 'owner', WHY);
    expect(await held(id)).toEqual([]);
  });
  it('the line of an invoice that cannot be compared counts too', async () => {
    const id = await invoice(10, { supplier: false });
    await release(id, 'owner', WHY);
    await ownerDb.update(invoiceLines).set({ lineTotal: '1.00' }).where(eq(invoiceLines.invoiceId, id));
    expect(await held(id)).toEqual(['pending_link']);
  });
  it('another invoice, or another supplier’s note, changes nothing', async () => {
    await note(10);
    const id = await invoice(10);
    await release(id);
    await note(4, null, B);
    await invoice(5, {}, B);
    expect(await held(id)).toEqual([]);
  });
});

describe('two people at once', () => {
  it('one release, and the other reads the one that stands', async () => {
    await note(10);
    const id = await invoice(10);
    const { seen } = await view(id);
    const r = await Promise.all([release(id, 'owner', { seen }), release(id, 'manager', { seen })]);
    expect(r.map((x) => x.recorded).sort()).toEqual([false, true]);
    expect(new Set(r.map((x) => x.releaseId)).size).toBe(1);
    expect(await records(id)).toHaveLength(1);
  });
  it('the same press sent again is the same answer', async () => {
    await note(10);
    const id = await invoice(10);
    const press = { invoiceId: id, seen: (await view(id)).seen, clientMutationId: randomUUID() };
    expect(await as('owner').consolidated.release(press)).toEqual(await as('owner').consolidated.release(press));
    expect(await records(id)).toHaveLength(1);
  });
});

describe('one lock order: invoice rows, recovery, supplier', () => {
  const supplierKey = () => sql`SELECT pg_advisory_xact_lock(hashtextextended(${`au09:${A.restaurantId}:${A.supplierId}`}, 0))`;
  const wait = () => new Promise((r) => setTimeout(r, 400));
  const deadlocks = (all: Array<PromiseSettledResult<unknown>>) => all.filter((r) => r.status === 'rejected' && /deadlock/.test(String(r.reason)));

  it('a marking and a release of the same invoice at the same moment both finish', async () => {
    await note(10);
    const id = await invoice(10);
    const first = await release(id);
    const { seen } = await view(id);
    const [inv] = await ownerDb.select().from(invoices).where(eq(invoices.id, id));
    let both: Array<Promise<unknown>> = [];
    await ownerDb.transaction(async (raw) => {
      const tx = raw as unknown as Database;
      await tx.execute(supplierKey()); // the release stops here, with its earlier locks in hand
      both = [release(id, 'manager', { seen })]; // asked again: the one that stands
      await wait();
      both.push(
        as('owner').payRun.markPaid({
          items: [{ invoiceId: id, expectedStatus: inv!.status }], paidOn: '2026-12-28', method: 'check', clientMutationId: `press-${randomUUID()}`,
          acknowledgedFlags: [{ invoiceId: id, kinds: ['first_payment', 'possible_duplicate', 'unusual_amount'] }],
        }),
      );
      both.forEach((x) => x.catch(() => undefined));
      await wait();
    });
    const done = await Promise.allSettled(both);
    expect(done.map((r) => r.status)).toEqual(['fulfilled', 'fulfilled']);
    expect((done[0] as PromiseFulfilledResult<unknown>).value).toEqual({ releaseId: first.releaseId, recorded: false });
    expect((await ownerDb.select().from(invoices).where(eq(invoices.id, id)))[0]!.status).toBe('paid');
  });

  it('a release and the undo of a chosen set on the same invoice do not wait for each other', async () => {
    await note(10);
    const id = await invoice(10);
    const me = as('owner').consolidated;
    const shown = (await me.proposeSet({ invoiceId: id }))!.shown;
    const choice = await me.chooseSet({ invoiceId: id, grIds: shown.grIds, seen: shown.seen, clientMutationId: randomUUID() });
    const { seen } = await view(id);
    let both: Array<Promise<unknown>> = [];
    await ownerDb.transaction(async (raw) => {
      const tx = raw as unknown as Database;
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${'recovery:' + A.restaurantId}))`);
      both = [release(id, 'manager', { seen })]; // holds the row, waits for recovery
      await wait();
      both.push(me.undoSet({ invoiceId: id, choiceId: choice.choiceId }));
      both.forEach((x) => x.catch(() => undefined));
      await wait();
    });
    const done = await Promise.allSettled(both);
    expect(deadlocks(done)).toEqual([]);
    expect(done.map((r) => r.status)).toEqual(['fulfilled', 'fulfilled']);
  });
});

describe('every other hold still holds', () => {
  const refused: Array<[string, Parameters<typeof invoice>[1]]> = [
    ['a duplicate copy', { raw: { duplicateOf: { invoiceId: randomUUID() } } }],
    ['superseded', { raw: { supersededBy: randomUUID() } }],
    ['credited', { raw: { credited: true } }],
    ['included in another invoice', { raw: { paidWith: { invoiceId: randomUUID() } } }],
    ['a credit note', { sign: -1 }],
    ['still being read', { status: 'ocr_pending' }],
    ['disputed', { status: 'disputed' }],
    ['a "same product?" question', { unlinked: true, raw: { reviewReasons: ['consolidated', 'unlinked'] } }],
  ];
  it.each(refused)('%s: no release is offered or taken', async (_name, o) => {
    await note(10);
    const id = await invoice(10, o);
    const v = await view(id);
    expect(v).toMatchObject({ waiting: false, canRelease: false });
    await expect(release(id, 'owner', { seen: v.seen, ...WHY })).rejects.toMatchObject({ code: 'CONFLICT' });
    expect(await records(id)).toEqual([]);
  });
  it('a missing allocation number still holds a released invoice', async () => {
    await note(3000);
    const id = await invoice(3000);
    expect(await held(id)).toContain('missing_allocation');
    await release(id);
    expect(await held(id)).toEqual(['missing_allocation']);
  });
  it('a duplicate found after the release holds it again', async () => {
    await note(10);
    const id = await invoice(10);
    await release(id);
    await ownerDb.update(invoices).set({ ocrPayload: sql`jsonb_set(ocr_payload, '{raw,duplicateOf}', '{"invoiceId":"x"}')` }).where(eq(invoices.id, id));
    expect(await held(id)).toContain('pending_link');
  });
});

describe('an older run left a "came without an order" row on it', () => {
  async function both() {
    await note(700);
    const id = await invoice(700);
    await ownerDb.update(invoices).set({ allocationNumber: '123456789' }).where(eq(invoices.id, id));
    const [run] = await ownerDb.insert(matchRuns).values({ restaurantId: A.restaurantId, invoiceId: id, overallStatus: 'major' } as never).returning();
    const [gap] = await ownerDb
      .insert(discrepancies)
      .values({ restaurantId: A.restaurantId, matchRunId: run!.id, type: 'UNORDERED_ARRIVAL', severity: 'block', deltaAmount: '7021.00', requiresRole: 'owner', ruleId: 'large-invoice-without-po', resolutionStatus: 'open' } as never)
      .returning();
    return { id, gapId: gap!.id };
  }
  const statusOf = async (gapId: string) => (await ownerDb.select().from(discrepancies).where(eq(discrepancies.id, gapId)))[0]!.resolutionStatus;

  it('one press releases it fully, and one undo puts both back', async () => {
    const { id, gapId } = await both();
    expect(await held(id)).toContain('pending_link');
    const { releaseId } = await release(id, 'manager');
    expect(await statusOf(gapId)).toBe('rejected');
    expect(await held(id)).toEqual([]);
    expect((await as('owner').approvals.myQueue({ scope: 'all' })).map((r) => r.id)).not.toContain(gapId);
    await as('manager').consolidated.undoRelease({ invoiceId: id, releaseId });
    expect(await statusOf(gapId)).toBe('open');
    expect(await held(id)).toContain('pending_link');
  });
  it('changed since: held, though a run stands and its row is closed', async () => {
    const { id } = await both();
    await release(id);
    await ownerDb.update(invoiceLines).set({ unitPriceBilled: '8.6' }).where(eq(invoiceLines.invoiceId, id));
    expect(await held(id)).toEqual(['pending_link']);
  });
  it('released from the card, the panel has nothing left to release', async () => {
    const { id, gapId } = await both();
    await as('owner').approvals.reject({ discrepancyId: gapId, reason: 'הוזמן בטלפון', reasonCode: 'ordered_by_phone' });
    expect(await held(id)).toEqual([]);
    expect(await view(id)).toMatchObject({ waiting: false, canRelease: false, release: null });
  });
});
